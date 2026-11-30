import { Chip } from "@mui/material";
import { useId, useState } from "react";
import { addScopes } from "./connectionForm";

interface ScopesFieldProps {
  scopes: string[];
  disabled: boolean;
  onChange: (scopes: string[]) => void;
}

/** Scopes as chips: type and press Enter (or a comma); several at once separated by spaces. */
export const ScopesField = ({ scopes, disabled, onChange }: ScopesFieldProps) => {
  const id = useId();
  const [draft, setDraft] = useState("");
  const commit = () => {
    if (!draft.trim()) return;
    onChange(addScopes(scopes, draft));
    setDraft("");
  };
  return (
    <div className="admin-field">
      <label htmlFor={id}>Scopes</label>
      {scopes.length > 0 && (
        <div className="admin-chips">
          {scopes.map((scope) => (
            <Chip
              key={scope}
              label={scope}
              size="small"
              variant="outlined"
              disabled={disabled}
              onDelete={() => onChange(scopes.filter((s) => s !== scope))}
            />
          ))}
        </div>
      )}
      <input
        id={id}
        className="admin-input"
        value={draft}
        disabled={disabled}
        placeholder="repo read:org"
        aria-describedby={`${id}-hint`}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === ",") {
            event.preventDefault();
            commit();
          }
        }}
      />
      <span id={`${id}-hint`} className="admin-field-hint">
        Intro o coma para añadir. Hasta 50.
      </span>
    </div>
  );
};
