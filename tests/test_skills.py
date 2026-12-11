"""Skills (WP13): package checks, upload / activate / roll back, built-in skills, and what an agent sees
(only skills whose required capabilities the user can already call; loading is checked again and audited)."""
import io
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "app"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from fastapi.testclient import TestClient  # noqa: E402

import main  # noqa: E402
from capabilities import registry  # noqa: E402
from capabilities.skills import package, runtime, service  # noqa: E402
from rbac import service as rbac_service  # noqa: E402
from rbac_fixtures import rule  # noqa: E402
from test_models import ModelsCase  # noqa: E402

MODEL = "openrouter:vendor/fast"
SKILL_MD = """---
name: informe-campanas
description: Úsalo cuando pidan el informe mensual de campañas de marketing con la plantilla de la empresa.
title: Informe mensual de campañas
required_capabilities: [demo_reader]
output_formats: [xlsx, md]
---
# Informe mensual

1. Lee las métricas con demo_reader.
2. Usa templates/informe.md como estructura y templates/informe.xlsx para el Excel.
"""


def office_file(macro=False) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("[Content_Types].xml", "<Types/>")
        archive.writestr("xl/workbook.xml", "<workbook/>")
        if macro:
            archive.writestr("xl/vbaProject.bin", b"\x00\x01")
    return buffer.getvalue()


def make_zip(skill_md=SKILL_MD, files=None, root="informe-campanas/", extra=()) -> bytes:
    files = {"templates/informe.md": "# Informe de {{mes}}\n", "templates/informe.xlsx": office_file(),
             **(files or {})}
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        if skill_md is not None:
            archive.writestr(root + "SKILL.md", skill_md)
        for name, data in files.items():
            archive.writestr(root + name, data)
        for info, data in extra:
            archive.writestr(info, data)
    return buffer.getvalue()


class PackageTest(unittest.TestCase):
    def test_valid_package_read_from_its_folder(self):
        pkg = package.read_zip(make_zip())
        self.assertEqual(pkg.frontmatter["key"], "informe_campanas")
        self.assertEqual(pkg.frontmatter["required_capabilities"], ["demo_reader"])
        self.assertEqual(set(pkg.files), {"SKILL.md", "templates/informe.md", "templates/informe.xlsx"})
        self.assertTrue(pkg.files["templates/informe.xlsx"].startswith("base64:"))
        self.assertTrue(pkg.body.startswith("# Informe mensual"))
        self.assertEqual(pkg.warnings, [])
        self.assertEqual(len(pkg.sha256), 64)

    def test_warnings_are_not_refusals(self):
        md = SKILL_MD.replace("title:", "owner: marketing\ntitle:")
        pkg = package.read_zip(make_zip(md, files={"templates/informe.html": "<p onclick='x()'>hola</p>"}))
        self.assertIn("frontmatter: clave desconocida 'owner' (se ignora)", pkg.warnings)
        self.assertTrue(any("templates/informe.html" in w and "scripts" in w for w in pkg.warnings))
        missing = package.read_zip(make_zip(md.replace("templates/informe.md", "templates/otro.md")))
        self.assertTrue(any("templates/otro.md" in w for w in missing.warnings))

    def test_refusals(self):
        link = zipfile.ZipInfo("informe-campanas/templates/link.md")
        link.external_attr = (0o120777 << 16)
        cases = {
            "not a zip": b"hola",
            "no SKILL.md": make_zip(skill_md=None),
            "no frontmatter": make_zip("# Solo instrucciones\n"),
            "bad name": make_zip(SKILL_MD.replace("name: informe-campanas", "name: Informe Campañas")),
            "short description": make_zip(SKILL_MD.replace(SKILL_MD.split("\n")[2], "description: corto")),
            "unknown format": make_zip(SKILL_MD.replace("[xlsx, md]", "[exe]")),
            "bad capability key": make_zip(SKILL_MD.replace("[demo_reader]", "[Demo Reader]")),
            "no instructions": make_zip(SKILL_MD.split("# Informe mensual")[0]),
            "script": make_zip(files={"scripts/run.py": "print(1)"}),
            "executable": make_zip(files={"bin/tool.sh": "echo"}),
            "hidden file": make_zip(files={".env": "X=1"}),
            "macro": make_zip(files={"templates/informe.xlsx": office_file(macro=True)}),
            "fake office file": make_zip(files={"templates/informe.docx": b"not a zip"}),
            "not utf-8": make_zip(files={"queries/q.sql": b"\xff\xfe\x00select"}),
            "path escape": make_zip(extra=[("../evil.md", "x")], root=""),
            "symlink": make_zip(extra=[(link, "/etc/passwd")]),
        }
        for name, data in cases.items():
            with self.assertRaises(package.PackageError, msg=name):
                package.read_zip(data)

    def test_size_limits(self):
        with self.assertRaises(package.PackageError):
            package.read_zip(b"0" * (package.MAX_ZIP_BYTES + 1))
        many = make_zip(files={f"references/r{i}.md": "x" for i in range(package.MAX_FILES + 1)})
        with self.assertRaises(package.PackageError):
            package.read_zip(many)


