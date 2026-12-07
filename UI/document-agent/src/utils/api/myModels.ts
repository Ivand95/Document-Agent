import { bearer, http } from "../axios";
import type { DataClass } from "./capabilities";

export type ModelAgent = "documents" | "reports";
export type ModelSource = "user" | "department" | "role" | "env";

export interface PickableModel {
  model: string;
  name: string;
  provider: string;
  /** The most restricted data it may read */
  max_data_class: DataClass;
  supports_vision: boolean;
}

export interface MyModelsAgent {
  name: string;
  /** The user's own choice */
  chosen: string | null;
  /** The model they get now for internal data, and why; null: none */
  effective: { model: string; source: ModelSource } | null;
  environment_default: string;
  models: PickableModel[];
}

export interface MyModelsView {
  agents: Partial<Record<ModelAgent, MyModelsAgent>>;
  order: ModelSource[];
}

export const getMyModels = (token: string, signal?: AbortSignal) =>
  http.get<MyModelsView>("/me/models", { ...bearer(token), signal });

export const chooseModel = (token: string, agent: ModelAgent, model: string) =>
  http.put<{ agent: ModelAgent; model: string }>(`/me/models/${agent}`, { model }, bearer(token));

export const clearModel = (token: string, agent: ModelAgent) => http.delete(`/me/models/${agent}`, bearer(token));
