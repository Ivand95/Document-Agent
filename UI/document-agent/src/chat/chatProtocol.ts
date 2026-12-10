// src/chat/chatProtocol.ts
import type { Attachment } from "../utils/api/attachments";
import type { SavedConversation } from "../utils/api/conversations";
import { textContent, type DocumentMessageContent, type McpToggle, type Message, type MessageRole, type ReportExtras, type ReportFile, type WebSource } from "./chatTypes";

/** One entry of ready.history (app/conversations/manager.py history) */
export interface HistoryEntry {
  role: string;
  content: string;
}

export type ServerEvent =
  | { kind: "ready"; conversationId: string | null; history: HistoryEntry[]; warnings: string[]; attachments: Attachment[] }
  | { kind: "answer"; conversationId: string | null; content: Message["content"]; attachments: Attachment[] | null; report: ReportExtras | null; mode: string | null; models: string[] }
  | { kind: "error"; code: string | null; content: string; conversations: SavedConversation[] }
  | { kind: "progress"; stage: string; content: string }
  | { kind: "mcps"; mcps: McpToggle[] }
  | { kind: "other" };

/** First frame of a chat socket (the token never goes in the URL). With conversationId: reconnect to it. */
export const authFrame = (token: string, conversationId?: string | null) =>
  JSON.stringify(conversationId ? { type: "auth", token, conversation_id: conversationId } : { type: "auth", token });

const text = (value: unknown): string | null => (typeof value === "string" ? value : null);

const isEntry = (value: unknown): value is HistoryEntry =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as HistoryEntry).role === "string" &&
  typeof (value as HistoryEntry).content === "string";

const isAttachment = (value: unknown): value is Attachment =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as Attachment).id === "string" &&
  typeof (value as Attachment).filename === "string";

const attachmentsOf = (value: unknown): Attachment[] => (Array.isArray(value) ? value.filter(isAttachment) : []);

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];

const fileOf = (value: unknown): ReportFile | null => {
  if (typeof value !== "object" || value === null) return null;
  const f = value as Record<string, unknown>;
  if (typeof f.filename !== "string" || typeof f.url !== "string") return null;
  return {
    file_id: typeof f.file_id === "string" ? f.file_id : f.url,
    filename: f.filename,
    format: typeof f.format === "string" ? f.format : "",
    url: f.url,
  };
};

/** A report answer's extras; null for the other agents (their answers carry neither unverified nor sources) */
const reportOf = (frame: Record<string, unknown>): ReportExtras | null =>
  Array.isArray(frame.unverified) || Array.isArray(frame.sources)
    ? { unverified: strings(frame.unverified), file: fileOf(frame.file), format: text(frame.format), skill: text(frame.skill) }
    : null;

const mcpOf = (value: unknown): McpToggle | null => {
  if (typeof value !== "object" || value === null) return null;
  const m = value as Record<string, unknown>;
  if (typeof m.key !== "string" || typeof m.name !== "string") return null;
  return {
    key: m.key,
    name: m.name,
    description: typeof m.description === "string" ? m.description : "",
    enabled: m.enabled !== false,
  };
};

/** The answer's web pages, keeping only http(s) links: they are rendered as real links */
export const webSourcesOf = (value: unknown): WebSource[] => {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (typeof item !== "object" || item === null) return [];
    const { title, url } = item as Record<string, unknown>;
    if (typeof url !== "string") return [];
    try {
      const protocol = new URL(url).protocol;
      if (protocol !== "https:" && protocol !== "http:") return [];
    } catch {
      return [];
    }
    const cleanTitle = typeof title === "string" ? title.trim() : "";
    return [{ title: cleanTitle || url, url }];
  });
};

/** An answer's content, its web_sources (if any) cleaned */
const answerContent = (content: unknown): Message["content"] => {
  if (typeof content === "string") return textContent(content);
  const c = content as Message["content"];
  return typeof c === "object" && c !== null && "web_sources" in c
    ? ({ ...c, web_sources: webSourcesOf((c as { web_sources: unknown }).web_sources) } as DocumentMessageContent)
    : c;
};

/** A server frame as a typed event; null when it isn't a JSON object */
export const parseFrame = (raw: string): ServerEvent | null => {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null) return null;
  const frame = data as Record<string, unknown>;
  switch (frame.type) {
    case "ready":
      return {
        kind: "ready",
        conversationId: text(frame.conversation_id),
        history: Array.isArray(frame.history) ? frame.history.filter(isEntry) : [],
        warnings: Array.isArray(frame.warnings) ? frame.warnings.filter((w): w is string => typeof w === "string") : [],
        attachments: attachmentsOf(frame.attachments),
      };
    case "answer":
      return {
        kind: "answer",
        conversationId: text(frame.conversation_id),
        // A plain-text answer (e.g. from a non-document agent) is wrapped like the history's
        content: answerContent(frame.content),
        attachments: Array.isArray(frame.attachments) ? attachmentsOf(frame.attachments) : null,
        report: reportOf(frame),
        mode: text(frame.mode),
        models: strings(frame.models),
      };
    case "error":
      return {
        kind: "error",
        code: text(frame.code),
        content: String(frame.content ?? ""),
        conversations: Array.isArray(frame.conversations) ? (frame.conversations as SavedConversation[]) : [],
      };
    case "progress":
      return { kind: "progress", stage: text(frame.stage) ?? "", content: text(frame.content) ?? "" };
    case "mcps":
      return {
        kind: "mcps",
        mcps: Array.isArray(frame.mcps) ? frame.mcps.map(mcpOf).filter((m): m is McpToggle => m !== null) : [],
      };
    default:
      return { kind: "other" };
  }
};

/** A reopened conversation's history: plain text (the server keeps no references nor times).
 *  If entries ever carry web_sources (backend request pending), run them through webSourcesOf before rendering links. */
export const historyToMessages = (history: HistoryEntry[]): Message[] =>
  history
    .filter((entry) => entry.role === "user" || entry.role === "assistant")
    .map((entry) => ({
      id: crypto.randomUUID(),
      role: entry.role as MessageRole,
      content: textContent(entry.content),
      timestamp: null,
    }));

/** A question: plain text, or JSON naming the newly attached files (the conversation keeps the earlier ones) */
export const messageFrame = (text: string, attachmentIds: string[]): string =>
  attachmentIds.length ? JSON.stringify({ message: text, attachments: attachmentIds }) : text;

/** Asks for the conversation's MCP servers and their state */
export const mcpsFrame = () => JSON.stringify({ type: "mcps" });

/** Switches one MCP server on or off for this conversation */
export const mcpToggleFrame = (key: string, enabled: boolean) => JSON.stringify({ type: "mcp_toggle", key, enabled });
