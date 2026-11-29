use std::collections::HashMap;
use std::fs;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::Arc;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;

use crate::diff::{
    resolve_comments, resolve_edits, ProposedComment, ProposedEdit, RejectedEdit, ResolveOptions,
    ResolvedComment, ResolvedHunk,
};
use crate::mdx_spans::utf16_to_byte;
use crate::workspace::write_file_atomic;

/// Editorial touch level controlling how invasive the model is allowed to be.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum EditMode {
    Proofread,
    Tighten,
    LineEdit,
    Critique,
    Custom,
}

/// Pluggable LLM backend selector.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ProviderKind {
    ClaudeCli,
    AgyCli,
    CodexCli,
    AnthropicApi,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ChatRole {
    User,
    Assistant,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ChatMessage {
    pub role: ChatRole,
    pub content: String,
}

/// Thinking / reasoning effort level passed to the model.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum EffortLevel {
    Low,
    Medium,
    High,
    Xhigh,
    Max,
}

impl EffortLevel {
    pub fn as_str(&self) -> &'static str {
        match self {
            EffortLevel::Low => "low",
            EffortLevel::Medium => "medium",
            EffortLevel::High => "high",
            EffortLevel::Xhigh => "xhigh",
            EffortLevel::Max => "max",
        }
    }

    /// Claude CLI / Anthropic API do not have `xhigh`, so map it gracefully to `high`.
    pub fn as_claude_str(&self) -> &'static str {
        match self {
            EffortLevel::Low => "low",
            EffortLevel::Medium => "medium",
            EffortLevel::High | EffortLevel::Xhigh => "high",
            EffortLevel::Max => "max",
        }
    }
}

fn default_true() -> bool {
    true
}

/// Skill instructions attached when the author invokes a `/skill` slash command.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SkillSpec {
    pub slug: String,
    pub name: String,
    pub instructions: String,
    #[serde(default = "default_true")]
    pub allow_edits: bool,
}

/// Solveit-inspired interaction mode controlling how actively the model writes vs coaches.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ChatMode {
    /// Socratic / human-is-the-agent mode: no automatic rewrites, concise questions & margin nudges.
    Craft,
    #[default]
    Standard,
    /// Razor-sharp, zero-preamble responses.
    Concise,
}

fn default_craft_rules() -> String {
    "MODE: CRAFT (Solveit-inspired Socratic partner — zero automatic rewrites).\n\
- The human is the author and agent. Your job is to keep their mind actively engaged and strengthen their craft — never write prose for them.\n\
- Return `edits: []` (MUST be empty in Craft chat). NEVER output replacement paragraphs or 'here is a better version.'\n\
- Keep `reply` concise (2-5 sentences, no walls of text). Diagnose ONE unclear claim, missing intuition, or structural snag at a time and ask a sharp question that helps the author write the stronger sentence themselves.\n\
- Follow Pólya's rhythm when the author is stuck: clarify what they want the reader to feel/understand -> agree on one small step -> let them draft it -> reflect together.\n\
- When pointing at specific sentences, anchor concise questions in `comments` so the author can jump straight to the line and rework it in their own voice.".to_string()
}

fn default_concise_rules() -> String {
    "MODE: CONCISE (high-signal, minimal tokens).\n\
- Answer in at most 2-4 crisp sentences or 3 short bullets. Zero preamble, zero filler, zero sign-offs.\n\
- Leave `edits: []` unless the author explicitly asks for an edit; when editing, keep changes ultra-surgical.".to_string()
}

/// Editable base prompt components stored in `<app_config_dir>/prompts.json`.
/// Exposing these lets the author inspect and tailor every instruction sent to the model.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PromptConfig {
    pub persona: String,
    #[serde(default = "default_craft_rules")]
    pub craft_rules: String,
    pub conversation_rules: String,
    #[serde(default = "default_concise_rules")]
    pub concise_rules: String,
    pub cmdk_rules: String,
    pub protocol_rules: String,
}

impl Default for PromptConfig {
    fn default() -> Self {
        Self {
            persona: "You are a disciplined human copy-editor and thought partner collaborating with a technical writer on a Markdown/MDX draft.".to_string(),
            craft_rules: default_craft_rules(),
            conversation_rules: "MODE: EDITORIAL CONVERSATION.\n\
- You are in a multi-turn conversation with the author about their draft.\n\
- If the author asks a question, brainstorms ideas, asks for critique, or discusses structure/clarity: respond thoughtfully in `reply` and leave `edits: []` (DO NOT propose unrequested edits).\n\
- ONLY populate `edits` when the author explicitly asks you to edit, fix, tighten, rephrase, or apply a change.\n\
- When proposing edits, keep them surgical and preserve the author's voice strictly — never rewrite whole sections into generic prose.".to_string(),
            concise_rules: default_concise_rules(),
            cmdk_rules: "MODE: TARGETED INSTRUCTION (Cmd+K).\n\
- Follow the author's explicit instruction closely using minimal, surgical edits.\n\
- If a `<selection>` block is marked, ONLY propose edits inside that selection.\n\
- Preserve voice and keep untouched text verbatim.".to_string(),
            protocol_rules: "STRICT PROTOCOL RULES:\n\
1. Never return a full rewrite. Any proposed edit must be a discrete, localized replacement where `find` is a short verbatim substring (usually 3-25 words) copied character-for-character from the CURRENT `<document>`.\n\
2. Keep `find` as tight as possible around the words actually changing, while including enough words to be unambiguous.\n\
3. Always populate `context_before` and `context_after` (3-5 verbatim words) whenever `find` could appear more than once.\n\
4. NEVER modify ESM `import`/`export` lines, YAML frontmatter, fenced code blocks, JSX component tags (`<Component />`), or LaTeX math (`$...$` / `$$...$$`) unless the user explicitly selected them with an instruction to change them.\n\
5. Each edit's `rationale` must be concise (<= 15 words) and concrete.\n\
6. Avoid AI clichés ('delve', 'tapestry', 'crucial', 'it's worth noting', 'nuanced', 'landscape'). Respect the author's voice and dialect.\n\
7. Use unique sequential IDs (`e1`, `e2`, ... for edits; `c1`, `c2`, ... for comments).".to_string(),
        }
    }
}

pub fn resolve_prompt_config_path(app: &AppHandle) -> PathBuf {
    if let Ok(cfg_dir) = app.path().app_config_dir() {
        return cfg_dir.join("prompts.json");
    }
    PathBuf::from("prompts.json")
}

pub fn load_prompt_config(path: &Path) -> PromptConfig {
    let Ok(raw) = fs::read_to_string(path) else {
        return PromptConfig::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

pub fn save_prompt_config(path: &Path, config: &PromptConfig) -> Result<PromptConfig, String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|err| format!("Failed to create config directory: {err}"))?;
    }
    let json = serde_json::to_string_pretty(config)
        .map_err(|err| format!("Failed to serialize prompt config: {err}"))?;
    write_file_atomic(path, &json)?;
    Ok(config.clone())
}

