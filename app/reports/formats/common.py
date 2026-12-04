"""Pieces shared by the formats."""
import re
import unicodedata

from reports.document import Document, format_value

FORMULA_START = ("=", "+", "-", "@", "\t", "\r")


def safe_text(value: str) -> str:
    """A cell that a spreadsheet would read as a formula gets a leading apostrophe (csv injection)."""
    return "'" + value if value.startswith(FORMULA_START) else value


def slug(text: str, limit: int = 60) -> str:
    """ASCII file-name part: "Informe de campañas" -> "informe-de-campanas"."""
    ascii_text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    cleaned = re.sub(r"[^a-zA-Z0-9]+", "-", ascii_text).strip("-").lower()
    return cleaned[:limit].strip("-") or "informe"


def figure_rows(doc: Document) -> list[tuple[str, str, str]]:
    """(label, value, note) of the key figures; calculated ones say so."""
    rows = []
    for figure in doc.figures:
        note = "calculada" if figure.get("calculated") else ""
        rows.append((str(figure.get("label") or ""), str(figure.get("value") or ""), note))
    return rows


def cell_text(value) -> str:
    return format_value(value)


def unique_names(titles: list[str], limit: int, forbidden: str = "") -> list[str]:
    """Titles cut to `limit` characters, without `forbidden` characters, and unique ("Tabla (2)")."""
    names, used = [], set()
    for title in titles:
        base = "".join(ch for ch in title if ch not in forbidden).strip() or "Tabla"
        name, n = base[:limit], 2
        while name.lower() in used:
            suffix = f" ({n})"
            name, n = base[:limit - len(suffix)] + suffix, n + 1
        used.add(name.lower())
        names.append(name)
    return names
