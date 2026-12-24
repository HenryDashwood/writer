// CodeMirror represents each line break as a single LF in getContent().
export function editorText(content: string) {
  return content.includes("\r") ? content.replace(/\r\n?/g, "\n") : content;
}

export function reconcileText(
  baseline: string,
  buffer: string,
  disk: string,
  hasReview: boolean,
) {
  if (disk === buffer) return "synced";
  if (disk === baseline) return "local";
  if (buffer === baseline && !hasReview) return "reload";
  return "conflict";
}
