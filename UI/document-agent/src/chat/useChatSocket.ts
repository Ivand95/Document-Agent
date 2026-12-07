// src/chat/useChatSocket.ts
import { useCallback, useEffect, useRef, useState } from "react";
import type { Attachment } from "../utils/api/attachments";
import type { SavedConversation } from "../utils/api/conversations";
import { authFrame, historyToMessages, mcpToggleFrame, mcpsFrame, messageFrame, parseFrame } from "./chatProtocol";
import { textContent, type AgentDef, type McpToggle, type Message, type ProgressStep, type ReportExtras } from "./chatTypes";
import { TAKEN_OVER, closeCode, refusalFor } from "./conversationChoice";
import { socketClosedNotice, type WsStatus } from "./socketStatus";

/** Which conversation to connect to. A new seq always opens a new socket (null conversationId: a new one). */
export interface ChatTarget {
  seq: number;
  conversationId: string | null;
}

/** A refusal the chat shows as a panel instead of the messages */
export interface Refusal {
  /** retry: the server can't reach its conversation store; reconnect: the connection was lost or refused */
  action: "limit" | "unavailable" | "taken_over" | "retry" | "reconnect";
  content: string;
  /** conversation_limit only: the user's saved conversations with this agent */
  conversations: SavedConversation[];
}

export interface SocketHandlers {
  /** The server opened the conversation (new or reconnected); hasHistory: it already had messages */
  onReady: (conversationId: string, hasHistory: boolean) => void;
  /** An answer arrived (the conversation is saved now); withFile: it brought a generated report file */
  onAnswer: (conversationId: string | null, withFile: boolean) => void;
  /** The conversation is gone (not found or deleted): the chat opens another one */
  onLost: (code: string, lostId: string | null) => void;
  /** An error frame that leaves the conversation open (e.g. an expired attachment, a failed answer) */
  onMessageError: () => void;
}

interface SocketState {
  seq: number;
  status: WsStatus;
  messages: Message[];
  thinking: boolean;
  conversationId: string | null;
  warnings: string[];
  refusal: Refusal | null;
  attachments: Attachment[];
  /** Assistant (report turns): the steps of the answer being prepared (emptied by the answer, an error or a new question) */
  progress: ProgressStep[];
  /** Assistant (report turns): the conversation's MCP servers; null until the server answered */
  mcps: McpToggle[] | null;
  /** The MCP server whose switch is waiting for the server's answer */
  pendingMcp: string | null;
  /** The last request for the MCP list failed (the chat offers to retry) */
  mcpsError: boolean;
}

const fresh = (seq: number): SocketState => ({
  seq,
  status: "connecting",
  messages: [],
  thinking: false,
  conversationId: null,
  warnings: [],
  refusal: null,
  attachments: [],
  progress: [],
  mcps: null,
  pendingMcp: null,
  mcpsError: false,
});

