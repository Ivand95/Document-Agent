// src/admin/models/ProvidersPage.tsx
import { Button, CircularProgress } from "@mui/material";
import { useState } from "react";
import { Link } from "react-router";
import {
  checkProvider,
  clearProviderKey,
  discoverModels,
  updateProvider,
  type Provider,
} from "../../utils/api/models";
import { apiErrorMessage } from "../../utils/apiError";
import { useAdmin } from "../adminContext";
import { CONNECTION_STATUS } from "../capabilities/capabilityLabels";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { RelativeTime } from "../components/RelativeTime";
import { StatusBadge } from "../components/StatusBadge";
import { Toggle } from "../components/Toggle";
import { discoverSummary } from "./modelLabels";
import { ProviderKeyDialog } from "./ProviderKeyDialog";
import { useProviders } from "./useModels";
import "./models.css";

type Busy = "check" | "discover";
interface CardMessage {
  tone: "ok" | "error";
  text: string;
  /** Show a link to the provider's models (after a discovery) */
  link?: boolean;
}

/** Spec §3 */
export const ProvidersPage = () => {
  const { token } = useAdmin();
  const providers = useProviders();
  const [keyDialog, setKeyDialog] = useState<Provider | null>(null);
  const [confirmClear, setConfirmClear] = useState<Provider | null>(null);
  /** The last provider asked to clear, kept after the dialog closes so its text stays while it fades out */
  const [lastClear, setLastClear] = useState<Provider | null>(null);
  const [clearing, setClearing] = useState(false);
  const [busy, setBusy] = useState<Record<string, Busy | undefined>>({});
  const [messages, setMessages] = useState<
    Record<string, CardMessage | undefined>
  >({});

  const setMessage = (key: string, message: CardMessage | undefined) =>
    setMessages((current) => ({ ...current, [key]: message }));

  if (!providers.data) {
    return (
      <section className="admin-card">
        {providers.error ? (
          <p className="admin-msg admin-msg--error" role="alert">
            {providers.error}{" "}
            <Button size="small" onClick={providers.reload}>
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

  const { providers: list, secrets_configured: secretsConfigured } =
    providers.data;

  const toggle = async (provider: Provider, enabled: boolean) => {
    try {
      const { data } = await updateProvider(token, provider.key, enabled);
      providers.setData((current) => ({
        ...current,
        providers: current.providers.map((p) =>
          p.key === provider.key
            ? {
                ...p,
                enabled: data.enabled,
                updated_at: data.updated_at,
                updated_by: data.updated_by,
              }
            : p,
        ),
      }));
      setMessages((current) =>
        current[provider.key]?.tone === "error"
          ? { ...current, [provider.key]: undefined }
          : current,
      );
      return true;
    } catch (e) {
      setMessage(provider.key, { tone: "error", text: apiErrorMessage(e) });
      return false;
    }
  };

  const run = async (provider: Provider, action: Busy) => {
    setBusy((current) => ({ ...current, [provider.key]: action }));
    setMessage(provider.key, undefined);
    try {
      if (action === "check") {
        const { data } = await checkProvider(token, provider.key);
        if (data) {
          providers.setData((current) => ({
            ...current,
            providers: current.providers.map((p) =>
              p.key === provider.key ? { ...p, connection: data } : p,
            ),
          }));
        }
        providers.reload();
      } else {
        const { data } = await discoverModels(token, provider.key);
        setMessage(provider.key, {
          tone: "ok",
          text: discoverSummary(data),
          link: true,
        });
      }
    } catch (e) {
      setMessage(provider.key, { tone: "error", text: apiErrorMessage(e) });
    } finally {
      setBusy((current) => ({ ...current, [provider.key]: undefined }));
    }
  };

  const clearKey = async () => {
    if (!confirmClear) return;
    setClearing(true);
    try {
      await clearProviderKey(token, confirmClear.key);
      setMessage(confirmClear.key, undefined);
      providers.reload();
    } catch (e) {
      setMessage(confirmClear.key, { tone: "error", text: apiErrorMessage(e) });
    } finally {
      setClearing(false);
      setConfirmClear(null);
    }
  };

  return (
    <>
      {!secretsConfigured && (
        <p className="admin-msg admin-msg--warn">
          Falta CAPABILITY_SECRET_KEY: no se pueden guardar claves.
        </p>
      )}
      {providers.error && (
        <p className="admin-msg admin-msg--error" role="alert">
          {providers.error}
        </p>
      )}
      {list.map((provider) => {
        const connection = provider.connection;
        const status = connection ? CONNECTION_STATUS[connection.status] : null;
        const message = messages[provider.key];
        const working = busy[provider.key];
        return (
          <section key={provider.key} className="admin-card">
            <div className="admin-card-head">
              <h2>{provider.name}</h2>
              <label className="admin-model-head">
                <Toggle
                  checked={provider.enabled}
                  label={`Activar ${provider.name}`}
                  onChange={(next) => toggle(provider, next)}
                />
                {provider.enabled ? "Activo" : "Apagado"}
              </label>
            </div>
            {!provider.runtime_enabled && (
              <p className="admin-msg admin-msg--warn">
                ⚠ OPENROUTER_ENABLED=false en el servidor: aunque lo actives
                aquí no hará llamadas.
              </p>
            )}
            {provider.key === "openai" ? (
              <p className="admin-provider-line">
                Clave: variable de entorno (LLM_SERVICE_API_KEY). Los modelos de
                OpenAI se añaden a mano en la lista.
              </p>
            ) : (
              <>
                <p className="admin-provider-line">
                  Clave:{" "}
                  {connection?.has_secret ? (
                    <>
                      ✔ guardada{" "}
                      <RelativeTime iso={connection.secret_updated_at} />
                    </>
                  ) : (
                    "sin clave"
                  )}
                </p>
                {connection && status && (
                  <p className="admin-provider-line">
                    Estado:{" "}
                    <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
                    {connection.status_detail
                      ? ` ${connection.status_detail}`
                      : ""}
                    {connection.last_check_at && (
                      <>
                        {" · "}
                        <RelativeTime iso={connection.last_check_at} />
                      </>
                    )}
                  </p>
                )}
                <div className="admin-row-actions" style={{ marginTop: "2em" }}>
                  <Button
                    size="small"
                    variant="outlined"
                    disabled={!secretsConfigured}
                    onClick={() => setKeyDialog(provider)}
                  >
                    {provider.has_key ? "Cambiar clave" : "Guardar clave"}
                  </Button>
                  {provider.has_key && (
                    <Button
                      size="small"
                      color="error"
                      onClick={() => {
                        setLastClear(provider);
                        setConfirmClear(provider);
                      }}
                    >
                      Borrar clave
                    </Button>
                  )}
                  <Button
                    size="small"
                    disabled={!!working || !provider.has_key}
                    onClick={() => void run(provider, "check")}
                  >
                    {working === "check" ? "Comprobando…" : "Comprobar"}
                  </Button>
                  <Button
                    size="small"
                    disabled={!!working}
                    onClick={() => void run(provider, "discover")}
                  >
                    {working === "discover"
                      ? "Descubriendo…"
                      : "Descubrir modelos"}
                  </Button>
                </div>
              </>
            )}
            {message && (
              <p
                className={`admin-msg admin-msg--${message.tone}`}
                role={message.tone === "error" ? "alert" : "status"}
              >
                {message.text}{" "}
                {message.link && (
                  <Link
                    to={`/admin/models?provider=${encodeURIComponent(provider.key)}`}
                    className="admin-link"
                  >
                    Ver modelos
                  </Link>
                )}
              </p>
            )}
          </section>
        );
      })}
      {keyDialog && (
        <ProviderKeyDialog
          provider={keyDialog}
          onCancel={() => setKeyDialog(null)}
          onSaved={() => {
            setMessage(keyDialog.key, { tone: "ok", text: "Clave guardada." });
            setKeyDialog(null);
            providers.reload();
          }}
        />
      )}
      <ConfirmDialog
        open={confirmClear !== null}
        title="¿Borrar la clave?"
        message={`Sin clave, ${lastClear?.name ?? "el proveedor"} no podrá hacer llamadas.`}
        confirmLabel="Borrar"
        destructive
        busy={clearing}
        onCancel={() => setConfirmClear(null)}
        onConfirm={() => void clearKey()}
      />
    </>
  );
};
