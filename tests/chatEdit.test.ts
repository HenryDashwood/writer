import { expect, test } from "bun:test";
import { planChatEdit } from "../src/chatEdit";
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
