"""One report, ready for any format: text blocks, figures, tables, charts, sources and metadata.

The agent gives the text (Markdown), its figures and *where* the tables are (result_id + path + columns) and
how to chart them; the rows themselves are read here from the whole tool outputs (agents/reports/results.py),
so every number in a table or chart is the tool's. A table or chart that cannot be built is left out and
said in the report's notes.
"""
import json
import os
import re
from dataclasses import dataclass, field
from datetime import date, datetime
from zoneinfo import ZoneInfo

from agents.reports import results
from capabilities import periods
from reports import markdown, tables

MAX_TABLES = 10
MAX_CHARTS = 6
MAX_POINTS = {"bar": 30, "line": 400, "pie": 10}
MAX_SERIES = 5
CHART_KINDS = tuple(MAX_POINTS)
BRAND_NAME_ENV = "REPORT_BRAND_NAME"
BRAND_COLOR_ENV = "REPORT_BRAND_COLOR"
DEFAULT_BRAND_NAME = "Cooperativa Barcelona"
DEFAULT_BRAND_COLOR = "#1F4E79"
_HEX = re.compile(r"^#[0-9A-Fa-f]{6}$")
_ISO_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


@dataclass
class Column:
    key: str
    label: str
    kind: str  # number, date, text


@dataclass
class Table:
    title: str
    columns: list[Column]
    rows: list[list]  # values in column order: int/float, date, str or None
    total_rows: int  # rows in the output (the table holds at most tables.MAX_ROWS)
    source: str  # "Meta Ads · insights · 2026-11-01 a 2026-11-30"


@dataclass
class Chart:
    title: str
    kind: str  # bar, line, pie
    categories: list[str]
    series: list[tuple[str, list]]  # (name, values: float or None)
    table: int  # index of its table in Document.tables
    x_key: str = ""
    y_keys: list[str] = field(default_factory=list)  # the column of each series
    x_label: str = ""


@dataclass
class Document:
    title: str
    generated_at: datetime
    requested_by: str
    period: str
    blocks: list[markdown.Block]
    figures: list[dict]
    tables: list[Table]
    charts: list[Chart]
    sources: list[dict]  # {"capability", "operation", "period", "filters"}
    unverified: list[str]
    notes: list[str] = field(default_factory=list)
    skill: str | None = None
    brand_name: str = DEFAULT_BRAND_NAME
    brand_color: str = DEFAULT_BRAND_COLOR

    @property
    def metadata(self) -> list[tuple[str, str]]:
        rows = [("Generado", self.generated_at.strftime("%Y-%m-%d %H:%M")),
                ("Solicitado por", self.requested_by or "—"), ("Periodo", self.period or "—")]
        if self.skill:
            rows.append(("Procedimiento", self.skill))
        return rows


def brand() -> tuple[str, str]:
    name = (os.getenv(BRAND_NAME_ENV) or "").strip() or DEFAULT_BRAND_NAME
    color = (os.getenv(BRAND_COLOR_ENV) or "").strip()
    return name[:80], color if _HEX.match(color) else DEFAULT_BRAND_COLOR


# --- Values ------------------------------------------------------------------------------------------------


def _number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _cell(value):
    if isinstance(value, bool):
        return "sí" if value else "no"
    if isinstance(value, str) and _ISO_DATE.match(value):
        try:
            return date.fromisoformat(value)
        except ValueError:
            return value
    return value


def _kind(values: list) -> str:
    present = [v for v in values if v is not None and v != ""]
    if present and all(_number(v) for v in present):
        return "number"
    if present and all(isinstance(v, date) for v in present):
        return "date"
    return "text"


def format_value(value) -> str:
    """How a cell reads in the text formats (md, html, pdf, pptx): 1,234.56 (the Dominican convention)."""
    if value is None:
        return ""
    if isinstance(value, bool):
        return "sí" if value else "no"
    if isinstance(value, int):
        return f"{value:,}"
    if isinstance(value, float):
        if value.is_integer() and abs(value) < 1e15:
            return f"{int(value):,}"
        if abs(value) >= 1:
            return f"{value:,.2f}"
        return f"{value:.4f}".rstrip("0").rstrip(".")
    if isinstance(value, date):
        return value.isoformat()
    return str(value)


def _period_text(period) -> str:
    if not period:
        return ""
    if isinstance(period, dict):
        return f"{period.get('since')} a {period.get('until')}"
    return f"{period[0]} a {period[1]}"


def _source_text(result: results.Result) -> str:
    parts = [result.capability_name, result.operation]
    if result.period:
        parts.append(_period_text(result.period))
    return " · ".join(parts)


def _filters(result: results.Result) -> str:
    shown = {k: v for k, v in (result.args or {}).items() if k != "period"}
    return json.dumps(shown, ensure_ascii=False, sort_keys=True)[:300] if shown else ""


# --- Tables and charts ----------------------------------------------------------------------------------------


