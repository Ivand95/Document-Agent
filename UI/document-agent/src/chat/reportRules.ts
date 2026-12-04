// src/chat/reportRules.ts
import type { McpToggle, ProgressStep } from "./chatTypes";

export interface StepView {
  text: string;
  /** The step the agent is on now (the last one) */
  current: boolean;
}

const stepText = (content: string) => content.replace(/(…|\.\.\.)\s*$/, "").trim();

/** The waiting bubble's steps: without the trailing «…», consecutive repeats counted once */
export const progressSteps = (events: ProgressStep[]): StepView[] => {
  const texts: string[] = [];
  for (const event of events) {
    const t = stepText(event.content);
    if (t && texts[texts.length - 1] !== t) texts.push(t);
  }
  return texts.map((t, i) => ({ text: t, current: i === texts.length - 1 }));
};

export const unverifiedTitle = (n: number) => (n === 1 ? "⚠ 1 cifra sin verificar" : `⚠ ${n} cifras sin verificar`);

/** The file's absolute URL when it points at our own backend (relative or same origin over http/https); else null */
export const safeFileUrl = (url: string, backendUrl: string | undefined): string | null => {
  if (!url || !backendUrl) return null;
  try {
    const base = new URL(backendUrl);
    const resolved = new URL(url, base);
    const web = resolved.protocol === "http:" || resolved.protocol === "https:";
    return web && resolved.origin === base.origin ? resolved.href : null;
  } catch {
    return null;
  }
};

/** The ➕ button's label: it says how many tools are switched off */
export const toolsOffLabel = (mcps: McpToggle[] | null): string => {
  const off = mcps?.filter((m) => !m.enabled).length ?? 0;
  if (off === 0) return "Más opciones";
  return off === 1 ? "Más opciones (1 herramienta desactivada)" : `Más opciones (${off} herramientas desactivadas)`;
};

/** The file name of a Content-Disposition header (RFC 5987 filename* first), or null */
export const filenameFromDisposition = (header: string | null | undefined): string | null => {
  if (!header) return null;
  const encoded = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(header);
  if (encoded) {
    try {
      return decodeURIComponent(encoded[1].trim().replace(/^"|"$/g, ""));
    } catch {
      // A malformed encoding: fall back to the plain name
    }
  }
  const plain = /filename\s*=\s*"([^"]*)"|filename\s*=\s*([^;]+)/.exec(header);
  const name = (plain?.[1] ?? plain?.[2] ?? "").trim();
  return name || null;
};
