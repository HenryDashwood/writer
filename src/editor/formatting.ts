import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import {
  EditorSelection,
  EditorState,
  StateEffect,
  StateField,
  type ChangeSpec,
  type TransactionSpec,
} from "@codemirror/state";
import formats from "./formats.json";

export const commands = formats.map(([id, label, shortcut]) => ({
  id,
  label,
  shortcut,
  hint:
    shortcut &&
    (shortcut.includes("Shift") ? "⇧" : shortcut.includes("Alt") ? "⌥" : "") +
      "⌘" +
      shortcut.split("+").pop()!.replace("Period", "."),
}));
export const blocks = commands.slice(commands.findIndex((c) => c.id === "paragraph"));

const pairs: Record<string, [string, string]> = {
  bold: ["**", "**"],
  italic: ["*", "*"],
  strike: ["~~", "~~"],
  code: ["`", "`"],
  underline: ["<u>", "</u>"],
  highlight: ["<mark>", "</mark>"],
  sup: ["<sup>", "</sup>"],
  sub: ["<sub>", "</sub>"],
};
const nodes: Record<string, string> = {
  StrongEmphasis: "bold",
  Emphasis: "italic",
  Strikethrough: "strike",
  InlineCode: "code",
  Link: "link",
  FencedCode: "fence",
};
const tags: Record<string, string> = { u: "underline", mark: "highlight", sup: "sup", sub: "sub" };

export interface Span {
  id: string;
  from: number;
  start: number;
  end: number;
  to: number;
  url?: string;
}

export function htmlSpans(text: string, offset = 0): Span[] {
  const stack: Span[] = [],
    spans: Span[] = [];
  for (const m of text.matchAll(/<(\/?)(u|mark|sup|sub)>/g)) {
    const from = offset + m.index,
      to = from + m[0].length;
    const id = tags[m[2]];
    if (!m[1]) stack.push({ id, from, start: to, end: to, to });
    else if (stack.at(-1)?.id === id) spans.push({ ...stack.pop()!, end: from, to });
  }
  return spans;
}

function bounds(state: EditorState) {
  const { from, to } = state.selection.main;
  const first = state.doc.lineAt(from);
  const last = state.doc.lineAt(Math.max(from, to - 1));
  return { first, last };
}

function spansAtSelection(state: EditorState) {
  const { first, last } = bounds(state);
  const tree = syntaxTree(state);
  const spans = htmlSpans(state.sliceDoc(first.from, last.to), first.from).filter((span) => {
    for (let node = tree.resolve(span.from, 1); node;) {
      if (node.name === "InlineCode" || node.name === "FencedCode") return false;
      if (!node.parent) break;
      node = node.parent;
    }
    return true;
  });
  tree.iterate({
    from: first.from,
    to: last.to,
    enter({ name, from, to, node }) {
      const id = nodes[name];
      if (!id) return;
      const start = node.firstChild?.to,
        end = node.lastChild?.from;
      if (start === undefined || end === undefined || end < start) return;
      if (id === "link") {
        const url = node.getChild("URL");
        if (!url) return;
        const boundary = state.sliceDoc(from, url.from).lastIndexOf("](");
        if (boundary > 0)
          spans.push({
            id,
            from,
            to,
            start,
            end: from + boundary,
            url: state.sliceDoc(url.from, url.to),
          });
      } else if (id === "fence") {
        const bodyStart = state.doc.lineAt(from).to + 1;
        if (node.lastChild?.name === "CodeMark")
          spans.push({
            id,
            from,
            to,
            start: bodyStart,
            end: Math.max(bodyStart, state.doc.lineAt(end).from - 1),
          });
      } else spans.push({ id, from, to, start, end });
    },
  });
  return spans;
}

