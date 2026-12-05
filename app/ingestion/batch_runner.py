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
        available = {str(p) for p in syncer.sync_selected(files, force)}
    except Exception as e:
        send("setup_failed", sanitize_error(f"{type(e).__name__}: {e}"))
        return
    for row in files:
        path = row["path"]
        local = data_dir() / path
        send("start", path)
        if str(local) not in available:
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
