// src/admin/models/AgentDefaultDialog.tsx
import { Button, Dialog, DialogActions, DialogContent, DialogTitle } from "@mui/material";
import { useCallback, useId, useState } from "react";
import { setAgentDefault, type AgentDefaultBody, type AgentKey, type AgentModelDefault } from "../../utils/api/agentModels";
import type { LlmModel } from "../../utils/api/models";
import { listRoles } from "../../utils/api/rbac";
import { apiErrorMessage } from "../../utils/apiError";
import { useAdmin } from "../adminContext";
import { adminContainer } from "../components/adminContainer";
import { useApiResource } from "../useApiResource";
import { dataClassWarning, defaultScopeLabel, eligibleModels, existingDefault } from "./agentModels";

const MAX_DEPARTMENT = 200;

interface AgentDefaultDialogProps {
  open: boolean;
  agent: AgentKey;
  agentName: string;
  /** The agent's model in the environment: always accepted by the backend */
  envDefault: string;
  /** This agent's current defaults */
  rows: readonly AgentModelDefault[];
  /** The row being changed (its scope stays), or null to add one */
  editing: AgentModelDefault | null;
  /** The allowlist (enabled models); null while loading or after an error */
  models: LlmModel[] | null;
  modelsError: string | null;
  onRetryModels: () => void;
  onCancel: () => void;
  onSaved: () => void;
}

