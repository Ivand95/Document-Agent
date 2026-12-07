import sys
import unittest
from datetime import datetime
from pathlib import Path
from unittest import mock
from zoneinfo import ZoneInfo

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "app"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from fastapi.testclient import TestClient  # noqa: E402

from ingestion import ingestion_config, pending_store  # noqa: E402
import main  # noqa: E402
from ingestion.indexing_window import IndexingWindow  # noqa: E402
from ingestion.ingestion_control import (  # noqa: E402
    LAST_RUN,
    REPORT,
    REPORT_REQUEST,
    RUN_REQUEST,
    RUN_STATUS,
    IngestionController,
)
from ingestion import ingestion_report  # noqa: E402
from ingestion.ingestion_report import compare, plan_status  # noqa: E402
from ingestion.sharepoint_sync import SharePointSyncBase  # noqa: E402
from rbac_fixtures import FakeRBAC  # noqa: E402

TZ = ZoneInfo("America/Santo_Domingo")
DAY = datetime(2026, 1, 10, 14, 0, tzinfo=TZ)  # window closed
NIGHT = datetime(2026, 1, 10, 23, 0, tzinfo=TZ)  # window open


class FakeStore:
    def __init__(self, **state):
        self.state = dict(state)

    def get_state(self, key, default=None):
        return self.state.get(key, default)

    def set_state(self, key, value):
        self.state[key] = value

    def clear_state(self, key):
        self.state.pop(key, None)


class ControllerTest(unittest.TestCase):
    def make(self, store=None, report_minutes=120):
        self.store = store or FakeStore()
        self.runs, self.reports = [], 0
        self.now = 0.0

        def run(cont):
            self.runs.append(cont())  # whether the window check says "go" at the start
            return {"audio": {"indexed": 3}}

        def build_report():
            self.reports += 1
            return {"audio": {"pending": 2}}

        self.order = []
        self.manual = []

        def run_manual(request):
            self.manual.append(request)
            return {"batches": 1, "indexed": 5, "stopped": None}

        def ordered_run(cont):
            self.order.append("run")
            return run(cont)

        def ordered_report():
            self.order.append("report")
            return build_report()

        return IngestionController(
            ordered_run, ordered_report, self.store, IndexingWindow("22:00", "05:00", "America/Santo_Domingo"),
            report_minutes=report_minutes, clock=lambda: self.now, run_manual=run_manual,
        )

    def test_nothing_runs_in_daytime_but_the_first_report_is_built(self):
        c = self.make()
        self.assertEqual(c.tick(DAY), "report")
        self.assertEqual(self.runs, [])
        self.assertEqual(self.store.state[REPORT], {"audio": {"pending": 2}})

    def test_report_is_periodic(self):
        c = self.make(report_minutes=60)
        c.tick(DAY)
        self.now = 30 * 60
        self.assertIsNone(c.tick(DAY))
        self.now = 61 * 60
        self.assertEqual(c.tick(DAY), "report")
        self.assertEqual(self.reports, 2)

    def test_report_on_request(self):
        c = self.make()
        c.tick(DAY)
        self.store.set_state(REPORT_REQUEST, {"by": "x"})
        self.assertEqual(c.tick(DAY), "report")
        self.assertNotIn(REPORT_REQUEST, self.store.state)

    def test_manual_request_runs_ignoring_the_window_and_clears_it(self):
        request = {"mode": "batch", "kind": "audio", "paths": None}
        c = self.make(FakeStore(**{RUN_REQUEST: request}))
        self.assertEqual(c.tick(DAY), "manual")
        self.assertEqual(self.manual, [request])
        self.assertEqual(self.runs, [])
        self.assertNotIn(RUN_REQUEST, self.store.state)
        self.assertFalse(self.store.state[RUN_STATUS]["running"])
        self.assertEqual(self.store.state[LAST_RUN]["mode"], "manual")
        self.assertEqual(self.store.state[LAST_RUN]["results"]["indexed"], 5)
        self.assertEqual(self.reports, 1)  # a fresh report after the run

    def test_nightly_run_refreshes_a_stale_report_first(self):
        c = self.make(report_minutes=60)
        c.tick(DAY)  # first report
        self.order.clear()
        self.now = 61 * 60
        self.assertEqual(c.tick(NIGHT), "night")
        self.assertEqual(self.order, ["report", "run", "report"])

    def test_nightly_run_keeps_a_fresh_report(self):
        c = self.make(report_minutes=60)
        c.tick(DAY)
        self.order.clear()
        self.now = 10 * 60
        c.tick(NIGHT)
        self.assertEqual(self.order, ["run", "report"])

    def test_nightly_run_with_no_report_yet_builds_one_first(self):
        c = self.make()
        c.tick(NIGHT)
        self.assertEqual(self.order, ["report", "run", "report"])

    def test_nightly_run_once_per_night(self):
        c = self.make()
        self.assertEqual(c.tick(NIGHT), "night")
        self.assertEqual(self.store.state[LAST_RUN]["mode"], "night")
        self.assertNotEqual(c.tick(NIGHT), "night")

    def test_a_failing_run_is_recorded_and_the_loop_survives(self):
        c = self.make(FakeStore(**{RUN_REQUEST: {"mode": "batch", "kind": "docs", "paths": None}}))
        c.run_manual = mock.Mock(side_effect=RuntimeError("boom"))
        self.assertEqual(c.tick(DAY), "manual")
        self.assertEqual(self.store.state[LAST_RUN]["results"], {"error": "boom"})

    def test_store_errors_do_not_stop_the_loop(self):
        c = self.make()
        self.store.get_state = mock.Mock(side_effect=ConnectionError("db down"))
        c.tick(DAY)  # must not raise


