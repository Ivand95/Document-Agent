import type { DataClass } from "../../utils/api/capabilities";
import { DATA_CLASSES } from "./capabilityLabels";

/** The native web search tool (app/capabilities/tools/web_search.py) */
export const WEB_SEARCH_KEY = "web_search";

export type SearchDepth = "basic" | "advanced";

/** Its config (web_search.py CONFIG_SCHEMA) as a form; numbers and domain lists stay as typed text */
export interface WebSearchForm {
  maxInputDataClass: DataClass;
  searchDepth: SearchDepth;
  maxResults: string;
  /** One domain per line */
  includeDomains: string;
  excludeDomains: string;
}

export type WebSearchErrors = Partial<Record<keyof WebSearchForm, string>>;

export const MAX_RESULTS = 8;
const DEFAULT_RESULTS = 5;
const MAX_DOMAINS = 50;
const MAX_DOMAIN_CHARS = 253;

const domainText = (value: unknown) => (Array.isArray(value) ? value.map(String).join("\n") : "");

const domainList = (value: string): string[] => [...new Set(value.split("\n").map((d) => d.trim()).filter(Boolean))];

export const webSearchFormFromConfig = (config: Record<string, unknown>): WebSearchForm => {
  const dataClass = config.max_input_data_class;
  const results = config.max_results;
  return {
    maxInputDataClass: DATA_CLASSES.includes(dataClass as DataClass) ? (dataClass as DataClass) : "public",
    searchDepth: config.search_depth === "advanced" ? "advanced" : "basic",
    maxResults: typeof results === "number" && Number.isInteger(results) && results >= 1 && results <= MAX_RESULTS ? String(results) : String(DEFAULT_RESULTS),
    includeDomains: domainText(config.include_domains),
    excludeDomains: domainText(config.exclude_domains),
  };
};

export const webSearchConfig = (form: WebSearchForm): Record<string, unknown> => ({
  max_input_data_class: form.maxInputDataClass,
  search_depth: form.searchDepth,
  max_results: Number(form.maxResults),
  include_domains: domainList(form.includeDomains),
  exclude_domains: domainList(form.excludeDomains),
});

const domainsError = (value: string): string | null => {
  const domains = domainList(value);
  if (domains.length > MAX_DOMAINS) return `Como máximo ${MAX_DOMAINS} dominios.`;
  if (domains.some((d) => d.length > MAX_DOMAIN_CHARS)) return `Cada dominio puede tener como máximo ${MAX_DOMAIN_CHARS} caracteres.`;
  return null;
};

export const validateWebSearchForm = (form: WebSearchForm): WebSearchErrors => {
  const errors: WebSearchErrors = {};
  const results = Number(form.maxResults);
  if (!form.maxResults.trim() || !Number.isInteger(results) || results < 1 || results > MAX_RESULTS) {
    errors.maxResults = `Entre 1 y ${MAX_RESULTS}.`;
  }
  const include = domainsError(form.includeDomains);
  if (include) errors.includeDomains = include;
  const exclude = domainsError(form.excludeDomains);
  if (exclude) errors.excludeDomains = exclude;
  return errors;
};

/** Queries could then be written from internal or sensitive data, and they leave the company */
export const raisesExposure = (form: WebSearchForm): boolean => form.maxInputDataClass !== "public";
