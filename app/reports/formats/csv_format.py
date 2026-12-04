"""CSV: one table per file, UTF-8 with BOM (Excel then reads accents right). Several tables: a zip with one
csv each. A report without tables gives its key figures."""
import csv
import io
import zipfile
from datetime import date

from reports.document import Document, Table
from reports.formats.common import figure_rows, safe_text, slug


def _value(value):
    if value is None:
        return ""
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, str):
        return safe_text(value)
    return value


def _csv(header: list[str], rows) -> bytes:
    buffer = io.StringIO()
    writer = csv.writer(buffer, lineterminator="\r\n")
    writer.writerow([safe_text(h) for h in header])
    for row in rows:
        writer.writerow([_value(v) for v in row])
    return buffer.getvalue().encode("utf-8-sig")


def _table_csv(table: Table) -> bytes:
    return _csv([c.label for c in table.columns], table.rows)


def render(doc: Document) -> tuple[bytes, str, str]:
    if not doc.tables:
        return _csv(["Indicador", "Valor", "Nota"], figure_rows(doc)), "csv", "text/csv; charset=utf-8"
    if len(doc.tables) == 1:
        return _table_csv(doc.tables[0]), "csv", "text/csv; charset=utf-8"
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for n, table in enumerate(doc.tables, 1):
            archive.writestr(f"{n:02d}-{slug(table.title, 50)}.csv", _table_csv(table))
    return buffer.getvalue(), "zip", "application/zip"
