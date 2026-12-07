// src/admin/code-tools/VersionReview.tsx
import ArrowBack from "@mui/icons-material/ArrowBack";
import { Button, CircularProgress, Tooltip } from "@mui/material";
import { useState, type ReactNode } from "react";
import { Link, Navigate, useParams, useSearchParams } from "react-router";
import {
  approveVersion,
  rejectVersion,
  retestVersion,
  rollbackCodeTool,
} from "../../utils/api/codeTools";
import { apiErrorMessage } from "../../utils/apiError";
import { useAdmin } from "../adminContext";
import { DATA_CLASS_LABELS, isUuid } from "../capabilities/capabilityLabels";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { isSuperAdmin } from "../components/permissionMatrix/matrixModel";
import { StatusBadge } from "../components/StatusBadge";
import { formatDateTime } from "../format";
import { CodeViewer } from "./CodeViewer";
import {
  canReview,
  parseWarning,
  retryLabel,
  testSummary,
  versionActions,
} from "./codeReview";
import { STATUS, shortSha } from "./codeToolLabels";
import { ReviewDialog } from "./ReviewDialog";
import { useCodeToolVersion, useCodeToolVersions } from "./useCodeTools";
import "../components/components.css";
import "./code-tools.css";

/** /admin/code-tools/:id/versions/:versionId. Keyed so another version starts fresh. */
export const VersionReview = () => {
  const { id = "", versionId = "" } = useParams();
  return (
    <VersionReviewPage
      key={`${id}:${versionId}`}
      id={id}
      versionId={versionId}
    />
  );
};

