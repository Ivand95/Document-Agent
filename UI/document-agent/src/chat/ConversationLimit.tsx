// src/chat/ConversationLimit.tsx
import { Button } from "@mui/material";
import { useState } from "react";
import { deleteConversation, type SavedConversation } from "../utils/api/conversations";
import { apiErrorMessage } from "../utils/apiError";

const formatDate = (iso: string) => new Date(iso).toLocaleString("es", { dateStyle: "short", timeStyle: "short" });

/** The server refused a new conversation (code conversation_limit): delete a saved one to start another. */
export const ConversationLimit = ({
  token,
  conversations,
  onDeleted,
}: {
  token: string;
  conversations: SavedConversation[];
  onDeleted: () => void;
}) => {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const remove = async (id: string) => {
    setBusy(id);
    setError(null);
    try {
      await deleteConversation(token, id);
      onDeleted();
    } catch (e) {
      setError(apiErrorMessage(e));
      setBusy(null);
    }
  };

  return (
    <section className="chat-limit" aria-labelledby="chat-limit-title">
      <h2 id="chat-limit-title">Tienes el máximo de conversaciones guardadas</h2>
      <p>Borra una para empezar otra. Las conversaciones se borran solas 48 horas después de su último uso.</p>
      <ul>
        {conversations.map((c) => (
          <li key={c.id}>
            <div>
              <strong>{c.title || "Sin título"}</strong>
              <small>
                Último uso {formatDate(c.last_used_at)} · {c.messages} mensajes
              </small>
            </div>
            <Button size="small" color="error" variant="outlined" disabled={busy !== null} onClick={() => void remove(c.id)}>
              {busy === c.id ? "Borrando…" : "Borrar"}
            </Button>
          </li>
        ))}
      </ul>
      {error && (
        <p className="chat-limit-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
};
