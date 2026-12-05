"""Compares SharePoint against what is indexed: stores the pending queue and marks indexed files that left SharePoint.
Nothing is ever deleted; a vanished file is only flagged `missing` (and back to `active` if it returns)."""
from datetime import datetime, timezone
from pathlib import Path

from core.config import (
    SUPABASE_AUDIO_TABLE,
    SUPABASE_SCHEMA,
    SUPABASE_TABLE,
    global_supabase_client,
)
from ingestion import pending_store
from ingestion.ingestion_config import folder_filter, load_folders
from ingestion.sharepoint_sync import data_dir

MAX_LISTED = 50  # pending files named in the report; the count is always complete
MISSING_GUARD_RATIO = 0.3  # refuse to mark when more than this share of the stored paths vanishes at once
MISSING_GUARD_MIN = 10  # the guard only applies from this many stored paths
CHUNK = 500  # paths per rpc request body
ROOT_LABEL = "(raíz)"


def db_filepaths(table):
    """Distinct `metadata.filepath` values stored in a chunks table."""
    paths, start, page = set(), 0, 1000
    while True:
        rows = (
            global_supabase_client.schema(SUPABASE_SCHEMA)
            .table(table)
            .select("metadata->>filepath")
            .order("id")
            .range(start, start + page - 1)
            .execute()
            .data
        )
        paths.update(r["filepath"] for r in rows if r.get("filepath"))
        if len(rows) < page:
            return paths
        start += page


def db_status_paths(table) -> dict:
    """`metadata.filepath` -> `source_status` for a chunks table ("active" if any chunk of the path is active)."""
    paths, start, page = {}, 0, 1000
    while True:
        rows = (
            global_supabase_client.schema(SUPABASE_SCHEMA)
            .table(table)
            .select("metadata->>filepath,metadata->>source_status")
            .order("id")
            .range(start, start + page - 1)
            .execute()
            .data
        )
        for r in rows:
            if not r.get("filepath"):
                continue
            status = r.get("source_status") or "active"
            if paths.get(r["filepath"]) != "active":
                paths[r["filepath"]] = status
        if len(rows) < page:
            return paths
        start += page


def folder_of(path: str, prefix: str) -> str:
    """Top-level folder of a db path under `prefix`; ROOT_LABEL for a file directly under the root."""
    rest = path[len(prefix):] if path.startswith(prefix) else path
    return rest.split("/")[0] if "/" in rest else ROOT_LABEL


def plan_status(remote: set, stored: dict) -> dict:
    """Which stored paths to flag missing/active. Refuses to mark when too many vanish at once."""
    to_missing = sorted(p for p, s in stored.items() if p not in remote and s != "missing")
    to_active = sorted(p for p, s in stored.items() if p in remote and s == "missing")
    if len(stored) >= MISSING_GUARD_MIN and len(to_missing) / len(stored) > MISSING_GUARD_RATIO:
        reason = (f"{len(to_missing)} de {len(stored)} archivos indexados no aparecen en SharePoint "
                  f"(más del {int(MISSING_GUARD_RATIO * 100)}%): no se marcó ninguno")
        return {"to_missing": [], "to_active": [], "skipped": reason}
    return {"to_missing": to_missing, "to_active": to_active, "skipped": None}


def compare(remote: set, stored: set) -> dict:
    missing, orphans = sorted(remote - stored), sorted(stored - remote)
    return {
        "remote": len(remote),
        "indexed": len(remote & stored),
        "pending": len(missing),
        "orphans": len(orphans),
        "pending_files": missing[:MAX_LISTED],
    }


def audio_report(syncer, stored: set, folders: dict) -> dict:
    """Audio comparison, limited to the selected folders and broken down per folder."""
    syncer.folder_filter = folder_filter(folders)
    remote = syncer.list_remote_paths()
    return _audio_compare(syncer, remote, stored)


def _prefix(syncer) -> str:
    return str(Path(syncer.download_dir.name) / syncer.root_folder) + "/"


