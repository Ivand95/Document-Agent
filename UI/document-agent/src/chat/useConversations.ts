// src/chat/useConversations.ts
import { useCallback, useEffect, useRef, useState } from "react";
import { deleteConversation, listConversations, type SavedConversation } from "../utils/api/conversations";
import { apiErrorMessage } from "../utils/apiError";
import type { ApiAgentId } from "./chatTypes";

export interface ConversationList {
  agent: ApiAgentId;
  conversations: SavedConversation[];
  limit: number;
  /** false: the backend doesn't save conversations (no CAPABILITY_SECRET_KEY) */
  saved: boolean;
}

const toList = (
  agent: ApiAgentId,
  body: { conversations: SavedConversation[]; limit_per_agent: number; saved: boolean },
): ConversationList => ({ agent, conversations: body.conversations, limit: body.limit_per_agent, saved: body.saved });

/** The user's saved conversations with this agent. data and error are null while another agent's are shown. */
export const useConversations = (token: string, agent: ApiAgentId) => {
  const [data, setData] = useState<ConversationList | null>(null);
  const [error, setError] = useState<{ agent: ApiAgentId; message: string } | null>(null);
  // Only the latest request may set the state (an older one can answer later)
  const latest = useRef(0);

  /** Loads the list; resolves with it (null when it failed, the error is kept) */
  const fetchList = useCallback(
    async (signal?: AbortSignal): Promise<SavedConversation[] | null> => {
      const request = ++latest.current;
      try {
        const { data: body } = await listConversations(token, agent, signal);
        if (request === latest.current) {
          setData(toList(agent, body));
          setError(null);
        }
        return body.conversations;
      } catch (e) {
        if (!signal?.aborted && request === latest.current) setError({ agent, message: apiErrorMessage(e) });
        return null;
      }
    },
    [token, agent],
  );

  useEffect(() => {
    const controller = new AbortController();
    const request = ++latest.current;
    listConversations(token, agent, controller.signal)
      .then(({ data: body }) => {
        if (request === latest.current) {
          setData(toList(agent, body));
          setError(null);
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted && request === latest.current) setError({ agent, message: apiErrorMessage(e) });
      });
    return () => controller.abort();
  }, [token, agent]);

  const reload = useCallback(() => fetchList(), [fetchList]);

  /** Deletes it (rejects only if the delete fails) and resolves with the updated list (null if that reload failed) */
  const remove = useCallback(
    async (id: string) => {
      await deleteConversation(token, id);
      return fetchList();
    },
    [token, fetchList],
  );

  return {
    data: data?.agent === agent ? data : null,
    error: error?.agent === agent ? error.message : null,
    reload,
    remove,
  };
};
