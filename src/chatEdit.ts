import type { ChatThreadItem, Skill } from "./types";

export function planChatEdit(messages: ChatThreadItem[], id: string, skills: Skill[]) {
  const index = messages.findIndex((message) => message.id === id);
  const message = messages[index];
  if (!message) return null;
  const skill = skills.find((item) => item.slug === message.skillSlug);
  if (message.role === "assistant" || message.hidden || skill?.runner === "pangram") {
    return { action: "save" } as const;
  }
  if (message.skillSlug && !skill) {
    return { action: "unavailable" } as const;
  }
  return {
    action: "resend" as const,
    message,
    skill,
    history: messages.slice(0, index),
    fork: messages.slice(index + 1).some((item) => item.role === "user"),
  };
}