class ReportTest(unittest.TestCase):
    def test_compare_counts_pending_and_orphans(self):
        info = compare({"a", "b", "c"}, {"a", "z"})
        self.assertEqual((info["remote"], info["indexed"], info["pending"], info["orphans"]), (3, 1, 2, 1))
        self.assertEqual(info["pending_files"], ["b", "c"])

    def test_plan_status_marks_vanished_and_reactivates_returned(self):
        plan = plan_status({"a", "c"}, {"a": "active", "b": "active", "c": "missing"})
        self.assertEqual(plan, {"to_missing": ["b"], "to_active": ["c"], "skipped": None})

    def test_plan_status_refuses_when_more_than_30_percent_vanish(self):
        stored = {f"p{i}": "active" for i in range(10)}
        plan = plan_status({f"p{i}" for i in range(6)}, stored)
        self.assertEqual((plan["to_missing"], plan["to_active"]), ([], []))
        self.assertTrue(plan["skipped"])

    def test_plan_status_small_sets_are_not_guarded(self):
        plan = plan_status({"a"}, {"a": "active", "b": "active"})
        self.assertEqual(plan["to_missing"], ["b"])
        self.assertIsNone(plan["skipped"])

    def test_plan_status_exactly_30_percent_is_allowed(self):
        stored = {f"p{i}": "active" for i in range(10)}
        plan = plan_status({f"p{i}" for i in range(7)}, stored)
        self.assertEqual(len(plan["to_missing"]), 3)


class DbStatusPathsTest(unittest.TestCase):
    """The real db_status_paths against a spy client returning PostgREST-shaped rows."""

    def run_with(self, rows):
        selects, ranges, orders = [], [], []
        query = mock.MagicMock()
        query.order.side_effect = lambda c: orders.append(c) or query
        query.select.side_effect = lambda f: selects.append(f) or query
        query.range.side_effect = lambda a, b: ranges.append((a, b)) or query
        query.execute.side_effect = lambda: mock.Mock(data=rows[ranges[-1][0]:ranges[-1][1] + 1])
        client = mock.Mock()
        client.schema.return_value.table.return_value = query
        with mock.patch.object(ingestion_report, "global_supabase_client", client):
            result = ingestion_report.db_status_paths("chunks")
        self.orders = orders
        return result, selects, ranges

    def test_select_reads_status_from_metadata_and_merges_pages(self):
        rows = [{"filepath": "a", "source_status": "missing"}] * 600
        rows += [{"filepath": "a", "source_status": "active"}]  # any active chunk wins over missing
        rows += [{"filepath": f"p{i}", "source_status": "missing"} for i in range(500)]
        rows += [{"filepath": "legacy"}, {"filepath": None, "source_status": "active"}]
        result, selects, ranges = self.run_with(rows)
        self.assertEqual(set(selects), {"metadata->>filepath,metadata->>source_status"})
        self.assertEqual(ranges, [(0, 999), (1000, 1999)])
        self.assertEqual(self.orders, ["id", "id"])  # stable paging
        self.assertEqual(result["a"], "active")
        self.assertEqual(result["p7"], "missing")
        self.assertEqual(result["legacy"], "active")  # no status stored yet: treated as active
        self.assertEqual(len(result), 502)


