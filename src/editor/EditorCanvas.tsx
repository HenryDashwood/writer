import { FormatToolbar, type ToolbarHandle } from "./FormatToolbar";
import { commands } from "./formatting";
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from "@codemirror/commands";
import {
  Compartment,
  type Text,
  EditorState,
  StateEffect,
  StateField,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  drawSelection,
  EditorView,
  keymap,
  placeholder,
} from "@codemirror/view";
import { wordCountField } from "./wordCount";
import { openExternalUrl } from "../api";
import type { EditKind, ResolvedComment, ResolvedHunk } from "../types";
import { extensionsForFile, getDocumentModeInfo } from "./codeMode";
import {
  findLinkUrlAtPos,
  type MdxIslandConfig,
  mdxIslandConfigFacet,
  normalizeOpenableUrl,
} from "./livePreview";
import {
  acceptAllHunks,
  acceptHunk,
  acceptHunksByKind,
  diffOverlayExtension,
  diffOverlayField,
  type DiffOverlayState,
  dismissComment,
  focusComment,
  focusHunk,
  rejectAllHunks,
  rejectHunk,
  setCommentsEffect,
  setHunksEffect,
  stepHunk,
} from "./diffExtension";
import {
  clearFind,
  type FindOptions,
  type FindStateSnapshot,
  replaceAllMatches,
  replaceCurrentMatch,
  searchExtension,
  stepFindMatch,
  updateFindQuery,
} from "./searchExtension";

export interface SelectionSnapshot {
  from: number;
  to: number;
  text: string;
  isLineFallback?: boolean;
}

export interface CursorAnchorRect {
  top: number;
  bottom: number;
  left: number;
  contentLeft: number;
  contentWidth: number;
  paneWidth: number;
  paneHeight: number;
}

export interface EditorCanvasHandle {
  format: (id: string) => void;
  setDocument: (
    content: string,
    filePath?: string | null,
    opts?: { preserveIfCached?: boolean },
  ) => void;
  dropTabState: (filePath: string) => void;
  remapTabState: (oldPath: string, newPath: string) => void;
  replaceContentSilently: (content: string) => void;
  getContent: () => string;
  getSelection: () => SelectionSnapshot | null;
  getCursorAnchorRect: (
    range?: { from: number; to: number } | null,
  ) => CursorAnchorRect | null;
  setCmdKRange: (range: { from: number; to: number } | null) => void;
  setFindOptions: (options: FindOptions) => void;
  stepFind: (delta: 1 | -1) => void;
  replaceFindMatch: (replacement: string) => void;
  replaceAllFindMatches: (replacement: string) => number;
  clearFind: (selectActiveMatch?: boolean) => void;
  focus: () => void;
  setPassResults: (hunks: ResolvedHunk[], comments: ResolvedComment[]) => void;
  focusHunk: (id: string | null) => void;
  focusComment: (id: string | null) => void;
  dismissComment: (id: string) => void;
  stepHunk: (delta: 1 | -1) => void;
  acceptHunk: (id: string) => void;
  rejectHunk: (id: string) => void;
  acceptHunksByKind: (kind: EditKind) => void;
  acceptAllHunks: () => void;
  rejectAllHunks: () => void;
  jumpToOffset: (utf16Offset: number) => void;
}

interface EditorCanvasProps {
  initialContent: string;
  filePath: string | null;
  forceSourceMode: boolean;
  mdxIslandConfig: MdxIslandConfig;
  onChange: (doc: Text, wordCount: number) => void;
  onSelectionChange?: (selection: SelectionSnapshot | null) => void;
  onDiffStateChange: (state: DiffOverlayState) => void;
  onFindStateChange?: (state: FindStateSnapshot) => void;
  onSaveShortcut: () => void;
  onCmdKShortcut: () => void;
  onFindShortcut?: (withReplace: boolean) => void;
  onToggleLeftShortcut?: () => void;
  onToggleRightShortcut?: () => void;
  onCloseTabShortcut?: () => void;
  onStepTabShortcut?: (delta: 1 | -1) => void;
}

