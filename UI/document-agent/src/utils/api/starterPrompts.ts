import { bearer, http } from "../axios";

/** Per agent the user may use (app/api/me.py): the active prompt version's questions for everyone plus their roles' */
export type StarterPrompts = Partial<Record<"documents" | "reports" | "audio", string[]>>;

export const getStarterPrompts = (token: string, signal?: AbortSignal) =>
  http.get<{ starter_prompts: StarterPrompts }>("/me/starter-prompts", { ...bearer(token), signal });