class SkillCase(ModelsCase):
    def setUp(self):
        super().setUp()
        service.version_content.cache_clear()
        self.addCleanup(service.version_content.cache_clear)
        self.client = TestClient(main.app)
        self.admin = self.rbac.headers("Marketing", roles=["tool_admin"])
        self.reader = self.tool("demo_reader", "internal")

    def tool(self, key, data_class, enabled=True):
        cap = registry.create_capability(key, "tool", key, "", "read", data_class, {}, "t")
        registry.add_operation(cap["id"], "read", "Lee", {"type": "object"}, {}, True, "t")
        registry.update_operation(cap["id"], "read", {"enabled": True}, "t")
        if enabled:
            cap = registry.update_capability(cap, {"enabled": True}, "t")
        return cap

    def upload(self, data=None, headers=None):
        return self.client.post("/admin/skills/upload", content=data if data is not None else make_zip(),
                                headers={**(headers or self.admin), "Content-Type": "application/zip"})

    def enabled_skill(self, data=None) -> dict:
        r = self.upload(data)
        self.assertEqual(r.status_code, 201, r.text)
        return registry.update_capability(r.json()["capability"], {"enabled": True}, "t")

    def member(self, skill="informe_campanas", tools=("demo_reader",), models=(MODEL,), department="Marketing"):
        rules = [rule("capability", k) for k in (skill, *tools) if k] + [rule("model", m) for m in models]
        claims = self.rbac.claims(department, rules=rules)
        return rbac_service.access_for(claims["user_id"]), claims


