import { expect, test } from "bun:test";
import { EditorState } from "@codemirror/state";
import { history, undo, undoDepth } from "@codemirror/commands";
import { extensionsForFile } from "../src/editor/codeMode";
import { commands, format, selectionFormats } from "../src/editor/formatting";
import { livePreviewPlugin } from "../src/editor/livePreview";

function prose(doc: string, anchor = 0, head = doc.length) {
  return EditorState.create({
    doc,
    selection: { anchor, head },
    extensions: [extensionsForFile("test.md"), history()],
  });
}
function apply(state: EditorState, id: string, url?: string) {
  return state.update(format(state, id, url)!).state;
}
function type(state: EditorState, value: string) {
  for (const char of value)
    state = state.update({ ...state.replaceSelection(char), userEvent: "input.type" }).state;
  return state;
}

test("inline styles stack, toggle and undo independently with a backwards selection", () => {
  const bold = apply(prose("Hello world", 5, 0), "bold");
  const both = apply(bold, "italic");
  expect(both.doc.toString()).toBe("***Hello*** world");
  expect(both.selection.main.head).toBe(3);
  expect(apply(both, "bold").doc.toString()).toBe("*Hello* world");
  expect(apply(both, "clear").doc.toString()).toBe("Hello world");
  expect(undoDepth(both)).toBe(2);
  undo({ state: both, dispatch: (tr) => expect(tr.state.doc.eq(bold.doc)).toBe(true) });
});

test("typing mode is inert until input, then exits after the closing delimiter", () => {
  const pending = apply(prose(""), "bold");
  expect(pending.doc.length).toBe(0);
  expect(type(apply(pending, "bold"), "normal").doc.toString()).toBe("normal");
  for (const word of ["two words", "two words "]) {
    const off = apply(type(pending, word), "bold");
    expect(type(off, "!").doc.toString()).toBe("**two words**" + word.slice(9) + "!");
  }
});

test("all inline commands hide markup on selection and toggle off cleanly", () => {
  for (const id of ["italic", "bold", "underline", "strike", "code", "highlight", "sup", "sub"]) {
    const state = apply(prose("Hello"), id);
    const active = selectionFormats(state).active.find((s) => s.id === id)!;
    expect(state.sliceDoc(active.start, active.end)).toBe("Hello");
    let hidden = 0;
    state.field(livePreviewPlugin).decorations.between(0, state.doc.length, (_, __, d) => {
      if (!d.spec.class && !d.spec.widget) hidden++;
    });
    expect(hidden).toBe(2);
    expect(apply(state, id).doc.toString()).toBe("Hello");
  }
});

test("selected lines toggle independently without formatting blank lines or list markers", () => {
  const text = "first\n\n- second\n- third";
  const bold = apply(prose(text), "bold");
  expect(bold.doc.toString()).toBe("**first**\n\n- **second**\n- **third**");
  expect(apply(bold, "bold").doc.toString()).toBe(text);
});

test("block commands affect whole lines, convert styles and undo as one operation", () => {
  const original = prose("First\nSecond\nThird", 2, 13);
  for (const [id, expected] of [
    ["quote", "> First\n> Second"],
    ["number", "1. First\n2. Second"],
    ["task", "- [ ] First\n- [ ] Second"],
    ["bullet", "- First\n- Second"],
    ["h2", "## First\n## Second"],
    ["fence", "```\nFirst\nSecond\n```"],
  ]) {
    const changed = apply(original, id);
    expect(changed.doc.toString()).toBe(expected + "\nThird");
    expect(undoDepth(changed)).toBe(1);
    expect(apply(changed, id).doc.toString()).toBe(original.doc.toString());
  }
  expect(apply(apply(original, "quote"), "h3").doc.toString()).toBe("### First\n### Second\nThird");
});

test("links can be inserted, changed and removed without losing the label", () => {
  const linked = apply(prose("Writer"), "link", "https://example.org/a b");
  expect(linked.doc.toString()).toBe("[Writer](https://example.org/a%20b)");
  const changed = apply(linked, "link", "/page");
  expect(changed.doc.toString()).toBe("[Writer](/page)");
  expect(apply(changed, "link", "").doc.toString()).toBe("Writer");
});

test("the shared menu has unique shortcuts and command ids", () => {
  const keys = commands.map((c) => c.shortcut).filter(Boolean);
  expect(new Set(keys).size).toBe(keys.length);
  expect(new Set(commands.map((c) => c.id)).size).toBe(commands.length);
});

test("removing bold from one word preserves both neighbours", () => {
  const result = apply(prose("**one two three**", 6, 9), "bold");
  expect(result.doc.toString()).toBe("**one** two **three**");
  expect(result.sliceDoc(result.selection.main.from, result.selection.main.to)).toBe("two");
});

test("clearing inline code preserves literal HTML inside it", () => {
  expect(apply(prose("`<u>example</u>`"), "clear").doc.toString()).toBe("<u>example</u>");
});
