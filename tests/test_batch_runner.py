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


def test_crash_before_any_start_fails_first_file(store):
    out = batch_runner.process_batch("docs", files("a", "b"), runner=scripted(("crashed", -9)))
    assert out.failed_path == "a" and out.error == "worker crashed (exit -9)"
    assert out.indexed == [] and out.unprocessed == ["b"]
    assert store["failure"] == [("docs", "a", "worker crashed (exit -9)")]
    assert store["clear"] == []


def test_download_failed_file_is_a_failure(store):
    runner = scripted(("start", "a"), ("fail", "a", "download failed"), ("end",))
    out = batch_runner.process_batch("docs", files("a", "b"), runner=runner)
    assert out.error == "download failed" and out.unprocessed == ["b"]
