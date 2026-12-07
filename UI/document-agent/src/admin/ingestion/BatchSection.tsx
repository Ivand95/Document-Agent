import { Button, Checkbox, LinearProgress, Tab, Tabs, TextField } from "@mui/material";
import { useCallback, useEffect, useRef, useState } from "react";
import { apiErrorMessage } from "../../utils/apiError";
import {
  PENDING_PAGE_SIZE,
  PENDING_PAGE_SIZES,
  getIngestionReport,
  getPendingFiles,
  requestIngestionRun,
  resetPendingFailures,
  type IngestionKind,
  type PendingFile,
  type TargetReport,
} from "../../utils/api/ingestion";
import { DataTable } from "../components/DataTable";
import { MAX_SELECTION, isRunWaiting, toggleSelection } from "./selection";

const POLL_MS = 30_000;
const FILTER_DEBOUNCE_MS = 400;

type Message = { ok: boolean; text: string };

interface PendingFilesProps {
  token: string;
  kind: IngestionKind;
  selected: string[];
  onToggle: (path: string) => void;
  onReset: (paths: string[]) => Promise<void>;
  refreshKey: number;
}

const PendingFiles = ({ token, kind, selected, onToggle, onReset, refreshKey }: PendingFilesProps) => {
  const [filter, setFilter] = useState("");
  const [q, setQ] = useState("");
  const [offset, setOffset] = useState(0);
  const [limit, setLimit] = useState(PENDING_PAGE_SIZE);
  const [files, setFiles] = useState<{ total: number; items: PendingFile[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const t = setTimeout(() => {
      setQ(filter.trim());
      setOffset(0);
    }, FILTER_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [filter]);

  useEffect(() => {
    let stale = false;
    getPendingFiles(token, kind, offset, q, limit)
      .then(({ data }) => {
        if (stale) return;
        setFiles(data);
        setError(null);
      })
      .catch((e) => {
        if (!stale) setError(apiErrorMessage(e));
      });
    return () => {
      stale = true;
    };
  }, [token, kind, offset, q, limit, refreshKey, reloadKey]);

  const full = selected.length >= MAX_SELECTION;
  const total = files?.total ?? 0;

  return (
    <div>
      <TextField
        size="small"
        placeholder="Filtrar por nombre"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
      />
      <DataTable
        caption="Archivos pendientes"
        rows={files ? files.items : null}
        rowKey={(f) => f.path}
        error={error}
        emptyText="No hay archivos pendientes."
        pagination={{
          offset,
          limit,
          total,
          onChange: setOffset,
          pageSizes: PENDING_PAGE_SIZES,
          onLimitChange: (n) => {
            setLimit(n);
            setOffset(0);
          },
        }}
        columns={[
          {
            key: "select",
            header: "",
            render: (f) => {
              const checked = selected.includes(f.path);
              return (
                <Checkbox
                  size="small"
                  checked={checked}
                  disabled={!checked && full}
                  onChange={() => onToggle(f.path)}
                  inputProps={{ "aria-label": `Seleccionar ${f.name}` }}
                />
              );
            },
          },
          { key: "name", header: "Archivo", render: (f) => f.name },
          { key: "folder", header: "Carpeta", render: (f) => f.folder },
          {
            key: "status",
            header: "Estado",
            render: (f) =>
              f.blocked ? (
                <>
                  <span className="admin-badge" title={f.last_error ?? undefined}>
                    con error ({f.failures})
                  </span>{" "}
                  <Button size="small" onClick={() => onReset([f.path]).then(() => setReloadKey((n) => n + 1))}>
                    Reintentar
                  </Button>
                </>
              ) : (
                "Pendiente"
              ),
          },
        ]}
      />
    </div>
  );
};

export const BatchSection = ({ token }: { token: string }) => {
  const [kind, setKind] = useState<IngestionKind>("audio");
  const [progress, setProgress] = useState<TargetReport | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [runActive, setRunActive] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const kindRef = useRef(kind);
  kindRef.current = kind;

  const load = useCallback(async () => {
    const requested = kind;
    try {
      const r = await getIngestionReport(token);
      if (kindRef.current !== requested) return;
      setProgress(r.data.report?.[requested] ?? null);
      setRunActive(!!r.data.status?.running || isRunWaiting(r.data.run_request));
    } catch (e) {
      if (kindRef.current === requested) setMessage({ ok: false, text: apiErrorMessage(e) });
    }
  }, [token, kind]);

  useEffect(() => {
    load();
    const timer = setInterval(() => {
      load();
      setRefreshKey((n) => n + 1);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [load]);

  const changeKind = (next: IngestionKind) => {
    setKind(next);
    setProgress(null);
    setSelected([]);
    setMessage(null);
  };

  const run = async (paths?: string[]) => {
    setBusy(true);
    try {
      const { data } = await requestIngestionRun(token, kind, paths);
      setMessage({
        ok: true,
        text: `Carga solicitada: ${data.queued} en cola${data.skipped ? `, ${data.skipped} omitido(s)` : ""}.`,
      });
      setSelected([]);
      setRunActive(true);
      await load();
      setRefreshKey((n) => n + 1);
    } catch (e) {
      setMessage({ ok: false, text: apiErrorMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  const reset = async (paths: string[]) => {
    try {
      const { data } = await resetPendingFailures(token, kind, paths);
      setMessage({ ok: true, text: `Reintento habilitado para ${data.reset} archivo(s).` });
      await load();
    } catch (e) {
      setMessage({ ok: false, text: apiErrorMessage(e) });
    }
  };

  return (
    <section className="admin-card admin-batch">
      <h2>Cargar pendientes</h2>
      <Tabs value={kind} onChange={(_, v: IngestionKind) => changeKind(v)}>
        <Tab value="audio" label="Audios" />
        <Tab value="docs" label="Documentos" />
      </Tabs>

      {runActive && progress && progress.remote > 0 && (
        <div>
          <LinearProgress
            variant="determinate"
            value={Math.min(100, (progress.indexed / progress.remote) * 100)}
            aria-label="Archivos indexados"
          />
          <p className="admin-muted">
            Indexados: {progress.indexed} de {progress.remote} (
            {Math.round((progress.indexed / progress.remote) * 100)}%) · pendientes: {progress.pending}
          </p>
        </div>
      )}
      {runActive && <LinearProgress aria-label="Carga en curso" />}

      <PendingFiles
        token={token}
        kind={kind}
        selected={selected}
        onToggle={(p) => setSelected((cur) => toggleSelection(cur, p))}
        onReset={reset}
        refreshKey={refreshKey}
      />

      <p className="admin-muted">Seleccionados: {selected.length}/{MAX_SELECTION}</p>
      <div className="admin-actions">
        <Button variant="contained" disabled={busy || runActive || selected.length === 0} onClick={() => run(selected)}>
          Cargar selección
        </Button>
        <Button variant="outlined" disabled={busy || runActive} onClick={() => run()}>
          Cargar siguientes 5
        </Button>
      </div>
      {runActive && <p className="admin-muted">Hay una carga en curso o en espera.</p>}
      {message && <p className={`admin-msg ${message.ok ? "admin-msg--ok" : "admin-msg--error"}`}>{message.text}</p>}
    </section>
  );
};
