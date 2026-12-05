// src/chat/skillPrompt.ts
import type { MySkill } from "../utils/api/skills";

const START = "Usa el skill «";
const END = ") para ";
// Anchored on «name» (key): a name that contains ") para " can't cut the prefix short
const OLD = /^Usa el skill «[\s\S]*?» \([\w.-]+\) para /;

/** The text that asks the reports agent to use a skill. The planner picks skills by key, so it goes too.
 * Another skill's prefix at the start is replaced, so picking twice doesn't chain them. */
export const skillPrompt = (skill: Pick<MySkill, "key" | "name">, current: string): string => {
  const prefix = `${START}${skill.name}» (${skill.key}${END}`;
  const rest = current.replace(OLD, "").trimStart();
  return rest ? prefix + rest : prefix;
};

/** "XLSX · PDF", or "" without formats */
export const formatTags = (formats: readonly string[]): string => formats.map((f) => f.toUpperCase()).join(" · ");

/** The «Skills» row's description; null while the list isn't loaded */
export const skillsSummary = (list: readonly unknown[] | null): string | null => {
  if (list === null) return null;
  if (list.length === 0) return "Ninguno disponible";
  return list.length === 1 ? "1 disponible" : `${list.length} disponibles`;
};
