"""Reading and checking an uploaded code tool package (a zip).

The zip holds tool.yaml (the manifest) and handler.py (`def run(args, ctx)`), plus other text files. It is
refused on: size (MAX_ZIP_BYTES compressed, MAX_TOTAL_BYTES uncompressed), file count, names that leave
the package (absolute, "..", backslashes), links, file types other than text (MAX allowed extensions),
undecodable text, a manifest that doesn't validate, Python that doesn't parse, or no `run` in handler.py.
Static checks (risky imports and calls: os, subprocess, eval, dunder attributes...) are warnings for the
reviewer, and a version that has any can only be approved by a super_admin (risky_notes; service.approve).
The sandbox stays the security boundary: this list raises who must look, it doesn't make code safe.
"""
import ast
import hashlib
import io
import json
import stat
import zipfile
from typing import Literal

import jsonschema
import yaml
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from capabilities.catalog import KEY_PATTERN
from capabilities.configs import validate_arg_schema

MAX_ZIP_BYTES = 1024 * 1024
MAX_TOTAL_BYTES = 5 * 1024 * 1024
MAX_FILES = 50
TEXT_EXTENSIONS = (".py", ".yaml", ".yml", ".json", ".txt", ".md", ".csv")
REVIEW_IMPORTS = {"os", "sys", "subprocess", "socket", "ctypes", "importlib", "shutil", "multiprocessing",
                  "threading", "pickle", "marshal", "urllib", "http", "requests", "httpx", "builtins", "signal"}
REVIEW_CALLS = {"eval", "exec", "compile", "__import__", "open", "getattr", "setattr", "globals", "locals"}


class PackageError(ValueError):
    def __init__(self, problems: list[str]):
        self.problems = problems
        super().__init__("; ".join(problems))


class ToolTest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=100)
    args: dict = Field(default_factory=dict)
    expect: dict | list | str | int | float | bool | None = None  # the output must equal this, when given
    expect_error: bool = False
    llm_responses: list = Field(default_factory=list, max_length=20)  # what ctx.llm answers, in order


class LLMSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")

    model: str = Field(min_length=1, max_length=220)  # "provider:model", from the allowlist
    max_calls: int = Field(5, ge=1, le=20)
    max_tokens: int = Field(1000, ge=16, le=16_000)


class Manifest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    key: str = Field(pattern=KEY_PATTERN)
    name: str = Field(min_length=1, max_length=100)
    description: str = Field(min_length=1, max_length=2000)  # what the agent's model reads
    # What the tool may receive and returns (its model must accept it)
    data_class: Literal["public", "internal", "sensitive"]
    input_schema: dict = Field(default_factory=lambda: {"type": "object", "properties": {}})
    output_schema: dict | None = None
    timeout_seconds: int = Field(30, ge=1, le=120)
    memory_mb: int = Field(256, ge=64, le=1024)
    llm: LLMSettings | None = None
    # Outbound hosts the code needs. Recorded for the reviewer; the runner has no internet access yet
    allowed_hosts: list[str] = Field(default_factory=list, max_length=10)
    tests: list[ToolTest] = Field(min_length=1, max_length=20)

    @field_validator("input_schema")
    @classmethod
    def input_object(cls, value: dict) -> dict:
        return validate_arg_schema(value)

    @field_validator("output_schema")
    @classmethod
    def output_object(cls, value: dict | None) -> dict | None:
        if value is not None:
            try:
                jsonschema.Draft202012Validator.check_schema(value)
            except jsonschema.SchemaError as e:
                raise ValueError(f"output_schema no es un JSON Schema válido: {e.message}") from None
        return value

    @field_validator("allowed_hosts")
    @classmethod
    def hostnames(cls, value: list[str]) -> list[str]:
        import re

        for host in value:
            if not re.match(r"^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$", host):
                raise ValueError(f"allowed_hosts: {host!r} no es un nombre de host")
        return value


class Package(BaseModel):
    manifest: dict
    files: dict[str, str]
    sha256: str
    warnings: list[str]


def _errors(error: ValidationError) -> list[str]:
    return [f"tool.yaml {'.'.join(str(p) for p in e['loc'])}: {e['msg'].removeprefix('Value error, ')}"
            for e in error.errors()]


