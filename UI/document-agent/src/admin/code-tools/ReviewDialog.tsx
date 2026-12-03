// src/admin/code-tools/ReviewDialog.tsx
import { Button, Dialog, DialogActions, DialogContent, DialogTitle } from "@mui/material";
import { useId, useState } from "react";
import { adminContainer } from "../components/adminContainer";

interface ReviewDialogProps {
  open: boolean;
  mode: "approve" | "reject";
  version: number;
  busy: boolean;
  error: string | null;
  /** The super admin reviews their own upload (testing environments only) */
  self?: boolean;
  onCancel: () => void;
  /** note: null when left empty */
  onConfirm: (note: string | null) => void;
}

const MAX_NOTE = 2000;

/** Approve or reject a version with an optional note. The parent remounts it (key) for every opening. */
export const ReviewDialog = ({ open, mode, version, busy, error, self = false, onCancel, onConfirm }: ReviewDialogProps) => {
  const titleId = useId();
  const noteId = useId();
  const [note, setNote] = useState("");
  const approve = mode === "approve";
  return (
    <Dialog
      open={open}
      onClose={busy ? undefined : onCancel}
      container={adminContainer}
      aria-labelledby={titleId}
      slotProps={{ paper: { className: "admin-dialog" } }}
      fullWidth
      maxWidth="sm"
    >
      <DialogTitle id={titleId}>{approve ? `¿Aprobar v${version}?` : `¿Rechazar v${version}?`}</DialogTitle>
      <DialogContent>
        <p className="admin-muted">
          {approve
            ? "Pasará a ser la versión activa: su manifiesto fija el nombre, la descripción, la clase de datos y las entradas de la herramienta."
            : "La versión queda rechazada y no se podrá aprobar después."}
        </p>
        {self && (
          <p className="admin-msg admin-msg--warn">
            Autorrevisión: solo se permite en entornos de prueba y queda registrada en la versión y en la auditoría.
          </p>
        )}
        <div className="admin-field">
          <label htmlFor={noteId}>Nota (opcional)</label>
          <textarea
            id={noteId}
            className="admin-input"
            rows={3}
            maxLength={MAX_NOTE}
            value={note}
            disabled={busy}
            onChange={(e) => setNote(e.target.value)}
          />
        </div>
        {error && (
          <p className="admin-msg admin-msg--error" role="alert">
            {error}
          </p>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onCancel} disabled={busy}>
          Cancelar
        </Button>
        <Button
          variant="contained"
          color={approve ? "primary" : "error"}
          disabled={busy}
          onClick={() => onConfirm(note.trim() ? note.trim() : null)}
        >
          {busy ? "Enviando…" : approve ? "Aprobar" : "Rechazar"}
        </Button>
      </DialogActions>
    </Dialog>
  );
};
