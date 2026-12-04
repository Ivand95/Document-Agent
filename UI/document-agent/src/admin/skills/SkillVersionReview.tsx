// src/admin/skills/SkillVersionReview.tsx
import ArrowBack from "@mui/icons-material/ArrowBack";
import { Button, CircularProgress, Tooltip } from "@mui/material";
import { useState, type ReactNode } from "react";
import { Link, Navigate, useParams, useSearchParams } from "react-router";
import { formatBytes } from "../../chat/attachmentRules";
import { activateSkillVersion } from "../../utils/api/skills";
import { apiErrorMessage } from "../../utils/apiError";
import { useAdmin } from "../adminContext";
import { visibleAreas } from "../areas";
import { isUuid } from "../capabilities/capabilityLabels";
import { CodeViewer } from "../code-tools/CodeViewer";
import { shortSha } from "../code-tools/codeToolLabels";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { StatusBadge } from "../components/StatusBadge";
import { formatDateTime } from "../format";
import { binarySize, frontmatterExtras } from "./skillLabels";
import { useSkill, useSkillVersion } from "./useSkills";
import "../components/components.css";
import "../code-tools/code-tools.css";
import "./skills.css";

/** The file the viewer opens when the URL names none */
const MAIN_FILE = "SKILL.md";

/** /admin/skills/:id/versions/:versionId. Keyed so another version starts fresh. */
export const SkillVersionReview = () => {
  const { id = "", versionId = "" } = useParams();
  return <SkillVersionReviewPage key={`${id}:${versionId}`} id={id} versionId={versionId} />;
};

