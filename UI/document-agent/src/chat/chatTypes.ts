// src/chat/chatTypes.ts
import type { ReactNode } from "react";

export type MessageRole = "user" | "assistant";

export interface AudioMessageContent {
  answer: string;
  conversation_date: string;
  employee_name: string;
  extension: string;
  summary: string;
  tags: string;
}

/** A web page an answer used (documents path with web search): from the tool's output, never the model's text */
export interface WebSource {
  title: string;
  url: string;
}

export interface DocumentMessageContent {
  answer: string;
  department_reference: string;
  document_reference: string;
  section_reference: string;
  tags: string;
  /** The files this answer used (documents agent with attachments) */
  attachments?: { id: string; filename: string }[];
  /** The web pages this answer used (web search); none for reopened history */
  web_sources?: WebSource[];
}

export interface Message {
  id: string;
  role: MessageRole;
  content: AudioMessageContent | DocumentMessageContent;
  /** null: from a reopened conversation's history (the server keeps no times) */
  timestamp: Date | null;
  /** Reports agent answers only */
  report?: ReportExtras;
  /** Assistant answers: the models that wrote it */
  models?: string[];
}

export interface UserInfo {
  access_token: string;
  name: string;
  email: string;
  department: string;
}

export type AgentId = "assistant" | "audio";

/** Agent ids as the API names them (/me/permissions, /chat/conversations) */
export type ApiAgentId = "assistant" | "audio";

export interface AgentDef {
  id: AgentId;
  name: string;
  title: string;
  subtitle: string;
  description: string;
  suggestions: string[];
  icon: ReactNode;
  connect: () => WebSocket;
}

/** A plain text message (the user's, an error, or an answer from a reopened history): no references */
export const textContent = (answer: string): DocumentMessageContent => ({
  answer,
  department_reference: "",
  document_reference: "",
  section_reference: "",
  tags: "",
});

/** A file the reports agent generated (app/agents/reports/render.py) */
export interface ReportFile {
  file_id: string;
  filename: string;
  format: string;
  url: string;
}

/** What a report answer adds to its markdown (the sources are already in the markdown) */
export interface ReportExtras {
  /** Figures or periods the agent could not check */
  unverified: string[];
  file: ReportFile | null;
  format: string | null;
  /** The procedure (skill) key it used */
  skill: string | null;
}

/** One reports-agent progress frame */
export interface ProgressStep {
  stage: string;
  content: string;
}

/** An MCP server the user can switch on or off in this conversation */
export interface McpToggle {
  key: string;
  name: string;
  description: string;
  enabled: boolean;
}
