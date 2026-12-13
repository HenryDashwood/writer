import { StateField, type Text } from "@codemirror/state";

// A word starts at a non-whitespace character preceded by whitespace or
// the start of the document. An edit can also change the next character's
// status, so include it and use the previous character as context.
function wordStarts(doc: Text, from: number, to: number): number {
  const text = doc.sliceString(Math.max(0, from - 1), Math.min(doc.length, to + 1));
  let count = 0;
  let inWord = from > 0 && /\S/.test(text[0]);
  for (let i = from > 0 ? 1 : 0; i < text.length; i++) {
    const word = /\S/.test(text[i]);
    if (word && !inWord) count++;
    inWord = word;
  }
  return count;
}

export const wordCountField = StateField.define<number>({
  create: ({ doc }) => wordStarts(doc, 0, doc.length),
  update(count, tr) {
    tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
      count -= wordStarts(tr.startState.doc, fromA, toA);
      count += wordStarts(tr.newDoc, fromB, toB);
    });
    return count;
  },
});
