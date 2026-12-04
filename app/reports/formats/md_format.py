"""Markdown: the report text, then its tables (first MAX_ROWS rows), notes and sources."""
from reports import markdown
from reports.document import Document
from reports.formats.common import cell_text, figure_rows

MAX_ROWS = 1_000


def _spans(spans) -> str:
    out = []
    for text, bold, italic, code in spans:
        if code:
            text = f"`{text}`"
        if italic:
            text = f"*{text}*"
        if bold:
            text = f"**{text}**"
        out.append(text)
    return "".join(out)


def _escape_cell(text: str) -> str:
    return text.replace("|", "\\|").replace("\n", " ")


def _table(header: list[str], rows: list[list[str]]) -> list[str]:
    lines = ["| " + " | ".join(_escape_cell(h) for h in header) + " |",
             "| " + " | ".join("---" for _ in header) + " |"]
    lines += ["| " + " | ".join(_escape_cell(c) for c in row) + " |" for row in rows]
    return lines


def blocks_markdown(blocks: list[markdown.Block]) -> list[str]:
    lines: list[str] = []
    for block in blocks:
        if block.kind == "heading":
            lines += ["#" * min(6, block.level + 1) + " " + _spans(block.spans), ""]  # under the report title
        elif block.kind == "paragraph":
            lines += [_spans(block.spans), ""]
        elif block.kind == "list":
            lines += [(f"{n}. " if block.ordered else "- ") + _spans(item) for n, item in enumerate(block.items, 1)]
            lines.append("")
        elif block.kind == "table":
            lines += _table([_spans(h) for h in block.header], [[_spans(c) for c in r] for r in block.rows])
            lines.append("")
        elif block.kind == "rule":
            lines += ["---", ""]
    return lines


def render(doc: Document) -> tuple[bytes, str, str]:
    lines = [f"# {doc.title}", "", f"*{doc.brand_name}*", ""]
    lines += [f"- **{label}:** {value}" for label, value in doc.metadata]
    lines.append("")
    lines += blocks_markdown(doc.blocks)
    figures = figure_rows(doc)
    if figures:
        lines += ["## Cifras clave", ""]
        lines += _table(["Indicador", "Valor", ""], [list(f) for f in figures])
        lines.append("")
    for table in doc.tables:
        lines += [f"## {table.title}", "", f"*Fuente: {table.source}*", ""]
        rows = [[cell_text(v) for v in row] for row in table.rows[:MAX_ROWS]]
        lines += _table([c.label for c in table.columns], rows)
        if len(table.rows) > MAX_ROWS:
            lines += ["", f"*Se muestran {MAX_ROWS:,} de {table.total_rows:,} filas; el archivo xlsx o csv las "
                          "incluye todas.*"]
        lines.append("")
    if doc.charts:
        lines += ["*Los gráficos de este informe están en sus versiones html, pdf, pptx y xlsx.*", ""]
    if doc.unverified:
        lines += ["## Pendiente de comprobar", ""] + [f"- {p}" for p in doc.unverified] + [""]
    if doc.notes:
        lines += ["## Notas", ""] + [f"- {n}" for n in doc.notes] + [""]
    if doc.sources:
        lines += ["## Fuentes", ""]
        for s in doc.sources:
            extra = " · ".join(x for x in (s["period"], s["filters"]) if x)
            lines.append(f"- {s['capability']} ({s['operation']})" + (f" · {extra}" if extra else ""))
        lines.append("")
    return "\n".join(lines).encode("utf-8"), "md", "text/markdown; charset=utf-8"
