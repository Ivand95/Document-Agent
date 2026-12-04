// src/chat/conversationChoice.ts
import type { SavedConversation } from "../utils/api/conversations";
import type { ApiAgentId } from "./chatTypes";

/** What the chat does with a refusal code (spec «Errores») */
export type RefusalAction = "limit" | "fallback" | "unavailable" | "taken_over" | "retry" | "message";

const ACTIONS: Record<string, RefusalAction> = {
  conversation_limit: "limit",
  conversation_not_found: "fallback",
  conversation_deleted: "fallback",
  conversation_unavailable: "unavailable",
  conversation_taken_over: "taken_over",
  conversations_unavailable: "retry",
};

/** An unknown code (or none) is shown as the assistant's message, as before */
export const refusalFor = (code: string | null): RefusalAction =>
  code !== null && Object.hasOwn(ACTIONS, code) ? ACTIONS[code] : "message";

const CLOSE_CODES: Record<number, string> = {
  4001: "conversation_taken_over",
  4002: "conversation_deleted",
};

/** The refusal code behind one of the server's own close codes, or null */
export const closeCode = (code: number): string | null => CLOSE_CODES[code] ?? null;

/** Shown in the notice bar when the chat moves on to another conversation by itself */
export const FALLBACK_NOTICES: Record<string, string> = {
  conversation_not_found: "Esa conversación ya no existe.",
  conversation_deleted: "Esta conversación se eliminó.",
};

export const TAKEN_OVER = "Esta conversación se abrió en otra ventana.";

/** Which conversation to open: the tab's, else the most recent (needs the list), else a new one (null) */
export const initialTarget = (
  storedId: string | null,
  list: SavedConversation[] | undefined,
): { conversationId: string | null; waitForList: boolean } => {
  if (storedId) return { conversationId: storedId, waitForList: false };
  if (list === undefined) return { conversationId: null, waitForList: true };
  return { conversationId: list[0]?.id ?? null, waitForList: false };
};

/** After losing a conversation: the most recent other one, or null (a new one). The list is newest first. */
export const nextAfterLoss = (list: SavedConversation[], lostId: string | null): string | null =>
  list.find((c) => c.id !== lostId)?.id ?? null;

export const storageKey = (agent: ApiAgentId) => `chat.conversation.${agent}`;

/** The conversation this tab had with the agent (sessionStorage); null if none or storage is unavailable */
export const readStored = (storage: Pick<Storage, "getItem"> | null, agent: ApiAgentId): string | null => {
  try {
    return storage?.getItem(storageKey(agent)) || null;
  } catch {
    return null;
  }
};

export const writeStored = (
  storage: Pick<Storage, "setItem" | "removeItem"> | null,
  agent: ApiAgentId,
  id: string | null,
): void => {
  try {
    if (id) storage?.setItem(storageKey(agent), id);
    else storage?.removeItem(storageKey(agent));
  } catch {
    // Private mode or blocked storage: the tab just won't remember it
  }
};

/** window.sessionStorage, or null where reading it throws */
export const sessionStore = (): Storage | null => {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
};

const HOUR = 3_600_000;

/** Hours a conversation is kept after its last use (from the list), or null without rows */
export const retentionHours = (list: SavedConversation[]): number | null => {
  const first = list[0];
  if (!first) return null;
  return Math.round((Date.parse(first.delete_at) - Date.parse(first.last_used_at)) / HOUR);
};

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** "hoy 10:42", "ayer 09:05" or a short date */
export const formatWhen = (iso: string, now: Date = new Date()): string => {
  const date = new Date(iso);
  const time = date.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });
  if (sameDay(date, now)) return `hoy ${time}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(date, yesterday)) return `ayer ${time}`;
  return date.toLocaleDateString("es-ES", { day: "numeric", month: "short" });
};
