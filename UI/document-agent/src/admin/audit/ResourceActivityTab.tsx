import { useState } from "react";
import { Link } from "react-router";
import { useAdmin } from "../adminContext";
import { visibleAreas } from "../areas";
import { AuditTable } from "./AuditTable";
import { EMPTY_AUDIT_SEARCH, toAuditSearchParams, type AuditSearch } from "./auditSearch";
import { useAuditEntries } from "./useAuditEntries";

interface ResourceActivityTabProps {
  resourceType: string;
  resourceId: string;
  emptyText: string;
}

/** The audit entries about one resource (capability, model, prompt tool…). Render it with a key per
 * resource, so the page starts over. */
export const ResourceActivityTab = ({ resourceType, resourceId, emptyText }: ResourceActivityTabProps) => {
  const { token, permissions } = useAdmin();
  const [page, setPage] = useState(1);
  const search: AuditSearch = { ...EMPTY_AUDIT_SEARCH, resourceType, resourceId, page };
  const { entries, loading, error, reload } = useAuditEntries(token, toAuditSearchParams(search).toString());
  const openAreas = visibleAreas(permissions.admin_areas).map((area) => area.id);
  const auditLink = `/admin/audit?${toAuditSearchParams({ ...search, page: 1 }).toString()}`;

  return (
    <section className="admin-card">
      <div className="admin-card-head">
        <h2>Actividad</h2>
        <Link to={auditLink} className="admin-link">
          Abrir en Auditoría
        </Link>
      </div>
      <AuditTable
        entries={entries}
        loading={loading}
        error={error}
        onRetry={reload}
        page={page}
        onPageChange={setPage}
        openAreas={openAreas}
        emptyText={emptyText}
      />
    </section>
  );
};