/** The chat socket for one conversation. target null: don't connect (waiting for the list). */
export const useChatSocket = (
  agent: AgentDef,
  token: string,
  target: ChatTarget | null,
  handlers: SocketHandlers,
  options: { requestTools: boolean },
) => {
  const seq = target?.seq ?? -1;
  const conversationId = target?.conversationId ?? null;
  const connect = target !== null;
  const [state, setState] = useState<SocketState>(() => fresh(seq));
  // A new target starts clean, adjusted during render so the old conversation never shows
  let current = state;
  if (state.seq !== seq) {
    current = fresh(seq);
    setState(current);
  }

  const wsRef = useRef<WebSocket | null>(null);
  // Whether the last thing on the socket was an error frame: it explains the close that follows.
  // A question sent afterwards clears it (the server keeps the socket open after some errors).
  const explainedRef = useRef(false);
  // A question is waiting for its answer (or its error) on the current socket
  const awaitingRef = useRef(false);
  // The MCP server whose switch was sent and not yet confirmed (an error then means it was refused)
  const mcpPendingRef = useRef<string | null>(null);
  // A request for the MCP list was sent and not yet answered (a code-less error then means it failed)
  const mcpListRef = useRef(false);
  const tokenRef = useRef(token);
  const handlersRef = useRef(handlers);
  // Read on «ready»: a change in permissions never reconnects
  const toolsRef = useRef(options.requestTools);
  useEffect(() => {
    handlersRef.current = handlers;
    toolsRef.current = options.requestTools;
  });

  useEffect(() => {
    if (!connect) return;
    const ws = agent.connect();
    wsRef.current = ws;
    explainedRef.current = false;
    awaitingRef.current = false;
    mcpPendingRef.current = null;
    mcpListRef.current = false;
    // Frames of a replaced socket never touch the new conversation's state
    const update = (change: (s: SocketState) => SocketState) =>
      setState((s) => (s.seq === seq ? change(s) : s));
    const addAssistant = (content: Message["content"], report?: ReportExtras | null, models?: string[]) =>
      update((s) => ({
        ...s,
        thinking: false,
        progress: [],
        messages: [
          ...s.messages,
          {
            id: crypto.randomUUID(),
            role: "assistant",
            content,
            timestamp: new Date(),
            ...(report ? { report } : {}),
            ...(models?.length ? { models } : {}),
          },
        ],
      }));
    const requestMcps = () => {
      mcpListRef.current = true;
      ws.send(mcpsFrame());
    };
    const refuse = (refusal: Refusal) => update((s) => ({ ...s, thinking: false, refusal }));

    let ready = false;
    // Set once the chat was told the conversation is gone (never report it twice for one socket)
    let lost = false;
    let openId = conversationId;
    const loseIt = (code: string) => {
      if (lost) return;
      lost = true;
      handlersRef.current.onLost(code, openId);
    };

    ws.onopen = () => ws.send(authFrame(tokenRef.current, conversationId));
    ws.onerror = (error: Event) => console.error("WebSocket error", error);
    ws.onmessage = (event: MessageEvent) => {
      const frame = parseFrame(String(event.data));
      if (!frame) return;
      explainedRef.current = frame.kind === "error";
      if (frame.kind === "ready") {
        ready = true;
        openId = frame.conversationId ?? openId;
        update((s) => ({
          ...s,
          status: "online",
          conversationId: frame.conversationId,
          messages: historyToMessages(frame.history),
          warnings: frame.warnings,
          attachments: frame.attachments,
        }));
        // The assistant's tools (report turns): their state is kept with the conversation
        if (toolsRef.current) requestMcps();
        if (frame.conversationId) handlersRef.current.onReady(frame.conversationId, frame.history.length > 0);
        return;
      }
      if (frame.kind === "answer") {
        awaitingRef.current = false;
        addAssistant(frame.content, frame.report, frame.models);
        if (frame.attachments) {
          const files = frame.attachments;
          update((s) => ({ ...s, attachments: files }));
        }
        handlersRef.current.onAnswer(frame.conversationId, !!frame.report?.file);
        return;
      }
      if (frame.kind === "progress") {
        const step = { stage: frame.stage, content: frame.content };
        update((s) => ({ ...s, progress: [...s.progress, step] }));
        return;
      }
      if (frame.kind === "mcps") {
        mcpPendingRef.current = null;
        mcpListRef.current = false;
        const mcps = frame.mcps;
        update((s) => ({ ...s, mcps, pendingMcp: null, mcpsError: false }));
        return;
      }
      if (frame.kind !== "error") return;
      const action = refusalFor(frame.code);
      if (action === "message") {
        // The server answers frames in order and a list request always goes out before any question (retry
        // and switches are disabled while one runs): with no switch pending, this error is the list's.
        // It shows in the tools menu, never as a chat message, and a question still waiting keeps waiting.
        if (mcpListRef.current && mcpPendingRef.current === null) {
          mcpListRef.current = false;
          update((s) => ({ ...s, mcpsError: true }));
          return;
        }
        awaitingRef.current = false;
        addAssistant(textContent(frame.content));
        handlersRef.current.onMessageError();
        // A refused switch: ask for the real state again
        if (mcpPendingRef.current !== null) {
          mcpPendingRef.current = null;
          update((s) => ({ ...s, pendingMcp: null }));
          requestMcps();
        }
      }
      else if (action === "fallback") loseIt(frame.code as string);
      else refuse({ action, content: frame.content, conversations: frame.conversations });
    };
    ws.onclose = (event: CloseEvent) => {
      update((s) => ({ ...s, status: "closed", thinking: false }));
      // Closed before the answer: the question failed (its files can go with the next one)
      if (awaitingRef.current) {
        awaitingRef.current = false;
        handlersRef.current.onMessageError();
      }
      if (lost) return;
      // An error frame explains only the close the server makes right after it (1008 refusal, 1011 failure):
      // after an error that left the socket open, a later network drop still needs «Reconectar»
      const explained = explainedRef.current && (event.code === 1008 || event.code === 1011);
      const code = closeCode(event.code);
      if (code === "conversation_deleted") return loseIt(code);
      if (code === "conversation_taken_over") return refuse({ action: "taken_over", content: TAKEN_OVER, conversations: [] });
      const notice = socketClosedNotice({ ready, explained, code: event.code });
      if (notice) refuse({ action: "reconnect", content: notice, conversations: [] });
    };

    return () => {
      ws.onopen = null;
      ws.onclose = null;
      ws.onerror = null;
      ws.onmessage = null;
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close();
      if (wsRef.current === ws) wsRef.current = null;
    };
  }, [agent, seq, conversationId, connect]);

  // A renewed token reaches the open socket without reconnecting
  useEffect(() => {
    tokenRef.current = token;
    const ws = wsRef.current;
    if (ws?.readyState === WebSocket.OPEN) ws.send(authFrame(token));
  }, [token]);

  /** Sends a question (with the ids of newly attached files); false when the socket isn't open */
  const send = useCallback(
    (text: string, attachmentIds: string[] = []) => {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return false;
      ws.send(messageFrame(text, attachmentIds));
      explainedRef.current = false;
      awaitingRef.current = true;
      setState((s) =>
        s.seq === seq
          ? {
              ...s,
              thinking: true,
              progress: [],
              messages: [...s.messages, { id: crypto.randomUUID(), role: "user", content: textContent(text), timestamp: new Date() }],
            }
          : s,
      );
      return true;
    },
    [seq],
  );

  /** The user removed a file from the conversation (DELETE succeeded) */
  const forgetAttachment = useCallback(
    (id: string) => setState((s) => (s.seq === seq ? { ...s, attachments: s.attachments.filter((a) => a.id !== id) } : s)),
    [seq],
  );

  /** Switches an MCP server for this conversation; false when the socket isn't open */
  const toggleMcp = useCallback(
    (key: string, enabled: boolean) => {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return false;
      ws.send(mcpToggleFrame(key, enabled));
      mcpPendingRef.current = key;
      setState((s) => (s.seq === seq ? { ...s, pendingMcp: key } : s));
      return true;
    },
    [seq],
  );

  /** Asks for the MCP list again (after it failed); false when the socket isn't open */
  const reloadMcps = useCallback(() => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    mcpListRef.current = true;
    ws.send(mcpsFrame());
    setState((s) => (s.seq === seq ? { ...s, mcpsError: false } : s));
    return true;
  }, [seq]);

  // Permissions that load after the ready frame: ask for the tools then
  const needsTools = options.requestTools && current.status === "online" && current.mcps === null && !current.mcpsError;
  useEffect(() => {
    const ws = wsRef.current;
    if (!needsTools || mcpListRef.current || !ws || ws.readyState !== WebSocket.OPEN) return;
    mcpListRef.current = true;
    ws.send(mcpsFrame());
  }, [needsTools]);

  return { ...current, send, forgetAttachment, toggleMcp, reloadMcps };
};
