import { Button } from "@mui/material";
import { useState } from "react";
import { Link } from "react-router";
import { updateCapability, type Capability, type CapabilityDetail, type CapabilityPatch } from "../../utils/api/capabilities";
import { apiErrorMessage } from "../../utils/apiError";
import { useAdmin } from "../adminContext";
import { visibleAreas } from "../areas";
import { JsonField } from "../components/JsonField";
import { isSuperAdmin } from "../components/permissionMatrix/matrixModel";
import { CapabilityFields } from "./CapabilityFields";
import { configErrorField, formConfig, formFromCapability, validateForm, type FormErrors } from "./capabilityForm";
import { sqlErrorField, validateSqlForm, type SqlErrors } from "./sqlForm";
import { WebSearchFields } from "./WebSearchFields";
import { WEB_SEARCH_KEY, validateWebSearchForm, webSearchConfig, webSearchFormFromConfig, type WebSearchErrors } from "./webSearchForm";

const parseObject = (text: string): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } => {
  if (!text.trim()) return { ok: true, value: {} };
  try {
    const value: unknown = JSON.parse(text);
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      return { ok: true, value: value as Record<string, unknown> };
    }
  } catch {
    return { ok: false, error: "No es un JSON válido." };
  }
  return { ok: false, error: "Debe ser un objeto JSON." };
};

interface GeneralTabProps {
  capability: CapabilityDetail;
  onSaved: (capability: Capability) => void;
}

/** Spec §6.3 General: the §6.2 form; native tools edit their config as JSON checked by the backend against their schema; web_search uses
 * WebSearchFields instead. Skills edit only the common fields here (their content has its own editor); prompt tools
 * and code tools are configured in their own editors. */
export const GeneralTab = ({ capability, onSaved }: GeneralTabProps) => {
  const { token, permissions } = useAdmin();
  const superAdmin = isSuperAdmin(permissions.roles);
  const [form, setForm] = useState(() => formFromCapability(capability));
  const [configText, setConfigText] = useState(() => JSON.stringify(capability.config ?? {}, null, 2));
  const [webForm, setWebForm] = useState(() => webSearchFormFromConfig(capability.config ?? {}));
  const [webErrors, setWebErrors] = useState<WebSearchErrors>({});
  const [errors, setErrors] = useState<FormErrors>({});
  const [sqlErrors, setSqlErrors] = useState<SqlErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  if (capability.kind === "prompt_tool" || capability.kind === "code_tool") {
    const open = visibleAreas(permissions.admin_areas).map((area) => area.id);
    return (
      <section className="admin-card">
        <h2>General</h2>
        <p className="admin-muted">Este tipo de capacidad se configura en su propio editor; aquí solo se activa o desactiva.</p>
        {capability.kind === "prompt_tool" && open.includes("prompt_tools") && (
          <Link to={`/admin/prompt-tools/${capability.id}`} className="admin-link">
            Abrir en Herramientas de prompt
          </Link>
        )}
        {capability.kind === "code_tool" && open.includes("code_tools") && (
          <Link to={`/admin/code-tools/${capability.id}`} className="admin-link">
            Abrir en Herramientas de código
          </Link>
        )}
      </section>
    );
  }

  const native = capability.kind === "tool";
  const webSearch = native && capability.key === WEB_SEARCH_KEY;
  const skill = capability.kind === "skill";
  const parsedConfig = parseObject(configText);

  const save = async () => {
    const found = validateForm(form, { creating: false });
    const foundSql = form.kind === "sql" ? validateSqlForm(form.sql) : {};
    setErrors(found);
    setSqlErrors(foundSql);
    const foundWeb = webSearch ? validateWebSearchForm(webForm) : {};
    setWebErrors(foundWeb);
    if (Object.keys(found).length || Object.keys(foundSql).length || Object.keys(foundWeb).length) return;
    if (native && !webSearch && !parsedConfig.ok) return;
    setBusy(true);
    setError(null);
    setSaved(false);
    const body: CapabilityPatch = {
      name: form.name.trim(),
      description: form.description.trim(),
      risk: form.risk,
    };
    // A skill's config belongs to its own editor: the backend rejects it here
    if (!skill) {
      body.config = webSearch
        ? webSearchConfig(webForm)
        : native
          ? (parsedConfig.ok ? parsedConfig.value : capability.config)
          : formConfig(form, capability.config);
    }
    if (form.dataClass !== capability.data_class) body.data_class = form.dataClass;
    try {
      const { data } = await updateCapability(token, capability.id, body);
      onSaved(data);
      setSaved(true);
    } catch (e) {
      const message = apiErrorMessage(e);
      const sqlField = form.kind === "sql" ? sqlErrorField(message) : null;
      const fieldName = native || sqlField ? null : configErrorField(message);
      if (sqlField) setSqlErrors({ [sqlField]: message });
      else if (fieldName) setErrors({ [fieldName]: message });
      else setError(message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="admin-card">
      <h2>General</h2>
      <CapabilityFields
        form={form}
        errors={errors}
        sqlErrors={sqlErrors}
        showSqlAdvanced
        creating={false}
        savedGuard={formFromCapability(capability).guard}
        disabled={busy}
        minDataClass={superAdmin ? null : capability.data_class}
        onChange={(patch) => {
          setForm((current) => ({ ...current, ...patch }));
          setSaved(false);
        }}
      />
      {webSearch && (
        <WebSearchFields
          form={webForm}
          errors={webErrors}
          disabled={busy}
          capabilityId={capability.id}
          onChange={(patch) => {
            setWebForm((current) => ({ ...current, ...patch }));
            setSaved(false);
          }}
        />
      )}
      {native && !webSearch && (
        <JsonField
          label="Configuración (JSON)"
          value={configText}
          onChange={(value) => {
            setConfigText(value);
            setSaved(false);
          }}
          error={parsedConfig.ok ? null : parsedConfig.error}
          hint="Se valida contra el esquema de la herramienta. Sin credenciales: van en Conexiones."
          disabled={busy}
        />
      )}
      {skill ? (
        <p className="admin-muted">El contenido de la skill se configura en su propio editor; aquí solo sus datos comunes.</p>
      ) : (
        !native && capability.kind !== "sql" && <p className="admin-msg admin-msg--warn">Las credenciales van en Conexiones, no aquí.</p>
      )}
      {error && (
        <p className="admin-msg admin-msg--error" role="alert">
          {error}
        </p>
      )}
      {saved && (
        <p className="admin-msg admin-msg--ok" role="status">
          Guardado.
        </p>
      )}
      <div className="admin-actions">
        <Button variant="contained" size="small" onClick={() => void save()} disabled={busy}>
          {busy ? "Guardando…" : "Guardar"}
        </Button>
      </div>
    </section>
  );
};
