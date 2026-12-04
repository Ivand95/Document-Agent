"""A small Markdown reader for the report text: the blocks every format knows how to draw.

Only what the agent writes: headings, paragraphs, bullet and numbered lists, pipe tables, rules, and
**bold**, *italic* and `code` inside them. Links become "text (url)" and raw HTML stays plain text: no format
ever passes the model's text through as markup.
"""
import re
from dataclasses import dataclass, field

# A run of text with its style
Span = tuple[str, bool, bool, bool]  # (text, bold, italic, code)


@dataclass
class Block:
    kind: str  # heading, paragraph, list, table, rule
    level: int = 0  # heading level (1-6)
    ordered: bool = False  # list
    spans: list = field(default_factory=list)  # heading, paragraph: list[Span]
    items: list = field(default_factory=list)  # list: list[list[Span]]
    header: list = field(default_factory=list)  # table: list[list[Span]]
    rows: list = field(default_factory=list)  # table: list[list[list[Span]]]

    def text(self) -> str:
        return plain(self.spans)


_HEADING = re.compile(r"^(#{1,6})\s+(.*?)\s*#*\s*$")
_BULLET = re.compile(r"^\s*[-*+]\s+(.*)$")
_NUMBERED = re.compile(r"^\s*\d{1,3}[.)]\s+(.*)$")
_RULE = re.compile(r"^\s*([-*_])(\s*\1){2,}\s*$")
_TABLE_SEPARATOR = re.compile(r"^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$")
_INLINE = re.compile(r"(\*\*(.+?)\*\*|__(.+?)__|`([^`]+)`|\*([^*\s][^*]*?)\*|(?<!\w)_([^_\s][^_]*?)_(?!\w)"
                     r"|\[([^\]]+)\]\(([^)\s]+)\))")


def inline(text: str, bold: bool = False, italic: bool = False) -> list[Span]:
    spans: list[Span] = []
    pos = 0
    for match in _INLINE.finditer(text):
        if match.start() > pos:
            spans.append((text[pos:match.start()], bold, italic, False))
        strong, strong2, code, em, em2, link_text, link_url = match.group(2, 3, 4, 5, 6, 7, 8)
        if strong is not None or strong2 is not None:
            spans.extend(inline(strong if strong is not None else strong2, True, italic))
        elif code is not None:
            spans.append((code, bold, italic, True))
        elif em is not None or em2 is not None:
            spans.extend(inline(em if em is not None else em2, bold, True))
        else:
            spans.extend(inline(link_text, bold, italic))
            spans.append((f" ({link_url})", bold, italic, False))
        pos = match.end()
    if pos < len(text):
        spans.append((text[pos:], bold, italic, False))
    return [s for s in spans if s[0]]


def plain(spans) -> str:
    return "".join(s[0] for s in spans)


def _cells(line: str) -> list[str]:
    line = line.strip()
    if line.startswith("|"):
        line = line[1:]
    if line.endswith("|") and not line.endswith("\\|"):
        line = line[:-1]
    return [c.strip().replace("\\|", "|") for c in re.split(r"(?<!\\)\|", line)]


def parse(text: str) -> list[Block]:
    lines = (text or "").replace("\r\n", "\n").replace("\r", "\n").split("\n")
    blocks: list[Block] = []
    paragraph: list[str] = []

    def flush():
        if paragraph:
            blocks.append(Block("paragraph", spans=inline(" ".join(s.strip() for s in paragraph))))
            paragraph.clear()

    i = 0
    while i < len(lines):
        line = lines[i]
        if not line.strip():
            flush()
            i += 1
            continue
        heading = _HEADING.match(line)
        if heading:
            flush()
            blocks.append(Block("heading", level=len(heading.group(1)), spans=inline(heading.group(2))))
            i += 1
            continue
        if _RULE.match(line):
            flush()
            blocks.append(Block("rule"))
            i += 1
            continue
        if "|" in line and i + 1 < len(lines) and _TABLE_SEPARATOR.match(lines[i + 1]):
            flush()
            header = _cells(line)
            rows = []
            i += 2
            while i < len(lines) and "|" in lines[i] and lines[i].strip():
                cells = _cells(lines[i])
                cells = (cells + [""] * len(header))[:len(header)]
                rows.append([inline(c) for c in cells])
                i += 1
            blocks.append(Block("table", header=[inline(c) for c in header], rows=rows))
            continue
        bullet, numbered = _BULLET.match(line), _NUMBERED.match(line)
        if bullet or numbered:
            flush()
            ordered = bool(numbered) and not bullet
            items = []
            while i < len(lines):
                item = (_NUMBERED if ordered else _BULLET).match(lines[i])
                if item:
                    items.append(item.group(1))
                elif lines[i].strip() and lines[i].startswith((" ", "\t")) and items:
                    items[-1] += " " + lines[i].strip()  # a wrapped or nested line joins its item
                else:
                    break
                i += 1
            blocks.append(Block("list", ordered=ordered, items=[inline(t) for t in items]))
            continue
        paragraph.append(line)
        i += 1
    flush()
    return blocks
