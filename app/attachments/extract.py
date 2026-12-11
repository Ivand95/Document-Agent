"""Checks an uploaded file and turns it into text (documents) or keeps it as an image.

The type comes from the file name's extension and must match the content (magic bytes, the parts an
Office file must have); the browser's Content-Type is ignored. Office files are zips: their entry count
and uncompressed size are checked before anything opens them. PDF and Office files are read by Docling
(already used by the indexer), with OCR off by default so a scanned PDF gives an error instead of a long
wait. Nothing here logs the file's name or content.
"""
import io
import logging
import os
import re
import threading
import unicodedata
import zipfile
from dataclasses import dataclass

log = logging.getLogger("attachments")

MAX_BYTES = int(float(os.getenv("CHAT_ATTACHMENT_MAX_MB", "10")) * 1024 * 1024)
MAX_IMAGE_BYTES = 5 * 1024 * 1024
MAX_TEXT_CHARS = 400_000  # text kept per file; the rest is cut (and the upload says so)
MAX_PAGES = 100
MAX_ZIP_ENTRIES = 5_000
MAX_ZIP_UNCOMPRESSED = 150 * 1024 * 1024
MAX_FILENAME_CHARS = 120
CONVERSION_WAIT_SECONDS = 120

TEXT_TYPES = {".txt": "text/plain", ".md": "text/markdown", ".csv": "text/csv"}
DOCLING_TYPES = {
    ".pdf": "application/pdf",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
}
IMAGE_TYPES = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg"}
SUPPORTED = {**TEXT_TYPES, **DOCLING_TYPES, **IMAGE_TYPES}
# The part an Office zip must contain to be that kind of file
OFFICE_PART = {".docx": "word/document.xml", ".xlsx": "xl/workbook.xml", ".pptx": "ppt/presentation.xml"}


class AttachmentError(Exception):
    """A file that can't be attached. `message` is for the user (Spanish); `status` the HTTP status; `code`
    for the chat's error frames (attachment_invalid, or attachment_limit / attachments_busy from the store)."""

    def __init__(self, message: str, status: int = 400, code: str = "attachment_invalid"):
        super().__init__(message)
        self.message, self.status, self.code = message, status, code


@dataclass(frozen=True)
class Extracted:
    filename: str
    extension: str
    media_type: str
    kind: str  # "document" or "image"
    size_bytes: int
    text: str = ""  # documents
    truncated: bool = False
    image: bytes = b""  # images


def clean_filename(name: str | None) -> str:
    """The base name, without control characters or path parts, at most MAX_FILENAME_CHARS."""
    name = unicodedata.normalize("NFC", str(name or "")).replace("\\", "/").split("/")[-1]
    name = "".join(c for c in name if unicodedata.category(c)[0] != "C").strip().strip(".")
    if len(name) > MAX_FILENAME_CHARS:
        stem, dot, ext = name.rpartition(".")
        name = (stem[: MAX_FILENAME_CHARS - len(ext) - 1] + dot + ext) if dot and len(ext) <= 5 else name[:MAX_FILENAME_CHARS]
    return name


def extension_of(filename: str) -> str:
    return os.path.splitext(filename)[1].lower()


def supported_list() -> str:
    return ", ".join(sorted(e.lstrip(".") for e in SUPPORTED))


def extract(filename: str | None, data: bytes) -> Extracted:
    """Raises AttachmentError when the file can't be used."""
    filename = clean_filename(filename)
    ext = extension_of(filename)
    if not filename or ext not in SUPPORTED:
        raise AttachmentError(f"Tipo de archivo no admitido. Formatos permitidos: {supported_list()}.", 415)
    if not data:
        raise AttachmentError("El archivo está vacío.")
    if len(data) > MAX_BYTES:
        raise AttachmentError(f"El archivo supera el máximo de {MAX_BYTES // (1024 * 1024)} MB.", 413)

    if ext in IMAGE_TYPES:
        return _image(filename, ext, data)
    if ext in TEXT_TYPES:
        text = _decode(data)
    else:
        _check_signature(ext, data)
        text = convert(filename, ext, data)
    text = _normalize(text)
    if not text.strip():
        hint = " Si es un PDF escaneado, adjúntalo como imagen (PNG o JPG)." if ext == ".pdf" else ""
        raise AttachmentError(f"No se encontró texto en el archivo.{hint}", 422)
    truncated = len(text) > MAX_TEXT_CHARS
    return Extracted(filename, ext, SUPPORTED[ext], "document", len(data), text[:MAX_TEXT_CHARS], truncated)


