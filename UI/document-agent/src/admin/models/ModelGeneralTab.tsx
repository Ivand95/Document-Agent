// src/admin/models/ModelGeneralTab.tsx
import { Button, Switch } from "@mui/material";
import { useId, useState, type ReactNode } from "react";
import type { DataClass } from "../../utils/api/capabilities";
import { updateModel, type LlmModel } from "../../utils/api/models";
import { apiErrorMessage } from "../../utils/apiError";
import { useAdmin } from "../adminContext";
import { JsonField } from "../components/JsonField";
import { RelativeTime } from "../components/RelativeTime";
import { isSuperAdmin } from "../components/permissionMatrix/matrixModel";
import {
  buildModelPatch,
  dataCollectionLock,
  formFromModel,
  isOpenAI,
  routingErrorField,
  sensitiveLock,
  type ModelForm,
  type ModelFormErrors,
} from "./modelForm";
import { DATA_CLASSES, DATA_CLASS_LABELS, formatContext, formatPricePair } from "./modelLabels";

interface ModelGeneralTabProps {
  model: LlmModel;
  onSaved: (model: LlmModel) => void;
}

/** Spec §5.1. The parent mounts it with key={model.id}. */
export const ModelGeneralTab = ({ model, onSaved }: ModelGeneralTabProps) => {
  const { token, permissions } = useAdmin();
  const superAdmin = isSuperAdmin(permissions.roles);
  const base = useId();
  const [form, setForm] = useState<ModelForm>(() => formFromModel(model));
  const [errors, setErrors] = useState<ModelFormErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const openai = isOpenAI(model);
  const sensitive = sensitiveLock(model, superAdmin);
  const collection = dataCollectionLock(model, superAdmin);

  const change = (patch: Partial<ModelForm>) => {
    setForm((current) => ({ ...current, ...patch }));
    setSaved(false);
  };

  const field = (name: keyof ModelForm, label: string, input: ReactNode, hint?: string | null) => (
    <div className="admin-field">
      <label htmlFor={`${base}-${name}`}>{label}</label>
      {input}
      {(errors[name] || hint) && (
        <span id={`${base}-${name}-msg`} className={errors[name] ? "admin-msg admin-msg--error" : "admin-field-hint"}>
          {errors[name] ?? hint}
        </span>
      )}
    </div>
  );

  const inputProps = (name: keyof ModelForm) => ({
    id: `${base}-${name}`,
    className: "admin-input",
    disabled: busy,
    "aria-invalid": !!errors[name],
    // maxDataClass always renders a hint; the other fields only render the span on error
    "aria-describedby": errors[name] || name === "maxDataClass" ? `${base}-${name}-msg` : undefined,
  });

  const save = async () => {
    const built = buildModelPatch(model, form);
    if (!built.ok) {
      setErrors(built.errors);
      return;
    }
    setErrors({});
    setError(null);
    if (Object.keys(built.patch).length === 0) {
      setSaved(true);
      return;
    }
    setBusy(true);
    setSaved(false);
    try {
      const { data } = await updateModel(token, model.id, built.patch);
      if (!data) {
        setError("El modelo ya no existe.");
        return;
      }
      onSaved(data);
      setSaved(true);
    } catch (e) {
      const message = apiErrorMessage(e);
      if (routingErrorField(message)) setErrors({ advancedRouting: message });
      else setError(message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="admin-card">
      <h2>General</h2>
      <div className="admin-model-fields">
        {openai ? (
          field(
            "name",
            "Nombre",
            <input {...inputProps("name")} value={form.name} maxLength={200} onChange={(e) => change({ name: e.target.value })} />,
          )
        ) : (
          <p className="admin-model-readonly">
            Nombre: {model.name || model.model_id}{" "}
            <span className="admin-field-hint">(viene del proveedor: el descubrimiento lo sobrescribe)</span>
          </p>
        )}
        {field(
          "maxDataClass",
          "Datos máximos",
          <select
            {...inputProps("maxDataClass")}
            value={form.maxDataClass}
            onChange={(e) => change({ maxDataClass: e.target.value as DataClass })}
          >
            {DATA_CLASSES.map((dataClass) => (
              <option key={dataClass} value={dataClass} disabled={dataClass === "sensitive" && sensitive !== null}>
                {DATA_CLASS_LABELS[dataClass]}
              </option>
            ))}
          </select>,
          sensitive ?? "Los datos más restringidos que este modelo puede leer.",
        )}
        {openai ? (
          <>
            {field(
              "priceIn",
              "Precio de entrada (USD / 1M tokens)",
              <input {...inputProps("priceIn")} inputMode="decimal" value={form.priceIn} onChange={(e) => change({ priceIn: e.target.value })} />,
            )}
            {field(
              "priceOut",
              "Precio de salida (USD / 1M tokens)",
              <input {...inputProps("priceOut")} inputMode="decimal" value={form.priceOut} onChange={(e) => change({ priceOut: e.target.value })} />,
            )}
            <div className="admin-check">
              <input
                id={`${base}-tools`}
                type="checkbox"
                checked={form.supportsTools}
                disabled={busy}
                onChange={(e) => change({ supportsTools: e.target.checked })}
              />
              <label htmlFor={`${base}-tools`}>Admite herramientas (tools)</label>
            </div>
            <div className="admin-check">
              <input
                id={`${base}-json`}
                type="checkbox"
                checked={form.supportsJson}
                disabled={busy}
                onChange={(e) => change({ supportsJson: e.target.checked })}
              />
              <label htmlFor={`${base}-json`}>Admite salida JSON con esquema</label>
            </div>
            <div className="admin-check">
              <input
                id={`${base}-vision`}
                type="checkbox"
                checked={form.supportsVision}
                disabled={busy}
                onChange={(e) => change({ supportsVision: e.target.checked })}
              />
              <label htmlFor={`${base}-vision`}>Admite imágenes (visión)</label>
            </div>
            <p className="admin-model-readonly">Contexto: {formatContext(model.context_length)} tokens</p>
          </>
        ) : (
          <>
            <p className="admin-model-readonly">
              $ in / out (1M): {formatPricePair(model.price_in, model.price_out)} · Tools:{" "}
              {model.supports_tools ? "sí" : "no"} · JSON: {model.supports_json_schema ? "sí" : "no"} · Visión: {model.supports_vision ? "sí" : "no"} · Contexto:{" "}
              {formatContext(model.context_length)}
            </p>
            <p className="admin-field-hint">
              Vienen del proveedor · último descubrimiento: <RelativeTime iso={model.discovered_at} />
            </p>
            <div className="admin-model-risk">
              <div className="admin-check">
                <Switch
                  size="small"
                  className="admin-toggle"
                  checked={form.dataCollection}
                  disabled={busy || (collection !== null && !form.dataCollection)}
                  slotProps={{ input: { id: `${base}-collection`, "aria-describedby": `${base}-collection-msg` } }}
                  onChange={(e) => change({ dataCollection: e.target.checked })}
                />
                <label htmlFor={`${base}-collection`}>
                  <strong>Permitir proveedores que recogen datos</strong>
                </label>
              </div>
              <span id={`${base}-collection-msg`} className="admin-field-hint">
                {collection ??
                  "OpenRouter podrá enviar las peticiones a proveedores que guardan o usan los datos. Desactivado por defecto."}
              </span>
              {form.dataCollection && model.routing.data_collection !== "allow" && (
                <p className="admin-msg admin-msg--warn">
                  Al guardar, los datos enviados a este modelo podrán quedar almacenados por terceros.
                </p>
              )}
            </div>
            <JsonField
              label="Avanzado (JSON)"
              value={form.advancedRouting}
              onChange={(value) => change({ advancedRouting: value })}
              error={errors.advancedRouting ?? null}
              hint="Preferencias de enrutamiento de OpenRouter (order, only, ignore, sort, max_price…). Sin data_collection."
              disabled={busy}
            />
          </>
        )}
      </div>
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
