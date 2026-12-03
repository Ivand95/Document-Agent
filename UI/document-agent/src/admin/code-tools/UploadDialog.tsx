// src/admin/code-tools/UploadDialog.tsx
import { Button, Dialog, DialogActions, DialogContent, DialogTitle } from "@mui/material";
import { useId, useState } from "react";
import { useNavigate } from "react-router";
import { uploadCodeTool, type CodeToolVersion } from "../../utils/api/codeTools";
import { apiErrorMessage, apiErrorProblems } from "../../utils/apiError";
import { useAdmin } from "../adminContext";
import { adminContainer } from "../components/adminContainer";
import { StatusBadge } from "../components/StatusBadge";
import { checkZip, uploadSummary } from "./codeToolLabels";

interface UploadDialogProps {
  open: boolean;
  /** The tool whose screen opened the dialog (to warn when the zip belongs to another one) */
  currentToolId?: string;
  /** uploaded: a version was stored (the parent reloads) */
  onClose: (uploaded: boolean) => void;
}

/** Spec §1 "Diálogo de subida". The parent remounts it (key) for every opening. */
export const UploadDialog = ({ open, currentToolId, onClose }: UploadDialogProps) => {
  const { token } = useAdmin();
  const navigate = useNavigate();
  const titleId = useId();
  const inputId = useId();
  const [file, setFile] = useState<File | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [problems, setProblems] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<CodeToolVersion | null>(null);

  const choose = (next: File | null) => {
    setFile(next);
    setProblems(null);
    setServerError(null);
    setCheckError(next ? checkZip(next) : null);
  };

  const upload = async () => {
    if (!file || checkZip(file)) return;
    setBusy(true);
    setServerError(null);
    setProblems(null);
    try {
      const { data } = await uploadCodeTool(token, file);
      setResult(data);
    } catch (e) {
      const list = apiErrorProblems(e);
      if (list) setProblems(list);
      else setServerError(apiErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const close = () => onClose(result !== null);
  const reviewPath = result ? `/admin/code-tools/${result.capability_id}/versions/${result.id}` : null;
  const summary = result ? uploadSummary(result) : null;

  return (
    <Dialog
      open={open}
      onClose={busy ? undefined : close}
      container={adminContainer}
      aria-labelledby={titleId}
      slotProps={{ paper: { className: "admin-dialog" } }}
      fullWidth
      maxWidth="sm"
    >
      <DialogTitle id={titleId}>Subir paquete de herramienta de código</DialogTitle>
      <DialogContent>
        <div role="status" aria-live="polite" className="admin-visually-hidden">
          {result && summary ? `${result.manifest.key}: ${summary.text}` : null}
        </div>
        {result && summary ? (
          <>
            <p>
              <StatusBadge tone={summary.tone}>{result.manifest.key}</StatusBadge> {summary.text}
            </p>
            {currentToolId && result.capability_id !== currentToolId && (
              <p className="admin-msg admin-msg--warn">El tool.yaml es de la herramienta «{result.manifest.key}», no de esta.</p>
            )}
          </>
        ) : (
          <>
            <p className="admin-muted">
              Un zip con tool.yaml y handler.py en la raíz (y otros archivos de texto), de 1 MB como máximo. Al subirlo se
              valida y se ejecutan sus pruebas; puede tardar.
            </p>
            <div className="admin-field">
              <label htmlFor={inputId}>Paquete (.zip)</label>
              <input
                id={inputId}
                type="file"
                accept=".zip,application/zip"
                disabled={busy}
                onChange={(e) => {
                  const picked = e.target.files?.[0] ?? null;
                  e.target.value = "";
                  choose(picked);
                }}
              />
            </div>
            {(checkError ?? serverError) && (
              <p className="admin-msg admin-msg--error" role="alert">
                {checkError ?? serverError}
              </p>
            )}
            {problems && (
              <div className="admin-msg admin-msg--error" role="alert">
                El paquete no es válido:
                <ul>
                  {problems.map((problem, index) => (
                    <li key={`${index}:${problem}`}>{problem}</li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </DialogContent>
      <DialogActions>
        {result && reviewPath ? (
          <>
            <Button onClick={close}>Cerrar</Button>
            <Button
              variant="contained"
              onClick={() => {
                close();
                navigate(reviewPath);
              }}
            >
              Abrir revisión
            </Button>
          </>
        ) : (
          <>
            <Button onClick={close} disabled={busy}>
              Cancelar
            </Button>
            <Button variant="contained" onClick={() => void upload()} disabled={busy || !file || checkError !== null}>
              {busy ? "Subiendo y probando…" : "Subir"}
            </Button>
          </>
        )}
      </DialogActions>
    </Dialog>
  );
};
