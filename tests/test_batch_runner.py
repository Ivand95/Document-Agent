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
