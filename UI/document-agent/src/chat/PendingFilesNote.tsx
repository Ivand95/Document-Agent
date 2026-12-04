// src/chat/PendingFilesNote.tsx
import { pendingSummary } from "./filesPanelRules";
import type { PendingStatus } from "./useAttachments";

/** One line above the text box while files are pending, with «Ver» to open the files panel */
export const PendingFilesNote = ({ pending, onShow }: { pending: { status: PendingStatus }[]; onShow: () => void }) => {
  const summary = pendingSummary(pending);
  if (!summary) return null;
  return (
    <div className={`chat-pending-note chat-pending-note--${summary.tone}`} role="status">
      <span>{summary.text}</span>
      <button type="button" className="chat-link-button" onClick={onShow}>
        Ver
      </button>
    </div>
  );
};
