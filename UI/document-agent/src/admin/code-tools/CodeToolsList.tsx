// src/admin/code-tools/CodeToolsList.tsx
import { Button } from "@mui/material";
import { useState } from "react";
import { Link } from "react-router";
import type { CodeToolRow } from "../../utils/api/codeTools";
import { DATA_CLASS_LABELS } from "../capabilities/capabilityLabels";
import { DataTable, type Column } from "../components/DataTable";
import { StatusBadge } from "../components/StatusBadge";
import { activeVersionLabel } from "./codeToolLabels";
import { UploadDialog } from "./UploadDialog";
import { useCodeToolList } from "./useCodeTools";
import "../components/components.css";
import "./code-tools.css";

/** Spec §1 "Lista" */
export const CodeToolsList = () => {
  const list = useCodeToolList();
  const [dialog, setDialog] = useState({ open: false, key: 0 });

  const columns: Column<CodeToolRow>[] = [
    {
      key: "name",
      header: "Herramienta",
      render: (row) => (
        <div className="admin-ct-name">
          <Link to={`/admin/code-tools/${row.id}`} className="admin-link">
            {row.name}
          </Link>
          <code>{row.key}</code>
        </div>
      ),
    },
    { key: "active", header: "Versión activa", render: (row) => activeVersionLabel(row) },
    { key: "data", header: "Datos", render: (row) => DATA_CLASS_LABELS[row.data_class] },
    {
      key: "enabled",
      header: "Estado",
      render: (row) => <StatusBadge tone={row.enabled ? "ok" : "muted"}>{row.enabled ? "Activa" : "Inactiva"}</StatusBadge>,
    },
    { key: "versions", header: "Versiones", className: "admin-col-num", render: (row) => row.versions },
    {
      key: "review",
      header: "Por revisar",
      render: (row) =>
        row.awaiting_review.length ? (
          <span className="admin-ct-chips">
            {row.awaiting_review.map((version) => (
              <StatusBadge key={version} tone="warn">
                Por revisar v{version}
              </StatusBadge>
            ))}
          </span>
        ) : (
          "—"
        ),
    },
  ];

  return (
    <section className="admin-card">
      <div className="admin-card-head">
        <h2>Herramientas de código</h2>
        <Button variant="contained" size="small" onClick={() => setDialog((d) => ({ open: true, key: d.key + 1 }))}>
          Subir paquete
        </Button>
      </div>
      <p className="admin-muted">
        Cada paquete subido es una versión nueva que debe aprobar otro administrador de herramientas. Se activan en
        Capacidades.
      </p>
      <DataTable
        columns={columns}
        rows={list.data}
        rowKey={(row) => row.id}
        error={list.error}
        onRetry={list.reload}
        emptyText="Todavía no hay herramientas de código. Sube un paquete con «Subir paquete»."
        caption="Herramientas de código"
      />
      <UploadDialog
        key={dialog.key}
        open={dialog.open}
        onClose={(uploaded) => {
          setDialog((d) => ({ ...d, open: false }));
          if (uploaded) list.reload();
        }}
      />
    </section>
  );
};
