// src/admin/prompt-tools/PromptToolsList.tsx
import { Button, Tooltip } from "@mui/material";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { updatePromptTool, type PromptTool } from "../../utils/api/promptTools";
import { apiErrorMessage } from "../../utils/apiError";
import { useAdmin } from "../adminContext";
import { DATA_CLASS_LABELS } from "../capabilities/capabilityLabels";
import { DataTable, type Column } from "../components/DataTable";
import { StatusBadge } from "../components/StatusBadge";
import { Toggle } from "../components/Toggle";
import { enableBlocker, testBadge } from "./promptToolLabels";
import { usePromptToolList } from "./usePromptTools";
import "../components/components.css";
import "./prompt-tools.css";

/** Spec §1 */
export const PromptToolsList = () => {
  const { token } = useAdmin();
  const navigate = useNavigate();
  const list = usePromptToolList();
  const [error, setError] = useState<string | null>(null);

  const toggle = async (row: PromptTool, enabled: boolean) => {
    setError(null);
    try {
      const { data } = await updatePromptTool(token, row.id, { enabled });
      list.setData((current) => current.map((tool) => (tool.id === row.id ? data : tool)));
      return true;
    } catch (e) {
      setError(`${row.name}: ${apiErrorMessage(e)}`);
      return false;
    }
  };

  const columns: Column<PromptTool>[] = [
    {
      key: "name",
      header: "Herramienta",
      render: (row) => (
        <div className="admin-pt-name">
          <Link to={`/admin/prompt-tools/${row.id}`} className="admin-link">
            {row.name}
          </Link>
          <code>{row.key}</code>
        </div>
      ),
    },
    { key: "model", header: "Modelo", render: (row) => <code>{row.config.model}</code> },
    { key: "data", header: "Datos", render: (row) => DATA_CLASS_LABELS[row.data_class] },
    { key: "version", header: "Versión", render: (row) => `v${row.version}` },
    {
      key: "test",
      header: "Prueba",
      render: (row) => {
        const badge = testBadge(row);
        return <StatusBadge tone={badge.tone}>{badge.text}</StatusBadge>;
      },
    },
    {
      key: "enabled",
      header: "Activa",
      className: "admin-col-actions",
      render: (row) => {
        const blocker = enableBlocker(row);
        const toggleEl = (
          <Toggle checked={row.enabled} disabled={blocker !== null} label={`Activar ${row.name}`} onChange={(next) => toggle(row, next)} />
        );
        return blocker ? (
          <Tooltip title={blocker}>
            <span>{toggleEl}</span>
          </Tooltip>
        ) : (
          toggleEl
        );
      },
    },
  ];

  const create = (
    <Button variant="contained" size="small" onClick={() => navigate("/admin/prompt-tools/new")}>
      + Herramienta
    </Button>
  );

  return (
    <section className="admin-card">
      <div className="admin-card-head">
        <h2>Herramientas de prompt</h2>
        {create}
      </div>
      <p className="admin-muted">
        Herramientas hechas con una plantilla y un modelo, sin código. Se crean desactivadas y solo se pueden activar
        cuando su versión actual pasó una prueba.
      </p>
      {error && (
        <p className="admin-msg admin-msg--error" role="alert">
          {error}
        </p>
      )}
      <DataTable
        columns={columns}
        rows={list.data}
        rowKey={(row) => row.id}
        error={list.error}
        onRetry={list.reload}
        emptyText="Todavía no hay herramientas de prompt. Crea la primera con «+ Herramienta»."
        caption="Herramientas de prompt"
      />
    </section>
  );
};
