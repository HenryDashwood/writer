import { expect, test } from "bun:test";
import { insertNewlineContinueMarkup } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState, RangeSet } from "@codemirror/state";
import { extensionsForFile } from "../src/editor/codeMode";
import {
  diffOverlayField,
  focusHunkEffect,
  removeHunkEffect,
  setCommentsEffect,
  setHunksEffect,
} from "../src/editor/diffExtension";
import { headingClipboardSelection, livePreviewPlugin, mdxIslandConfigFacet } from "../src/editor/livePreview";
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

test("Enter shows the next bullet before typing, including nested bullets", () => {
  for (const doc of ["- First", "- Parent\n  - First"]) {
    let state = EditorState.create({ doc, extensions, selection: { anchor: doc.length } });
    const first = state.doc.lineAt(doc.length).from;
    function markerAt(from: number) {
      const iter = state.field(livePreviewPlugin).decorations.iter(from);
      while (iter.value && iter.from === from) {
        if (iter.value.spec.widget) return iter.value.spec.widget;
        iter.next();
      }
    }
    const bullet = markerAt(first);
    expect(bullet).toBeDefined();
    expect(insertNewlineContinueMarkup({ state, dispatch: tr => { state = tr.state; } })).toBe(true);
    const { from, to } = state.doc.lineAt(state.selection.main.head);
    expect(markerAt(from)).toEqual(bullet);
    state = state.update({ selection: { anchor: to - 1 } }).state;
    expect(markerAt(from)).toBeUndefined();
    state = state.update({ selection: { anchor: to } }).state;
    expect(markerAt(from)).toEqual(bullet);
  }
});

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