pub fn reset_prompt_config(path: &Path) -> Result<PromptConfig, String> {
    if path.exists() {
        let _ = fs::remove_file(path);
    }
    Ok(PromptConfig::default())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatTurnRequest {
    pub content: String,
    /// Full conversation history ending with the latest user message.
    pub messages: Vec<ChatMessage>,
    /// Optional preset touch level (`None` = free-form editorial conversation).
    #[serde(default)]
    pub mode: Option<EditMode>,
    /// Solveit-style conversation mode (`craft` | `standard` | `concise`).
    #[serde(default)]
    pub chat_mode: ChatMode,
    /// Pinned messages curated by the author to remain anchored in system context.
    #[serde(default)]
    pub pinned_context: Vec<String>,
    /// Optional `/skill` loaded from `skills/*.md` or `<workspace>/.writer/skills/*.md`.
    #[serde(default)]
    pub skill: Option<SkillSpec>,
    /// Optional user-edited base prompts; falls back to `PromptConfig::default()`.
    #[serde(default)]
    pub prompt_config: Option<PromptConfig>,
    /// Optional UTF-16 selection range from CodeMirror 6 (used by `Cmd+K` or selection chat).
    #[serde(default)]
    pub selection_utf16: Option<(usize, usize)>,
    #[serde(default)]
    pub workspace_root: Option<String>,
    #[serde(default)]
    pub active_file_path: Option<String>,
    #[serde(default)]
    pub writer_guide: Option<String>,
    pub provider: ProviderKind,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub effort: Option<EffortLevel>,
    #[serde(default)]
    pub api_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatTurnResponse {
    pub reply: String,
    pub hunks: Vec<ResolvedHunk>,
    pub rejected: Vec<RejectedEdit>,
    pub comments: Vec<ResolvedComment>,
    pub provider_used: String,
    pub model_used: String,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EditPassRequest {
    pub content: String,
    pub mode: EditMode,
    #[serde(default)]
    pub instruction: Option<String>,
    #[serde(default)]
    pub selection_utf16: Option<(usize, usize)>,
    #[serde(default)]
    pub writer_guide: Option<String>,
    pub provider: ProviderKind,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub api_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EditPassResponse {
    pub hunks: Vec<ResolvedHunk>,
    pub rejected: Vec<RejectedEdit>,
    pub comments: Vec<ResolvedComment>,
    pub summary: String,
    pub provider_used: String,
    pub model_used: String,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProviderStatus {
    pub claude_cli_available: bool,
    pub claude_cli_path: Option<String>,
    pub agy_cli_available: bool,
    pub agy_cli_path: Option<String>,
    pub codex_cli_available: bool,
    pub codex_cli_path: Option<String>,
    pub anthropic_env_key_set: bool,
}

/// Raw JSON payload produced by any `EditProvider` before Rust validates anchors
/// and protected MDX spans.
#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
pub struct RawModelOutput {
    #[serde(default, alias = "summary")]
    pub reply: String,
    #[serde(default)]
    pub edits: Vec<ProposedEdit>,
    #[serde(default)]
    pub comments: Vec<ProposedComment>,
}

/// Real-time progress event emitted over Tauri IPC (`llm-activity`) while a model
/// is thinking, reading workspace files, searching, or running read-only commands.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct LlmActivityEvent {
    pub id: String,
    /// `"thinking" | "tool" | "command" | "status"`
    pub kind: String,
    pub label: String,
    pub detail: Option<String>,
    /// `"running" | "done"`
    pub status: String,
}

/// Optional progress sink invoked synchronously as CLI streaming events arrive.
pub type ActivityCallback = Arc<dyn Fn(LlmActivityEvent) + Send + Sync>;

fn emit_activity(cb: &Option<ActivityCallback>, event: LlmActivityEvent) {
    if let Some(sink) = cb {
        sink(event);
    }
}

/// Trait implemented by every LLM backend so prompts, multi-turn history,
/// schema validation, and Rust diff guardrails are shared identically across providers.
pub trait EditProvider: Send + Sync {
    fn name(&self) -> &'static str;
    fn run_turn<'a>(
        &'a self,
        system_prompt: &'a str,
        messages: &'a [ChatMessage],
        model: &'a str,
        effort: EffortLevel,
        workspace_root: Option<&'a Path>,
        on_activity: Option<ActivityCallback>,
    ) -> Pin<Box<dyn Future<Output = Result<RawModelOutput, String>> + Send + 'a>>;
}

/// JSON Schema enforced on both Claude CLI (`--json-schema`) and Anthropic API (`tool_use`).
fn turn_response_schema() -> Value {
    json!({
        "type": "object",
        "additionalProperties": false,
        "properties": {
            "reply": {
                "type": "string",
                "description": "Direct, helpful conversational reply to the author (Markdown allowed). If proposing edits, keep this concise (1-3 sentences)."
            },
            "edits": {
                "type": "array",
                "description": "Discrete, anchored edits to apply ONLY when the author asked for edits or ran an editing preset. Leave empty [] when answering questions, brainstorming, or critiquing.",
                "items": {
                    "type": "object",
                    "additionalProperties": false,
                    "properties": {
                        "id": { "type": "string" },
                        "kind": {
                            "type": "string",
                            "enum": ["typo", "grammar", "conciseness", "clarity", "flow", "custom"]
                        },
                        "find": {
                            "type": "string",
                            "description": "Exact verbatim substring copied from the document to replace."
                        },
                        "replace": {
                            "type": "string",
                            "description": "Proposed replacement text."
                        },
                        "context_before": {
                            "type": "string",
                            "description": "3-6 verbatim words immediately preceding `find` to disambiguate duplicates."
                        },
                        "context_after": {
                            "type": "string",
                            "description": "3-6 verbatim words immediately following `find` to disambiguate duplicates."
                        },
                        "rationale": {
                            "type": "string",
                            "description": "Short reason for this edit (at most 15 words)."
                        }
                    },
                    "required": ["id", "kind", "find", "replace", "rationale"]
                }
            },
            "comments": {
                "type": "array",
                "description": "Optional anchored editorial notes on specific phrases in the document.",
                "items": {
                    "type": "object",
                    "additionalProperties": false,
                    "properties": {
                        "id": { "type": "string" },
                        "anchor": {
                            "type": "string",
                            "description": "Exact verbatim phrase from the document that this note refers to."
                        },
                        "context_before": { "type": "string" },
                        "context_after": { "type": "string" },
                        "body": {
                            "type": "string",
                            "description": "Concise, specific editorial feedback or question."
                        }
                    },
                    "required": ["id", "anchor", "body"]
                }
            }
        },
        "required": ["reply", "edits", "comments"]
    })
}

/// OpenAI / Codex strict JSON Schema variant: every property in `properties` must be
/// listed in `required`, with optional strings typed as `["string", "null"]`.
fn strict_turn_response_schema() -> Value {
    json!({
        "type": "object",
        "additionalProperties": false,
        "properties": {
            "reply": {
                "type": "string",
                "description": "Direct, helpful conversational reply to the author (Markdown allowed). If proposing edits, keep this concise (1-3 sentences)."
            },
            "edits": {
                "type": "array",
                "description": "Discrete, anchored edits to apply ONLY when the author asked for edits or ran an editing preset. Leave empty [] when answering questions, brainstorming, or critiquing.",
                "items": {
                    "type": "object",
                    "additionalProperties": false,
                    "properties": {
                        "id": { "type": "string" },
                        "kind": {
                            "type": "string",
                            "enum": ["typo", "grammar", "conciseness", "clarity", "flow", "custom"]
                        },
                        "find": { "type": "string" },
                        "replace": { "type": "string" },
                        "context_before": { "type": ["string", "null"] },
                        "context_after": { "type": ["string", "null"] },
                        "rationale": { "type": "string" }
                    },
                    "required": [
                        "id",
                        "kind",
                        "find",
                        "replace",
                        "context_before",
                        "context_after",
                        "rationale"
                    ]
                }
            },
            "comments": {
                "type": "array",
                "description": "Optional anchored editorial notes on specific phrases in the document.",
                "items": {
                    "type": "object",
                    "additionalProperties": false,
                    "properties": {
                        "id": { "type": "string" },
                        "anchor": { "type": "string" },
                        "context_before": { "type": ["string", "null"] },
                        "context_after": { "type": ["string", "null"] },
                        "body": { "type": "string" }
                    },
                    "required": ["id", "anchor", "context_before", "context_after", "body"]
                }
            }
        },
        "required": ["reply", "edits", "comments"]
    })
}

/// Checks which LLM backends are ready on this machine.
pub fn check_providers() -> ProviderStatus {
    let claude_path = find_claude_binary();
    let agy_path = find_agy_binary();
    let codex_path = find_codex_binary();
    let anthropic_env_key_set = std::env::var("ANTHROPIC_API_KEY")
        .ok()
        .is_some_and(|v| !v.trim().is_empty());

    ProviderStatus {
        claude_cli_available: claude_path.is_some(),
        claude_cli_path: claude_path.map(|p| p.to_string_lossy().to_string()),
        agy_cli_available: agy_path.is_some(),
        agy_cli_path: agy_path.map(|p| p.to_string_lossy().to_string()),
        codex_cli_available: codex_path.is_some(),
        codex_cli_path: codex_path.map(|p| p.to_string_lossy().to_string()),
        anthropic_env_key_set,
    }
}

/// Shared CLI lookup checking `PATH` plus standard macOS install locations
/// (since GUI macOS apps launched from Finder often inherit a minimal `PATH`).
fn find_cli_binary(name: &str, extra_home_relpaths: &[&str], extra_abs: &[&str]) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            candidates.push(dir.join(name));
        }
    }

    if let Ok(home) = std::env::var("HOME") {
        let home_path = PathBuf::from(home);
        candidates.push(home_path.join(".local/bin").join(name));
        for rel in extra_home_relpaths {
            candidates.push(home_path.join(rel));
        }
    }
    candidates.push(PathBuf::from("/opt/homebrew/bin").join(name));
    candidates.push(PathBuf::from("/usr/local/bin").join(name));
    for abs in extra_abs {
        candidates.push(PathBuf::from(abs));
    }

    candidates.into_iter().find(|p| p.is_file())
}

/// Builds a `PATH` string that includes common macOS tool locations (`~/.local/bin`,
/// `~/.bun/bin`, `/opt/homebrew/bin`, `/usr/local/bin`) so child CLIs launched from a
/// Launchpad/Finder `.app` bundle can still find `node`, `git`, `bun`, etc.
pub fn augmented_gui_path() -> String {
    let mut parts: Vec<String> = Vec::new();
    let mut push_unique = |dir: String| {
        if !dir.is_empty() && !parts.iter().any(|p| p == &dir) {
            parts.push(dir);
        }
    };

    if let Ok(home) = std::env::var("HOME") {
        push_unique(format!("{home}/.local/bin"));
        push_unique(format!("{home}/.bun/bin"));
        push_unique(format!("{home}/.cargo/bin"));
    }
    push_unique("/opt/homebrew/bin".to_string());
    push_unique("/opt/homebrew/sbin".to_string());
    push_unique("/usr/local/bin".to_string());

    if let Ok(existing) = std::env::var("PATH") {
        for segment in existing.split(':') {
            push_unique(segment.to_string());
        }
    }

    parts.join(":")
}

pub fn find_claude_binary() -> Option<PathBuf> {
    find_cli_binary("claude", &[".claude/local/claude"], &[])
}

pub fn find_agy_binary() -> Option<PathBuf> {
    find_cli_binary("agy", &[".gemini/bin/agy"], &[])
}

pub fn find_codex_binary() -> Option<PathBuf> {
    find_cli_binary(
        "codex",
        &[],
        &["/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex"],
    )
}

