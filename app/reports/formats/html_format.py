"""HTML: one self-contained page (styles inline, charts as embedded PNG), printable.

Every text is escaped: the model's Markdown is drawn from parsed blocks and never passed through as markup,
the page has no script, and its Content-Security-Policy forbids loading anything (only inline styles and
data: images), so a report opened in a browser cannot run code or call out.
"""
import base64
import html

from reports import charts as chart_images
from reports import markdown
from reports.document import Document
from reports.formats.common import cell_text, figure_rows

MAX_ROWS = 2_000
CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"

STYLE = """
*{box-sizing:border-box}
body{font-family:-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;color:#1f2933;margin:0;
background:#f4f6f8;line-height:1.5}
main{max-width:1100px;margin:0 auto;background:#fff;padding:40px 48px 56px}
header.brand{border-bottom:4px solid var(--brand);padding-bottom:16px;margin-bottom:24px}
header.brand .name{color:var(--brand);font-weight:600;letter-spacing:.04em;text-transform:uppercase;font-size:13px}
h1{font-size:28px;margin:6px 0 12px}
h2{font-size:21px;color:var(--brand);margin:32px 0 10px}
h3{font-size:17px;margin:24px 0 8px}
h4,h5,h6{font-size:15px;margin:18px 0 6px}
dl.meta{display:grid;grid-template-columns:max-content 1fr;gap:2px 16px;font-size:13px;color:#52606d;margin:0}
dl.meta dt{font-weight:600}
dl.meta dd{margin:0}
.figures{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:12px;margin:12px 0 8px}
.figure{border:1px solid #d9e2ec;border-left:4px solid var(--brand);border-radius:6px;padding:10px 14px}
.figure .value{font-size:22px;font-weight:600}
.figure .label{font-size:13px;color:#52606d}
.figure .note{font-size:11px;color:#9aa5b1}
.table-wrap{overflow-x:auto;margin:8px 0 4px}
table{border-collapse:collapse;font-size:13px;width:100%}
th{background:var(--brand);color:#fff;text-align:left;padding:6px 10px;position:sticky;top:0}
td{padding:5px 10px;border-bottom:1px solid #e4e7eb;vertical-align:top}
td.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
tr:nth-child(even) td{background:#f8fafc}
.source,.more{font-size:12px;color:#7b8794;margin:4px 0 0}
figure.chart{margin:16px 0}
figure.chart img{max-width:100%;height:auto}
.notes{background:#fffbea;border:1px solid #f0d48a;border-radius:6px;padding:10px 16px;font-size:13px}
.unverified{background:#fdecea;border:1px solid #f3b4ae;border-radius:6px;padding:10px 16px;font-size:13px}
code{background:#f0f4f8;padding:1px 4px;border-radius:3px;font-size:90%}
footer{margin-top:40px;font-size:12px;color:#9aa5b1;border-top:1px solid #e4e7eb;padding-top:12px}
@media print{body{background:#fff}main{padding:0;max-width:none}th{position:static}}
"""


def _e(text) -> str:
    return html.escape(str(text), quote=True)


def spans_html(spans) -> str:
    out = []
    for text, bold, italic, code in spans:
        piece = _e(text)
        if code:
            piece = f"<code>{piece}</code>"
        if italic:
            piece = f"<em>{piece}</em>"
        if bold:
            piece = f"<strong>{piece}</strong>"
        out.append(piece)
    return "".join(out)


def blocks_html(blocks: list[markdown.Block]) -> list[str]:
    out = []
    for block in blocks:
        if block.kind == "heading":
            level = min(6, block.level + 1)  # h1 is the report title
            out.append(f"<h{level}>{spans_html(block.spans)}</h{level}>")
        elif block.kind == "paragraph":
            out.append(f"<p>{spans_html(block.spans)}</p>")
        elif block.kind == "list":
            tag = "ol" if block.ordered else "ul"
            out.append(f"<{tag}>" + "".join(f"<li>{spans_html(i)}</li>" for i in block.items) + f"</{tag}>")
        elif block.kind == "table":
            head = "".join(f"<th>{spans_html(h)}</th>" for h in block.header)
            body = "".join("<tr>" + "".join(f"<td>{spans_html(c)}</td>" for c in row) + "</tr>" for row in block.rows)
            out.append(f'<div class="table-wrap"><table><thead><tr>{head}</tr></thead><tbody>{body}</tbody>'
                       "</table></div>")
        elif block.kind == "rule":
            out.append("<hr>")
    return out


