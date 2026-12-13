import type { ChatThreadItem, Skill } from "./types";

// Only continue the read-only tutor. Other slash commands are single-turn.
export function activeTutor(messages: ChatThreadItem[], skills: Skill[]) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role !== "user" || message.hidden) continue;
    if (message.skillSlug !== "socratic") return null;
    return skills.find(
      (skill) =>
        skill.slug === "socratic" &&
        skill.source === "app" &&
        skill.runner === "llm" &&
        !skill.allow_edits &&
        skill.name === "Socratic Tutor",
    ) ?? null;
  }
  return null;
}
