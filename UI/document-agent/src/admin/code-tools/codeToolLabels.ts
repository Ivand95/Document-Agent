// src/admin/code-tools/codeToolLabels.ts
import type { CodeTool, CodeToolVersion, VersionStatus } from "../../utils/api/codeTools";
import type { BadgeTone } from "../components/StatusBadge";

/** app/capabilities/code_tools/package.py MAX_ZIP_BYTES */
export const MAX_ZIP_BYTES = 1024 * 1024;

export const STATUS: Record<VersionStatus, { label: string; tone: BadgeTone }> = {
  pending: { label: "Pendiente de pruebas", tone: "warn" },
  failed: { label: "Pruebas fallidas", tone: "error" },
  validated: { label: "Validada · por revisar", tone: "warn" },
  approved: { label: "Aprobada", tone: "ok" },
  rejected: { label: "Rechazada", tone: "muted" },
};

/** Why this file can't be uploaded, or null (the backend checks it again) */
export const checkZip = (file: { name: string; size: number }): string | null => {
  if (!file.name.toLowerCase().endsWith(".zip")) return "Elige un archivo .zip.";
  if (file.size === 0) return "El archivo está vacío.";
  if (file.size > MAX_ZIP_BYTES) return `El zip supera ${MAX_ZIP_BYTES / 1024} KB.`;
  return null;
};

export const activeVersionLabel = (tool: Pick<CodeTool, "config">) =>
  tool.config?.active_version ? `v${tool.config.active_version}` : "Sin versión aprobada";

/** What the upload dialog says about the new version */
export const uploadSummary = (version: CodeToolVersion): { tone: BadgeTone; text: string } => {
  const v = `v${version.version}`;
  if (version.status === "validated") return { tone: "ok", text: `✔ Validada ${v}: lista para que otro administrador la revise.` };
  if (version.status === "failed") return { tone: "error", text: `✖ Pruebas fallidas ${v}.` };
  if (version.status === "pending") {
    const why = version.runner_error ? ` (${version.runner_error})` : "";
    return { tone: "warn", text: `Pendiente ${v}: el runner no respondió${why}. Vuelve a probarla desde su revisión.` };
  }
  return { tone: STATUS[version.status].tone, text: `${v}: ${STATUS[version.status].label}.` };
};

export const shortSha = (sha: string) => sha.slice(0, 12);
