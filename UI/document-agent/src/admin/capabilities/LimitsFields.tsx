import { useId } from "react";
import type { LimitsForm } from "./operationForm";

interface LimitsFieldsProps {
  limits: LimitsForm;
  errors: Partial<Record<keyof LimitsForm, string>>;
  disabled: boolean;
  onChange: (limits: LimitsForm) => void;
}

/** The per-operation limits (timeout, output, rows), as in OperationDialog. */
export const LimitsFields = ({ limits, errors, disabled, onChange }: LimitsFieldsProps) => {
  const base = useId();
  const field = (name: keyof LimitsForm, label: string, hint: string) => {
    const id = `${base}-${name}`;
    return (
      <div className="admin-field">
        <label htmlFor={id}>{label}</label>
        <input
          id={id}
          className="admin-input"
          inputMode="numeric"
          value={limits[name]}
          disabled={disabled}
          aria-invalid={!!errors[name]}
          aria-describedby={`${id}-msg`}
          onChange={(event) => onChange({ ...limits, [name]: event.target.value })}
        />
        <span id={`${id}-msg`} className={errors[name] ? "admin-msg admin-msg--error" : "admin-field-hint"}>
          {errors[name] ?? hint}
        </span>
      </div>
    );
  };
  return (
    <>
      {field("timeout", "Timeout (segundos)", "De 1 a 300. Vacío: el de la capacidad.")}
      {field("maxOutput", "Salida máxima (caracteres)", "De 100 a 200 000. Vacío: sin límite propio.")}
      {field("maxRows", "Filas máximas", "De 1 a 100 000. Vacío: sin límite propio.")}
    </>
  );
};
