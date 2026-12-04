// src/admin/skills/SkillUploadDialog.tsx
import { Button, Dialog, DialogActions, DialogContent, DialogTitle } from "@mui/material";
import { useId, useState } from "react";
import { useNavigate } from "react-router";
import { uploadSkill, type SkillUploadResult } from "../../utils/api/skills";
import { apiErrorMessage, apiErrorProblems } from "../../utils/apiError";
import { useAdmin } from "../adminContext";
import { adminContainer } from "../components/adminContainer";
import { checkSkillZip, uploadSummary } from "./skillLabels";

interface SkillUploadDialogProps {
  open: boolean;
  /** uploaded: a version was stored (the parent reloads) */
  onClose: (uploaded: boolean) => void;
}

/** «Subir skill». The parent remounts it (key) for every opening. */
export const SkillUploadDialog = ({ open, onClose }: SkillUploadDialogProps) => {
  const { token } = useAdmin();
  const navigate = useNavigate();
  const titleId = useId();
  const inputId = useId();
  const [file, setFile] = useState<File | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [problems, setProblems] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SkillUploadResult | null>(null);

  const choose = (next: File | null) => {
    setFile(next);
    setProblems(null);
    setServerError(null);
    setCheckError(next ? checkSkillZip(next) : null);
  };

  const upload = async () => {
    if (!file || checkSkillZip(file)) return;
    setBusy(true);
    setServerError(null);
    setProblems(null);
    try {
      const { data } = await uploadSkill(token, file);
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
  const reviewPath = result ? `/admin/skills/${result.version.capability_id}/versions/${result.version.id}` : null;
  const warnings = result?.version.report.warnings ?? [];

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
      <DialogTitle id={titleId}>Subir skill</DialogTitle>
      <DialogContent>
        <div role="status" aria-live="polite" className="admin-visually-hidden">
          {result ? uploadSummary(result) : null}
        </div>
        {result ? (
          <>
            <p>{uploadSummary(result)}</p>
            {warnings.length > 0 && (
              <div className="admin-msg admin-msg--warn">
                Avisos para revisar:
                <ul>
                  {warnings.map((warning, index) => (
                    <li key={`${index}:${warning}`}>{warning}</li>
                  ))}
                </ul>
              </div>
            )}
          </>
        ) : (
          <>
            <p className="admin-muted">
              Un zip con SKILL.md (frontmatter e instrucciones) y sus plantillas o referencias, de 5 MB como máximo. Los
              skills no contienen código.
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
              {result.activated ? "Ver versión" : "Revisar y activar"}
            </Button>
          </>
        ) : (
          <>
            <Button onClick={close} disabled={busy}>
              Cancelar
            </Button>
            <Button variant="contained" onClick={() => void upload()} disabled={busy || !file || checkError !== null}>
              {busy ? "Subiendo…" : "Subir"}
            </Button>
          </>
        )}
      </DialogActions>
    </Dialog>
  );
};
