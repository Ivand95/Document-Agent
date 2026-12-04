"""Excel with openpyxl: an "Informe" sheet (metadata, key figures, the report text), one sheet per table
(typed cells, styled and frozen header, filters, fitted widths, its native charts beside it) and "Fuentes".

Text that starts like a formula is stored as text, never as a formula (tool data can come from outside).
"""
import io
from datetime import date

from openpyxl import Workbook
from openpyxl.chart import BarChart, LineChart, PieChart, Reference
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

from reports import markdown
from reports.document import Document, Table
from reports.formats.common import figure_rows, unique_names

FORBIDDEN_SHEET_CHARS = "[]:*?/\\"
MAX_WIDTH = 60
CHART_ROWS = 18  # height of a chart, in rows
TEXT_CHARS_PER_LINE = 130  # about what fits in columns A-F of the report sheet


def put(cell, value):
    """Stores a value with its type; strings stay strings (an "=..." is not turned into a formula)."""
    cell.value = value
    if isinstance(value, str):
        cell.data_type = "s"
    elif isinstance(value, bool):
        pass
    elif isinstance(value, int):
        cell.number_format = "#,##0"
    elif isinstance(value, float):
        cell.number_format = "#,##0.00" if abs(value) >= 1 or value == 0 else "0.0000"
    elif isinstance(value, date):
        cell.number_format = "yyyy-mm-dd"
    return cell


def _header(sheet, row: int, labels: list[str], brand: str):
    fill = PatternFill("solid", fgColor=brand.lstrip("#"))
    for c, label in enumerate(labels, 1):
        cell = put(sheet.cell(row=row, column=c), label)
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = fill
        cell.alignment = Alignment(vertical="center", wrap_text=True)


def _fit(sheet, widths: dict[int, int]):
    for column, width in widths.items():
        sheet.column_dimensions[get_column_letter(column)].width = max(8, min(MAX_WIDTH, width + 2))


