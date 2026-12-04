// src/chat/filesPanelRules.ts
import type { Message, ReportFile } from "./chatTypes";
import type { PendingStatus } from "./useAttachments";

export interface PendingSummary {
  tone: "error" | "busy" | "info";
  text: string;
}

const count = (pending: { status: PendingStatus }[], ...statuses: PendingStatus[]) =>
  pending.filter((p) => statuses.includes(p.status)).length;

/** The line above the text box while files are pending: errors first, then uploads, then files to send */
export const pendingSummary = (pending: { status: PendingStatus }[]): PendingSummary | null => {
  const errors = count(pending, "error");
  if (errors)
    return { tone: "error", text: errors === 1 ? "⚠ 1 archivo no se pudo adjuntar" : `⚠ ${errors} archivos no se pudieron adjuntar` };
  const uploading = count(pending, "uploading");
  if (uploading)
    return { tone: "busy", text: uploading === 1 ? "⏳ Subiendo 1 archivo…" : `⏳ Subiendo ${uploading} archivos…` };
  const waiting = count(pending, "ready", "sent");
  if (waiting)
    return {
      tone: "info",
      text:
        waiting === 1
          ? "📎 1 archivo se añadirá a la conversación al enviar"
          : `📎 ${waiting} archivos se añadirán a la conversación al enviar`,
    };
  return null;
};

/** The files the reports agent generated in this session, newest first, each once */
export const generatedFiles = (messages: Pick<Message, "report">[]): ReportFile[] => {
  const seen = new Set<string>();
  const files: ReportFile[] = [];
  for (const message of [...messages].reverse()) {
    const file = message.report?.file;
    if (!file || seen.has(file.file_id)) continue;
    seen.add(file.file_id);
    files.push(file);
  }
  return files;
};

/** The number on the panel button */
export const filesBadgeCount = (attached: number, pending: { status: PendingStatus }[], generated: number) =>
  attached + pending.filter((p) => p.status !== "error").length + generated;

export const PANEL_PREF_KEY = "chat.filesPanel";

/** Whether the docked panel is open (default) or was closed by the user; storage errors count as open */
export const readPanelPref = (storage: Pick<Storage, "getItem"> | null): boolean => {
  try {
    return storage?.getItem(PANEL_PREF_KEY) !== "closed";
  } catch {
    return true;
  }
};

export const writePanelPref = (storage: Pick<Storage, "setItem"> | null, open: boolean): void => {
  try {
    storage?.setItem(PANEL_PREF_KEY, open ? "open" : "closed");
  } catch {
    // Private mode or blocked storage: the choice just isn't remembered
  }
};
