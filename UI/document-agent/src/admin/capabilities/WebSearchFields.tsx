import { useId } from "react";
import { Link } from "react-router";
import type { DataClass } from "../../utils/api/capabilities";
import { DATA_CLASSES, DATA_CLASS_LABELS } from "./capabilityLabels";
import { MAX_RESULTS, raisesExposure, type SearchDepth, type WebSearchErrors, type WebSearchForm } from "./webSearchForm";

interface WebSearchFieldsProps {
  form: WebSearchForm;
  errors: WebSearchErrors;
  disabled: boolean;
  /** The capability's id, for the link to its Conexiones tab */
  capabilityId: string;
  onChange: (patch: Partial<WebSearchForm>) => void;
}

/** The config of the native web search tool (app/capabilities/tools/web_search.py) as a form */
export const WebSearchFields = ({ form, errors, disabled, capabilityId, onChange }: WebSearchFieldsProps) => {
  const base = useId();
  const field = (name: keyof WebSearchForm, label: string, input: React.ReactNode, hint?: string) => {
    const error = errors[name];
    return (
      <div className="admin-field">
        <label htmlFor={`${base}-${name}`}>{label}</label>
        {input}
        {(error || hint) && (
          <span id={`${base}-${name}-msg`} className={error ? "admin-msg admin-msg--error" : "admin-field-hint"}>
            {error ?? hint}
          </span>
        )}
      </div>
    );
  };
  const props = (name: keyof WebSearchForm) => ({
    id: `${base}-${name}`,
    className: "admin-input",
    disabled,
    "aria-invalid": !!errors[name],
    "aria-describedby": errors[name] ? `${base}-${name}-msg` : undefined,
  });

  return (
    <div className="admin-cap-fields">
      <h3>Búsqueda web</h3>
      <p className="admin-muted">
        Necesita una conexión de tipo token con la clave de Tavily (tvly-…). Sin ella, la búsqueda no aparece para nadie.{" "}
        <Link to={`/admin/capabilities/${capabilityId}?tab=connections`} className="admin-link">
          Ir a Conexiones
        </Link>
      </p>
      {field(
        "maxInputDataClass",
        "Datos con los que se puede buscar",
        <select
          {...props("maxInputDataClass")}
          value={form.maxInputDataClass}
          onChange={(e) => onChange({ maxInputDataClass: e.target.value as DataClass })}
        >
          {DATA_CLASSES.map((dataClass) => (
            <option key={dataClass} value={dataClass}>
              {DATA_CLASS_LABELS[dataClass]}
            </option>
          ))}
        </select>,
        "Las consultas se envían a Tavily, fuera de la cooperativa.",
      )}
      {raisesExposure(form) && (
        <p className="admin-msg admin-msg--error" role="status">
          Las consultas podrán redactarse a partir de datos de nivel {DATA_CLASS_LABELS[form.maxInputDataClass].toLowerCase()} y
          saldrán de la cooperativa hacia Tavily. Cámbialo solo si está aprobado.
        </p>
      )}
      {field(
        "searchDepth",
        "Profundidad",
        <select {...props("searchDepth")} value={form.searchDepth} onChange={(e) => onChange({ searchDepth: e.target.value as SearchDepth })}>
          <option value="basic">Básica</option>
          <option value="advanced">Avanzada</option>
        </select>,
      )}
      {field(
        "maxResults",
        "Resultados por búsqueda",
        <input {...props("maxResults")} type="number" min={1} max={MAX_RESULTS} value={form.maxResults} onChange={(e) => onChange({ maxResults: e.target.value })} />,
        `Entre 1 y ${MAX_RESULTS}.`,
      )}
      {field(
        "includeDomains",
        "Solo estos dominios",
        <textarea {...props("includeDomains")} rows={3} value={form.includeDomains} onChange={(e) => onChange({ includeDomains: e.target.value })} />,
        "Uno por línea. Vacío: cualquier dominio.",
      )}
      {field(
        "excludeDomains",
        "Excluir dominios",
        <textarea {...props("excludeDomains")} rows={3} value={form.excludeDomains} onChange={(e) => onChange({ excludeDomains: e.target.value })} />,
        "Uno por línea.",
      )}
    </div>
  );
};
