import { QuoteSelection } from "./QuoteSelection";
import { RejectedEdits } from "./RejectedEdits";
import { planChatEdit } from "../chatEdit";
import { useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Eye,
  EyeOff,
  FileText,
  History,
  Loader2,
  MessageSquare,
  Pencil,
  Pin,
  Plus,
  Reply,
  Search,
  Settings2,
  Terminal,
  Trash2,
  Wand2,
  X,
} from "lucide-react";
import type { ActiveComment, ActiveHunk } from "../editor/diffExtension";
import type { SelectionSnapshot } from "../editor/EditorCanvas";
import { activeTutor } from "../tutor";
import { ChatMarkdown } from "./ChatMarkdown";
import type {
  ChatMode,
  ChatQuote,
  ChatThread,
  ChatThreadItem,
  EditKind,
  EffortLevel,
  LlmActivityEvent,
  ProviderKind,
  ProviderStatus,
  Skill,
} from "../types";

interface ReviewDrawerProps {
  messages: ChatThreadItem[];
  threads: ChatThread[];
  activeThreadId: string | null;
  skills: Skill[];
  chatMode: ChatMode;
  onChatModeChange: (mode: ChatMode) => void;
  provider: ProviderKind;
  model: string;
  onSelectModel: (provider: ProviderKind, model: string) => void;
  effort: EffortLevel;
  onEffortChange: (effort: EffortLevel) => void;
  providerStatus: ProviderStatus | null;
  running: boolean;
  liveActivity: LlmActivityEvent[];
  runStartedAt: number | null;
  error: string | null;
  hunks: ActiveHunk[];
  focusedId: string | null;
  comments: ActiveComment[];
  focusedCommentId: string | null;
  writerGuidePath: string | null;
  activeSelection: SelectionSnapshot | null;
  onSendMessage: (text: string, useSelection: boolean, skill?: Skill | null, quotes?: ChatQuote[]) => void;
  onOpenSettings: () => void;
  onNewThread: () => void;
  onSelectThread: (threadId: string) => void;
  onDeleteThread: (threadId: string) => void;
  onTogglePinMessage: (messageId: string) => void;
  onToggleHideMessage: (messageId: string) => void;
  onEditMessage: (messageId: string, nextContent: string) => void;
  onFocusHunk: (id: string) => void;
  onAcceptKind: (kind: EditKind) => void;
  onAcceptAll: () => void;
  onRejectAll: () => void;
  onFocusComment: (id: string) => void;
  onDismissComment: (id: string) => void;
  onTurnCommentIntoEdit: (comment: ActiveComment) => void;
}

export interface ModelOption {
  provider: ProviderKind;
  model: string;
  label: string;
  shortLabel: string;
}

export const CLAUDE_MODELS: ModelOption[] = [
  { provider: "claude_cli", model: "sonnet", label: "Claude Sonnet", shortLabel: "Sonnet" },
  { provider: "claude_cli", model: "opus", label: "Claude Opus", shortLabel: "Opus" },
  { provider: "claude_cli", model: "haiku", label: "Claude Haiku", shortLabel: "Haiku" },
];

export const AGY_MODELS: ModelOption[] = [
  { provider: "agy_cli", model: "gemini-4-neon", label: "Gemini 4 Neon", shortLabel: "Neon" },
  { provider: "agy_cli", model: "gemini-4-carbon", label: "Gemini 4 Carbon", shortLabel: "Carbon" },
  { provider: "agy_cli", model: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen", shortLabel: "Hydrogen" },
  { provider: "agy_cli", model: "gemini-4-argon", label: "Gemini 4 Argon", shortLabel: "Argon" },
  { provider: "agy_cli", model: "gemini-3.8-flash", label: "Gemini 3.8 Flash", shortLabel: "Flash" },
  { provider: "agy_cli", model: "claude-opus-5-5", label: "Opus 5.5 (agy)", shortLabel: "Opus 5.5" },
  { provider: "agy_cli", model: "claude-sonnet-5-5", label: "Sonnet 5.5 (agy)", shortLabel: "Sonnet 5.5" },
];

export const CODEX_MODELS: ModelOption[] = [
  { provider: "codex_cli", model: "gpt-6.2-sol", label: "GPT-6.2-Sol", shortLabel: "GPT-6.2" },
  { provider: "codex_cli", model: "gpt-6.2-astra", label: "GPT-6.2-Astra", shortLabel: "6.2 Astra" },
  { provider: "codex_cli", model: "gpt-6.1-sol", label: "GPT-6.1-Sol", shortLabel: "GPT-6.1" },
  { provider: "codex_cli", model: "gpt-6.1-terra", label: "GPT-6.1 Terra", shortLabel: "6.1 Terra" },
  { provider: "codex_cli", model: "gpt-6-luna", label: "GPT-6-Luna", shortLabel: "GPT-6" },
];

const CHAT_MODE_OPTIONS: Array<{ id: ChatMode; label: string; desc: string }> = [
  {
    id: "craft",
    label: "Craft",
    desc: "Questions and comments only",
  },
  {
    id: "standard",
    label: "Standard",
    desc: "Discuss your draft and suggest edits on request",
  },
  {
    id: "concise",
    label: "Concise",
    desc: "Give short, direct answers",
  },
];

const EFFORT_LABELS: Record<EffortLevel, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
};

