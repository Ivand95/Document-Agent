import argparse
import logging
import os
import sys
import time
from pathlib import Path

# app/ is the import root (`from core.config import ...`), so put it on the path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "app"))

from db.db_setup import ensure_database  # noqa: E402
from ingestion import ingestion_config  # noqa: E402
from ingestion.indexing_window import IndexingWindow  # noqa: E402
from ingestion.ingestion_control import IngestionController  # noqa: E402
from ingestion import batch_runner  # noqa: E402
from ingestion.ingestion_report import compute_report  # noqa: E402

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
CHECK_SECONDS = 60  # how often the loop looks at the clock


def kinds_for(target):
    return ("docs", "audio") if target == "both" else (target,)


def run_once(target="both", force=False):
    """One batch per kind, regardless of the window."""
    try:
        compute_report()  # fresh queue first: the batches are taken from it
    except Exception as e:
        logging.warning("Queue refresh failed (%s); using the stored queue", type(e).__name__)
    results = {}
    for kind in kinds_for(target):
        results[kind] = batch_runner.run_manual(kind, None, force=force)
        print(f"[{kind}] {results[kind]}")
    return results


def report():
    """Read-only: compares files in SharePoint against files that have chunks in the DB."""
    data = compute_report(apply_changes=False)
    for name in ("docs", "audio"):
        info = data[name]
        print(
            f"\n[{name}] SharePoint: {info['remote']} files | indexed: {info['indexed']}"
            f" | pending: {info['pending']} | orphans in DB: {info['orphans']}"
        )
        for path in info["pending_files"][:20]:
            print(f"  pending: {path}")
        if info["pending"] > 20:
            print(f"  ... and {info['pending'] - 20} more pending")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="SharePoint -> Supabase indexing job")
    parser.add_argument("--once", action="store_true", help="process one batch per kind and exit")
    parser.add_argument(
        "--full",
        action="store_true",
        help="like --once, but re-index the files even if unchanged",
    )
    parser.add_argument(
        "--report",
        action="store_true",
        help="compare SharePoint vs DB file counts (read-only) and exit",
    )
    parser.add_argument(
        "--target",
        choices=("both", "docs", "audio"),
        default="both",
        help="what to index (default: both)",
    )
    args = parser.parse_args()

    if args.report:
        report()
    elif args.once or args.full:
        ensure_database()
        run_once(args.target, force=args.full)
    else:
        ensure_database()
        # Scheduled runs only happen inside the nightly window (INDEXING_WINDOW_START/END, INDEXING_TZ)
        window = IndexingWindow.from_env()
        logging.info(
            "Indexing window %s-%s %s", window.start, window.end, window.tz
        )
        controller = IngestionController(
            lambda should_continue: batch_runner.run_batches(
                kinds_for(args.target), should_continue=should_continue
            ),
            compute_report,
            ingestion_config,
            window,
            report_minutes=float(os.getenv("INGESTION_REPORT_MINUTES", "120")),
            run_manual=lambda r: batch_runner.run_manual(r["kind"], r["paths"]),
        )
        while True:
            controller.tick()
            time.sleep(CHECK_SECONDS)
