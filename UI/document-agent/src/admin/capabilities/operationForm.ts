import type { OperationLimits } from "../../utils/api/capabilities";

const OPERATION = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/; // app/capabilities/catalog.py OPERATION_PATTERN

export const operationNameError = (name: string): string | null =>
  OPERATION.test(name)
    ? null
    : "Empieza por una letra o un número; hasta 128 caracteres: letras, números, _ . : o -.";

export interface LimitsForm {
  timeout: string;
  maxOutput: string;
  maxRows: string;
}

const RANGES: { field: keyof LimitsForm; key: keyof OperationLimits; min: number; max: number; label: string }[] = [
  { field: "timeout", key: "timeout_seconds", min: 1, max: 300, label: "segundos" },
  { field: "maxOutput", key: "max_output_chars", min: 100, max: 200_000, label: "caracteres" },
  { field: "maxRows", key: "max_rows", min: 1, max: 100_000, label: "filas" },
];

export const limitsToForm = (limits: OperationLimits): LimitsForm => ({
  timeout: limits.timeout_seconds !== undefined ? String(limits.timeout_seconds) : "",
  maxOutput: limits.max_output_chars !== undefined ? String(limits.max_output_chars) : "",
  maxRows: limits.max_rows !== undefined ? String(limits.max_rows) : "",
});

/** Empty fields mean "no limit" and are left out. */
export const formToLimits = (
  form: LimitsForm,
): { ok: true; limits: OperationLimits } | { ok: false; errors: Partial<Record<keyof LimitsForm, string>> } => {
  const limits: OperationLimits = {};
  const errors: Partial<Record<keyof LimitsForm, string>> = {};
  for (const range of RANGES) {
    const raw = form[range.field].trim();
    if (!raw) continue;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < range.min || value > range.max) {
      errors[range.field] = `Entre ${range.min} y ${range.max.toLocaleString("es")} ${range.label}, o vacío.`;
    } else {
      limits[range.key] = value;
    }
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, limits };
};

export const limitsSummary = (limits: OperationLimits): string =>
  [
    limits.timeout_seconds !== undefined ? `${limits.timeout_seconds} s` : null,
    limits.max_output_chars !== undefined ? `${limits.max_output_chars} car.` : null,
    limits.max_rows !== undefined ? `${limits.max_rows} filas` : null,
  ]
    .filter(Boolean)
    .join(" · ") || "—";
