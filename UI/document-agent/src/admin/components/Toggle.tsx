import { Switch } from "@mui/material";
import { useState } from "react";
import "./components.css";

interface ToggleProps {
  checked: boolean;
  /** For screen readers, e.g. "Activar GitHub" */
  label: string;
  disabled?: boolean;
  /** Saves the new value; resolves to true if it was saved. The parent updates `checked` when it is. */
  onChange: (next: boolean) => Promise<boolean>;
}

/** Spec §2.6: switches at once and goes back if the call fails (the parent shows the error). */
export const Toggle = ({ checked, label, disabled = false, onChange }: ToggleProps) => {
  const [pending, setPending] = useState<boolean | null>(null);
  return (
    <Switch
      size="small"
      className="admin-toggle"
      checked={pending ?? checked}
      disabled={disabled}
      slotProps={{ input: { "aria-label": label, "aria-busy": pending !== null } }}
      onChange={(_, next) => {
        if (pending !== null) return;
        setPending(next);
        void onChange(next).finally(() => setPending(null));
      }}
    />
  );
};