def _image(filename: str, ext: str, data: bytes) -> Extracted:
    if len(data) > MAX_IMAGE_BYTES:
        raise AttachmentError(f"La imagen supera el máximo de {MAX_IMAGE_BYTES // (1024 * 1024)} MB.", 413)
    if ext == ".png":
        ok = data.startswith(b"\x89PNG\r\n\x1a\n")
    else:
        ok = data.startswith(b"\xff\xd8\xff")
    if not ok:
        raise AttachmentError("El contenido del archivo no corresponde a su extensión.", 415)
    return Extracted(filename, ext, IMAGE_TYPES[ext], "image", len(data), image=data)


def _decode(data: bytes) -> str:
    if b"\x00" in data[:8192]:
        raise AttachmentError("El contenido del archivo no corresponde a su extensión.", 415)
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        return data.decode("cp1252", errors="replace")  # Excel's CSV export on Windows


def _normalize(text: str) -> str:
    """Drops control characters (keeping line breaks and tabs) and runs of blank lines."""
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    text = "".join(c for c in text if c in "\n\t" or unicodedata.category(c)[0] != "C")
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def _check_signature(ext: str, data: bytes) -> None:
    mismatch = AttachmentError("El contenido del archivo no corresponde a su extensión.", 415)
    if ext == ".pdf":
        if b"%PDF-" not in data[:1024]:
            raise mismatch
        return
    if not data.startswith(b"PK\x03\x04"):
        raise mismatch
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            entries = z.infolist()
            if len(entries) > MAX_ZIP_ENTRIES or sum(e.file_size for e in entries) > MAX_ZIP_UNCOMPRESSED:
                raise AttachmentError("El archivo es demasiado grande una vez descomprimido.", 413)
            if OFFICE_PART[ext] not in {e.filename for e in entries}:
                raise mismatch
    except zipfile.BadZipFile:
        raise mismatch from None


# --- Docling ---------------------------------------------------------------------------------------------

_converter = None
_converter_lock = threading.Lock()
# Conversions use a lot of memory and CPU: one at a time by default, the next waits its turn
_slots = threading.BoundedSemaphore(max(1, int(os.getenv("CHAT_ATTACHMENT_CONVERSIONS", "1"))))


def _ocr_enabled() -> bool:
    return os.getenv("CHAT_ATTACHMENT_PDF_OCR", "false").strip().lower() in ("1", "true", "yes")


def _build_converter():
    from docling.datamodel.base_models import InputFormat
    from docling.datamodel.pipeline_options import PdfPipelineOptions
    from docling.document_converter import DocumentConverter, PdfFormatOption

    pdf = PdfPipelineOptions(do_ocr=_ocr_enabled(), do_table_structure=True)
    return DocumentConverter(
        allowed_formats=[InputFormat.PDF, InputFormat.DOCX, InputFormat.XLSX, InputFormat.PPTX],
        format_options={InputFormat.PDF: PdfFormatOption(pipeline_options=pdf)},
    )


def _docling_markdown(filename: str, data: bytes) -> str:
    """The document as Markdown (tables included). Replaced in tests."""
    global _converter
    from docling.datamodel.base_models import DocumentStream

    with _converter_lock:
        if _converter is None:
            _converter = _build_converter()
    result = _converter.convert(DocumentStream(name=filename, stream=io.BytesIO(data)),
                                max_num_pages=MAX_PAGES, max_file_size=MAX_BYTES, raises_on_error=True)
    return result.document.export_to_markdown()


def convert(filename: str, ext: str, data: bytes) -> str:
    if not _slots.acquire(timeout=CONVERSION_WAIT_SECONDS):
        raise AttachmentError("El servidor está procesando otros archivos. Intenta de nuevo en unos minutos.", 503,
                              "attachments_busy")
    try:
        return _docling_markdown(f"adjunto{ext}", data)  # Docling never sees the user's file name
    except AttachmentError:
        raise
    except ImportError:
        log.exception("Docling is not available: attachments of type %s can't be read", ext)
        raise AttachmentError("Este tipo de archivo no se puede leer en este momento.", 503) from None
    except Exception as e:
        log.warning("Could not convert a %s attachment (%d bytes): %s", ext, len(data), type(e).__name__)
        raise AttachmentError(
            f"No se pudo leer el archivo. Comprueba que no esté protegido con contraseña ni dañado"
            f"{f' y que tenga como máximo {MAX_PAGES} páginas' if ext in ('.pdf', '.pptx') else ''}.", 422
        ) from None
    finally:
        _slots.release()
