// src/admin/models/modelLabels.ts
import type { ModelDiscoverReport, UsageGroup } from "../../utils/api/models";

export { DATA_CLASSES, DATA_CLASS_LABELS } from "../capabilities/capabilityLabels";

export const PROVIDERS: { key: string; label: string }[] = [
  { key: "openai", label: "OpenAI" },
  { key: "openrouter", label: "OpenRouter" },
];

export const providerLabel = (key: string) => PROVIDERS.find((p) => p.key === key)?.label ?? key;

/** USD per million tokens, without trailing zeros (0.4, 0.075) */
export const formatPrice = (value: number | null) => {
  if (value === null) return "—";
  if (value !== 0 && Math.abs(value) < 0.0001) return "< 0.0001";
  return String(Number(value.toFixed(4)));
};

export const formatPricePair = (priceIn: number | null, priceOut: number | null) =>
  `${formatPrice(priceIn)} / ${formatPrice(priceOut)}`;

const oneDecimal = (value: number) => String(Number(value.toFixed(1)));

/** 999 · 950K · 4.1M */
export const formatTokens = (count: number): string => {
  if (count < 1000) return String(count);
  const thousands = Number((count / 1000).toFixed(1));
  if (thousands < 1000) return `${oneDecimal(thousands)}K`;
  return `${oneDecimal(count / 1_000_000)}M`;
};

export const formatContext = (length: number | null) => (length === null ? "—" : formatTokens(length));

export const formatCost = (usd: number): string => {
  if (usd > 0 && usd < 0.01) return "< $0.01";
  return `$${usd.toFixed(2)}`;
};

export const discoverSummary = (report: ModelDiscoverReport) =>
  `${report.found} encontrados · ${report.added} nuevos (deshabilitados) · ${report.unavailable} ya no disponibles`;

export interface UsageGroupDef {
  id: UsageGroup;
  label: string;
  /** What a row with no value in this field shows */
  empty: string;
}

/** Spec §6, in this order */
export const USAGE_GROUPS: UsageGroupDef[] = [
  { id: "model", label: "Modelo", empty: "— Sin modelo" },
  { id: "user_id", label: "Usuario", empty: "— Sin usuario" },
  { id: "agent_key", label: "Agente", empty: "— Sin agente" },
  { id: "capability_key", label: "Capacidad", empty: "— Sin capacidad" },
  { id: "provider", label: "Proveedor", empty: "— Sin proveedor" },
];

export const usageGroup = (id: UsageGroup): UsageGroupDef => USAGE_GROUPS.find((g) => g.id === id) ?? USAGE_GROUPS[0];

export const shortId = (id: string) => id.slice(0, 8);

/** "<provider>:<model_id>" → its parts (model ids may contain ":" and "/"), or null */
export const splitRef = (ref: string): { provider: string; modelId: string } | null => {
  const colon = ref.indexOf(":");
  if (colon <= 0 || colon === ref.length - 1) return null;
  return { provider: ref.slice(0, colon), modelId: ref.slice(colon + 1) };
};
