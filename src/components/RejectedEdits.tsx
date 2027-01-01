import { useState } from "react";
import { ShieldAlert } from "lucide-react";
import { copyTextToClipboard } from "../api";
import type { RejectedEdit } from "../types";

function formatRejection(edit: RejectedEdit): string {
  switch (edit.reason.code) {
    case "document_changed":
      return "The draft changed while the assistant was working";
    case "document_closed":
      return "The draft was no longer open in the editor";
    case "touches_protected_span":
      return `Skipped a change to protected ${edit.reason.span_kind.replace("_", " ")}`;
    case "anchor_not_found":
      return "Couldn’t find the original text";
    case "ambiguous_anchor":
      return "This passage appears more than once";
    case "overlaps_existing_hunk":
      return "Overlapped an earlier edit";
    case "outside_allowed_range":
      return "Outside selected range";
    case "no_op":
      return "Suggestion made no change";
    case "empty_anchor":
      return "No original text supplied";
  }
}

function Suggestion({ edit }: { edit: RejectedEdit }) {
  const [status, setStatus] = useState("");
  async function copy() {
    try {
      await copyTextToClipboard(edit.replacement);
      setStatus("Copied");
    } catch {
      setStatus("Copy failed. Select the text above to copy it manually.");
    }
  }
  return (
    <details>
      <summary>{formatRejection(edit)}</summary>
      {edit.original && <><strong>Original</strong><pre>{edit.original}</pre></>}
      <strong>Proposed change</strong>
      {edit.replacement ? (
        <>
          <pre>{edit.replacement}</pre>
          <button type="button" className="small-btn" onClick={copy}>Copy suggestion</button>
          <span role="status">{status}</span>
        </>
      ) : <p>Delete the original text.</p>}
    </details>
  );
}

export function RejectedEdits({ edits }: { edits: RejectedEdit[] }) {
  if (!edits.length) return null;
  return (
    <div className="rejected-box">
      <div className="rejected-title" role="status">
        <ShieldAlert size={13} />
        {edits.length} suggested {edits.length === 1 ? "edit" : "edits"} couldn’t be placed inline
      </div>
      {edits.map((edit, i) => <Suggestion key={i} edit={edit} />)}
    </div>
  );
}
