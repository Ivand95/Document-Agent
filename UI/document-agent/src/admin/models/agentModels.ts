// src/admin/models/agentModels.ts
import type { AgentKey, AgentModelDefault } from "../../utils/api/agentModels";
import type { LlmModel } from "../../utils/api/models";
import { DATA_CLASS_LABELS } from "../capabilities/capabilityLabels";

/** Models an admin may set as this agent's default (app/providers/agent_models.py validate_default_model):
 * enabled, still offered, JSON schema output, and tools for the reports agent. */
export const eligibleModels = (models: readonly LlmModel[], agent: AgentKey): LlmModel[] =>
  models
    .filter(
      (m) => m.enabled && m.available && m.supports_json_schema && (agent !== "reports" || m.supports_tools),
    )
    .sort((a, b) => a.ref.localeCompare(b.ref));

export const defaultScopeLabel = (row: Pick<AgentModelDefault, "role" | "department">): string => {
  if (row.department !== null) return `Departamento · ${row.department}`;
  if (row.role) return `Rol · ${row.role.name || row.role.key}`;
  return "Rol desconocido";
};

const sortKey = (row: AgentModelDefault) => row.department ?? row.role?.name ?? row.role?.key ?? "";

/** Departments first, then roles, each alphabetically */
export const sortDefaults = (rows: readonly AgentModelDefault[]): AgentModelDefault[] =>
  [...rows].sort((a, b) => {
    const aDepartment = a.department !== null;
    const bDepartment = b.department !== null;
    if (aDepartment !== bDepartment) return aDepartment ? -1 : 1;
    return sortKey(a).localeCompare(sortKey(b), "es");
  });

const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim()
    .toLowerCase();

/** The backend compares departments without accents or case */
export const sameDepartment = (a: string, b: string) => plain(a) === plain(b);

export type DefaultScope = { department: string } | { roleId: string };

/** The agent's row a save on this scope would replace, or null */
export const existingDefault = (
  rows: readonly AgentModelDefault[],
  scope: DefaultScope,
): AgentModelDefault | null =>
  rows.find((row) =>
    "department" in scope
      ? row.department !== null && sameDepartment(row.department, scope.department)
      : row.role?.id === scope.roleId,
  ) ?? null;

export const dataClassWarning = (model: Pick<LlmModel, "max_data_class"> | null | undefined): string | null =>
  model && model.max_data_class !== "sensitive"
    ? `Clase de datos máxima: ${DATA_CLASS_LABELS[model.max_data_class]}. En conversaciones con datos más sensibles se usará el siguiente modelo.`
    : null;