class LifecycleTest(SkillCase):
    def test_first_upload_creates_a_disabled_skill_with_that_version_active(self):
        r = self.upload()
        self.assertEqual(r.status_code, 201, r.text)
        body = r.json()
        capability = body["capability"]
        self.assertTrue(body["activated"])
        self.assertEqual((capability["key"], capability["kind"], capability["enabled"]),
                         ("informe_campanas", "skill", False))
        self.assertEqual(capability["name"], "Informe mensual de campañas")
        self.assertEqual(capability["config"]["active_version"], 1)
        self.assertEqual(capability["data_class"], "internal")  # at least internal: company templates
        self.assertNotIn("body", body["version"])
        self.assertEqual(self.rbac.audit[-1][0], "skill.upload")

        detail = self.client.get(f"/admin/skills/versions/{body['version']['id']}", headers=self.admin).json()
        self.assertTrue(detail["body"].startswith("# Informe mensual"))
        self.assertIn("templates/informe.md", detail["texts"])
        self.assertNotIn("templates/informe.xlsx", detail["texts"])  # binary: path and size only
        xlsx = next(f for f in detail["files"] if f["path"] == "templates/informe.xlsx")
        self.assertTrue(xlsx["binary"])

    def test_only_skill_admins(self):
        member = self.rbac.headers("Marketing")
        self.assertEqual(self.upload(headers=member).status_code, 403)
        self.assertEqual(self.client.get("/admin/skills", headers=member).status_code, 403)

    def test_problems_are_listed(self):
        r = self.upload(make_zip(SKILL_MD.replace("[demo_reader]", "[no_such_tool]")))
        self.assertEqual(r.status_code, 422)
        self.assertIn("La capacidad requerida 'no_such_tool' no existe", r.json()["detail"]["problems"])
        r = self.upload(make_zip(files={"run.py": "x"}))
        self.assertEqual(r.status_code, 422)
        self.assertEqual(self.client.post("/admin/skills/upload", content=b"0" * (package.MAX_ZIP_BYTES + 1),
                                          headers={**self.admin, "Content-Type": "application/zip"}).status_code, 413)

    def test_a_skill_cannot_require_a_skill_or_take_another_kinds_key(self):
        self.upload()
        other = SKILL_MD.replace("informe-campanas", "otro-informe").replace("[demo_reader]", "[informe_campanas]")
        r = self.upload(make_zip(other))
        self.assertEqual(r.status_code, 422)
        self.assertIn("otro skill", r.json()["detail"]["problems"][0])
        r = self.upload(make_zip(SKILL_MD.replace("name: informe-campanas", "name: demo-reader")))
        self.assertEqual(r.status_code, 409)

    def test_new_versions_wait_for_activation_and_rollback(self):
        first = self.upload().json()
        v2 = self.upload(make_zip(SKILL_MD.replace("title: Informe mensual de campañas", "title: Informe v2"))).json()
        self.assertFalse(v2["activated"])
        self.assertEqual(v2["version"]["version"], 2)
        capability_id = first["capability"]["id"]
        listing = self.client.get("/admin/skills", headers=self.admin).json()["skills"][0]
        self.assertEqual((listing["versions"], listing["newer_versions"]), (2, [2]))

        r = self.client.post(f"/admin/skills/versions/{v2['version']['id']}/activate", headers=self.admin)
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual((r.json()["config"]["active_version"], r.json()["name"]), (2, "Informe v2"))
        self.assertEqual(self.rbac.audit[-1][4], {"from": 1, "to": 2})

        r = self.client.post(f"/admin/skills/{capability_id}/rollback", json={"version": 1}, headers=self.admin)
        self.assertEqual((r.json()["config"]["active_version"], r.json()["name"]), (1, "Informe mensual de campañas"))
        r = self.client.post(f"/admin/skills/{capability_id}/rollback", json={"version": 9}, headers=self.admin)
        self.assertEqual(r.status_code, 404)

    def test_activation_needs_the_required_capabilities(self):
        first = self.upload().json()
        registry.delete_capability(self.reader["id"])
        r = self.client.post(f"/admin/skills/versions/{first['version']['id']}/activate", headers=self.admin)
        self.assertEqual(r.status_code, 409)

    def test_data_class_follows_the_required_capabilities_and_is_never_lowered(self):
        self.tool("crm_reader", "sensitive")
        md = SKILL_MD.replace("[demo_reader]", "[demo_reader, crm_reader]")
        capability = self.upload(make_zip(md)).json()["capability"]
        self.assertEqual(capability["data_class"], "sensitive")
        v2 = self.upload().json()["version"]
        r = self.client.post(f"/admin/skills/versions/{v2['id']}/activate", headers=self.admin)
        self.assertEqual(r.json()["data_class"], "sensitive")

    def test_enabling_needs_an_active_version_and_config_is_the_skill_editors(self):
        bare = registry.create_capability("vacio", "skill", "Vacío", "", "read", "internal", {}, "t")
        capabilities_admin = self.rbac.headers("Marketing", roles=["super_admin"])
        r = self.client.patch(f"/admin/capabilities/{bare['id']}", json={"enabled": True}, headers=capabilities_admin)
        self.assertEqual(r.status_code, 409)
        with self.assertRaises(ValueError):
            registry.update_capability(bare, {"config": {"instructions": "x"}}, "t")
        skill = self.upload().json()["capability"]
        r = self.client.patch(f"/admin/capabilities/{skill['id']}", json={"enabled": True}, headers=capabilities_admin)
        self.assertEqual(r.status_code, 200, r.text)

    def test_model_problems_are_warnings(self):
        md = SKILL_MD.replace("output_formats", "model: openrouter:vendor/missing\noutput_formats")
        r = self.upload(make_zip(md))
        self.assertEqual(r.status_code, 201, r.text)
        self.assertTrue(any(w.startswith("model:") for w in r.json()["version"]["report"]["warnings"]))


