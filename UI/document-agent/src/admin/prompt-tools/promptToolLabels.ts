// src/admin/prompt-tools/promptToolLabels.ts
import type { PromptTool } from "../../utils/api/promptTools";
import type { BadgeTone } from "../components/StatusBadge";

export type TestState = "ok" | "failed" | "untested";

type Tested = Pick<PromptTool, "version" | "last_test">;

/** The last test counts only for the version it ran on */
export const testState = (tool: Tested): TestState => {
  const test = tool.last_test;
  if (!test || test.version !== tool.version) return "untested";
  return test.ok ? "ok" : "failed";
};

export const testBadge = (tool: Tested): { tone: BadgeTone; text: string } => {
  const state = testState(tool);
  if (state === "ok") return { tone: "ok", text: `✔ Probada v${tool.version}` };
  if (state === "failed") return { tone: "error", text: `✖ Falló v${tool.version}` };
  return { tone: "muted", text: `Sin probar v${tool.version}` };
};

/** Why the tool can't be switched on now, or null. Switching off is always allowed. */
export const enableBlocker = (tool: Tested & Pick<PromptTool, "enabled">, dirty = false): string | null => {
  if (tool.enabled) return null;
  if (dirty) return "Guarda o descarta los cambios antes de activarla.";
  return testState(tool) === "ok" ? null : "Prueba la versión actual antes de activarla.";
};

/** CapabilityError codes a test run can answer with (app/capabilities/gateway.py, prompt_tools.py) */
const TEST_ERRORS: Record<string, string> = {
  failed: "La herramienta falló",
  model: "El modelo no se puede usar",
  data_class: "Datos más restringidos que la herramienta",
  too_large: "Entrada demasiado grande",
  bad_output: "Respuesta no válida",
  bad_arguments: "Argumentos no válidos",
  timeout: "Tiempo agotado",
  not_available: "No disponible",
};

export const testErrorLabel = (code: string) => TEST_ERRORS[code] ?? code;
