// src/admin/models/modelRefs.ts
import { MAX_QUERY, listModels, type LlmModel, type ModelsQuery } from "../../utils/api/models";
import { splitRef } from "./modelLabels";

/** The list query that finds a ref ("provider:model_id"): its provider, enabled or not, searched by a prefix of
 * its model id (the backend caps q at MAX_QUERY characters; model ids go up to 150). Null: not a ref. */
export const refSearch = (ref: string): ModelsQuery | null => {
  const parts = splitRef(ref);
  if (!parts) return null;
  return { provider: parts.provider, enabled: null, q: parts.modelId.slice(0, MAX_QUERY), limit: 500, offset: 0 };
};

/** The search matches substrings of the model id or name: only the exact ref counts. */
export const matchRef = (models: LlmModel[], ref: string): LlmModel | null =>
  models.find((m) => m.ref === ref) ?? null;

/** The allowlisted model with this ref, or null (not a ref, deleted, or never allowlisted: e.g. the
 * documents and calls agents call OpenAI directly, and their usage rows name models outside the list). */
export const findModelByRef = async (token: string, ref: string, signal?: AbortSignal): Promise<LlmModel | null> => {
  const query = refSearch(ref);
  if (!query) return null;
  const { data } = await listModels(token, query, signal);
  return matchRef(data.models, ref);
};

/** Each distinct ref → its model id, or null when the allowlist doesn't have it. Rejects if any lookup fails. */
export const resolveRefs = async (
  refs: string[],
  find: (ref: string) => Promise<LlmModel | null>,
): Promise<Record<string, string | null>> => {
  const distinct = [...new Set(refs)];
  const found = await Promise.all(distinct.map((ref) => find(ref)));
  return Object.fromEntries(distinct.map((ref, i) => [ref, found[i]?.id ?? null]));
};