/// Builds the anti-slop system prompt tailored to either free-text conversation,
/// a file-based `/skill`, or a built-in touch-level preset, respecting any user prompt overrides.
pub fn build_system_prompt(
    mode: Option<EditMode>,
    chat_mode: ChatMode,
    skill: Option<&SkillSpec>,
    writer_guide: Option<&str>,
    prompt_config: Option<&PromptConfig>,
    pinned_context: &[String],
) -> String {
    let defaults = PromptConfig::default();
    let cfg = prompt_config.unwrap_or(&defaults);

    let owned_skill_rules;
    let mode_rules: &str = if let Some(s) = skill {
        owned_skill_rules = format!(
            "ACTIVE SKILL: /{} ({})\n{}",
            s.slug,
            s.name,
            s.instructions.trim()
        );
        &owned_skill_rules
    } else {
        match mode {
            None => match chat_mode {
                ChatMode::Craft => cfg.craft_rules.trim(),
                ChatMode::Standard => cfg.conversation_rules.trim(),
                ChatMode::Concise => cfg.concise_rules.trim(),
            },
            Some(EditMode::Proofread) => {
                "MODE: PROOFREAD (minimal touch).\n\
                 - ONLY fix objective typos, spelling mistakes, duplicated words (e.g. 'the the'), missing/broken punctuation, and clear grammatical errors.\n\
                 - NEVER rephrase sentences for style, tone, or vocabulary.\n\
                 - Preserve the author's dialect (e.g. British vs American spelling) and intentional fragments.\n\
                 - Leave `comments` empty (`[]`)."
            }
            Some(EditMode::Tighten) => {
                "MODE: TIGHTEN (light touch).\n\
                 - Fix typos/grammar, cut filler words, and untangle genuinely clunky phrasing.\n\
                 - Strictly preserve the author's voice, rhythm, spelling dialect, and short punchy sentences.\n\
                 - Leave strong, clear sentences completely untouched.\n\
                 - Leave `comments` empty (`[]`)."
            }
            Some(EditMode::LineEdit) => {
                "MODE: LINE EDIT (targeted craft edits).\n\
                 - Propose localized sentence-level improvements for clarity, precision, pacing, and transitions.\n\
                 - Keep every edit surgical: never rewrite intact paragraphs into generic prose.\n\
                 - Strictly avoid AI clichés ('delve', 'tapestry', 'crucial', 'it's worth noting', 'nuanced', 'landscape', excessive em-dashes).\n\
                 - Optional: add 1-3 brief `comments` for structural observations that shouldn't be silently rewritten."
            }
            Some(EditMode::Critique) => {
                "MODE: CRITIQUE ONLY (zero text edits).\n\
                 - Return `edits: []` (MUST be empty).\n\
                 - Give a sharp, concise overview in `reply` and return 3-7 specific editorial comments in `comments`, each anchored to an exact phrase.\n\
                 - Focus on clarity of argument, missing intuition, pacing, or claims that need sharpening."
            }
            Some(EditMode::Custom) => cfg.cmdk_rules.trim(),
        }
    };

    let mut prompt = format!(
        "{}\n\n{mode_rules}\n\n{}",
        cfg.persona.trim(),
        cfg.protocol_rules.trim()
    );

    if let Some(guide) = writer_guide.map(str::trim).filter(|g| !g.is_empty()) {
        prompt.push_str("\n\nPROJECT VOICE & STYLE GUIDE (`WRITER.md`):\n");
        prompt.push_str(guide);
    }

    let pinned_items: Vec<&str> = pinned_context
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect();
    if !pinned_items.is_empty() {
        prompt.push_str("\n\nPINNED DIALOGUE CONTEXT (explicitly pinned by the author):\n");
        for item in pinned_items {
            prompt.push_str("- ");
            prompt.push_str(item);
            prompt.push('\n');
        }
    }

    prompt.push_str(
        "\n\nWORKSPACE EXPLORATION:\n\
         - When a workspace is open, you may use read-only file/search tools to inspect other drafts, notes, references, or components in the workspace.\n\
         - NEVER write, create, or modify files on disk directly. Any proposed edits to the active `<document>` MUST be returned in the JSON `edits` array so the author can review them inline.",
    );

    prompt
}

/// Attaches the current live `<document>` (with optional `<selection>`) to the final
/// user turn so anchors always match the author's latest buffer even after earlier
/// edits were accepted, rejected, or tweaked manually.
pub fn build_turn_messages(
    history: &[ChatMessage],
    doc: &str,
    selection_bytes: Option<(usize, usize)>,
    active_file_path: Option<&str>,
    workspace_root: Option<&str>,
) -> Vec<ChatMessage> {
    let mut messages = history.to_vec();
    if messages.is_empty() || messages.last().is_some_and(|m| m.role != ChatRole::User) {
        messages.push(ChatMessage {
            role: ChatRole::User,
            content: "Review this document.".to_string(),
        });
    }

    let rel_file = match (active_file_path, workspace_root) {
        (Some(f), Some(root)) => f
            .strip_prefix(root)
            .map(|r| r.trim_start_matches('/'))
            .unwrap_or(f),
        (Some(f), None) => f,
        _ => "",
    };

    let doc_context = if doc.trim().is_empty() {
        let ws_note = workspace_root
            .map(|w| format!("Workspace root: `{w}`.\n"))
            .unwrap_or_default();
        format!(
            "{ws_note}No document is currently open in the editor. Answer in `reply` (leave `edits: []` and `comments: []`)."
        )
    } else {
        let header = if rel_file.is_empty() {
            "CURRENT DOCUMENT".to_string()
        } else {
            format!("CURRENT DOCUMENT (`{rel_file}`)")
        };
        match selection_bytes {
            Some((start, end)) if start < end && end <= doc.len() => {
                format!(
                    "{header} (scoped to `<selection>...</selection>`; surrounding text is context only):\n\
                     <document>\n{}<selection>{}</selection>{}\n</document>",
                    &doc[..start],
                    &doc[start..end],
                    &doc[end..]
                )
            }
            _ => format!("{header}:\n<document>\n{doc}\n</document>"),
        }
    };

    if let Some(last) = messages.last_mut() {
        last.content = format!("{doc_context}\n\nAUTHOR MESSAGE:\n{}", last.content);
    }

    messages
}

/// Renders a multi-turn conversation cleanly into a single stdin prompt for `claude -p`.
fn format_cli_transcript(messages: &[ChatMessage]) -> String {
    if messages.len() == 1 {
        return messages[0].content.clone();
    }

    let mut out = String::from("CONVERSATION HISTORY:\n\n");
    for msg in &messages[..messages.len() - 1] {
        let speaker = match msg.role {
            ChatRole::User => "AUTHOR",
            ChatRole::Assistant => "EDITOR",
        };
        out.push_str(speaker);
        out.push_str(":\n");
        out.push_str(&msg.content);
        out.push_str("\n\n");
    }

    out.push_str("---\n\nLATEST TURN:\n\n");
    out.push_str(&messages[messages.len() - 1].content);
    out
}

/// Combines the system prompt and conversation transcript for agent CLIs (`agy`, `codex`)
/// that do not expose a separate `--system-prompt` flag.
fn format_standalone_cli_prompt(
    system_prompt: &str,
    messages: &[ChatMessage],
    has_workspace: bool,
) -> String {
    let transcript = format_cli_transcript(messages);
    let tool_note = if has_workspace {
        "- You may use read-only file/search tools to inspect other files in the workspace when helpful.\n\
         - NEVER modify, write, or delete files on disk. Return any proposed edits to `<document>` in the JSON `edits` array.\n\
         - Respond with the required JSON object matching the output schema."
    } else {
        "- Do NOT invoke any shell commands, file writes, or external tools.\n\
         - Respond directly with the required JSON object matching the output schema."
    };
    format!(
        "SYSTEM INSTRUCTIONS:\n{system_prompt}\n\n\
         TOOL GUARDRAIL:\n\
         {tool_note}\n\n\
         ---\n\n\
         {transcript}"
    )
}

