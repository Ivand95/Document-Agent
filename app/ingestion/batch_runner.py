"""Index one batch of pending files (one type) in a killable child process."""
import os
import re
from dataclasses import dataclass, field
from pathlib import Path

from ingestion import pending_store
from ingestion.child_runner import run_child


def FILE_TIMEOUT_SECONDS() -> float:
    return float(os.getenv("INGESTION_FILE_TIMEOUT_SECONDS", "1800"))


_URL = re.compile(r"https?://\S+")
MAX_ERROR_CHARS = 300


def sanitize_error(text) -> str:
    """Error text safe to store: URLs (may be pre-authenticated) scrubbed, one line, capped."""
    text = _URL.sub("<url>", str(text))
    text = " ".join(text.split())
    return text[:MAX_ERROR_CHARS]


@dataclass
class BatchOutcome:
    kind: str
    indexed: list[str] = field(default_factory=list)
    failed_path: str | None = None
    error: str | None = None
    unprocessed: list[str] = field(default_factory=list)
    setup_error: str | None = None  # batch failed before any file: not charged to a file

    @property
    def failed(self) -> bool:
        return self.failed_path is not None or self.setup_error is not None


def _build(kind: str):
    """Returns (syncer, index) for the batch type. Heavy imports happen here, in the child."""
    if kind == "audio":
        import asyncio
        from ingestion.audio_ingestion import KnowledgeBaseIndexer, SharePointSync
        from ingestion.ingestion_config import load_folders
        from ingestion.sharepoint_sync import data_dir

        syncer = SharePointSync(data_dir() / "downloads_audio")
        indexer = KnowledgeBaseIndexer(
            data_dir() / "downloads_audio",
            folder_config=load_folders(),
            root_parts=len(Path(syncer.root_folder).parts),
        )
        return syncer, lambda path: asyncio.run(indexer.index_file(path))
    from ingestion.indexer import KnowledgeBaseIndexer, SharePointSync
    from ingestion.sharepoint_sync import data_dir

    syncer = SharePointSync(data_dir() / "downloads")
    indexer = KnowledgeBaseIndexer(data_dir() / "downloads")
    return syncer, indexer.index_file


def _worker(send, kind: str, files: list[dict], force: bool) -> None:
    from ingestion.sharepoint_sync import data_dir

    try:
        syncer, index = _build(kind)
        connection = syncer._connect()  # auth/site errors are setup problems, never a file's fault
    except Exception as e:
        send("setup_failed", sanitize_error(f"{type(e).__name__}: {e}"))
        return
    for row in files:
        path = row["path"]
        local = data_dir() / path
        send("start", path)  # before the download: a slow download is charged to this file and resets the idle timer
        try:
            downloaded = {str(p) for p in syncer.sync_selected([row], force, connection)}
        except Exception as e:
            send("fail", path, sanitize_error(f"{type(e).__name__}: {e}"))
            return
        if str(local) not in downloaded:
            send("fail", path, "download failed")
            return
        try:
            ok = index(local)
        except Exception as e:  # one bad file must not hide its reason
            send("fail", path, sanitize_error(f"{type(e).__name__}: {e}"))
            return
        if not ok:
            send("fail", path, "indexing failed")
            return
        syncer.commit(local)
        send("ok", path)


def _seconds(value: float) -> str:
    return str(int(value)) if float(value).is_integer() else str(value)


def process_batch(kind: str, files: list[dict], force: bool = False, runner=run_child) -> BatchOutcome:
    paths = [f["path"] for f in files]
    timeout = FILE_TIMEOUT_SECONDS()
    indexed: list[str] = []
    started: str | None = None
    failed_path = error = setup_error = None

    for message in runner(_worker, (kind, files, force), timeout):
        tag = message[0]
        if tag == "start":
            started = message[1]
        elif tag == "ok":
            indexed.append(message[1])
        elif tag == "fail":
            failed_path, error = message[1], sanitize_error(message[2])
        elif tag == "setup_failed":
            setup_error = sanitize_error(message[1])
        elif tag in ("timeout", "crashed"):
            if tag == "timeout":
                reason = f"timeout after {_seconds(timeout)}s"
            else:
                reason = f"worker crashed (exit {message[1]})"
            if started is None:
                # only setup and downloads happen before the first start: not a file's fault
                setup_error = f"{reason} before first file"
            else:
                failed_path, error = started, reason
    # A "start" never answered by ok/fail (crash/timeout) is already covered above.

    done = set(indexed) | ({failed_path} if failed_path else set())
    outcome = BatchOutcome(
        kind=kind,
        indexed=indexed,
        failed_path=failed_path,
        error=error,
        unprocessed=[p for p in paths if p not in done],
        setup_error=setup_error,
    )
    if indexed:
        pending_store.clear(kind, indexed)
    if failed_path is not None:
        pending_store.record_failure(kind, failed_path, error)
    return outcome


MAX_FAILED_BATCHES = 3


def run_batches(kinds=("docs", "audio"), should_continue=None, process=process_batch, store=pending_store) -> dict:
    """Nightly loop. The window is checked only between batches; a started batch always finishes."""
    result = {"batches": 0, "indexed": 0, "failed_batches": 0, "stopped": None, "failed_files": []}
    failed_this_run: set[str] = set()
    consecutive = 0
    for kind in kinds:
        while True:
            rows = store.next_batch(kind, exclude=failed_this_run)
            if not rows:
                break
            if should_continue is not None and not should_continue():
                result["stopped"] = "window_closed"
                return result
            outcome = process(kind, rows)
            result["batches"] += 1
            result["indexed"] += len(outcome.indexed)
            # nothing indexed, nothing failed, rows still pending: the batch made no
            # progress (e.g. child exited without reporting). Count it as failed and skip
            # its files this run, but charge no file.
            no_progress = not outcome.failed and not outcome.indexed and bool(outcome.unprocessed)
            if no_progress:
                failed_this_run.update(outcome.unprocessed)
            if outcome.failed or no_progress:
                result["failed_batches"] += 1
                consecutive += 1
                if outcome.failed_path is not None:
                    failed_this_run.add(outcome.failed_path)
                    result["failed_files"].append(outcome.failed_path)
                if consecutive >= MAX_FAILED_BATCHES:
                    result["stopped"] = "repeated_failures"
                    return result
            else:
                consecutive = 0
    return result


def run_manual(kind: str, paths: list[str] | None, force: bool = False, process=process_batch, store=pending_store) -> dict:
    """One batch on demand; ignores the nightly window."""
    rows = store.next_batch(kind) if paths is None else store.get_files(kind, paths)
    result = {"batches": 0, "indexed": 0, "failed_files": [], "stopped": None, "setup_error": None}
    if not rows:
        return result
    outcome = process(kind, rows, force)
    result["batches"] = 1
    result["indexed"] = len(outcome.indexed)
    if outcome.failed_path is not None:
        result["failed_files"].append(outcome.failed_path)
    result["setup_error"] = outcome.setup_error
    return result
