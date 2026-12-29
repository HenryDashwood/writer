import { expect, test } from "bun:test";
import { EditorSelection, EditorState, RangeSet } from "@codemirror/state";
import { extensionsForFile } from "../src/editor/codeMode";
import {
  diffOverlayField,
  focusHunkEffect,
  removeHunkEffect,
  setCommentsEffect,
  setHunksEffect,
} from "../src/editor/diffExtension";
import { headingClipboardSelection, livePreviewPlugin } from "../src/editor/livePreview";
import { wordCountField } from "../src/editor/wordCount";

test("word counts match a full recount after edits, joins and multi-range replacements", () => {
  let state = EditorState.create({ doc: "one two\nthree", extensions: [wordCountField] });
  function check() {
    expect(state.field(wordCountField)).toBe(state.doc.toString().match(/\S+/g)?.length ?? 0);
  }
  check();
  state = state.update({ changes: [{ from: 3, to: 4 }, { from: 7, to: 8 }] }).state;
  check();
  let seed = 42;
  function random(n: number) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % n;
  }
  const samples = ["", "hello", " ", "\n", " 🐦 ", "\t", "a\u00a0b", "中"];
  for (let i = 0; i < 500; i++) {
    const positions = Array.from({ length: 4 }, () => random(state.doc.length + 1)).sort((a, b) => a - b);
    const changes = [0, 2].map(j => ({
      from: positions[j], to: positions[j + 1], insert: samples[random(samples.length)],
    }));
    state = state.update({ changes }).state;
    check();
  }
});

const extensions = [extensionsForFile("draft.mdx"), diffOverlayField, EditorState.allowMultipleSelections.of(true)];

test("moving within prose preserves the preview and diff state, entering markup rebuilds", () => {
  const state = EditorState.create({ doc: "Hello **world**", extensions });
  const moved = state.update({ selection: { anchor: 5 } }).state;
  expect(moved.field(diffOverlayField)).toBe(state.field(diffOverlayField));
  expect(moved.field(livePreviewPlugin)).toBe(state.field(livePreviewPlugin));
  const inside = moved.update({ selection: { anchor: 6 } }).state;
  expect(inside.field(livePreviewPlugin)).not.toBe(state.field(livePreviewPlugin));
});

test("cached preview matches fresh rendering across markup boundaries and selections", () => {
  const doc = [
    "# Heading", "Some **bold *nested*** and `$code$` plus $x$ and [link](https://example.org).",
    "- [ ] task", "A note[^1]", "[^1]: a footnote", "~~~js\nlet a = 1\n~~~",
    "| a | b |\n|---|---|\n| 1 | 2 |", "<Chart />", "end",
  ].join("\n\n");
  let state = EditorState.create({ doc, extensions });
  function compare(selection: EditorSelection) {
    state = state.update({ selection }).state;
    const fresh = EditorState.create({ doc, selection, extensions });
    expect(RangeSet.eq(
      [state.field(livePreviewPlugin).decorations],
      [fresh.field(livePreviewPlugin).decorations],
    )).toBe(true);
  }
  for (let i = 0; i <= doc.length; i++) compare(EditorSelection.single(i));
  compare(EditorSelection.single(20, 1));
  compare(EditorSelection.create([EditorSelection.cursor(2), EditorSelection.cursor(21)]));
  for (let i = doc.length; i >= 0; i -= 3) compare(EditorSelection.single(i));
});

test("comments invalidate the preview even when the cursor stays still", () => {
  const state = EditorState.create({ doc: "See $x$", extensions });
  const next = state.update({ effects: setCommentsEffect.of([{
    id: "1", byte_start: 5, byte_end: 6, utf16_start: 5, utf16_end: 6, anchor: "x", body: "Check",
  }]) }).state;
  expect(next.field(livePreviewPlugin).decorations.size).toBeLessThan(state.field(livePreviewPlugin).decorations.size);
});

function expectFreshPreview(state: EditorState) {
  const fresh = EditorState.create({ doc: state.doc, selection: state.selection, extensions });
  const actual = state.field(livePreviewPlugin);
  const expected = fresh.field(livePreviewPlugin);
  expect(RangeSet.eq([actual.decorations], [expected.decorations])).toBe(true);
  expect(actual.cursorFrom).toBe(expected.cursorFrom);
  expect(actual.cursorTo).toBe(expected.cursorTo);
  expect(actual.mapFrom).toBe(expected.mapFrom);
}

test("plain edits reuse existing formatting and shift its cursor boundaries", () => {
  let state = EditorState.create({
    doc: "# Title\n\nOrdinary text\n\n**bold** and $x$",
    selection: { anchor: 14 }, extensions,
  });
  const first = state.field(livePreviewPlugin).decorations.iter().value;
  for (const insert of ["hello", " ", "é", "word", "."]) {
    const from = state.selection.main.head;
    state = state.update({ changes: { from, insert }, selection: { anchor: from + insert.length } }).state;
    expect(state.field(livePreviewPlugin).decorations.iter().value).toBe(first);
    expectFreshPreview(state);
  }
  state = state.update({ changes: { from: 10, to: 16 } }).state;
  expectFreshPreview(state);
  for (const offset of [-1, 0, 3, 8, 9]) {
    state = state.update({ selection: { anchor: state.doc.toString().indexOf("**") + offset } }).state;
    expectFreshPreview(state);
  }
});

