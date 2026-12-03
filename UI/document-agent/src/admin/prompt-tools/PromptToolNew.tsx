// src/admin/prompt-tools/PromptToolNew.tsx
import ArrowBack from "@mui/icons-material/ArrowBack";
import { useState } from "react";
import { Link } from "react-router";
import { PromptToolEditor } from "./PromptToolEditor";
import { isDirty, newForm, type PromptToolForm } from "./promptToolForm";
import { LEAVE_MESSAGE, useUnsavedChanges } from "./usePromptTools";
import "../components/components.css";
import "./prompt-tools.css";

/** /admin/prompt-tools/new: the editor in create mode (the test panel waits until the tool exists) */
export const PromptToolNew = () => {
  const [form, setForm] = useState<PromptToolForm>(newForm);
  const dirty = isDirty(null, form);
  useUnsavedChanges(dirty);
  return (
    <>
      <section className="admin-card">
        <Link
          to="/admin/prompt-tools"
          className="admin-back-link"
          onClick={(e) => {
            if (dirty && !window.confirm(LEAVE_MESSAGE)) e.preventDefault();
          }}
        >
          <ArrowBack fontSize="small" /> Herramientas
        </Link>
        <h2>Nueva herramienta de prompt</h2>
        <p className="admin-muted">Se crea desactivada. Pruébala y actívala desde su página.</p>
      </section>
      <PromptToolEditor tool={null} form={form} setForm={setForm} onSaved={() => undefined} onTested={() => undefined} />
    </>
  );
};
