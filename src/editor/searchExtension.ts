import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";

export interface FindOptions {
  query: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
}

export interface FindMatch {
  from: number;
  to: number;
}

export interface FindStateSnapshot {
  total: number;
  currentIndex: number;
  error: string | null;
}

interface InternalFindState {
  options: FindOptions;
  matches: FindMatch[];
  activeIndex: number;
  error: string | null;
}

const EMPTY_OPTIONS: FindOptions = {
  query: "",
  caseSensitive: false,
  wholeWord: false,
  regex: false,
};

const MAX_MATCHES = 10_000;
const MAX_DECORATED_MATCHES = 4_000;

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildSearchRegExp(opts: FindOptions): {
  regex: RegExp | null;
  error: string | null;
} {
  if (!opts.query) return { regex: null, error: null };
  let source = opts.regex ? opts.query : escapeRegExp(opts.query);
  if (opts.wholeWord) {
    source = `\\b(?:${source})\\b`;
  }
  try {
    return {
      regex: new RegExp(source, opts.caseSensitive ? "g" : "gi"),
      error: null,
    };
  } catch {
    return { regex: null, error: "Invalid regex" };
  }
}

export function computeFindMatches(
  doc: string,
  opts: FindOptions,
): { matches: FindMatch[]; error: string | null } {
  if (!opts.query) return { matches: [], error: null };
  const { regex, error } = buildSearchRegExp(opts);
  if (!regex) return { matches: [], error };

  const matches: FindMatch[] = [];
  let m: RegExpExecArray | null;
  while ((m = regex.exec(doc)) !== null) {
    const len = m[0].length;
    if (len === 0) {
      regex.lastIndex += 1;
      if (regex.lastIndex > doc.length) break;
      continue;
    }
    matches.push({ from: m.index, to: m.index + len });
    if (matches.length >= MAX_MATCHES) break;
  }
  return { matches, error: null };
}

function pickNearestMatchIndex(matches: FindMatch[], cursorPos: number): number {
  if (matches.length === 0) return -1;
  const idx = matches.findIndex((m) => m.from >= cursorPos);
  return idx >= 0 ? idx : 0;
}

const setFindOptionsEffect = StateEffect.define<{
  options: FindOptions;
  anchorPos: number;
}>();
const setActiveIndexEffect = StateEffect.define<number>();
const clearFindEffect = StateEffect.define<void>();

const matchMark = Decoration.mark({ class: "cm-find-match" });
const activeMatchMark = Decoration.mark({
  class: "cm-find-match cm-find-match-active",
});

function buildDecorations(state: InternalFindState): DecorationSet {
  if (state.matches.length === 0) return Decoration.none;
  const limit = Math.min(state.matches.length, MAX_DECORATED_MATCHES);
  const ranges = [];
  for (let i = 0; i < limit; i++) {
    const m = state.matches[i];
    const mark = i === state.activeIndex ? activeMatchMark : matchMark;
    ranges.push(mark.range(m.from, m.to));
  }
  // If active match is beyond MAX_DECORATED_MATCHES, still highlight it.
  if (state.activeIndex >= limit && state.activeIndex < state.matches.length) {
    const active = state.matches[state.activeIndex];
    ranges.push(activeMatchMark.range(active.from, active.to));
  }
  return Decoration.set(ranges, true);
}

export const findStateField = StateField.define<InternalFindState>({
  create() {
    return {
      options: EMPTY_OPTIONS,
      matches: [],
      activeIndex: -1,
      error: null,
    };
  },
  update(value, tr) {
    let next = value;

    if (tr.docChanged && value.options.query) {
      const { matches, error } = computeFindMatches(
        tr.newDoc.toString(),
        value.options,
      );
      const activeIndex =
        matches.length === 0
          ? -1
          : value.activeIndex >= 0
            ? Math.min(value.activeIndex, matches.length - 1)
            : 0;
      next = { ...value, matches, activeIndex, error };
    }

    for (const effect of tr.effects) {
      if (effect.is(clearFindEffect)) {
        next = {
          options: EMPTY_OPTIONS,
          matches: [],
          activeIndex: -1,
          error: null,
        };
      } else if (effect.is(setFindOptionsEffect)) {
        const { options, anchorPos } = effect.value;
        const { matches, error } = computeFindMatches(
          tr.state.doc.toString(),
          options,
        );
        const activeIndex = pickNearestMatchIndex(matches, anchorPos);
        next = { options, matches, activeIndex, error };
      } else if (effect.is(setActiveIndexEffect)) {
        if (next.matches.length > 0) {
          const wrapped =
            ((effect.value % next.matches.length) + next.matches.length) %
            next.matches.length;
          next = { ...next, activeIndex: wrapped };
        }
      }
    }

    return next;
  },
  provide: (field) =>
    EditorView.decorations.from(field, (state) => buildDecorations(state)),
});