class ScanTest(unittest.TestCase):
    """compute_report with fake syncers, DB helpers, pending store and rpc."""

    def setUp(self):
        self.docs_items, self.audio_items = [], []
        self.docs_stored, self.audio_stored = {}, {}
        self.stale = set()
        self.current = {}
        self.folders = {}
        self.error = None
        self.rpc = mock.MagicMock()
        self.pending = mock.MagicMock()
        test = self

        class Fake:
            root_folder = ""
            folder_filter = None

            def __init__(self, download_dir, items_of):
                self.download_dir, self.items_of = download_dir, items_of

            def list_remote_items(self):
                if test.error:
                    raise test.error
                return [i for i in self.items_of() if not self.folder_filter or self.folder_filter(
                    ingestion_report.folder_of(i["path"], ingestion_report._prefix(self)))]

            def is_stale(self, item_id, modified):
                return item_id in test.stale

            def has_current_entry(self, item_id, modified, path):
                return test.current.get(item_id) == path and item_id not in test.stale

            def list_subfolders(self):
                return []

        class Docs(Fake):
            def __init__(self, download_dir):
                super().__init__(download_dir, lambda: test.docs_items)

        class Audio(Fake):
            root_folder = "3CX Recordings"

            def __init__(self, download_dir):
                super().__init__(download_dir, lambda: test.audio_items)

        stored = {"tbl_docs": lambda: test.docs_stored, "tbl_audio": lambda: test.audio_stored}
        patches = [
            mock.patch.dict(sys.modules, {
                "ingestion.audio_ingestion": mock.Mock(SharePointSync=Audio),
                "ingestion.indexer": mock.Mock(SharePointSync=Docs),
            }),
            mock.patch.object(ingestion_report, "SUPABASE_TABLE", "tbl_docs"),
            mock.patch.object(ingestion_report, "SUPABASE_AUDIO_TABLE", "tbl_audio"),
            mock.patch.object(ingestion_report, "db_status_paths", lambda t: dict(stored[t]())),
            mock.patch.object(ingestion_report, "load_folders", lambda: test.folders),
            mock.patch.object(ingestion_report, "pending_store", self.pending),
            mock.patch.object(ingestion_report.global_supabase_client, "schema",
                              return_value=mock.Mock(rpc=self.rpc)),
        ]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)

    @staticmethod
    def item(path, item_id=None):
        return {"path": path, "item_id": item_id or path, "name": path.rsplit("/", 1)[-1],
                "modified": "2026-01-01T00:00:00Z", "local_path": Path(path)}

    def marks(self):
        return [c.args for c in self.rpc.call_args_list]

    def test_listing_error_marks_nothing(self):
        self.docs_stored = {"downloads/a.pdf": "active"}
        self.error = RuntimeError("graph down")
        with self.assertRaises(RuntimeError):
            ingestion_report.compute_report()
        self.rpc.assert_not_called()
        self.pending.replace_pending.assert_not_called()

    def test_vanished_file_is_marked_missing_and_returned_one_active(self):
        self.docs_items = [self.item("downloads/b.pdf")]
        self.docs_stored = {"downloads/a.pdf": "active", "downloads/b.pdf": "missing"}
        report = ingestion_report.compute_report()
        self.assertEqual(self.marks(), [
            ("set_source_status", {"kind": "docs", "paths": ["downloads/a.pdf"], "status": "missing"}),
            ("set_source_status", {"kind": "docs", "paths": ["downloads/b.pdf"], "status": "active"}),
        ])
        self.assertEqual(report["docs"]["missing"], 1)
        self.assertEqual(report["audio"]["missing"], 0)

    def test_unselected_folders_are_never_marked(self):
        base = "downloads_audio/3CX Recordings"
        self.folders = {"1031": {"enabled": True}, "1032": {"enabled": False}}
        self.audio_items = [self.item(f"{base}/1031/a.wav")]
        self.audio_stored = {f"{base}/1031/a.wav": "active", f"{base}/1032/b.wav": "active"}
        report = ingestion_report.compute_report()
        self.rpc.assert_not_called()
        self.assertEqual(report["audio"]["missing"], 0)
        self.assertEqual(report["audio"]["orphans"], 0)

    def test_modified_indexed_file_is_pending(self):
        self.docs_items = [self.item("downloads/a.pdf", "ia"), self.item("downloads/new.pdf", "in"),
                           self.item("downloads/ok.pdf", "io")]
        self.docs_stored = {"downloads/a.pdf": "active", "downloads/ok.pdf": "active"}
        self.stale = {"ia"}
        ingestion_report.compute_report()
        kind, rows = self.pending.replace_pending.call_args_list[0].args
        self.assertEqual(kind, "docs")
        self.assertEqual([r["path"] for r in rows], ["downloads/a.pdf", "downloads/new.pdf"])
        self.assertEqual(set(rows[0]), {"path", "item_id", "folder", "name", "remote_modified"})
        self.assertEqual((rows[0]["folder"], rows[0]["remote_modified"]), ("(raíz)", "2026-01-01T00:00:00Z"))

    def test_committed_empty_file_is_not_pending_but_modified_one_is(self):
        # chunkless files (silent audio, empty doc) are committed in sync_state yet absent from the DB
        self.docs_items = [self.item("downloads/empty.pdf", "ie"), self.item("downloads/edited.pdf", "ix"),
                           self.item("downloads/new.pdf", "in")]
        self.current = {"ie": "downloads/empty.pdf", "ix": "downloads/edited.pdf"}
        self.stale = {"ix"}
        ingestion_report.compute_report()
        _, rows = self.pending.replace_pending.call_args_list[0].args
        self.assertEqual([r["path"] for r in rows], ["downloads/edited.pdf", "downloads/new.pdf"])

    def test_moved_file_with_same_id_and_modified_is_pending(self):
        self.docs_items = [self.item("downloads/new_folder/m.pdf", "im")]
        self.current = {"im": "downloads/old_folder/m.pdf"}  # committed at its old path
        ingestion_report.compute_report()
        _, rows = self.pending.replace_pending.call_args_list[0].args
        self.assertEqual([r["path"] for r in rows], ["downloads/new_folder/m.pdf"])

    def test_guard_skip_reason_is_reported_and_nothing_marked(self):
        self.docs_stored = {f"downloads/p{i}.pdf": "active" for i in range(10)}
        report = ingestion_report.compute_report()
        self.rpc.assert_not_called()
        self.assertTrue(report["docs"]["status_skipped"])

    def test_rpc_paths_go_in_chunks_of_500(self):
        self.docs_items = [self.item("downloads/keep.pdf")]
        self.docs_stored = {"downloads/keep.pdf": "active"}
        self.docs_stored.update({f"downloads/g{i:04d}.pdf": "missing" for i in range(1200)})
        self.docs_items += [self.item(f"downloads/g{i:04d}.pdf") for i in range(1200)]
        ingestion_report.compute_report()
        sizes = [len(a[1]["paths"]) for a in self.marks()]
        self.assertEqual(sizes, [500, 500, 200])

    def test_report_only_mode_writes_nothing(self):
        self.docs_items = [self.item("downloads/new.pdf")]
        self.docs_stored = {"downloads/gone.pdf": "active"}
        report = ingestion_report.compute_report(apply_changes=False)
        self.rpc.assert_not_called()
        self.pending.replace_pending.assert_not_called()
        self.assertEqual(report["docs"]["pending"], 1)
        self.assertEqual(report["docs"]["missing"], 1)


