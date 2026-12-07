// src/admin/models/UsagePage.tsx
import { Button } from "@mui/material";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import type { UsageRow } from "../../utils/api/models";
import { DataTable, type Column } from "../components/DataTable";
import { USAGE_GROUPS, formatCost, formatTokens, providerLabel, shortId, usageGroup } from "./modelLabels";
import { monthLabel, monthOptions, parseUsageSearch, toUsageParams, usageTotals, type UsageSearch } from "./usageSearch";
import { useModelRefs, useUsage } from "./useModels";
import "./models.css";

/** Spec §6 */
export const UsagePage = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const search = parseUsageSearch(searchParams);
  const usage = useUsage(search.month, search.groupBy);
  const group = usageGroup(search.groupBy);
  // Keep the previous rows (dimmed) while the next month/grouping loads
  const [shown, setShown] = useState(usage.data);
  if (usage.data && usage.data !== shown) setShown(usage.data);
  const loading = usage.data === null && usage.error === null;
  const report = shown && shown.group_by === search.groupBy ? shown : null;
  const rows = report?.rows ?? null;
  const totals = rows ? usageTotals(rows) : null;
  // Usage names models by ref; only allowlisted ones have a detail page to link to
  const modelRefs = useModelRefs(
    search.groupBy === "model" && rows ? rows.flatMap((row) => (row.model ? [row.model] : [])) : [],
  );

  const update = (patch: Partial<UsageSearch>) =>
    setSearchParams(toUsageParams({ ...search, ...patch }), { replace: true });

  const renderGroup = (row: UsageRow) => {
    const value = row[search.groupBy] ?? null;
    if (value === null) return <span className="admin-muted">{group.empty}</span>;
    if (search.groupBy === "model") {
      const id = modelRefs.data?.[value];
      if (id === null) {
        return (
          <div className="admin-model-name" title="Llamada directa de un agente: este modelo no está en la lista permitida.">
            <code className="admin-model-ref">{value}</code>
            <small className="admin-muted">Fuera de la lista permitida</small>
          </div>
        );
      }
      // While the refs resolve (or if that failed), link by ref: the detail page looks it up itself
      return (
        <Link to={`/admin/models/${encodeURIComponent(id ?? value)}`} className="admin-link">
          {value}
        </Link>
      );
    }
    if (search.groupBy === "user_id") {
      const name = row.name || row.email;
      if (name) {
        return (
          <div className="admin-model-name">
            <span>{name}</span>
            {row.name && row.email && <code>{row.email}</code>}
          </div>
        );
      }
      // The backend sends both null when the user no longer exists
      if (row.name === null && row.email === null) {
        return (
          <div className="admin-model-name" title={value}>
            <span className="admin-muted">Usuario eliminado</span>
            <code>{shortId(value)}</code>
          </div>
        );
      }
      return <code title={value}>{shortId(value)}</code>;
    }
    if (search.groupBy === "provider") return providerLabel(value);
    return <code>{value}</code>;
  };

  const columns: Column<UsageRow>[] = [
    { key: "group", header: group.label, render: renderGroup },
    { key: "calls", header: "Llamadas", className: "admin-col-num", render: (row) => row.calls.toLocaleString("es") },
    { key: "errors", header: "Errores", className: "admin-col-num", render: (row) => row.errors.toLocaleString("es") },
    {
      key: "tokens",
      header: "Tokens in / out",
      className: "admin-col-num",
      render: (row) => `${formatTokens(row.tokens_in)} / ${formatTokens(row.tokens_out)}`,
    },
    { key: "cost", header: "Coste", className: "admin-col-num", render: (row) => formatCost(row.cost_usd) },
  ];

  return (
    <section className="admin-card">
      <div className="admin-card-head">
        <h2>Uso mensual</h2>
      </div>
      <div className="admin-filters">
        <select
          className="admin-input"
          aria-label="Mes"
          value={search.month}
          onChange={(event) => update({ month: event.target.value })}
        >
          {monthOptions().map((month) => (
            <option key={month} value={month}>
              {monthLabel(month)}
            </option>
          ))}
        </select>
        <div role="group" aria-label="Agrupar por" className="admin-row-actions">
          {USAGE_GROUPS.map((option) => (
            <Button
              key={option.id}
              size="small"
              variant={search.groupBy === option.id ? "contained" : "outlined"}
              aria-pressed={search.groupBy === option.id}
              onClick={() => update({ groupBy: option.id })}
            >
              {option.label}
            </Button>
          ))}
        </div>
      </div>
      {totals && (
        <div className={`admin-usage-totals${loading ? " admin-usage-totals--loading" : ""}`}>
          <div className="admin-usage-total">
            <strong>{formatCost(totals.cost)}</strong>
            <span>Coste total</span>
          </div>
          <div className="admin-usage-total">
            <strong>{totals.calls.toLocaleString("es")}</strong>
            <span>Llamadas</span>
          </div>
          <div className="admin-usage-total">
            <strong>{totals.errors.toLocaleString("es")}</strong>
            <span>Errores</span>
          </div>
        </div>
      )}
      {totals && totals.unpriced > 0 && (
        <p className="admin-msg admin-msg--warn">
          {totals.unpriced.toLocaleString("es")} llamadas sin precio: no suman al coste.
        </p>
      )}
      <DataTable
        caption={`Uso de ${monthLabel(search.month)} por ${group.label.toLowerCase()}`}
        columns={columns}
        rows={rows}
        loading={loading}
        rowKey={(row) => String(row[search.groupBy] ?? "∅")}
        error={usage.error}
        onRetry={usage.reload}
        emptyText="Sin llamadas en este mes."
      />
    </section>
  );
};
