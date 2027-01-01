import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { RejectedEdits } from "../src/components/RejectedEdits";

test("an unanchored suggestion shows the reason and copyable raw Markdown", () => {
  const html = renderToStaticMarkup(<RejectedEdits edits={[{
    id: "e1", reason: { code: "anchor_not_found" },
    original: "Try `abc`.", replacement: "Try `xyz`.\nThen `ijk`.",
  }]} />);
  expect(html).toContain("1 suggested edit couldn’t be placed inline");
  expect(html).toContain("Couldn’t find the original text");
  expect(html).toContain("Try `abc`.");
  expect(html).toContain("Try `xyz`.\nThen `ijk`.");
  expect(html).toContain("Copy suggestion");
});

test("protected deletions show the literal tag and deletion intent", () => {
  const html = renderToStaticMarkup(<RejectedEdits edits={[{
    id: "e1", reason: { code: "touches_protected_span", span_kind: "jsx_tag" },
    original: "<Chart />", replacement: "",
  }]} />);
  expect(html).toContain("protected jsx tag");
  expect(html).toContain("&lt;Chart /&gt;");
  expect(html).toContain("Delete the original text");
  expect(html).not.toContain("Copy suggestion");
  expect(renderToStaticMarkup(<RejectedEdits edits={[]} />)).toBe("");
});
