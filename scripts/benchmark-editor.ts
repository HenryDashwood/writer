// Run with bun scripts/benchmark-editor.ts. Measures state updates, excluding DOM and React.
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { extensionsForFile } from "../src/editor/codeMode";
import { diffOverlayField } from "../src/editor/diffExtension";
import { wordCountField } from "../src/editor/wordCount";

const paragraph = "A writer revises the opening paragraph before moving to the next section. ".repeat(3);
const formatted = "With **emphasis**, `code`, $x+y$ and [a link](https://example.org).";
for (const markup of ["", formatted]) {
  const doc = Array.from({ length: 500 }, (_, i) => paragraph + (i % 2 ? markup : "")).join("\n\n");
  console.log(markup ? "Mixed Markdown" : "Plain prose", doc.length, "characters");
  const actions = ["cursor", "typing", "idle"];
  if (markup) actions.push("cross emphasis");
  for (const action of actions) {
    let state = EditorState.create({
      doc,
      extensions: [extensionsForFile("draft.md"), diffOverlayField, wordCountField],
    });
    if (!ensureSyntaxTree(state, doc.length, 2000)) throw Error("Incomplete parse");
    state = state.update({ selection: { anchor: 1 } }).state;
    const emphasis = doc.indexOf("**");
    const times: number[] = [];
    let count = 0;
    for (let i = 0; i < 110; i++) {
      const start = performance.now();
      if (action === "typing") {
        state = state.update({ changes: { from: 10 + i, insert: "a" }, selection: { anchor: 11 + i } }).state;
        const text = state.doc.toString();
        count = state.field(wordCountField);
        if (!text.length) throw Error("Empty document");
      } else if (action === "idle") {
        state = state.update({}).state;
      } else {
        const anchor = action === "cursor" ? 10 + i : emphasis - (i % 2);
        state = state.update({ selection: { anchor } }).state;
      }
      if (i >= 10) times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    console.log(action, "median / p95 (ms)", times[50].toFixed(3), times[95].toFixed(3), count || "");
  }
}