test("empty documents keep prose height while paragraph gaps stay compact", () => {
  function spacers(state: EditorState) {
    const positions: number[] = [];
    state.field(livePreviewPlugin).decorations.between(0, state.doc.length, (from, _, deco) => {
      if (deco.spec.class === "cm-md-blank-line") positions.push(from);
    });
    return positions;
  }

  const empty = EditorState.create({ doc: "", extensions });
  expect(spacers(empty)).toEqual([]);
  const prose = empty.update({ changes: { from: 0, insert: "A\n\nB" } }).state;
  expect(spacers(prose)).toEqual([2]);
  expect(spacers(prose.update({ changes: { from: 0, to: prose.doc.length } }).state)).toEqual([]);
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

test("layout-wrapper divs and sr-only tags fold cleanly without swallowing inner prose or islands", () => {
  const islandExtensions = [
    ...extensions,
    mdxIslandConfigFacet.of({
      enabled: true,
      baseUrl: "http://127.0.0.1:1234",
      filePath: "/tmp/page.mdx",
      theme: "dark",
      revision: 1,
    }),
  ];
  const doc = [
    '<div className="relative max-w-[1200px]!">',
    '<div className="absolute top-0 right-0">',
    "  <ThemePicker />",
    "</div>",
    "",
    '<h1 className="sr-only">Henry Dashwood</h1>',
    "",
    '<div className="flex">',
    "  <Image />",
    "</div>",
    "",
    "<HomeContents />",
    "",
    '<div className="max-w-3xl">',
    "",
    "## Work & projects",
    "",
    "Paragraph one.",
    "",
    "</div>",
    "",
    "</div>",
  ].join("\n");

  const prosePos = doc.indexOf("Paragraph one.");
  const state = EditorState.create({
    doc,
    selection: { anchor: prosePos },
    extensions: islandExtensions,
  });

  const decos = state.field(livePreviewPlugin).decorations;
  const widgetRanges: Array<{ from: number; to: number; block: boolean; name: string }> = [];
  const iter = decos.iter();
  while (iter.value) {
    const widget = iter.value.spec.widget;
    if (widget) {
      widgetRanges.push({
        from: iter.from,
        to: iter.to,
        block: Boolean(iter.value.spec.block),
        name: widget.constructor.name,
      });
    }
    iter.next();
  }

  // Outer layout div and inner max-w-3xl div should NOT become giant block islands;
  // instead ThemePicker div, flex div, and HomeContents should each be their own island.
  const islands = widgetRanges.filter((w) => w.name === "MdxIslandWidget");
  expect(islands.length).toBe(3);

  // Opening/closing layout divs and sr-only h1 should fold into JsxPillWidgets.
  const pills = widgetRanges.filter((w) => w.name === "JsxPillWidget");
  expect(pills.length).toBe(5);

  // Cached preview must still match fresh rendering when moving cursor across the doc.
  let moving = state;
  for (let i = 0; i <= doc.length; i += 7) {
    moving = moving.update({ selection: { anchor: i } }).state;
    const fresh = EditorState.create({
      doc,
      selection: { anchor: i },
      extensions: islandExtensions,
    });
    expect(
      RangeSet.eq(
        [moving.field(livePreviewPlugin).decorations],
        [fresh.field(livePreviewPlugin).decorations],
      ),
    ).toBe(true);
  }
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

test("opening a long draft renders quotes immediately and leaves fenced examples alone", () => {
  const intro = ("A paragraph of ordinary prose. ".repeat(10) + "\n\n").repeat(14);
  const example = "~~~\n> literal\n~~~\n\n";
  const quote = intro.length + example.length;
  const doc = intro + example + "> quoted\ncontinued\n\n" + intro.repeat(5);
  const state = EditorState.create({ doc, extensions });
  const lines: number[] = [];
  let hiddenPrefix = false;
  state.field(livePreviewPlugin).decorations.between(0, doc.length, (from, to, deco) => {
    if (deco.spec.class === "cm-md-quote") lines.push(from);
    if (from === quote && to === quote + 2) hiddenPrefix = true;
  });
  expect(lines).toEqual([quote, quote + "> quoted\n".length]);
  expect(hiddenPrefix).toBe(true);
});

test("inline code preserves list markers while fenced examples stay literal", () => {
  const doc = [
    "- Parent", "  - Compare `abc` with `abd`", "", "1. Read `ijk`", "",
    "- [ ] Check `xyz`", "", "~~~", "- literal", "~~~",
  ].join("\n");
  const state = EditorState.create({ doc, extensions, selection: { anchor: doc.length } });
  const listLines: number[] = [];
  const code: string[] = [];
  state.field(livePreviewPlugin).decorations.between(0, doc.length, (from, to, deco) => {
    if (deco.spec.class?.includes("cm-md-list-line")) listLines.push(state.doc.lineAt(from).number);
    if (deco.spec.class === "cm-md-code") code.push(state.sliceDoc(from, to));
  });
  expect(listLines).toEqual([1, 2, 4, 6]);
  expect(code).toEqual(["`abc`", "`abd`", "`ijk`", "`xyz`"]);
});

test("review reveals backtick deletions and restores preview when dismissed", () => {
  const doc = "Try `abc`.";
  const initial = EditorState.create({ doc, extensions });
  const review = initial.update({ effects: setHunksEffect.of([{
    id: "e1", kind: "clarity", original: "`abc`", replacement: "abc",
    byte_start: 4, byte_end: 9, utf16_start: 4, utf16_end: 9, rationale: "",
    tokens: [{ op: "delete", text: "`" }, { op: "equal", text: "abc" }, { op: "delete", text: "`" }],
  }]) }).state;
  function hiddenTicks(state: EditorState) {
    let count = 0;
    state.field(livePreviewPlugin).decorations.between(4, 9, (from, to) => {
      if (state.sliceDoc(from, to) === "`") count++;
    });
    return count;
  }
  expect(hiddenTicks(initial)).toBe(2);
  expect(hiddenTicks(review)).toBe(0);
  expect(hiddenTicks(review.update({ effects: removeHunkEffect.of("e1") }).state)).toBe(2);
});