const VersionReviewPage = ({
  id,
  versionId,
}: {
  id: string;
  versionId: string;
}) => {
  const valid = isUuid(id) && isUuid(versionId);
  const version = useCodeToolVersion(valid ? versionId : null);
  const tool = useCodeToolVersions(valid ? id : null);
  const { token, permissions } = useAdmin();
  const [searchParams, setSearchParams] = useSearchParams();
  const [review, setReview] = useState<"approve" | "reject" | null>(null);
  const [jump, setJump] = useState(0);
  const [confirmRollback, setConfirmRollback] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const back = (
    <Link to={`/admin/code-tools/${id}`} className="admin-back-link">
      <ArrowBack fontSize="small" /> {tool.data?.tool.name ?? "Herramienta"}
    </Link>
  );

  if (!valid) {
    return (
      <section className="admin-card">
        <Link to="/admin/code-tools" className="admin-back-link">
          <ArrowBack fontSize="small" /> Herramientas de código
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
  if (v.capability_id !== id) {
    const query = searchParams.toString();
    return (
      <Navigate
        to={`/admin/code-tools/${v.capability_id}/versions/${v.id}${query ? `?${query}` : ""}`}
        replace
      />
    );
  }

  const active = tool.data?.tool.config?.active_version;
  // Rollback needs the active version: hidden until the tool has loaded
  const actions = {
    ...versionActions(v, active),
    ...(tool.data ? {} : { rollback: false }),
  };
  const access = canReview(
    v,
    permissions.user_id,
    isSuperAdmin(permissions.roles),
  );
  const reviewBlock = access.blocked;
  const warnings = v.report.warnings ?? [];
  const tests = v.report.tests;
  const summary = testSummary(v.report);
  const lineParam = Number(searchParams.get("line"));
  const line = Number.isInteger(lineParam) && lineParam > 0 ? lineParam : null;
  const manifest = v.manifest;

  const openFile = (file: string, target: number | null) => {
    const next: Record<string, string> = { file };
    if (target !== null) next.line = String(target);
    setJump((n) => n + 1);
    setSearchParams(next, { replace: true });
  };

  const act = async (run: () => Promise<string | null>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      setNotice(await run());
      version.reload();
      tool.reload();
      return true;
    } catch (e) {
      setError(apiErrorMessage(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const submitReview = async (note: string | null) => {
    if (!review) return;
    const mode = review;
    const ok = await act(async () => {
      if (mode === "approve") {
        const { data } = await approveVersion(token, v.id, note);
        tool.setData((prev) => ({ ...prev, tool: data }));
        version.setData((prev) => ({ ...prev, status: "approved" }));
        return `v${v.version} aprobada y activa. Actívala en Capacidades si aún no lo está.`;
      }
      const { data } = await rejectVersion(token, v.id, note);
      version.setData((prev) => ({ ...data, files: prev.files }));
      return `v${v.version} rechazada.`;
    });
    if (ok) setReview(null);
  };

  const retest = () =>
    void act(async () => {
      const { data } = await retestVersion(token, v.id);
      version.setData((prev) => ({ ...data, files: prev.files }));
      return data.runner_error
        ? `El runner sigue sin responder: ${data.runner_error}`
        : `Pruebas ejecutadas: ${STATUS[data.status].label}.`;
    });

  const rollback = async () => {
    await act(async () => {
      const { data } = await rollbackCodeTool(token, id, v.version);
      tool.setData((prev) => ({ ...prev, tool: data }));
      return `v${v.version} es ahora la versión activa.`;
    });
    setConfirmRollback(false);
  };

  const reviewButton = (
    mode: "approve" | "reject",
    label: string,
    color: "primary" | "error",
  ) => {
    const block = mode === "approve" ? (reviewBlock ?? access.approveBlocked) : reviewBlock;
    const button = (
      <Button
        size="small"
        variant={mode === "approve" ? "contained" : "outlined"}
        color={color}
        disabled={busy || block !== null}
        onClick={() => {
          setReview(mode);
          setError(null);
        }}
      >
        {label}
      </Button>
    );
    return block ? (
      <Tooltip key={mode} title={block}>
        <span>{button}</span>
      </Tooltip>
    ) : (
      <span key={mode}>{button}</span>
    );
  };

  const fact = (label: string, value: ReactNode) => (
    <div>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );

  return (
    <>
      <section className="admin-card">
        {back}
        <div className="admin-detail-head">
          <div className="admin-ct-head">
            <h2>
              {manifest.name} · v{v.version}
            </h2>
            <StatusBadge tone={STATUS[v.status].tone}>
              {STATUS[v.status].label}
            </StatusBadge>
            {v.version === active && (
              <StatusBadge tone="ok">Activa</StatusBadge>
            )}
            <Tooltip title={v.sha256}>
              <code tabIndex={0}>sha256 {shortSha(v.sha256)}</code>
            </Tooltip>
          </div>
          <div className="admin-row-actions">
            {actions.retest && (
              <Button size="small" disabled={busy} onClick={retest}>
                Volver a probar
              </Button>
            )}
            {actions.reject && reviewButton("reject", "Rechazar", "error")}
            {actions.approve && reviewButton("approve", "Aprobar", "primary")}
            {actions.rollback && (
              <Button
                size="small"
                disabled={busy}
                onClick={() => setConfirmRollback(true)}
              >
                Volver a esta versión
              </Button>
            )}
          </div>
        </div>
        <p className="admin-field-hint">
          Subida por {v.uploaded_by} · {formatDateTime(v.uploaded_at)}
        </p>
        {v.status === "pending" && v.report.retry?.attempts ? (
          <p className="admin-field-hint">
            {retryLabel(v.report.retry.attempts)} · último {formatDateTime(v.report.retry.last_at)}
          </p>
        ) : null}
        {v.report.super_admin_required && (
          <p className="admin-msg admin-msg--warn">
            Usa importaciones o llamadas de riesgo: necesita la aprobación de un super admin.
          </p>
        )}
        {tool.error && (
          <p className="admin-msg admin-msg--error" role="alert">
            {tool.error}{" "}
            <Button size="small" onClick={tool.reload}>
              Reintentar
            </Button>
          </p>
        )}
        {reviewBlock && (actions.approve || actions.reject) && (
          <p className="admin-field-hint">{reviewBlock}</p>
        )}
        {!reviewBlock && access.approveBlocked && actions.approve && (
          <p className="admin-field-hint">{access.approveBlocked}</p>
        )}
        {error && (
          <p className="admin-msg admin-msg--error" role="alert">
            {error}
          </p>
        )}
        {notice && (
          <p className="admin-msg admin-msg--ok" role="status">
            {notice}
          </p>
        )}
        <dl className="admin-ct-facts">
          {fact("Clave", <code>{manifest.key}</code>)}
          {fact("Datos", DATA_CLASS_LABELS[manifest.data_class])}
          {fact("Timeout", `${manifest.timeout_seconds} s`)}
          {fact("Memoria", `${manifest.memory_mb} MB`)}
          {fact(
            "Modelo (ctx.llm)",
            manifest.llm
              ? `${manifest.llm.model} · ${manifest.llm.max_calls} llamadas · ${manifest.llm.max_tokens} tokens`
              : "No usa modelo",
          )}
          {manifest.allowed_hosts?.length
            ? fact("Hosts", manifest.allowed_hosts.join(", "))
            : null}
          {fact("Pruebas", manifest.tests.length)}
        </dl>
        <p>{manifest.description}</p>
        <details className="admin-ct-schema">
          <summary>Esquema de entradas</summary>
          <pre>{JSON.stringify(manifest.input_schema, null, 2)}</pre>
        </details>
        {manifest.output_schema && (
          <details className="admin-ct-schema">
            <summary>Esquema de salida</summary>
            <pre>{JSON.stringify(manifest.output_schema, null, 2)}</pre>
          </details>
        )}
        {v.reviewed_by && (
          <p className="admin-field-hint">
            {v.status === "rejected" ? "Rechazada" : "Aprobada"} por{" "}
            {v.reviewed_by} · {formatDateTime(v.reviewed_at)}
            {v.self_approved ? " (autorrevisión)" : ""}
            {v.review_note ? ` — «${v.review_note}»` : ""}
          </p>
        )}
      </section>

      <section className="admin-card">
        <h3>Avisos del análisis</h3>
        <p className="admin-field-hint">
          Los avisos son orientativos: el aislamiento del runner es la barrera
          de seguridad.
        </p>
        {warnings.length === 0 ? (
          <p className="admin-muted">
            El análisis no encontró nada que revisar.
          </p>
        ) : (
          <ul className="admin-ct-warnings">
            {warnings.map(parseWarning).map((warning, index) => (
              <li key={`${index}:${warning.raw}`}>
                ⚠{" "}
                {warning.file && warning.line !== null ? (
                  <button
                    type="button"
                    className="admin-link-button"
                    onClick={() =>
                      openFile(warning.file as string, warning.line)
                    }
                  >
                    {warning.file}:{warning.line}
                  </button>
                ) : null}{" "}
                {warning.text}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="admin-card">
        <h3>
          Pruebas{" "}
          {summary && `· ${summary.passed} de ${summary.total} superadas`}
        </h3>
        {tests ? (
          <div className="admin-table-wrap">
            <table className="admin-table">
              <caption className="admin-visually-hidden">
                Resultados de las pruebas
              </caption>
              <thead>
                <tr>
                  <th>Prueba</th>
                  <th>Resultado</th>
                  <th>Problema</th>
                  <th className="admin-col-num">Duración</th>
                </tr>
              </thead>
              <tbody>
                {tests.map((test, index) => (
                  <tr key={`${index}:${test.name}`}>
                    <td>{test.name}</td>
                    <td>{test.ok ? "✔" : "✖"}</td>
                    <td>{test.problem ?? "—"}</td>
                    <td className="admin-col-num">{test.duration_ms} ms</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="admin-muted">Sin resultados: el runner no respondió.</p>
        )}
      </section>

      <section className="admin-card">
        <h3>Archivos</h3>
        <CodeViewer
          files={v.files ?? {}}
          warnings={warnings}
          file={searchParams.get("file")}
          line={line}
          jump={jump}
          onOpen={openFile}
        />
      </section>

      {review && (
        <ReviewDialog
          open
          mode={review}
          version={v.version}
          busy={busy}
          error={error}
          self={access.self}
          onCancel={() => setReview(null)}
          onConfirm={(note) => void submitReview(note)}
        />
      )}
      <ConfirmDialog
        open={confirmRollback}
        title={`¿Volver a v${v.version}?`}
        message={`Pasará a ser la versión activa. Ya fue aprobada${v.self_approved ? " por quien la subió (autorrevisión)" : " por otro administrador"}.`}
        confirmLabel="Volver a esta versión"
        busy={busy}
        onCancel={() => setConfirmRollback(false)}
        onConfirm={() => void rollback()}
      />
    </>
  );
};
