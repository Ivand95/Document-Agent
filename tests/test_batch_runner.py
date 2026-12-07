"""Parent-side outcome mapping of a batch; the child is replaced by a scripted runner."""
import os
import sys

os.environ.setdefault("APP_ENV", "test")
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "app"))

import pytest  # noqa: E402

from ingestion import batch_runner  # noqa: E402


def files(*paths):
    return [{"path": p, "item_id": f"id-{p}"} for p in paths]


def scripted(*messages):
    def runner(target, args, idle_timeout):
        return iter(messages)
    return runner


@pytest.fixture
def store(monkeypatch):
    calls = {"clear": [], "failure": []}
    monkeypatch.setattr(batch_runner.pending_store, "clear", lambda kind, paths: calls["clear"].append((kind, list(paths))))
    monkeypatch.setattr(batch_runner.pending_store, "record_failure",
                        lambda kind, path, error: calls["failure"].append((kind, path, error)) or 1)
    return calls


def test_all_ok_clears_pending_and_has_no_failure(store):
    runner = scripted(("start", "a"), ("ok", "a"), ("start", "b"), ("ok", "b"), ("end",))
    out = batch_runner.process_batch("docs", files("a", "b"), runner=runner)
    assert out.indexed == ["a", "b"] and not out.failed and out.unprocessed == []
    assert store["clear"] == [("docs", ["a", "b"])]
    assert store["failure"] == []


def test_failure_stops_batch_records_failure_and_leaves_rest_unprocessed(store):
    runner = scripted(("start", "a"), ("ok", "a"), ("start", "b"), ("fail", "b", "boom"), ("end",))
    out = batch_runner.process_batch("audio", files("a", "b", "c"), runner=runner)
    assert out.indexed == ["a"] and out.failed_path == "b" and out.error == "boom"
    assert out.unprocessed == ["c"] and out.failed
    assert store["clear"] == [("audio", ["a"])]
    assert store["failure"] == [("audio", "b", "boom")]


def test_timeout_fails_the_started_file(store, monkeypatch):
    monkeypatch.setenv("INGESTION_FILE_TIMEOUT_SECONDS", "30")
    runner = scripted(("start", "a"), ("ok", "a"), ("start", "b"), ("timeout",))
    out = batch_runner.process_batch("docs", files("a", "b", "c"), runner=runner)
    assert out.failed_path == "b" and out.error == "timeout after 30s"
    assert out.indexed == ["a"] and out.unprocessed == ["c"]
    assert store["failure"] == [("docs", "b", "timeout after 30s")]


def test_crash_before_any_start_is_a_setup_error_not_charged_to_a_file(store):
    out = batch_runner.process_batch("docs", files("a", "b"), runner=scripted(("crashed", -9)))
    assert out.failed and out.failed_path is None
    assert out.setup_error == "worker crashed (exit -9) before first file"
    assert out.indexed == [] and out.unprocessed == ["a", "b"]
    assert store["failure"] == [] and store["clear"] == []


def test_setup_failed_message_is_not_charged_to_a_file(store):
    out = batch_runner.process_batch("docs", files("a", "b"), runner=scripted(("setup_failed", "HTTPError: 503")))
    assert out.failed and out.failed_path is None and out.setup_error == "HTTPError: 503"
    assert out.unprocessed == ["a", "b"]
    assert store["failure"] == []


def test_timeout_before_any_start_is_a_setup_error(store, monkeypatch):
    monkeypatch.setenv("INGESTION_FILE_TIMEOUT_SECONDS", "30")
    out = batch_runner.process_batch("docs", files("a"), runner=scripted(("timeout",)))
    assert out.setup_error == "timeout after 30s before first file" and out.failed_path is None
    assert out.unprocessed == ["a"] and store["failure"] == []


def test_sanitize_error_scrubs_urls_collapses_lines_and_caps():
    raw = "HTTPError: 403 for https://x.sharepoint.com/dl?tempauth=SECRET&a=b\nline2"
    clean = batch_runner.sanitize_error(raw)
    assert "SECRET" not in clean and "<url>" in clean and "\n" not in clean
    assert len(batch_runner.sanitize_error("x" * 1000)) == 300


def test_failure_text_is_sanitized_before_recording(store):
    runner = scripted(("start", "a"), ("fail", "a", "bad https://h/f?sig=SECRET"))
    out = batch_runner.process_batch("docs", files("a"), runner=runner)
    assert out.error == "bad <url>" and store["failure"] == [("docs", "a", "bad <url>")]


def test_download_failed_file_is_a_failure(store):
    runner = scripted(("start", "a"), ("fail", "a", "download failed"), ("end",))
    out = batch_runner.process_batch("docs", files("a", "b"), runner=runner)
    assert out.error == "download failed" and out.unprocessed == ["b"]


# ---- batch loop ----