test("structural edits and position-sensitive widgets agree with a full rebuild", () => {
  for (const tail of [
    "![caption](a.png)", "- [ ] check", "[^ab]\n\n[^ab]: note", "~~~\ncode\n~~~",
    "| a | b |\n|---|---|\n| 1 | 2 |", "<Plot />", "$$\nx\n$$", "## Heading",
  ]) {
    let state = EditorState.create({doc: "Some text\n\n" + tail, extensions});
    for (const insert of ["a", "**new**", "\n\n", " [link](a)", " $x$"]) {
      state = state.update({ changes: { from: 4, insert }, selection: { anchor: 4 + insert.length } }).state;
      expectFreshPreview(state);
    }
  }
});

test("multi-range changes, new Markdown and edits within revealed blocks rebuild safely", () => {
  const state = EditorState.create({ doc: "One\n\nTwo\n\nThree", extensions });
  expectFreshPreview(state.update({ changes: [{ from: 1, insert: "A" }, { from: 6, insert: "B" }] }).state);
  for (const insert of ["# ", "import ", "    ", "1. ", "- ", "> ", "~~~\n"]) {
    expectFreshPreview(state.update({ changes: { from: 0, insert } }).state);
  }
  const math = EditorState.create({ doc: "$$\n\nText\n\n$$", selection: { anchor: 5 }, extensions });
  expectFreshPreview(math.update({ changes: { from: 5, insert: "a" } }).state);
});

test("review advances after accepting and rejecting edits midway through a draft", () => {
  const hunks = Array.from({ length: 36 }, (_, i) => ({
    id: String(i), kind: "typo" as const, original: "a", replacement: "ab",
    byte_start: i * 2, byte_end: i * 2 + 1,
    utf16_start: i * 2, utf16_end: i * 2 + 1,
    rationale: "", tokens: [],
  }));
  let state = EditorState.create({ doc: "a ".repeat(36), extensions: [diffOverlayField] });
  state = state.update({
    effects: [setHunksEffect.of(hunks), focusHunkEffect.of("25")],
  }).state;
  state = state.update({
    changes: { from: 50, to: 51, insert: "ab" },
    effects: removeHunkEffect.of("25"),
  }).state;
  expect(state.field(diffOverlayField).focusedId).toBe("26");
  expect(state.field(diffOverlayField).hunks[25].from).toBe(53);
  state = state.update({ effects: removeHunkEffect.of("26") }).state;
  expect(state.field(diffOverlayField).focusedId).toBe("27");
  state = state.update({
    effects: [focusHunkEffect.of("35"), removeHunkEffect.of("35")],
  }).state;
  expect(state.field(diffOverlayField).focusedId).toBe("0");
});

test("cutting a section from its visible heading includes the hidden Markdown prefix", () => {
  const doc = "Before\n\n### Title\n\nBody\nNext";
  const start = doc.indexOf("Title");
  const end = doc.indexOf("Next");
  for (const selection of [{ anchor: start, head: end }, { anchor: end, head: start }]) {
    const state = EditorState.create({ doc, extensions, selection });
    const { from, to } = headingClipboardSelection(state).main;
    expect(state.sliceDoc(from, to)).toBe("### Title\n\nBody\n");
    expect(state.update({ changes: { from, to } }).state.doc.toString()).toBe("Before\n\nNext");
  }
});

test("only complete preview headings carry their prefix on copy and cut", () => {
  function selected(doc: string, anchor: number, head: number, source = false) {
    const state = EditorState.create({
      doc,
      extensions: extensionsForFile("draft.md", source),
      selection: { anchor, head },
    });
    const { from, to } = headingClipboardSelection(state).main;
    return state.sliceDoc(from, to);
  }
  expect(selected("# Title", 2, 7)).toBe("# Title");
  expect(selected("# Title", 2, 5)).toBe("Tit");
  expect(selected("# Title", 3, 7)).toBe("itle");
  expect(selected("# Title", 2, 7, true)).toBe("Title");
  expect(selected("```\n# Title\n```", 6, 11)).toBe("Title");
});

test("copy includes heading markers without moving the selection in a read-only preview", () => {
  const state = EditorState.create({
    doc: "## Title",
    extensions: [extensions, EditorState.readOnly.of(true)],
    selection: { anchor: 8, head: 3 },
  });
  const { from, to } = headingClipboardSelection(state).main;
  expect(state.sliceDoc(from, to)).toBe("## Title");
  expect(state.selection.main.head).toBe(3);
});