def _wrapped(sheet, row: int, text: str):
    """Text across columns A-F; Excel does not fit merged rows to their text, so the height is set here."""
    put(sheet.cell(row=row, column=1), text).alignment = Alignment(wrap_text=True, vertical="top")
    sheet.merge_cells(start_row=row, start_column=1, end_row=row, end_column=6)
    sheet.row_dimensions[row].height = 15 * max(1, -(-len(text) // TEXT_CHARS_PER_LINE))


def _report_sheet(sheet, doc: Document):
    brand = doc.brand_color.lstrip("#")
    put(sheet.cell(row=1, column=1), doc.brand_name).font = Font(bold=True, color=brand, size=10)
    put(sheet.cell(row=2, column=1), doc.title).font = Font(bold=True, size=16)
    row = 3
    for label, value in doc.metadata:
        put(sheet.cell(row=row, column=1), label).font = Font(bold=True)
        put(sheet.cell(row=row, column=2), value)
        row += 1
    row += 1
    figures = figure_rows(doc)
    if figures:
        put(sheet.cell(row=row, column=1), "Cifras clave").font = Font(bold=True, size=13, color=brand)
        row += 1
        _header(sheet, row, ["Indicador", "Valor", "Nota"], doc.brand_color)
        for label, value, note in figures:
            row += 1
            put(sheet.cell(row=row, column=1), label)
            put(sheet.cell(row=row, column=2), value)
            put(sheet.cell(row=row, column=3), note)
        row += 2
    for block in doc.blocks:
        if block.kind == "heading":
            put(sheet.cell(row=row, column=1), block.text()).font = Font(bold=True, size=13, color=brand)
        elif block.kind == "paragraph":
            _wrapped(sheet, row, block.text())
        elif block.kind == "list":
            for n, item in enumerate(block.items, 1):
                _wrapped(sheet, row, (f"{n}. " if block.ordered else "• ") + markdown.plain(item))
                row += 1
            continue
        elif block.kind == "table":
            _header(sheet, row, [markdown.plain(h) for h in block.header], doc.brand_color)
            for cells in block.rows:
                row += 1
                for c, cell in enumerate(cells, 1):
                    put(sheet.cell(row=row, column=c), markdown.plain(cell))
        row += 1
    for title, lines in (("Pendiente de comprobar", doc.unverified), ("Notas", doc.notes)):
        if lines:
            row += 1
            put(sheet.cell(row=row, column=1), title).font = Font(bold=True, size=13, color=brand)
            for line in lines:
                row += 1
                put(sheet.cell(row=row, column=1), "• " + line)
    sheet.column_dimensions["A"].width = 40
    for letter in "BCDEF":
        sheet.column_dimensions[letter].width = 22


def _table_sheet(sheet, table: Table, brand: str):
    _header(sheet, 1, [c.label for c in table.columns], brand)
    widths = {c: len(column.label) for c, column in enumerate(table.columns, 1)}
    for r, values in enumerate(table.rows, 2):
        for c, value in enumerate(values, 1):
            put(sheet.cell(row=r, column=c), value)
            if value is not None:
                widths[c] = max(widths[c], min(MAX_WIDTH, len(str(value))))
    sheet.freeze_panes = "A2"
    if table.rows:
        sheet.auto_filter.ref = f"A1:{get_column_letter(len(table.columns))}{len(table.rows) + 1}"
    _fit(sheet, widths)
    note_row = len(table.rows) + 3
    put(sheet.cell(row=note_row, column=1), f"Fuente: {table.source}").font = Font(italic=True, color="7B8794")
    if table.total_rows > len(table.rows):
        put(sheet.cell(row=note_row + 1, column=1),
            f"Incluye las primeras {len(table.rows):,} filas de {table.total_rows:,}.").font = Font(italic=True)


def _chart(sheet, chart, table: Table, anchor: str, colors: list[str]):
    """A native chart over the table's own cells (the first rows, as many as the chart shows)."""
    keys = [c.key for c in table.columns]
    last = len(chart.categories) + 1
    native = {"bar": BarChart, "line": LineChart, "pie": PieChart}[chart.kind]()
    native.title = chart.title
    native.height, native.width = 9, 18
    for key in chart.y_keys:
        column = keys.index(key) + 1
        native.add_data(Reference(sheet, min_col=column, min_row=1, max_row=last), titles_from_data=True)
    native.set_categories(Reference(sheet, min_col=keys.index(chart.x_key) + 1, min_row=2, max_row=last))
    if chart.kind != "pie":
        native.y_axis.numFmt = "#,##0"
        native.legend.position = "b"
        for i, series in enumerate(native.series):
            color = colors[i % len(colors)].lstrip("#")
            if chart.kind == "bar":
                series.graphicalProperties.solidFill = color
            else:
                series.graphicalProperties.line.solidFill = color
    sheet.add_chart(native, anchor)


def render(doc: Document) -> tuple[bytes, str, str]:
    from reports.charts import palette

    book = Workbook()
    report = book.active
    report.title = "Informe"
    _report_sheet(report, doc)
    names = unique_names([t.title for t in doc.tables], 31, FORBIDDEN_SHEET_CHARS)
    reserved = {"informe", "fuentes"}
    names = [f"{n[:27]} (t)" if n.lower() in reserved else n for n in names]
    sheets = []
    for name, table in zip(names, doc.tables, strict=True):
        sheet = book.create_sheet(name)
        _table_sheet(sheet, table, doc.brand_color)
        sheets.append(sheet)
    placed: dict[int, int] = {}
    for chart in doc.charts:
        sheet = sheets[chart.table]
        n = placed.get(chart.table, 0)
        placed[chart.table] = n + 1
        column = get_column_letter(len(doc.tables[chart.table].columns) + 2)
        _chart(sheet, chart, doc.tables[chart.table], f"{column}{2 + n * CHART_ROWS}", palette(doc.brand_color))
    sources = book.create_sheet("Fuentes")
    _header(sources, 1, ["Fuente", "Operación", "Periodo", "Filtros"], doc.brand_color)
    for r, s in enumerate(doc.sources, 2):
        for c, key in enumerate(("capability", "operation", "period", "filters"), 1):
            put(sources.cell(row=r, column=c), s[key])
    _fit(sources, {1: 30, 2: 24, 3: 26, 4: 60})
    book.properties.title = doc.title
    book.properties.creator = doc.brand_name
    buffer = io.BytesIO()
    book.save(buffer)
    return buffer.getvalue(), "xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