const prefix = /^( *)(#{1,6}(?: +|$)|> ?|[-+*] +(?:\[[ xX]\] +)?|\d+[.)] +)/;
function blockType(text: string) {
  const marker = text.match(prefix)?.[2];
  if (!marker) return "paragraph";
  if (marker.startsWith("#")) return "h" + marker.trim().length;
  if (marker.startsWith(">")) return "quote";
  if (marker.includes("[")) return "task";
  return /^\d/.test(marker) ? "number" : "bullet";
}

export function selectionFormats(state: EditorState) {
  const { from, to } = state.selection.main;
  const spans = spansAtSelection(state);
  const active = spans.filter(
    (s) => (from >= s.start && to <= s.end) || (from === s.from && to === s.to),
  );
  const { first, last } = bounds(state);
  // A selection spanning lines necessarily includes the closing and opening
  // delimiters between them. Check coverage of each line's prose separately.
  if (first.number !== last.number) {
    const byLine = new Map<number, Span[]>();
    for (const span of spans) {
      if (!pairs[span.id]) continue;
      const n = state.doc.lineAt(span.from).number;
      if (!byLine.has(n)) byLine.set(n, []);
      byLine.get(n)!.push(span);
    }
    const covered = new Map<string, Span[]>();
    let count = 0;
    for (let n = first.number; n <= last.number; n++) {
      const line = state.doc.line(n);
      const a = Math.max(line.from + (line.text.match(prefix)?.[0].length ?? 0), from);
      const b = Math.min(line.to, to);
      if (a >= b || !state.sliceDoc(a, b).trim()) continue;
      count++;
      for (const span of byLine.get(n) ?? []) {
        if (span.from > b || span.to < a) continue;
        if (span.from > a && state.sliceDoc(a, span.from).trim()) continue;
        if (span.to < b && state.sliceDoc(span.to, b).trim()) continue;
        if (!covered.has(span.id)) covered.set(span.id, []);
        covered.get(span.id)!.push(span);
      }
    }
    const existing = new Set(active);
    for (const matches of covered.values()) {
      if (matches.length === count)
        for (const match of matches) if (!existing.has(match)) active.push(match);
    }
  }
  const block = active.some((s) => s.id === "fence") ? "fence" : blockType(first.text);
  return { active, block, spans };
}

// Delay opening delimiters until text arrives. Toggling twice leaves no empty markup.
const setPending = StateEffect.define<string[]>();
const pending = StateField.define<string[]>({
  create: () => [],
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setPending)) return effect.value;
    return tr.docChanged || tr.selection ? [] : value;
  },
});
export const typingFormats = [
  pending,
  EditorState.transactionFilter.of((tr) => {
    const ids = tr.startState.field(pending);
    if (!ids.length || !tr.isUserEvent("input.type") || !tr.docChanged) return tr;
    const pos = tr.startState.selection.main.head;
    const end = tr.newSelection.main.head;
    if (end <= pos || tr.newDoc.lines !== tr.startState.doc.lines) return tr;
    const open = ids.map((id) => pairs[id][0]).join("");
    const close = ids
      .map((id) => pairs[id][1])
      .reverse()
      .join("");
    return [
      tr,
      {
        sequential: true,
        changes: [
          { from: pos, insert: open },
          { from: end, insert: close },
        ],
        selection: { anchor: end + open.length },
      },
    ];
  }),
];

function ordered(state: EditorState, from: number, to: number) {
  return state.selection.main.anchor <= state.selection.main.head
    ? EditorSelection.single(from, to)
    : EditorSelection.single(to, from);
}

function edit(state: EditorState, changes: ChangeSpec, selection?: EditorSelection): TransactionSpec {
  const set = state.changes(changes);
  return {
    changes: set,
    selection: selection ?? state.selection.map(set, 1),
    annotations: isolateHistory.of("full"),
    userEvent: "format",
    scrollIntoView: true,
  };
}

function remove(state: EditorState, spans: Span[]) {
  const changes = spans.flatMap((s) => [
    { from: s.from, to: s.start },
    { from: s.end, to: s.to },
  ]);
  return edit(
    state,
    changes.sort((a, b) => a.from - b.from),
  );
}

function changeBlock(state: EditorState, id: string) {
  const { first, last } = bounds(state);
  if (id === "fence") {
    const ticks = delimiter(state.sliceDoc(first.from, last.to), 3);
    const open = ticks + "\n",
      close = "\n" + ticks;
    return edit(
      state,
      { from: first.from, to: last.to, insert: open + state.sliceDoc(first.from, last.to) + close },
      ordered(
        state,
        state.selection.main.from + open.length,
        Math.min(last.to, state.selection.main.to) + open.length,
      ),
    );
  }
  const lines = Array.from({ length: last.number - first.number + 1 }, (_, i) =>
    state.doc.line(first.number + i),
  );
  const reset = lines.every((line) => blockType(line.text) === id);
  const changes = lines.map((line, i) => {
    const marker = line.text.match(prefix);
    const from = line.from + (marker?.[1].length ?? line.text.match(/^ */)![0].length);
    const prefixes: Record<string, string> = {
      quote: "> ",
      task: "- [ ] ",
      bullet: "- ",
      number: String(i + 1) + ". ",
    };
    const insert = reset
      ? ""
      : id.startsWith("h")
        ? "#".repeat(Number(id[1])) + " "
        : (prefixes[id] ?? "");
    return { from, to: from + (marker?.[2].length ?? 0), insert };
  });
  return edit(state, changes);
}

