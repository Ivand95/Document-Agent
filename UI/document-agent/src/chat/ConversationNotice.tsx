// src/chat/ConversationNotice.tsx
import Close from "@mui/icons-material/Close";
import { Button, IconButton } from "@mui/material";
import type { Refusal } from "./useChatSocket";

/** Notices (the chat moved to another conversation) and the server's warnings, above the messages */
export const NoticeBar = ({ messages, onDismiss }: { messages: string[]; onDismiss: () => void }) =>
  messages.length === 0 ? null : (
    <div className="chat-notices" role="status">
      <ul>
        {messages.map((text) => (
          <li key={text}>⚠ {text}</li>
        ))}
      </ul>
      <IconButton size="small" aria-label="Cerrar avisos" onClick={onDismiss} sx={{ color: "var(--chat-text-muted)" }}>
        <Close fontSize="small" />
      </IconButton>
    </div>
  );

interface RefusalPanelProps {
  /** Any refusal but "limit" (ConversationLimit shows that one) */
  refusal: Refusal;
  onNew: () => void;
  onDelete: () => void;
  onReopen: () => void;
}

const TITLES: Record<Exclude<Refusal["action"], "limit">, string> = {
  unavailable: "No se puede abrir esta conversación",
  taken_over: "Conversación abierta en otra ventana",
  retry: "Las conversaciones no están disponibles",
  reconnect: "Sin conexión con el asistente",
};

/** The panel shown instead of the messages when the server refused or lost the conversation */
export const RefusalPanel = ({ refusal, onNew, onDelete, onReopen }: RefusalPanelProps) => {
  if (refusal.action === "limit") return null;
  return (
    <section className="chat-limit" aria-labelledby="chat-refusal-title">
      <h2 id="chat-refusal-title">{TITLES[refusal.action]}</h2>
      <p>{refusal.content}</p>
      <div className="chat-panel-actions">
        {refusal.action === "unavailable" && (
          <>
            <Button size="small" variant="contained" onClick={onNew}>
              Empezar una nueva
            </Button>
            <Button size="small" color="error" variant="outlined" onClick={onDelete}>
              Borrarla
            </Button>
          </>
        )}
        {refusal.action === "taken_over" && (
          <Button size="small" variant="contained" onClick={onReopen}>
            Abrirla aquí
          </Button>
        )}
        {refusal.action === "retry" && (
          <Button size="small" variant="contained" onClick={onReopen}>
            Reintentar
          </Button>
        )}
        {refusal.action === "reconnect" && (
          <Button size="small" variant="contained" onClick={onReopen}>
            Reconectar
          </Button>
        )}
      </div>
    </section>
  );
};
