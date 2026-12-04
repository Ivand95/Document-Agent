import { useId } from "react";
import type { DataClass, Risk } from "../../utils/api/capabilities";
import { DATA_CLASSES, DATA_CLASS_LABELS, GUARD_OPTIONS, RISKS, RISK_LABELS, dataClassLowered } from "./capabilityLabels";
import type { CapabilityForm, FormErrors, Transport } from "./capabilityForm";

interface CapabilityFieldsProps {
  form: CapabilityForm;
  errors: FormErrors;
  creating: boolean;
  disabled: boolean;
  /** A non super admin can't go below this data class (the current one; sensitive when creating) */
  minDataClass: DataClass | null;
  /** The guard saved on the server, to warn when it changes (editing only) */
  savedGuard?: string;
  onChange: (patch: Partial<CapabilityForm>) => void;
}

export const CapabilityFields = ({ form, errors, creating, disabled, minDataClass, savedGuard, onChange }: CapabilityFieldsProps) => {
  const base = useId();
  const field = (name: keyof CapabilityForm, label: string, input: React.ReactNode, hint?: string) => {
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
  const props = (name: keyof CapabilityForm) => ({
    id: `${base}-${name}`,
    className: "admin-input",
    disabled,
    "aria-invalid": !!errors[name],
    "aria-describedby": errors[name] ? `${base}-${name}-msg` : undefined,
  });

  return (
    <div className="admin-cap-fields">
      {creating &&
        field(
          "key",
          "Clave",
          <input {...props("key")} value={form.key} maxLength={63} onChange={(e) => onChange({ key: e.target.value })} />,
          "No se puede cambiar después: los permisos y la auditoría la usan.",
        )}
      {field("name", "Nombre", <input {...props("name")} value={form.name} maxLength={100} onChange={(e) => onChange({ name: e.target.value })} />)}
      {field(
        "description",
        "Descripción",
        <textarea {...props("description")} rows={3} value={form.description} maxLength={2000} onChange={(e) => onChange({ description: e.target.value })} />,
        "El modelo la lee para decidir cuándo usar esta capacidad.",
      )}
      {field(
        "risk",
        "Riesgo",
        <select {...props("risk")} value={form.risk} onChange={(e) => onChange({ risk: e.target.value as Risk })}>
          {RISKS.map((risk) => (
            <option key={risk} value={risk}>
              {RISK_LABELS[risk]}
            </option>
          ))}
        </select>,
      )}
      {field(
        "dataClass",
        "Clase de datos",
        <select {...props("dataClass")} value={form.dataClass} onChange={(e) => onChange({ dataClass: e.target.value as DataClass })}>
          {DATA_CLASSES.map((dataClass) => (
            <option
              key={dataClass}
              value={dataClass}
              disabled={minDataClass !== null && dataClassLowered(dataClass, minDataClass)}
            >
              {DATA_CLASS_LABELS[dataClass]}
            </option>
          ))}
        </select>,
        minDataClass !== null && minDataClass !== "public"
          ? "Decide qué modelos pueden leer el resultado. Solo un super administrador puede bajarla."
          : "Decide qué modelos pueden leer el resultado.",
      )}
      {form.kind === "mcp" && (
        <>
          {field(
            "transport",
            "Transporte",
            <select {...props("transport")} value={form.transport} onChange={(e) => onChange({ transport: e.target.value as Transport })}>
              <option value="streamable_http">HTTP (streamable_http)</option>
              <option value="stdio">Proceso local (stdio)</option>
            </select>,
          )}
          {form.transport === "streamable_http"
            ? field(
                "url",
                "URL del servidor",
                <input {...props("url")} type="url" value={form.url} maxLength={500} placeholder="https://…" onChange={(e) => onChange({ url: e.target.value })} />,
                "https, salvo para servidores locales.",
              )
            : (
              <>
                {field(
                  "command",
                  "Comando",
                  <input {...props("command")} value={form.command} onChange={(e) => onChange({ command: e.target.value })} />,
                  "Solo el nombre del ejecutable, sin rutas.",
                )}
                {field(
                  "args",
                  "Argumentos",
                  <textarea {...props("args")} rows={3} value={form.args} onChange={(e) => onChange({ args: e.target.value })} />,
                  "Uno por línea, hasta 20.",
                )}
              </>
            )}
          {field(
            "guard",
            "Guard de solo lectura",
            <select {...props("guard")} value={form.guard} onChange={(e) => onChange({ guard: e.target.value })}>
              <option value="">Ninguno</option>
              {GUARD_OPTIONS.map((guard) => (
                <option key={guard.id} value={guard.id}>
                  {guard.label} ({guard.id})
                </option>
              ))}
              {[...new Set([savedGuard, form.guard])]
                .filter((id): id is string => !!id && !GUARD_OPTIONS.some((guard) => guard.id === id))
                .map((id) => (
                  <option key={id} value={id}>
                    {id} (no reconocido)
                  </option>
                ))}
            </select>,
            "Comprueba los argumentos de cada llamada y deja que el descubrimiento marque como lectura las herramientas que reconoce. Sin guard, las herramientas nuevas llegan sin marcar como lectura.",
          )}
          {!creating && savedGuard !== undefined && form.guard !== savedGuard && (
            <p className="admin-msg admin-msg--warn" role="status">
              Solo afecta a las herramientas que se descubran a partir de ahora; las ya descubiertas no cambian.
            </p>
          )}
        </>
      )}
      {form.kind === "cli" &&
        field(
          "executable",
          "Ejecutable",
          <input {...props("executable")} value={form.executable} onChange={(e) => onChange({ executable: e.target.value })} />,
          "Solo el nombre del ejecutable, sin rutas.",
        )}
      {(form.kind === "mcp" || form.kind === "cli") &&
        field(
          "timeout",
          "Timeout (segundos)",
          <input {...props("timeout")} inputMode="numeric" value={form.timeout} onChange={(e) => onChange({ timeout: e.target.value })} />,
          "De 1 a 300.",
        )}
    </div>
  );
};