def _table(spec: dict, run_results: dict, parsed: dict) -> tuple[Table | None, str | None]:
    title = str(spec.get("title") or "Tabla")[:120]
    result = run_results.get(spec.get("result_id") or "")
    if result is None:
        return None, f"La tabla «{title}» cita una salida que no es de este informe."
    if result.id not in parsed:
        parsed[result.id] = tables.parse(result.text)
    data = parsed[result.id]
    found = tables.extract(data, str(spec.get("path") or "")) if data is not None else None
    if found is None:
        return None, f"La tabla «{title}» no se encontró en la salida de {result.capability_name}."
    wanted = [c for c in spec.get("columns") or [] if isinstance(c, dict) and c.get("key") in found.columns]
    if wanted:
        keys = list(dict.fromkeys(c["key"] for c in wanted))
        labels = {c["key"]: str(c.get("label") or c["key"])[:60] for c in wanted}
    else:
        keys, labels = found.columns, {}
    rows = [[_cell(row.get(k)) for k in keys] for row in found.rows]
    columns = [Column(k, labels.get(k, k), _kind([r[i] for r in rows])) for i, k in enumerate(keys)]
    return Table(title, columns, rows, found.total_rows, _source_text(result)), None


def _chart(spec: dict, built: dict[int, int], doc_tables: list[Table]) -> tuple[Chart | None, str | None]:
    title = str(spec.get("title") or "Gráfico")[:120]
    kind = spec.get("type")
    position = built.get(spec.get("table"))  # the model counts its tables from 1
    if kind not in CHART_KINDS or position is None:
        return None, f"El gráfico «{title}» no se pudo generar (tipo o tabla no válidos)."
    table = doc_tables[position]
    keys = [c.key for c in table.columns]
    x = spec.get("x")
    ys = [y for y in dict.fromkeys(spec.get("y") or []) if y in keys and y != x][:MAX_SERIES]
    if x not in keys or not ys:
        return None, f"El gráfico «{title}» no se pudo generar (columnas no válidas)."
    ys = [y for y in ys if table.columns[keys.index(y)].kind == "number"]
    if not ys:
        return None, f"El gráfico «{title}» no se pudo generar: sus valores no son números."
    if kind == "pie":
        ys = ys[:1]
    limit = MAX_POINTS[kind]
    rows = table.rows[:limit]
    xi = keys.index(x)
    categories = [format_value(r[xi]) or "—" for r in rows]
    series = []
    for y in ys:
        yi = keys.index(y)
        series.append((table.columns[yi].label, [float(r[yi]) if _number(r[yi]) else None for r in rows]))
    if kind == "pie" and any(v is not None and v < 0 for v in series[0][1]):
        return None, f"El gráfico «{title}» no se pudo generar: un gráfico circular no admite valores negativos."
    chart = Chart(title, kind, categories, series, position, x, ys, table.columns[xi].label)
    if len(table.rows) > limit:
        return chart, f"El gráfico «{title}» muestra las primeras {limit} filas de {len(table.rows)}."
    return chart, None


# --- Build --------------------------------------------------------------------------------------------------


def build(user_id: str, report: dict) -> Document:
    run_results = {}
    for result_id in report.get("result_ids") or []:
        result = results.get(user_id, result_id)
        if result is not None:
            run_results[result_id] = result
    notes: list[str] = []
    parsed: dict = {}
    doc_tables: list[Table] = []
    built: dict[int, int] = {}
    for number, spec in enumerate((report.get("tables") or [])[:MAX_TABLES], 1):
        table, note = _table(spec if isinstance(spec, dict) else {}, run_results, parsed)
        if note:
            notes.append(note)
        if table is not None:
            built[number] = len(doc_tables)
            doc_tables.append(table)
            if table.total_rows > len(table.rows):
                notes.append(f"La tabla «{table.title}» incluye las primeras {len(table.rows):,} filas de "
                             f"{table.total_rows:,}.")
    charts: list[Chart] = []
    for spec in (report.get("charts") or [])[:MAX_CHARTS]:
        chart, note = _chart(spec if isinstance(spec, dict) else {}, built, doc_tables)
        if note:
            notes.append(note)
        if chart is not None:
            charts.append(chart)
    sources = [{"capability": r.capability_name, "operation": r.operation, "period": _period_text(r.period),
                "filters": _filters(r)} for r in run_results.values()]
    name, color = brand()
    tz = ZoneInfo(os.getenv(periods.TZ_ENV, periods.DEFAULT_TZ))
    return Document(
        title=str(report.get("title") or "Informe")[:200], generated_at=datetime.now(tz),
        requested_by=str(report.get("requested_by") or ""), period=_period_text(report.get("period")),
        blocks=markdown.parse(report.get("markdown") or ""),
        figures=[f for f in report.get("figures") or [] if isinstance(f, dict)],
        tables=doc_tables, charts=charts, sources=sources,
        unverified=[str(p) for p in report.get("unverified") or []], notes=notes + list(report.get("notes") or []),
        skill=report.get("skill_name") or report.get("skill"), brand_name=name, brand_color=color)
