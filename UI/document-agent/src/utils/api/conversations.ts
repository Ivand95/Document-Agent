import { bearer, http } from "../axios";

/** A saved chat conversation (app/api/conversations.py): never its content */
export interface SavedConversation {
  id: string;
  agent: "documents" | "audio" | "reports";
  title: string;
  created_at: string;
  last_used_at: string;
  /** When it is deleted if it isn't used again */
  delete_at: string;
  messages: number;
  attachments: number;
  state: "awake" | "sleeping";
}

export const listConversations = (token: string, agent?: SavedConversation["agent"], signal?: AbortSignal) =>
  http.get<{ conversations: SavedConversation[]; limit_per_agent: number; saved: boolean }>("/chat/conversations", {
    ...bearer(token),
    params: agent ? { agent } : undefined,
    signal,
  });

/** Deletes it with its attachments; a socket open on it is closed (4002) */
export const deleteConversation = (token: string, id: string) => http.delete(`/chat/conversations/${id}`, bearer(token));
