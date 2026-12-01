// src/admin/models/ModelsList.tsx
import { Button } from "@mui/material";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { MAX_QUERY, updateModel, type LlmModel } from "../../utils/api/models";
import { apiErrorMessage } from "../../utils/apiError";
import { useAdmin } from "../adminContext";
import { DataTable, type Column } from "../components/DataTable";
import { Toggle } from "../components/Toggle";
import { AddModelDialog } from "./AddModelDialog";
import { DATA_CLASS_LABELS, PROVIDERS, formatContext, formatPricePair } from "./modelLabels";
import { ENABLED_FILTERS, PAGE_SIZE, parseModelsSearch, toModelsQuery, toSearchParams, type ModelsSearch } from "./modelsSearch";
import { useModelList } from "./useModels";
import "./models.css";

const SEARCH_DELAY_MS = 300;

/** Spec §4 */
export const ModelsList = () => {
  const { token } = useAdmin();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const search = parseModelsSearch(searchParams);
  const list = useModelList(toModelsQuery(search));
  // Keep the previous rows (dimmed) while the next page loads
  const [shown, setShown] = useState(list.data);
  if (list.data && list.data !== shown) setShown(list.data);
  const loading = list.data === null && list.error === null;
  /** What the user is typing; null: the input shows the committed q. Kept after a commit until blur. */
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState({ open: false, key: 0 });
  const searchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(searchTimer.current), []);

  /** Built from this render's params: RR's functional setSearchParams would get the params of the render
   * that created the callback. Folds in a search still being typed. */
  const update = (patch: Partial<ModelsSearch>, { keepDraft = false }: { keepDraft?: boolean } = {}) => {
    clearTimeout(searchTimer.current);
    const pendingQ = draft !== null ? { q: draft } : {};
    if (draft !== null && !keepDraft) setDraft(null);
    setSearchParams(toSearchParams({ ...search, page: 1, ...pendingQ, ...patch }), { replace: true });
  };

  // The timer and the response call the latest render's update
  const latestUpdate = useRef(update);
  useEffect(() => {
    latestUpdate.current = update;
  });

  useEffect(() => {
    if (list.data && list.data.models.length === 0 && search.page > 1 && list.data.total > 0) {
      latestUpdate.current({ page: Math.ceil(list.data.total / PAGE_SIZE) });
    }
  }, [list.data, search.page]);

  const onSearchChange = (value: string) => {
    setDraft(value);
    clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => latestUpdate.current({}, { keepDraft: true }), SEARCH_DELAY_MS);
  };

  const toggle = async (row: LlmModel, enabled: boolean) => {
    setError(null);
    try {
      const { data } = await updateModel(token, row.id, { enabled });
      if (data) {
        list.setData((current) => ({ ...current, models: current.models.map((m) => (m.id === row.id ? data : m)) }));
      } else {
        list.reload();
      }
      return true;
    } catch (e) {
      setError(`${row.name || row.ref}: ${apiErrorMessage(e)}`);
      return false;
    }
  };

  const columns: Column<LlmModel>[] = [
    {
      key: "name",
      header: "Modelo",
      render: (row) => (
        <div className="admin-model-name">
          <Link to={`/admin/models/${row.id}`} className="admin-link">
            {row.name || row.model_id}
          </Link>
          <code>
            {row.ref}
            {row.available ? "" : " · ya no disponible"}
          </code>
        </div>
      ),
    },
    { key: "data", header: "Datos máx.", render: (row) => DATA_CLASS_LABELS[row.max_data_class] },
    {
      key: "caps",
      header: "Tools · JSON",
      render: (row) => `${row.supports_tools ? "✅" : "❌"} ${row.supports_json_schema ? "✅" : "❌"}`,
    },
    {
      key: "price",
      header: "$ in / out (1M)",
      className: "admin-col-num",
      render: (row) => formatPricePair(row.price_in, row.price_out),
    },
    { key: "context", header: "Contexto", className: "admin-col-num", render: (row) => formatContext(row.context_length) },
    {
      key: "enabled",
      header: "Habilitado",
      className: "admin-col-actions",
      render: (row) => (
        <Toggle
          checked={row.enabled}
          disabled={!row.available && !row.enabled}
          label={`Habilitar ${row.name || row.ref}`}
          onChange={(next) => toggle(row, next)}
        />
      ),
    },
  ];

  return (
    <section className="admin-card">
      <div className="admin-card-head">
        <h2>Modelos</h2>
        <Button variant="contained" size="small" onClick={() => setDialog((d) => ({ open: true, key: d.key + 1 }))}>
          + Modelo OpenAI
        </Button>
      </div>
      <p className="admin-muted">
        Lista de modelos permitidos. Quién puede usar cada uno, y con qué presupuesto, se decide en su pestaña «Quién lo
        puede usar».
      </p>
      <div className="admin-filters">
        <select
          className="admin-input"
          aria-label="Filtrar por proveedor"
          value={search.provider ?? ""}
          onChange={(event) => update({ provider: event.target.value || null })}
        >
          <option value="">Todos los proveedores</option>
          {PROVIDERS.map((provider) => (
            <option key={provider.key} value={provider.key}>
              {provider.label}
            </option>
          ))}
        </select>
        <div role="group" aria-label="Filtrar por estado" className="admin-row-actions">
          {ENABLED_FILTERS.map((option) => (
            <Button
              key={option.id}
              size="small"
              variant={search.enabled === option.id ? "contained" : "outlined"}
              aria-pressed={search.enabled === option.id}
              onClick={() => update({ enabled: option.id })}
            >
              {option.label}
            </Button>
          ))}
        </div>
        <input
          type="search"
          className="admin-input"
          placeholder="Buscar por nombre o ID"
          aria-label="Buscar modelos"
          maxLength={MAX_QUERY}
          value={draft ?? search.q}
          onChange={(event) => onSearchChange(event.target.value)}
          onBlur={() => setDraft(null)}
        />
      </div>
      {error && (
        <p className="admin-msg admin-msg--error" role="alert">
          {error}
        </p>
      )}
      <DataTable
        caption="Modelos permitidos"
        columns={columns}
        rows={shown?.models ?? null}
        loading={loading}
        rowKey={(row) => row.id}
        error={list.error}
        onRetry={list.reload}
        emptyText="No hay modelos con estos filtros."
        pagination={{
          offset: (search.page - 1) * PAGE_SIZE,
          limit: PAGE_SIZE,
          total: shown?.total,
          onChange: (offset) => update({ page: offset / PAGE_SIZE + 1 }),
        }}
      />
      <AddModelDialog
        key={dialog.key}
        open={dialog.open}
        onCancel={() => setDialog((d) => ({ ...d, open: false }))}
        onCreated={(model) => navigate(`/admin/models/${model.id}`)}
      />
    </section>
  );
};