def _audio_compare(syncer, remote: set, stored: set) -> dict:
    prefix = _prefix(syncer)
    # Calls of unselected folders stay indexed; they are not "orphans" of this selection
    if syncer.folder_filter:
        stored = {p for p in stored if syncer.folder_filter(folder_of(p, prefix))}

    report = compare(remote, stored)
    per_folder = {}
    for name in sorted({folder_of(p, prefix) for p in remote | stored}):
        if name == ROOT_LABEL:
            continue
        in_folder = lambda paths: {p for p in paths if folder_of(p, prefix) == name}  # noqa: E731
        info = compare(in_folder(remote), in_folder(stored))
        info.pop("pending_files")
        per_folder[name] = info
    report["folders"] = per_folder
    return report


def _chunks(items, size=CHUNK):
    items = list(items)
    for i in range(0, len(items), size):
        yield items[i:i + size]


def _pending_rows(syncer, items: list, stored: dict) -> list:
    prefix = _prefix(syncer)
    return [
        {"path": i["path"], "item_id": i["item_id"], "folder": folder_of(i["path"], prefix),
         "name": i["name"], "remote_modified": i["modified"]}
        for i in items
        # A committed file with no chunks (silent audio, empty doc) is not in `stored` but is not pending either
        if (i["path"] not in stored and not syncer.has_current_entry(i["item_id"], i["modified"], i["path"]))
        or syncer.is_stale(i["item_id"], i["modified"])
    ]


def _set_status(kind: str, paths: list, status: str) -> None:
    for chunk in _chunks(paths):
        global_supabase_client.schema(SUPABASE_SCHEMA).rpc(
            "set_source_status", {"kind": kind, "paths": chunk, "status": status}).execute()


def _scan(kind: str, syncer, items: list, stored: dict, apply_changes: bool) -> dict:
    """Pending queue + status marking for one target, from a complete listing."""
    remote = {i["path"] for i in items}
    plan = plan_status(remote, stored)
    if apply_changes:
        pending_store.replace_pending(kind, _pending_rows(syncer, items, stored))
        _set_status(kind, plan["to_missing"], "missing")
        _set_status(kind, plan["to_active"], "active")
    to_active = set(plan["to_active"])
    flagged = {p for p, s in stored.items() if s == "missing" and p not in to_active} | set(plan["to_missing"])
    return {"plan": plan, "missing": len(flagged)}


def compute_report(apply_changes: bool = True) -> dict:
    """Compares SharePoint with the DB for documents and call recordings. Slow: it lists SharePoint.

    With apply_changes it also stores the pending queue and flags vanished files; without it nothing is written.
    Both listings finish before anything is written, so a listing error leaves no partial marks.
    """
    # Imported here: both modules load Docling and create clients at import time
    from ingestion.audio_ingestion import SharePointSync as AudioSync
    from ingestion.indexer import SharePointSync as DocsSync

    docs_syncer = DocsSync(data_dir() / "downloads")
    audio_syncer = AudioSync(data_dir() / "downloads_audio")
    folders = load_folders()
    audio_syncer.folder_filter = folder_filter(folders)

    docs_items = docs_syncer.list_remote_items()
    audio_items = audio_syncer.list_remote_items()
    docs_stored = db_status_paths(SUPABASE_TABLE)
    audio_stored = db_status_paths(SUPABASE_AUDIO_TABLE)
    if audio_syncer.folder_filter:  # unselected folders are never evaluated nor marked
        audio_prefix = _prefix(audio_syncer)
        audio_stored = {p: s for p, s in audio_stored.items()
                        if audio_syncer.folder_filter(folder_of(p, audio_prefix))}

    docs = compare({i["path"] for i in docs_items}, set(docs_stored))
    audio = _audio_compare(audio_syncer, {i["path"] for i in audio_items}, set(audio_stored))
    for key, kind, syncer, items, stored, report in (
        ("docs", "docs", docs_syncer, docs_items, docs_stored, docs),
        ("audio", "audio", audio_syncer, audio_items, audio_stored, audio),
    ):
        scan = _scan(kind, syncer, items, stored, apply_changes)
        report["missing"] = scan["missing"]
        if scan["plan"]["skipped"]:
            report["status_skipped"] = scan["plan"]["skipped"]
    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "docs": docs,
        "audio": audio,
        "audio_folders": audio_syncer.list_subfolders(),
    }
