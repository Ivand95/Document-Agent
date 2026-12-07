"""The batch-ingestion pending queue, run against the in-memory PostgREST stand-in."""
import os
import sys

os.environ.setdefault("APP_ENV", "test")
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "app"))
sys.path.insert(0, os.path.dirname(__file__))

import pytest  # noqa: E402
from fake_postgrest import FakeDB  # noqa: E402

from ingestion import pending_store as store  # noqa: E402


@pytest.fixture
def db(monkeypatch):
    fake = FakeDB()
    monkeypatch.setattr(store, "_table", lambda: fake.table("ingestion_pending"))
    return fake


def row(path, folder="A", name=None, item_id=None):
    return {"path": path, "item_id": item_id or f"id-{path}", "folder": folder,
            "name": name or path, "remote_modified": "2026-01-01T00:00:00Z"}


def test_replace_keeps_failure_counters_and_drops_gone_rows(db):
    store.replace_pending("docs", [row("a"), row("b")])
    store.record_failure("docs", "a", "boom")
    store.replace_pending("docs", [row("a", name="a2"), row("c")])
    rows = {r["path"]: r for r in db.tables["ingestion_pending"]}
    assert set(rows) == {"a", "c"}
    assert rows["a"]["failures"] == 1 and rows["a"]["last_error"] == "boom" and rows["a"]["name"] == "a2"
    assert rows["c"]["failures"] == 0


def test_replace_only_touches_its_kind_and_chunks_requests(db):
    store.replace_pending("audio", [row("x")])
    store.replace_pending("docs", [row(f"p{i}") for i in range(1200)])
    store.replace_pending("docs", [row("p0")])
    kinds = [(r["kind"], r["path"]) for r in db.tables["ingestion_pending"]]
    assert sorted(kinds) == [("audio", "x"), ("docs", "p0")]


def test_next_batch_skips_blocked_and_excluded_and_caps_at_size(db):
    store.replace_pending("docs", [row(f"f{i}", name=f"n{i}") for i in range(8)])
    for _ in range(3):
        store.record_failure("docs", "f0", "x")
    batch = store.next_batch("docs", exclude={"f1"})
    assert [r["path"] for r in batch] == ["f2", "f3", "f4", "f5", "f6"]
    assert len(store.next_batch("docs", size=2)) == 2


def test_get_files_drops_paths_no_longer_pending(db):
    store.replace_pending("docs", [row("a"), row("b")])
    assert [r["path"] for r in store.get_files("docs", ["b", "gone", "a"])] == ["b", "a"]
    assert store.get_files("docs", []) == []


def test_record_failure_counts_and_blocks_at_three(db):
    store.replace_pending("docs", [row("a")])
    assert [store.record_failure("docs", "a", f"e{i}") for i in range(3)] == [1, 2, 3]
    item = store.list_files("docs", "A")["items"][0]
    assert item["blocked"] is True and item["last_error"] == "e2"
    assert store.next_batch("docs") == []


def test_reset_failures(db):
    store.replace_pending("docs", [row("a"), row("b")])
    for _ in range(3):
        store.record_failure("docs", "a", "x")
    store.record_failure("docs", "b", "x")
    store.reset_failures("docs", ["a"])
    rows = {r["path"]: r for r in db.tables["ingestion_pending"]}
    assert rows["a"]["failures"] == 0 and rows["a"]["last_error"] is None
    assert rows["b"]["failures"] == 1


def test_clear_removes_only_given_paths(db):
    store.replace_pending("docs", [row("a"), row("b")])
    store.clear("docs", ["a"])
    assert [r["path"] for r in db.tables["ingestion_pending"]] == ["b"]


def test_list_files_filters_by_name_and_reports_total(db):
    store.replace_pending("docs", [row("1", name="Zeta.pdf"), row("2", name="alpha.pdf"),
                                   row("3", name="Beta.pdf"), row("4", folder="B", name="alpha.pdf")])
    page = store.list_files("docs", "A", offset=0, limit=2)
    assert page["total"] == 3 and len(page["items"]) == 2
    assert [i["name"] for i in store.list_files("docs", "A")["items"]] == ["Beta.pdf", "Zeta.pdf", "alpha.pdf"]
    hit = store.list_files("docs", "A", query="ALPHA")
    assert hit["total"] == 1 and hit["items"][0]["path"] == "2"
    assert len(store.list_files("docs", "A", offset=2, limit=2)["items"]) == 1


def test_folder_summary_sorts_rpc_result(monkeypatch):
    calls = []

    class Rpc:
        def execute(self):
            return type("R", (), {"data": [{"folder": "b", "pending": 2, "blocked": 0},
                                           {"folder": "a", "pending": 1, "blocked": 1}]})()

    class Client:
        def schema(self, _):
            return self

        def rpc(self, name, args):
            calls.append((name, args))
            return Rpc()

    monkeypatch.setattr(store, "global_supabase_client", Client())
    assert [r["folder"] for r in store.folder_summary("docs")] == ["a", "b"]
    assert calls == [("ingestion_pending_summary", {"kind": "docs"})]


def test_in_filters_stay_small_enough_for_the_url(db, monkeypatch):
    sizes = []
    from fake_postgrest import Query
    real_in = Query.in_

    def spy(self, column, values):
        sizes.append(len(list(values)))
        return real_in(self, column, values)

    monkeypatch.setattr(Query, "in_", spy)
    paths = [f"p{i}" for i in range(1200)]
    store.replace_pending("docs", [row(p) for p in paths])
    store.replace_pending("docs", [row("p0")])  # 1199 vanished paths
    assert [r["path"] for r in db.tables["ingestion_pending"]] == ["p0"]
    store.replace_pending("docs", [row(p) for p in paths])
    assert len(store.get_files("docs", paths)) == 1200
    store.reset_failures("docs", paths)
    store.clear("docs", paths)
    assert db.tables["ingestion_pending"] == []
    assert sizes and max(sizes) <= store.IN_FILTER_CHUNK


def test_list_files_without_folder_spans_all_folders_ordered_by_folder(db):
    store.replace_pending("docs", [row("1", folder="B", name="a.pdf"), row("2", folder="A", name="z.pdf"),
                                   row("3", folder="A", name="b.pdf")])
    page = store.list_files("docs")
    assert page["total"] == 3
    assert [(i["folder"], i["name"]) for i in page["items"]] == [("A", "b.pdf"), ("A", "z.pdf"), ("B", "a.pdf")]
