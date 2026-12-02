"""Reading and checking a skill package.

A package (Anthropic's skill format) is a folder, uploaded as a zip:

    nombre-del-skill/
      SKILL.md        frontmatter (YAML) + the instructions in Markdown
      templates/      report templates (md, html, xlsx, docx, pptx layouts...)
      queries/        saved SQL the instructions refer to
      ...             other references (md, csv, json, images, fonts)

SKILL.md frontmatter:
    name: informe-mensual-campanas        # lowercase letters, digits and hyphens; becomes the key
    description: Cuándo usar este skill... # what the agent sees when choosing (at most 1024 characters)
    title: Informe mensual de campañas     # optional display name
    required_capabilities: [meta_ads]      # capability keys the procedure uses (never granted by the skill)
    output_formats: [xlsx, pdf]            # optional
    model: openrouter:vendor/model         # optional (WP4b): checked on activation and at run time

Skills never contain code. Refused: anything but the allowed file types (no scripts or executables, no
macro-enabled Office files), names that leave the package, links, size or count limits, a missing or
invalid SKILL.md. A zip whose files are all inside one folder is read from that folder. Things worth a look
(text that reads like an instruction to ignore rules, files the instructions name but the package lacks,
scripts inside HTML/SVG templates, unknown frontmatter keys) are warnings for the admin, not errors.
"""
import base64
import hashlib
import io
import json
import re
import stat
import zipfile
from pathlib import Path
from typing import Literal

import yaml
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from capabilities.catalog import KEY_PATTERN
from core import prompt_safety

MAX_ZIP_BYTES = 5 * 1024 * 1024
MAX_TOTAL_BYTES = 20 * 1024 * 1024
MAX_FILES = 100
MAX_SKILL_MD_CHARS = 100_000

TEXT_EXTENSIONS = (".md", ".txt", ".sql", ".csv", ".json", ".yaml", ".yml", ".html", ".htm", ".css", ".j2",
                   ".jinja", ".jinja2", ".xml", ".svg")
BINARY_EXTENSIONS = (".xlsx", ".docx", ".pptx", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".pdf", ".ttf", ".otf",
                     ".woff", ".woff2")
OFFICE_EXTENSIONS = (".xlsx", ".docx", ".pptx")
OUTPUT_FORMATS = ("md", "csv", "xlsx", "pdf", "html", "docx", "pptx")
KNOWN_KEYS = {"name", "description", "title", "required_capabilities", "output_formats", "model", "license",
              "metadata", "version"}
NAME_PATTERN = r"^[a-z][a-z0-9-]{1,62}$"
SCRIPT = re.compile(r"<\s*script\b|\bon[a-z]+\s*=|javascript:", re.I)
FILE_REFERENCE = re.compile(r"(?<![\w/.-])((?:templates|queries|references|assets|resources)/[\w./-]+\.\w+)")


class PackageError(ValueError):
    def __init__(self, problems: list[str]):
        super().__init__("; ".join(problems))
        self.problems = problems


class Frontmatter(BaseModel):
    model_config = ConfigDict(extra="ignore")

    name: str = Field(pattern=NAME_PATTERN)
    description: str = Field(min_length=20, max_length=1024)
    title: str | None = Field(None, min_length=1, max_length=120)
    required_capabilities: list[str] = Field(default_factory=list, max_length=30)
    output_formats: list[Literal[OUTPUT_FORMATS]] = Field(default_factory=list, max_length=len(OUTPUT_FORMATS))
    model: str | None = Field(None, min_length=3, max_length=200)

    @field_validator("required_capabilities")
    @classmethod
    def _keys(cls, value):
        for key in value:
            if not isinstance(key, str) or not re.match(KEY_PATTERN, key):
                raise ValueError(f"'{key}' no es una clave de capacidad válida")
        return list(dict.fromkeys(value))

    @field_validator("description")
    @classmethod
    def _one_paragraph(cls, value):
        return " ".join(value.split())

    @property
    def key(self) -> str:
        return self.name.replace("-", "_")


