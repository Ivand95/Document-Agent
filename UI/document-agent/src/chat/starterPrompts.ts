import type { StarterPrompts } from "../utils/api/starterPrompts";
import type { ChatAgentKey } from "./agentFeatures";

export const MAX_STARTERS = 6;

/** Where each chat agent's questions come from (the assistant answers documents and reports) */
const SOURCES: Record<ChatAgentKey, (keyof StarterPrompts)[]> = {
  assistant: ["documents", "reports"],
  audio: ["audio"],
};

export const starterPromptsFor = (agent: ChatAgentKey, data: StarterPrompts): string[] => {
  const out: string[] = [];
  for (const source of SOURCES[agent]) {
    for (const raw of data[source] ?? []) {
      const text = raw.trim();
      if (text && !out.includes(text)) out.push(text);
    }
  }
  return out.slice(0, MAX_STARTERS);
};

/** The welcome screen's buttons: the fixed ones until the server's list is here (or if it failed) */
export const welcomeSuggestions = (agent: ChatAgentKey, data: StarterPrompts | null, fallback: string[]): string[] =>
  data === null ? fallback : starterPromptsFor(agent, data);
