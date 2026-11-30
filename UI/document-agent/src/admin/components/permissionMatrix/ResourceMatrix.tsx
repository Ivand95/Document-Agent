import MoreHoriz from "@mui/icons-material/MoreHoriz";
import { Button, CircularProgress, IconButton, ToggleButton, ToggleButtonGroup } from "@mui/material";
import { useCallback, useId, useState } from "react";
import { Link } from "react-router";
import { deletePermission, listResourcePermissions, setPermission, type Role } from "../../../utils/api/rbac";
import { apiErrorMessage } from "../../../utils/apiError";
import { useAdmin } from "../../adminContext";
import { useRoles } from "../../rbac/useRbacData";
import { useApiResource } from "../../useApiResource";
import { StatusBadge } from "../StatusBadge";
import "../components.css";
import { BudgetField } from "./BudgetField";
import { ConstraintsDialog } from "./ConstraintsDialog";
import {
  applyChange,
  budgetText,
  changeFor,
  constraintBadges,
  constraintsChange,
  isSuperAdmin,
  restoreRule,
  settleRule,
  type CellValue,
  type MatrixChange,
  type MatrixGroupDef,
} from "./matrixModel";
import { buildResourceRows, directUserCount, withSubject, type MatrixResource, type ResourceRow } from "./resourceModel";

interface ResourceMatrixProps {
  resource: MatrixResource & { label: string };
}

/** Spec §4.3, resource mode ("Quién la puede usar"): one row per role, the same three-state control and
 * calls as the role's own matrix, for a fixed resource. Needs the rbac area. */
