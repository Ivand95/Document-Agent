import { useId, useState } from "react";
import type { AgentPromptVersion, StarterPrompt } from "../../utils/api/agentPrompts";
import { StatusBadge } from "../components/StatusBadge";
import { ADDENDUM_STATUS_LABELS, diffAddenda, diffLines, diffStarters, type AddendumDiff } from "./agentPromptLogic";

const rolesText = (starter: StarterPrompt) => (starter.roles.length ? starter.roles.join(", ") : "Todos");

const StarterList = ({ starters, mark }: { starters: StarterPrompt[]; mark?: "+" | "-" }) => (
  <ul className="admin-ap-list">
    {starters.map((starter, index) => (
      <li key={`${index}-${starter.text}`} className={mark ? `admin-ap-line admin-ap-line--${mark === "+" ? "added" : "removed"}` : undefined}>
        {mark ? `${mark} ` : ""}
        {starter.text} <small className="admin-muted">· {rolesText(starter)}</small>
      </li>
    ))}
  </ul>
);

/** Spec C3 «Contenido», with the changes against the active version on demand */
export const VersionContent = ({ version, active }: { version: AgentPromptVersion; active: AgentPromptVersion | null }) => {
  const id = useId();
  const [compare, setCompare] = useState(false);
  const against = active && active.id !== version.id ? active : null;
  const diff = compare && against ? against : null;

  const addenda: AddendumDiff[] = diff
    ? diffAddenda(diff.role_addenda, version.role_addenda)
    : Object.entries(version.role_addenda)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([role, text]) => ({ role, status: "same" as const, text }));
  const starters = diff ? diffStarters(diff.starter_prompts, version.starter_prompts) : null;

  return (
    <section className="admin-card">
      {against && (
        <div className="admin-check">
          <input id={`${id}-compare`} type="checkbox" checked={compare} onChange={(e) => setCompare(e.target.checked)} />
          <label htmlFor={`${id}-compare`}>Ver cambios respecto a la activa (v{against.version})</label>
        </div>
      )}
      <h3>Instrucciones</h3>
      <pre className="admin-ap-text">
        {diff
          ? diffLines(diff.instructions, version.instructions).map((line, index) => (
              <span key={index} className={`admin-ap-line admin-ap-line--${line.kind}`}>
                {line.kind === "added" ? "+ " : line.kind === "removed" ? "- " : "  "}
                {line.text}
                {"\n"}
              </span>
            ))
          : version.instructions}
      </pre>
      <h3>Indicaciones por rol</h3>
      {addenda.length === 0 ? (
        <p className="admin-muted">Sin indicaciones por rol.</p>
      ) : (
        <ul className="admin-ap-list">
          {addenda.map((row) => (
            <li key={row.role}>
              <code>{row.role}</code>{" "}
              {row.status !== "same" && (
                <StatusBadge tone={row.status === "removed" ? "error" : "warn"}>{ADDENDUM_STATUS_LABELS[row.status]}</StatusBadge>
              )}
              <p>{row.text}</p>
            </li>
          ))}
        </ul>
      )}
      <h3>Preguntas sugeridas</h3>
      {starters ? (
        <>
          <p className="admin-field-hint">
            {starters.added.length} añadidas, {starters.removed.length} quitadas
          </p>
          {starters.added.length > 0 && <StarterList starters={starters.added} mark="+" />}
          {starters.removed.length > 0 && <StarterList starters={starters.removed} mark="-" />}
        </>
      ) : version.starter_prompts.length === 0 ? (
        <p className="admin-muted">Sin preguntas sugeridas.</p>
      ) : (
        <StarterList starters={version.starter_prompts} />
      )}
      {version.notes && (
        <>
          <h3>Notas</h3>
          <p style={{ whiteSpace: "pre-wrap" }}>{version.notes}</p>
        </>
      )}
    </section>
  );
};
