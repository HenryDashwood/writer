import { editorText, reconcileText } from "./diskChanges";
import { chatPrompt, planChatEdit } from "./chatEdit";
import { ProjectSwitcher } from "./components/ProjectSwitcher";
import { projectTabs, recentProjectLimit } from "./projects";
import type { Text } from "@codemirror/state";
import { listen } from "@tauri-apps/api/event";
import { useEffectEvent, useImperativeHandle, useLayoutEffect, useSyncExternalStore, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Code2,
  Download,
  FilePlus,
  FolderOpen,
  Loader2,
  PanelLeft,
  PanelRight,
  RefreshCw,
  Save,
  X,
} from "lucide-react";
import {
  checkProviders,
  clearApiKey,
  confirmAction,
  copyEntry,
  copyTextToClipboard,
  createFile,
  createFolder,
  deleteSkill,
  duplicateFile,
  ensureMdxServer,
  getApiKeyStatus,
  getPromptConfig,
  listSkills,
  loadDocumentThreads,
  moveEntry,
  onCheckForUpdates,
  onLlmActivity,
  onOpenExternalFile,
  onWorkspaceFileChanged,
  onWorkspaceTreeChanged,
  openWithDefaultApp,
  openWorkspace,
  pickWorkspaceFolder,
  pushMdxBuffer,
  readDocument,
  refreshWorkspace,
  remapDocumentThreads,
  renameEntry,
  resetPromptConfig,
  resolveExternalPath,
  revealInFinder,
  runChatTurn,
  runPangramCheck,
  saveApiKey,
  saveDocument,
  saveDocumentThreads,
  savePromptConfig,
  saveSkill,
  takePendingOpenFiles,
  trashEntry,
} from "./api";
import { FindBar } from "./components/FindBar";
import {
  defaultModelForProvider,
  ReviewDrawer,
  supportsXhighEffort,
} from "./components/ReviewDrawer";
import {
  SettingsPage,
  type SettingsSection,
} from "./components/SettingsPage";
import { Sidebar } from "./components/Sidebar";
import { TabBar } from "./components/TabBar";
import { useWriterUpdates, WriterUpdates } from "./components/WriterUpdates";
import type { ActiveComment, DiffOverlayState } from "./editor/diffExtension";
import type {
  FindOptions,
  FindStateSnapshot,
} from "./editor/searchExtension";
import { getDocumentModeInfo } from "./editor/codeMode";
import {
  type CursorAnchorRect,
  EditorCanvas,
  type EditorCanvasHandle,
  type SelectionSnapshot,
} from "./editor/EditorCanvas";
import type {
  ApiKeyService,
  ApiKeyStatus,
  ChatMessage,
  ChatMode,
  ChatQuote,
  ChatThread,
  ChatThreadItem,
  DocumentThreadsFileWire,
  EditMode,
  EffortLevel,
  FileNode,
  HeadingItem,
  LlmActivityEvent,
  PageMetadata,
  PromptConfig,
  ProviderKind,
  ProviderStatus,
  SaveSkillInput,
  Skill,
  SkillsCatalog,
  ThemePreference,
} from "./types";

const WORKSPACE_STORAGE_KEY = "writer:last-workspace";
const PROJECT_ACTIVE_PREFIX = "writer:active-tab:";
const LAST_FILE_STORAGE_KEY = "writer:last-file";
const RECENT_WORKSPACES_KEY = "writer:recent-workspaces";
const THEME_STORAGE_KEY = "writer:theme";
const darkMode = window.matchMedia("(prefers-color-scheme: dark)");

function subscribeToAppearance(onChange: () => void) {
  darkMode.addEventListener("change", onChange);
  return () => darkMode.removeEventListener("change", onChange);
}
const PROVIDER_STORAGE_KEY = "writer:provider";
const MODEL_STORAGE_KEY = "writer:model";
const EFFORT_STORAGE_KEY = "writer:effort";
const CHAT_MODE_STORAGE_KEY = "writer:chat-mode";
const LEFT_WIDTH_STORAGE_KEY = "writer:left-width";
const ASSISTANT_OPEN_KEY = "writer:assistant-open";
const RIGHT_WIDTH_STORAGE_KEY = "writer:right-width";
const EDITOR_WIDTH_STORAGE_KEY = "writer:editor-width";
const OPEN_TABS_STORAGE_PREFIX = "writer:open-tabs:";

// Keep word-count renders local to the label, even with a large file tree open.
function WordCount({ ref }: { ref: React.Ref<(count: number) => void> }) {
  const [count, setCount] = useState(0);
  useImperativeHandle(ref, () => setCount, []);
  return (
    <span className="word-count">
      {count > 0 ? `${count.toLocaleString()} words` : ""}
    </span>
  );
}

interface OpenTab {
  path: string;
  content: string;
  diskContent: string;
  outline: HeadingItem[];
  metadata: PageMetadata | null;
  wordCount: number;
  writerGuide: string | null;
  writerGuidePath: string | null;
  dirty: boolean;
  loaded: boolean;
}

function loadSavedTabPaths(workspace: string): string[] {
  try {
    const raw = localStorage.getItem(`${OPEN_TABS_STORAGE_PREFIX}${workspace}`);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((p): p is string => typeof p === "string")
      : [];
  } catch {
    return [];
  }
}

function saveTabPaths(workspace: string | null, tabs: OpenTab[]) {
  if (!workspace) return;
  try {
    localStorage.setItem(
      `${OPEN_TABS_STORAGE_PREFIX}${workspace}`,
      JSON.stringify(tabs.map((t) => t.path)),
    );
  } catch {
    // Ignore storage quota errors.
  }
}

const DEFAULT_LEFT_WIDTH = 248;
const MIN_LEFT_WIDTH = 180;
const MAX_LEFT_WIDTH = 480;

const DEFAULT_RIGHT_WIDTH = 344;
const MIN_RIGHT_WIDTH = 260;
const MAX_RIGHT_WIDTH = 640;

const DEFAULT_EDITOR_WIDTH_CH = 68;
const MIN_EDITOR_WIDTH_CH = 50;
const MAX_EDITOR_WIDTH_CH = 110;

function loadEditorWidthCh(): number {
  const raw = localStorage.getItem(EDITOR_WIDTH_STORAGE_KEY);
  if (raw === "0") return 0; // 0 = Full width
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_EDITOR_WIDTH_CH;
  return Math.max(MIN_EDITOR_WIDTH_CH, Math.min(MAX_EDITOR_WIDTH_CH, Math.round(parsed)));
}

function loadPanelWidth(key: string, fallback: number, min: number, max: number): number {
  const raw = Number(localStorage.getItem(key));
  if (!Number.isFinite(raw) || raw <= 0) return fallback;
  return Math.max(min, Math.min(max, Math.round(raw)));
}

function loadRecentWorkspaces(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_WORKSPACES_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string").slice(0, recentProjectLimit)
      : [];
  } catch {
    return [];
  }
}

function recordRecentWorkspace(path: string): string[] {
  const next = [path, ...loadRecentWorkspaces().filter((p) => p !== path)].slice(
    0,
    recentProjectLimit,
  );
  localStorage.setItem(RECENT_WORKSPACES_KEY, JSON.stringify(next));
  return next;
}

/**
 * Updates `activePath` if either the file itself or one of its ancestor folders
 * was renamed or moved from `oldPath` to `newPath`.
 */
function remapAffectedPath(
  activePath: string | null,
  oldPath: string,
  newPath: string,
): string | null {
  if (!activePath) return null;
  if (activePath === oldPath) return newPath;
  if (activePath.startsWith(`${oldPath}/`)) {
    return `${newPath}${activePath.slice(oldPath.length)}`;
  }
  return activePath;
}

function wireToThreads(wire: DocumentThreadsFileWire): ChatThread[] {
  return wire.threads.map((t) => ({
    id: t.id,
    title: t.title,
    createdAtMs: t.created_at_ms,
    updatedAtMs: t.updated_at_ms,
    messages: t.messages.map((m) => ({
      id: m.id,
      role: m.role,
      content: m.content,
      mode: m.mode ?? null,
      skillSlug: m.skill_slug ?? null,
      selectionPreview: m.selection_preview ?? null,
      editCount: m.edit_count ?? undefined,
      rejected: m.rejected,
      quotes: m.quotes,
      commentCount: m.comment_count ?? undefined,
      meta: m.meta ?? null,
      pinned: Boolean(m.pinned),
      hidden: Boolean(m.hidden),
    })),
  }));
}

function threadsToWire(
  filePath: string,
  activeThreadId: string | null,
  threads: ChatThread[],
): DocumentThreadsFileWire {
  return {
    file_path: filePath,
    active_thread_id: activeThreadId,
    threads: threads.map((t) => ({
      id: t.id,
      title: t.title,
      created_at_ms: t.createdAtMs,
      updated_at_ms: t.updatedAtMs,
      messages: t.messages.map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        mode: m.mode ?? null,
        skill_slug: m.skillSlug ?? null,
        selection_preview: m.selectionPreview ?? null,
        edit_count: m.editCount ?? null,
        rejected: m.rejected,
        quotes: m.quotes,
        comment_count: m.commentCount ?? null,
        meta: m.meta ?? null,
        pinned: Boolean(m.pinned),
        hidden: Boolean(m.hidden),
      })),
    })),
  };
}

function buildThreadTitle(userText: string, skillSlug?: string | null): string {
  const clean = userText.replace(/\s+/g, " ").trim();
  const prefix = skillSlug ? `/${skillSlug} · ` : "";
  const combined = `${prefix}${clean}`;
  return combined.length > 56 ? `${combined.slice(0, 53)}…` : combined;
}

function computeCmdKModalStyle(
  anchor: CursorAnchorRect | null,
): React.CSSProperties {
  if (!anchor || anchor.paneWidth <= 0) {
    return {
      top: 24,
      left: "50%",
      transform: "translateX(-50%)",
      width: "min(520px, calc(100% - 32px))",
    };
  }

  const margin = 16;
  const maxPaneWidth = Math.max(240, anchor.paneWidth - margin * 2);
  const preferredWidth = Math.min(540, Math.max(360, anchor.contentWidth));
  const width = Math.min(preferredWidth, maxPaneWidth);

  const rawLeft = anchor.contentLeft;
  const left = Math.max(
    margin,
    Math.min(rawLeft, anchor.paneWidth - width - margin),
  );

  // Anchor bottom edge 10px above the cursor/selection line when there is room;
  // automatically flip below the selection if cursor is near the very top edge.
  const gap = 10;
  const minRoomAbove = 112;
  if (anchor.top >= minRoomAbove) {
    const bottom = Math.max(
      margin,
      Math.min(anchor.paneHeight - anchor.top + gap, anchor.paneHeight - 96),
    );
    return { left, width, bottom };
  }

  const top = Math.max(
    margin,
    Math.min(anchor.bottom + gap, Math.max(margin, anchor.paneHeight - 110)),
  );
  return { left, width, top };
}

