import { Button, Checkbox, CircularProgress, Tab, Tabs, TextField } from "@mui/material";
import { useCallback, useEffect, useRef, useState } from "react";
import { apiErrorMessage } from "../../utils/apiError";
import {
  PENDING_PAGE_SIZE,
  getIngestionReport,
  getPendingFiles,
  getPendingFolders,
  requestIngestionRun,
  resetPendingFailures,
  type IngestionKind,
  type PendingFile,
  type PendingFolder,
} from "../../utils/api/ingestion";
import { MAX_SELECTION, isRunWaiting, toggleSelection } from "./selection";

const POLL_MS = 30_000;
const FILTER_DEBOUNCE_MS = 400;

type Message = { ok: boolean; text: string };

interface FolderFilesProps {
  token: string;
  kind: IngestionKind;
  folder: string;
  selected: string[];
  onToggle: (path: string) => void;
  onReset: (paths: string[]) => Promise<void>;
  refreshKey: number;
}

const FolderFiles = ({ token, kind, folder, selected, onToggle, onReset, refreshKey }: FolderFilesProps) => {
  const [filter, setFilter] = useState("");
  const [q, setQ] = useState("");
  const [offset, setOffset] = useState(0);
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
    getPendingFiles(token, kind, folder, offset, q)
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
  }, [token, kind, folder, offset, q, refreshKey, reloadKey]);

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
      {error && <p className="admin-msg admin-msg--error">{error}</p>}
      {!files ? (
        !error && <CircularProgress size={18} />
      ) : files.items.length === 0 ? (
        <p className="admin-muted">No hay archivos pendientes.</p>
      ) : (
        <ul className="admin-files">
          {files.items.map((f) => {
            const checked = selected.includes(f.path);
            return (
              <li key={f.path}>
                <label>
                  <Checkbox
                    size="small"
                    checked={checked}
                    disabled={!checked && full}
                    onChange={() => onToggle(f.path)}
                  />
                  {f.name}
                </label>
                {f.blocked && (
                  <>
                    {" "}
                    <span className="admin-badge" title={f.last_error ?? undefined}>
                      con error ({f.failures})
                    </span>{" "}
                    <Button
                      size="small"
                      onClick={() => onReset([f.path]).then(() => setReloadKey((n) => n + 1))}
                    >
                      Reintentar
                    </Button>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {total > PENDING_PAGE_SIZE && (
        <div className="admin-actions">
          <Button size="small" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PENDING_PAGE_SIZE))}>
            Anterior
          </Button>
          <span className="admin-muted">
            {offset + 1}–{Math.min(offset + PENDING_PAGE_SIZE, total)} de {total}
          </span>
          <Button
            size="small"
            disabled={offset + PENDING_PAGE_SIZE >= total}
            onClick={() => setOffset(offset + PENDING_PAGE_SIZE)}
          >
            Siguiente
          </Button>
        </div>
      )}
    </div>
  );
};

export const BatchSection = ({ token }: { token: string }) => {
  const [kind, setKind] = useState<IngestionKind>("audio");
  const [folders, setFolders] = useState<PendingFolder[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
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
      const [f, r] = await Promise.all([getPendingFolders(token, requested), getIngestionReport(token)]);
      if (kindRef.current !== requested) return;
      setFolders(f.data.folders);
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
    setFolders(null);
    setOpen(null);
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
    <section className="admin-card">
      <h2>Cargar pendientes</h2>
      <Tabs value={kind} onChange={(_, v: IngestionKind) => changeKind(v)}>
        <Tab value="audio" label="Audios" />
        <Tab value="docs" label="Documentos" />
      </Tabs>

      {!folders ? (
        <CircularProgress size={22} />
      ) : folders.length === 0 ? (
        <p className="admin-muted">No hay archivos pendientes.</p>
      ) : (
        folders.map((f) => (
          <details
            key={f.folder}
            open={open === f.folder}
            onToggle={(e) => {
              const isOpen = e.currentTarget.open;
              setOpen((cur) => (isOpen ? f.folder : cur === f.folder ? null : cur));
            }}
          >
            <summary>
              {f.folder} — {f.pending} pendiente(s){f.blocked > 0 ? `, ${f.blocked} con error` : ""}
            </summary>
            {open === f.folder && (
              <FolderFiles
                token={token}
                kind={kind}
                folder={f.folder}
                selected={selected}
                onToggle={(p) => setSelected((cur) => toggleSelection(cur, p))}
                onReset={reset}
                refreshKey={refreshKey}
              />
            )}
          </details>
        ))
      )}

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
