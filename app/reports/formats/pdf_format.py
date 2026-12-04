"""PDF with reportlab (pure Python, no system libraries). Text in DejaVu Sans, the font matplotlib ships,
so accents and symbols print on any host. Charts are the same PNGs as the html format. Wide or long tables
are cut (MAX_COLUMNS, MAX_ROWS) with a note: the xlsx and csv formats have them whole."""
import io
import os
import threading
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.enums import TA_RIGHT
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (Image, KeepTogether, ListFlowable, ListItem, Paragraph, SimpleDocTemplate, Spacer,
                                Table, TableStyle)

from reports import charts as chart_images
from reports import markdown
from reports.document import Document
from reports.formats.common import cell_text, figure_rows

MAX_ROWS = 500
MAX_COLUMNS = 10
FONT, FONT_BOLD, FONT_ITALIC, FONT_BOLD_ITALIC, FONT_MONO = (
    "ReportSans", "ReportSans-Bold", "ReportSans-Oblique", "ReportSans-BoldOblique", "ReportMono")
_fonts_lock = threading.Lock()
_fonts_ready = False


def _register_fonts() -> None:
    global _fonts_ready
    with _fonts_lock:
        if _fonts_ready:
            return
        import matplotlib

        folder = os.path.join(os.path.dirname(matplotlib.__file__), "mpl-data", "fonts", "ttf")
        for name, file in ((FONT, "DejaVuSans.ttf"), (FONT_BOLD, "DejaVuSans-Bold.ttf"),
                           (FONT_ITALIC, "DejaVuSans-Oblique.ttf"), (FONT_BOLD_ITALIC, "DejaVuSans-BoldOblique.ttf"),
                           (FONT_MONO, "DejaVuSansMono.ttf")):
            pdfmetrics.registerFont(TTFont(name, os.path.join(folder, file)))
        pdfmetrics.registerFontFamily(FONT, normal=FONT, bold=FONT_BOLD, italic=FONT_ITALIC,
                                      boldItalic=FONT_BOLD_ITALIC)
        _fonts_ready = True


def _styles(brand) -> dict[str, ParagraphStyle]:
    base = ParagraphStyle("body", fontName=FONT, fontSize=10, leading=14, spaceAfter=6)
    return {
        "body": base,
        "brand": ParagraphStyle("brand", parent=base, fontName=FONT_BOLD, fontSize=9, textColor=brand),
        "title": ParagraphStyle("title", parent=base, fontName=FONT_BOLD, fontSize=20, leading=25, spaceAfter=8),
        "h1": ParagraphStyle("h1", parent=base, fontName=FONT_BOLD, fontSize=15, leading=19, textColor=brand,
                             spaceBefore=12, spaceAfter=6),
        "h2": ParagraphStyle("h2", parent=base, fontName=FONT_BOLD, fontSize=12.5, leading=16, spaceBefore=10),
        "h3": ParagraphStyle("h3", parent=base, fontName=FONT_BOLD, fontSize=11, leading=14, spaceBefore=8),
        "meta": ParagraphStyle("meta", parent=base, fontSize=9, leading=12, textColor=colors.HexColor("#52606d"),
                               spaceAfter=1),
        "small": ParagraphStyle("small", parent=base, fontSize=8, leading=10, textColor=colors.HexColor("#7b8794")),
        "cell": ParagraphStyle("cell", parent=base, fontSize=7.5, leading=9.5, spaceAfter=0),
        "cell_num": ParagraphStyle("cell_num", parent=base, fontSize=7.5, leading=9.5, spaceAfter=0, alignment=TA_RIGHT),
        "head": ParagraphStyle("head", parent=base, fontName=FONT_BOLD, fontSize=7.5, leading=9.5, spaceAfter=0,
                               textColor=colors.white),
    }


def _x(text) -> str:
    return escape(str(text))


def spans_markup(spans) -> str:
    out = []
    for text, bold, italic, code in spans:
        piece = _x(text)
        if code:
            piece = f'<font face="{FONT_MONO}">{piece}</font>'
        if italic:
            piece = f"<i>{piece}</i>"
        if bold:
            piece = f"<b>{piece}</b>"
        out.append(piece)
    return "".join(out)


def _grid(header: list, rows: list[list], styles, width: float, brand, numeric=None) -> Table:
    numeric = numeric or [False] * len(header)
    data = [[Paragraph(h, styles["head"]) for h in header]]
    data += [[Paragraph(c, styles["cell_num"] if numeric[i] else styles["cell"]) for i, c in enumerate(row)]
             for row in rows]
    table = Table(data, colWidths=[width / max(1, len(header))] * len(header), repeatRows=1, hAlign="LEFT")
    table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), brand),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LINEBELOW", (0, 0), (-1, -1), 0.25, colors.HexColor("#d9e2ec")),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#f8fafc")]),
        ("TOPPADDING", (0, 0), (-1, -1), 3), ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
    ]))
    return table