/** Spec B3. The parent remounts it (key) each time it opens. */
export const AgentDefaultDialog = ({
  open,
  agent,
  agentName,
  envDefault,
  rows,
  editing,
  models,
  modelsError,
  onRetryModels,
  onCancel,
  onSaved,
}: AgentDefaultDialogProps) => {
  const { token, permissions, usersScope } = useAdmin();
  const titleId = useId();
  const base = useId();
  const canRoles = permissions.admin_areas.includes("rbac");
  const [kind, setKind] = useState<"department" | "role">(editing?.role ? "role" : "department");
  const [department, setDepartment] = useState("");
  const [roleId, setRoleId] = useState("");
  const [model, setModel] = useState(editing?.model ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadRoles = useCallback(
    (signal: AbortSignal) => listRoles(token, signal).then(({ data }) => data.roles),
    [token],
  );
  const roles = useApiResource(!editing && canRoles && kind === "role" ? "roles" : null, loadRoles);

  const eligible = models ? eligibleModels(models, agent) : [];
  const chosen = eligible.find((m) => m.ref === model) ?? null;
  const envListed = eligible.some((m) => m.ref === envDefault);
  const unlisted = model && model !== envDefault && !chosen ? model : null;
  const replaced = editing
    ? null
    : kind === "department"
      ? department.trim()
        ? existingDefault(rows, { department })
        : null
      : roleId
        ? existingDefault(rows, { roleId })
        : null;

  const save = async () => {
    setError(null);
    if (!model) {
      setError("Elige un modelo.");
      return;
    }
    let body: AgentDefaultBody;
    if (editing) {
      if (editing.department !== null) body = { agent, model, department: editing.department };
      else if (editing.role) body = { agent, model, role_id: editing.role.id };
      else {
        setError("Este valor no tiene ámbito: quítalo y añádelo de nuevo.");
        return;
      }
    } else if (kind === "department") {
      const name = department.trim();
      if (!name || name.length > MAX_DEPARTMENT) {
        setError(`Escribe un departamento (máximo ${MAX_DEPARTMENT} caracteres).`);
        return;
      }
      body = { agent, model, department: name };
    } else {
      if (!roleId) {
        setError("Elige un rol.");
        return;
      }
      body = { agent, model, role_id: roleId };
    }
    setBusy(true);
    try {
      await setAgentDefault(token, body);
      onSaved();
    } catch (e) {
      setError(apiErrorMessage(e));
      setBusy(false);
    }
  };

  const warning = dataClassWarning(chosen);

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
      <DialogTitle id={titleId}>
        {editing ? `Cambiar modelo · ${agentName} · ${defaultScopeLabel(editing)}` : `Añadir modelo por defecto · ${agentName}`}
      </DialogTitle>
      <DialogContent>
        {!editing && (
          <>
            <div className="admin-field">
              <span>Ámbito</span>
              <div className="admin-cap-filters" role="radiogroup" aria-label="Ámbito">
                {(["department", "role"] as const).map((option) => (
                  <Button
                    key={option}
                    size="small"
                    variant={kind === option ? "contained" : "outlined"}
                    role="radio"
                    aria-checked={kind === option}
                    disabled={busy || (option === "role" && !canRoles)}
                    onClick={() => setKind(option)}
                  >
                    {option === "department" ? "Departamento" : "Rol"}
                  </Button>
                ))}
              </div>
              {!canRoles && (
                <span className="admin-field-hint">Necesitas el área Roles y permisos para elegir un rol.</span>
              )}
            </div>
            {kind === "department" ? (
              <div className="admin-field">
                <label htmlFor={`${base}-department`}>Departamento</label>
                <input
                  id={`${base}-department`}
                  className="admin-input"
                  list={`${base}-departments`}
                  value={department}
                  maxLength={MAX_DEPARTMENT}
                  disabled={busy}
                  onChange={(e) => setDepartment(e.target.value)}
                />
                <datalist id={`${base}-departments`}>
                  {(usersScope?.departments ?? []).map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
              </div>
            ) : (
              <div className="admin-field">
                <label htmlFor={`${base}-role`}>Rol</label>
                <select
                  id={`${base}-role`}
                  className="admin-input"
                  value={roleId}
                  disabled={busy || roles.data === null}
                  onChange={(e) => setRoleId(e.target.value)}
                >
                  <option value="" disabled>
                    {roles.data === null && !roles.error ? "Cargando roles…" : "Elige un rol"}
                  </option>
                  {(roles.data ?? []).map((role) => (
                    <option key={role.id} value={role.id}>
                      {role.name || role.key}
                    </option>
                  ))}
                </select>
                {roles.error && (
                  <p className="admin-msg admin-msg--error" role="alert">
                    No se pudieron cargar los roles: {roles.error}{" "}
                    <Button size="small" onClick={roles.reload}>
                      Reintentar
                    </Button>
                  </p>
                )}
              </div>
            )}
            {replaced && (
              <p className="admin-msg admin-msg--warn" role="status">
                {kind === "department" ? "Este departamento" : "Este rol"} ya tiene un modelo ({replaced.model}); se
                reemplazará.
              </p>
            )}
          </>
        )}
        <div className="admin-field">
          <label htmlFor={`${base}-model`}>Modelo</label>
          <select
            id={`${base}-model`}
            className="admin-input"
            value={model}
            disabled={busy || models === null}
            onChange={(e) => setModel(e.target.value)}
          >
            <option value="" disabled>
              {models === null && !modelsError ? "Cargando modelos…" : "Elige un modelo"}
            </option>
            {!envListed && <option value={envDefault}>{envDefault} (.env)</option>}
            {unlisted && <option value={unlisted}>{unlisted} (no disponible)</option>}
            {eligible.map((m) => (
              <option key={m.ref} value={m.ref}>
                {m.name || m.model_id} · {m.ref}
                {m.ref === envDefault ? " (.env)" : ""}
              </option>
            ))}
          </select>
          {warning && <span className="admin-field-hint">{warning}</span>}
          {modelsError && (
            <p className="admin-msg admin-msg--error" role="alert">
              No se pudieron cargar los modelos: {modelsError}{" "}
              <Button size="small" onClick={onRetryModels}>
                Reintentar
              </Button>
            </p>
          )}
        </div>
        <p className="admin-muted">
          Solo se listan los modelos habilitados que admiten lo que necesita este asistente
          {agent === "reports" ? " (herramientas y respuestas con esquema JSON)" : " (respuestas con esquema JSON)"}.
        </p>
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
        <Button variant="contained" onClick={() => void save()} disabled={busy}>
          {busy ? "Guardando…" : "Guardar"}
        </Button>
      </DialogActions>
    </Dialog>
  );
};