export default function App() {
  const editorRef = useRef<EditorCanvasHandle | null>(null);
  const editorPaneRef = useRef<HTMLDivElement | null>(null);
  const cmdKFormRef = useRef<HTMLFormElement | null>(null);
  const cmdKInputRef = useRef<HTMLInputElement | null>(null);

  const [themePreference, setThemePreference] = useState<ThemePreference>(() => {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    return saved === "light" || saved === "dark" ? saved : "system";
  });
  const systemDark = useSyncExternalStore(subscribeToAppearance, () => darkMode.matches);
  const theme = themePreference === "system" ? (systemDark ? "dark" : "light") : themePreference;
  const [focusMode, setFocusMode] = useState(false);
  const [showLeft, setShowLeft] = useState(true);
  const [showRight, setShowRight] = useState(
    () => localStorage.getItem(ASSISTANT_OPEN_KEY) === "true",
  );
  const toggleAssistant = useCallback(() => {
    if (focusMode) {
      setFocusMode(false);
      setShowRight(true);
      return;
    }
    const next = !showRight;
    localStorage.setItem(ASSISTANT_OPEN_KEY, String(next));
    setShowRight(next);
  }, [showRight, focusMode]);
  const [leftWidth, setLeftWidth] = useState<number>(() =>
    loadPanelWidth(
      LEFT_WIDTH_STORAGE_KEY,
      DEFAULT_LEFT_WIDTH,
      MIN_LEFT_WIDTH,
      MAX_LEFT_WIDTH,
    ),
  );
  const [rightWidth, setRightWidth] = useState<number>(() =>
    loadPanelWidth(
      RIGHT_WIDTH_STORAGE_KEY,
      DEFAULT_RIGHT_WIDTH,
      MIN_RIGHT_WIDTH,
      MAX_RIGHT_WIDTH,
    ),
  );
  const [editorWidthCh, setEditorWidthCh] = useState<number>(() =>
    loadEditorWidthCh(),
  );
  const [resizingSide, setResizingSide] = useState<"left" | "right" | null>(
    null,
  );

  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const openSwitcher = useCallback(() => {
    setSwitchError(null);
    setSwitcherOpen(true);
  }, []);
  const [workspacePath, setWorkspacePath] = useState<string | null>(null);
  const [recentWorkspaces, setRecentWorkspaces] = useState<string[]>(() =>
    loadRecentWorkspaces(),
  );
  const [showAllFiles, setShowAllFiles] = useState(true);
  const [createFileTrigger, setCreateFileTrigger] = useState(0);
  const [tree, setTree] = useState<FileNode[]>([]);
  const [openTabs, setOpenTabs] = useState<OpenTab[]>([]);
  const openTabsRef = useRef<OpenTab[]>([]);
  openTabsRef.current = openTabs;
  const [activeFilePath, setActiveFilePath] = useState<string | null>(null);
  const [outline, setOutline] = useState<HeadingItem[]>([]);
  const [pageMetadata, setPageMetadata] = useState<PageMetadata | null>(null);
  const wordCountRef = useRef(0);
  const updateCountLabel = useRef<((count: number) => void) | null>(null);
  const setWordCount = useCallback((count: number) => {
    wordCountRef.current = count;
    updateCountLabel.current?.(count);
  }, []);
  const [writerGuide, setWriterGuide] = useState<string | null>(null);
  const [writerGuidePath, setWriterGuidePath] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const updates = useWriterUpdates();
  const { enabled: updatesEnabled, check: checkForUpdates } = updates;
  const [externalChange, setExternalChange] = useState<
    null | "modified" | "deleted"
  >(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  // MDX live inline component rendering state
  const [sourceMode, setSourceMode] = useState(false);
  const [inlineIslandsEnabled, setInlineIslandsEnabled] = useState(true);
  const [mdxServerUrl, setMdxServerUrl] = useState<string | null>(null);
  const [islandRev, setIslandRev] = useState(0);
  const bufferSyncTimerRef = useRef<number | null>(null);

  // LLM / Persistent per-document multi-turn conversation state
  const [docThreads, setDocThreads] = useState<ChatThread[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const docThreadsRef = useRef<ChatThread[]>(docThreads);
  docThreadsRef.current = docThreads;
  const activeThreadIdRef = useRef<string | null>(activeThreadId);
  activeThreadIdRef.current = activeThreadId;
  const [activeSelection, setActiveSelection] =
    useState<SelectionSnapshot | null>(null);
  const [provider, setProvider] = useState<ProviderKind>(() => {
    const saved = localStorage.getItem(PROVIDER_STORAGE_KEY);
    if (
      saved === "claude_cli" ||
      saved === "agy_cli" ||
      saved === "codex_cli" ||
      saved === "anthropic_api"
    ) {
      return saved;
    }
    return "claude_cli";
  });
  const [model, setModel] = useState<string>(
    () => localStorage.getItem(MODEL_STORAGE_KEY) || "sonnet",
  );
  const [effort, setEffort] = useState<EffortLevel>(() => {
    const saved = localStorage.getItem(EFFORT_STORAGE_KEY);
    if (
      saved === "low" ||
      saved === "medium" ||
      saved === "high" ||
      saved === "xhigh" ||
      saved === "max"
    ) {
      return saved;
    }
    return "medium";
  });
  const [chatMode, setChatMode] = useState<ChatMode>(() => {
    const saved = localStorage.getItem(CHAT_MODE_STORAGE_KEY);
    if (saved === "craft" || saved === "standard" || saved === "concise") {
      return saved;
    }
    return "craft";
  });
  const [providerStatus, setProviderStatus] = useState<ProviderStatus | null>(
    null,
  );
  const [apiKeyStatus, setApiKeyStatus] = useState<ApiKeyStatus | null>(null);
  const [skillsCatalog, setSkillsCatalog] = useState<SkillsCatalog | null>(
    null,
  );
  const [promptConfig, setPromptConfig] = useState<PromptConfig | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] =
    useState<SettingsSection>("skills");
  const [runningPass, setRunningPass] = useState(false);
  const [liveActivity, setLiveActivity] = useState<LlmActivityEvent[]>([]);
  const liveActivityRef = useRef<LlmActivityEvent[]>([]);
  liveActivityRef.current = liveActivity;
  const [runStartedAt, setRunStartedAt] = useState<number | null>(null);
  const [passError, setPassError] = useState<string | null>(null);

  // Cmd+K floating modal state
  const [cmdKOpen, setCmdKOpen] = useState(false);
  const [cmdKSelection, setCmdKSelection] = useState<SelectionSnapshot | null>(
    null,
  );
  const [cmdKAnchor, setCmdKAnchor] = useState<CursorAnchorRect | null>(null);
  const [cmdKPrompt, setCmdKPrompt] = useState("");

  // Cmd+F Find & Replace state
  const [findOpen, setFindOpen] = useState(false);
  const [findShowReplace, setFindShowReplace] = useState(false);
  const [findFocusNonce, setFindFocusNonce] = useState(0);
  const [findOptions, setFindOptions] = useState<FindOptions>({
    query: "",
    caseSensitive: false,
    wholeWord: false,
    regex: false,
  });
  const [findReplaceText, setFindReplaceText] = useState("");
  const [findSnapshot, setFindSnapshot] = useState<FindStateSnapshot>({
    total: 0,
    currentIndex: -1,
    error: null,
  });

  const [diffState, setDiffState] = useState<DiffOverlayState>({
    hunks: [],
    focusedId: null,
    comments: [],
    focusedCommentId: null,
  });

  const activeFileRef = useRef<string | null>(null);
  activeFileRef.current = activeFilePath;
  const workspacePathRef = useRef<string | null>(null);
  workspacePathRef.current = workspacePath;
  const showAllFilesRef = useRef<boolean>(true);
  showAllFilesRef.current = showAllFiles;
  const mdxServerUrlRef = useRef<string | null>(null);
  mdxServerUrlRef.current = mdxServerUrl;
  const dirtyRef = useRef<boolean>(false);
  dirtyRef.current = dirty;
  const diffHunkCountRef = useRef<number>(0);
  diffHunkCountRef.current = diffState.hunks.length;
  const savingRef = useRef<boolean>(false);
  const hydratedWorkspaceRef = useRef<string | null>(null);
  const lastExternalDiskContentRef = useRef<string | null>(null);
  const diskReadId = useRef(0);

  const isMdxFile = Boolean(activeFilePath?.toLowerCase().endsWith(".mdx"));
  const isProseFile = !getDocumentModeInfo(activeFilePath).isCode;

  // Lazily start the local Bun MDX sidecar when an `.mdx` file is opened.
  useEffect(() => {
    if (!activeFilePath || !isMdxFile || mdxServerUrl) return;

    ensureMdxServer()
      .then((info) => {
        setMdxServerUrl(info.base_url);
      })
      .catch(() => {});
  }, [activeFilePath, isMdxFile, mdxServerUrl]);

  // Prime the sidecar's live buffer without tearing down & reloading mounted islands.
  useEffect(() => {
    if (!mdxServerUrl || !activeFilePath || !isMdxFile) return;
    const content = editorRef.current?.getContent() ?? "";
    void pushMdxBuffer(mdxServerUrl, activeFilePath, content).catch(() => {});
  }, [mdxServerUrl, activeFilePath, isMdxFile]);

  const scheduleBufferSync = useCallback((doc: Text) => {
    const url = mdxServerUrlRef.current;
    const file = activeFileRef.current;
    if (!url || !file || !file.toLowerCase().endsWith(".mdx")) return;
    if (bufferSyncTimerRef.current) {
      window.clearTimeout(bufferSyncTimerRef.current);
    }
    bufferSyncTimerRef.current = window.setTimeout(() => {
      void pushMdxBuffer(url, file, doc.toString());
    }, 350);
  }, []);

  const mdxIslandConfig = useMemo(
    () => ({
      baseUrl: mdxServerUrl,
      filePath: isMdxFile ? activeFilePath : null,
      theme,
      enabled: inlineIslandsEnabled && isMdxFile && Boolean(mdxServerUrl),
      revision: islandRev,
      pageMetadata,
    }),
    [
      activeFilePath,
      inlineIslandsEnabled,
      isMdxFile,
      islandRev,
      mdxServerUrl,
      pageMetadata,
      theme,
    ],
  );

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
  }, [theme]);

  useEffect(() => {
    localStorage.setItem(THEME_STORAGE_KEY, themePreference);
  }, [themePreference]);

  useEffect(() => {
    localStorage.setItem(PROVIDER_STORAGE_KEY, provider);
  }, [provider]);

  useEffect(() => {
    localStorage.setItem(MODEL_STORAGE_KEY, model);
  }, [model]);

  useEffect(() => {
    localStorage.setItem(EFFORT_STORAGE_KEY, effort);
  }, [effort]);

  useEffect(() => {
    localStorage.setItem(CHAT_MODE_STORAGE_KEY, chatMode);
  }, [chatMode]);

  useEffect(() => {
    localStorage.setItem(LEFT_WIDTH_STORAGE_KEY, String(leftWidth));
  }, [leftWidth]);

  useEffect(() => {
    localStorage.setItem(RIGHT_WIDTH_STORAGE_KEY, String(rightWidth));
  }, [rightWidth]);

  useEffect(() => {
    localStorage.setItem(EDITOR_WIDTH_STORAGE_KEY, String(editorWidthCh));
  }, [editorWidthCh]);

  useEffect(() => {
    if (workspacePath && hydratedWorkspaceRef.current === workspacePath) {
      saveTabPaths(workspacePath, openTabs);
      const key = PROJECT_ACTIVE_PREFIX + workspacePath;
      if (activeFilePath) localStorage.setItem(key, activeFilePath);
      else localStorage.removeItem(key);
    }
  }, [openTabs, workspacePath, activeFilePath]);

  // Keep inline find highlights & match count in sync when switching tabs while ⌘F is open.
  useEffect(() => {
    if (!activeFilePath) return;
    if (findOpen) {
      editorRef.current?.setFindOptions(findOptions);
    }
  }, [activeFilePath, findOpen, findOptions]);

  const startResize = useCallback(
    (side: "left" | "right", startX: number) => {
      const startWidth = side === "left" ? leftWidth : rightWidth;
      const otherWidth =
        side === "left"
          ? showRight
            ? rightWidth
            : 0
          : showLeft
            ? leftWidth
            : 0;
      const minW = side === "left" ? MIN_LEFT_WIDTH : MIN_RIGHT_WIDTH;
      const maxHard = side === "left" ? MAX_LEFT_WIDTH : MAX_RIGHT_WIDTH;

      setResizingSide(side);

      const onMouseMove = (e: MouseEvent) => {
        const delta = side === "left" ? e.clientX - startX : startX - e.clientX;
        const maxByWindow = Math.max(
          minW,
          window.innerWidth - otherWidth - 320,
        );
        const clamped = Math.max(
          minW,
          Math.min(maxHard, maxByWindow, Math.round(startWidth + delta)),
        );
        if (side === "left") {
          setLeftWidth(clamped);
        } else {
          setRightWidth(clamped);
        }
      };

      const onMouseUp = () => {
        setResizingSide(null);
        window.removeEventListener("mousemove", onMouseMove);
        window.removeEventListener("mouseup", onMouseUp);
      };

      window.addEventListener("mousemove", onMouseMove);
      window.addEventListener("mouseup", onMouseUp);
    },
    [leftWidth, rightWidth, showLeft, showRight],
  );

  const handleProviderChange = useCallback((nextProvider: ProviderKind) => {
    setProvider(nextProvider);
    setModel(defaultModelForProvider(nextProvider));
    if (!supportsXhighEffort(nextProvider)) {
      setEffort((prev) => (prev === "xhigh" ? "high" : prev));
    }
  }, []);

  const handleSelectModel = useCallback(
    (nextProvider: ProviderKind, nextModel: string) => {
      setProvider(nextProvider);
      setModel(nextModel);
      if (!supportsXhighEffort(nextProvider)) {
        setEffort((prev) => (prev === "xhigh" ? "high" : prev));
      }
    },
    [],
  );

  useEffect(() => {
    checkProviders()
      .then((status) => {
        setProviderStatus(status);
        setProvider((current) => {
          const isReady =
            (current === "claude_cli" && status.claude_cli_available) ||
            (current === "agy_cli" && status.agy_cli_available) ||
            (current === "codex_cli" && status.codex_cli_available) ||
            current === "anthropic_api";
          if (isReady) return current;
          const fallback: ProviderKind = status.claude_cli_available
            ? "claude_cli"
            : status.agy_cli_available
              ? "agy_cli"
              : status.codex_cli_available
                ? "codex_cli"
                : status.anthropic_env_key_set
                  ? "anthropic_api"
                  : current;
          if (fallback !== current) {
            setModel(defaultModelForProvider(fallback));
          }
          return fallback;
        });
      })
      .catch(() => {});
  }, []);

  const reloadSkills = useCallback((root: string | null) => {
    listSkills(root)
      .then((catalog) => setSkillsCatalog(catalog))
      .catch(() => {});
  }, []);

  useEffect(() => {
    reloadSkills(workspacePath);
    getApiKeyStatus(workspacePath)
      .then((status) => setApiKeyStatus(status))
      .catch(() => {});
  }, [reloadSkills, workspacePath]);

  // Scope saved conversation history to the open workspace so switching between files
  // keeps your active thread open while agents explore other files in the workspace.
  const threadScopeKey = workspacePath ?? activeFilePath;
  const threadScopeRef = useRef<string | null>(threadScopeKey);
  threadScopeRef.current = threadScopeKey;

  useEffect(() => {
    if (!threadScopeKey) {
      setDocThreads([]);
      setActiveThreadId(null);
      return;
    }
    let cancelled = false;
    loadDocumentThreads(threadScopeKey)
      .then((wire) => {
        if (cancelled) return;
        const loaded = wireToThreads(wire);
        setDocThreads(loaded);
        const preferred =
          wire.active_thread_id &&
          loaded.some((t) => t.id === wire.active_thread_id)
            ? wire.active_thread_id
            : loaded[0]?.id ?? null;
        setActiveThreadId(preferred);
      })
      .catch(() => {
        if (!cancelled) {
          setDocThreads([]);
          setActiveThreadId(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [threadScopeKey]);

  const persistWorkspaceThreads = useCallback(
    (scopeKey: string | null, nextActiveId: string | null, nextThreads: ChatThread[]) => {
      if (!scopeKey) return;
      void saveDocumentThreads(
        threadsToWire(scopeKey, nextActiveId, nextThreads),
      ).catch(() => {});
    },
    [],
  );

  const handleSaveApiKey = useCallback(
    async (service: ApiKeyService, key: string) => {
      const updated = await saveApiKey(service, key, workspacePathRef.current);
      setApiKeyStatus(updated);
    },
    [],
  );

  const handleClearApiKey = useCallback(async (service: ApiKeyService) => {
    const updated = await clearApiKey(service, workspacePathRef.current);
    setApiKeyStatus(updated);
  }, []);

  useEffect(() => {
    getPromptConfig()
      .then((cfg) => setPromptConfig(cfg))
      .catch(() => {});
  }, []);

  const handleOpenSettings = useCallback((section: SettingsSection = "skills") => {
    setSettingsSection(section);
    setSettingsOpen(true);
  }, []);

  useEffect(() => {
    if (!updatesEnabled) return;
    const listener = onCheckForUpdates(() => {
      handleOpenSettings("editor");
      document.getElementById("software-updates")?.scrollIntoView({ block: "nearest" });
      void checkForUpdates();
    }).catch(() => undefined);
    return () => {
      void listener.then((unlisten) => unlisten?.());
    };
  }, [updatesEnabled, checkForUpdates, handleOpenSettings]);

  const handleSaveSkill = useCallback(async (input: SaveSkillInput) => {
    const res = await saveSkill(workspacePathRef.current, input);
    setSkillsCatalog(res.catalog);
    return res.skill;
  }, []);

  const handleDeleteSkill = useCallback(async (skill: Skill) => {
    const ok = await confirmAction(
      `Move skill "/${skill.slug}" to Trash? You can restore it from Finder Trash.`,
      "Delete Skill",
    );
    if (!ok) return;
    const catalog = await deleteSkill(workspacePathRef.current, skill.path);
    setSkillsCatalog(catalog);
  }, []);

  const handleSavePromptConfig = useCallback(async (cfg: PromptConfig) => {
    const saved = await savePromptConfig(cfg);
    setPromptConfig(saved);
  }, []);

  const handleResetPromptConfig = useCallback(async () => {
    const defaults = await resetPromptConfig();
    setPromptConfig(defaults);
  }, []);

  const handleOpenSkillsFolder = useCallback(async () => {
    const dir = skillsCatalog?.app_skills_dir;
    if (!dir) return;
    try {
      await openWithDefaultApp(dir);
    } catch (err) {
      setStatusMessage(String(err));
    }
  }, [skillsCatalog?.app_skills_dir]);

  const flashStatus = useCallback((msg: string, ms = 2500) => {
    setStatusMessage(msg);
    if (ms > 0) {
      window.setTimeout(() => {
        setStatusMessage((prev) => (prev === msg ? null : prev));
      }, ms);
    }
  }, []);

  const loadWorkspace = useCallback(
    async (
      path: string,
      includeAll = showAllFilesRef.current,
      opts?: { skipHydrationMark?: boolean },
    ) => {
      try {
        const nodes = await openWorkspace(path, includeAll);
        if (!opts?.skipHydrationMark) {
          hydratedWorkspaceRef.current = path;
        }
        setWorkspacePath(path);
        setTree(nodes);
        localStorage.setItem(WORKSPACE_STORAGE_KEY, path);
        setRecentWorkspaces(recordRecentWorkspace(path));
        setStatusMessage(null);
        return true;
      } catch (err) {
        setStatusMessage(`Could not open folder: ${String(err)}`);
        return false;
      }
    },
    [],
  );

  const handleOpenParentFolder = useCallback(async () => {
    const current = workspacePathRef.current;
    if (!current) return;
    const trimmed = current.replace(/\/+$/, "");
    const idx = trimmed.lastIndexOf("/");
    const parent = idx > 0 ? trimmed.slice(0, idx) : "/";
    if (parent && parent !== current) {
      await loadWorkspace(parent);
    }
  }, [loadWorkspace]);

  const handleRefreshWorkspace = useCallback(async () => {
    const root = workspacePathRef.current;
    if (!root) return;
    try {
      const nodes = await refreshWorkspace(root, showAllFilesRef.current);
      setTree(nodes);
    } catch (err) {
      setStatusMessage(`Refresh failed: ${String(err)}`);
    }
  }, []);

  const handleToggleShowAllFiles = useCallback(async () => {
    const next = !showAllFilesRef.current;
    setShowAllFiles(next);
    const root = workspacePathRef.current;
    if (root) {
      try {
        const nodes = await refreshWorkspace(root, next);
        setTree(nodes);
      } catch (err) {
        setStatusMessage(`Filter failed: ${String(err)}`);
      }
    }
  }, []);

  // CodeMirror owns the active draft. Snapshot it immediately before
  // switching documents, including files opened via Finder.
  const snapshotActiveTab = useCallback(() => {
    const currPath = activeFileRef.current;
    if (!currPath || !editorRef.current) return;
    const liveContent = editorRef.current.getContent();
    const wordCount = wordCountRef.current;
    const dirty = dirtyRef.current;
    setOpenTabs((prev) =>
      prev.map((t) =>
        t.path === currPath
          ? {
              ...t,
              content: liveContent,
              wordCount,
              dirty,
              loaded: true,
            }
          : t,
      ),
    );
  }, []);

  const openExternalPath = useCallback(
    async (rawPath: string) => {
      try {
        const target = await resolveExternalPath(rawPath);
        const currentWs = workspacePathRef.current;
        const insideCurrentWs =
          Boolean(currentWs) &&
          (target.path === currentWs || target.path.startsWith(`${currentWs}/`));

        if (target.is_dir) {
          await loadWorkspace(target.workspace_root);
          return;
        }

        const effectiveWs = insideCurrentWs
          ? currentWs!
          : target.workspace_root;
        if (!insideCurrentWs) {
          await loadWorkspace(target.workspace_root);
        }

        const doc = await readDocument(target.path, effectiveWs);
        snapshotActiveTab();
        const nextTab: OpenTab = {
          path: doc.path,
          content: editorText(doc.content),
          diskContent: editorText(doc.content),
          outline: doc.outline,
          metadata: doc.metadata,
          wordCount: doc.word_count,
          writerGuide: doc.writer_guide,
          writerGuidePath: doc.writer_guide_path,
          dirty: false,
          loaded: true,
        };
        setOpenTabs((prev) => {
          const exists = prev.some((t) => t.path === doc.path);
          return exists
            ? prev.map((t) => (t.path === doc.path ? nextTab : t))
            : [...prev, nextTab];
        });
        setActiveFilePath(doc.path);
        localStorage.setItem(LAST_FILE_STORAGE_KEY, doc.path);
        setOutline(doc.outline);
        setPageMetadata(doc.metadata);
        setWordCount(doc.word_count);
        setWriterGuide(doc.writer_guide);
        setWriterGuidePath(doc.writer_guide_path);
        setDirty(false);
        setExternalChange(null);
        lastExternalDiskContentRef.current = null;
        setPassError(null);
        setActiveSelection(null);
        setSettingsOpen(false);
        editorRef.current?.setDocument(doc.content, doc.path);
      } catch (err) {
        setStatusMessage(`Could not open file: ${String(err)}`);
      }
    },
    [loadWorkspace, snapshotActiveTab],
  );

  const clearEditorToEmpty = useCallback(() => {
    setActiveFilePath(null);
    localStorage.removeItem(LAST_FILE_STORAGE_KEY);
    setOutline([]);
    setPageMetadata(null);
    setWordCount(0);
    setWriterGuide(null);
    setWriterGuidePath(null);
    setDirty(false);
    setExternalChange(null);
    lastExternalDiskContentRef.current = null;
    setActiveSelection(null);
    editorRef.current?.setDocument("", null, { preserveIfCached: false });
  }, []);

  const restoreProject = useCallback(async (
    path: string,
    fallback: string | null = null,
    cancelled: () => boolean = () => false,
  ) => {
    const { tabs, active } = projectTabs(
      path,
      loadSavedTabPaths(path),
      localStorage.getItem(PROJECT_ACTIVE_PREFIX + path) ?? fallback,
    );
    const opened = await loadWorkspace(path, showAllFilesRef.current, { skipHydrationMark: true });
    if (!opened || cancelled()) return false;
    setPassError(null);
    setActiveSelection(null);
    setExternalChange(null);
    lastExternalDiskContentRef.current = null;
    setDocThreads([]);
    setActiveThreadId(null);
    // Keep inactive tabs lazy. If a draft was moved, try the next saved tab.
    while (tabs.length) {
      const target = active && tabs.includes(active) ? active : tabs[0];
      const doc = await readDocument(target, path).catch(() => null);
      if (cancelled()) return false;
      if (!doc) {
        tabs.splice(tabs.indexOf(target), 1);
        continue;
      }
      hydratedWorkspaceRef.current = path;
      const activeTab: OpenTab = {
        path: doc.path,
        content: editorText(doc.content),
        diskContent: editorText(doc.content),
        outline: doc.outline,
        metadata: doc.metadata,
        wordCount: doc.word_count,
        writerGuide: doc.writer_guide,
        writerGuidePath: doc.writer_guide_path,
        dirty: false,
        loaded: true,
      };
      setOpenTabs(
        tabs.map((p) =>
          p === doc.path
            ? activeTab
            : {
                path: p,
                content: "",
                diskContent: "",
                outline: [],
                metadata: null,
                wordCount: 0,
                writerGuide: null,
                writerGuidePath: null,
                dirty: false,
                loaded: false,
              },
        ),
      );
      setActiveFilePath(doc.path);
      setOutline(doc.outline);
      setPageMetadata(doc.metadata);
      setWordCount(doc.word_count);
      setWriterGuide(doc.writer_guide);
      setWriterGuidePath(doc.writer_guide_path);
      setDirty(false);
      localStorage.setItem(LAST_FILE_STORAGE_KEY, doc.path);
      editorRef.current?.setDocument(doc.content, doc.path, { preserveIfCached: true });
      return true;
    }
    if (active) flashStatus("Saved tabs could not be reopened.");
    setShowLeft(true);
    hydratedWorkspaceRef.current = path;
    setOpenTabs([]);
    clearEditorToEmpty();
    return true;
  }, [clearEditorToEmpty, flashStatus, loadWorkspace, setWordCount]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      // Check if Writer was launched via Finder "Open With → Writer" before restoring last session.
      const pending = await takePendingOpenFiles().catch(() => [] as string[]);
      if (cancelled) return;
      if (pending.length > 0) {
        for (const p of pending) {
          await openExternalPath(p);
        }
        return;
      }

      const saved = localStorage.getItem(WORKSPACE_STORAGE_KEY);
      if (!saved) return;
      await restoreProject(saved, localStorage.getItem(LAST_FILE_STORAGE_KEY), () => cancelled);
    })();

    let unlistenExternal: (() => void) | null = null;
    onOpenExternalFile((path) => {
      void openExternalPath(path);
    })
      .then((fn) => {
        unlistenExternal = fn;
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      unlistenExternal?.();
    };
  }, [openExternalPath, restoreProject]);

  const reconcileDiskChange = useCallback(async () => {
    const targetPath = activeFileRef.current;
    if (!targetPath || savingRef.current) return;

    const tab = openTabsRef.current.find((t) => t.path === targetPath);
    if (!tab?.loaded) return;
    const readId = ++diskReadId.current;
    const stale = () =>
      readId !== diskReadId.current || activeFileRef.current !== targetPath || savingRef.current;
    try {
      const doc = await readDocument(targetPath, workspacePathRef.current);
      if (stale() || !editorRef.current) return;

      const disk = editorText(doc.content);
      const buffer = editorRef.current.getContent();
      const action = reconcileText(tab.diskContent, buffer, disk, diffHunkCountRef.current > 0);
      if (action === "conflict") {
        lastExternalDiskContentRef.current = disk;
        setExternalChange("modified");
        return;
      }

      lastExternalDiskContentRef.current = null;
      setExternalChange(null);
      dirtyRef.current = action === "local";
      setDirty(dirtyRef.current);
      if (action === "local" || (action === "synced" && disk === tab.diskContent)) return;

      if (action === "reload") editorRef.current.replaceContentSilently(disk);
      setOutline(doc.outline);
      setPageMetadata(doc.metadata);
      setWordCount(doc.word_count);
      setWriterGuide(doc.writer_guide);
      setWriterGuidePath(doc.writer_guide_path);
      setOpenTabs((prev) =>
        prev.map((t) =>
          t.path === targetPath
            ? {
                ...t,
                content: disk,
                diskContent: disk,
                outline: doc.outline,
                metadata: doc.metadata,
                wordCount: doc.word_count,
                writerGuide: doc.writer_guide,
                writerGuidePath: doc.writer_guide_path,
                dirty: false,
                loaded: true,
              }
            : t,
        ),
      );
      if (action === "reload") flashStatus("Updated from disk", 2000);

      if (
        mdxServerUrlRef.current &&
        targetPath.toLowerCase().endsWith(".mdx")
      ) {
        void pushMdxBuffer(
          mdxServerUrlRef.current,
          targetPath,
          doc.content,
        ).then(() => {
          setIslandRev((r) => r + 1);
        });
      }
    } catch {
      if (stale()) return;
      setDirty(true);
      setExternalChange("deleted");
    }
  }, [flashStatus]);

  useEffect(() => {
    let unlistenFile: (() => void) | null = null;
    let unlistenTree: (() => void) | null = null;
    let fileCheckTimer: number | null = null;
    let refreshTimer: number | null = null;

    const scheduleReconcile = () => {
      if (fileCheckTimer) window.clearTimeout(fileCheckTimer);
      fileCheckTimer = window.setTimeout(() => {
        void reconcileDiskChange();
      }, 180);
    };

    onWorkspaceFileChanged((event) => {
      if (activeFileRef.current && event.path === activeFileRef.current) {
        scheduleReconcile();
      }
    })
      .then((fn) => {
        unlistenFile = fn;
      })
      .catch(() => {});

    onWorkspaceTreeChanged(() => {
      if (refreshTimer) window.clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(() => {
        void handleRefreshWorkspace();
      }, 200);
    })
      .then((fn) => {
        unlistenTree = fn;
      })
      .catch(() => {});

    const onWindowFocus = () => {
      if (activeFileRef.current) {
        void reconcileDiskChange();
      }
    };
    window.addEventListener("focus", onWindowFocus);

    return () => {
      unlistenFile?.();
      unlistenTree?.();
      window.removeEventListener("focus", onWindowFocus);
      if (fileCheckTimer) window.clearTimeout(fileCheckTimer);
      if (refreshTimer) window.clearTimeout(refreshTimer);
    };
  }, [handleRefreshWorkspace, reconcileDiskChange]);

  // Subscribe to real-time model thinking/tool/command events during active turns.
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    onLlmActivity((event) => {
      setLiveActivity((prev) => {
        const idx = prev.findIndex((item) => item.id === event.id);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = {
            ...next[idx],
            ...event,
            detail: event.detail ?? next[idx].detail,
          };
          return next;
        }
        return [...prev, event];
      });
    })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => {
      unlisten?.();
    };
  }, []);

  const switchProject = useCallback(async (requested?: string) => {
    if (switching) return;
    setSwitchError(null);
    setSwitching(true);
    try {
      const path = requested ?? await pickWorkspaceFolder();
      if (!path) return;
      if (path !== workspacePathRef.current) {
        setSwitcherOpen(true);
        const unsaved = openTabsRef.current.filter((tab) =>
          tab.path === activeFileRef.current ? dirtyRef.current : tab.dirty,
        );
        if (unsaved.length || dirtyRef.current) {
          const names = unsaved.map((tab) => tab.path.split("/").pop()).join(", ");
          setSwitchError(`Save ${names || "your changes"} before switching projects.`);
          return;
        }
        if (savingRef.current || runningPass) {
          setSwitchError("Wait for the current task to finish before switching projects.");
          return;
        }
        if (!(await restoreProject(path))) {
          setSwitchError(`Could not open ${path}. Check the folder still exists and is accessible.`);
          return;
        }
        setSettingsOpen(false);
        setFocusMode(false);
        setFindOpen(false);
        setCmdKOpen(false);
      }
      setSwitcherOpen(false);
      requestAnimationFrame(() => editorRef.current?.focus());
    } catch (err) {
      setSwitcherOpen(true);
      setSwitchError(String(err));
    } finally {
      setSwitching(false);
    }
  }, [restoreProject, runningPass, switching]);

  const handleSelectFile = useCallback(
    async (path: string, opts?: { forceReload?: boolean }) => {
      if (path === activeFileRef.current && !opts?.forceReload) {
        return;
      }

      const existing = openTabsRef.current.find((t) => t.path === path);
      if (existing && existing.loaded && !opts?.forceReload) {
        snapshotActiveTab();
        setActiveFilePath(existing.path);
        localStorage.setItem(LAST_FILE_STORAGE_KEY, existing.path);
        setOutline(existing.outline);
        setPageMetadata(existing.metadata);
        setWordCount(existing.wordCount);
        setWriterGuide(existing.writerGuide);
        setWriterGuidePath(existing.writerGuidePath);
        setDirty(existing.dirty);
        setExternalChange(null);
        lastExternalDiskContentRef.current = null;
        setPassError(null);
        setActiveSelection(null);
        setStatusMessage(null);
        editorRef.current?.setDocument(existing.content, existing.path, {
          preserveIfCached: true,
        });
        window.setTimeout(() => void reconcileDiskChange(), 0);
        return;
      }

      try {
        const doc = await readDocument(path, workspacePathRef.current);
        snapshotActiveTab();
        const loadedTab: OpenTab = {
          path: doc.path,
          content: editorText(doc.content),
          diskContent: editorText(doc.content),
          outline: doc.outline,
          metadata: doc.metadata,
          wordCount: doc.word_count,
          writerGuide: doc.writer_guide,
          writerGuidePath: doc.writer_guide_path,
          dirty: false,
          loaded: true,
        };
        setOpenTabs((prev) => {
          const exists = prev.some((t) => t.path === doc.path);
          return exists
            ? prev.map((t) => (t.path === doc.path ? loadedTab : t))
            : [...prev, loadedTab];
        });
        setActiveFilePath(doc.path);
        localStorage.setItem(LAST_FILE_STORAGE_KEY, doc.path);
        setOutline(doc.outline);
        setPageMetadata(doc.metadata);
        setWordCount(doc.word_count);
        setWriterGuide(doc.writer_guide);
        setWriterGuidePath(doc.writer_guide_path);
        setDirty(false);
        setExternalChange(null);
        lastExternalDiskContentRef.current = null;
        setPassError(null);
        setActiveSelection(null);
        setStatusMessage(null);
        editorRef.current?.setDocument(doc.content, doc.path, {
          preserveIfCached: existing?.loaded === false && !opts?.forceReload,
        });
      } catch (err) {
        // Remove stale unloaded tab if the file no longer exists on disk.
        if (existing && !existing.loaded) {
          setOpenTabs((prev) => prev.filter((t) => t.path !== path));
        }
        setStatusMessage(`Failed to read file: ${String(err)}`);
      }
    },
    [reconcileDiskChange, snapshotActiveTab],
  );

  const closeTabPaths = useCallback(
    async (pathsToClose: string[], skipConfirm = false) => {
      if (pathsToClose.length === 0) return;
      const closeSet = new Set(pathsToClose);
      const currentTabs = openTabsRef.current;

      if (!skipConfirm) {
        const dirtyTargets = currentTabs.filter(
          (t) =>
            closeSet.has(t.path) &&
            (t.path === activeFileRef.current ? dirtyRef.current : t.dirty),
        );
        if (dirtyTargets.length > 0) {
          const label =
            dirtyTargets.length === 1
              ? `"${dirtyTargets[0].path.split("/").pop()}"`
              : `${dirtyTargets.length} unsaved files`;
          const ok = await confirmAction(
            `Discard unsaved changes to ${label}?`,
            "Unsaved Changes",
          );
          if (!ok) return;
        }
      }

      const activePath = activeFileRef.current;
      const activeIdx = activePath
        ? currentTabs.findIndex((t) => t.path === activePath)
        : -1;
      const remaining = currentTabs.filter((t) => !closeSet.has(t.path));

      for (const p of pathsToClose) {
        editorRef.current?.dropTabState(p);
      }

      setOpenTabs(remaining);

      if (activePath && closeSet.has(activePath)) {
        if (remaining.length === 0) {
          clearEditorToEmpty();
        } else {
          const nextIdx = Math.min(Math.max(activeIdx, 0), remaining.length - 1);
          const nextTab = remaining[nextIdx];
          if (nextTab) {
            await handleSelectFile(nextTab.path);
          }
        }
      }
    },
    [clearEditorToEmpty, handleSelectFile],
  );

  const handleCloseTab = useCallback(
    (path: string) => {
      void closeTabPaths([path]);
    },
    [closeTabPaths],
  );

  const handleCloseOtherTabs = useCallback(
    (keepPath: string) => {
      const others = openTabsRef.current
        .filter((t) => t.path !== keepPath)
        .map((t) => t.path);
      void closeTabPaths(others);
    },
    [closeTabPaths],
  );

  const handleCloseTabsToRight = useCallback(
    (anchorPath: string) => {
      const idx = openTabsRef.current.findIndex((t) => t.path === anchorPath);
      if (idx < 0) return;
      const toRight = openTabsRef.current.slice(idx + 1).map((t) => t.path);
      void closeTabPaths(toRight);
    },
    [closeTabPaths],
  );

  const handleCloseAllTabs = useCallback(() => {
    void closeTabPaths(openTabsRef.current.map((t) => t.path));
  }, [closeTabPaths]);

  const handleReorderTabs = useCallback((fromPath: string, toPath: string) => {
    setOpenTabs((prev) => {
      const fromIdx = prev.findIndex((t) => t.path === fromPath);
      const toIdx = prev.findIndex((t) => t.path === toPath);
      if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return prev;
      const next = [...prev];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      return next;
    });
  }, []);

  const handleStepTab = useCallback(
    (delta: 1 | -1) => {
      const tabs = openTabsRef.current;
      if (tabs.length <= 1) return;
      const currIdx = tabs.findIndex((t) => t.path === activeFileRef.current);
      const nextIdx =
        currIdx < 0 ? 0 : (currIdx + delta + tabs.length) % tabs.length;
      void handleSelectFile(tabs[nextIdx].path);
    },
    [handleSelectFile],
  );

  const handleCreateFile = useCallback(
    async (parentDir: string, name: string) => {
      const root = workspacePathRef.current;
      if (!root) return;
      try {
        const res = await createFile(root, parentDir, name, showAllFilesRef.current);
        setTree(res.tree);
        await handleSelectFile(res.path);
      } catch (err) {
        setStatusMessage(String(err));
      }
    },
    [handleSelectFile],
  );

  const handleCreateFolder = useCallback(
    async (parentDir: string, name: string) => {
      const root = workspacePathRef.current;
      if (!root) return;
      try {
        const res = await createFolder(
          root,
          parentDir,
          name,
          showAllFilesRef.current,
        );
        setTree(res.tree);
      } catch (err) {
        setStatusMessage(String(err));
      }
    },
    [],
  );

  const handleRenameEntry = useCallback(
    async (oldPath: string, newName: string) => {
      const root = workspacePathRef.current;
      if (!root) return;
      try {
        const res = await renameEntry(
          root,
          oldPath,
          newName,
          showAllFilesRef.current,
        );
        setTree(res.tree);
        void remapDocumentThreads(oldPath, res.path).catch(() => {});
        editorRef.current?.remapTabState(oldPath, res.path);
        setOpenTabs((prev) =>
          prev.map((t) => {
            const remapped = remapAffectedPath(t.path, oldPath, res.path);
            return remapped && remapped !== t.path ? { ...t, path: remapped } : t;
          }),
        );
        setActiveFilePath((curr) => remapAffectedPath(curr, oldPath, res.path));
      } catch (err) {
        setStatusMessage(String(err));
      }
    },
    [],
  );

  const handleMoveEntry = useCallback(
    async (sourcePath: string, targetDir: string) => {
      const root = workspacePathRef.current;
      if (!root) return;
      try {
        const res = await moveEntry(
          root,
          sourcePath,
          targetDir,
          showAllFilesRef.current,
        );
        setTree(res.tree);
        void remapDocumentThreads(sourcePath, res.path).catch(() => {});
        editorRef.current?.remapTabState(sourcePath, res.path);
        setOpenTabs((prev) =>
          prev.map((t) => {
            const remapped = remapAffectedPath(t.path, sourcePath, res.path);
            return remapped && remapped !== t.path ? { ...t, path: remapped } : t;
          }),
        );
        setActiveFilePath((curr) =>
          remapAffectedPath(curr, sourcePath, res.path),
        );
      } catch (err) {
        setStatusMessage(String(err));
      }
    },
    [],
  );

  const handleDuplicateFile = useCallback(
    async (path: string) => {
      const root = workspacePathRef.current;
      if (!root) return;
      try {
        const res = await duplicateFile(root, path, showAllFilesRef.current);
        setTree(res.tree);
        await handleSelectFile(res.path);
      } catch (err) {
        setStatusMessage(String(err));
      }
    },
    [handleSelectFile],
  );

  const handleTrashEntry = useCallback(
    async (node: FileNode) => {
      const root = workspacePathRef.current;
      if (!root) return;
      const confirmed = await confirmAction(
        `Move "${node.name}" to Trash? You can restore it from Finder Trash.`,
        "Move to Trash",
      );
      if (!confirmed) return;

      try {
        const nextTree = await trashEntry(root, node.path, showAllFilesRef.current);
        setTree(nextTree);
        const affectedTabs = openTabsRef.current
          .filter(
            (t) => t.path === node.path || t.path.startsWith(`${node.path}/`),
          )
          .map((t) => t.path);
        if (affectedTabs.length > 0) {
          await closeTabPaths(affectedTabs, true);
        } else if (
          activeFileRef.current &&
          (activeFileRef.current === node.path ||
            activeFileRef.current.startsWith(`${node.path}/`))
        ) {
          clearEditorToEmpty();
        }
        flashStatus(`Moved "${node.name}" to Trash`);
      } catch (err) {
        setStatusMessage(String(err));
      }
    },
    [clearEditorToEmpty, closeTabPaths, flashStatus],
  );

  const handleCopyEntry = useCallback(
    async (sourcePath: string, targetDir: string) => {
      const root = workspacePathRef.current;
      if (!root) return;
      try {
        const res = await copyEntry(
          root,
          sourcePath,
          targetDir,
          showAllFilesRef.current,
        );
        setTree(res.tree);
        flashStatus("Pasted copy");
      } catch (err) {
        setStatusMessage(String(err));
      }
    },
    [flashStatus],
  );

  const handleOpenWithDefaultApp = useCallback(async (path: string) => {
    try {
      await openWithDefaultApp(path);
    } catch (err) {
      setStatusMessage(String(err));
    }
  }, []);

  const handleCopyPath = useCallback(
    async (path: string, relative: boolean) => {
      let text = path;
      if (relative && workspacePathRef.current) {
        const prefix = workspacePathRef.current.endsWith("/")
          ? workspacePathRef.current
          : `${workspacePathRef.current}/`;
        if (path.startsWith(prefix)) {
          text = path.slice(prefix.length);
        }
      }
      try {
        await copyTextToClipboard(text);
        flashStatus(relative ? "Copied relative path" : "Copied path", 1500);
      } catch (err) {
        setStatusMessage(`Clipboard copy failed: ${String(err)}`);
      }
    },
    [flashStatus],
  );

  const handleRevealInFinder = useCallback(async (path: string) => {
    try {
      await revealInFinder(path);
    } catch (err) {
      setStatusMessage(String(err));
    }
  }, []);

  const handleSave = useCallback(async () => {
    if (!activeFilePath || !editorRef.current) return;
    ++diskReadId.current;
    savingRef.current = true;
    try {
      const content = editorRef.current.getContent();
      const result = await saveDocument(activeFilePath, content);
      const active = activeFileRef.current === activeFilePath;
      const draft = active
        ? editorRef.current.getContent()
        : openTabsRef.current.find((t) => t.path === activeFilePath)?.content ?? content;
      if (active) {
        setOutline(result.outline);
        setPageMetadata(result.metadata);
        if (draft === content) setWordCount(result.word_count);
        dirtyRef.current = draft !== content;
        setDirty(dirtyRef.current);
        setExternalChange(null);
        lastExternalDiskContentRef.current = null;
      }
      setOpenTabs((prev) =>
        prev.map((t) =>
          t.path === activeFilePath
            ? {
                ...t,
                content: draft,
                diskContent: content,
                outline: result.outline,
                metadata: result.metadata,
                wordCount: draft === content ? result.word_count : t.wordCount,
                dirty: draft !== content,
                loaded: true,
              }
            : t,
        ),
      );
      flashStatus("Saved", 1500);
      if (mdxServerUrlRef.current && activeFilePath.toLowerCase().endsWith(".mdx")) {
        void pushMdxBuffer(mdxServerUrlRef.current, activeFilePath, content).then(
          () => {
            setIslandRev((r) => r + 1);
          },
        );
      }
    } catch (err) {
      setStatusMessage(`Save failed: ${String(err)}`);
    } finally {
      savingRef.current = false;
    }
  }, [activeFilePath, flashStatus]);

  const toggleFocusMode = useCallback(() => {
    if (!activeFilePath || settingsOpen) return;
    setFocusMode((value) => !value);
    window.requestAnimationFrame(() => editorRef.current?.focus());
  }, [activeFilePath, settingsOpen]);

  const toggleSidebar = useCallback(() => {
    setShowLeft((value) => focusMode || !value);
    setFocusMode(false);
  }, [focusMode]);

  useEffect(() => {
    if (!activeFilePath) setFocusMode(false);
  }, [activeFilePath]);

  const handleMenu = useEffectEvent((action: string) => {
    if (switcherOpen) return;
    if (action.startsWith("writer-format-") && !settingsOpen) {
      editorRef.current?.format(action.slice("writer-format-".length));
      return;
    }
    switch (action) {
      case "writer-switch-project": openSwitcher(); break;
      case "writer-focus": toggleFocusMode(); break;
      case "writer-settings": setSettingsOpen(true); break;
      case "writer-save":
        if (!settingsOpen && dirty && !savingRef.current) void handleSave();
        break;
      case "writer-mdx": setInlineIslandsEnabled((value) => !value); break;
      case "writer-narrow": setEditorWidthCh(56); break;
      case "writer-default": setEditorWidthCh(DEFAULT_EDITOR_WIDTH_CH); break;
      case "writer-wide": setEditorWidthCh(84); break;
      case "writer-full": setEditorWidthCh(0); break;
      case "writer-custom": handleOpenSettings("editor"); break;
    }
  });

  useEffect(() => {
    const listener = listen<string>("writer-menu", ({ payload }) => handleMenu(payload));
    return () => { void listener.then((unlisten) => unlisten()); };
  }, []);

  const handleReloadFromDisk = useCallback(async () => {
    if (activeFilePath) {
      await handleSelectFile(activeFilePath, { forceReload: true });
    }
  }, [activeFilePath, handleSelectFile]);

  const activeThreadObj = useMemo(
    () => docThreads.find((t) => t.id === activeThreadId) ?? null,
    [activeThreadId, docThreads],
  );
  const activeMessages = activeThreadObj?.messages ?? [];

  const sendChatTurn = useCallback(
    async (opts: {
      userText: string;
      quotes?: ChatQuote[];
      edit?: Extract<ReturnType<typeof planChatEdit>, { action: "resend" }>;
      passMode?: EditMode | null;
      skill?: Skill | null;
      selection?: SelectionSnapshot | null;
    }) => {
      const content = editorRef.current?.getContent() ?? "";
      const wsRoot = workspacePathRef.current;
      const targetFile = activeFileRef.current;
      const scopeKey = threadScopeRef.current;

      if (!content.trim() && !wsRoot) {
        setPassError("Open a folder or file to start chatting.");
        return;
      }
      if (opts.skill?.runner === "pangram" && !content.trim()) {
        setPassError("Open a document with text before running /pangram.");
        return;
      }

      const now = Date.now();
      const existingThreads = docThreadsRef.current;
      const currentId = activeThreadIdRef.current;
      const existingThread =
        currentId && !opts.edit?.fork
          ? existingThreads.find((t) => t.id === currentId)
          : undefined;
      const threadId = existingThread?.id ?? `t-${now}`;
      const prevItems = opts.edit?.history ?? existingThread?.messages ?? [];

      const selectionPreview = opts.selection
        ? opts.selection.text.length > 72
          ? `${opts.selection.text.slice(0, 69)}…`
          : opts.selection.text
        : null;

      const userItem: ChatThreadItem = {
        id: opts.edit?.message.id ?? `u-${now}`,
        pinned: opts.edit?.message.pinned,
        role: "user",
        content: opts.userText,
        quotes: opts.edit?.message.quotes ?? opts.quotes,
        mode: opts.passMode ?? null,
        skillSlug: opts.skill?.slug ?? null,
        selectionPreview,
      };

      const nextItems = [...prevItems, userItem];
      const updatedThread: ChatThread = existingThread
        ? {
            ...existingThread,
            title: prevItems.length
              ? existingThread.title
              : buildThreadTitle(opts.userText, opts.skill?.slug),
            updatedAtMs: now,
            messages: nextItems,
          }
        : {
            id: threadId,
            title: buildThreadTitle(opts.userText, opts.skill?.slug),
            createdAtMs: now,
            updatedAtMs: now,
            messages: nextItems,
          };

      const threadsAfterUser = [
        updatedThread,
        ...existingThreads.filter((t) => t.id !== threadId),
      ];
      if (opts.edit) {
        editorRef.current?.setPassResults([], []);
      }
      setDocThreads(threadsAfterUser);
      setActiveThreadId(threadId);
      persistWorkspaceThreads(scopeKey, threadId, threadsAfterUser);

      setRunningPass(true);
      setRunStartedAt(Date.now());
      setLiveActivity(
        opts.skill?.runner === "pangram"
          ? [
              {
                id: "pangram-run",
                kind: "status",
                label: "Scanning text with Pangram v3",
                detail: null,
                status: "running",
              },
            ]
          : [],
      );
      setPassError(null);
      setFocusMode(false);
      setShowRight(true);

      // Respect dialogue engineering curation: exclude hidden messages and lift pinned notes.
      const visibleReplies = new Set(nextItems
        .filter((m) => m.role === "assistant" && !m.hidden)
        .map((m) => m.id));
      const historyPayload: ChatMessage[] = nextItems
        .filter((m) => !m.hidden)
        .map((m) => ({
          role: m.role,
          content: chatPrompt(m, visibleReplies),
        }));
      const pinnedContext: string[] = prevItems
        .filter((m) => m.pinned && !m.hidden)
        .map((m) => `[${m.role === "user" ? "AUTHOR" : "EDITOR"}] ${chatPrompt(m, visibleReplies)}`);

      const appendAssistantItem = (assistantItem: ChatThreadItem) => {
        const doneAt = Date.now();
        const latestList = docThreadsRef.current;
        const base =
          latestList.find((t) => t.id === threadId) ?? updatedThread;
        const nextThread: ChatThread = {
          ...base,
          updatedAtMs: doneAt,
          messages: [...base.messages, assistantItem],
        };
        const nextList = [
          nextThread,
          ...latestList.filter((t) => t.id !== threadId),
        ];
        if (threadScopeRef.current === scopeKey) {
          setDocThreads(nextList);
        }
        persistWorkspaceThreads(scopeKey, threadId, nextList);
      };

      try {
        if (opts.skill?.runner === "pangram") {
          const pg = await runPangramCheck({
            content,
            selection_utf16: opts.selection
              ? [opts.selection.from, opts.selection.to]
              : null,
            workspace_root: wsRoot,
          });

          if (activeFileRef.current === targetFile) {
            editorRef.current?.setPassResults([], pg.comments);
          }

          const secs = (pg.duration_ms / 1000).toFixed(1);
          appendAssistantItem({
            id: `a-${Date.now()}`,
            role: "assistant",
            content: pg.reply,
            commentCount: pg.flagged_windows,
            meta: `${pg.version} · ${secs}s`,
          });
          return;
        }

        const res = await runChatTurn({
          content,
          messages: historyPayload,
          mode: opts.passMode ?? null,
          chat_mode: chatMode,
          pinned_context: pinnedContext,
          skill: opts.skill
            ? {
                slug: opts.skill.slug,
                name: opts.skill.name,
                instructions: opts.skill.instructions,
                allow_edits: opts.skill.allow_edits,
              }
            : null,
          selection_utf16: opts.selection
            ? [opts.selection.from, opts.selection.to]
            : null,
          workspace_root: wsRoot,
          active_file_path: targetFile,
          writer_guide: writerGuide,
          provider,
          model,
          effort,
          api_key: null,
        });

        // Offsets and protection checks belong to the exact draft sent to the model.
        const editor = activeFileRef.current === targetFile ? editorRef.current : null;
        const current = editor?.getContent() === content;
        const hunks = current ? res.hunks : [];
        const comments = current ? res.comments : [];
        const rejected = [...res.rejected];
        if (!current) {
          for (const { id, original, replacement } of res.hunks) {
            rejected.push({
              id, original, replacement,
              reason: { code: editor ? "document_changed" : "document_closed" },
            });
          }
        }
        if (hunks.length || comments.length) editor?.setPassResults(hunks, comments);

        const secs = (res.duration_ms / 1000).toFixed(1);
        const completedSteps = liveActivityRef.current.map((s) => ({
          ...s,
          status: "done" as const,
        }));
        appendAssistantItem({
          id: `a-${Date.now()}`,
          role: "assistant",
          content:
            res.reply ||
            (hunks.length || comments.length
              ? "Review the suggestions in the editor."
              : rejected.length
                ? "Review the proposed changes below."
                : "Looks clean — no edits needed."),
          editCount: hunks.length,
          rejected: rejected.length ? rejected : undefined,
          commentCount: comments.length,
          meta: `${res.model_used} · ${secs}s`,
          activity: completedSteps.length > 0 ? completedSteps : undefined,
        });
      } catch (err) {
        setPassError(String(err));
      } finally {
        setRunningPass(false);
        setRunStartedAt(null);
        setLiveActivity([]);
      }
    },
    [chatMode, effort, model, persistWorkspaceThreads, provider, writerGuide],
  );

  const handleSendChatMessage = useCallback(
    (text: string, useSelection: boolean, skill?: Skill | null, quotes?: ChatQuote[]) => {
      void sendChatTurn({
        userText: text,
        quotes,
        passMode: null,
        skill: skill ?? null,
        selection: useSelection ? activeSelection : null,
      });
    },
    [activeSelection, sendChatTurn],
  );

  const handleNewThread = useCallback(() => {
    setActiveThreadId(null);
    setPassError(null);
    editorRef.current?.setPassResults([], []);
    persistWorkspaceThreads(threadScopeRef.current, null, docThreadsRef.current);
  }, [persistWorkspaceThreads]);

  const handleSelectThread = useCallback(
    (threadId: string) => {
      setActiveThreadId(threadId);
      setPassError(null);
      editorRef.current?.setPassResults([], []);
      persistWorkspaceThreads(
        threadScopeRef.current,
        threadId,
        docThreadsRef.current,
      );
    },
    [persistWorkspaceThreads],
  );

  const handleDeleteThread = useCallback(
    (threadId: string) => {
      const remaining = docThreadsRef.current.filter((t) => t.id !== threadId);
      const nextActive =
        activeThreadIdRef.current === threadId
          ? remaining[0]?.id ?? null
          : activeThreadIdRef.current;
      setDocThreads(remaining);
      setActiveThreadId(nextActive);
      persistWorkspaceThreads(threadScopeRef.current, nextActive, remaining);
    },
    [persistWorkspaceThreads],
  );

  const mutateActiveThreadMessages = useCallback(
    (updater: (msg: ChatThreadItem) => ChatThreadItem) => {
      const currentId = activeThreadIdRef.current;
      if (!currentId) return;
      const nextThreads = docThreadsRef.current.map((t) =>
        t.id === currentId
          ? {
              ...t,
              updatedAtMs: Date.now(),
              messages: t.messages.map(updater),
            }
          : t,
      );
      setDocThreads(nextThreads);
      persistWorkspaceThreads(threadScopeRef.current, currentId, nextThreads);
    },
    [persistWorkspaceThreads],
  );

  const handleTogglePinMessage = useCallback(
    (messageId: string) => {
      mutateActiveThreadMessages((m) =>
        m.id === messageId ? { ...m, pinned: !m.pinned } : m,
      );
    },
    [mutateActiveThreadMessages],
  );

  const handleToggleHideMessage = useCallback(
    (messageId: string) => {
      mutateActiveThreadMessages((m) =>
        m.id === messageId ? { ...m, hidden: !m.hidden } : m,
      );
    },
    [mutateActiveThreadMessages],
  );

  const handleEditMessage = useCallback(
    (messageId: string, nextContent: string) => {
      if (runningPass || !nextContent.trim()) return;
      const edit = planChatEdit(activeMessages, messageId, skillsCatalog?.skills ?? []);
      if (!edit || edit.action === "unavailable") return;
      if (edit.action === "save") {
        mutateActiveThreadMessages((m) =>
          m.id === messageId ? { ...m, content: nextContent } : m,
        );
        return;
      }
      if (edit.message.selectionPreview && !activeSelection) return;
      void sendChatTurn({
        edit,
        userText: nextContent.trim(),
        passMode: edit.message.mode,
        skill: edit.skill,
        selection: edit.message.selectionPreview ? activeSelection : null,
      });
    },
    [activeMessages, activeSelection, mutateActiveThreadMessages, runningPass, sendChatTurn, skillsCatalog],
  );

  const closeCmdK = useCallback((refocusEditor = false) => {
    setCmdKOpen(false);
    setCmdKAnchor(null);
    editorRef.current?.setCmdKRange(null);
    if (refocusEditor) {
      window.requestAnimationFrame(() => editorRef.current?.focus());
    }
  }, []);

  const handleOpenCmdK = useCallback(() => {
    if (!activeFileRef.current) return;
    if (cmdKOpen && document.activeElement === cmdKInputRef.current) {
      closeCmdK(true);
      return;
    }
    const sel = editorRef.current?.getSelection() ?? null;
    const anchor = editorRef.current?.getCursorAnchorRect(sel) ?? null;
    editorRef.current?.setCmdKRange(
      sel ? { from: sel.from, to: sel.to } : null,
    );
    setCmdKSelection(sel);
    setCmdKAnchor(anchor);
    setCmdKPrompt("");
    setCmdKOpen(true);
    window.requestAnimationFrame(() => cmdKInputRef.current?.focus());
  }, [closeCmdK, cmdKOpen]);

  const handleSubmitCmdK = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      if (!cmdKPrompt.trim() || runningPass) return;
      const instruction = cmdKPrompt.trim();
      closeCmdK(false);
      await sendChatTurn({
        userText: instruction,
        passMode: "custom",
        selection: cmdKSelection,
      });
    },
    [closeCmdK, cmdKPrompt, cmdKSelection, runningPass, sendChatTurn],
  );

  // Keep the floating Cmd+K modal anchored on scroll/resize and dismiss on outside click.
  useEffect(() => {
    if (!cmdKOpen) return;
    const updateAnchor = () => {
      const next = editorRef.current?.getCursorAnchorRect(cmdKSelection) ?? null;
      if (next) setCmdKAnchor(next);
    };
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (cmdKFormRef.current && target && !cmdKFormRef.current.contains(target)) {
        closeCmdK(false);
      }
    };
    const pane = editorPaneRef.current;
    pane?.addEventListener("scroll", updateAnchor, { capture: true, passive: true });
    window.addEventListener("resize", updateAnchor);
    window.addEventListener("mousedown", onMouseDown);
    return () => {
      pane?.removeEventListener("scroll", updateAnchor, true);
      window.removeEventListener("resize", updateAnchor);
      window.removeEventListener("mousedown", onMouseDown);
    };
  }, [closeCmdK, cmdKOpen, cmdKSelection]);

  const handleTurnCommentIntoEdit = useCallback(
    (comment: ActiveComment) => {
      const isAiFlag =
        comment.kind === "ai_generated" || comment.kind === "ai_assisted";
      const userText = isAiFlag
        ? "Rewrite this Pangram-flagged passage so it reads naturally in my own voice (no AI clichés, preserve exact technical meaning and keep untouched text verbatim)."
        : `Address this margin note with a minimal, surgical edit: ${comment.body}`;
      void sendChatTurn({
        userText,
        passMode: "custom",
        selection: {
          from: comment.from,
          to: comment.to,
          text: comment.anchor,
        },
      });
    },
    [sendChatTurn],
  );

  const handleOpenFind = useCallback(
    (withReplace = false) => {
      if (!activeFileRef.current || settingsOpen) return;
      const sel = editorRef.current?.getSelection() ?? null;
      let nextOpts = findOptions;
      if (
        sel &&
        !sel.isLineFallback &&
        sel.text.length > 0 &&
        sel.text.length <= 120 &&
        !sel.text.includes("\n")
      ) {
        nextOpts = { ...findOptions, query: sel.text };
        setFindOptions(nextOpts);
      }
      if (withReplace) {
        setFindShowReplace(true);
      }
      setFindOpen(true);
      setFindFocusNonce((n) => n + 1);
      if (nextOpts.query) {
        editorRef.current?.setFindOptions(nextOpts);
      }
    },
    [findOptions, settingsOpen],
  );

  const handleCloseFind = useCallback(() => {
    setFindOpen(false);
    editorRef.current?.clearFind(true);
    window.requestAnimationFrame(() => editorRef.current?.focus());
  }, []);

  const handleFindOptionsChange = useCallback((next: FindOptions) => {
    setFindOptions(next);
    editorRef.current?.setFindOptions(next);
  }, []);

  const handleReplaceAll = useCallback(() => {
    const count = editorRef.current?.replaceAllFindMatches(findReplaceText) ?? 0;
    if (count > 0) {
      flashStatus(`Replaced ${count} ${count === 1 ? "match" : "matches"}`, 2000);
    }
  }, [findReplaceText, flashStatus]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || switcherOpen) return;
      if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "r") {
        e.preventDefault();
        openSwitcher();
      } else if (e.metaKey && e.key === ",") {
        e.preventDefault();
        setSettingsOpen((v) => !v);
      } else if (e.key === "Escape" && settingsOpen) {
        e.preventDefault();
        setSettingsOpen(false);
      } else if (e.metaKey && e.altKey && e.key.toLowerCase() === "b") {
        e.preventDefault();
        toggleAssistant();
      } else if (e.metaKey && e.key === "\\") {
        e.preventDefault();
        toggleSidebar();
      } else if (e.metaKey && !e.altKey && e.key.toLowerCase() === "l") {
        e.preventDefault();
        toggleAssistant();
      } else if (e.metaKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "w") {
        if (activeFileRef.current) {
          e.preventDefault();
          handleCloseTab(activeFileRef.current);
        }
      } else if (e.metaKey && e.shiftKey && (e.key === "[" || e.key === "{")) {
        e.preventDefault();
        handleStepTab(-1);
      } else if (e.metaKey && e.shiftKey && (e.key === "]" || e.key === "}")) {
        e.preventDefault();
        handleStepTab(1);
      } else if (e.ctrlKey && !e.metaKey && e.key === "Tab") {
        e.preventDefault();
        handleStepTab(e.shiftKey ? -1 : 1);
      } else if (
        e.metaKey &&
        !e.altKey &&
        !e.shiftKey &&
        e.key >= "1" &&
        e.key <= "9"
      ) {
        const tabs = openTabsRef.current;
        if (tabs.length > 0) {
          e.preventDefault();
          const num = Number(e.key);
          const idx = num === 9 ? tabs.length - 1 : num - 1;
          if (tabs[idx]) {
            void handleSelectFile(tabs[idx].path);
          }
        }
      } else if (e.metaKey && e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        toggleFocusMode();
      } else if (e.metaKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        handleOpenFind(e.altKey);
      } else if (e.metaKey && e.key.toLowerCase() === "g" && findOpen) {
        e.preventDefault();
        editorRef.current?.stepFind(e.shiftKey ? -1 : 1);
      } else if (e.metaKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        handleOpenCmdK();
      } else if (e.metaKey && e.key.toLowerCase() === "o") {
        e.preventDefault();
        void switchProject();
      } else if (e.metaKey && e.key.toLowerCase() === "n") {
        if (workspacePathRef.current) {
          e.preventDefault();
          setFocusMode(false);
          setShowLeft(true);
          setCreateFileTrigger((n) => n + 1);
        }
      } else if (e.key === "Escape" && cmdKOpen) {
        e.preventDefault();
        closeCmdK(true);
      } else if (e.key === "Escape" && findOpen) {
        e.preventDefault();
        handleCloseFind();
      } else if (e.key === "Escape" && focusMode && !e.isComposing) {
        e.preventDefault();
        toggleFocusMode();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    closeCmdK,
    cmdKOpen,
    findOpen,
    handleCloseFind,
    handleCloseTab,
    handleOpenCmdK,
    handleOpenFind,
    switchProject,
    openSwitcher,
    switcherOpen,
    toggleAssistant,
    toggleSidebar,
    toggleFocusMode,
    focusMode,
    handleSelectFile,
    handleStepTab,
    settingsOpen,
  ]);

  const projectName = workspacePath?.split("/").filter(Boolean).pop() ?? workspacePath;
  const parentFolder = activeFilePath?.slice(0, activeFilePath.lastIndexOf("/"));

  const focusedHunkIndex = diffState.hunks.findIndex(
    (h) => h.id === diffState.focusedId,
  );
  const focusedHunk =
    focusedHunkIndex >= 0 ? diffState.hunks[focusedHunkIndex] : null;

  return (
    <div
      className={`app-shell ${focusMode && !settingsOpen ? "focus-mode" : ""} ${resizingSide ? "is-resizing" : ""}`}
      style={
        {
          "--left-sidebar-width": `${leftWidth}px`,
          "--right-drawer-width": `${rightWidth}px`,
          "--editor-max-width":
            editorWidthCh === 0 ? "100%" : `${editorWidthCh}ch`,
        } as React.CSSProperties
      }
    >
      {switcherOpen && (
        <ProjectSwitcher
          recent={recentWorkspaces}
          current={workspacePath}
          busy={switching}
          error={switchError}
          onChoose={(path) => void switchProject(path)}
          onClose={() => setSwitcherOpen(false)}
        />
      )}
      <header className="topbar" data-tauri-drag-region>
        {settingsOpen && <span className="file-title" data-tauri-drag-region>Settings</span>}
        <div className="topbar-left" data-tauri-drag-region hidden={settingsOpen}>
          <button
            type="button"
            className={`icon-btn ${showLeft ? "is-on" : ""}`}
            onClick={toggleSidebar}
            title="Toggle Sidebar (⌘\)"
          >
            <PanelLeft size={16} />
          </button>
          <button
            type="button"
            className="project-title"
            title="Switch Project… (⌃R)"
            onClick={openSwitcher}
          >
            <span>{projectName ?? "Open Project"}</span>
            <ChevronDown size={12} />
          </button>
          {parentFolder && parentFolder !== workspacePath && (
            <span className="project-parent" data-tauri-drag-region title={parentFolder}>
              /  {parentFolder.split("/").pop()}
            </span>
          )}
        </div>

        <div className="topbar-spacer" data-tauri-drag-region />

        <div className="topbar-right">
          {statusMessage && (
            <span className="status-text">{statusMessage}</span>
          )}
          <span hidden={settingsOpen}><WordCount ref={updateCountLabel} /></span>

          {activeFilePath && isProseFile && !settingsOpen && (
            <button
              type="button"
              className={`icon-btn ${sourceMode ? "is-on" : ""}`}
              onClick={() => setSourceMode((v) => !v)}
              aria-pressed={sourceMode}
              aria-label="Source mode"
              title={sourceMode ? "Show live preview" : "Show source"}
            >
              <Code2 size={16} />
            </button>
          )}
          {(updates.state.status === "available" || updates.state.status === "installed") && (
            <button
              type="button"
              className="icon-btn"
              onClick={() => handleOpenSettings("editor")}
              title={updates.state.status === "available" ? "Writer update available" : "Restart to finish updating"}
              aria-label="Software updates"
            >
              <Download size={15} />
            </button>
          )}
          <button
            type="button"
            className={`icon-btn ${showRight ? "is-on" : ""}`}
            hidden={settingsOpen}
            onClick={toggleAssistant}
            title="Toggle Assistant (⌘L / ⌥⌘B)"
          >
            <PanelRight size={16} />
          </button>
        </div>
      </header>

      {externalChange === "modified" && (
        <div className="external-banner">
          <span>
            {dirty
              ? "This file changed on disk while you have unsaved edits."
              : "This file changed on disk while you have pending review edits."}
          </span>
          <button
            type="button"
            className="small-btn"
            onClick={handleReloadFromDisk}
          >
            <RefreshCw size={12} /> Reload from disk
          </button>
          <button
            type="button"
            className="link-btn"
            onClick={() => {
              const disk = lastExternalDiskContentRef.current;
              if (disk === null) return;
              ++diskReadId.current;
              setOpenTabs((tabs) => tabs.map((tab) =>
                tab.path === activeFilePath ? { ...tab, diskContent: disk } : tab,
              ));
              lastExternalDiskContentRef.current = null;
              dirtyRef.current = editorRef.current?.getContent() !== disk;
              setDirty(dirtyRef.current);
              setExternalChange(null);
            }}
          >
            Keep my buffer
          </button>
        </div>
      )}

      {externalChange === "deleted" && (
        <div className="external-banner">
          <span>This file was moved or deleted on disk.</span>
          <button
            type="button"
            className="small-btn"
            onClick={() => void handleSave()}
          >
            <Save size={12} /> Save to recreate
          </button>
          <button
            type="button"
            className="link-btn"
            onClick={() => setExternalChange(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      {settingsOpen && (
        <SettingsPage
          section={settingsSection}
          onSectionChange={setSettingsSection}
          skillsCatalog={skillsCatalog}
          promptConfig={promptConfig}
          apiKeyStatus={apiKeyStatus}
          workspacePath={workspacePath}
          writerGuidePath={writerGuidePath}
          writerGuide={writerGuide}
          provider={provider}
          onProviderChange={handleProviderChange}
          model={model}
          onSelectModel={handleSelectModel}
          effort={effort}
          onEffortChange={setEffort}
          providerStatus={providerStatus}
          theme={themePreference}
          onThemeChange={setThemePreference}
          editorWidthCh={editorWidthCh}
          onEditorWidthChange={setEditorWidthCh}
          showAllFiles={showAllFiles}
          onToggleShowAllFiles={() => void handleToggleShowAllFiles()}
          inlineIslandsEnabled={inlineIslandsEnabled}
          onToggleInlineIslands={() => setInlineIslandsEnabled((v) => !v)}
          onSaveSkill={handleSaveSkill}
          onDeleteSkill={handleDeleteSkill}
          onReloadSkills={() => {
            reloadSkills(workspacePathRef.current);
            flashStatus("Reloaded skills", 1500);
          }}
          onOpenSkillsFolder={() => void handleOpenSkillsFolder()}
          onRevealPath={(p) => void handleRevealInFinder(p)}
          onSavePromptConfig={handleSavePromptConfig}
          onResetPromptConfig={handleResetPromptConfig}
          onSaveApiKey={handleSaveApiKey}
          onClearApiKey={handleClearApiKey}
          onOpenFileInEditor={(p) => void handleSelectFile(p)}
          softwareUpdates={updates.enabled ? <WriterUpdates updates={updates} dirty={dirty} /> : null}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      <div
        className="workspace-body"
        style={{ display: settingsOpen ? "none" : undefined }}
      >
        {showLeft && (
          <Sidebar
            workspacePath={workspacePath}
            recentWorkspaces={recentWorkspaces.slice(0, 5)}
            tree={tree}
            activeFilePath={activeFilePath}
            outline={outline}
            showAllFiles={showAllFiles}
            externalCreateTrigger={createFileTrigger}
            onToggleShowAllFiles={() => void handleToggleShowAllFiles()}
            onSwitchProject={openSwitcher}
            onOpenFolder={() => void switchProject()}
            onOpenParentFolder={() => void handleOpenParentFolder()}
            onOpenRecentFolder={(p) => void switchProject(p)}
            onRefreshWorkspace={() => void handleRefreshWorkspace()}
            onSelectFile={(p) => void handleSelectFile(p)}
            onSelectHeading={(offset) =>
              editorRef.current?.jumpToOffset(offset)
            }
            onCreateFile={handleCreateFile}
            onCreateFolder={handleCreateFolder}
            onRenameEntry={handleRenameEntry}
            onMoveEntry={handleMoveEntry}
            onCopyEntry={handleCopyEntry}
            onDuplicateFile={handleDuplicateFile}
            onTrashEntry={handleTrashEntry}
            onRevealInFinder={handleRevealInFinder}
            onOpenWithDefaultApp={handleOpenWithDefaultApp}
            onCopyPath={handleCopyPath}
          />
        )}

        {showLeft && (
          <div
            className={`panel-resizer ${resizingSide === "left" ? "is-active" : ""}`}
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize sidebar"
            title="Drag to resize · Double-click to reset"
            onMouseDown={(e) => {
              e.preventDefault();
              startResize("left", e.clientX);
            }}
            onDoubleClick={() => setLeftWidth(DEFAULT_LEFT_WIDTH)}
          />
        )}

        <main className="center-stage">
          <TabBar
            tabs={openTabs.map((t) => ({
              path: t.path,
              dirty: t.path === activeFilePath ? dirty : t.dirty,
            }))}
            activePath={activeFilePath}
            onSelectTab={(p) => void handleSelectFile(p)}
            onCloseTab={handleCloseTab}
            onCloseOtherTabs={handleCloseOtherTabs}
            onCloseTabsToRight={handleCloseTabsToRight}
            onCloseAllTabs={handleCloseAllTabs}
            onReorderTabs={handleReorderTabs}
            onRevealInFinder={(p) => void handleRevealInFinder(p)}
            onCopyPath={(p, rel) => void handleCopyPath(p, rel)}
          />
          <div className="editor-pane" ref={editorPaneRef}>
            {findOpen && activeFilePath && (
              <FindBar
                options={findOptions}
                snapshot={findSnapshot}
                showReplace={findShowReplace}
                replaceText={findReplaceText}
                focusNonce={findFocusNonce}
                onOptionsChange={handleFindOptionsChange}
                onToggleReplace={() => setFindShowReplace((v) => !v)}
                onReplaceTextChange={setFindReplaceText}
                onStep={(delta) => editorRef.current?.stepFind(delta)}
                onReplaceOne={() =>
                  editorRef.current?.replaceFindMatch(findReplaceText)
                }
                onReplaceAll={handleReplaceAll}
                onClose={handleCloseFind}
              />
            )}

            {cmdKOpen && (
              <form
                ref={cmdKFormRef}
                className="cmdk-modal"
                style={computeCmdKModalStyle(cmdKAnchor)}
                onSubmit={handleSubmitCmdK}
                role="dialog"
                aria-label="Inline edit prompt"
              >
                <div className="cmdk-scope">
                  <span className="cmdk-badge">⌘K</span>
                  <span>
                    {cmdKSelection
                      ? cmdKSelection.isLineFallback
                        ? "Current line"
                        : `Selection (${cmdKSelection.text.trim().split(/\s+/).length} words)`
                      : "Whole document"}
                  </span>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => closeCmdK(true)}
                    title="Close (Esc)"
                  >
                    <X size={13} />
                  </button>
                </div>
                <div className="cmdk-input-row">
                  <input
                    ref={cmdKInputRef}
                    type="text"
                    className="cmdk-input"
                    placeholder="Edit instruction… (e.g. tighten this, cut 15 words)"
                    value={cmdKPrompt}
                    onChange={(e) => setCmdKPrompt(e.target.value)}
                  />
                  <button
                    type="submit"
                    className="primary-btn cmdk-submit"
                    disabled={runningPass || !cmdKPrompt.trim()}
                  >
                    {runningPass ? (
                      <Loader2 size={14} className="spin" />
                    ) : (
                      "Edit ↵"
                    )}
                  </button>
                </div>
              </form>
            )}

            {!activeFilePath && (
              <div className="editor-empty-state">
                <p className="editor-empty-title">No file open</p>
                <p className="editor-empty-sub">
                  {workspacePath
                    ? "Select a file from the sidebar or create a new one."
                    : "Open a writing folder to get started."}
                </p>
                <div className="editor-empty-actions">
                  {workspacePath ? (
                    <button
                      type="button"
                      className="small-btn"
                      onClick={() => {
                        setShowLeft(true);
                        setCreateFileTrigger((n) => n + 1);
                      }}
                    >
                      <FilePlus size={13} /> New File (⌘N)
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="small-btn"
                    onClick={() => void switchProject()}
                  >
                    <FolderOpen size={13} /> Open Folder (⌘O)
                  </button>
                </div>
              </div>
            )}

            <div
              className="editor-canvas-shell"
              style={{ display: activeFilePath ? "flex" : "none" }}
            >
              <EditorCanvas
                ref={editorRef}
                initialContent=""
                filePath={activeFilePath}
                forceSourceMode={isProseFile && sourceMode}
                mdxIslandConfig={mdxIslandConfig}
                onChange={(doc, count) => {
                  const baseline = openTabsRef.current.find(
                    (tab) => tab.path === activeFileRef.current,
                  )?.diskContent;
                  dirtyRef.current = externalChange === "deleted" ||
                    doc.length !== baseline?.length || doc.toString() !== baseline;
                  setDirty(dirtyRef.current);
                  if (externalChange === "modified" && !dirtyRef.current) {
                    void reconcileDiskChange();
                  }
                  setWordCount(count);
                  scheduleBufferSync(doc);
                }}
                onSelectionChange={setActiveSelection}
                onDiffStateChange={setDiffState}
                onFindStateChange={setFindSnapshot}
                onSaveShortcut={handleSave}
                onCmdKShortcut={handleOpenCmdK}
                onFindShortcut={handleOpenFind}
                onToggleLeftShortcut={toggleSidebar}
                onToggleRightShortcut={toggleAssistant}
                onCloseTabShortcut={() => {
                  if (activeFileRef.current) {
                    handleCloseTab(activeFileRef.current);
                  }
                }}
                onStepTabShortcut={handleStepTab}
              />
            </div>

            {focusedHunk && (
              <div
                className="hunk-dock"
                role="region"
                aria-label="Focused edit"
              >
                <div className="hunk-dock-meta">
                  <span
                    className={`cm-hunk-badge cm-hunk-badge-${focusedHunk.kind}`}
                  >
                    {focusedHunk.kind}
                  </span>
                  <span className="hunk-dock-counter">
                    {focusedHunkIndex + 1} / {diffState.hunks.length}
                  </span>
                  <span
                    className="hunk-dock-rationale"
                    title={focusedHunk.rationale}
                  >
                    {focusedHunk.rationale}
                  </span>
                </div>

                <div className="hunk-dock-actions">
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => editorRef.current?.stepHunk(-1)}
                    title="Previous edit (⌘[)"
                  >
                    <ChevronLeft size={15} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => editorRef.current?.stepHunk(1)}
                    title="Next edit (⌘])"
                  >
                    <ChevronRight size={15} />
                  </button>
                  <button
                    type="button"
                    className="cm-hunk-btn cm-hunk-btn-accept"
                    onClick={() =>
                      editorRef.current?.acceptHunk(focusedHunk.id)
                    }
                  >
                    <Check size={13} /> Accept ⌘↵
                  </button>
                  <button
                    type="button"
                    className="cm-hunk-btn cm-hunk-btn-reject"
                    onClick={() =>
                      editorRef.current?.rejectHunk(focusedHunk.id)
                    }
                  >
                    <X size={13} /> Reject ⌘⌫
                  </button>
                </div>
              </div>
            )}
          </div>
        </main>

        {showRight && (
          <div
            className={`panel-resizer ${resizingSide === "right" ? "is-active" : ""}`}
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize assistant"
            title="Drag to resize · Double-click to reset"
            onMouseDown={(e) => {
              e.preventDefault();
              startResize("right", e.clientX);
            }}
            onDoubleClick={() => setRightWidth(DEFAULT_RIGHT_WIDTH)}
          />
        )}

        {showRight && (
          <ReviewDrawer
            messages={activeMessages}
            threads={docThreads}
            activeThreadId={activeThreadId}
            skills={skillsCatalog?.skills ?? []}
            chatMode={chatMode}
            onChatModeChange={setChatMode}
            provider={provider}
            model={model}
            onSelectModel={handleSelectModel}
            effort={effort}
            onEffortChange={setEffort}
            providerStatus={providerStatus}
            running={runningPass}
            liveActivity={liveActivity}
            runStartedAt={runStartedAt}
            error={passError}
            hunks={diffState.hunks}
            focusedId={diffState.focusedId}
            comments={diffState.comments}
            focusedCommentId={diffState.focusedCommentId}
            writerGuidePath={writerGuidePath}
            activeSelection={activeSelection}
            onSendMessage={handleSendChatMessage}
            onOpenSettings={() => handleOpenSettings("skills")}
            onNewThread={handleNewThread}
            onSelectThread={handleSelectThread}
            onDeleteThread={handleDeleteThread}
            onTogglePinMessage={handleTogglePinMessage}
            onToggleHideMessage={handleToggleHideMessage}
            onEditMessage={handleEditMessage}
            onFocusHunk={(id) => {
              editorRef.current?.focusHunk(id);
              editorRef.current?.focus();
            }}
            onAcceptKind={(kind) => editorRef.current?.acceptHunksByKind(kind)}
            onAcceptAll={() => editorRef.current?.acceptAllHunks()}
            onRejectAll={() => editorRef.current?.rejectAllHunks()}
            onFocusComment={(id) => editorRef.current?.focusComment(id)}
            onDismissComment={(id) => editorRef.current?.dismissComment(id)}
            onTurnCommentIntoEdit={handleTurnCommentIntoEdit}
          />
        )}
      </div>
    </div>
  );
}