def _blocks(blocks: list[markdown.Block], styles, width, brand) -> list:
    out = []
    for block in blocks:
        if block.kind == "heading":
            out.append(Paragraph(spans_markup(block.spans), styles[f"h{min(3, block.level)}"]))
        elif block.kind == "paragraph":
            out.append(Paragraph(spans_markup(block.spans), styles["body"]))
        elif block.kind == "list":
            items = [ListItem(Paragraph(spans_markup(i), styles["body"]), leftIndent=12) for i in block.items]
            out.append(ListFlowable(items, bulletType="1" if block.ordered else "bullet", start="1" if block.ordered
                                    else "•", bulletFontName=FONT, bulletFontSize=9, leftIndent=14))
        elif block.kind == "table":
            out.append(_grid([spans_markup(h) for h in block.header],
                             [[spans_markup(c) for c in row] for row in block.rows], styles, width, brand))
            out.append(Spacer(1, 6))
        elif block.kind == "rule":
            out.append(Spacer(1, 8))
    return out


def render(doc: Document) -> tuple[bytes, str, str]:
    _register_fonts()
    brand = colors.HexColor(doc.brand_color)
    styles = _styles(brand)
    wide = any(len(t.columns) > 6 for t in doc.tables)
    pagesize = landscape(A4) if wide else A4
    margin = 16 * mm
    width = pagesize[0] - 2 * margin
    buffer = io.BytesIO()

    def page(canvas, template):
        canvas.saveState()
        canvas.setFillColor(brand)
        canvas.rect(0, pagesize[1] - 6 * mm, pagesize[0], 6 * mm, stroke=0, fill=1)
        canvas.setFont(FONT, 7.5)
        canvas.setFillColor(colors.HexColor("#7b8794"))
        canvas.drawString(margin, 9 * mm, f"{doc.brand_name} · {doc.title}"[:120])
        canvas.drawRightString(pagesize[0] - margin, 9 * mm, f"Página {template.page}")
        canvas.restoreState()

    template = SimpleDocTemplate(buffer, pagesize=pagesize, leftMargin=margin, rightMargin=margin,
                                 topMargin=margin + 4 * mm, bottomMargin=margin, title=doc.title,
                                 author=doc.brand_name, subject="Informe", creator=doc.brand_name)
    story = [Paragraph(_x(doc.brand_name.upper()), styles["brand"]), Paragraph(_x(doc.title), styles["title"])]
    story += [Paragraph(f"<b>{_x(k)}:</b> {_x(v)}", styles["meta"]) for k, v in doc.metadata]
    story.append(Spacer(1, 10))
    figures = figure_rows(doc)
    if figures:
        story.append(Paragraph("Cifras clave", styles["h1"]))
        story.append(_grid(["Indicador", "Valor", ""], [[_x(a), _x(b), _x(c)] for a, b, c in figures], styles,
                           min(width, 160 * mm), brand, [False, True, False]))
        story.append(Spacer(1, 8))
    story += _blocks(doc.blocks, styles, width, brand)
    if doc.unverified:
        story.append(Paragraph("Pendiente de comprobar", styles["h1"]))
        story += [Paragraph("• " + _x(p), styles["body"]) for p in doc.unverified]
    for n, chart in enumerate(doc.charts, 1):
        image = Image(io.BytesIO(chart_images.png(chart, doc.brand_color)), width=min(width, 170 * mm),
                      height=min(width, 170 * mm) * 4.2 / 8)
        caption = Paragraph(f"Gráfico {n}: {_x(chart.title)} · datos de la tabla «{_x(doc.tables[chart.table].title)}»",
                            styles["small"])
        story.append(KeepTogether([Spacer(1, 8), image, caption]))
    for table in doc.tables:
        columns = table.columns[:MAX_COLUMNS]
        rows = [[_x(cell_text(v)) for v in row[:MAX_COLUMNS]] for row in table.rows[:MAX_ROWS]]
        story.append(Paragraph(_x(table.title), styles["h1"]))
        story.append(_grid([_x(c.label) for c in columns], rows, styles, width, brand,
                           [c.kind == "number" for c in columns]))
        cut = []
        if len(table.rows) > MAX_ROWS:
            cut.append(f"se muestran {MAX_ROWS:,} de {table.total_rows:,} filas")
        if len(table.columns) > MAX_COLUMNS:
            cut.append(f"se muestran {MAX_COLUMNS} de {len(table.columns)} columnas")
        note = f"Fuente: {_x(table.source)}" + (f" · {_x('; '.join(cut))} (el archivo xlsx o csv tiene la tabla "
                                                 "completa)" if cut else "")
        story.append(Paragraph(note, styles["small"]))
    if doc.notes:
        story.append(Paragraph("Notas", styles["h1"]))
        story += [Paragraph("• " + _x(n), styles["body"]) for n in doc.notes]
    if doc.sources:
        story.append(Paragraph("Fuentes", styles["h1"]))
        for s in doc.sources:
            extra = " · ".join(x for x in (s["period"], s["filters"]) if x)
            story.append(Paragraph(f"• {_x(s['capability'])} ({_x(s['operation'])})"
                                   + (f" · {_x(extra)}" if extra else ""), styles["body"]))
    template.build(story, onFirstPage=page, onLaterPages=page)
    return buffer.getvalue(), "pdf", "application/pdf"
