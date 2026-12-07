import MoreHoriz from "@mui/icons-material/MoreHoriz";
import { Button, IconButton, Menu, MenuItem } from "@mui/material";
import { useCallback, useState } from "react";
import {
  checkConnection,
  clearConnectionSecret,
  deleteConnection,
  updateConnection,
  type CapabilityDetail,
  type Connection,
} from "../../utils/api/capabilities";
import { apiErrorMessage } from "../../utils/apiError";
import { useAdmin } from "../adminContext";
import { adminContainer } from "../components/adminContainer";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { DataTable, type Column } from "../components/DataTable";
import { RelativeTime } from "../components/RelativeTime";
import { StatusBadge } from "../components/StatusBadge";
import { formatDateTime } from "../format";
import { AUTH_TYPE_LABELS, CONNECTION_STATUS, sqlConnectionWarning } from "./capabilityLabels";
import { ConnectionDialog } from "./ConnectionDialog";
import { OAuthDialog } from "./OAuthDialog";
import { SecretDialog } from "./SecretDialog";

type Dialogs =
  | { kind: "edit"; connection: Connection | null }
  | { kind: "secret"; connection: Connection }
  | { kind: "oauth"; connection: Connection }
  | { kind: "clear"; connection: Connection }
  | { kind: "delete"; connection: Connection };

type ConfirmTarget = { kind: "clear" | "delete"; connection: Connection };

const OAUTH_CLOSED = "Se cerró la ventana de autorización. Revisa el estado de la conexión.";

interface ConnectionsTabProps {
  capability: CapabilityDetail;
  /** null while the catalog loads */
  secretsConfigured: boolean | null;
  /** Applies a change to the latest connections (functional, so concurrent calls don't overwrite each other) */
  onChange: (update: (current: Connection[]) => Connection[]) => void;
  /** Reloads the capability (after an OAuth flow, whose result the backend already recorded) */
  onReload: () => void;
}

