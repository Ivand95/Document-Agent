import { useCallback, useId } from "react";
import { listGuards, type DataClass, type Risk } from "../../utils/api/capabilities";
import { useAdmin } from "../adminContext";
import { isSuperAdmin } from "../components/permissionMatrix/matrixModel";
import { useApiResource } from "../useApiResource";
import {
  DATA_CLASSES,
  DATA_CLASS_LABELS,
  RISKS,
  RISK_LABELS,
  dataClassLowered,
  guardHint,
  guardLocked,
  guardOptions,
} from "./capabilityLabels";
import type { CapabilityForm, FormErrors, Transport } from "./capabilityForm";
import { SqlFields } from "./SqlFields";
import type { SqlErrors } from "./sqlForm";

interface CapabilityFieldsProps {
  form: CapabilityForm;
  errors: FormErrors;
  creating: boolean;
  disabled: boolean;
  /** A non super admin can't go below this data class (the current one; sensitive when creating) */
  minDataClass: DataClass | null;
  /** The guard saved on the server, to warn when it changes (editing only) */
  savedGuard?: string;
  sqlErrors?: SqlErrors;
  showSqlAdvanced?: boolean;
  onChange: (patch: Partial<CapabilityForm>) => void;
}

export const CapabilityFields = ({ form, errors, creating, disabled, minDataClass, savedGuard, sqlErrors, showSqlAdvanced, onChange }: CapabilityFieldsProps) => {
  const base = useId();
  const { token, permissions } = useAdmin();
  const loadGuards = useCallback(
    (signal: AbortSignal) => listGuards(token, signal).then(({ data }) => data.guards),
    [token],
  );
  const guards = useApiResource(form.kind === "mcp" ? "guards" : null, loadGuards);
  const guardList = guards.error ? null : guards.data;
  const locked = creating ? null : guardLocked(savedGuard, isSuperAdmin(permissions.roles));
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
            ? (
              <>
                {field(
                  "url",
                  "URL del servidor",
                  <input {...props("url")} type="url" value={form.url} maxLength={500} placeholder="https://…" onChange={(e) => onChange({ url: e.target.value })} />,
                  "https, salvo para servidores locales.",
                )}
                {field(
                  "extraHosts",
                  "Hosts adicionales",
                  <textarea
                    {...props("extraHosts")}
                    rows={3}
                    value={form.extraHosts}
                    placeholder="auth.ejemplo.com"
                    onChange={(e) => onChange({ extraHosts: e.target.value })}
                  />,
                  "Por ejemplo, el servidor OAuth en otro dominio. Hasta 5, uno por línea, sin https:// ni rutas.",
                )}
              </>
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
            <select
              {...props("guard")}
              disabled={disabled || locked !== null}
              value={form.guard}
              onChange={(e) => onChange({ guard: e.target.value })}
            >
              <option value="">Ninguno</option>
              {guardOptions(guardList, savedGuard, form.guard).map((guard) => (
                <option key={guard.id} value={guard.id} disabled={guard.disabled}>
                  {guard.label}
                </option>
              ))}
            </select>,
            locked ?? guardHint(guardList, form.guard),
          )}
          {guards.error && (
            <p className="admin-msg admin-msg--warn" role="status">
              No se pudo cargar la lista de guards.
            </p>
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
      {form.kind === "sql" && (
        <SqlFields
          form={form.sql}
          errors={sqlErrors ?? {}}
          creating={creating}
          showAdvanced={showSqlAdvanced ?? false}
          disabled={disabled}
          onChange={(patch) => onChange({ sql: { ...form.sql, ...patch } })}
        />
      )}
    </div>
  );
};