/**
 * Finds the UTF-16 offset of the first prose line after top-of-file `import`s,
 * `export const metadata = { ... }`, or YAML frontmatter so opening a file in prose
 * mode renders its page header cleanly instead of expanding raw metadata.
 */
function initialProseCursor(content: string): number {
  const lines = content.split("\n");
  let offset = 0;
  let i = 0;

  // Skip YAML frontmatter
  if (lines.length >= 3 && lines[0].trim() === "---") {
    let scan = 1;
    let fmOffset = lines[0].length + 1;
    while (scan < lines.length) {
      const t = lines[scan].trim();
      fmOffset += lines[scan].length + 1;
      scan++;
      if (t === "---" || t === "...") {
        i = scan;
        offset = fmOffset;
        break;
      }
    }
  }

  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (trimmed === "") {
      offset += lines[i].length + 1;
      i++;
      continue;
    }
    if (/^import(?:\s+|["'{*])/.test(trimmed)) {
      let depth = 0;
      const start = i;
      while (i < lines.length && i < start + 40) {
        const lineText = lines[i];
        offset += lineText.length + 1;
        if (
          i === start &&
          /^import\s*["'][^"']+["']\s*;?\s*$/.test(lineText.trim())
        ) {
          i++;
          break;
        }
        for (const ch of lineText) {
          if (ch === "{") depth++;
          else if (ch === "}") depth = Math.max(0, depth - 1);
        }
        i++;
        if (depth === 0 && /\bfrom\s*["'][^"']+["']/.test(lineText)) {
          break;
        }
      }
      continue;
    }
    if (/^export\s+const\s+metadata\s*=\s*\{/.test(trimmed)) {
      let depth = 0;
      while (i < lines.length) {
        for (const ch of lines[i]) {
          if (ch === "{") depth++;
          else if (ch === "}") depth = Math.max(0, depth - 1);
        }
        offset += lines[i].length + 1;
        i++;
        if (depth === 0) break;
      }
      continue;
    }
    return Math.min(offset, content.length);
  }
  return 0;
}

/**
 * Computes the minimal single-range edit between `prev` and `next` by trimming
 * their shared prefix and suffix. Patching only the changed slice lets
 * CodeMirror map cursor/selection cleanly and keep scroll & untouched widgets steady.
 */
function computeMinimalChange(prev: string, next: string) {
  let start = 0;
  const minLen = Math.min(prev.length, next.length);
  while (start < minLen && prev.charCodeAt(start) === next.charCodeAt(start)) {
    start++;
  }
  let prevEnd = prev.length;
  let nextEnd = next.length;
  while (
    prevEnd > start &&
    nextEnd > start &&
    prev.charCodeAt(prevEnd - 1) === next.charCodeAt(nextEnd - 1)
  ) {
    prevEnd--;
    nextEnd--;
  }
  return { from: start, to: prevEnd, insert: next.slice(start, nextEnd) };
}

const setCmdKRangeEffect = StateEffect.define<{
  from: number;
  to: number;
} | null>();

const cmdKRangeMark = Decoration.mark({ class: "cm-cmdk-range" });

const cmdKRangeField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(decos, tr) {
    let next = decos.map(tr.changes);
    for (const effect of tr.effects) {
      if (effect.is(setCmdKRangeEffect)) {
        const range = effect.value;
        if (range && range.from < range.to) {
          const from = Math.max(0, Math.min(range.from, tr.state.doc.length));
          const to = Math.max(from, Math.min(range.to, tr.state.doc.length));
          next =
            from < to
              ? Decoration.set([cmdKRangeMark.range(from, to)])
              : Decoration.none;
        } else {
          next = Decoration.none;
        }
      }
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

export const EditorCanvas = forwardRef<EditorCanvasHandle, EditorCanvasProps>(
  function EditorCanvas(
    {
      initialContent,
      filePath,
      forceSourceMode,
      mdxIslandConfig,
      onChange,
      onSelectionChange,
      onDiffStateChange,
      onFindStateChange,
      onSaveShortcut,
      onCmdKShortcut,
      onFindShortcut,
      onToggleLeftShortcut,
      onToggleRightShortcut,
      onCloseTabShortcut,
      onStepTabShortcut,
    },
    ref,
  ) {
    const hostRef = useRef<HTMLDivElement | null>(null);
    const viewRef = useRef<EditorView | null>(null);
    const toolbar = useRef<ToolbarHandle>(null);
    const [ready, setReady] = useState(false);
    const currentPathRef = useRef<string | null>(filePath);
    const tabCacheRef = useRef<
      Map<string, { state: EditorState; scrollTop: number }>
    >(new Map());
    const modeCompartmentRef = useRef(new Compartment());
    const islandCompartmentRef = useRef(new Compartment());
    const onChangeRef = useRef(onChange);
    const onSelectionRef = useRef(onSelectionChange);
    const onDiffRef = useRef(onDiffStateChange);
    const onFindStateRef = useRef(onFindStateChange);
    const onSaveRef = useRef(onSaveShortcut);
    const onCmdKRef = useRef(onCmdKShortcut);
    const onFindShortcutRef = useRef(onFindShortcut);
    const onToggleLeftRef = useRef(onToggleLeftShortcut);
    const onToggleRightRef = useRef(onToggleRightShortcut);
    const onCloseTabRef = useRef(onCloseTabShortcut);
    const onStepTabRef = useRef(onStepTabShortcut);
    const forceSourceRef = useRef(forceSourceMode);
    const islandCfgRef = useRef(mdxIslandConfig);
    const suppressChangeRef = useRef(false);

    onChangeRef.current = onChange;
    onSelectionRef.current = onSelectionChange;
    onDiffRef.current = onDiffStateChange;
    onFindStateRef.current = onFindStateChange;
    onSaveRef.current = onSaveShortcut;
    onCmdKRef.current = onCmdKShortcut;
    onFindShortcutRef.current = onFindShortcut;
    onToggleLeftRef.current = onToggleLeftShortcut;
    onToggleRightRef.current = onToggleRightShortcut;
    onCloseTabRef.current = onCloseTabShortcut;
    onStepTabRef.current = onStepTabShortcut;
    forceSourceRef.current = forceSourceMode;
    islandCfgRef.current = mdxIslandConfig;

    const createFreshState = (
      docText: string,
      docPath: string | null,
    ): EditorState => {
      const targetIsCode =
        getDocumentModeInfo(docPath).isCode || forceSourceRef.current;
      return EditorState.create({
        doc: docText,
        selection: {
          anchor: targetIsCode ? 0 : initialProseCursor(docText),
        },
        extensions: [
          history(),
          wordCountField,
          islandCompartmentRef.current.of(
            mdxIslandConfigFacet.of(islandCfgRef.current),
          ),
          modeCompartmentRef.current.of(
            extensionsForFile(docPath, forceSourceRef.current),
          ),
          EditorView.lineWrapping,
          // Measure the text itself instead of using WebKit's full line-height selection.
          drawSelection({ drawRangeCursor: false }),
          cmdKRangeField,
          searchExtension((findSnap) => onFindStateRef.current?.(findSnap)),
          diffOverlayExtension((diffState) => onDiffRef.current(diffState)),
          placeholder("Open a folder or start writing…"),
          keymap.of([
            ...commands.filter(c => c.shortcut).map(({ id, shortcut }) => ({
              key: shortcut.replace("CmdOrCtrl", "Mod").replace("Period", ".")
                .replaceAll("+", "-").replace(/[A-Z]$/, letter => letter.toLowerCase()),
              run: () => toolbar.current?.run(id) ?? false,
            })),
            {
              key: "Mod-s",
              run: () => {
                onSaveRef.current();
                return true;
              },
            },
            {
              key: "Mod-k",
              run: () => {
                onCmdKRef.current();
                return true;
              },
            },
            {
              key: "Mod-f",
              run: () => {
                onFindShortcutRef.current?.(false);
                return true;
              },
            },
            {
              key: "Mod-Alt-f",
              run: () => {
                onFindShortcutRef.current?.(true);
                return true;
              },
            },
            {
              key: "Mod-\\",
              run: () => {
                onToggleLeftRef.current?.();
                return true;
              },
            },
            {
              key: "Mod-l",
              run: () => {
                onToggleRightRef.current?.();
                return true;
              },
            },
            {
              key: "Mod-Shift-l",
              run: () => {
                onToggleRightRef.current?.();
                return true;
              },
            },
            {
              key: "Mod-Alt-b",
              run: () => {
                onToggleRightRef.current?.();
                return true;
              },
            },
            {
              key: "Mod-w",
              run: () => {
                onCloseTabRef.current?.();
                return true;
              },
            },
            {
              key: "Mod-Shift-]",
              run: () => {
                onStepTabRef.current?.(1);
                return true;
              },
            },
            {
              key: "Mod-Shift-[",
              run: () => {
                onStepTabRef.current?.(-1);
                return true;
              },
            },
            indentWithTab,
            ...defaultKeymap,
            ...historyKeymap,
          ]),
          EditorView.domEventHandlers({
            mousedown(event, view) {
              if (event.button !== 0 || !(event.metaKey || event.ctrlKey)) {
                return false;
              }
              const target = event.target as HTMLElement | null;
              const attrHref = target
                ?.closest<HTMLElement>("[data-href]")
                ?.getAttribute("data-href");
              let url = attrHref ? normalizeOpenableUrl(attrHref) : null;

              if (!url) {
                const pos = view.posAtCoords({
                  x: event.clientX,
                  y: event.clientY,
                });
                if (pos !== null) {
                  const line = view.state.doc.lineAt(pos);
                  url = findLinkUrlAtPos(line.text, pos - line.from);
                }
              }

              if (!url) return false;
              event.preventDefault();
              event.stopPropagation();
              void openExternalUrl(url).catch(() => {});
              return true;
            },
          }),
          EditorView.updateListener.of((update) => {
            if (update.selectionSet || update.docChanged || update.focusChanged) {
              toolbar.current?.refresh();
            }
            if (update.docChanged && !suppressChangeRef.current) {
              onChangeRef.current(
                update.state.doc,
                update.state.field(wordCountField),
              );
            }
            if (update.selectionSet && onSelectionRef.current) {
              const main = update.state.selection.main;
              if (main.from !== main.to) {
                const text = update.state.sliceDoc(main.from, main.to);
                onSelectionRef.current(
                  text.trim() ? { from: main.from, to: main.to, text } : null,
                );
              } else {
                onSelectionRef.current(null);
              }
            }
          }),
        ],
      });
    };

    const isCode = getDocumentModeInfo(filePath).isCode || forceSourceMode;

    useEffect(() => {
      if (!hostRef.current) return;

      const state = createFreshState(initialContent, filePath);

      const view = new EditorView({
        state,
        parent: hostRef.current,
      });
      viewRef.current = view;
      setReady(true);

      return () => {
        view.destroy();
        viewRef.current = null;
      };
      // Initialize EditorView once; mode & document swaps happen via Compartment and setDocument.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Reconfigure language & styling cleanly when switching files or toggling Source mode.
    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      view.dispatch({
        effects: modeCompartmentRef.current.reconfigure(
          extensionsForFile(filePath, forceSourceMode),
        ),
      });
    }, [filePath, forceSourceMode]);

    // Update live MDX island config (sidecar URL, theme, enable toggle, manual reload).
    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      view.dispatch({
        effects: islandCompartmentRef.current.reconfigure(
          mdxIslandConfigFacet.of(mdxIslandConfig),
        ),
      });
    }, [mdxIslandConfig]);

    useImperativeHandle(ref, () => ({
      format(id) { toolbar.current?.run(id); },
      setDocument(
        content: string,
        nextFilePath?: string | null,
        opts?: { preserveIfCached?: boolean },
      ) {
        const view = viewRef.current;
        if (!view) return;
        const prevPath = currentPathRef.current;
        const resolvedNextPath =
          nextFilePath !== undefined ? nextFilePath : filePath;

        // Snapshot outgoing tab's EditorState (undo stack, hunks, cursor) & scroll position.
        if (prevPath && prevPath !== resolvedNextPath) {
          tabCacheRef.current.set(prevPath, {
            state: view.state,
            scrollTop: view.scrollDOM.scrollTop,
          });
        }

        currentPathRef.current = resolvedNextPath ?? null;
        suppressChangeRef.current = true;

        const cached =
          opts?.preserveIfCached && resolvedNextPath
            ? tabCacheRef.current.get(resolvedNextPath)
            : undefined;

        if (cached && cached.state.doc.toString() === content) {
          view.setState(cached.state);
          view.dispatch({
            effects: [
              modeCompartmentRef.current.reconfigure(
                extensionsForFile(resolvedNextPath ?? null, forceSourceRef.current),
              ),
              islandCompartmentRef.current.reconfigure(
                mdxIslandConfigFacet.of(islandCfgRef.current),
              ),
            ],
          });
          const restoredScroll = cached.scrollTop;
          requestAnimationFrame(() => {
            if (viewRef.current) {
              viewRef.current.scrollDOM.scrollTop = restoredScroll;
            }
          });
        } else {
          if (resolvedNextPath) {
            tabCacheRef.current.delete(resolvedNextPath);
          }
          const fresh = createFreshState(content, resolvedNextPath ?? null);
          view.setState(fresh);
          view.scrollDOM.scrollTop = 0;
        }

        const diffNow = view.state.field(diffOverlayField, false);
        onDiffRef.current(
          diffNow ?? {
            hunks: [],
            focusedId: null,
            comments: [],
            focusedCommentId: null,
          },
        );
        suppressChangeRef.current = false;
      },
      dropTabState(pathToDrop: string) {
        tabCacheRef.current.delete(pathToDrop);
        if (currentPathRef.current === pathToDrop) {
          currentPathRef.current = null;
        }
      },
      remapTabState(oldPath: string, newPath: string) {
        for (const [key, val] of Array.from(tabCacheRef.current.entries())) {
          if (key === oldPath || key.startsWith(`${oldPath}/`)) {
            const mapped =
              key === oldPath ? newPath : `${newPath}${key.slice(oldPath.length)}`;
            tabCacheRef.current.delete(key);
            tabCacheRef.current.set(mapped, val);
          }
        }
        if (currentPathRef.current) {
          if (currentPathRef.current === oldPath) {
            currentPathRef.current = newPath;
          } else if (currentPathRef.current.startsWith(`${oldPath}/`)) {
            currentPathRef.current = `${newPath}${currentPathRef.current.slice(oldPath.length)}`;
          }
        }
      },
      replaceContentSilently(content: string) {
        const view = viewRef.current;
        if (!view) return;
        const prev = view.state.doc.toString();
        if (prev === content) return;
        const prevScrollTop = view.scrollDOM.scrollTop;
        const change = computeMinimalChange(prev, content);
        suppressChangeRef.current = true;
        view.dispatch({ changes: change });
        suppressChangeRef.current = false;
        requestAnimationFrame(() => {
          if (viewRef.current) {
            viewRef.current.scrollDOM.scrollTop = prevScrollTop;
          }
        });
      },
      getContent() {
        return viewRef.current?.state.doc.toString() ?? "";
      },
      getSelection() {
        const view = viewRef.current;
        if (!view) return null;
        const main = view.state.selection.main;
        if (main.from === main.to) {
          const line = view.state.doc.lineAt(main.from);
          if (!line.text.trim()) return null;
          return {
            from: line.from,
            to: line.to,
            text: line.text,
            isLineFallback: true,
          };
        }
        return {
          from: main.from,
          to: main.to,
          text: view.state.sliceDoc(main.from, main.to),
          isLineFallback: false,
        };
      },
      getCursorAnchorRect(range?: { from: number; to: number } | null) {
        const view = viewRef.current;
        const host = hostRef.current;
        if (!view || !host) return null;
        const pane = host.closest(".editor-pane") ?? host;
        const paneRect = pane.getBoundingClientRect();
        const contentRect = view.contentDOM.getBoundingClientRect();

        const main = view.state.selection.main;
        const fromPos = Math.max(
          0,
          Math.min(range?.from ?? main.from, view.state.doc.length),
        );
        const toPos = Math.max(
          fromPos,
          Math.min(range?.to ?? main.to, view.state.doc.length),
        );

        const startCoords = view.coordsAtPos(fromPos);
        if (!startCoords) return null;
        const endCoords = view.coordsAtPos(toPos) ?? startCoords;

        return {
          top: startCoords.top - paneRect.top,
          bottom: Math.max(startCoords.bottom, endCoords.bottom) - paneRect.top,
          left: startCoords.left - paneRect.left,
          contentLeft: contentRect.left - paneRect.left,
          contentWidth: contentRect.width,
          paneWidth: paneRect.width,
          paneHeight: paneRect.height,
        };
      },
      setCmdKRange(range: { from: number; to: number } | null) {
        const view = viewRef.current;
        if (!view) return;
        view.dispatch({ effects: setCmdKRangeEffect.of(range) });
      },
      setFindOptions(options: FindOptions) {
        if (viewRef.current) updateFindQuery(viewRef.current, options);
      },
      stepFind(delta: 1 | -1) {
        if (viewRef.current) stepFindMatch(viewRef.current, delta);
      },
      replaceFindMatch(replacement: string) {
        if (viewRef.current) replaceCurrentMatch(viewRef.current, replacement);
      },
      replaceAllFindMatches(replacement: string) {
        return viewRef.current
          ? replaceAllMatches(viewRef.current, replacement)
          : 0;
      },
      clearFind(selectActiveMatch = true) {
        if (viewRef.current) clearFind(viewRef.current, selectActiveMatch);
      },
      focus() {
        viewRef.current?.focus();
      },
      setPassResults(hunks: ResolvedHunk[], comments: ResolvedComment[]) {
        const view = viewRef.current;
        if (!view) return;
        view.dispatch({
          effects: [setHunksEffect.of(hunks), setCommentsEffect.of(comments)],
        });
        if (hunks.length > 0) {
          focusHunk(view, hunks[0].id);
        } else if (comments.length > 0) {
          focusComment(view, comments[0].id);
        }
      },
      focusHunk(id: string | null) {
        if (viewRef.current) focusHunk(viewRef.current, id);
      },
      focusComment(id: string | null) {
        if (viewRef.current) focusComment(viewRef.current, id);
      },
      dismissComment(id: string) {
        if (viewRef.current) dismissComment(viewRef.current, id);
      },
      stepHunk(delta: 1 | -1) {
        if (viewRef.current) stepHunk(viewRef.current, delta);
      },
      acceptHunk(id: string) {
        if (viewRef.current) acceptHunk(viewRef.current, id);
      },
      rejectHunk(id: string) {
        if (viewRef.current) rejectHunk(viewRef.current, id);
      },
      acceptHunksByKind(kind: EditKind) {
        if (viewRef.current) acceptHunksByKind(viewRef.current, kind);
      },
      acceptAllHunks() {
        if (viewRef.current) acceptAllHunks(viewRef.current);
      },
      rejectAllHunks() {
        if (viewRef.current) rejectAllHunks(viewRef.current);
      },
      jumpToOffset(utf16Offset: number) {
        const view = viewRef.current;
        if (!view) return;
        const pos = Math.min(utf16Offset, view.state.doc.length);
        view.dispatch({
          selection: { anchor: pos },
          effects: EditorView.scrollIntoView(pos, { y: "start", yMargin: 48 }),
        });
        view.focus();
      },
    }));

    return (
      <>
        <div
          className={`editor-host ${isCode ? "is-code-mode" : "is-prose-mode"}`}
          ref={hostRef}
        />
        {ready && filePath && !isCode && (
          <FormatToolbar key={filePath} editor={viewRef} ref={toolbar} />
        )}
      </>
    );
  },
);
