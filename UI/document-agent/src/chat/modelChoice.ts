import type { ModelAgent, ModelSource, MyModelsAgent, MyModelsView, PickableModel } from "../utils/api/myModels";

export const SECTION_TITLES: Record<ModelAgent, string> = {
  documents: "Respuestas sobre documentos",
  reports: "Informes",
};

const ORDER: ModelAgent[] = ["documents", "reports"];

export interface ModelSection {
  agent: ModelAgent;
  title: string;
  data: MyModelsAgent;
}

export const sectionsFor = (view: MyModelsView | null): ModelSection[] =>
  view ? ORDER.flatMap((agent) => (view.agents[agent] ? [{ agent, title: SECTION_TITLES[agent], data: view.agents[agent] }] : [])) : [];

export const shortName = (data: MyModelsAgent, ref: string): string =>
  data.models.find((m) => m.model === ref)?.name ?? ref.slice(ref.indexOf(":") + 1);

export const currentModel = (data: MyModelsAgent): string | null => data.chosen ?? data.effective?.model ?? null;

export const selectorLabel = (view: MyModelsView | null): string => {
  const names: string[] = [];
  for (const { data } of sectionsFor(view)) {
    const ref = currentModel(data);
    if (ref) {
      const name = shortName(data, ref);
      if (!names.includes(name)) names.push(name);
    }
  }
  return names.length ? names.join(" / ") : "Modelo";
};

const SOURCE_LABELS: Record<ModelSource, string> = {
  user: "tu elección",
  department: "tu departamento",
  role: "tu rol",
  env: "del sistema",
};

export const sourceLabel = (source: ModelSource): string => SOURCE_LABELS[source] ?? source;

export const defaultLine = (data: MyModelsAgent): string =>
  data.effective
    ? `Ahora: ${shortName(data, data.effective.model)} · ${sourceLabel(data.effective.source)}`
    : "Sin modelo disponible";

export const dataClassNote = (model: PickableModel): string | null =>
  model.max_data_class === "public" ? "Hasta datos públicos" : model.max_data_class === "internal" ? "Hasta datos internos" : null;

/** The summary row of a section (the menu's first view): the user's own model, or the default */
export const selectionSummary = (data: MyModelsAgent): { name: string; desc: string } =>
  data.chosen ? { name: shortName(data, data.chosen), desc: "Tu elección" } : { name: "Predeterminado", desc: defaultLine(data) };