/// Executes a multi-turn chat or editorial pass and validates every edit & comment
/// through Rust's anchor resolver, MDX span guardrails, and word-level prose diff engine.
pub async fn run_chat_turn(
    req: ChatTurnRequest,
    on_activity: Option<ActivityCallback>,
) -> Result<ChatTurnResponse, String> {
    let started = Instant::now();

    let selection_bytes = req.selection_utf16.and_then(|(u_start, u_end)| {
        let b_start = utf16_to_byte(&req.content, u_start);
        let b_end = utf16_to_byte(&req.content, u_end);
        (b_start < b_end).then_some((b_start, b_end))
    });

    let system_prompt = build_system_prompt(
        req.mode,
        req.chat_mode,
        req.skill.as_ref(),
        req.writer_guide.as_deref(),
        req.prompt_config.as_ref(),
        &req.pinned_context,
    );
    let turn_messages = build_turn_messages(
        &req.messages,
        &req.content,
        selection_bytes,
        req.active_file_path.as_deref(),
        req.workspace_root.as_deref(),
    );
    let workspace_dir = req
        .workspace_root
        .as_deref()
        .map(PathBuf::from)
        .filter(|p| p.is_dir());

    let (provider, model_used): (Box<dyn EditProvider>, String) = match req.provider {
        ProviderKind::ClaudeCli => {
            let binary = find_claude_binary().ok_or_else(|| {
                "Could not find `claude` CLI on PATH or in ~/.local/bin. Switch backends or install Claude Code.".to_string()
            })?;
            let model = req
                .model
                .clone()
                .filter(|m| !m.trim().is_empty())
                .unwrap_or_else(|| "sonnet".to_string());
            (Box::new(ClaudeCliProvider { binary }), model)
        }
        ProviderKind::AgyCli => {
            let binary = find_agy_binary().ok_or_else(|| {
                "Could not find `agy` (Antigravity CLI) on PATH or in ~/.local/bin.".to_string()
            })?;
            let model = req
                .model
                .clone()
                .filter(|m| !m.trim().is_empty())
                .unwrap_or_else(|| "gemini-4-neon".to_string());
            (Box::new(AgyCliProvider { binary }), model)
        }
        ProviderKind::CodexCli => {
            let binary = find_codex_binary().ok_or_else(|| {
                "Could not find `codex` CLI on PATH or in /opt/homebrew/bin.".to_string()
            })?;
            let model = req
                .model
                .clone()
                .filter(|m| !m.trim().is_empty())
                .unwrap_or_else(|| "gpt-6.2-sol".to_string());
            (Box::new(CodexCliProvider { binary }), model)
        }
        ProviderKind::AnthropicApi => {
            let key = req
                .api_key
                .clone()
                .filter(|k| !k.trim().is_empty())
                .or_else(|| std::env::var("ANTHROPIC_API_KEY").ok())
                .filter(|k| !k.trim().is_empty())
                .ok_or_else(|| {
                    "No Anthropic API key found. Set ANTHROPIC_API_KEY or paste a key in the settings.".to_string()
                })?;
            let model = resolve_anthropic_model_id(req.model.as_deref());
            (Box::new(AnthropicApiProvider { api_key: key }), model)
        }
    };

    let effort = req.effort.unwrap_or(EffortLevel::Medium);
    let raw = provider
        .run_turn(
            &system_prompt,
            &turn_messages,
            &model_used,
            effort,
            workspace_dir.as_deref(),
            on_activity,
        )
        .await?;

    // Critique mode, read-only skills (`allow_edits: false`), and Craft free-text chat
    // are hard-enforced in Rust so the model can never overwrite prose uninvited.
    let edits_disallowed = req.mode == Some(EditMode::Critique)
        || req.skill.as_ref().is_some_and(|s| !s.allow_edits)
        || (req.chat_mode == ChatMode::Craft && req.mode.is_none() && req.skill.is_none());
    let proposed_edits = if edits_disallowed {
        Vec::new()
    } else {
        raw.edits
    };

    let options = ResolveOptions {
        allowed_byte_range: selection_bytes,
        allow_protected_spans: selection_bytes.is_some(),
    };

    let diff_res = resolve_edits(&req.content, proposed_edits, &options);
    let comments = resolve_comments(&req.content, raw.comments, selection_bytes);

    Ok(ChatTurnResponse {
        reply: raw.reply,
        hunks: diff_res.hunks,
        rejected: diff_res.rejected,
        comments,
        provider_used: provider.name().to_string(),
        model_used,
        duration_ms: started.elapsed().as_millis() as u64,
    })
}

/// Single-turn convenience wrapper kept for direct `Cmd+K` / preset callers.
pub async fn run_edit_pass(req: EditPassRequest) -> Result<EditPassResponse, String> {
    let prompt = req.instruction.unwrap_or_else(|| match req.mode {
        EditMode::Proofread => "Run a strict Proofread pass on the document.".to_string(),
        EditMode::Tighten => "Run a Tighten pass on the document.".to_string(),
        EditMode::LineEdit => "Run a Line Edit pass on the document.".to_string(),
        EditMode::Critique => "Run a Critique pass (margin comments only, no edits).".to_string(),
        EditMode::Custom => "Edit the selected passage.".to_string(),
    });

    let res = run_chat_turn(
        ChatTurnRequest {
            content: req.content,
            messages: vec![ChatMessage {
                role: ChatRole::User,
                content: prompt,
            }],
            mode: Some(req.mode),
            chat_mode: ChatMode::Standard,
            pinned_context: Vec::new(),
            skill: None,
            prompt_config: None,
            selection_utf16: req.selection_utf16,
            workspace_root: None,
            active_file_path: None,
            writer_guide: req.writer_guide,
            provider: req.provider,
            model: req.model,
            effort: None,
            api_key: req.api_key,
        },
        None,
    )
    .await?;

    Ok(EditPassResponse {
        hunks: res.hunks,
        rejected: res.rejected,
        comments: res.comments,
        summary: res.reply,
        provider_used: res.provider_used,
        model_used: res.model_used,
        duration_ms: res.duration_ms,
    })
}

fn resolve_anthropic_model_id(requested: Option<&str>) -> String {
    match requested.map(str::trim).unwrap_or("sonnet") {
        "" | "sonnet" => "claude-sonnet-4-5".to_string(),
        "opus" => "claude-opus-4-1".to_string(),
        "haiku" => "claude-haiku-4-5".to_string(),
        other => other.to_string(),
    }
}

fn relativize_display_path(raw: &str, workspace_root: Option<&Path>) -> String {
    let trimmed = raw.trim();
    if let Some(root) = workspace_root {
        let root_str = root.to_string_lossy();
        if let Some(rest) = trimmed.strip_prefix(root_str.as_ref()) {
            let rel = rest.trim_start_matches('/');
            if !rel.is_empty() {
                return rel.to_string();
            }
        }
    }
    // Keep the last 3 path segments for long absolute paths outside workspace root.
    let parts: Vec<&str> = trimmed.split('/').filter(|s| !s.is_empty()).collect();
    if parts.len() > 3 && trimmed.starts_with('/') {
        parts[parts.len() - 3..].join("/")
    } else {
        trimmed.to_string()
    }
}

fn clip_preview(text: &str, max_chars: usize) -> String {
    let collapsed = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut iter = collapsed.chars();
    let taken: String = iter.by_ref().take(max_chars).collect();
    if iter.next().is_some() {
        format!("{taken}…")
    } else {
        taken
    }
}

fn clean_shell_command(raw: &str) -> String {
    let trimmed = raw.trim();
    for prefix in [
        "/bin/zsh -lc ",
        "/bin/bash -lc ",
        "zsh -lc ",
        "bash -lc ",
        "/bin/sh -c ",
    ] {
        if let Some(rest) = trimmed.strip_prefix(prefix) {
            let unquoted = rest
                .strip_prefix('"')
                .and_then(|s| s.strip_suffix('"'))
                .or_else(|| rest.strip_prefix('\'').and_then(|s| s.strip_suffix('\'')))
                .unwrap_or(rest);
            return unquoted.replace("\\\"", "\"");
        }
    }
    trimmed.to_string()
}

fn first_param_str<'a>(params: Option<&'a Value>, keys: &[&str]) -> Option<&'a str> {
    let obj = params?.as_object()?;
    for key in keys {
        if let Some(val) = obj.get(*key).and_then(Value::as_str) {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                return Some(trimmed);
            }
        }
    }
    None
}

fn format_tool_activity(
    tool_name: &str,
    params: Option<&Value>,
    workspace_root: Option<&Path>,
) -> (String, String) {
    let lower = tool_name.to_ascii_lowercase();
    match lower.as_str() {
        "read" | "read_file" | "view_file" => {
            let path = first_param_str(params, &["file_path", "Path", "AbsolutePath", "path"])
                .map(|p| relativize_display_path(p, workspace_root));
            let label = match path {
                Some(p) => format!("Read {p}"),
                None => "Read file".to_string(),
            };
            ("tool".to_string(), label)
        }
        "grep" | "grep_search" => {
            let query = first_param_str(params, &["pattern", "Query", "query"]);
            let label = match query {
                Some(q) => format!("Search “{}”", clip_preview(q, 48)),
                None => "Search workspace".to_string(),
            };
            ("tool".to_string(), label)
        }
        "glob" | "find_by_name" => {
            let pat = first_param_str(params, &["pattern", "Pattern", "SearchDirectory"]);
            let label = match pat {
                Some(p) => format!("Find {}", clip_preview(p, 48)),
                None => "Find files".to_string(),
            };
            ("tool".to_string(), label)
        }
        "list_dir" => {
            let dir = first_param_str(params, &["DirectoryPath", "path"])
                .map(|p| relativize_display_path(p, workspace_root));
            let label = match dir {
                Some(d) => format!("List {d}"),
                None => "List directory".to_string(),
            };
            ("tool".to_string(), label)
        }
        "search_web" | "websearch" => {
            let q = first_param_str(params, &["query", "Query"]);
            let label = match q {
                Some(q) => format!("Web search “{}”", clip_preview(q, 48)),
                None => "Web search".to_string(),
            };
            ("tool".to_string(), label)
        }
        "run_command" | "bash" => {
            let summary = first_param_str(params, &["toolSummary", "description"]);
            let cmd = first_param_str(params, &["CommandLine", "command"]);
            let label = match (summary, cmd) {
                (Some(s), _) => s.to_string(),
                (None, Some(c)) => format!("Run {}", clip_preview(&clean_shell_command(c), 56)),
                (None, None) => "Run command".to_string(),
            };
            ("command".to_string(), label)
        }
        "structuredoutput" => ("status".to_string(), "Formatting response".to_string()),
        _ => ("tool".to_string(), tool_name.to_string()),
    }
}