const SkillVersionReviewPage = ({ id, versionId }: { id: string; versionId: string }) => {
  const valid = isUuid(id) && isUuid(versionId);
  const version = useSkillVersion(valid ? versionId : null);
  const skill = useSkill(valid ? id : null);
  const { token, permissions } = useAdmin();
  const canCapabilities = visibleAreas(permissions.admin_areas).some((area) => area.id === "capabilities");
  const [searchParams, setSearchParams] = useSearchParams();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const back = (
    <Link to={`/admin/skills/${id}`} className="admin-back-link">
      <ArrowBack fontSize="small" /> {skill.data?.skill.name ?? "Skill"}
    </Link>
  );

  if (!valid) {
    return (
      <section className="admin-card">
        <Link to="/admin/skills" className="admin-back-link">
          <ArrowBack fontSize="small" /> Skills
        </Link>
        <p className="admin-msg admin-msg--error">La versión no existe.</p>
      </section>
    );
  }
  const v = version.data;
  if (!v) {
    return (
      <section className="admin-card">
        {back}
        {version.error ? (
          <p className="admin-msg admin-msg--error" role="alert">
            {version.error}{" "}
            <Button size="small" onClick={version.reload}>
              Reintentar
            </Button>
          </p>
        ) : (
          <div className="admin-center">
            <CircularProgress size={24} />
          </div>
        )}
      </section>
    );
  }
  // The version belongs to another skill: fix the URL
  if (v.capability_id !== id) {
    const query = searchParams.toString();
    return <Navigate to={`/admin/skills/${v.capability_id}/versions/${v.id}${query ? `?${query}` : ""}`} replace />;
  }

  const fm = v.frontmatter;
  const isActive = skill.data?.skill.config?.active_version === v.version;
  const warnings = v.report.warnings ?? [];
  const binaries = v.files.filter((f) => f.binary);
  const extras = frontmatterExtras(fm);
  // An unknown ?file= falls back to SKILL.md (CodeViewer alone would fall back to the first file)
  const requestedFile = searchParams.get("file");
  const openFile = requestedFile !== null && Object.hasOwn(v.texts, requestedFile) ? requestedFile : MAIN_FILE;

  const activate = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const { data } = await activateSkillVersion(token, v.id);
      skill.setData((prev) => ({ ...prev, skill: data }));
      setNotice(`v${v.version} es ahora la versión activa.`);
      skill.reload();
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      setBusy(false);
      setConfirm(false);
    }
  };

  const fact = (label: string, value: ReactNode) => (
    <>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </>
  );

  return (
    <>
      <section className="admin-card">
        {back}
        <div className="admin-detail-head">
          <div className="admin-ct-head">
            <h2>
              {skill.data?.skill.name ?? fm.title ?? fm.name} · v{v.version}
            </h2>
            {isActive && <StatusBadge tone="ok">Activa</StatusBadge>}
          </div>
          {/* Needs the active version: hidden until the skill has loaded */}
          {!isActive && skill.data && (
            <div className="admin-row-actions">
              <Button size="small" variant="contained" disabled={busy} onClick={() => setConfirm(true)}>
                Activar esta versión
              </Button>
            </div>
          )}
        </div>
        <p className="admin-field-hint">
          {v.source === "builtin" ? "Incluida en la app" : `Subida por ${v.uploaded_by}`} · {formatDateTime(v.uploaded_at)} ·{" "}
          <Tooltip title={v.sha256}>
            <code tabIndex={0}>sha256 {shortSha(v.sha256)}</code>
          </Tooltip>
        </p>
        {skill.error && (
          <p className="admin-msg admin-msg--error" role="alert">
            {skill.error}{" "}
            <Button size="small" onClick={skill.reload}>
              Reintentar
            </Button>
          </p>
        )}
        {notice && (
          <p className="admin-msg admin-msg--ok" role="status">
            {notice}
          </p>
        )}
        {error && (
          <p className="admin-msg admin-msg--error" role="alert">
            {error}
          </p>
        )}
      </section>

      <section className="admin-card">
        <h3>Qué declara</h3>
        <dl className="admin-skill-facts">
          {fact("Nombre", fm.title ? `${fm.title} (${fm.name})` : fm.name)}
          {fact(
            "Descripción",
            <>
              {fm.description}
              <br />
              <small className="admin-muted">Es lo que el agente lee para decidir cuándo usarlo.</small>
            </>,
          )}
          {fact(
            "Capacidades requeridas",
            fm.required_capabilities?.length ? (
              <span className="admin-ct-chips">
                {fm.required_capabilities.map((key) =>
                  canCapabilities ? (
                    <Link key={key} to={`/admin/capabilities/${encodeURIComponent(key)}`} className="admin-link">
                      <code>{key}</code>
                    </Link>
                  ) : (
                    <code key={key}>{key}</code>
                  ),
                )}
              </span>
            ) : (
              "Ninguna"
            ),
          )}
          {fact("Formatos de salida", fm.output_formats?.length ? fm.output_formats.join(", ") : "Los que pida el usuario")}
          {fact("Modelo", fm.model ? <code>{fm.model}</code> : "El del agente")}
          {fm.license !== undefined && fm.license !== null && fact("Licencia", String(fm.license))}
          {fm.version !== undefined && fm.version !== null && fact("Versión declarada", String(fm.version))}
        </dl>
        {Object.keys(extras).length > 0 && (
          <details className="admin-ct-schema">
            <summary>Otras claves del frontmatter</summary>
            <pre>{JSON.stringify(extras, null, 2)}</pre>
          </details>
        )}
      </section>

      <section className="admin-card">
        <h3>Avisos del análisis</h3>
        <p className="admin-field-hint">Los skills no ejecutan código: los avisos señalan texto o archivos que conviene leer.</p>
        {warnings.length === 0 ? (
          <p className="admin-muted">El análisis no encontró nada que revisar.</p>
        ) : (
          <ul className="admin-ct-warnings">
            {warnings.map((warning, index) => (
              <li key={`${index}:${warning}`}>⚠ {warning}</li>
            ))}
          </ul>
        )}
      </section>

      <section className="admin-card">
        <h3>Archivos</h3>
        <CodeViewer
          files={v.texts}
          warnings={[]}
          file={openFile}
          line={null}
          onOpen={(file) => setSearchParams({ file }, { replace: true })}
        />
        {binaries.length > 0 && (
          <>
            <h4>Archivos binarios</h4>
            <ul className="admin-skill-binaries">
              {binaries.map((f) => (
                <li key={f.path}>
                  <span aria-hidden="true">📦</span> <code>{f.path}</code> · {formatBytes(binarySize(f.chars))} ·{" "}
                  <span className="admin-muted">Archivo binario: no se muestra</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <ConfirmDialog
        open={confirm}
        title={`¿Activar v${v.version}?`}
        message="Su nombre, descripción y clase de datos pasan a ser los del skill. La clase de datos nunca baja."
        confirmLabel="Activar"
        busy={busy}
        onCancel={() => setConfirm(false)}
        onConfirm={() => void activate()}
      />
    </>
  );
};
