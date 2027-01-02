import { expect, test } from "bun:test";
import { chatPrompt, planChatEdit } from "../src/chatEdit";
import type { ChatThreadItem, Skill } from "../src/types";

const first: ChatThreadItem = { id: "1", role: "user", content: "First" };
const reply: ChatThreadItem = { id: "2", role: "assistant", content: "Reply" };
const last: ChatThreadItem = {
  id: "3", role: "user", content: "Last", mode: "custom", pinned: true,
};
const messages = [first, reply, last, { ...reply, id: "4" }];

test("resending the last prompt keeps only earlier turns as history", () => {
  expect(planChatEdit(messages, last.id, [])).toMatchObject({
    action: "resend", history: [first, reply], message: last, fork: false,
  });
});

test("editing an earlier prompt starts a separate thread without later context", () => {
  expect(planChatEdit(messages, first.id, [])).toMatchObject({
    action: "resend", history: [], fork: true,
  });
  expect(messages).toHaveLength(4);
});

test("assistant and hidden messages stay local", () => {
  expect(planChatEdit(messages, reply.id, [])?.action).toBe("save");
  expect(planChatEdit([{ ...first, hidden: true }], first.id, [])?.action).toBe("save");
  expect(planChatEdit(messages, "missing", [])).toBeNull();
});

test("resends retain the original skill and never silently drop it", () => {
  const skill: Skill = {
    slug: "tighten", name: "Tighten", source: "app", runner: "llm",
    allow_edits: true, description: "", instructions: "", default_prompt: "",
    path: "", order: 1,
  };
  const thread = [{ ...first, skillSlug: skill.slug }];
  expect(planChatEdit(thread, first.id, [skill])).toMatchObject({ action: "resend", skill });
  expect(planChatEdit(thread, first.id, [])?.action).toBe("unavailable");
  expect(planChatEdit(thread, first.id, [{ ...skill, runner: "pangram" }])?.action).toBe("save");
});

test("quotes keep multiline excerpts distinct from the editable question on resend", () => {
  const question = { ...last, content: "How do these fit?", quotes: [
    { messageId: reply.id, text: "First\n\nSecond" },
    { messageId: "4", text: "Use `xyz`." },
  ] };
  const edit = planChatEdit([first, reply, messages[3], question], question.id, []);
  if (edit?.action !== "resend") throw Error("Expected a resend");
  expect(edit.message.content).toBe(question.content);
  expect(chatPrompt(edit.message, new Set(["2", "4"]))).toBe(
    "Replying to the assistant:\n\n> First\n> \n> Second\n\n> Use `xyz`.\n\nHow do these fit?",
  );
});

test("hidden or missing sources stay out of quoted follow-ups", () => {
  const question = { ...last, quotes: [
    { messageId: "2", text: "Private" }, { messageId: "4", text: "Visible" },
  ] };
  expect(chatPrompt(question, new Set(["4"]))).toBe("Replying to the assistant:\n\n> Visible\n\nLast");
  expect(chatPrompt(question, new Set())).toBe(last.content);
  expect(chatPrompt(first, new Set())).toBe(first.content);
});
