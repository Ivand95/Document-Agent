"""Charts as PNG images (for html and pdf), drawn with matplotlib's object API (no pyplot: thread-safe, no
display). xlsx and pptx draw their own native, editable charts from the same data."""
import io
import math

from reports.document import Chart

PALETTE_REST = ("#E07B39", "#4CA48A", "#8E6BB8", "#C9A227")
MAX_LABEL_CHARS = 24


def palette(brand_color: str) -> list[str]:
    return [brand_color, *PALETTE_REST]


def _label(text: str) -> str:
    return text if len(text) <= MAX_LABEL_CHARS else text[:MAX_LABEL_CHARS - 1] + "…"


def _thousands(value, _position=None) -> str:
    if abs(value) >= 1000 or float(value).is_integer():
        return f"{value:,.0f}"
    return f"{value:,.2f}"


def png(chart: Chart, brand_color: str, width: float = 8.0, height: float = 4.2, dpi: int = 150) -> bytes:
    from matplotlib.figure import Figure
    from matplotlib.ticker import FuncFormatter

    colors = palette(brand_color)
    figure = Figure(figsize=(width, height), dpi=dpi)
    axes = figure.add_subplot()
    labels = [_label(c) for c in chart.categories]
    if chart.kind == "pie":
        name, values = chart.series[0]
        pairs = [(lab, v) for lab, v in zip(labels, values, strict=True) if v]
        if pairs:
            _, _, percents = axes.pie([v for _, v in pairs], labels=[lab for lab, _ in pairs], autopct="%1.1f%%",
                                      startangle=90, counterclock=False, colors=(colors * 3)[:len(pairs)],
                                      textprops={"fontsize": 8})
            for text in percents:
                text.set_color("white")
        axes.axis("equal")
    else:
        positions = list(range(len(labels)))
        count = len(chart.series)
        for i, (name, values) in enumerate(chart.series):
            numbers = [math.nan if v is None else v for v in values]
            color = colors[i % len(colors)]
            if chart.kind == "bar":
                width_each = 0.8 / count
                axes.bar([p - 0.4 + width_each * (i + 0.5) for p in positions], numbers, width_each, label=name,
                         color=color)
            else:
                axes.plot(positions, numbers, marker="o" if len(positions) <= 40 else None, markersize=3,
                          linewidth=1.8, label=name, color=color)
        step = max(1, math.ceil(len(labels) / 20))
        axes.set_xticks(positions[::step])
        long_labels = any(len(lab) > 8 for lab in labels) or len(labels) > 8
        axes.set_xticklabels(labels[::step], rotation=35 if long_labels else 0,
                             ha="right" if long_labels else "center", fontsize=8)
        axes.yaxis.set_major_formatter(FuncFormatter(_thousands))
        axes.tick_params(axis="y", labelsize=8)
        axes.grid(axis="y", alpha=0.3)
        axes.spines[["top", "right"]].set_visible(False)
        if chart.x_label:
            axes.set_xlabel(chart.x_label, fontsize=9)
        if count > 1:
            axes.legend(fontsize=8, frameon=False)
        elif chart.series:
            axes.set_ylabel(chart.series[0][0], fontsize=9)
    axes.set_title(chart.title, fontsize=11, loc="left")
    figure.tight_layout()
    buffer = io.BytesIO()
    figure.savefig(buffer, format="png")
    return buffer.getvalue()
