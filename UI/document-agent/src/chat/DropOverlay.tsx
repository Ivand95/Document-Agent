// src/chat/DropOverlay.tsx
const MB = 1024 * 1024;

/** Shown over the chat column while files are dragged over it (it lets the drag events through) */
export const DropOverlay = ({ maxBytes }: { maxBytes: number }) => (
  <div className="chat-drop-overlay" aria-hidden>
    <div className="chat-drop-box">
      <strong>📎 Suelta los archivos para adjuntarlos</strong>
      <span>PDF, Word, Excel, PowerPoint, texto o imágenes · máx. {Math.round(maxBytes / MB)} MB</span>
    </div>
  </div>
);