function delimiter(text: string, minimum: number) {
  return "`".repeat(Math.max(minimum, ...Array.from(text.matchAll(/`+/g), (m) => m[0].length + 1)));
}

export function format(state: EditorState, id: string, url?: string): TransactionSpec | null {
  if (state.readOnly || state.selection.ranges.length !== 1) return null;
  const { active, spans } = selectionFormats(state);
  const range = state.selection.main;
  let { from, to } = range;
  const current = active.find((s) => s.id === id);
  const fence = active.find((s) => s.id === "fence");
  if (fence) return id === "fence" || id === "paragraph" ? remove(state, [fence]) : null;
  if (blocks.some((c) => c.id === id)) return changeBlock(state, id);
  if (id === "clear") {
    const targets = spans.filter(
      (s) => s.id !== "fence" && (active.includes(s) || (from <= s.from && to >= s.to)),
    );
    return targets.length ? remove(state, targets) : { effects: setPending.of([]) };
  }
  if (id === "link") {
    if (!url) return current ? remove(state, [current]) : null;
    if (current) ({ from, to } = current);
    const label = current ? state.sliceDoc(current.start, current.end) : state.sliceDoc(from, to) || url;
    const href = url.replace(/[\s()<>]/g, (c) =>
      encodeURIComponent(c).replace("(", "%28").replace(")", "%29"),
    );
    return edit(
      state,
      { from, to, insert: "[" + label + "](" + href + ")" },
      ordered(state, from + 1, from + 1 + label.length),
    );
  }
  if (!pairs[id]) return null;
  if (range.empty) {
    // A space immediately before a closing delimiter suspends Markdown
    // emphasis. Move trailing whitespace outside when switching it off.
    const close = pairs[id][1];
    const before = state.doc.lineAt(from);
    const trailing = state.sliceDoc(before.from, from).match(/ +$/)?.[0];
    if (
      trailing &&
      state.sliceDoc(from, from + close.length) === close &&
      state.sliceDoc(before.from, from - trailing.length).includes(pairs[id][0])
    ) {
      return edit(
        state,
        { from: from - trailing.length, to: from + close.length, insert: close + trailing },
        EditorSelection.single(from + close.length),
      );
    }
    if (current && from === current.end) return { selection: { anchor: current.to } };
    const ids = state.field(pending, false) ?? [];
    return { effects: setPending.of(ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]) };
  }
  if (current) {
    // Split a styled phrase around a selected word without changing its neighbours.
    const matching = active.filter((s) => s.id === id);
    if (
      matching.length === 1 &&
      from >= current.start &&
      to <= current.end &&
      (from > current.start || to < current.end) &&
      !spans.some((s) => s !== current && s.from < current.end && s.to > current.start)
    ) {
      const left = state.sliceDoc(current.start, from);
      const right = state.sliceDoc(to, current.end);
      const open = state.sliceDoc(current.from, current.start);
      const close = state.sliceDoc(current.end, current.to);
      const before = left.trim()
        ? open + left.trimEnd() + close + left.slice(left.trimEnd().length)
        : left;
      const after = right.trim()
        ? right.slice(0, right.length - right.trimStart().length) + open + right.trimStart() + close
        : right;
      const start = current.from + before.length;
      return edit(
        state,
        { from: current.from, to: current.to, insert: before + state.sliceDoc(from, to) + after },
        ordered(state, start, start + to - from),
      );
    }
    return remove(state, matching);
  }
  // Keep paragraph and list markers outside inline styling.
  const { first, last } = bounds(state);
  const changes: ChangeSpec[] = [];
  let start = -1,
    end = -1,
    delta = 0;
  for (let n = first.number; n <= last.number; n++) {
    const line = state.doc.line(n);
    const a = Math.max(line.from + (line.text.match(prefix)?.[0].length ?? 0), from);
    const b = Math.min(line.to, to);
    if (a >= b) continue;
    const raw = state.sliceDoc(a, b);
    const text = raw.trim();
    if (!text) continue;
    const left = a + raw.indexOf(text),
      right = left + text.length;
    let [open, close] = pairs[id];
    if (id === "code") {
      open = close = delimiter(text, 1);
      if (/^`|`$/.test(text)) {
        open += " ";
        close = " " + close;
      }
    }
    changes.push({ from: left, insert: open }, { from: right, insert: close });
    if (start < 0) start = left + delta + open.length;
    end = right + delta + open.length;
    delta += open.length + close.length;
  }
  return changes.length ? edit(state, changes, ordered(state, start, end)) : null;
}
