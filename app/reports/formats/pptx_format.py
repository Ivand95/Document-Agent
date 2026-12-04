"""PowerPoint (16:9) with python-pptx: a title slide, the key figures, the report text by section, native
(editable) charts and tables, then notes and sources. Long text and tables continue on more slides, up to
MAX_SLIDES_PER_TABLE per table (the xlsx and csv formats have the whole table)."""
import io

from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.dml.color import RGBColor
from pptx.enum.chart import XL_CHART_TYPE, XL_LEGEND_POSITION
from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
from pptx.util import Emu, Inches, Pt

from reports import markdown
from reports.charts import palette
from reports.document import Document
from reports.formats.common import cell_text, figure_rows

WIDTH, HEIGHT = Emu(12192000), Emu(6858000)  # 13.333 x 7.5 in (16:9)
MARGIN = Inches(0.6)
ROWS_PER_SLIDE = 12
MAX_COLUMNS = 8
MAX_SLIDES_PER_TABLE = 5
LINES_PER_SLIDE = 14
CHARS_PER_LINE = 110
MAX_FIGURES = 8
CHART_TYPES = {"bar": XL_CHART_TYPE.COLUMN_CLUSTERED, "line": XL_CHART_TYPE.LINE_MARKERS, "pie": XL_CHART_TYPE.PIE}
FONT = "Arial"  # present on every machine that opens the deck (the theme's Calibri may not be)
GREY = RGBColor(0x52, 0x60, 0x6D)
LIGHT = RGBColor(0xF4, 0xF6, 0xF8)


def _rgb(hex_color: str) -> RGBColor:
    return RGBColor.from_string(hex_color.lstrip("#").upper())