class FakeStore:
    """Pending rows per kind; process() fakes remove indexed paths. Records next_batch excludes."""

    def __init__(self, **by_kind):
        self.rows = {k: [{"path": p, "item_id": f"id-{p}"} for p in v] for k, v in by_kind.items()}
        self.excludes = []

    def next_batch(self, kind, size=5, exclude=frozenset()):
        self.excludes.append((kind, set(exclude)))
        return [r for r in self.rows.get(kind, []) if r["path"] not in exclude][:size]

    def get_files(self, kind, paths):
        by_path = {r["path"]: r for r in self.rows.get(kind, [])}
        return [by_path[p] for p in paths if p in by_path]


def make_process(store, script=None):
    """script: list of per-call dicts {fail: path} / {setup: text}; default all clean."""
    calls = []
    script = list(script or [])

    def process(kind, files, force=False):
        calls.append((kind, [f["path"] for f in files], force))
        step = script.pop(0) if script else {}
        paths = [f["path"] for f in files]
        if "setup" in step:
            return batch_runner.BatchOutcome(kind, unprocessed=paths, setup_error=step["setup"])
        if step.get("noprogress"):
            return batch_runner.BatchOutcome(kind, unprocessed=paths)
        if step.get("partial"):
            store.rows[kind] = [r for r in store.rows[kind] if r["path"] != paths[0]]
            return batch_runner.BatchOutcome(kind, indexed=paths[:1], unprocessed=paths[1:])
        if step.get("fail_first"):
            step = {"fail": paths[0]}
        if "fail" in step:
            bad = step["fail"]
            idx = paths.index(bad)
            done = paths[:idx]
            store.rows[kind] = [r for r in store.rows[kind] if r["path"] not in done]
            return batch_runner.BatchOutcome(kind, indexed=done, failed_path=bad, error="boom", unprocessed=paths[idx + 1:])
        store.rows[kind] = [r for r in store.rows[kind] if r["path"] not in paths]
        return batch_runner.BatchOutcome(kind, indexed=paths)

    process.calls = calls
    return process


def test_runs_batches_until_nothing_is_pending():
    st = FakeStore(docs=[f"d{i}" for i in range(7)], audio=["a1"])
    proc = make_process(st)
    result = batch_runner.run_batches(process=proc, store=st)
    assert result == {"batches": 3, "indexed": 8, "failed_batches": 0, "stopped": None, "failed_files": []}
    assert [c[0] for c in proc.calls] == ["docs", "docs", "audio"]
    assert all(len(c[1]) <= 5 for c in proc.calls)


def test_nothing_pending_ends_cleanly():
    st = FakeStore()
    proc = make_process(st)
    result = batch_runner.run_batches(process=proc, store=st)
    assert result["batches"] == 0 and result["stopped"] is None and proc.calls == []


def test_window_closing_during_a_batch_lets_it_finish_but_starts_no_next():
    st = FakeStore(docs=[f"d{i}" for i in range(10)])
    proc = make_process(st)
    answers = iter([True, False])
    result = batch_runner.run_batches(should_continue=lambda: next(answers), process=proc, store=st)
    assert len(proc.calls) == 1 and len(proc.calls[0][1]) == 5
    assert result["batches"] == 1 and result["indexed"] == 5
    assert result["stopped"] == "window_closed"


def test_failed_file_is_not_retried_in_the_same_run():
    st = FakeStore(docs=["d1", "d2", "d3"])
    proc = make_process(st, [{"fail": "d2"}])
    result = batch_runner.run_batches(kinds=("docs",), process=proc, store=st)
    assert result["failed_files"] == ["d2"] and result["failed_batches"] == 1
    assert ("docs", {"d2"}) in st.excludes
    assert [c[1] for c in proc.calls] == [["d1", "d2", "d3"], ["d3"]]
    assert result["batches"] == 2 and result["indexed"] == 2


def test_three_consecutive_failed_batches_stop_everything_including_other_kinds():
    st = FakeStore(docs=[f"d{i}" for i in range(20)], audio=["a1"])
    proc = make_process(st, [{"fail": "d0"}, {"fail": "d1"}, {"fail": "d2"}])
    result = batch_runner.run_batches(process=proc, store=st)
    assert result["stopped"] == "repeated_failures"
    assert result["failed_batches"] == 3 and result["batches"] == 3
    assert result["failed_files"] == ["d0", "d1", "d2"]
    assert all(c[0] == "docs" for c in proc.calls)


def test_clean_batch_resets_the_failure_counter():
    st = FakeStore(docs=[f"d{i}" for i in range(40)])
    # fail, fail, ok, fail, fail: never 3 in a row, so the run keeps going to the end
    script = [{"fail_first": True}, {"fail_first": True}, {}, {"fail_first": True}, {"fail_first": True}]
    proc = make_process(st, script)
    result = batch_runner.run_batches(kinds=("docs",), process=proc, store=st)
    assert result["stopped"] is None
    assert result["failed_batches"] == 4
    assert len(proc.calls) > 5


def test_setup_error_batch_counts_toward_three_and_does_not_poison_exclude():
    st = FakeStore(docs=["d1", "d2"])
    proc = make_process(st, [{"setup": "auth down"}] * 5)
    result = batch_runner.run_batches(process=proc, store=st)
    assert result["stopped"] == "repeated_failures"
    assert result["failed_batches"] == 3 and len(proc.calls) == 3
    assert result["failed_files"] == []
    assert all(None not in ex for _, ex in st.excludes)