export const ConnectionsTab = ({ capability, secretsConfigured, onChange, onReload }: ConnectionsTabProps) => {
  const { token } = useAdmin();
  const [dialog, setDialog] = useState<Dialogs | null>(null);
  const [menu, setMenu] = useState<{ anchor: HTMLElement; connection: Connection } | null>(null);
  /** Connections with a call in flight */
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
  /** The last clear/delete confirmation, kept after it closes so its text stays while it fades out */
  const [lastConfirm, setLastConfirm] = useState<ConfirmTarget | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; tone: "ok" | "info" } | null>(null);
  const connections = capability.connections;
  const oauthCapable = capability.kind === "mcp" && (capability.config.transport ?? "streamable_http") === "streamable_http";

  const replace = (saved: Connection) =>
    onChange((current) =>
      current.some((c) => c.id === saved.id)
        ? current.map((c) => (c.id === saved.id ? saved : c))
        : [...current, saved],
    );

  const openConfirm = (target: ConfirmTarget) => {
    setMenu(null);
    setLastConfirm(target);
    setDialog(target);
  };

  const act = async (connection: Connection, action: () => Promise<Connection | null>) => {
    setMenu(null);
    setPending((current) => new Set(current).add(connection.id));
    setError(null);
    setNotice(null);
    try {
      const saved = await action();
      if (saved) replace(saved);
      else onChange((current) => current.filter((c) => c.id !== connection.id));
    } catch (e) {
      setError(`${connection.name}: ${apiErrorMessage(e)}`);
    } finally {
      setPending((current) => {
        const next = new Set(current);
        next.delete(connection.id);
        return next;
      });
      // Close only this connection's confirmation, not a dialog opened meanwhile for something else
      setDialog((d) =>
        d && (d.kind === "clear" || d.kind === "delete") && d.connection?.id === connection.id ? null : d,
      );
    }
  };

  // The backend's callback already recorded the connection's status: re-read it, don't re-check it
  const onOAuthDone = useCallback(
    (connectionId: string, message: string, ok: boolean) => {
      setDialog((d) => (d?.kind === "oauth" && d.connection.id === connectionId ? null : d));
      if (ok) {
        setError(null);
        setNotice({ text: message, tone: "ok" });
      } else {
        setNotice(null);
        setError(message);
      }
      onReload();
    },
    [onReload],
  );

  const onOAuthClosed = useCallback(
    (connectionId: string) => {
      setDialog((d) => (d?.kind === "oauth" && d.connection.id === connectionId ? null : d));
      setError(null);
      setNotice({ text: OAUTH_CLOSED, tone: "info" });
      onReload();
    },
    [onReload],
  );

  const columns: Column<Connection>[] = [
    { key: "name", header: "Nombre", render: (c) => c.name },
    {
      key: "auth",
      header: "Autenticación",
      render: (c) => (
        <div className="admin-cap-name">
          <span>{AUTH_TYPE_LABELS[c.auth_type]}</span>
          {c.scopes.length > 0 && <small>{c.scopes.join(" ")}</small>}
        </div>
      ),
    },
    {
      key: "status",
      header: "Estado",
      render: (c) => (
        <div className="admin-cap-name" title={c.status_detail ?? undefined}>
          <StatusBadge tone={CONNECTION_STATUS[c.status].tone}>{CONNECTION_STATUS[c.status].label}</StatusBadge>
          {c.status_detail && <small>{c.status_detail}</small>}
        </div>
      ),
    },
    { key: "checked", header: "Último chequeo", render: (c) => <RelativeTime iso={c.last_check_at} /> },
    {
      key: "secret",
      header: "Secreto",
      render: (c) =>
        c.auth_type === "none" ? "No necesita" : c.secret_updated_at ? `✔ guardado el ${formatDateTime(c.secret_updated_at)}` : "—",
    },
    {
      key: "actions",
      header: "",
      className: "admin-col-actions",
      render: (c) => (
        <IconButton
          size="small"
          aria-label={`Acciones de ${c.name}`}
          aria-haspopup="menu"
          disabled={pending.has(c.id)}
          onClick={(event) => setMenu({ anchor: event.currentTarget, connection: c })}
        >
          <MoreHoriz fontSize="small" />
        </IconButton>
      ),
    },
  ];

  const current = menu?.connection;
  const confirmBusy = lastConfirm !== null && pending.has(lastConfirm.connection.id);

  return (
    <section className="admin-card">
      <div className="admin-card-head">
        <h2>Conexiones</h2>
        <Button variant="contained" size="small" onClick={() => setDialog({ kind: "edit", connection: null })}>
          + Conexión
        </Button>
      </div>
      <p className="admin-muted">Credenciales y destino con los que la capacidad llama al servicio externo.</p>
      {capability.kind === "sql" && (
        <p className={sqlConnectionWarning(connections) ? "admin-msg admin-msg--warn" : "admin-field-hint"} role="status">
          La base de datos necesita una (y solo una) conexión activa.
        </p>
      )}
      {secretsConfigured === false && (
        <p className="admin-msg admin-msg--warn">Falta CAPABILITY_SECRET_KEY: no se pueden guardar secretos.</p>
      )}
      {notice && (
        <p className={notice.tone === "ok" ? "admin-msg admin-msg--ok" : "admin-msg"} role="status">
          {notice.text}
        </p>
      )}
      {error && (
        <p className="admin-msg admin-msg--error" role="alert">
          {error}
        </p>
      )}
      <DataTable
        caption="Conexiones"
        columns={columns}
        rows={connections}
        rowKey={(c) => c.id}
        emptyText="Esta capacidad no tiene conexiones."
      />
      <Menu
        anchorEl={menu?.anchor ?? null}
        open={menu !== null}
        onClose={() => setMenu(null)}
        container={adminContainer}
        slotProps={{ paper: { className: "admin-menu" } }}
      >
        {current && [
          <MenuItem key="check" onClick={() => void act(current, async () => (await checkConnection(token, current.id)).data)}>
            Health check
          </MenuItem>,
          current.auth_type !== "none" && (
            <MenuItem key="secret" onClick={() => { setMenu(null); setDialog({ kind: "secret", connection: current }); }}>
              {current.has_secret ? "Rotar secreto" : "Guardar secreto"}
            </MenuItem>
          ),
          current.has_secret && (
            <MenuItem key="clear" onClick={() => openConfirm({ kind: "clear", connection: current })}>
              Borrar secreto
            </MenuItem>
          ),
          current.auth_type === "oauth" && oauthCapable && (
            <MenuItem key="oauth" onClick={() => { setMenu(null); setDialog({ kind: "oauth", connection: current }); }}>
              Autorizar con OAuth
            </MenuItem>
          ),
          <MenuItem key="edit" onClick={() => { setMenu(null); setDialog({ kind: "edit", connection: current }); }}>
            Editar
          </MenuItem>,
          <MenuItem
            key="status"
            onClick={() =>
              void act(current, async () =>
                (await updateConnection(token, current.id, { status: current.status === "disabled" ? "unchecked" : "disabled" })).data,
              )
            }
          >
            {current.status === "disabled" ? "Reactivar" : "Desactivar"}
          </MenuItem>,
          <MenuItem key="delete" onClick={() => openConfirm({ kind: "delete", connection: current })}>
            Eliminar
          </MenuItem>,
        ]}
      </Menu>
      {dialog?.kind === "edit" && (
        <ConnectionDialog
          capabilityId={capability.id}
          capabilityKind={capability.kind}
          connection={dialog.connection}
          onCancel={() => setDialog(null)}
          onSaved={(saved) => {
            replace(saved);
            setDialog(null);
          }}
        />
      )}
      {dialog?.kind === "secret" && (
        <SecretDialog
          capabilityKind={capability.kind}
          connection={dialog.connection}
          onCancel={() => setDialog(null)}
          onSaved={(saved) => {
            replace(saved);
            setDialog(null);
            setNotice({ text: `Secreto de «${saved.name}» guardado.`, tone: "ok" });
          }}
        />
      )}
      {dialog?.kind === "oauth" && (
        <OAuthDialog
          connection={dialog.connection}
          onCancel={() => setDialog(null)}
          onDone={onOAuthDone}
          onClosedWithoutResult={onOAuthClosed}
        />
      )}
      <ConfirmDialog
        open={dialog?.kind === "clear"}
        title="¿Borrar secreto?"
        message={`La conexión «${lastConfirm?.connection.name ?? ""}» dejará de funcionar hasta que guardes otro.`}
        confirmLabel="Borrar"
        destructive
        busy={confirmBusy}
        onCancel={() => setDialog(null)}
        onConfirm={() => {
          if (dialog?.kind === "clear") {
            const target = dialog.connection;
            void act(target, async () => (await clearConnectionSecret(token, target.id)).data);
          }
        }}
      />
      <ConfirmDialog
        open={dialog?.kind === "delete"}
        title="¿Eliminar conexión?"
        message={`Se eliminará «${lastConfirm?.connection.name ?? ""}» con su secreto.`}
        confirmLabel="Eliminar"
        destructive
        busy={confirmBusy}
        onCancel={() => setDialog(null)}
        onConfirm={() => {
          if (dialog?.kind === "delete") {
            const target = dialog.connection;
            void act(target, async () => {
              await deleteConnection(token, target.id);
              return null;
            });
          }
        }}
      />
    </section>
  );
};