class Package(BaseModel):
    frontmatter: dict  # validated, with "key" added
    body: str  # SKILL.md without its frontmatter
    files: dict[str, str]  # path -> text, or "base64:<data>" for binary files; SKILL.md included
    sha256: str
    warnings: list[str]


def is_binary(path: str) -> bool:
    return path.lower().endswith(BINARY_EXTENSIONS)


def _allowed(path: str) -> bool:
    return path.lower().endswith(TEXT_EXTENSIONS + BINARY_EXTENSIONS)


def _check_path(path: str) -> str | None:
    parts = path.split("/")
    if path.startswith("/") or "\\" in path or any(p in ("", ".", "..") for p in parts) or len(path) > 200:
        return f"{path}: ruta no permitida"
    if any(p.startswith(".") for p in parts):
        return f"{path}: archivos ocultos no permitidos"
    if not _allowed(path):
        return (f"{path}: tipo de archivo no permitido (texto: {', '.join(TEXT_EXTENSIONS)}; "
                f"plantillas e imágenes: {', '.join(BINARY_EXTENSIONS)})")
    return None


def _office_problem(path: str, raw: bytes) -> str | None:
    try:
        with zipfile.ZipFile(io.BytesIO(raw)) as z:
            names = [n.lower() for n in z.namelist()]
    except zipfile.BadZipFile:
        return f"{path}: no es un archivo de Office válido"
    if any(n.endswith("vbaproject.bin") or n.endswith(".bin") and "activex" in n for n in names):
        return f"{path}: contiene macros o controles ActiveX"
    return None


def _decode(path: str, raw: bytes) -> tuple[str | None, str | None]:
    """(stored value, problem)."""
    if is_binary(path):
        if path.lower().endswith(OFFICE_EXTENSIONS):
            problem = _office_problem(path, raw)
            if problem:
                return None, problem
        return "base64:" + base64.b64encode(raw).decode(), None
    try:
        return raw.decode("utf-8-sig"), None
    except UnicodeDecodeError:
        return None, f"{path}: no es texto UTF-8"


def _common_root(names: list[str]) -> str:
    """The single folder every file is inside ("" if there isn't one)."""
    tops = {n.split("/", 1)[0] for n in names}
    if len(tops) == 1 and all("/" in n for n in names):
        return next(iter(tops)) + "/"
    return ""


def _read_zip(data: bytes) -> dict[str, str]:
    if len(data) > MAX_ZIP_BYTES:
        raise PackageError([f"El zip supera {MAX_ZIP_BYTES // (1024 * 1024)} MB"])
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile:
        raise PackageError(["No es un archivo zip válido"]) from None
    entries = [i for i in archive.infolist() if not i.is_dir() and not i.filename.startswith("__MACOSX/")
               and not i.filename.split("/")[-1] == ".DS_Store"]
    if len(entries) > MAX_FILES:
        raise PackageError([f"El paquete tiene más de {MAX_FILES} archivos"])
    if sum(i.file_size for i in entries) > MAX_TOTAL_BYTES:
        raise PackageError([f"El contenido supera {MAX_TOTAL_BYTES // (1024 * 1024)} MB"])
    root = _common_root([i.filename for i in entries])
    problems, files = [], {}
    for info in entries:
        path = info.filename[len(root):]
        problem = _check_path(path)
        if problem is None and stat.S_ISLNK(info.external_attr >> 16):
            problem = f"{path}: los enlaces no están permitidos"
        if problem:
            problems.append(problem)
            continue
        raw = archive.read(info)
        if len(raw) != info.file_size:
            problems.append(f"{path}: tamaño incoherente")
            continue
        value, problem = _decode(path, raw)
        if problem:
            problems.append(problem)
        else:
            files[path] = value
    if problems:
        raise PackageError(problems)
    return files