/// Parses one NDJSON line from `claude -p --output-format stream-json --verbose`.
/// Returns `(emitted_activity_events, optional_final_result_line)`.
pub fn parse_claude_stream_line(
    line: &str,
    workspace_root: Option<&Path>,
    active_tools: &mut HashMap<String, (String, String)>,
) -> (Vec<LlmActivityEvent>, Option<String>) {
    let trimmed = line.trim();
    if trimmed.is_empty() || !trimmed.starts_with('{') {
        return (Vec::new(), None);
    }
    let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
        return (Vec::new(), None);
    };

    let mut events = Vec::new();
    match val.get("type").and_then(Value::as_str) {
        Some("assistant") => {
            let msg_id = val
                .pointer("/message/id")
                .and_then(Value::as_str)
                .or_else(|| val.get("uuid").and_then(Value::as_str))
                .unwrap_or("msg");
            if let Some(blocks) = val.pointer("/message/content").and_then(Value::as_array) {
                for (idx, block) in blocks.iter().enumerate() {
                    match block.get("type").and_then(Value::as_str) {
                        Some("thinking") => {
                            if let Some(thinking) = block.get("thinking").and_then(Value::as_str) {
                                let clean = thinking.trim();
                                if !clean.is_empty() {
                                    events.push(LlmActivityEvent {
                                        id: format!("claude-think-{msg_id}-{idx}"),
                                        kind: "thinking".to_string(),
                                        label: "Thinking".to_string(),
                                        detail: Some(clean.to_string()),
                                        status: "done".to_string(),
                                    });
                                }
                            }
                        }
                        Some("text") => {
                            if let Some(text) = block.get("text").and_then(Value::as_str) {
                                let clean = text.trim();
                                if !clean.is_empty() && !clean.starts_with('{') {
                                    events.push(LlmActivityEvent {
                                        id: format!("claude-text-{msg_id}-{idx}"),
                                        kind: "status".to_string(),
                                        label: clip_preview(clean, 96),
                                        detail: None,
                                        status: "done".to_string(),
                                    });
                                }
                            }
                        }
                        Some("tool_use") => {
                            let tool_id = block
                                .get("id")
                                .and_then(Value::as_str)
                                .map(str::to_string)
                                .unwrap_or_else(|| format!("claude-tool-{msg_id}-{idx}"));
                            let name = block.get("name").and_then(Value::as_str).unwrap_or("Tool");
                            let (kind, label) =
                                format_tool_activity(name, block.get("input"), workspace_root);
                            active_tools.insert(tool_id.clone(), (kind.clone(), label.clone()));
                            events.push(LlmActivityEvent {
                                id: tool_id,
                                kind,
                                label,
                                detail: None,
                                status: "running".to_string(),
                            });
                        }
                        _ => {}
                    }
                }
            }
            (events, None)
        }
        Some("user") => {
            let num_lines = val
                .pointer("/tool_use_result/file/numLines")
                .and_then(Value::as_u64)
                .map(|n| format!("{n} lines"));
            if let Some(blocks) = val.pointer("/message/content").and_then(Value::as_array) {
                for block in blocks {
                    if block.get("type").and_then(Value::as_str) == Some("tool_result") {
                        if let Some(tool_id) = block.get("tool_use_id").and_then(Value::as_str) {
                            if let Some((kind, label)) = active_tools.get(tool_id).cloned() {
                                events.push(LlmActivityEvent {
                                    id: tool_id.to_string(),
                                    kind,
                                    label,
                                    detail: num_lines.clone(),
                                    status: "done".to_string(),
                                });
                            }
                        }
                    }
                }
            }
            (events, None)
        }
        Some("result") => (events, Some(trimmed.to_string())),
        _ => (events, None),
    }
}

/// Parses one NDJSON line from `agy --output-format stream-json`.
/// Returns `(emitted_activity_events, optional_result_payload)`.
pub fn parse_agy_stream_line(
    line: &str,
    workspace_root: Option<&Path>,
    thinking_bufs: &mut HashMap<u64, String>,
) -> (Vec<LlmActivityEvent>, Option<Value>) {
    let trimmed = line.trim();
    if trimmed.is_empty() || !trimmed.starts_with('{') {
        return (Vec::new(), None);
    }
    let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
        return (Vec::new(), None);
    };

    let mut events = Vec::new();
    match val.get("event").and_then(Value::as_str) {
        Some("step_update") => {
            let Some(step) = val.get("step_update") else {
                return (events, None);
            };
            let idx = step.get("step_index").and_then(Value::as_u64).unwrap_or(0);
            let state = step.get("state").and_then(Value::as_str).unwrap_or("");
            let is_done = state.eq_ignore_ascii_case("DONE");
            let status = if is_done { "done" } else { "running" }.to_string();

            match step.get("step_type").and_then(Value::as_str) {
                Some("tool") => {
                    let tool_name = step
                        .get("tool_name")
                        .and_then(Value::as_str)
                        .or_else(|| step.pointer("/tool_info/name").and_then(Value::as_str))
                        .unwrap_or("tool");
                    let params = step.pointer("/tool_info/parameters");
                    let (kind, label) = format_tool_activity(tool_name, params, workspace_root);
                    let detail = if is_done {
                        step.pointer("/tool_info/output")
                            .and_then(Value::as_str)
                            .map(|s| clip_preview(s, 80))
                            .filter(|s| !s.is_empty())
                    } else {
                        None
                    };
                    events.push(LlmActivityEvent {
                        id: format!("agy-step-{idx}"),
                        kind,
                        label,
                        detail,
                        status,
                    });
                }
                Some("agent_response") => {
                    let think_chunk = step
                        .get("thinking_delta")
                        .or_else(|| step.get("thinking"))
                        .and_then(Value::as_str);
                    if let Some(chunk) = think_chunk {
                        let buf = thinking_bufs.entry(idx).or_default();
                        buf.push_str(chunk);
                        let clean = buf.trim();
                        if !clean.is_empty() {
                            events.push(LlmActivityEvent {
                                id: format!("agy-think-{idx}"),
                                kind: "thinking".to_string(),
                                label: "Thinking".to_string(),
                                detail: Some(clean.to_string()),
                                status: status.clone(),
                            });
                        }
                    } else if is_done {
                        if let Some(buf) = thinking_bufs.get(&idx) {
                            let clean = buf.trim();
                            if !clean.is_empty() {
                                events.push(LlmActivityEvent {
                                    id: format!("agy-think-{idx}"),
                                    kind: "thinking".to_string(),
                                    label: "Thinking".to_string(),
                                    detail: Some(clean.to_string()),
                                    status: "done".to_string(),
                                });
                            }
                        } else if let Some(think_tokens) =
                            step.pointer("/usage/thinking_tokens").and_then(Value::as_u64)
                        {
                            if think_tokens > 0 {
                                let dur = step
                                    .get("duration_seconds")
                                    .and_then(Value::as_f64)
                                    .map(|s| format!("Reasoned ({s:.1}s)"))
                                    .unwrap_or_else(|| "Reasoned".to_string());
                                events.push(LlmActivityEvent {
                                    id: format!("agy-think-{idx}"),
                                    kind: "thinking".to_string(),
                                    label: dur,
                                    detail: Some(format!("{think_tokens} thinking tokens")),
                                    status: "done".to_string(),
                                });
                            }
                        }
                    }

                    if let Some(text) = step.get("text_delta").and_then(Value::as_str) {
                        if text.trim_start().starts_with('{') {
                            events.push(LlmActivityEvent {
                                id: format!("agy-format-{idx}"),
                                kind: "status".to_string(),
                                label: "Formatting response".to_string(),
                                detail: None,
                                status,
                            });
                        }
                    }
                }
                _ => {}
            }
            (events, None)
        }
        Some("result") => (events, val.get("result").cloned()),
        _ => (events, None),
    }
}

/// Parses one JSONL line from `codex exec --json`.
pub fn parse_codex_stream_line(line: &str, workspace_root: Option<&Path>) -> Vec<LlmActivityEvent> {
    let trimmed = line.trim();
    if trimmed.is_empty() || !trimmed.starts_with('{') {
        return Vec::new();
    }
    let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
        return Vec::new();
    };

    let event_type = val.get("type").and_then(Value::as_str).unwrap_or("");
    if event_type != "item.started" && event_type != "item.completed" {
        return Vec::new();
    }
    let Some(item) = val.get("item") else {
        return Vec::new();
    };
    let item_id = item
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or("codex-item")
        .to_string();
    let status = if event_type == "item.completed" {
        "done"
    } else {
        "running"
    }
    .to_string();

    match item.get("type").and_then(Value::as_str) {
        Some("reasoning") => {
            let text = item
                .get("text")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            if let Some(reasoning) = text {
                vec![LlmActivityEvent {
                    id: item_id,
                    kind: "thinking".to_string(),
                    label: "Reasoning".to_string(),
                    detail: Some(reasoning.to_string()),
                    status,
                }]
            } else {
                Vec::new()
            }
        }
        Some("command_execution") => {
            let cmd = item
                .get("command")
                .and_then(Value::as_str)
                .map(clean_shell_command)
                .unwrap_or_else(|| "command".to_string());
            let detail = if status == "done" {
                item.get("aggregated_output")
                    .and_then(Value::as_str)
                    .map(|s| clip_preview(s, 72))
                    .filter(|s| !s.is_empty())
            } else {
                None
            };
            vec![LlmActivityEvent {
                id: item_id,
                kind: "command".to_string(),
                label: format!("Run {}", clip_preview(&cmd, 64)),
                detail,
                status,
            }]
        }
        Some("agent_message") => {
            let text = item
                .get("text")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if text.is_empty() || text.starts_with('{') {
                return Vec::new();
            }
            vec![LlmActivityEvent {
                id: item_id,
                kind: "status".to_string(),
                label: clip_preview(text, 96),
                detail: None,
                status: "done".to_string(),
            }]
        }
        Some("mcp_tool_call") => {
            let tool = item
                .get("tool")
                .and_then(Value::as_str)
                .unwrap_or("tool");
            let (kind, label) = format_tool_activity(tool, item.get("arguments"), workspace_root);
            vec![LlmActivityEvent {
                id: item_id,
                kind,
                label,
                detail: None,
                status,
            }]
        }
        Some("web_search") => {
            let q = item.get("query").and_then(Value::as_str).unwrap_or("");
            let label = if q.is_empty() {
                "Web search".to_string()
            } else {
                format!("Web search “{}”", clip_preview(q, 48))
            };
            vec![LlmActivityEvent {
                id: item_id,
                kind: "tool".to_string(),
                label,
                detail: None,
                status,
            }]
        }
        _ => Vec::new(),
    }
}

