"""What an agent sees of the skills, and loading one when it picks it (used by the agents of WP12).

Progressive disclosure, as in Anthropic's skill format: the agent's prompt lists only the name and
description of each skill the user may use (`listing`); the agent calls `load_skill` to read a skill's
full instructions and the list of its files, and `read_skill_file` to read one of its text files.

A user may use a skill only if:
  1. it is enabled, has an active version, and RBAC allows `use` on it (resource type `capability`);
  2. the agent's model (`reader`) may read the skill's data class;
  3. every capability it requires is one the user can call now (enabled, granted, not switched off in this
     chat, readable by the agent's model) — a skill never grants access to anything: its instructions only
     use tools the user already has, and every tool call still goes through the capability gateway.
The checks run when listing and again when loading, so a forged load fails too. Loading is audited
(skill and version, never the conversation).
"""
import base64
from dataclasses import dataclass

from capabilities import gateway, registry
from capabilities.skills import service
from capabilities.skills.package import is_binary
from core.prompt_safety import wrap_untrusted
from providers import gateway as model_gateway
from rbac import audit
from rbac.model import Access

MAX_FILE_CHARS = 50_000
LOAD_SKILL = "load_skill"
READ_SKILL_FILE = "read_skill_file"


class SkillError(Exception):
    """A refused or failed load; the message is safe to show the model."""


@dataclass(frozen=True)
class Skill:
    key: str
    name: str
    description: str
    version: int
    version_id: str
    data_class: str
    required_capabilities: tuple[str, ...]
    output_formats: tuple[str, ...]
    model: str | None


def _usable_capabilities(access: Access, reader, session_off) -> set[str]:
    return {spec.capability_key for spec in gateway.tools_for(access, reader, frozenset(session_off))}


def _skill(capability: registry.Capability) -> Skill | None:
    version_id = (capability.config or {}).get("active_version_id")
    if not version_id:
        return None
    try:
        frontmatter, _, _ = service.version_content(str(version_id))
    except LookupError:
        return None
    return Skill(
        key=capability.key, name=capability.name, description=capability.description,
        version=(capability.config or {}).get("active_version") or 0, version_id=str(version_id),
        data_class=capability.data_class,
        required_capabilities=tuple(frontmatter.get("required_capabilities") or ()),
        output_formats=tuple(frontmatter.get("output_formats") or ()), model=frontmatter.get("model"),
    )


def _allowed(access: Access, capability, reader, usable: set[str]) -> Skill | None:
    if capability.kind != service.KIND or not capability.enabled:
        return None
    if not access.can("use", "capability", capability.key):
        return None
    if reader is not None and not gateway.reader_allows(reader, capability.data_class):
        return None
    skill = _skill(capability)
    if skill is None or not set(skill.required_capabilities) <= usable:
        return None
    return skill


def available(access: Access, reader: str | None = None, session_off=frozenset()) -> list[Skill]:
    """The skills this user may use now, with this model (`reader`) and these MCP servers switched off."""
    snap = registry.snapshot()
    usable = _usable_capabilities(access, reader, session_off)
    skills = []
    for key in sorted(snap.capabilities):
        skill = _allowed(access, snap.capabilities[key], reader, usable)
        if skill is not None:
            skills.append(skill)
    return skills


def get(access: Access, key: str, reader: str | None = None, session_off=frozenset()) -> Skill:
    capability = registry.snapshot().get(key)
    skill = None
    if capability is not None:
        skill = _allowed(access, capability, reader, _usable_capabilities(access, reader, session_off))
    if skill is None:
        raise SkillError(f"El skill '{key}' no existe o no está disponible para este usuario.")
    return skill


def listing(skills: list[Skill]) -> str:
    """For the agent's system prompt ("" when there are none)."""
    if not skills:
        return ""
    lines = [
        "Skills disponibles (procedimientos de la empresa). Cuando la petición coincide con la descripción de "
        f"uno, llama a {LOAD_SKILL} con su nombre antes de responder y sigue sus instrucciones; usa "
        f"{READ_SKILL_FILE} para leer sus plantillas o consultas. Un skill no da acceso a herramientas nuevas.",
    ]
    for s in skills:
        formats = f" (formatos: {', '.join(s.output_formats)})" if s.output_formats else ""
        lines.append(f"- {s.key}: {s.description}{formats}")
    return "\n".join(lines)


def _files(files: dict) -> list[dict]:
    return [{"path": p, "binary": is_binary(p)} for p in sorted(files) if p != "SKILL.md"]


def load(access: Access, key: str, reader: str | None = None, session_off=frozenset()) -> dict:
    """The skill's instructions and the list of its files. Raises SkillError."""
    skill = get(access, key, reader, session_off)
    _, body, files = service.version_content(skill.version_id)
    return {"skill": skill, "instructions": body, "files": _files(files)}


