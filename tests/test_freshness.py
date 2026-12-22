from datetime import UTC, date, datetime

from momo_scan.freshness import fundamentals_due, last_closed, status
from momo_scan.sessions import EASTERN


def eastern(*parts: int) -> datetime:
    return datetime(*parts, tzinfo=EASTERN)


def test_last_closed_waits_for_the_close_and_skips_holidays() -> None:
    assert last_closed(eastern(2026, 12, 21, 15, 59)) == date(2026, 12, 18)
    assert last_closed(eastern(2026, 12, 21, 16, 0)) == date(2026, 12, 21)
    # Christmas Eve closes at 1 p.m.; Christmas is shut.
    assert last_closed(eastern(2026, 12, 24, 13, 5)) == date(2026, 12, 24)
    assert last_closed(eastern(2026, 12, 26, 12)) == date(2026, 12, 24)


def test_fundamentals_are_due_on_weekday_mornings_after_a_grace() -> None:
    assert fundamentals_due(eastern(2026, 12, 21, 9)) == eastern(2026, 12, 18, 7, 30)
    assert fundamentals_due(eastern(2026, 12, 21, 9, 30)) == eastern(2026, 12, 21, 7, 30)
    assert fundamentals_due(eastern(2026, 12, 20, 14)) == eastern(2026, 12, 18, 7, 30)


def test_status_flags_only_what_missed_its_schedule() -> None:
    now = eastern(2026, 12, 21, 17, 30)  # Monday after the close
    fresh = status(now, date(2026, 12, 18), "2026-12-21T12:31:00+00:00", "2026-12-15")
    assert fresh["bars"] == {"date": "2026-12-18", "stale": False}  # one session behind is fine
    assert fresh["fundamentals"]["stale"] is False
    assert fresh["cot"] == {"report": "2026-12-15", "stale": False}

    old = status(now, date(2026, 12, 17), "2026-12-17T12:31:00+00:00", "2026-12-01")
    assert old["bars"]["stale"] and old["fundamentals"]["stale"]
    assert old["cot"]["stale"]


def test_earnings_dates_go_stale_apart_from_the_filings() -> None:
    now = eastern(2026, 12, 21, 17, 30)
    mixed = status(now, None, "2026-12-21T12:31:00+00:00", None, "2026-12-17T12:30:00+00:00")
    assert not mixed["fundamentals"]["stale"] and mixed["calendar"]["stale"]


def test_status_without_stores() -> None:
    empty = status(datetime(2026, 12, 21, 18, tzinfo=UTC), None, None, None)
    assert empty["bars"] is None and empty["fundamentals"] is None and empty["cot"] is None
