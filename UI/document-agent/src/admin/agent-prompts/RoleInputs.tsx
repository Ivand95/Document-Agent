// src/admin/agent-prompts/RoleInputs.tsx
import { Button } from "@mui/material";
import { useState } from "react";
import { parseRoleKeys } from "./agentPromptLogic";
import type { RoleOptions } from "./useAgentPrompts";

const RolesError = ({ options }: { options: RoleOptions }) => (
  <p className="admin-msg admin-msg--error" role="alert">
    No se pudieron cargar los roles: {options.error}{" "}
    <Button size="small" onClick={options.reload}>
      Reintentar
    </Button>
  </p>
);

interface RoleKeySelectProps {
  label: string;
  value: string;
  options: RoleOptions;
  /** Roles other rows already use */
  taken: readonly string[];
  disabled?: boolean;
  onChange: (role: string) => void;
}

/** One role key: a select of the roles, or a typed key without the rbac area */
export const RoleKeySelect = ({ label, value, options, taken, disabled, onChange }: RoleKeySelectProps) => {
  if (!options.available) {
    return (
      <input
        className="admin-input"
        aria-label={label}
        value={value}
        placeholder="clave_del_rol"
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  }
  if (options.error && !options.data) return <RolesError options={options} />;
  const roles = options.data ?? [];
  const known = roles.some((role) => role.key === value);
  return (
    <select
      className="admin-input"
      aria-label={label}
      value={value}
      disabled={disabled || options.data === null}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="" disabled>
        {options.data === null ? "Cargando roles…" : "Elige un rol"}
      </option>
      {value && !known && <option value={value}>{value} (no reconocido)</option>}
      {roles.map((role) => (
        <option key={role.key} value={role.key} disabled={role.key !== value && taken.includes(role.key)}>
          {role.name || role.key} ({role.key})
        </option>
      ))}
    </select>
  );
};

interface RoleKeysFieldProps {
  label: string;
  value: string[];
  options: RoleOptions;
  disabled?: boolean;
  onChange: (roles: string[]) => void;
}

/** Several role keys (empty: everyone): checkboxes, or keys typed with commas without the rbac area.
 * Give it a stable React key per row: the typed text is local state. */
export const RoleKeysField = ({ label, value, options, disabled, onChange }: RoleKeysFieldProps) => {
  const [text, setText] = useState(value.join(", "));
  if (!options.available) {
    return (
      <input
        className="admin-input"
        aria-label={label}
        value={text}
        placeholder="clave_rol, otra_clave (vacío: todos)"
        disabled={disabled}
        onChange={(e) => {
          setText(e.target.value);
          onChange(parseRoleKeys(e.target.value));
        }}
      />
    );
  }
  if (options.error && !options.data) return <RolesError options={options} />;
  if (options.data === null) return <span className="admin-muted">Cargando roles…</span>;
  const roles = options.data;
  const unknown = value.filter((key) => !roles.some((role) => role.key === key));
  return (
    <div className="admin-ap-roles" role="group" aria-label={label}>
      {roles.map((role) => (
        <label key={role.key} className="admin-check">
          <input
            type="checkbox"
            checked={value.includes(role.key)}
            disabled={disabled}
            onChange={(e) =>
              onChange(e.target.checked ? [...value, role.key].sort() : value.filter((key) => key !== role.key))
            }
          />
          {role.name || role.key}
        </label>
      ))}
      {unknown.map((key) => (
        <span key={key} className="admin-muted">
          <code>{key}</code> (no reconocido)
        </span>
      ))}
    </div>
  );
};