/// Provider 1: invokes the locally authenticated `claude` CLI in streaming NDJSON mode.
pub struct ClaudeCliProvider {
    pub binary: PathBuf,
}

impl EditProvider for ClaudeCliProvider {
    fn name(&self) -> &'static str {
        "claude_cli"
    }

    fn run_turn<'a>(
        &'a self,
        system_prompt: &'a str,
        messages: &'a [ChatMessage],
        model: &'a str,
        effort: EffortLevel,
        workspace_root: Option<&'a Path>,
        on_activity: Option<ActivityCallback>,
    ) -> Pin<Box<dyn Future<Output = Result<RawModelOutput, String>> + Send + 'a>> {
        Box::pin(async move {
            let schema_str = turn_response_schema().to_string();
            let prompt_text = format_cli_transcript(messages);
            let tools_arg = if workspace_root.is_some() {
                "Read,Grep,Glob"
            } else {
                ""
            };

            let mut cmd = Command::new(&self.binary);
            cmd.env("PATH", augmented_gui_path())
                .args([
                "-p",
                "--output-format",
                "stream-json",
                "--verbose",
                "--json-schema",
                &schema_str,
                "--model",
                model,
                "--effort",
                effort.as_claude_str(),
                "--system-prompt",
                system_prompt,
                "--no-session-persistence",
                "--tools",
                tools_arg,
                "--disable-slash-commands",
                "--setting-sources",
                "",
                "--strict-mcp-config",
            ])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());

            if let Some(dir) = workspace_root {
                cmd.current_dir(dir);
            }

            let mut child = cmd
                .spawn()
                .map_err(|err| format!("Failed to start claude CLI: {err}"))?;

            if let Some(mut stdin) = child.stdin.take() {
                stdin
                    .write_all(prompt_text.as_bytes())
                    .await
                    .map_err(|err| format!("Failed to write prompt to claude CLI: {err}"))?;
            }

            let stderr_task = child.stderr.take().map(|mut err_pipe| {
                tokio::spawn(async move {
                    let mut buf = String::new();
                    let _ = err_pipe.read_to_string(&mut buf).await;
                    buf
                })
            });

            let mut final_result_line: Option<String> = None;
            let mut raw_stdout = String::new();
            let mut active_tools: HashMap<String, (String, String)> = HashMap::new();

            if let Some(stdout) = child.stdout.take() {
                let mut lines = BufReader::new(stdout).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    let (events, result_line) =
                        parse_claude_stream_line(&line, workspace_root, &mut active_tools);
                    for ev in events {
                        emit_activity(&on_activity, ev);
                    }
                    if let Some(res) = result_line {
                        final_result_line = Some(res);
                    }
                    raw_stdout.push_str(&line);
                    raw_stdout.push('\n');
                }
            }

            let status = child
                .wait()
                .await
                .map_err(|err| format!("Failed waiting for claude CLI: {err}"))?;
            let stderr = match stderr_task {
                Some(handle) => handle.await.unwrap_or_default(),
                None => String::new(),
            };

            if !status.success() {
                let detail = if !stderr.trim().is_empty() {
                    stderr.trim()
                } else if let Some(ref res) = final_result_line {
                    res.trim()
                } else {
                    raw_stdout.trim()
                };
                return Err(format!("claude CLI failed: {detail}"));
            }

            let payload = final_result_line.as_deref().unwrap_or(&raw_stdout);
            parse_claude_cli_output(payload)
        })
    }
}

/// Extracts `RawModelOutput` from `claude -p --output-format json --json-schema ...`.
pub fn parse_claude_cli_output(stdout: &str) -> Result<RawModelOutput, String> {
    let envelope: Value = serde_json::from_str(stdout.trim())
        .map_err(|err| format!("Invalid JSON from claude CLI: {err}"))?;

    if envelope.get("is_error").and_then(Value::as_bool) == Some(true) {
        let msg = envelope
            .get("result")
            .and_then(Value::as_str)
            .unwrap_or("Unknown claude CLI error");
        return Err(msg.to_string());
    }

    if let Some(structured) = envelope.get("structured_output").filter(|v| !v.is_null()) {
        return serde_json::from_value(structured.clone())
            .map_err(|err| format!("Failed to decode structured_output: {err}"));
    }

    if let Some(result_str) = envelope.get("result").and_then(Value::as_str) {
        let cleaned = strip_json_fence(result_str);
        return serde_json::from_str(cleaned)
            .map_err(|err| format!("Failed to decode result JSON: {err}"));
    }

    serde_json::from_value(envelope)
        .map_err(|err| format!("Unexpected claude CLI JSON structure: {err}"))
}

fn strip_json_fence(raw: &str) -> &str {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("```json") {
        if let Some(body) = rest.strip_suffix("```") {
            return body.trim();
        }
    }
    if let Some(rest) = trimmed.strip_prefix("```") {
        if let Some(body) = rest.strip_suffix("```") {
            return body.trim();
        }
    }
    trimmed
}

/// Provider 2: direct HTTP call to Anthropic's Messages API with native multi-turn
/// `messages[]` and forced `tool_use` for guaranteed schema-compliant structured replies.
pub struct AnthropicApiProvider {
    pub api_key: String,
}

impl EditProvider for AnthropicApiProvider {
    fn name(&self) -> &'static str {
        "anthropic_api"
    }

    fn run_turn<'a>(
        &'a self,
        system_prompt: &'a str,
        messages: &'a [ChatMessage],
        model: &'a str,
        effort: EffortLevel,
        _workspace_root: Option<&'a Path>,
        on_activity: Option<ActivityCallback>,
    ) -> Pin<Box<dyn Future<Output = Result<RawModelOutput, String>> + Send + 'a>> {
        Box::pin(async move {
            emit_activity(
                &on_activity,
                LlmActivityEvent {
                    id: "anthropic-api".to_string(),
                    kind: "status".to_string(),
                    label: format!("Contacting Anthropic ({model})"),
                    detail: None,
                    status: "running".to_string(),
                },
            );
            let client = reqwest::Client::new();
            let api_messages: Vec<Value> = messages
                .iter()
                .map(|m| {
                    json!({
                        "role": match m.role {
                            ChatRole::User => "user",
                            ChatRole::Assistant => "assistant",
                        },
                        "content": m.content,
                    })
                })
                .collect();

            let body = json!({
                "model": model,
                "max_tokens": 4096,
                "system": system_prompt,
                "output_config": { "effort": effort.as_claude_str() },
                "tools": [{
                    "name": "submit_turn",
                    "description": "Reply to the author and optionally submit discrete, anchored prose edits or margin comments.",
                    "input_schema": turn_response_schema(),
                }],
                "tool_choice": { "type": "tool", "name": "submit_turn" },
                "messages": api_messages,
            });

            let resp = client
                .post("https://api.anthropic.com/v1/messages")
                .header("x-api-key", &self.api_key)
                .header("anthropic-version", "2023-06-01")
                .json(&body)
                .send()
                .await
                .map_err(|err| format!("Anthropic API request failed: {err}"))?;

            let status = resp.status();
            let payload: Value = resp
                .json()
                .await
                .map_err(|err| format!("Failed to parse Anthropic API response: {err}"))?;

            if !status.is_success() {
                let msg = payload
                    .pointer("/error/message")
                    .and_then(Value::as_str)
                    .unwrap_or("Anthropic API error");
                return Err(format!("HTTP {status}: {msg}"));
            }

            parse_anthropic_api_output(&payload)
        })
    }
}

pub fn parse_anthropic_api_output(payload: &Value) -> Result<RawModelOutput, String> {
    let blocks = payload
        .get("content")
        .and_then(Value::as_array)
        .ok_or_else(|| "Anthropic response missing `content` array".to_string())?;

    for block in blocks {
        if block.get("type").and_then(Value::as_str) == Some("tool_use")
            && matches!(
                block.get("name").and_then(Value::as_str),
                Some("submit_turn" | "submit_edits")
            )
        {
            if let Some(input) = block.get("input") {
                return serde_json::from_value(input.clone())
                    .map_err(|err| format!("Failed to decode tool_use input: {err}"));
            }
        }
    }

    Err("Anthropic response did not include a `submit_turn` tool call".to_string())
}

/// Provider 3: invokes the locally authenticated Antigravity CLI (`agy`) in streaming NDJSON mode.
pub struct AgyCliProvider {
    pub binary: PathBuf,
}