class FolderSelectionTest(unittest.TestCase):
    def syncer(self, allowed):
        s = SharePointSyncBase(Path("dl"), "state.json", "site", "lib", root_folder="3CX Recordings")
        s.folder_filter = ingestion_config.folder_filter(allowed)
        return s

    def test_no_configuration_means_nothing(self):
        self.assertFalse(ingestion_config.folder_filter({})("1031"))

    def test_unselected_and_new_folders_are_left_out(self):
        s = self.syncer({"1031": {"enabled": True}, "1032": {"enabled": False}})
        self.assertTrue(s.folder_filter("1031"))
        self.assertFalse(s.folder_filter("1032"))
        self.assertFalse(s.folder_filter("9999"))

    def test_excluded_paths_are_not_judged_as_deleted(self):
        s = self.syncer({"1031": {"enabled": True}})
        self.assertFalse(s.is_excluded("dl/3CX Recordings/1031/a.wav"))
        self.assertTrue(s.is_excluded("dl/3CX Recordings/1032/a.wav"))
        self.assertTrue(s.is_excluded("dl/3CX Recordings/loose.wav"))  # files in the root are skipped too
        self.assertFalse(s.is_excluded("other/place.wav"))

    def test_walk_only_enters_selected_folders(self):
        s = self.syncer({"1031": {"enabled": True}})
        tree = {
            "root": [
                {"name": "1031", "id": "a", "folder": {}},
                {"name": "1032", "id": "b", "folder": {}},
                {"name": "loose.wav", "id": "c", "file": {}},
            ],
            "a": [{"name": "x.wav", "id": "x", "file": {}}],
            "b": [{"name": "y.wav", "id": "y", "file": {}}],
        }
        s._get = lambda url: mock.Mock(json=lambda: {"value": tree[url.split("/items/")[1].split("/")[0]]})
        found = [i["name"] for i, _ in s.walk("site", "drive", "root", Path("dl/3CX Recordings"), top_level=True)]
        self.assertEqual(found, ["x.wav"])