export const ResourceMatrix = ({ resource }: ResourceMatrixProps) => {
  const { type, id, action, label } = resource;
  const { token, permissions } = useAdmin();
  const superAdmin = isSuperAdmin(permissions.roles);
  const denyHintId = useId();
  const roles = useRoles();
  const load = useCallback(
    (signal: AbortSignal) => listResourcePermissions(token, type, signal).then(({ data }) => data.permissions),
    [token, type],
  );
  const rules = useApiResource(`${type}:${id}`, load);
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  /** The row whose constraints are open in "Avanzado" */
  const [advanced, setAdvanced] = useState<ResourceRow | null>(null);
  const group: MatrixGroupDef = { type, label, action };

  const run = async (role: Role, row: ResourceRow, change: MatrixChange): Promise<string | null> => {
    if (change.kind === "none") return null;
    const before = row.rule;
    setError(null);
    setPending((current) => new Set(current).add(role.id));
    rules.setData((current) => withSubject(current, role.id, (mine) => applyChange(mine, change)));
    try {
      if (change.kind === "delete") {
        await deletePermission(token, change.rule.id);
      } else {
        const { data } = await setPermission(token, change.body);
        rules.setData((current) => withSubject(current, role.id, (mine) => settleRule(mine, data)));
      }
      return null;
    } catch (e) {
      rules.setData((current) => withSubject(current, role.id, (mine) => restoreRule(mine, type, id, action, before)));
      const failure = apiErrorMessage(e);
      setError(`${role.name}: ${failure}`);
      return failure;
    } finally {
      setPending((current) => {
        const next = new Set(current);
        next.delete(role.id);
        return next;
      });
    }
  };

  if (!roles.data || !rules.data) {
    const loadError = roles.error ?? rules.error;
    return loadError ? (
      <p className="admin-msg admin-msg--error" role="alert">
        {loadError}{" "}
        <Button
          size="small"
          onClick={() => {
            roles.reload();
            rules.reload();
          }}
        >
          Reintentar
        </Button>
      </p>
    ) : (
      <div className="admin-center">
        <CircularProgress size={24} />
      </div>
    );
  }

  const rows = buildResourceRows(roles.data, rules.data, { type, id, action }, superAdmin);
  const direct = directUserCount(rules.data, { type, id, action });

  return (
    <div className="admin-matrix">
      <span id={denyHintId} className="admin-visually-hidden">
        Anula cualquier permiso de otro rol
      </span>
      {error && (
        <p className="admin-msg admin-msg--error" role="alert">
          {error}
        </p>
      )}
      <div className="admin-table-wrap admin-table-wrap--full">
        <table className="admin-table admin-matrix-table">
          <caption className="admin-visually-hidden">Permisos de cada rol sobre {label}</caption>
          <thead>
            <tr>
              <th scope="col">Rol</th>
              <th scope="col">Permiso</th>
              <th scope="col" className="admin-col-actions">
                <span className="admin-visually-hidden">Más opciones</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const busy = pending.has(row.role.id);
              const subject = { type: "role" as const, id: row.role.id };
              const cell = { id, rule: row.rule };
              const lockId = `${denyHintId}-lock-${row.role.id}`;
              return (
                <tr key={row.role.id}>
                  <td>
                    <div className="admin-matrix-resource">
                      <Link to={`/admin/rbac/roles/${row.role.id}`} className="admin-link">
                        {row.role.name}
                      </Link>
                      <code>{row.role.key}</code>
                      {row.wildcard && (
                        <StatusBadge tone="muted">
                          Todos (*): {row.wildcard.effect === "allow" ? "Permitir" : "Denegar"}
                        </StatusBadge>
                      )}
                      {row.rule &&
                        constraintBadges(row.rule.constraints).map((badge) => (
                          <span key={badge} className="admin-matrix-badge">
                            {badge}
                          </span>
                        ))}
                    </div>
                  </td>
                  <td>
                    <div className="admin-matrix-cell">
                      <ToggleButtonGroup
                        exclusive
                        size="small"
                        value={row.value}
                        disabled={row.lockReason !== null}
                        aria-disabled={busy || undefined}
                        aria-busy={busy || undefined}
                        aria-label={`Permiso de ${row.role.name} sobre ${label}`}
                        aria-describedby={row.lockReason !== null ? lockId : undefined}
                        className="admin-matrix-toggle"
                        title={row.lockReason ?? undefined}
                        onChange={(_, value: CellValue | null) => {
                          if (!value || busy) return;
                          void run(row.role, row, changeFor(subject, group, cell, value));
                        }}
                      >
                        <ToggleButton value="none" aria-label="Sin regla">
                          —
                        </ToggleButton>
                        <ToggleButton value="allow" className="admin-matrix-allow">
                          Permitir
                        </ToggleButton>
                        <ToggleButton
                          value="deny"
                          className="admin-matrix-deny"
                          title="Anula cualquier permiso de otro rol"
                          aria-describedby={denyHintId}
                        >
                          Denegar
                        </ToggleButton>
                      </ToggleButtonGroup>
                      {type === "model" && row.value === "allow" && row.rule && (
                        <BudgetField
                          key={`${row.role.id}:${budgetText(row.rule.constraints)}`}
                          resourceLabel={`${label} (${row.role.name})`}
                          constraints={row.rule.constraints}
                          disabled={row.lockReason !== null || busy}
                          onSave={(constraints) =>
                            run(row.role, row, constraintsChange(subject, group, cell, constraints))
                          }
                        />
                      )}
                      {row.lockReason !== null && (
                        <span id={lockId} className="admin-visually-hidden">
                          {row.lockReason}
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="admin-col-actions">
                    <IconButton
                      size="small"
                      title="Avanzado"
                      aria-label={`Restricciones de ${row.role.name}`}
                      disabled={!row.rule || busy}
                      onClick={() => setAdvanced(row)}
                    >
                      <MoreHoriz fontSize="small" />
                    </IconButton>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="admin-muted">
        Un permiso directo de un usuario gana a los de sus roles.
        {direct > 0 &&
          ` ${direct === 1 ? "1 usuario tiene" : `${direct} usuarios tienen`} un permiso directo sobre esto: se ve en la ficha de cada usuario (Permisos directos).`}
      </p>
      {advanced && (
        <ConstraintsDialog
          key={advanced.role.id}
          title={advanced.role.name}
          constraints={advanced.rule?.constraints ?? {}}
          readOnly={advanced.lockReason !== null}
          onClose={() => setAdvanced(null)}
          onSave={async (constraints) => {
            const failure = await run(
              advanced.role,
              advanced,
              constraintsChange(
                { type: "role", id: advanced.role.id },
                group,
                { id, rule: advanced.rule },
                constraints,
              ),
            );
            if (!failure) setAdvanced(null);
            return failure;
          }}
        />
      )}
    </div>
  );
};