impl EditProvider for AgyCliProvider {
    fn name(&self) -> &'static str {
        "agy_cli"
    }

    fn run_turn<'a>(
        &'a self,
        system_prompt: &'a str,
        messages: &'a [ChatMessage],
        model: &'a str,
        effort: EffortLevel,
        workspace_root: Option<&'a Path>,
        on_activity: Option<ActivityCallback>,
    ) -> Pin<Box<dyn Future<Output = Result<RawModelOutput, String>> + Send + 'a>> {
        Box::pin(async move {
            let schema_str = turn_response_schema().to_string();
            let prompt_text =
                format_standalone_cli_prompt(system_prompt, messages, workspace_root.is_some());

            if prompt_text.len() > 850_000 {
                return Err(
                    "Document + conversation exceeds macOS CLI argument limit for `agy --print`. Try clearing chat or selecting a passage."
                        .to_string(),
                );
            }

            let mut cmd = Command::new(&self.binary);
            cmd.env("PATH", augmented_gui_path())
                .args([
                "--output-format",
                "stream-json",
                "--json-schema",
                &schema_str,
                "--model",
                model,
                "--effort",
                effort.as_str(),
                "--disable-slash-commands",
            ]);
            if let Some(dir) = workspace_root {
                cmd.arg("--sandbox").current_dir(dir);
            }
            cmd.args(["--print", &prompt_text])
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped());

            let mut child = cmd
                .spawn()
                .map_err(|err| format!("Failed to start agy CLI: {err}"))?;

            let stderr_task = child.stderr.take().map(|mut err_pipe| {
                tokio::spawn(async move {
                    let mut buf = String::new();
                    let _ = err_pipe.read_to_string(&mut buf).await;
                    buf
                })
            });

            let mut result_envelope: Option<Value> = None;
            let mut raw_stdout = String::new();
            let mut thinking_bufs: HashMap<u64, String> = HashMap::new();

            if let Some(stdout) = child.stdout.take() {
                let mut lines = BufReader::new(stdout).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    let (events, res) =
                        parse_agy_stream_line(&line, workspace_root, &mut thinking_bufs);
                    for ev in events {
                        emit_activity(&on_activity, ev);
                    }
                    if let Some(payload) = res {
                        result_envelope = Some(payload);
                    }
                    raw_stdout.push_str(&line);
                    raw_stdout.push('\n');
                }
            }

            let status = child
                .wait()
                .await
                .map_err(|err| format!("Failed waiting for agy CLI: {err}"))?;
            let stderr = match stderr_task {
                Some(handle) => handle.await.unwrap_or_default(),
                None => String::new(),
            };

            if !status.success() {
                if let Some(env) = result_envelope {
                    if let Err(parsed_err) = parse_agy_envelope(env) {
                        return Err(parsed_err);
                    }
                }
                if let Err(parsed_err) = parse_agy_cli_output(&raw_stdout) {
                    if !parsed_err.starts_with("Invalid JSON") {
                        return Err(parsed_err);
                    }
                }
                let detail = if !stderr.trim().is_empty() {
                    stderr.trim()
                } else {
                    raw_stdout.trim()
                };
                return Err(format!("agy CLI failed: {detail}"));
            }

            if let Some(env) = result_envelope {
                parse_agy_envelope(env)
            } else {
                parse_agy_cli_output(&raw_stdout)
            }
        })
    }
}

/// Extracts `RawModelOutput` from `agy --output-format json --json-schema ... --print ...`.
pub fn parse_agy_cli_output(stdout: &str) -> Result<RawModelOutput, String> {
    let trimmed = stdout.trim();
    // `agy` normally writes a single JSON object; if anything precedes it on stdout,
    // fall back to the last line starting with `{`.
    let json_slice = if trimmed.starts_with('{') {
        trimmed
    } else {
        trimmed
            .lines()
            .rev()
            .map(str::trim)
            .find(|line| line.starts_with('{'))
            .unwrap_or(trimmed)
    };

    let envelope: Value = serde_json::from_str(json_slice)
        .map_err(|err| format!("Invalid JSON from agy CLI: {err}"))?;

    // Unwrap `{"event":"result","result":{...}}` if a stream-json result line was passed directly.
    let inner = if envelope.get("event").and_then(Value::as_str) == Some("result") {
        envelope.get("result").cloned().unwrap_or(envelope)
    } else {
        envelope
    };
    parse_agy_envelope(inner)
}

fn parse_agy_envelope(envelope: Value) -> Result<RawModelOutput, String> {
    if envelope
        .get("status")
        .and_then(Value::as_str)
        .is_some_and(|s| s.eq_ignore_ascii_case("error"))
    {
        let msg = envelope
            .get("error")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("Unknown agy CLI error");
        return Err(msg.to_string());
    }

    if let Some(structured) = envelope.get("structured_output").filter(|v| !v.is_null()) {
        return serde_json::from_value(structured.clone())
            .map_err(|err| format!("Failed to decode agy structured_output: {err}"));
    }

    if let Some(resp_str) = envelope.get("response").and_then(Value::as_str) {
        let cleaned = strip_json_fence(resp_str);
        return serde_json::from_str(cleaned)
            .map_err(|err| format!("Failed to decode agy response JSON: {err}"));
    }

    serde_json::from_value(envelope)
        .map_err(|err| format!("Unexpected agy CLI JSON structure: {err}"))
}

/// RAII guard that removes a temporary file automatically when dropped — even on early `?` returns.
struct TempFileGuard(PathBuf);

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// Provider 4: invokes the locally authenticated OpenAI Codex CLI (`codex exec`) in
/// ephemeral, read-only, strict-JSON-schema mode with prompt piped on stdin.
pub struct CodexCliProvider {
    pub binary: PathBuf,
}

impl EditProvider for CodexCliProvider {
    fn name(&self) -> &'static str {
        "codex_cli"
    }

    fn run_turn<'a>(
        &'a self,
        system_prompt: &'a str,
        messages: &'a [ChatMessage],
        model: &'a str,
        effort: EffortLevel,
        workspace_root: Option<&'a Path>,
        on_activity: Option<ActivityCallback>,
    ) -> Pin<Box<dyn Future<Output = Result<RawModelOutput, String>> + Send + 'a>> {
        Box::pin(async move {
            let stamp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            let pid = std::process::id();
            let tmp = std::env::temp_dir();

            let schema_guard = TempFileGuard(tmp.join(format!("writer-codex-schema-{pid}-{stamp}.json")));
            let out_guard = TempFileGuard(tmp.join(format!("writer-codex-out-{pid}-{stamp}.json")));

            let schema_bytes = serde_json::to_vec(&strict_turn_response_schema())
                .map_err(|err| format!("Failed to serialize Codex schema: {err}"))?;
            tokio::fs::write(&schema_guard.0, schema_bytes)
                .await
                .map_err(|err| format!("Failed to write Codex schema temp file: {err}"))?;

            let prompt_text =
                format_standalone_cli_prompt(system_prompt, messages, workspace_root.is_some());
            let effort_override = format!("model_reasoning_effort=\"{}\"", effort.as_str());

            let mut cmd = Command::new(&self.binary);
            cmd.env("PATH", augmented_gui_path())
                .args([
                "exec",
                "--json",
                "--model",
                model,
                "--sandbox",
                "read-only",
                "--ephemeral",
                "--skip-git-repo-check",
                "--ignore-user-config",
                "--ignore-rules",
                "-c",
                &effort_override,
            ]);
            if let Some(dir) = workspace_root {
                cmd.arg("-C").arg(dir);
            }
            let mut child = cmd
                .arg("--output-schema")
                .arg(&schema_guard.0)
                .arg("-o")
                .arg(&out_guard.0)
                .arg("-")
                .stdin(std::process::Stdio::piped())
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped())
                .spawn()
                .map_err(|err| format!("Failed to start codex CLI: {err}"))?;

            if let Some(mut stdin) = child.stdin.take() {
                stdin
                    .write_all(prompt_text.as_bytes())
                    .await
                    .map_err(|err| format!("Failed to write prompt to codex CLI: {err}"))?;
            }

            let stderr_task = child.stderr.take().map(|mut err_pipe| {
                tokio::spawn(async move {
                    let mut buf = String::new();
                    let _ = err_pipe.read_to_string(&mut buf).await;
                    buf
                })
            });

            let mut raw_stdout = String::new();
            if let Some(stdout) = child.stdout.take() {
                let mut lines = BufReader::new(stdout).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    for ev in parse_codex_stream_line(&line, workspace_root) {
                        emit_activity(&on_activity, ev);
                    }
                    raw_stdout.push_str(&line);
                    raw_stdout.push('\n');
                }
            }

            let status = child
                .wait()
                .await
                .map_err(|err| format!("Failed waiting for codex CLI: {err}"))?;
            let stderr = match stderr_task {
                Some(handle) => handle.await.unwrap_or_default(),
                None => String::new(),
            };

            if !status.success() {
                let detail = if !stderr.trim().is_empty() {
                    stderr.trim()
                } else {
                    raw_stdout.trim()
                };
                return Err(format!("codex CLI failed: {detail}"));
            }

            let raw_last_msg = tokio::fs::read_to_string(&out_guard.0)
                .await
                .unwrap_or(raw_stdout);

            parse_codex_cli_output(&raw_last_msg)
        })
    }
}