def _file(skill: Skill, path: str) -> str:
    _, _, files = service.version_content(skill.version_id)
    if path == "SKILL.md" or path not in files:
        raise SkillError(f"El skill '{skill.key}' no tiene el archivo '{path}'.")
    return files[path]


def read_file(access: Access, key: str, path: str, reader: str | None = None, session_off=frozenset()) -> str:
    """A text file of the skill, for the model (binary files are for the report generator, WP11)."""
    skill = get(access, key, reader, session_off)
    value = _file(skill, path)
    if is_binary(path):
        raise SkillError(f"'{path}' es un archivo binario (plantilla o imagen): lo usa el generador de "
                         "informes, no se puede leer como texto.")
    return value


def file_bytes(access: Access, key: str, path: str, reader: str | None = None, session_off=frozenset()) -> bytes:
    """Any file of the skill as bytes (templates for the report generator, WP11)."""
    skill = get(access, key, reader, session_off)
    value = _file(skill, path)
    if is_binary(path):
        return base64.b64decode(value.removeprefix("base64:"))
    return value.encode()


def model_for(access: Access, skill: Skill, needs_tools: bool = True, needs_json_schema: bool = False,
              data_class: str | None = None) -> str | None:
    """The skill's own model, if this user may use it for the skill's data class; None means the agent's
    default model (the frontmatter's model is a preference, never a way around the model checks)."""
    if not skill.model:
        return None
    try:
        return model_gateway.authorize(access, skill.model, data_class or skill.data_class, needs_tools=needs_tools,
                                       needs_json_schema=needs_json_schema).model.ref
    except model_gateway.ModelError:
        return None


# --- As tools for an agent (WP12) -----------------------------------------------------------------------


def tool_specs() -> list[dict]:
    """OpenAI-format tool definitions for loading skills (add them only when `available` isn't empty)."""
    name = {"type": "string", "description": "El nombre del skill, como aparece en la lista de skills."}
    return [
        {"type": "function", "function": {
            "name": LOAD_SKILL, "description": "Carga las instrucciones completas de un skill y la lista de sus archivos.",
            "parameters": {"type": "object", "properties": {"name": name}, "required": ["name"],
                           "additionalProperties": False}}},
        {"type": "function", "function": {
            "name": READ_SKILL_FILE, "description": "Lee un archivo de texto de un skill (plantilla, consulta, referencia).",
            "parameters": {"type": "object", "properties": {
                "name": name, "path": {"type": "string", "description": "La ruta del archivo dentro del skill."}},
                "required": ["name", "path"], "additionalProperties": False}}},
    ]


def run_tool(access: Access, claims: dict, tool: str, args: dict, reader: str | None = None,
             session_off=frozenset()) -> str:
    """Runs load_skill / read_skill_file for the model; a refusal comes back as the tool's answer."""
    if not isinstance(args, dict) or not isinstance(args.get("name"), str):
        return "Falta el nombre del skill."
    key = args["name"].strip().replace("-", "_")
    try:
        if tool == LOAD_SKILL:
            loaded = load(access, key, reader, session_off)
            skill = loaded["skill"]
            audit.record(claims, "skill.load", "capability", skill.key, details={"version": skill.version})
            files = "\n".join(f"- {f['path']}" + (" (binario: lo usa el generador de informes)" if f["binary"] else "")
                              for f in loaded["files"]) or "(ninguno)"
            return (f"# Skill {skill.name} (versión {skill.version})\n\n{loaded['instructions']}\n\n"
                    f"## Archivos del skill\n{files}")
        if tool == READ_SKILL_FILE:
            path = args.get("path")
            if not isinstance(path, str) or not path:
                return "Falta la ruta del archivo."
            text = read_file(access, key, path, reader, session_off)
            truncated = len(text) > MAX_FILE_CHARS
            note = f"\n[Archivo truncado a {MAX_FILE_CHARS} caracteres]" if truncated else ""
            return wrap_untrusted("archivo_skill", "archivo", [({"skill": key, "ruta": path}, text[:MAX_FILE_CHARS])]) + note
    except SkillError as e:
        return str(e)
    return f"Herramienta desconocida: {tool}"


def tools_for_agent(access: Access, claims: dict, *, reader: str | None = None, session_off=frozenset()) -> list:
    """load_skill and read_skill_file as LangChain tools ([] when the user has no skills)."""
    if not available(access, reader, session_off):
        return []
    from langchain_core.tools import StructuredTool

    tools = []
    for spec in tool_specs():
        function = spec["function"]

        def run(_name=function["name"], **arguments) -> str:
            return run_tool(access, claims, _name, arguments, reader, session_off)

        tools.append(StructuredTool.from_function(func=run, name=function["name"],
                                                  description=function["description"],
                                                  args_schema=function["parameters"]))
    return tools