export function defaultModelForProvider(provider: ProviderKind): string {
  switch (provider) {
    case "claude_cli":
    case "anthropic_api":
      return "sonnet";
    case "agy_cli":
      return "gemini-4-neon";
    case "codex_cli":
      return "gpt-6.2-sol";
  }
}

export function supportsXhighEffort(provider: ProviderKind): boolean {
  return provider === "agy_cli" || provider === "codex_cli";
}

const KIND_LABELS: Record<EditKind, string> = {
  typo: "Typos",
  grammar: "Grammar",
  conciseness: "Conciseness",
  clarity: "Clarity",
  flow: "Flow",
  custom: "Targeted",
};

function formatRelativeTime(ms: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return "Just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(ms).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

export function ReviewDrawer({
  messages,
  threads,
  activeThreadId,
  skills,
  chatMode,
  onChatModeChange,
  provider,
  model,
  onSelectModel,
  effort,
  onEffortChange,
  providerStatus,
  running,
  liveActivity,
  runStartedAt,
  error,
  hunks,
  focusedId,
  comments,
  focusedCommentId,
  writerGuidePath,
  activeSelection,
  onSendMessage,
  onOpenSettings,
  onNewThread,
  onSelectThread,
  onDeleteThread,
  onTogglePinMessage,
  onToggleHideMessage,
  onEditMessage,
  onFocusHunk,
  onAcceptKind,
  onAcceptAll,
  onRejectAll,
  onFocusComment,
  onDismissComment,
  onTurnCommentIntoEdit,
}: ReviewDrawerProps) {
  const [showChangesTray, setShowChangesTray] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [openMenu, setOpenMenu] = useState<"mode" | "model" | null>(
    null,
  );
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editingMsgText, setEditingMsgText] = useState("");
  const [pendingQuotes, setPendingQuotes] = useState<ChatQuote[]>([]);
  const quotes = pendingQuotes.filter((q) =>
    messages.some((m) => m.id === q.messageId && !m.hidden),
  );
  const [draft, setDraft] = useState("");
  const [slashIndex, setSlashIndex] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [scopeToSelection, setScopeToSelection] = useState(true);
  const chatScrollRef = useRef<HTMLDivElement>(null);
  const followLatest = useRef(true);
  const focusedRowRef = useRef<HTMLButtonElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const composerRef = useRef<HTMLDivElement | null>(null);

  // Close composer popover menus when clicking outside or pressing Escape.
  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (e: MouseEvent) => {
      if (
        composerRef.current &&
        !composerRef.current.contains(e.target as Node)
      ) {
        setOpenMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenMenu(null);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [openMenu]);

  const activeModelOption =
    [...CLAUDE_MODELS, ...AGY_MODELS, ...CODEX_MODELS].find(
      (opt) =>
        opt.model === model &&
        (opt.provider === provider ||
          (provider === "anthropic_api" && opt.provider === "claude_cli")),
    ) ?? null;
  const activeModelShort = activeModelOption?.shortLabel ?? model;
  const activeModeLabel =
    CHAT_MODE_OPTIONS.find((m) => m.id === chatMode)?.label ?? "Craft";
  const effortOptions: EffortLevel[] = supportsXhighEffort(provider)
    ? ["low", "medium", "high", "xhigh", "max"]
    : ["low", "medium", "high", "max"];

  // Detect active `/query` autocomplete token at the start of the composer.
  const slashMatch = draft.match(/^\/([a-zA-Z0-9_-]*)$/);
  const slashQuery = slashMatch ? slashMatch[1].toLowerCase() : null;
  const matchedSkills =
    slashQuery !== null
      ? skills.filter(
          (s) =>
            s.slug.toLowerCase().includes(slashQuery) ||
            s.name.toLowerCase().includes(slashQuery) ||
            s.description.toLowerCase().includes(slashQuery),
        )
      : [];
  const showSlashMenu =
    slashQuery !== null && !slashDismissed && !running;

  useEffect(() => {
    setSlashIndex(0);
    setSlashDismissed(false);
  }, [slashQuery]);

  // Re-enable selection scoping whenever the user highlights a fresh passage.
  useEffect(() => {
    if (activeSelection) {
      setScopeToSelection(true);
    }
  }, [activeSelection?.from, activeSelection?.to]);

  const [expandedActivityIds, setExpandedActivityIds] = useState<
    Record<string, boolean>
  >({});
  const [expandedThoughtIds, setExpandedThoughtIds] = useState<
    Record<string, boolean>
  >({});
  const [elapsedSecs, setElapsedSecs] = useState(0);

  useEffect(() => {
    if (!running || !runStartedAt) {
      setElapsedSecs(0);
      return;
    }
    const tick = () => {
      setElapsedSecs(Math.max(0, Math.floor((Date.now() - runStartedAt) / 1000)));
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [running, runStartedAt]);

  useEffect(() => {
    followLatest.current = true;
    setShowChangesTray(false);
    setPendingQuotes([]);
    setEditingMsgId(null);
  }, [activeThreadId]);

  useEffect(() => {
    const scroll = chatScrollRef.current;
    if (scroll && followLatest.current) scroll.scrollTop = scroll.scrollHeight;
  }, [activeThreadId, messages.length, running, liveActivity.length]);

  useEffect(() => {
    if (!hunks.length) setShowChangesTray(false);
    focusedRowRef.current?.scrollIntoView({ block: "nearest" });
  }, [focusedId, showChangesTray, hunks.length]);

  const grouped = new Map<EditKind, ActiveHunk[]>();
  for (const hunk of hunks) {
    const list = grouped.get(hunk.kind) ?? [];
    list.push(hunk);
    grouped.set(hunk.kind, list);
  }

  const currentStep = liveActivity.at(-1);

  const edit = editingMsgId ? planChatEdit(messages, editingMsgId, skills) : null;
  const scopedEdit = edit?.action === "resend" && edit.message.selectionPreview;
  const canSubmitEdit = edit && edit.action !== "unavailable" && !running &&
    editingMsgText.trim() && (!scopedEdit || activeSelection);
  const submitEdit = () => {
    if (!editingMsgId || !canSubmitEdit) return;
    if (edit.action === "resend") followLatest.current = true;
    onEditMessage(editingMsgId, editingMsgText.trim());
    setEditingMsgId(null);
  };

  const addQuote = (quote: ChatQuote) => {
    if (!quotes.some((q) => q.messageId === quote.messageId && q.text === quote.text)) {
      setPendingQuotes([...quotes, quote]);
    }
    window.getSelection()?.removeAllRanges();
    textareaRef.current?.focus();
  };

  const resetComposer = () => {
    followLatest.current = true;
    setPendingQuotes([]);
    setDraft("");
    setSlashDismissed(false);
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }
  };

  const runSkill = (skill: Skill, extraInstruction?: string) => {
    if (running) return;
    resetComposer();
    const prompt = extraInstruction?.trim() || skill.default_prompt;
    onSendMessage(prompt, Boolean(activeSelection && scopeToSelection), skill, quotes);
  };

  const completeSkill = (skill: Skill) => {
    setDraft(`/${skill.slug} `);
    setSlashDismissed(true);
    textareaRef.current?.focus();
  };

  const tutor = activeTutor(messages, skills);

  const handleSubmit = () => {
    const trimmed = draft.trim();
    if (!trimmed || running) return;

    const cmdMatch = trimmed.match(/^\/([a-zA-Z0-9_-]+)(?:\s+([\s\S]*))?$/);
    if (cmdMatch) {
      const slug = cmdMatch[1].toLowerCase();
      const extra = cmdMatch[2]?.trim() ?? "";
      const exact = skills.find((s) => s.slug.toLowerCase() === slug);
      if (exact) {
        runSkill(exact, extra);
        return;
      }
    }

    resetComposer();
    onSendMessage(trimmed, Boolean(activeSelection && scopeToSelection), tutor, quotes);
  };

  const selectionWordCount = activeSelection
    ? activeSelection.text.trim().split(/\s+/).filter(Boolean).length
    : 0;

  return (
    <aside className="review-drawer">
      <div className="drawer-header">
        <div className="drawer-header-left">
          <span className="drawer-title">Assistant</span>
          {writerGuidePath && (
            <span className="composer-guide-dot" title={writerGuidePath}>
              WRITER.md
            </span>
          )}
        </div>
        <div className="drawer-header-right">
          <button
            type="button"
            className={`icon-btn icon-btn-sm history-trigger-btn ${showHistory ? "is-on" : ""}`}
            onClick={() => setShowHistory((v) => !v)}
            disabled={running}
            title={`Conversation history (${threads.length})`}
          >
            <History size={14} />
            {threads.length > 0 && (
              <span className="history-count-dot">{threads.length}</span>
            )}
          </button>
          <button
            type="button"
            className="icon-btn icon-btn-sm"
            onClick={() => {
              setShowHistory(false);
              onNewThread();
            }}
            disabled={
              running ||
              (messages.length === 0 &&
                hunks.length === 0 &&
                comments.length === 0)
            }
            title="New Conversation"
          >
            <Plus size={14} />
          </button>
          <button
            type="button"
            className="icon-btn icon-btn-sm"
            onClick={onOpenSettings}
            title="Assistant settings (⌘,)"
          >
            <Settings2 size={14} />
          </button>
        </div>
      </div>

      {showHistory && (
        <div className="thread-history-panel">
          <div className="thread-history-header">
            <span>Saved conversations ({threads.length})</span>
            <button
              type="button"
              className="link-btn"
              onClick={() => {
                setShowHistory(false);
                onNewThread();
              }}
            >
              + New
            </button>
          </div>
          {threads.length === 0 ? (
            <p className="thread-history-empty">
              No saved conversations in this workspace yet.
            </p>
          ) : (
            <div className="thread-history-list">
              {threads.map((thread) => {
                const isActive = thread.id === activeThreadId;
                return (
                  <div
                    key={thread.id}
                    className={`thread-history-item ${isActive ? "is-active" : ""}`}
                    onClick={() => {
                      onSelectThread(thread.id);
                      setShowHistory(false);
                    }}
                  >
                    <div className="thread-history-main">
                      <span className="thread-history-title">
                        {thread.title}
                      </span>
                      <span className="thread-history-meta">
                        {thread.messages.length}{" "}
                        {thread.messages.length === 1 ? "msg" : "msgs"} ·{" "}
                        {formatRelativeTime(thread.updatedAtMs)}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="row-action-btn thread-delete-btn"
                      title="Delete conversation"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteThread(thread.id);
                      }}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {!running && <QuoteSelection key={activeThreadId} scrollRef={chatScrollRef} onQuote={addQuote} />}

      {/* Main scrollable conversation thread + critique notes */}
      <div
        className="chat-scroll"
        ref={chatScrollRef}
        onScroll={({ currentTarget }) => {
          const { scrollHeight, scrollTop, clientHeight } = currentTarget;
          followLatest.current = scrollHeight - scrollTop - clientHeight < 32;
        }}
      >
        {messages.length === 0 && comments.length === 0 && hunks.length === 0 && !running ? (
          <div className="skill-list">
            {skills.map((skill) => (
              <button
                key={skill.slug}
                type="button"
                className="skill-row"
                disabled={running}
                onClick={() => runSkill(skill)}
              >
                <span>/{skill.slug}</span>
                <span>{skill.description}</span>
              </button>
            ))}
          </div>
        ) : (
          <div className="chat-thread">
            {messages.map((msg) => {
              const isEditing = editingMsgId === msg.id;
              return (
                <div
                  key={msg.id}
                  data-reply-id={msg.role === "assistant" && !msg.hidden ? msg.id : undefined}
                  className={`chat-msg chat-msg-${msg.role} ${msg.hidden ? "is-hidden" : ""} ${msg.pinned ? "is-pinned" : ""}`}
                >
                  <div className="chat-msg-toolbar">
                    {msg.pinned && (
                      <span className="chat-curate-badge is-pin">
                        <Pin size={9} /> Pinned
                      </span>
                    )}
                    {msg.hidden && (
                      <span className="chat-curate-badge is-hidden">
                        <EyeOff size={9} /> Hidden from AI
                      </span>
                    )}
                    <div className="chat-msg-actions">
                      {msg.role === "assistant" && !msg.hidden && !isEditing && (
                        <button
                          type="button"
                          className="msg-action-btn"
                          title="Reply to this message"
                          aria-label="Reply to this message"
                          disabled={running}
                          onClick={() => addQuote({ messageId: msg.id, text: msg.content })}
                        >
                          <Reply size={13} />
                        </button>
                      )}
                      <button
                        type="button"
                        className={`msg-action-btn ${msg.pinned ? "is-on" : ""}`}
                        onClick={() => onTogglePinMessage(msg.id)}
                        title={
                          msg.pinned
                            ? "Unpin from AI context"
                            : "Pin to AI context"
                        }
                      >
                        <Pin size={11} />
                      </button>
                      <button
                        type="button"
                        className={`msg-action-btn ${msg.hidden ? "is-on" : ""}`}
                        onClick={() => onToggleHideMessage(msg.id)}
                        title={
                          msg.hidden
                            ? "Include in AI context again"
                            : "Hide from AI context"
                        }
                      >
                        {msg.hidden ? <Eye size={11} /> : <EyeOff size={11} />}
                      </button>
                      <button
                        type="button"
                        className="msg-action-btn"
                        onClick={() => {
                          setEditingMsgId(msg.id);
                          setEditingMsgText(msg.content);
                        }}
                        disabled={running}
                        title="Edit message"
                      >
                        <Pencil size={11} />
                      </button>
                    </div>
                  </div>

                  {isEditing ? (
                    <div className="chat-inline-edit">
                      <textarea
                        className="chat-inline-textarea"
                        rows={4}
                        value={editingMsgText}
                        autoFocus
                        onChange={(e) => setEditingMsgText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") {
                            setEditingMsgId(null);
                          } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                            e.preventDefault();
                            submitEdit();
                          }
                        }}
                      />
                      {edit?.action === "unavailable" && (
                        <small>Reload /{msg.skillSlug} to resend this message.</small>
                      )}
                      {scopedEdit && (
                        <small>{activeSelection
                          ? "Resending will use the current selection."
                          : "Select text in the document to resend."}</small>
                      )}
                      <div className="chat-inline-edit-actions">
                        <button
                          type="button"
                          className="small-btn"
                          onClick={() => setEditingMsgId(null)}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="small-btn small-btn-accept"
                          disabled={!canSubmitEdit}
                          onClick={submitEdit}
                        >
                          <Check size={11} /> {edit?.action === "resend"
                            ? edit.fork ? "Send in new thread" : "Save & resend"
                            : "Save"} (⌘↵)
                        </button>
                      </div>
                    </div>
                  ) : msg.role === "user" ? (
                    <div className="chat-bubble-user">
                      {msg.skillSlug && (
                        <div className="chat-skill-tag">/{msg.skillSlug}</div>
                      )}
                      {msg.selectionPreview && (
                        <div className="chat-selection-tag">
                          Selection: “{msg.selectionPreview}”
                        </div>
                      )}
                      {msg.quotes?.map((quote, i) => (
                        <blockquote className="chat-reply-quote" key={i}>{quote.text}</blockquote>
                      ))}
                      <div className="chat-user-text">{msg.content}</div>
                    </div>
                  ) : (
                    <div className="chat-bubble-assistant">
                      {msg.activity && msg.activity.length > 0 && (
                        <div className="activity-history">
                          <button
                            type="button"
                            className="activity-history-toggle"
                            onClick={() =>
                              setExpandedActivityIds((prev) => ({
                                ...prev,
                                [msg.id]: !prev[msg.id],
                              }))
                            }
                          >
                            {expandedActivityIds[msg.id] ? (
                              <ChevronDown size={12} />
                            ) : (
                              <ChevronRight size={12} />
                            )}
                            <span>
                              {msg.activity.length}{" "}
                              {msg.activity.length === 1 ? "step" : "steps"}
                            </span>
                          </button>
                          {expandedActivityIds[msg.id] && (
                            <div className="activity-list is-compact">
                              {msg.activity.map((step) => {
                                const thoughtKey = `${msg.id}:${step.id}`;
                                const isThoughtExpanded =
                                  Boolean(expandedThoughtIds[thoughtKey]);
                                const isLongDetail =
                                  (step.detail?.length ?? 0) > 140;
                                return (
                                  <div
                                    key={step.id}
                                    className={`activity-step is-${step.kind} is-${step.status}`}
                                  >
                                    <div className="activity-step-row">
                                      <span className="activity-step-icon">
                                        {step.kind === "thinking" ? (
                                          <Brain size={11} />
                                        ) : step.kind === "command" ? (
                                          <Terminal size={11} />
                                        ) : step.label.startsWith("Search") ||
                                          step.label.startsWith("Find") ||
                                          step.label.startsWith("Web") ? (
                                          <Search size={11} />
                                        ) : (
                                          <FileText size={11} />
                                        )}
                                      </span>
                                      <span
                                        className="activity-step-label"
                                        title={step.label}
                                      >
                                        {step.label}
                                      </span>
                                      <Check
                                        size={11}
                                        className="activity-step-done"
                                      />
                                    </div>
                                    {step.detail && (
                                      <div
                                        className={`activity-step-detail ${step.kind === "thinking" ? "is-thought" : ""} ${isThoughtExpanded ? "is-expanded" : ""}`}
                                        onClick={
                                          isLongDetail
                                            ? () =>
                                                setExpandedThoughtIds(
                                                  (prev) => ({
                                                    ...prev,
                                                    [thoughtKey]:
                                                      !prev[thoughtKey],
                                                  }),
                                                )
                                            : undefined
                                        }
                                        title={
                                          isLongDetail
                                            ? "Click to expand or collapse"
                                            : undefined
                                        }
                                      >
                                        {step.detail}
                                      </div>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      )}
                      <ChatMarkdown text={msg.content} />
                      {msg.rejected && <RejectedEdits edits={msg.rejected} />}
                      {(msg.editCount || msg.commentCount || msg.meta) && (
                        <div className="chat-msg-footer">
                          {msg.editCount ? (
                            <span className="chat-stat-pill">
                              {msg.editCount}{" "}
                              {msg.editCount === 1 ? "edit" : "edits"} proposed
                            </span>
                          ) : null}
                          {msg.commentCount ? (
                            <span className="chat-stat-pill">
                              {msg.commentCount}{" "}
                              {msg.commentCount === 1 ? "note" : "notes"}
                            </span>
                          ) : null}
                          {msg.meta && (
                            <span className="chat-meta">{msg.meta}</span>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}

            {comments.length > 0 && (
              <div className="hunk-group">
                <div className="hunk-group-header">
                  <span className="cm-hunk-badge">
                    <MessageSquare
                      size={10}
                      style={{ marginRight: 4, verticalAlign: -1 }}
                    />
                    {comments.every(
                      (c) =>
                        c.kind === "ai_generated" || c.kind === "ai_assisted",
                    )
                      ? `Pangram flags (${comments.length})`
                      : `Highlights & notes (${comments.length})`}
                  </span>
                </div>

                {comments.map((comment) => {
                  const isFocused = comment.id === focusedCommentId;
                  const isAiFlag =
                    comment.kind === "ai_generated" ||
                    comment.kind === "ai_assisted";
                  return (
                    <div
                      key={comment.id}
                      className={`hunk-card comment-card ${isFocused ? "is-focused" : ""} ${
                        comment.kind === "ai_generated"
                          ? "comment-card-ai"
                          : comment.kind === "ai_assisted"
                            ? "comment-card-assisted"
                            : ""
                      }`}
                      onClick={() => onFocusComment(comment.id)}
                    >
                      {comment.label && (
                        <span
                          className={`comment-severity-pill ${
                            comment.kind === "ai_generated"
                              ? "is-ai"
                              : "is-assisted"
                          }`}
                        >
                          {comment.label}
                        </span>
                      )}
                      <p className="comment-anchor">“{comment.anchor}”</p>
                      <div className="comment-body">
                        <ChatMarkdown text={comment.body} />
                      </div>
                      <div className="hunk-card-actions">
                        <button
                          type="button"
                          className="small-btn"
                          disabled={running}
                          onClick={(e) => {
                            e.stopPropagation();
                            onTurnCommentIntoEdit(comment);
                          }}
                        >
                          <Wand2 size={12} />{" "}
                          {isAiFlag ? "Rewrite in my voice" : "Propose edit"}
                        </button>
                        <button
                          type="button"
                          className="small-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            onDismissComment(comment.id);
                          }}
                        >
                          Dismiss
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {running && (
              <details className="activity-feed" key={runStartedAt}>
                <summary className="chat-thinking">
                  <ChevronRight size={12} />
                  <Loader2 size={13} className="spin" />
                  <span className="chat-thinking-label" role="status">
                    {currentStep?.status === "running" ? currentStep.label : "Thinking…"}
                  </span>
                  {elapsedSecs > 0 && (
                    <span className="chat-thinking-timer">
                      {elapsedSecs}s
                    </span>
                  )}
                </summary>

                {liveActivity.length > 0 && (
                  <div className="activity-list">
                    {liveActivity.map((step) => {
                      const thoughtKey = `live:${step.id}`;
                      const isThoughtExpanded =
                        Boolean(expandedThoughtIds[thoughtKey]);
                      const isLongDetail = (step.detail?.length ?? 0) > 140;
                      return (
                        <div
                          key={step.id}
                          className={`activity-step is-${step.kind} is-${step.status}`}
                        >
                          <div className="activity-step-row">
                            <span className="activity-step-icon">
                              {step.kind === "thinking" ? (
                                <Brain size={11} />
                              ) : step.kind === "command" ? (
                                <Terminal size={11} />
                              ) : step.label.startsWith("Search") ||
                                step.label.startsWith("Find") ||
                                step.label.startsWith("Web") ? (
                                <Search size={11} />
                              ) : (
                                <FileText size={11} />
                              )}
                            </span>
                            <span
                              className="activity-step-label"
                              title={step.label}
                            >
                              {step.label}
                            </span>
                            {step.status === "running" ? (
                              <Loader2
                                size={10}
                                className="spin activity-step-spinner"
                              />
                            ) : (
                              <Check size={11} className="activity-step-done" />
                            )}
                          </div>
                          {step.detail && (
                            <div
                              className={`activity-step-detail ${step.kind === "thinking" ? "is-thought" : ""} ${isThoughtExpanded ? "is-expanded" : ""}`}
                              onClick={
                                isLongDetail
                                  ? () =>
                                      setExpandedThoughtIds((prev) => ({
                                        ...prev,
                                        [thoughtKey]: !prev[thoughtKey],
                                      }))
                                  : undefined
                              }
                              title={
                                isLongDetail
                                  ? "Click to expand or collapse"
                                  : undefined
                              }
                            >
                              {step.detail}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </details>
            )}

            {error && <p className="drawer-error">{error}</p>}

          </div>
        )}
      </div>

      {hunks.length > 0 && (
        <div className="pending-tray">
          <div className="pending-tray-header">
            <button
              type="button"
              className="pending-tray-toggle"
              aria-expanded={showChangesTray}
              onClick={() => setShowChangesTray((v) => !v)}
            >
              {showChangesTray ? (
                <ChevronDown size={13} />
              ) : (
                <ChevronUp size={13} />
              )}
              <span>
                {hunks.length} <span className="pending-label">pending </span>{hunks.length === 1 ? "edit" : "edits"}
              </span>
            </button>
            <div className="pending-tray-bulk">
              {chatMode !== "craft" && (
                <button
                  type="button"
                  className="small-btn small-btn-accept"
                  onClick={onAcceptAll}
                >
                  Accept all
                </button>
              )}
              <button
                type="button"
                className="small-btn small-btn-reject"
                onClick={onRejectAll}
              >
                Reject all
              </button>
            </div>
          </div>

          {showChangesTray && (
            <div className="pending-tray-list">
              {Array.from(grouped.entries()).map(([kind, items]) => (
                <div key={kind} className="hunk-group">
                  <div className="hunk-group-header">
                    <span className={`cm-hunk-badge cm-hunk-badge-${kind}`}>
                      {KIND_LABELS[kind]} ({items.length})
                    </span>
                    {items.length > 1 && (grouped.size > 1 || chatMode === "craft") && (
                      <button
                        type="button"
                        className="link-btn"
                        onClick={() => onAcceptKind(kind)}
                      >
                        Accept all {KIND_LABELS[kind].toLowerCase()}
                      </button>
                    )}
                  </div>

                  {items.map((hunk) => (
                    <button
                      type="button"
                      key={hunk.id}
                      ref={hunk.id === focusedId ? focusedRowRef : undefined}
                      className="edit-summary"
                      aria-current={hunk.id === focusedId}
                      title={hunk.rationale}
                      onClick={() => onFocusHunk(hunk.id)}
                    >
                      {hunk.original.trim() || hunk.replacement.trim() || hunk.rationale}
                    </button>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Multi-turn Free-Text Composer with `/` Slash Command & Popover Pickers */}
      <div className="chat-composer" ref={composerRef}>
        {openMenu === "mode" && (
          <div className="composer-popover" role="menu" aria-label="Conversation mode">
            {CHAT_MODE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                role="menuitemradio"
                aria-checked={chatMode === opt.id}
                className={`composer-popover-item ${chatMode === opt.id ? "is-selected" : ""}`}
                onClick={() => {
                  onChatModeChange(opt.id);
                  setOpenMenu(null);
                }}
              >
                <div className="composer-popover-row">
                  <span className="composer-popover-label">{opt.label}</span>
                  {chatMode === opt.id && <Check size={12} />}
                </div>
                <span className="composer-popover-desc">{opt.desc}</span>
              </button>
            ))}
          </div>
        )}

        {openMenu === "model" && (
          <div className="composer-popover composer-popover-scroll" role="menu" aria-label="Model and thinking effort">
            <label className="effort-picker">
              Thinking effort
              <select value={effort} onChange={(e) => onEffortChange(e.target.value as EffortLevel)}>
                {effortOptions.map((level) => (
                  <option key={level} value={level}>{EFFORT_LABELS[level]}</option>
                ))}
              </select>
            </label>
            <div className="composer-popover-group">
              {provider === "anthropic_api"
                ? "Anthropic API"
                : providerStatus?.claude_cli_available === false
                  ? "Claude CLI (not found)"
                  : "Claude CLI"}
            </div>
            {CLAUDE_MODELS.map((opt) => {
              const effProvider: ProviderKind =
                provider === "anthropic_api" ? "anthropic_api" : "claude_cli";
              const isSelected = provider === effProvider && model === opt.model;
              const isDisabled =
                effProvider === "claude_cli" &&
                providerStatus?.claude_cli_available === false;
              return (
                <button
                  key={`${effProvider}::${opt.model}`}
                  type="button"
                  role="menuitemradio"
                  aria-checked={isSelected}
                  disabled={isDisabled}
                  className={`composer-popover-item ${isSelected ? "is-selected" : ""}`}
                  onClick={() => {
                    onSelectModel(effProvider, opt.model);
                    setOpenMenu(null);
                  }}
                >
                  <div className="composer-popover-row">
                    <span className="composer-popover-label">{opt.label}</span>
                    {isSelected && <Check size={12} />}
                  </div>
                </button>
              );
            })}

            <div className="composer-popover-group">
              {providerStatus?.agy_cli_available === false
                ? "Antigravity CLI (not found)"
                : "Antigravity (agy)"}
            </div>
            {AGY_MODELS.map((opt) => {
              const isSelected = provider === "agy_cli" && model === opt.model;
              return (
                <button
                  key={`agy_cli::${opt.model}`}
                  type="button"
                  role="menuitemradio"
                  aria-checked={isSelected}
                  disabled={providerStatus?.agy_cli_available === false}
                  className={`composer-popover-item ${isSelected ? "is-selected" : ""}`}
                  onClick={() => {
                    onSelectModel("agy_cli", opt.model);
                    setOpenMenu(null);
                  }}
                >
                  <div className="composer-popover-row">
                    <span className="composer-popover-label">{opt.label}</span>
                    {isSelected && <Check size={12} />}
                  </div>
                </button>
              );
            })}

            <div className="composer-popover-group">
              {providerStatus?.codex_cli_available === false
                ? "Codex CLI (not found)"
                : "Codex"}
            </div>
            {CODEX_MODELS.map((opt) => {
              const isSelected = provider === "codex_cli" && model === opt.model;
              return (
                <button
                  key={`codex_cli::${opt.model}`}
                  type="button"
                  role="menuitemradio"
                  aria-checked={isSelected}
                  disabled={providerStatus?.codex_cli_available === false}
                  className={`composer-popover-item ${isSelected ? "is-selected" : ""}`}
                  onClick={() => {
                    onSelectModel("codex_cli", opt.model);
                    setOpenMenu(null);
                  }}
                >
                  <div className="composer-popover-row">
                    <span className="composer-popover-label">{opt.label}</span>
                    {isSelected && <Check size={12} />}
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {showSlashMenu && (
          <div className="slash-menu" role="listbox" aria-label="Skills">
            {matchedSkills.length > 0 ? (
              <>
                <div className="slash-menu-list">
                  {matchedSkills.map((skill, idx) => {
                    const isSelected = idx === slashIndex;
                    return (
                      <button
                        key={skill.slug}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        className={`slash-item ${isSelected ? "is-selected" : ""}`}
                        onMouseEnter={() => setSlashIndex(idx)}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          runSkill(skill);
                        }}
                      >
                        <div className="slash-item-top">
                          <span className="slash-slug">/{skill.slug}</span>
                          {skill.runner === "pangram" && (
                            <span className="slash-badge">pangram</span>
                          )}
                          {!skill.allow_edits && skill.runner !== "pangram" && (
                            <span className="slash-badge">notes only</span>
                          )}
                          {skill.source === "workspace" && (
                            <span className="slash-badge">workspace</span>
                          )}
                        </div>
                        <span className="slash-desc">{skill.description}</span>
                      </button>
                    );
                  })}
                </div>
                <div className="slash-hint-bar">
                  <span>↵ run</span>
                  <span>⇥ add args</span>
                  <span>esc close</span>
                </div>
              </>
            ) : (
              <div className="slash-empty">
                No skill matching <code>/{slashQuery}</code>
              </div>
            )}
          </div>
        )}

        {tutor && (
          <div className="composer-selection-pill">
            <span>Socratic Tutor · Reply or type “show progress”</span>
            <button
              type="button"
              className="composer-selection-clear"
              onClick={onNewThread}
              disabled={running}
              title="Leave tutoring and start a new chat"
              aria-label="Leave tutoring and start a new chat"
            >
              <X size={11} />
            </button>
          </div>
        )}

        {activeSelection && scopeToSelection && (
          <div className="composer-selection-pill">
            <span>
              Selection · {selectionWordCount}{" "}
              {selectionWordCount === 1 ? "word" : "words"}
            </span>
            <button
              type="button"
              className="composer-selection-clear"
              onClick={() => setScopeToSelection(false)}
              title="Talk about the full document instead"
            >
              <X size={11} />
            </button>
          </div>
        )}

        {quotes.length > 0 && (
          <div className="composer-quotes">
            {quotes.map((quote, i) => (
              <div className="chat-reply-quote" key={i}>
                <button
                  type="button"
                  className="composer-selection-clear"
                  aria-label="Remove quote"
                  title="Remove quote"
                  onClick={() => {
                    setPendingQuotes(quotes.filter((q) => q !== quote));
                    textareaRef.current?.focus();
                  }}
                >
                  <X size={13} />
                </button>
                <span>Replying to Assistant</span>
                <div>{quote.text}</div>
              </div>
            ))}
          </div>
        )}
        <div className="composer-box">
          <textarea
            ref={textareaRef}
            className="composer-textarea"
            rows={2}
            placeholder={
              activeSelection && scopeToSelection
                ? "Ask about this selection or type /…"
                : "Ask or type / for skills…"
            }
            value={draft}
            disabled={running}
            onChange={(e) => {
              setDraft(e.target.value);
              e.target.style.height = "auto";
              e.target.style.height = `${Math.min(e.target.scrollHeight, 140)}px`;
            }}
            onKeyDown={(e) => {
              if (showSlashMenu && matchedSkills.length > 0) {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setSlashIndex((i) => (i + 1) % matchedSkills.length);
                  return;
                }
                if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setSlashIndex(
                    (i) => (i - 1 + matchedSkills.length) % matchedSkills.length,
                  );
                  return;
                }
                if (e.key === "Tab") {
                  e.preventDefault();
                  const picked = matchedSkills[slashIndex] ?? matchedSkills[0];
                  if (picked) completeSkill(picked);
                  return;
                }
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  const picked = matchedSkills[slashIndex] ?? matchedSkills[0];
                  if (picked) runSkill(picked);
                  return;
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  setSlashDismissed(true);
                  return;
                }
              }

              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                handleSubmit();
              }
            }}
          />
          <div className="composer-footer">
            <div className="composer-pickers">
              <button
                type="button"
                className={`composer-pill ${openMenu === "mode" ? "is-open" : ""}`}
                disabled={running}
                onClick={() =>
                  setOpenMenu((m) => (m === "mode" ? null : "mode"))
                }
                title={`Mode: ${activeModeLabel}`}
              >
                <span>{activeModeLabel}</span>
                <ChevronDown size={11} className="composer-pill-chevron" />
              </button>

              <span className="composer-sep" aria-hidden="true" />

              <button
                type="button"
                className={`composer-pill ${openMenu === "model" ? "is-open" : ""}`}
                disabled={running}
                onClick={() =>
                  setOpenMenu((m) => (m === "model" ? null : "model"))
                }
                title={`${activeModelOption?.label ?? model} · ${EFFORT_LABELS[effort]} effort`}
              >
                <span>{activeModelShort}</span>
                <ChevronDown size={11} className="composer-pill-chevron" />
              </button>
            </div>

            <button
              type="button"
              className="composer-send-btn"
              disabled={running || !draft.trim()}
              onClick={handleSubmit}
              title="Send (Enter)"
            >
              {running ? (
                <Loader2 size={13} className="spin" />
              ) : (
                <ArrowUp size={13} />
              )}
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
}
