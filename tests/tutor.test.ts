import { expect, test } from "bun:test";
import { activeTutor } from "../src/tutor";
import type { ChatThreadItem, Skill } from "../src/types";

const tutor: Skill = {
  slug: "socratic", name: "Socratic Tutor", source: "app", runner: "llm",
  allow_edits: false, description: "", instructions: "", default_prompt: "",
  path: "", order: 6,
};
const start: ChatThreadItem = {
  id: "1", role: "user", content: "Teach me probability", skillSlug: "socratic",
};

test("tutoring follows the latest visible user turn in this thread", () => {
  const reply: ChatThreadItem = { id: "2", role: "assistant", content: "Why?" };
  const next = { ...start, id: "3", skillSlug: "proofread" };
  expect(activeTutor([start, reply], [tutor])).toBe(tutor);
  expect(activeTutor([start, reply, next], [tutor])).toBeNull();
  expect(activeTutor([start, { ...next, hidden: true }], [tutor])).toBe(tutor);
  expect(activeTutor([], [tutor])).toBeNull();
});

test("custom workspace skills and editable skills stay single-turn", () => {
  expect(activeTutor([start], [{ ...tutor, source: "workspace" }])).toBeNull();
  expect(activeTutor([start], [{ ...tutor, allow_edits: true }])).toBeNull();
});