def _read_folder(folder: Path) -> dict[str, str]:
    """A built-in skill shipped with the app (same rules as a zip)."""
    problems, files, total = [], {}, 0
    paths = sorted(p for p in folder.rglob("*") if p.is_file() and p.name != ".DS_Store"
                   and "__pycache__" not in p.parts)
    if len(paths) > MAX_FILES:
        raise PackageError([f"El paquete tiene más de {MAX_FILES} archivos"])
    for p in paths:
        path = p.relative_to(folder).as_posix()
        problem = _check_path(path) or (f"{path}: los enlaces no están permitidos" if p.is_symlink() else None)
        if problem:
            problems.append(problem)
            continue
        raw = p.read_bytes()
        total += len(raw)
        if total > MAX_TOTAL_BYTES:
            raise PackageError([f"El contenido supera {MAX_TOTAL_BYTES // (1024 * 1024)} MB"])
        value, problem = _decode(path, raw)
        if problem:
            problems.append(problem)
        else:
            files[path] = value
    if problems:
        raise PackageError(problems)
    return files


def split_frontmatter(text: str) -> tuple[dict, str]:
    match = re.match(r"^---[ \t]*\n(.*?)\n---[ \t]*(?:\n|$)", text, re.S)
    if not match:
        raise PackageError(["SKILL.md debe empezar con un bloque de frontmatter entre líneas '---'"])
    try:
        raw = yaml.safe_load(match.group(1))
    except yaml.YAMLError as e:
        raise PackageError([f"El frontmatter de SKILL.md no es YAML válido: {str(e)[:200]}"]) from None
    if not isinstance(raw, dict):
        raise PackageError(["El frontmatter de SKILL.md debe ser un objeto (clave: valor)"])
    return raw, text[match.end():].strip()


def _validate(files: dict[str, str]) -> Package:
    if "SKILL.md" not in files:
        raise PackageError(["Falta SKILL.md en la raíz del paquete"])
    text = files["SKILL.md"]
    if len(text) > MAX_SKILL_MD_CHARS:
        raise PackageError([f"SKILL.md supera {MAX_SKILL_MD_CHARS // 1000} mil caracteres"])
    raw, body = split_frontmatter(text)
    try:
        frontmatter = Frontmatter.model_validate(raw)
    except ValidationError as e:
        raise PackageError([f"SKILL.md {'.'.join(str(p) for p in err['loc'])}: "
                            f"{err['msg'].removeprefix('Value error, ')}" for err in e.errors()]) from None
    if not body:
        raise PackageError(["SKILL.md no tiene instrucciones después del frontmatter"])
    warnings = [f"frontmatter: clave desconocida '{k}' (se ignora)" for k in sorted(set(raw) - KNOWN_KEYS)]
    for path, value in files.items():
        if is_binary(path):
            continue
        rule = prompt_safety.find_injection(value, strong_only=True)
        if rule:
            warnings.append(f"{path}: contiene texto que parece una instrucción para el modelo ({rule})")
        if path.lower().endswith((".html", ".htm", ".svg")) and SCRIPT.search(value):
            warnings.append(f"{path}: contiene scripts o manejadores de eventos (no se ejecutarán)")
    for reference in sorted(set(FILE_REFERENCE.findall(body))):
        if reference not in files:
            warnings.append(f"SKILL.md menciona {reference}, que no está en el paquete")
    digest = hashlib.sha256(json.dumps(files, sort_keys=True).encode()).hexdigest()
    fm = {**frontmatter.model_dump(mode="json", exclude_none=True), "key": frontmatter.key}
    return Package(frontmatter=fm, body=body, files=files, sha256=digest, warnings=warnings)


def read_zip(data: bytes) -> Package:
    """Raises PackageError with every problem found."""
    return _validate(_read_zip(data))


def read_folder(folder: Path) -> Package:
    return _validate(_read_folder(folder))
