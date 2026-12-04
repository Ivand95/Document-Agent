// src/admin/skills/SkillsList.tsx
import { Button } from "@mui/material";
import { useState } from "react";
import { Link } from "react-router";
import type { Skill } from "../../utils/api/skills";
import { DataTable, type Column } from "../components/DataTable";
import { StatusBadge } from "../components/StatusBadge";
import { activeVersionText, isBuiltin, newerText } from "./skillLabels";
import { SkillUploadDialog } from "./SkillUploadDialog";
import { useSkillList } from "./useSkills";
import "../components/components.css";
import "../code-tools/code-tools.css";
import "./skills.css";

/** /admin/skills */
export const SkillsList = () => {
  const list = useSkillList();
  const [dialog, setDialog] = useState({ open: false, key: 0 });

  const columns: Column<Skill>[] = [
    {
      key: "name",
      header: "Skill",
      render: (row) => (
        <div className="admin-ct-name">
          <Link to={`/admin/skills/${row.id}`} className="admin-link">
            {row.name}
          </Link>
          <span className="admin-skill-sub">
            <code>{row.key}</code>
            {isBuiltin(row) && <StatusBadge tone="muted">Incluido en la app</StatusBadge>}
          </span>
        </div>
      ),
    },
    {
      key: "active",
      header: "Versión activa",
      render: (row) => {
        const newer = newerText(row);
        return (
          <span className="admin-ct-chips">
            {activeVersionText(row)}
            {newer && <StatusBadge tone="warn">{newer}</StatusBadge>}
          </span>
        );
      },
    },
    {
      key: "enabled",
      header: "Estado",
      render: (row) => (
        <StatusBadge tone={row.enabled ? "ok" : "muted"}>{row.enabled ? "Habilitado" : "Deshabilitado"}</StatusBadge>
      ),
    },
    { key: "versions", header: "Versiones", className: "admin-col-num", render: (row) => row.versions },
  ];

  return (
    <section className="admin-card">
      <div className="admin-card-head">
        <h2>Skills</h2>
        <Button variant="contained" size="small" onClick={() => setDialog((d) => ({ open: true, key: d.key + 1 }))}>
          Subir skill
        </Button>
      </div>
      <p className="admin-muted">
        Procedimientos que sigue el agente de Informes. Cada subida es una versión nueva; se habilitan y se conceden en
        Capacidades.
      </p>
      <DataTable
        columns={columns}
        rows={list.data}
        rowKey={(row) => row.id}
        error={list.error}
        onRetry={list.reload}
        emptyText="Aún no hay skills. Sube un zip con su SKILL.md."
        caption="Skills"
      />
      <SkillUploadDialog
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