def _read_zip(data: bytes) -> dict[str, str]:
    if len(data) > MAX_ZIP_BYTES:
        raise PackageError([f"El zip supera {MAX_ZIP_BYTES // 1024} KB"])
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile:
        raise PackageError(["No es un archivo zip válido"]) from None
    entries = [i for i in archive.infolist() if not i.is_dir()]
    problems, files, total = [], {}, 0
    if len(entries) > MAX_FILES:
        raise PackageError([f"El paquete tiene más de {MAX_FILES} archivos"])
    for info in entries:
        name = info.filename
        parts = name.split("/")
        if name.startswith("/") or "\\" in name or any(p in ("", ".", "..") for p in parts):
            problems.append(f"{name}: ruta no permitida")
            continue
        if stat.S_ISLNK(info.external_attr >> 16):
            problems.append(f"{name}: los enlaces no están permitidos")
            continue
        if not name.lower().endswith(TEXT_EXTENSIONS):
            problems.append(f"{name}: tipo de archivo no permitido (solo {', '.join(TEXT_EXTENSIONS)})")
            continue
        total += info.file_size
        if total > MAX_TOTAL_BYTES:
            raise PackageError([f"El contenido supera {MAX_TOTAL_BYTES // (1024 * 1024)} MB"])
        raw = archive.read(info)
        if len(raw) != info.file_size:
            problems.append(f"{name}: tamaño incoherente")
            continue
        try:
            files[name] = raw.decode("utf-8")
        except UnicodeDecodeError:
            problems.append(f"{name}: no es texto UTF-8")
    if problems:
        raise PackageError(problems)
    return files


def _review(name: str, tree: ast.AST) -> list[str]:
    notes = []
    for node in ast.walk(tree):
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            modules = [a.name for a in node.names] if isinstance(node, ast.Import) else [node.module or ""]
            for module in modules:
                if module.split(".")[0] in REVIEW_IMPORTS:
                    notes.append(f"{name}:{node.lineno}: importa {module}")
        elif isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in REVIEW_CALLS:
            notes.append(f"{name}:{node.lineno}: llama a {node.func.id}()")
        elif isinstance(node, ast.Attribute) and node.attr.startswith("__") and node.attr.endswith("__"):
            notes.append(f"{name}:{node.lineno}: usa {node.attr}")
    return notes


def risky_notes(files: dict[str, str]) -> list[str]:
    """The risky imports and calls of the package's Python files (unparsable files are skipped: an upload
    with one is refused anyway). Worked out from the stored files, which never change after upload."""
    notes = []
    for name, text in sorted(files.items()):
        if name.endswith(".py"):
            try:
                notes += _review(name, ast.parse(text, filename=name))
            except SyntaxError:
                continue
    return notes


def read_package(data: bytes) -> Package:
    """Raises PackageError with every problem found."""
    files = _read_zip(data)
    problems = []
    for required in ("tool.yaml", "handler.py"):
        if required not in files:
            problems.append(f"Falta {required} en la raíz del paquete")
    if problems:
        raise PackageError(problems)
    try:
        raw_manifest = yaml.safe_load(files["tool.yaml"])
    except yaml.YAMLError as e:
        raise PackageError([f"tool.yaml no es YAML válido: {str(e)[:200]}"]) from None
    try:
        manifest = Manifest.model_validate(raw_manifest if isinstance(raw_manifest, dict) else {})
    except ValidationError as e:
        raise PackageError(_errors(e)) from None
    warnings = []
    for name, text in files.items():
        if not name.endswith(".py"):
            continue
        try:
            tree = ast.parse(text, filename=name)
        except SyntaxError as e:
            problems.append(f"{name}:{e.lineno}: error de sintaxis: {e.msg}")
            continue
        warnings += _review(name, tree)
        if name == "handler.py" and not any(isinstance(n, ast.FunctionDef) and n.name == "run" for n in tree.body):
            problems.append("handler.py debe definir run(args, ctx)")
    if problems:
        raise PackageError(problems)
    if manifest.allowed_hosts:
        warnings.append("allowed_hosts: el runner todavía no tiene acceso a internet; estas llamadas fallarán")
    digest = hashlib.sha256(json.dumps(files, sort_keys=True).encode()).hexdigest()
    return Package(manifest=manifest.model_dump(mode="json", exclude_none=True), files=files, sha256=digest,
                   warnings=warnings)
