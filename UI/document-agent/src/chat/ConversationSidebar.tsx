// src/chat/ConversationSidebar.tsx
import Add from "@mui/icons-material/Add";
import DeleteOutline from "@mui/icons-material/DeleteOutline";
import { Button, CircularProgress, IconButton } from "@mui/material";
import type { SavedConversation } from "../utils/api/conversations";
import { formatWhen, retentionHours } from "./conversationChoice";
import type { ConversationList } from "./useConversations";

interface SidebarProps {
  id?: string;
  agentName: string;
  list: ConversationList | null;
  error: string | null;
  /** The open conversation */
  currentId: string | null;
  /** While the agent answers */
  disabled: boolean;
  onNew: () => void;
  onOpen: (id: string) => void;
  onDelete: (conversation: SavedConversation) => void;
  onRetry: () => void;
}

const titleOf = (c: SavedConversation) => c.title || "Sin título";

export const ConversationSidebar = ({
  id,
  agentName,
  list,
  error,
  currentId,
  disabled,
  onNew,
  onOpen,
  onDelete,
  onRetry,
}: SidebarProps) => {
  const hours = list?.saved ? retentionHours(list.conversations) : null;
  return (
    <nav id={id} className="chat-sidebar" aria-label="Conversaciones">
      <p className="chat-sidebar-agent">{agentName}</p>
      <div className="chat-sidebar-new">
        <Button
          color="inherit"
          size="small"
          variant="outlined"
          startIcon={<Add />}
          disabled={disabled}
          onClick={onNew}
        >
          Nueva conversación
        </Button>
        {list?.saved && (
          <span className="chat-sidebar-count" title="Conversaciones guardadas">
            {list.conversations.length}/{list.limit}
          </span>
        )}
      </div>
      {error ? (
        <p className="chat-sidebar-msg" role="alert">
          {error}{" "}
          <Button size="small" onClick={onRetry}>
            Reintentar
          </Button>
        </p>
      ) : !list ? (
        <div className="chat-sidebar-loading">
          <CircularProgress size={20} />
        </div>
      ) : !list.saved ? (
        <p className="chat-sidebar-msg">
          Las conversaciones no se guardan en este momento.
        </p>
      ) : list.conversations.length === 0 ? (
        <p className="chat-sidebar-msg">
          Aún no tienes conversaciones guardadas.
        </p>
      ) : (
        <ul className="chat-sidebar-list">
          {list.conversations.map((c) => {
            const active = c.id === currentId;
            return (
              <li
                key={c.id}
                className={`chat-sidebar-item${active ? " chat-sidebar-item--active" : ""}`}
              >
                <button
                  type="button"
                  className="chat-sidebar-open"
                  aria-current={active ? "true" : undefined}
                  disabled={disabled}
                  onClick={() => onOpen(c.id)}
                >
                  <span className="chat-sidebar-title">{titleOf(c)}</span>
                  <span className="chat-sidebar-meta">
                    {formatWhen(c.last_used_at)} · {c.messages} mensajes
                  </span>
                </button>
                <IconButton
                  size="small"
                  aria-label={`Borrar conversación «${titleOf(c)}»`}
                  disabled={disabled}
                  onClick={() => onDelete(c)}
                  sx={{ color: "var(--chat-text-muted)" }}
                >
                  <DeleteOutline fontSize="small" />
                </IconButton>
              </li>
            );
          })}
        </ul>
      )}
      {hours !== null && (
        <p className="chat-sidebar-foot">
          Se borran {hours} h después de su último uso.
        </p>
      )}
    </nav>
  );
};