class BuiltinTest(SkillCase):
    def write(self, folder: Path, skill_md=SKILL_MD):
        (folder / "informe").mkdir(parents=True, exist_ok=True)
        (folder / "informe" / "SKILL.md").write_text(skill_md)
        (folder / "informe" / "templates").mkdir(exist_ok=True)
        (folder / "informe" / "templates" / "informe.md").write_text("# Informe\n")
        (folder / "informe" / "templates" / "informe.xlsx").write_bytes(office_file())

    def test_sync_adds_keeps_and_updates(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            self.write(folder)
            (folder / "roto").mkdir()
            (folder / "roto" / "SKILL.md").write_text("sin frontmatter")
            report = service.sync_builtin(folder)
            self.assertEqual(report["added"], ["informe_campanas"])
            self.assertEqual(report["errors"][0]["folder"], "roto")
            capability = registry.list_capabilities("skill")[0]
            self.assertFalse(capability["enabled"])
            self.assertTrue(capability["config"]["builtin"])
            registry.update_capability(capability, {"enabled": True}, "t")

            self.assertEqual(service.sync_builtin(folder)["unchanged"], ["informe_campanas"])
            self.write(folder, SKILL_MD.replace("1. Lee", "1. Primero lee"))
            self.assertEqual(service.sync_builtin(folder)["updated"], ["informe_campanas"])
            capability = registry.list_capabilities("skill")[0]
            self.assertEqual(capability["config"]["active_version"], 2)  # a new built-in version is active at once
            self.assertTrue(capability["enabled"])

        r = self.upload()
        self.assertEqual(r.status_code, 409)  # an upload can't replace a built-in skill

    def test_an_uploaded_skill_is_not_overwritten_by_the_sync(self):
        self.upload()
        with tempfile.TemporaryDirectory() as tmp:
            self.write(Path(tmp))
            report = service.sync_builtin(Path(tmp))
        self.assertEqual(report["added"] + report["updated"], [])
        self.assertEqual(len(report["errors"]), 1)

    def test_no_folder_no_skills(self):
        self.assertEqual(service.sync_builtin(Path("/nonexistent")),
                         {"added": [], "updated": [], "unchanged": [], "errors": []})


class RuntimeTest(SkillCase):
    def test_listed_only_with_every_required_capability(self):
        self.enabled_skill()
        access, _ = self.member()
        skills = runtime.available(access)
        self.assertEqual([s.key for s in skills], ["informe_campanas"])
        self.assertEqual(skills[0].output_formats, ("xlsx", "md"))
        self.assertIn("informe_campanas: Úsalo cuando", runtime.listing(skills))
        self.assertEqual(runtime.listing([]), "")

        no_tool, _ = self.member(tools=())  # the skill never grants the tool it needs
        self.assertEqual(runtime.available(no_tool), [])
        no_skill, _ = self.member(skill=None)
        self.assertEqual(runtime.available(no_skill), [])

        registry.update_capability(self.reader, {"enabled": False}, "t")
        self.assertEqual(runtime.available(access), [])

    def test_disabled_skill_is_not_listed(self):
        self.upload()
        access, _ = self.member()
        self.assertEqual(runtime.available(access), [])

    def test_reader_must_accept_the_skill_data_class(self):
        self.tool("crm_reader", "sensitive")
        self.enabled_skill(make_zip(SKILL_MD.replace("[demo_reader]", "[demo_reader, crm_reader]")))
        access, _ = self.member(tools=("demo_reader", "crm_reader"))
        self.assertEqual(len(runtime.available(access)), 1)
        self.assertEqual(runtime.available(access, reader=MODEL), [])  # vendor/fast reads up to internal

    def test_load_and_read_files_as_tools(self):
        self.enabled_skill()
        access, claims = self.member()
        text = runtime.run_tool(access, claims, runtime.LOAD_SKILL, {"name": "informe-campanas"})
        self.assertIn("1. Lee las métricas con demo_reader.", text)
        self.assertIn("templates/informe.xlsx (binario", text)
        self.assertEqual(self.rbac.audit[-1][:3], ("skill.load", "capability", "informe_campanas"))

        text = runtime.run_tool(access, claims, runtime.READ_SKILL_FILE,
                                {"name": "informe_campanas", "path": "templates/informe.md"})
        self.assertIn("# Informe de {{mes}}", text)
        self.assertTrue(text.startswith("<archivo_skill>"))
        self.assertIn("binario", runtime.run_tool(access, claims, runtime.READ_SKILL_FILE,
                                                  {"name": "informe_campanas", "path": "templates/informe.xlsx"}))
        self.assertIn("no tiene el archivo", runtime.run_tool(access, claims, runtime.READ_SKILL_FILE,
                                                              {"name": "informe_campanas", "path": "../x.md"}))
        self.assertEqual(runtime.file_bytes(access, "informe_campanas", "templates/informe.xlsx"), office_file())

    def test_forged_load_is_refused(self):
        self.enabled_skill()
        outsider, claims = self.member(tools=())
        audits = len(self.rbac.audit)
        text = runtime.run_tool(outsider, claims, runtime.LOAD_SKILL, {"name": "informe_campanas"})
        self.assertIn("no está disponible", text)
        self.assertEqual(len(self.rbac.audit), audits)
        self.assertEqual(runtime.run_tool(outsider, claims, runtime.LOAD_SKILL, {}), "Falta el nombre del skill.")
        self.assertEqual(runtime.tools_for_agent(outsider, claims), [])

    def test_agent_tools(self):
        self.enabled_skill()
        access, claims = self.member()
        tools = runtime.tools_for_agent(access, claims)
        self.assertEqual([t.name for t in tools], [runtime.LOAD_SKILL, runtime.READ_SKILL_FILE])
        self.assertIn("# Informe mensual", tools[0].invoke({"name": "informe_campanas"}))

    def test_skill_model_only_when_the_user_may_use_it(self):
        self.enabled_skill(make_zip(SKILL_MD.replace("output_formats", f"model: {MODEL}\noutput_formats")))
        access, _ = self.member()
        skill = runtime.available(access)[0]
        self.registry_model_tools(True)
        self.assertEqual(runtime.model_for(access, skill), MODEL)
        no_model, _ = self.member(models=())
        self.assertIsNone(runtime.model_for(no_model, runtime.available(no_model)[0]))

    def registry_model_tools(self, value: bool):
        from providers import registry as model_registry

        model_registry.update_model(self.model_row("vendor/fast"), {"supports_tools": value}, "t")

    def test_me_skills(self):
        self.enabled_skill()
        claims = self.member()[1]
        from core import security

        headers = {"Authorization": f"Bearer {security.create_access_token(claims)}"}
        skills = self.client.get("/me/skills", headers=headers).json()["skills"]
        self.assertEqual([(s["key"], s["version"], s["output_formats"]) for s in skills],
                         [("informe_campanas", 1, ["xlsx", "md"])])

    def test_me_skills_filters_like_the_agent(self):
        from core import security

        ads = registry.create_capability("ads", "mcp", "Anuncios", "", "read", "internal",
                                         {"url": "https://mcp.example.com/mcp"}, "t")
        registry.add_operation(ads["id"], "list", "Lista", {"type": "object"}, {}, True, "t")
        registry.update_operation(ads["id"], "list", {"enabled": True}, "t")
        registry.update_capability(ads, {"enabled": True}, "t")
        self.enabled_skill(make_zip(SKILL_MD.replace("[demo_reader]", "[demo_reader, ads]")))
        self.registry_model_tools(True)
        claims = self.rbac.claims("Marketing", rules=[rule("capability", k) for k in
                                                      ("informe_campanas", "demo_reader", "ads")]
                                  + [rule("model", MODEL), rule("agent", "reports")])
        headers = {"Authorization": f"Bearer {security.create_access_token(claims)}"}
        self.assertIsNone(self.client.get("/me/skills", headers=headers).json()["model"])  # no reports model yet
        self.assertEqual(self.client.put("/me/models/reports", json={"model": MODEL}, headers=headers).status_code,
                         200)

        def keys(**params):
            r = self.client.get("/me/skills", params=params, headers=headers)
            self.assertEqual(r.status_code, 200, r.text)
            return r.json()

        body = keys()
        self.assertEqual([s["key"] for s in body["skills"]], ["informe_campanas"])
        self.assertEqual(body["model"], MODEL)  # the user's reports model filtered it
        # An MCP server switched off in the conversation removes the skills that need it
        body = keys(disabled_mcps=["ads", "other"])
        self.assertEqual((body["skills"], body["disabled_mcps"]), ([], ["ads", "other"]))
        self.assertEqual([s["key"] for s in keys(model=MODEL)["skills"]], ["informe_campanas"])
        # Only a model the user may pick for the reports agent
        self.assertEqual(self.client.get("/me/skills", params={"model": "openai:otro"}, headers=headers).status_code,
                         422)


if __name__ == "__main__":
    unittest.main()
