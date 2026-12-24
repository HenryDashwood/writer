import { expect, test } from "bun:test";
import { editorText, reconcileText } from "../src/diskChanges";

test("focus and watcher checks ignore unchanged disk text even during review", () => {
  const baseline = editorText("a\r\nb\r\n");
  expect(baseline).toBe("a\nb\n");
  for (const review of [false, true]) {
    expect(reconcileText(baseline, "draft", baseline, review)).toBe("local");
    expect(reconcileText(baseline, baseline, baseline, review)).toBe("synced");
  }
});

test("undoing all edits allows an external update unless review is pending", () => {
  expect(reconcileText("old", "old", "new", false)).toBe("reload");
  expect(reconcileText("old", "old", "new", true)).toBe("conflict");
});

test("converging edits sync and diverging edits require a decision", () => {
  expect(reconcileText("old", "draft", "draft", false)).toBe("synced");
  expect(reconcileText("old", "draft", "new", false)).toBe("conflict");
});
