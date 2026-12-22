"""How current momo's data is, for the status bar (docs/panels.md): the newest daily bar, the
last fundamentals update and the newest Commitments of Traders report, each with whether it
has fallen behind its schedule."""

from __future__ import annotations

from datetime import date, datetime, time, timedelta
from typing import Any

from momo_scan.sessions import EASTERN, session_minutes, sessions_between

# The "momo fundamentals update" job runs on weekdays at 07:30 New York; allow it this long.
FUNDAMENTALS_RUN = time(7, 30)
GRACE = timedelta(hours=2)
# A report is dated Tuesday and comes out that Friday (the Monday after on a holiday week);
# the next replaces it seven days on, so a report older than this has missed one.
COT_DAYS = 13


def last_closed(now: datetime) -> date:
    """The newest session whose regular hours are over."""
    local = now.astimezone(EASTERN)
    day = local.date()
    while True:
        hours = session_minutes(day)
        if hours and (day < local.date() or local.hour * 60 + local.minute >= hours[1]):
            return day
        day -= timedelta(days=1)


def fundamentals_due(now: datetime) -> datetime:
    """When the newest fundamentals run that should be finished by now began."""
    local = now.astimezone(EASTERN)
    day = local.date()
    while True:
        start = datetime.combine(day, FUNDAMENTALS_RUN, EASTERN)
        if day.weekday() < 5 and start + GRACE <= local:
            return start
        day -= timedelta(days=1)


def status(
    now: datetime, bars: date | None, fundamentals: str | None, cot: str | None,
    calendar: str | None = None,
) -> dict[str, Any]:
    """`bars` is the newest session held, `fundamentals` and `calendar` (upcoming earnings dates)
    their updates' ISO times, `cot` the newest report date. A daily bar may lag one session
    (the archive fills overnight)."""
    today = now.astimezone(EASTERN).date()

    def job(iso: str | None) -> dict[str, Any] | None:
        updated = datetime.fromisoformat(iso) if iso else None
        return updated and {
            "updated": updated.isoformat(), "stale": updated < fundamentals_due(now),
        }

    return {
        "now": now.isoformat(),
        "bars": bars and {
            "date": bars.isoformat(),
            "stale": sessions_between(bars, last_closed(now)) >= 2,
        },
        "fundamentals": job(fundamentals),
        "calendar": job(calendar),
        "cot": cot and {
            "report": cot,
            "stale": (today - date.fromisoformat(cot)).days > COT_DAYS,
        },
    }