class Deck:
    def __init__(self, doc: Document):
        self.doc = doc
        self.brand = _rgb(doc.brand_color)
        self.prs = Presentation()
        self.prs.slide_width, self.prs.slide_height = WIDTH, HEIGHT
        self.blank = self.prs.slide_layouts[6]

    def slide(self, title: str | None = None):
        slide = self.prs.slides.add_slide(self.blank)
        bar = slide.shapes.add_shape(1, 0, 0, WIDTH, Inches(0.12))  # 1 = rectangle
        bar.fill.solid()
        bar.fill.fore_color.rgb = self.brand
        bar.line.fill.background()
        footer = self.text(slide, MARGIN, HEIGHT - Inches(0.45), WIDTH - 2 * MARGIN, Inches(0.3),
                           f"{self.doc.brand_name} · {self.doc.title}"[:150], 9, color=GREY)
        footer.text_frame.paragraphs[0].alignment = PP_ALIGN.LEFT
        if title:
            self.text(slide, MARGIN, Inches(0.35), WIDTH - 2 * MARGIN, Inches(0.8), title, 26, bold=True,
                      color=self.brand)
        return slide

    @staticmethod
    def text(slide, left, top, width, height, text: str, size: int, bold=False, color=None):
        """A text box; each line of `text` is its own paragraph."""
        box = slide.shapes.add_textbox(left, top, width, height)
        frame = box.text_frame
        frame.word_wrap = True
        for i, line in enumerate(text.split("\n")):
            paragraph = frame.paragraphs[0] if i == 0 else frame.add_paragraph()
            run = paragraph.add_run()
            run.text = line
            run.font.size, run.font.bold, run.font.name = Pt(size), bold, FONT
            if color is not None:
                run.font.color.rgb = color
        return box

    @staticmethod
    def runs(paragraph, spans, size: int):
        for text, bold, italic, code in spans:
            run = paragraph.add_run()
            run.text = text
            run.font.size, run.font.bold, run.font.italic = Pt(size), bold, italic
            run.font.name = "Consolas" if code else FONT

    def title_slide(self):
        doc = self.doc
        slide = self.prs.slides.add_slide(self.blank)
        panel = slide.shapes.add_shape(1, 0, 0, Inches(0.35), HEIGHT)
        panel.fill.solid()
        panel.fill.fore_color.rgb = self.brand
        panel.line.fill.background()
        self.text(slide, Inches(1), Inches(1.6), Inches(11), Inches(0.5), doc.brand_name.upper(), 16, True, self.brand)
        self.text(slide, Inches(1), Inches(2.2), Inches(11.3), Inches(2), doc.title, 40, True)
        meta = "\n".join(f"{k}: {v}" for k, v in doc.metadata)
        self.text(slide, Inches(1), Inches(4.6), Inches(11), Inches(1.8), meta, 16, color=GREY)

    def figures_slide(self):
        figures = figure_rows(self.doc)[:MAX_FIGURES]
        if not figures:
            return
        slide = self.slide("Cifras clave")
        per_row = 4
        card_w = (WIDTH - 2 * MARGIN - Inches(0.3) * (per_row - 1)) / per_row
        for i, (label, value, note) in enumerate(figures):
            left = MARGIN + (card_w + Inches(0.3)) * (i % per_row)
            top = Inches(1.5) + Inches(2.4) * (i // per_row)
            card = slide.shapes.add_shape(1, int(left), top, int(card_w), Inches(2.0))
            card.fill.solid()
            card.fill.fore_color.rgb = LIGHT
            card.line.color.rgb = self.brand
            frame = card.text_frame
            frame.word_wrap = True
            frame.vertical_anchor = MSO_ANCHOR.MIDDLE
            first = frame.paragraphs[0]
            first.alignment = PP_ALIGN.CENTER
            self.runs(first, [(value, True, False, False)], 26)
            first.runs[0].font.color.rgb = self.brand
            second = frame.add_paragraph()
            second.alignment = PP_ALIGN.CENTER
            self.runs(second, [(label + (f" ({note})" if note else ""), False, False, False)], 13)
            second.runs[0].font.color.rgb = GREY

    def text_slides(self, blocks: list[markdown.Block]):
        """The report text, a slide per section (level 1-2 headings) and more when it does not fit."""
        sections: list[tuple[str, list]] = []
        for block in blocks:
            if block.kind == "heading" and block.level <= 2:
                sections.append((block.text(), []))
            else:
                if not sections:
                    sections.append(("Resumen", []))
                sections[-1][1].append(block)
        for title, content in sections:
            pages: list[list] = [[]]
            lines = 0
            for block in content:
                cost = self._lines(block)
                if pages[-1] and lines + cost > LINES_PER_SLIDE:
                    pages.append([])
                    lines = 0
                pages[-1].append(block)
                lines += cost
            for n, page in enumerate(pages):
                if not page and n:
                    continue
                self._text_page(f"{title} (cont.)" if n else title, page)

    @staticmethod
    def _lines(block) -> int:
        if block.kind == "list":
            return sum(1 + len(markdown.plain(i)) // CHARS_PER_LINE for i in block.items)
        if block.kind == "table":
            return len(block.rows) + 1
        if block.kind == "rule":
            return 0
        return 1 + len(block.text()) // CHARS_PER_LINE

    def _text_page(self, title: str, blocks: list):
        slide = self.slide(title)
        box = slide.shapes.add_textbox(MARGIN, Inches(1.3), WIDTH - 2 * MARGIN, HEIGHT - Inches(2.0))
        frame = box.text_frame
        frame.word_wrap = True
        first = True

        def paragraph():
            nonlocal first
            p = frame.paragraphs[0] if first else frame.add_paragraph()
            first = False
            p.space_after = Pt(6)
            return p

        for block in blocks:
            if block.kind == "heading":
                self.runs(paragraph(), [(block.text(), True, False, False)], 18)
            elif block.kind == "paragraph":
                self.runs(paragraph(), block.spans, 16)
            elif block.kind == "list":
                for n, item in enumerate(block.items, 1):
                    self.runs(paragraph(), [((f"{n}. " if block.ordered else "• "), False, False, False), *item], 16)
            elif block.kind == "table":
                self.runs(paragraph(), [(" | ".join(markdown.plain(h) for h in block.header), True, False, False)], 13)
                for row in block.rows:
                    self.runs(paragraph(), [(" | ".join(markdown.plain(c) for c in row), False, False, False)], 13)

    def chart_slide(self, chart):
        slide = self.slide(chart.title)
        data = CategoryChartData()
        data.categories = chart.categories
        for name, values in chart.series:
            data.add_series(name, values)
        frame = slide.shapes.add_chart(CHART_TYPES[chart.kind], MARGIN, Inches(1.3), WIDTH - 2 * MARGIN,
                                       HEIGHT - Inches(2.1), data)
        graph = frame.chart
        colors = palette(self.doc.brand_color)
        if chart.kind == "pie":
            graph.has_legend = True
            graph.legend.position = XL_LEGEND_POSITION.RIGHT
            graph.legend.include_in_layout = False
            plot = graph.plots[0]
            plot.has_data_labels = True
            plot.data_labels.number_format = "0.0%"
            plot.data_labels.show_percentage, plot.data_labels.show_value = True, False
            for i, point in enumerate(plot.series[0].points):
                point.format.fill.solid()
                point.format.fill.fore_color.rgb = _rgb(colors[i % len(colors)])
        else:
            graph.has_legend = len(chart.series) > 1
            if graph.has_legend:
                graph.legend.position = XL_LEGEND_POSITION.BOTTOM
                graph.legend.include_in_layout = False
            graph.value_axis.tick_labels.number_format = "#,##0"
            graph.value_axis.tick_labels.number_format_is_linked = False
            graph.value_axis.has_major_gridlines = True
            graph.category_axis.tick_labels.font.size = Pt(10)
            for i, series in enumerate(graph.plots[0].series):
                color = _rgb(colors[i % len(colors)])
                if chart.kind == "bar":
                    series.format.fill.solid()
                    series.format.fill.fore_color.rgb = color
                else:
                    series.format.line.color.rgb = color
                    series.smooth = False
        source = f"Datos de la tabla «{self.doc.tables[chart.table].title}»"
        self.text(slide, MARGIN, HEIGHT - Inches(0.8), WIDTH - 2 * MARGIN, Inches(0.3), source, 10, color=GREY)

    def table_slides(self, table):
        columns = table.columns[:MAX_COLUMNS]
        rows = table.rows[:ROWS_PER_SLIDE * MAX_SLIDES_PER_TABLE]
        pages = [rows[i:i + ROWS_PER_SLIDE] for i in range(0, len(rows), ROWS_PER_SLIDE)] or [[]]
        for n, page in enumerate(pages):
            slide = self.slide(f"{table.title} (cont.)" if n else table.title)
            shape = slide.shapes.add_table(len(page) + 1, len(columns), MARGIN, Inches(1.3), WIDTH - 2 * MARGIN,
                                           Inches(0.4) * (len(page) + 1))
            grid = shape.table
            for c, column in enumerate(columns):
                self._cell(grid.cell(0, c), column.label, bold=True, fill=self.brand, color=RGBColor(255, 255, 255))
            for r, row in enumerate(page, 1):
                for c, column in enumerate(columns):
                    self._cell(grid.cell(r, c), cell_text(row[c]), right=column.kind == "number",
                               fill=LIGHT if r % 2 == 0 else RGBColor(255, 255, 255))
            cut = []
            if len(table.rows) > len(rows):
                cut.append(f"se muestran {len(rows):,} de {table.total_rows:,} filas")
            if len(table.columns) > MAX_COLUMNS:
                cut.append(f"se muestran {MAX_COLUMNS} de {len(table.columns)} columnas")
            note = f"Fuente: {table.source}" + (f" · {'; '.join(cut)} (el xlsx o csv tiene la tabla completa)"
                                               if cut and n == len(pages) - 1 else "")
            self.text(slide, MARGIN, HEIGHT - Inches(0.8), WIDTH - 2 * MARGIN, Inches(0.3), note, 10, color=GREY)

    @staticmethod
    def _cell(cell, text: str, bold=False, right=False, fill=None, color=None):
        cell.text = ""
        paragraph = cell.text_frame.paragraphs[0]
        run = paragraph.add_run()
        run.text = text
        run.font.size, run.font.bold, run.font.name = Pt(11), bold, FONT
        if color is not None:
            run.font.color.rgb = color
        if right:
            paragraph.alignment = PP_ALIGN.RIGHT
        if fill is not None:
            cell.fill.solid()
            cell.fill.fore_color.rgb = fill
        cell.margin_top = cell.margin_bottom = Emu(Inches(0.04))

    def list_slide(self, title: str, lines: list[str]):
        for start in range(0, len(lines), LINES_PER_SLIDE):
            slide = self.slide(title if not start else f"{title} (cont.)")
            box = slide.shapes.add_textbox(MARGIN, Inches(1.3), WIDTH - 2 * MARGIN, HEIGHT - Inches(2.0))
            frame = box.text_frame
            frame.word_wrap = True
            for i, line in enumerate(lines[start:start + LINES_PER_SLIDE]):
                p = frame.paragraphs[0] if i == 0 else frame.add_paragraph()
                self.runs(p, [("• " + line, False, False, False)], 14)


def render(doc: Document) -> tuple[bytes, str, str]:
    deck = Deck(doc)
    deck.title_slide()
    deck.figures_slide()
    deck.text_slides(doc.blocks)
    if doc.unverified:
        deck.list_slide("Pendiente de comprobar", doc.unverified)
    for chart in doc.charts:
        deck.chart_slide(chart)
    for table in doc.tables:
        deck.table_slides(table)
    if doc.notes:
        deck.list_slide("Notas", doc.notes)
    if doc.sources:
        lines = []
        for s in doc.sources:
            extra = " · ".join(x for x in (s["period"], s["filters"]) if x)
            lines.append(f"{s['capability']} ({s['operation']})" + (f" · {extra}" if extra else ""))
        deck.list_slide("Fuentes", lines)
    buffer = io.BytesIO()
    deck.prs.save(buffer)
    return (buffer.getvalue(), "pptx",
            "application/vnd.openxmlformats-officedocument.presentationml.presentation")