class AdminEndpointsTest(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(main.app)
        self.store = FakeStore()
        self.rbac = FakeRBAC().install(self)
        patches = [
            mock.patch.object(ingestion_config, "get_state", self.store.get_state),
            mock.patch.object(ingestion_config, "set_state", self.store.set_state),
            mock.patch.object(ingestion_config, "clear_state", self.store.clear_state),
            mock.patch.object(ingestion_config, "load_folders", lambda: {"1031": {"enabled": True, "department": "COM"}}),
        ]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)

    def headers(self, department):
        return self.rbac.headers(department, "x", sub="a@b.c")

    def test_department_check_ignores_accents_and_case(self):
        # The seeded mapping Tecnología -> admin, compared without accents or case like the old rule
        for department, status in (("Tecnología", 200), ("tecnologia ", 200), ("Comercial", 403), ("", 403)):
            r = self.client.get("/admin/ingestion/report", headers=self.headers(department))
            self.assertEqual(r.status_code, status, department)

    def test_refusals_are_audited(self):
        self.client.get("/admin/ingestion/report", headers=self.headers("Comercial"))
        self.assertEqual(self.rbac.audit[-1][:4], ("access.denied", "admin_area", "ingestion", "denied"))

    def test_changes_are_audited(self):
        with mock.patch.object(pending_store, "next_batch", return_value=[{"path": "a"}]):
            self.client.post("/admin/ingestion/run", json={"kind": "docs"}, headers=self.headers("Tecnología"))
        self.assertEqual(self.rbac.audit[-1][0], "ingestion.run_requested")

    def test_other_departments_are_forbidden_on_every_endpoint(self):
        h = self.headers("Comercial")
        calls = [
            self.client.get("/admin/ingestion/config", headers=h),
            self.client.post("/admin/ingestion/folders", json={"folders": []}, headers=h),
            self.client.get("/admin/ingestion/report", headers=h),
            self.client.post("/admin/ingestion/report/refresh", headers=h),
            self.client.post("/admin/ingestion/run", json={"kind": "docs"}, headers=h),
            self.client.get("/admin/ingestion/pending/folders?kind=docs", headers=h),
            self.client.get("/admin/ingestion/pending/files?kind=docs&folder=x", headers=h),
            self.client.post("/admin/ingestion/pending/reset", json={"kind": "docs", "paths": ["a"]}, headers=h),
        ]
        self.assertEqual([r.status_code for r in calls], [403] * 8)
        self.assertNotIn(RUN_REQUEST, self.store.state)

    def test_requires_a_token(self):
        self.assertIn(self.client.get("/admin/ingestion/config").status_code, (401, 403))

    def test_config_merges_found_and_saved_folders(self):
        self.store.set_state(REPORT, {"audio_folders": ["1031", "1040", "999"]})
        r = self.client.get("/admin/ingestion/config", headers=self.headers("Tecnología"))
        self.assertEqual(r.status_code, 200)
        body = r.json()
        self.assertEqual([f["name"] for f in body["folders"]], ["999", "1031", "1040"])
        by_name = {f["name"]: f for f in body["folders"]}
        self.assertTrue(by_name["1031"]["enabled"])
        self.assertEqual(by_name["1031"]["department"], "COM")
        self.assertFalse(by_name["1040"]["enabled"])
        self.assertTrue(body["configured"])
        self.assertEqual(body["window"]["start"], "22:00")
        self.assertIn("COM", [d["code"] for d in body["departments"]])

    def test_save_folders(self):
        saved = {}
        with mock.patch.object(ingestion_config, "save_folders", lambda items, user: saved.update(items=items, user=user) or ["1031"]):
            r = self.client.post(
                "/admin/ingestion/folders",
                json={"folders": [{"name": "1031", "enabled": True, "department": "HR"}]},
                headers=self.headers("Tecnología"),
            )
        self.assertEqual(r.json(), {"saved": 1, "relabeled": ["1031"]})
        self.assertEqual(saved["user"], "a@b.c")

    def test_save_rejects_unknown_department(self):
        with mock.patch.object(ingestion_config, "_table"), mock.patch.object(ingestion_config.global_supabase_client, "schema"):
            r = self.client.post(
                "/admin/ingestion/folders",
                json={"folders": [{"name": "1031", "enabled": True, "department": "NOPE"}]},
                headers=self.headers("Tecnología"),
            )
        self.assertEqual(r.status_code, 422)

    def post_run(self, body):
        return self.client.post("/admin/ingestion/run", json=body, headers=self.headers("Tecnología"))

    def test_run_with_paths_queues_valid_and_reports_skipped(self):
        with mock.patch.object(pending_store, "get_files", return_value=[{"path": "a"}, {"path": "c"}]) as g:
            r = self.post_run({"kind": "audio", "paths": ["a", "b", "c"]})
        g.assert_called_once_with("audio", ["a", "b", "c"])
        self.assertEqual((r.status_code, r.json()), (202, {"queued": 2, "skipped": 1}))
        req = self.store.state[RUN_REQUEST]
        self.assertEqual((req["mode"], req["kind"], req["paths"]), ("batch", "audio", ["a", "c"]))
        self.assertEqual(self.rbac.audit[-1][0], "ingestion.run_requested")

    def test_run_rejects_more_than_five_paths_and_duplicates(self):
        with mock.patch.object(pending_store, "get_files", return_value=[{"path": "a"}]):
            self.assertEqual(self.post_run({"kind": "docs", "paths": list("abcdef")}).status_code, 422)
            self.assertEqual(self.post_run({"kind": "docs", "paths": ["a", "a"]}).status_code, 422)
            self.assertEqual(self.post_run({"kind": "docs", "paths": []}).status_code, 422)
        self.assertNotIn(RUN_REQUEST, self.store.state)

    def test_run_with_no_valid_paths_is_422(self):
        with mock.patch.object(pending_store, "get_files", return_value=[]):
            self.assertEqual(self.post_run({"kind": "docs", "paths": ["a"]}).status_code, 422)
        self.assertNotIn(RUN_REQUEST, self.store.state)

    def test_run_without_paths_queues_next_five(self):
        rows = [{"path": str(i)} for i in range(5)]
        with mock.patch.object(pending_store, "next_batch", return_value=rows):
            r = self.post_run({"kind": "docs"})
        self.assertEqual((r.status_code, r.json()), (202, {"queued": 5, "skipped": 0}))
        self.assertIsNone(self.store.state[RUN_REQUEST]["paths"])

    def test_run_without_paths_and_nothing_pending_is_422(self):
        with mock.patch.object(pending_store, "next_batch", return_value=[]):
            self.assertEqual(self.post_run({"kind": "docs"}).status_code, 422)

    def test_run_is_409_when_running_or_request_waiting(self):
        with mock.patch.object(pending_store, "next_batch", return_value=[{"path": "a"}]):
            self.store.set_state(RUN_STATUS, {"running": True})
            self.assertEqual(self.post_run({"kind": "docs"}).status_code, 409)
            self.store.clear_state(RUN_STATUS)
            self.store.set_state(RUN_REQUEST, {"mode": "batch", "kind": "docs", "paths": None})
            self.assertEqual(self.post_run({"kind": "docs"}).status_code, 409)

    def test_run_overwrites_a_stale_request_of_another_mode(self):
        self.store.set_state(RUN_REQUEST, {"mode": "now"})
        with mock.patch.object(pending_store, "next_batch", return_value=[{"path": "a"}]):
            self.assertEqual(self.post_run({"kind": "docs"}).status_code, 202)
        self.assertEqual(self.store.state[RUN_REQUEST]["mode"], "batch")

    def test_old_mode_body_is_invalid(self):
        self.assertEqual(self.post_run({"mode": "now"}).status_code, 422)

    def test_pending_endpoints_paginate_and_filter(self):
        h = self.headers("Tecnología")
        summary = [{"folder": "1031", "pending": 3, "blocked": 1}]
        with mock.patch.object(pending_store, "folder_summary", return_value=summary):
            self.assertEqual(self.client.get("/admin/ingestion/pending/folders?kind=audio", headers=h).json(),
                             {"folders": summary})
        page = {"total": 7, "items": [{"path": "a", "blocked": False}]}
        with mock.patch.object(pending_store, "list_files", return_value=page) as lf:
            r = self.client.get("/admin/ingestion/pending/files?kind=docs&folder=F&offset=5&limit=10&q=ab", headers=h)
            self.assertEqual(r.json(), page)
            lf.assert_called_once_with("docs", "F", offset=5, limit=10, query="ab")
            self.assertEqual(self.client.get("/admin/ingestion/pending/files?kind=docs&folder=F&limit=101",
                                             headers=h).status_code, 422)
            self.assertEqual(self.client.get("/admin/ingestion/pending/files?kind=docs&folder=F&offset=-1",
                                             headers=h).status_code, 422)
        self.assertEqual(self.client.get("/admin/ingestion/pending/folders?kind=x", headers=h).status_code, 422)

    def test_reset_failures_is_audited(self):
        with mock.patch.object(pending_store, "reset_failures") as rf:
            r = self.client.post("/admin/ingestion/pending/reset", json={"kind": "docs", "paths": ["a", "b"]},
                                 headers=self.headers("Tecnología"))
        rf.assert_called_once_with("docs", ["a", "b"])
        self.assertEqual(r.json(), {"reset": 2})
        self.assertEqual(self.rbac.audit[-1][0], "ingestion.failures_reset")

    def test_report_endpoint_and_refresh(self):
        h = self.headers("Tecnología")
        self.store.set_state(REPORT, {"audio": {"pending": 4}})
        body = self.client.get("/admin/ingestion/report", headers=h).json()
        self.assertEqual(body["report"], {"audio": {"pending": 4}})
        self.client.post("/admin/ingestion/report/refresh", headers=h)
        self.assertIn(REPORT_REQUEST, self.store.state)


if __name__ == "__main__":
    unittest.main()


class RunOnceTest(unittest.TestCase):
    def test_once_refreshes_the_queue_before_the_batches(self):
        sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
        import jobs.indexing as indexing

        calls = []
        with mock.patch.object(indexing, "compute_report", lambda *a, **k: calls.append("report")), \
                mock.patch.object(indexing.batch_runner, "run_manual",
                                  lambda kind, paths, force=False: calls.append(kind) or {}):
            indexing.run_once("docs")
        self.assertEqual(calls, ["report", "docs"])

    def test_once_survives_a_failed_refresh(self):
        sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
        import jobs.indexing as indexing

        def boom(*a, **k):
            raise RuntimeError("graph down")

        calls = []
        with mock.patch.object(indexing, "compute_report", boom), \
                mock.patch.object(indexing.batch_runner, "run_manual",
                                  lambda kind, paths, force=False: calls.append(kind) or {}):
            indexing.run_once("docs")
        self.assertEqual(calls, ["docs"])