def render(doc: Document) -> tuple[bytes, str, str]:
    parts = [
        "<!DOCTYPE html>",
        '<html lang="es"><head><meta charset="utf-8">',
        f'<meta http-equiv="Content-Security-Policy" content="{CSP}">',
        '<meta name="viewport" content="width=device-width, initial-scale=1">',
        '<meta name="referrer" content="no-referrer">',
        f"<title>{_e(doc.title)}</title>",
        f"<style>:root{{--brand:{doc.brand_color}}}{STYLE}</style></head><body><main>",
        f'<header class="brand"><div class="name">{_e(doc.brand_name)}</div><h1>{_e(doc.title)}</h1>',
        '<dl class="meta">' + "".join(f"<dt>{_e(k)}</dt><dd>{_e(v)}</dd>" for k, v in doc.metadata) + "</dl>",
        "</header>",
    ]
    figures = figure_rows(doc)
    if figures:
        parts.append('<section class="figures">' + "".join(
            f'<div class="figure"><div class="value">{_e(value)}</div><div class="label">{_e(label)}</div>'
            + (f'<div class="note">{_e(note)}</div>' if note else "") + "</div>"
            for label, value, note in figures) + "</section>")
    parts += blocks_html(doc.blocks)
    if doc.unverified:
        parts.append('<section class="unverified"><strong>Pendiente de comprobar</strong><ul>'
                     + "".join(f"<li>{_e(p)}</li>" for p in doc.unverified) + "</ul></section>")
    for n, chart in enumerate(doc.charts):
        image = base64.b64encode(chart_images.png(chart, doc.brand_color)).decode()
        parts.append(f'<figure class="chart"><img alt="{_e(chart.title)}" src="data:image/png;base64,{image}">'
                     f'<figcaption class="source">Gráfico {n + 1}: {_e(chart.title)} · datos de la tabla '
                     f'«{_e(doc.tables[chart.table].title)}»</figcaption></figure>')
    for table in doc.tables:
        numeric = [c.kind == "number" for c in table.columns]
        head = "".join(f"<th>{_e(c.label)}</th>" for c in table.columns)
        body = "".join(
            "<tr>" + "".join(f'<td class="num">{_e(cell_text(v))}</td>' if numeric[i] else f"<td>{_e(cell_text(v))}</td>"
                             for i, v in enumerate(row)) + "</tr>"
            for row in table.rows[:MAX_ROWS])
        parts.append(f"<h2>{_e(table.title)}</h2>")
        parts.append(f'<div class="table-wrap"><table><thead><tr>{head}</tr></thead><tbody>{body}</tbody></table></div>')
        parts.append(f'<p class="source">Fuente: {_e(table.source)}</p>')
        if len(table.rows) > MAX_ROWS:
            parts.append(f'<p class="more">Se muestran {MAX_ROWS:,} de {table.total_rows:,} filas; el archivo xlsx '
                         "o csv las incluye todas.</p>")
    if doc.notes:
        parts.append('<h2>Notas</h2><section class="notes"><ul>' + "".join(f"<li>{_e(n)}</li>" for n in doc.notes)
                     + "</ul></section>")
    if doc.sources:
        parts.append("<h2>Fuentes</h2><ul>")
        for s in doc.sources:
            extra = " · ".join(x for x in (s["period"], s["filters"]) if x)
            parts.append(f"<li>{_e(s['capability'])} ({_e(s['operation'])})" + (f" · {_e(extra)}" if extra else "")
                         + "</li>")
        parts.append("</ul>")
    parts.append(f"<footer>{_e(doc.brand_name)} · generado el {_e(doc.generated_at.strftime('%Y-%m-%d %H:%M'))}. "
                 "Las cifras de tablas y gráficos vienen de las herramientas de datos citadas.</footer>")
    parts.append("</main></body></html>")
    return "\n".join(parts).encode("utf-8"), "html", "text/html; charset=utf-8"