def test_failed_batches_of_one_kind_count_with_the_next_kind():
    st = FakeStore(docs=["d1", "d2"], audio=["a1", "a2"])
    proc = make_process(st, [{"fail": "d1"}, {"fail": "d2"}, {"fail": "a1"}])
    result = batch_runner.run_batches(process=proc, store=st)
    assert result["stopped"] == "repeated_failures"
    assert [c[0] for c in proc.calls] == ["docs", "docs", "audio"]
    assert result["failed_files"] == ["d1", "d2", "a1"]


def test_no_progress_batch_is_a_failed_batch_and_stops_after_three():
    st = FakeStore(docs=[f"d{i}" for i in range(20)], audio=["a1"])
    proc = make_process(st, [{"noprogress": True}] * 10)
    result = batch_runner.run_batches(process=proc, store=st)
    assert result["stopped"] == "repeated_failures"
    assert result["failed_batches"] == 3 and len(proc.calls) == 3
    assert all(c[0] == "docs" for c in proc.calls)


def test_no_progress_batch_files_are_excluded_but_nobody_is_charged():
    st = FakeStore(docs=[f"d{i}" for i in range(7)])
    proc = make_process(st, [{"noprogress": True}])
    result = batch_runner.run_batches(kinds=("docs",), process=proc, store=st)
    first = set(proc.calls[0][1])
    assert first == {"d0", "d1", "d2", "d3", "d4"}
    assert ("docs", first) in st.excludes
    assert set(proc.calls[1][1]).isdisjoint(first)
    assert result["failed_files"] == [] and result["failed_batches"] == 1


def test_partial_progress_is_not_a_failed_batch():
    st = FakeStore(docs=[f"d{i}" for i in range(20)])
    proc = make_process(st, [{"partial": True}] * 5)
    result = batch_runner.run_batches(kinds=("docs",), process=proc, store=st)
    assert result["stopped"] is None and result["failed_batches"] == 0
    assert result["failed_files"] == [] and len(proc.calls) > 5


def test_manual_with_given_paths_processes_one_batch():
    st = FakeStore(docs=["d1", "d2", "d3"])
    proc = make_process(st)
    result = batch_runner.run_manual("docs", ["d1", "gone", "d3"], force=True, process=proc, store=st)
    assert proc.calls == [("docs", ["d1", "d3"], True)]
    assert result == {"batches": 1, "indexed": 2, "failed_files": [], "stopped": None, "setup_error": None}


def test_manual_without_paths_takes_next_five():
    st = FakeStore(docs=[f"d{i}" for i in range(8)])
    proc = make_process(st)
    result = batch_runner.run_manual("docs", None, process=proc, store=st)
    assert [len(c[1]) for c in proc.calls] == [5]
    assert result["indexed"] == 5 and result["batches"] == 1


def test_manual_with_nothing_pending_or_only_stale_paths_runs_nothing():
    st = FakeStore(docs=["d1"])
    proc = make_process(st)
    assert batch_runner.run_manual("docs", ["gone"], process=proc, store=st)["batches"] == 0
    assert batch_runner.run_manual("audio", None, process=proc, store=st)["batches"] == 0
    assert proc.calls == []


def test_manual_reports_failure_and_setup_error():
    st = FakeStore(docs=["d1", "d2"])
    proc = make_process(st, [{"fail": "d2"}, {"setup": "auth down"}])
    r = batch_runner.run_manual("docs", None, process=proc, store=st)
    assert r["failed_files"] == ["d2"] and r["indexed"] == 1 and r["setup_error"] is None
    r = batch_runner.run_manual("docs", None, process=proc, store=st)
    assert r["failed_files"] == [] and r["setup_error"] == "auth down"


def test_worker_announces_each_file_before_its_download(monkeypatch, tmp_path):
    from ingestion import sharepoint_sync

    events = []

    class Syncer:
        def _connect(self):
            return ("s", "d")

        def sync_selected(self, rows, force=False, connection=None):
            events.append(("download", rows[0]["path"]))
            return [tmp_path / rows[0]["path"]]

        def commit(self, local):
            pass

    monkeypatch.setattr(sharepoint_sync, "data_dir", lambda: tmp_path)
    monkeypatch.setattr(batch_runner, "_build", lambda kind: (Syncer(), lambda local: True))
    batch_runner._worker(lambda *m: events.append(m), "docs", files("a", "b"), False)
    assert events == [("start", "a"), ("download", "a"), ("ok", "a"),
                      ("start", "b"), ("download", "b"), ("ok", "b")]


def test_connect_failure_is_a_setup_error_not_charged_to_a_file(monkeypatch, tmp_path):
    from ingestion import sharepoint_sync

    class Syncer:
        def _connect(self):
            raise RuntimeError("auth down")

    monkeypatch.setattr(sharepoint_sync, "data_dir", lambda: tmp_path)
    monkeypatch.setattr(batch_runner, "_build", lambda kind: (Syncer(), lambda local: True))
    events = []
    batch_runner._worker(lambda *m: events.append(m), "docs", files("a"), False)
    assert events == [("setup_failed", "RuntimeError: auth down")]
