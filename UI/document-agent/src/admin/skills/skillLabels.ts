// src/admin/skills/skillLabels.ts
import type { Skill, SkillFrontmatter } from "../../utils/api/skills";

const MAX_ZIP_BYTES = 5 * 1024 * 1024;

/** The frontmatter keys «Qué declara» shows on their own */
const SHOWN_KEYS = new Set(["name", "description", "title", "required_capabilities", "output_formats", "model", "license", "version"]);

/** «v4 sin activar», «v6 y 2 más sin activar», or null */
export const newerText = (skill: Pick<Skill, "newer_versions">): string | null => {
  const newer = skill.newer_versions;
  if (!newer.length) return null;
  const newest = Math.max(...newer);
  return newer.length === 1 ? `v${newest} sin activar` : `v${newest} y ${newer.length - 1} más sin activar`;
};

export const activeVersionText = (skill: { config: Record<string, unknown> }) => {
  const active = skill.config?.active_version;
  return typeof active === "number" ? `v${active}` : "—";
};

/** Skills shipped with the app: updated with it, never replaced by an upload */
/** Confirmation text for activating a version. A built-in skill goes back to the shipped version on the next app update that changes it. */
export const activateMessage = (builtin: boolean): string =>
  "Su nombre, descripción y clase de datos pasan a ser los del skill. La clase de datos nunca baja." +
  (builtin ? " Al actualizar la app se activará la versión incluida." : "");

export const isBuiltin = (skill: { config: Record<string, unknown> }) => skill.config?.builtin === true;

/** What the upload dialog says after a successful upload */
export const uploadSummary = (result: {
  version: { version: number };
  capability: { name: string; enabled: boolean };
  activated: boolean;
}): string => {
  const v = `v${result.version.version}`;
  if (!result.activated) return `${v} subida sin activar. Revísala y actívala.`;
  const base = `Skill «${result.capability.name}» creado con ${v} activa.`;
  return result.capability.enabled
    ? base
    : `${base} Está deshabilitado: habilítalo en Capacidades para que el agente lo pueda usar.`;
};

/** A binary file's size from its stored length ("base64:" + the data) */
export const binarySize = (chars: number) => Math.floor((Math.max(0, chars - "base64:".length) * 3) / 4);

/** The frontmatter keys not shown elsewhere (shown as JSON) */
export const frontmatterExtras = (frontmatter: SkillFrontmatter): Record<string, unknown> =>
  Object.fromEntries(Object.entries(frontmatter).filter(([key]) => !SHOWN_KEYS.has(key)));

/** Why the chosen file can't be uploaded, or null (the backend checks again) */
export const checkSkillZip = (file: { name: string; size: number }): string | null => {
  if (!file.name.toLowerCase().endsWith(".zip")) return "Elige un archivo .zip.";
  if (file.size === 0) return "El archivo está vacío.";
  if (file.size > MAX_ZIP_BYTES) return "El zip supera 5 MB.";
  return null;
};
