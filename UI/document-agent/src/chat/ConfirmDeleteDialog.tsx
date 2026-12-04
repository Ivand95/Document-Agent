// src/chat/ConfirmDeleteDialog.tsx
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
} from "@mui/material";
import { useId } from "react";
import type { SavedConversation } from "../utils/api/conversations";
import { chatContainer } from "./chatContainer";

interface ConfirmDeleteDialogProps {
  /** The conversation to delete; null: closed */
  conversation: Pick<SavedConversation, "id" | "title"> | null;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: () => void;
  /** The text under the title; default: a conversation's («Se borran también sus archivos…») */
  message?: string;
}

export const ConfirmDeleteDialog = ({
  conversation,
  busy,
  error,
  onCancel,
  onConfirm,
  message = "Se borran también sus archivos. No se puede deshacer.",
}: ConfirmDeleteDialogProps) => {
  const titleId = useId();
  const title = conversation?.title || "esta conversación";
  return (
    <Dialog
      open={conversation !== null}
      onClose={busy ? undefined : onCancel}
      container={chatContainer}
      aria-labelledby={titleId}
      fullWidth
      maxWidth="xs"
      slotProps={{ paper: { className: "chat-dialog" } }}
    >
      <DialogTitle id={titleId}>¿Borrar «{title}»?</DialogTitle>
      <DialogContent>
        <p className="chat-dialog-text">{message}</p>
        {error && (
          <p className="chat-dialog-error" role="alert">
            {error}
          </p>
        )}
      </DialogContent>
      <DialogActions>
        <Button color="inherit" onClick={onCancel} disabled={busy}>
          Cancelar
        </Button>
        <Button
          color="error"
          variant="contained"
          onClick={onConfirm}
          disabled={busy}
        >
          {busy ? "Borrando…" : "Borrar"}
        </Button>
      </DialogActions>
    </Dialog>
  );
};