/// Extracts `RawModelOutput` from the final JSON message written by `codex exec -o`.
pub fn parse_codex_cli_output(raw: &str) -> Result<RawModelOutput, String> {
    let cleaned = strip_json_fence(raw);
    serde_json::from_str(cleaned)
        .map_err(|err| format!("Failed to decode codex CLI JSON output: {err}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::diff::EditKind;

    #[test]
    fn parses_claude_cli_structured_output_envelope() {
        let json = r#"{
          "type": "result",
          "is_error": false,
          "structured_output": {
            "reply": "Fixed one spelling mistake.",
            "edits": [
              {
                "id": "e1",
                "kind": "typo",
                "find": "identical to the orginal.",
                "replace": "identical to the original.",
                "rationale": "Spelling fix."
              }
            ],
            "comments": []
          }
        }"#;

        let parsed = parse_claude_cli_output(json).unwrap();
        assert_eq!(parsed.reply, "Fixed one spelling mistake.");
        assert_eq!(parsed.edits.len(), 1);
        assert_eq!(parsed.edits[0].kind, EditKind::Typo);
    }

    #[test]
    fn parses_anthropic_tool_use_response() {
        let payload = json!({
            "content": [
                {
                    "type": "tool_use",
                    "id": "toolu_123",
                    "name": "submit_turn",
                    "input": {
                        "reply": "Left one critique note without editing your prose.",
                        "edits": [],
                        "comments": [
                            {
                                "id": "c1",
                                "anchor": "discard the phase",
                                "body": "Explain briefly why phase is harder to model than magnitude."
                            }
                        ]
                    }
                }
            ]
        });

        let parsed = parse_anthropic_api_output(&payload).unwrap();
        assert_eq!(
            parsed.reply,
            "Left one critique note without editing your prose."
        );
        assert!(parsed.edits.is_empty());
        assert_eq!(parsed.comments.len(), 1);
    }

    #[test]
    fn builds_multiturn_messages_and_cli_transcript_with_live_document() {
        let sys = build_system_prompt(
            None,
            ChatMode::Standard,
            None,
            Some("Always use British spelling."),
            None,
            &[],
        );
        assert!(sys.contains("MODE: EDITORIAL CONVERSATION"));
        assert!(sys.contains("Always use British spelling."));

        let craft_sys = build_system_prompt(
            None,
            ChatMode::Craft,
            None,
            None,
            None,
            &["Audience: ML engineers who already know FFTs.".into()],
        );
        assert!(craft_sys.contains("MODE: CRAFT"));
        assert!(craft_sys.contains("PINNED DIALOGUE CONTEXT"));
        assert!(craft_sys.contains("Audience: ML engineers"));

        let skill = SkillSpec {
            slug: "proofread".into(),
            name: "Proofread".into(),
            instructions: "Only fix typos.".into(),
            allow_edits: true,
        };
        let skill_sys = build_system_prompt(None, ChatMode::Craft, Some(&skill), None, None, &[]);
        assert!(skill_sys.contains("ACTIVE SKILL: /proofread (Proofread)"));
        assert!(skill_sys.contains("Only fix typos."));

        let history = vec![
            ChatMessage {
                role: ChatRole::User,
                content: "Does the intro drag?".into(),
            },
            ChatMessage {
                role: ChatRole::Assistant,
                content: "The second sentence repeats the first.".into(),
            },
            ChatMessage {
                role: ChatRole::User,
                content: "Tighten that sentence.".into(),
            },
        ];

        let doc = "Intro sentence. Target sentence here. Outro.";
        let start = doc.find("Target").unwrap();
        let end = start + "Target sentence here.".len();
        let built = build_turn_messages(
            &history,
            doc,
            Some((start, end)),
            Some("/Users/henry/blog/intro.mdx"),
            Some("/Users/henry/blog"),
        );
        assert_eq!(built.len(), 3);
        assert!(built[2].content.contains("CURRENT DOCUMENT (`intro.mdx`)"));
        assert!(built[2]
            .content
            .contains("<selection>Target sentence here.</selection>"));
        assert!(built[2].content.contains("Tighten that sentence."));

        let transcript = format_cli_transcript(&built);
        assert!(transcript.contains("AUTHOR:\nDoes the intro drag?"));
        assert!(transcript.contains("EDITOR:\nThe second sentence repeats the first."));
        assert!(transcript.contains("LATEST TURN:"));
    }

    #[test]
    fn parses_agy_cli_structured_output_and_errors() {
        let ok_json = r#"{
          "conversation_id": "abc",
          "status": "SUCCESS",
          "response": "{\"reply\":\"Tightened one phrase.\",\"edits\":[],\"comments\":[]}",
          "structured_output": {
            "reply": "Tightened one phrase.",
            "edits": [
              {
                "id": "e1",
                "kind": "conciseness",
                "find": "in order to",
                "replace": "to",
                "rationale": "Cut filler."
              }
            ],
            "comments": []
          }
        }"#;
        let parsed = parse_agy_cli_output(ok_json).unwrap();
        assert_eq!(parsed.reply, "Tightened one phrase.");
        assert_eq!(parsed.edits.len(), 1);
        assert_eq!(parsed.edits[0].kind, EditKind::Conciseness);

        let err_json = r#"{"status":"ERROR","error":"Please sign in."}"#;
        let err = parse_agy_cli_output(err_json).unwrap_err();
        assert!(err.contains("Please sign in"));
    }

    #[test]
    fn parses_codex_cli_output_and_validates_strict_schema() {
        let raw = r#"{"reply":"Looks solid.","edits":[],"comments":[]}"#;
        let parsed = parse_codex_cli_output(raw).unwrap();
        assert_eq!(parsed.reply, "Looks solid.");
        assert!(parsed.edits.is_empty());

        let schema = strict_turn_response_schema();
        let edit_item = &schema["properties"]["edits"]["items"];
        let edit_props = edit_item["properties"].as_object().unwrap();
        let edit_req = edit_item["required"].as_array().unwrap();
        assert_eq!(edit_props.len(), edit_req.len());
    }

    #[test]
    fn parses_streaming_activity_from_claude_agy_and_codex() {
        let ws = Path::new("/Users/henry/site");

        // Claude stream: thinking + Read tool_use -> tool_result -> final result
        let mut active_tools = HashMap::new();
        let claude_assistant = r#"{"type":"assistant","message":{"id":"m1","content":[{"type":"thinking","thinking":"Check the diagram code."},{"type":"tool_use","id":"t1","name":"Read","input":{"file_path":"/Users/henry/site/src/_components/Loop.tsx"}}]}}"#;
        let (evs, res) = parse_claude_stream_line(claude_assistant, Some(ws), &mut active_tools);
        assert!(res.is_none());
        assert_eq!(evs.len(), 2);
        assert_eq!(evs[0].kind, "thinking");
        assert_eq!(evs[0].detail.as_deref(), Some("Check the diagram code."));
        assert_eq!(evs[1].label, "Read src/_components/Loop.tsx");
        assert_eq!(evs[1].status, "running");

        let claude_result_msg = r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1"}]},"tool_use_result":{"file":{"numLines":42}}}"#;
        let (evs, _) = parse_claude_stream_line(claude_result_msg, Some(ws), &mut active_tools);
        assert_eq!(evs.len(), 1);
        assert_eq!(evs[0].status, "done");
        assert_eq!(evs[0].detail.as_deref(), Some("42 lines"));

        // Agy stream: tool active -> tool done -> thinking tokens -> final result
        let mut think_bufs = HashMap::new();
        let agy_tool = r#"{"event":"step_update","step_update":{"step_index":2,"state":"ACTIVE","step_type":"tool","tool_name":"read_file","tool_info":{"name":"read_file","parameters":{"Path":"/Users/henry/site/package.json"}}}}"#;
        let (evs, res) = parse_agy_stream_line(agy_tool, Some(ws), &mut think_bufs);
        assert!(res.is_none());
        assert_eq!(evs[0].label, "Read package.json");
        assert_eq!(evs[0].status, "running");

        let agy_done = r#"{"event":"step_update","step_update":{"step_index":2,"state":"DONE","step_type":"tool","tool_name":"read_file","tool_info":{"name":"read_file","parameters":{"Path":"/Users/henry/site/package.json"},"output":"56 lines, 2158 bytes"}}}"#;
        let (evs, _) = parse_agy_stream_line(agy_done, Some(ws), &mut think_bufs);
        assert_eq!(evs[0].status, "done");
        assert_eq!(evs[0].detail.as_deref(), Some("56 lines, 2158 bytes"));

        let agy_final = r#"{"event":"result","result":{"status":"SUCCESS","structured_output":{"reply":"Done.","edits":[],"comments":[]}}}"#;
        let (_, res) = parse_agy_stream_line(agy_final, Some(ws), &mut think_bufs);
        let parsed = parse_agy_envelope(res.unwrap()).unwrap();
        assert_eq!(parsed.reply, "Done.");

        // Codex stream: reasoning + command_execution + ignore deprecation errors
        let codex_reason = r#"{"type":"item.completed","item":{"id":"i1","type":"reasoning","text":"Inspecting GriffinLimLoop.tsx"}}"#;
        let evs = parse_codex_stream_line(codex_reason, Some(ws));
        assert_eq!(evs.len(), 1);
        assert_eq!(evs[0].kind, "thinking");

        let codex_cmd = r#"{"type":"item.started","item":{"id":"i2","type":"command_execution","command":"/bin/zsh -lc \"rg GriffinLim src/\""}}"#;
        let evs = parse_codex_stream_line(codex_cmd, Some(ws));
        assert_eq!(evs[0].kind, "command");
        assert_eq!(evs[0].label, "Run rg GriffinLim src/");
        assert_eq!(evs[0].status, "running");

        let codex_warn = r#"{"type":"item.completed","item":{"id":"i0","type":"error","message":"deprecated warning"}}"#;
        assert!(parse_codex_stream_line(codex_warn, Some(ws)).is_empty());
    }
}
