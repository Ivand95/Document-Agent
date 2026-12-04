"""The file formats: render(doc, fmt) -> (bytes, extension, media type)."""
from collections.abc import Callable
from dataclasses import dataclass

from reports.document import Document
from reports.formats import csv_format, html_format, md_format, pdf_format, pptx_format, xlsx_format


@dataclass(frozen=True)
class Rendered:
    data: bytes
    extension: str
    media_type: str


FORMATS: dict[str, Callable[[Document], tuple[bytes, str, str]]] = {
    "md": md_format.render,
    "csv": csv_format.render,  # several tables: a zip of csv files
    "xlsx": xlsx_format.render,
    "pdf": pdf_format.render,
    "html": html_format.render,
    "pptx": pptx_format.render,
}


def render(doc: Document, fmt: str) -> Rendered:
    if fmt not in FORMATS:
        raise ValueError(f"unknown report format {fmt!r}")
    data, extension, media_type = FORMATS[fmt](doc)
    return Rendered(data, extension, media_type)
