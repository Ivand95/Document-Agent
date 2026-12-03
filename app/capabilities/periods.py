"""Report periods: a preset ("last_month") or explicit dates, resolved in the cooperative's time zone into
explicit `since`/`until` dates (both included) before any API is called (WP7, WP8).

The model sends {"preset": "..."} or {"since": "YYYY-MM-DD", "until": "YYYY-MM-DD"}. "Today" is the date in
REPORTS_TZ (default America/Santo_Domingo, the same zone as indexing), never the server's.
"""
import os
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

DEFAULT_TZ = "America/Santo_Domingo"
TZ_ENV = "REPORTS_TZ"

PRESETS = (
    "today", "yesterday", "this_week", "last_week", "last_7_days", "last_14_days", "last_28_days",
    "last_30_days", "last_90_days", "this_month", "last_month", "this_quarter", "last_quarter",
    "this_year", "last_year",
)

# JSON Schema of a period argument, shared by the tools that take one
SCHEMA = {
    "type": "object",
    "description": "Periodo: un preset, o since/until (fechas YYYY-MM-DD, ambas incluidas). Las semanas empiezan el lunes.",
    "properties": {
        "preset": {"type": "string", "enum": list(PRESETS)},
        "since": {"type": "string", "format": "date", "maxLength": 10},
        "until": {"type": "string", "format": "date", "maxLength": 10},
    },
    "additionalProperties": False,
}


@dataclass(frozen=True)
class Period:
    since: date
    until: date
    label: str

    @property
    def days(self) -> int:
        return (self.until - self.since).days + 1

    def as_dict(self) -> dict:
        return {"since": self.since.isoformat(), "until": self.until.isoformat(), "label": self.label}


def today(tz: str | None = None) -> date:
    return datetime.now(ZoneInfo(tz or os.getenv(TZ_ENV, DEFAULT_TZ))).date()


def _quarter_start(day: date) -> date:
    return date(day.year, 3 * ((day.month - 1) // 3) + 1, 1)


def _preset(name: str, now: date) -> tuple[date, date]:
    if name == "today":
        return now, now
    if name == "yesterday":
        return now - timedelta(days=1), now - timedelta(days=1)
    if name.startswith("last_") and name.endswith("_days"):
        n = int(name.split("_")[1])
        return now - timedelta(days=n), now - timedelta(days=1)  # full days, today excluded
    monday = now - timedelta(days=now.weekday())
    if name == "this_week":
        return monday, now
    if name == "last_week":
        return monday - timedelta(days=7), monday - timedelta(days=1)
    first = now.replace(day=1)
    if name == "this_month":
        return first, now
    if name == "last_month":
        end = first - timedelta(days=1)
        return end.replace(day=1), end
    quarter = _quarter_start(now)
    if name == "this_quarter":
        return quarter, now
    if name == "last_quarter":
        end = quarter - timedelta(days=1)
        return _quarter_start(end), end
    if name == "this_year":
        return date(now.year, 1, 1), now
    if name == "last_year":
        return date(now.year - 1, 1, 1), date(now.year - 1, 12, 31)
    raise ValueError(f"preset desconocido: {name}")


def resolve(period: dict | None, *, default: str = "last_30_days", max_days: int = 1131, now: date | None = None,
            tz: str | None = None) -> Period:
    """The explicit dates of a period argument. Raises ValueError (with a message the model can act on)."""
    period = period or {"preset": default}
    now = now or today(tz)
    preset = period.get("preset")
    if preset and ("since" in period or "until" in period):
        raise ValueError("el periodo lleva un preset o since/until, no ambos")
    if preset:
        since, until = _preset(preset, now)
        label = preset
    else:
        if "since" not in period:
            raise ValueError("el periodo necesita un preset o since (y until, opcional)")
        try:
            since = date.fromisoformat(period["since"])
            until = date.fromisoformat(period.get("until") or now.isoformat())
        except (TypeError, ValueError):
            raise ValueError("since y until deben ser fechas YYYY-MM-DD") from None
        if until > now:
            until = now  # no data from the future: up to today
        label = "custom"
    if since > until:
        raise ValueError(f"el periodo empieza ({since}) después de terminar ({until})")
    if (until - since).days + 1 > max_days:
        raise ValueError(f"el periodo puede tener como máximo {max_days} días")
    return Period(since, until, label)


def previous(period: Period) -> Period:
    """The period of the same length right before it (for comparisons)."""
    until = period.since - timedelta(days=1)
    return Period(until - timedelta(days=period.days - 1), until, f"previous_{period.label}")
