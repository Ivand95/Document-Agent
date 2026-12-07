// src/admin/agent-prompts/AgentPromptEditor.tsx
import { Button, CircularProgress } from "@mui/material";
import { useId, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import {
  createAgentPromptVersion,
  isPromptAgent,
  type AgentPromptVersion,
  type PromptAgentKey,
} from "../../utils/api/agentPrompts";
import { apiErrorMessage, apiErrorProblems } from "../../utils/apiError";
import { useAdmin } from "../adminContext";
import { LEAVE_MESSAGE, useUnsavedChanges } from "../prompt-tools/usePromptTools";
import {
  EMPTY_CONTENT,
  LIMITS,
  NO_ERRORS,
  bodyFromForm,
  formFromVersion,
  hasErrors,
  moveItem,
  newRowKey,
  sameContent,
  validateVersionForm,
  type AddendumRow,
  type StarterRow,
  type VersionForm,
  type VersionFormErrors,
} from "./agentPromptLogic";
import { UnknownAgent } from "./common";
import { RoleKeySelect, RoleKeysField } from "./RoleInputs";
import { useAgentPromptVersions, useRoleOptions } from "./useAgentPrompts";
import "../components/components.css";
import "./agent-prompts.css";

/** /admin/agent-prompts/:agent/new?from=<versionId> */
export const AgentPromptEditor = () => {
  const { agent = "" } = useParams();
  const [searchParams] = useSearchParams();
  const from = searchParams.get("from");
  if (!isPromptAgent(agent)) return <UnknownAgent />;
  return <EditorPage key={`${agent}/${from ?? ""}`} agent={agent} from={from} />;
};

const EditorPage = ({ agent, from }: { agent: PromptAgentKey; from: string | null }) => {
  const versions = useAgentPromptVersions(agent);
  const back = (
    <Link to={`/admin/agent-prompts/${agent}`} className="admin-link">
      ← Versiones
    </Link>
  );
  if (!versions.data) {
    return (
      <section className="admin-card">
        {back}
        {versions.error ? (
          <p className="admin-msg admin-msg--error" role="alert">
            {versions.error}{" "}
            <Button size="small" onClick={versions.reload}>
              Reintentar
            </Button>
          </p>
        ) : (
          <div className="admin-center">
            <CircularProgress size={24} />
          </div>
        )}
      </section>
    );
  }
  const base = from ? (versions.data.versions.find((v) => v.id === from) ?? null) : null;
  if (from && !base) {
    return (
      <section className="admin-card">
        {back}
        <p>Versión de origen no encontrada.</p>
      </section>
    );
  }
  return <EditorForm agent={agent} name={versions.data.name} base={base} />;
};

const EditorForm = ({ agent, name, base }: { agent: PromptAgentKey; name: string; base: AgentPromptVersion | null }) => {
  const { token } = useAdmin();
  const navigate = useNavigate();
  const roleOptions = useRoleOptions();
  const ids = useId();
  const [form, setForm] = useState<VersionForm>(() => formFromVersion(base));
  const [activate, setActivate] = useState(false);
  const [errors, setErrors] = useState<VersionFormErrors>(NO_ERRORS);
  const [problems, setProblems] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const unchanged = base !== null && sameContent(form, base);
  const dirty = !sameContent(form, base ?? EMPTY_CONTENT) || form.notes.trim() !== "";
  useUnsavedChanges(dirty && !busy);

  const backPath = base ? `/admin/agent-prompts/${agent}/versions/${base.id}` : `/admin/agent-prompts/${agent}`;
  const cancel = () => {
    if (dirty && !window.confirm(LEAVE_MESSAGE)) return;
    navigate(backPath);
  };

  const updateAddendum = (index: number, patch: Partial<AddendumRow>) =>
    setForm((f) => ({ ...f, addenda: f.addenda.map((row, i) => (i === index ? { ...row, ...patch } : row)) }));
  const updateStarter = (index: number, patch: Partial<StarterRow>) =>
    setForm((f) => ({ ...f, starters: f.starters.map((row, i) => (i === index ? { ...row, ...patch } : row)) }));

  const save = async () => {
    const found = validateVersionForm(form);
    setErrors(found);
    setProblems(null);
    setError(null);
    if (hasErrors(found) || unchanged) return;
    setBusy(true);
    try {
      const { data } = await createAgentPromptVersion(token, agent, bodyFromForm(form, activate));
      navigate(`/admin/agent-prompts/${agent}/versions/${data.id}`, { replace: true });
    } catch (e) {
      const list = apiErrorProblems(e);
      if (list) setProblems(list);
      else setError(apiErrorMessage(e));
      setBusy(false);
    }
  };

  const instructionsLength = form.instructions.trim().length;

  return (
    <section className="admin-card">
      <Link to={backPath} className="admin-link">
        ← Volver
      </Link>
      <h2>Nueva versión de {name}</h2>
      <p className="admin-field-hint">{base ? `Basada en v${base.version}` : "Desde cero"}</p>
      {problems && (
        <div className="admin-msg admin-msg--error" role="alert">
          <p>El servidor no aceptó la versión:</p>
          <ul>
            {problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </div>
      )}
      {error && (
        <p className="admin-msg admin-msg--error" role="alert">
          {error}
        </p>
      )}
      {unchanged && base && (
        <p className="admin-msg admin-msg--warn" role="status">
          No has cambiado nada respecto a v{base.version}.
        </p>
      )}

      <div className="admin-field">
        <label htmlFor={`${ids}-instructions`}>Instrucciones</label>
        <textarea
          id={`${ids}-instructions`}
          className="admin-input admin-ap-instructions"
          rows={16}
          value={form.instructions}
          maxLength={LIMITS.maxInstructions}
          disabled={busy}
          aria-invalid={!!errors.instructions}
          onChange={(e) => setForm((f) => ({ ...f, instructions: e.target.value }))}
        />
        <span className={errors.instructions ? "admin-msg admin-msg--error" : "admin-field-hint"}>
          {errors.instructions ??
            `${instructionsLength.toLocaleString("es")} / 20.000 · Persona, tono y reglas del dominio. Las reglas fijas y las de seguridad se añaden siempre después.`}
        </span>
      </div>

      <h3>Indicaciones por rol</h3>
      <p className="admin-field-hint">Se añaden tras las instrucciones para los usuarios que tienen ese rol.</p>
      {errors.addenda && <p className="admin-msg admin-msg--error">{errors.addenda}</p>}
      {form.addenda.map((row, index) => (
        <div key={row.key} className="admin-ap-row">
          <RoleKeySelect
            label={`Rol de la indicación ${index + 1}`}
            value={row.role}
            options={roleOptions}
            taken={form.addenda.filter((_, i) => i !== index).map((other) => other.role)}
            disabled={busy}
            onChange={(role) => updateAddendum(index, { role })}
          />
          <textarea
            className="admin-input"
            rows={3}
            aria-label={`Indicaciones para ${row.role || "el rol"}`}
            value={row.text}
            maxLength={LIMITS.maxAddendum}
            disabled={busy}
            onChange={(e) => updateAddendum(index, { text: e.target.value })}
          />
          <Button
            size="small"
            color="error"
            disabled={busy}
            onClick={() => setForm((f) => ({ ...f, addenda: f.addenda.filter((_, i) => i !== index) }))}
          >
            Quitar
          </Button>
          {errors.addendaRows[index] && <span className="admin-msg admin-msg--error">{errors.addendaRows[index]}</span>}
        </div>
      ))}
      <Button
        size="small"
        disabled={busy || form.addenda.length >= LIMITS.maxAddenda}
        onClick={() => setForm((f) => ({ ...f, addenda: [...f.addenda, { key: newRowKey(), role: "", text: "" }] }))}
      >
        + Añadir rol
      </Button>

      <h3>Preguntas sugeridas</h3>
      <p className="admin-field-hint">Se muestran como botones en el chat. Sin roles: para todos. Hasta 20.</p>
      {errors.starters && <p className="admin-msg admin-msg--error">{errors.starters}</p>}
      {form.starters.map((row, index) => (
        <div key={row.key} className="admin-ap-row admin-ap-row--starter">
          <input
            className="admin-input"
            aria-label={`Pregunta ${index + 1}`}
            value={row.text}
            maxLength={LIMITS.maxStarter}
            disabled={busy}
            onChange={(e) => updateStarter(index, { text: e.target.value })}
          />
          <RoleKeysField
            label={`Roles de la pregunta ${index + 1}`}
            value={row.roles}
            options={roleOptions}
            disabled={busy}
            onChange={(roles) => updateStarter(index, { roles })}
          />
          <span className="admin-ap-row-actions">
            <Button
              size="small"
              aria-label={`Subir pregunta ${index + 1}`}
              disabled={busy || index === 0}
              onClick={() => setForm((f) => ({ ...f, starters: moveItem(f.starters, index, -1) }))}
            >
              ↑
            </Button>
            <Button
              size="small"
              aria-label={`Bajar pregunta ${index + 1}`}
              disabled={busy || index === form.starters.length - 1}
              onClick={() => setForm((f) => ({ ...f, starters: moveItem(f.starters, index, 1) }))}
            >
              ↓
            </Button>
            <Button
              size="small"
              color="error"
              disabled={busy}
              onClick={() => setForm((f) => ({ ...f, starters: f.starters.filter((_, i) => i !== index) }))}
            >
              Quitar
            </Button>
          </span>
          {errors.starterRows[index] && <span className="admin-msg admin-msg--error">{errors.starterRows[index]}</span>}
        </div>
      ))}
      <Button
        size="small"
        disabled={busy || form.starters.length >= LIMITS.maxStarters}
        onClick={() => setForm((f) => ({ ...f, starters: [...f.starters, { key: newRowKey(), text: "", roles: [] }] }))}
      >
        + Añadir pregunta
      </Button>

      <div className="admin-field">
        <label htmlFor={`${ids}-notes`}>Notas (opcional)</label>
        <textarea
          id={`${ids}-notes`}
          className="admin-input"
          rows={3}
          value={form.notes}
          maxLength={LIMITS.maxNotes}
          disabled={busy}
          onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
        />
        <span className={errors.notes ? "admin-msg admin-msg--error" : "admin-field-hint"}>
          {errors.notes ?? "Qué cambia y por qué. Se ven en la lista de versiones."}
        </span>
      </div>
      <div className="admin-check">
        <input
          id={`${ids}-activate`}
          type="checkbox"
          checked={activate}
          disabled={busy}
          onChange={(e) => setActivate(e.target.checked)}
        />
        <label htmlFor={`${ids}-activate`}>Activar al guardar</label>
      </div>
      <div className="admin-row-actions">
        <Button onClick={cancel} disabled={busy}>
          Cancelar
        </Button>
        <Button variant="contained" onClick={() => void save()} disabled={busy || unchanged}>
          {busy ? "Guardando…" : "Guardar versión"}
        </Button>
      </div>
    </section>
  );
};