export function searchExtension(
  onSnapshot: (snapshot: FindStateSnapshot) => void,
) {
  let prevTotal = 0;
  let prevIndex = -1;
  let prevError: string | null = null;

  return [
    findStateField,
    EditorView.updateListener.of((update) => {
      const st = update.state.field(findStateField, false);
      if (!st) return;
      const total = st.matches.length;
      if (
        total !== prevTotal ||
        st.activeIndex !== prevIndex ||
        st.error !== prevError
      ) {
        prevTotal = total;
        prevIndex = st.activeIndex;
        prevError = st.error;
        onSnapshot({
          total,
          currentIndex: st.activeIndex,
          error: st.error,
        });
      }
    }),
  ];
}

export function updateFindQuery(view: EditorView, options: FindOptions): void {
  const anchorPos = view.state.selection.main.from;
  view.dispatch({
    effects: setFindOptionsEffect.of({ options, anchorPos }),
  });
  const st = view.state.field(findStateField, false);
  if (st && st.activeIndex >= 0 && st.matches[st.activeIndex]) {
    const match = st.matches[st.activeIndex];
    view.dispatch({
      effects: EditorView.scrollIntoView(match.from, { y: "center" }),
    });
  }
}

export function stepFindMatch(view: EditorView, delta: 1 | -1): void {
  const st = view.state.field(findStateField, false);
  if (!st || st.matches.length === 0) return;
  const nextIndex =
    st.activeIndex < 0
      ? delta > 0
        ? 0
        : st.matches.length - 1
      : (st.activeIndex + delta + st.matches.length) % st.matches.length;
  const match = st.matches[nextIndex];
  view.dispatch({
    effects: [
      setActiveIndexEffect.of(nextIndex),
      EditorView.scrollIntoView(match.from, { y: "center" }),
    ],
  });
}

function formatReplacement(
  matchedText: string,
  replacement: string,
  opts: FindOptions,
): string {
  if (!opts.regex) return replacement;
  const { regex } = buildSearchRegExp({ ...opts, wholeWord: false });
  if (!regex) return replacement;
  return matchedText.replace(
    new RegExp(regex.source, opts.caseSensitive ? "" : "i"),
    replacement,
  );
}

export function replaceCurrentMatch(
  view: EditorView,
  replacement: string,
): void {
  const st = view.state.field(findStateField, false);
  if (!st || st.activeIndex < 0 || !st.matches[st.activeIndex]) return;
  const match = st.matches[st.activeIndex];
  const matchedText = view.state.sliceDoc(match.from, match.to);
  const insert = formatReplacement(matchedText, replacement, st.options);

  view.dispatch({
    changes: { from: match.from, to: match.to, insert },
    selection: { anchor: match.from + insert.length },
  });

  // Scroll the newly active next match into view if any remain.
  const nextSt = view.state.field(findStateField, false);
  if (nextSt && nextSt.matches.length > 0) {
    const nextIdx = pickNearestMatchIndex(
      nextSt.matches,
      match.from + insert.length,
    );
    const target = nextSt.matches[nextIdx];
    view.dispatch({
      effects: [
        setActiveIndexEffect.of(nextIdx),
        EditorView.scrollIntoView(target.from, { y: "center" }),
      ],
    });
  }
}

export function replaceAllMatches(
  view: EditorView,
  replacement: string,
): number {
  const st = view.state.field(findStateField, false);
  if (!st || st.matches.length === 0) return 0;
  const changes = st.matches.map((m) => ({
    from: m.from,
    to: m.to,
    insert: formatReplacement(
      view.state.sliceDoc(m.from, m.to),
      replacement,
      st.options,
    ),
  }));
  view.dispatch({ changes });
  return changes.length;
}

export function clearFind(view: EditorView, selectActiveMatch = true): void {
  const st = view.state.field(findStateField, false);
  const active =
    selectActiveMatch && st && st.activeIndex >= 0
      ? st.matches[st.activeIndex]
      : null;

  view.dispatch({
    effects: clearFindEffect.of(),
    ...(active ? { selection: { anchor: active.from, head: active.to } } : {}),
  });
}
