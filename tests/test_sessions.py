from datetime import UTC, date, datetime

from momo_scan.alerts import regular_session
from momo_scan.fundamentals import _timing
from momo_scan.intraday import in_session
from momo_scan.screener import session_done
from momo_scan.sessions import EASTERN, early_close, next_session, regular_hours


def test_holidays_and_half_days() -> None:
    assert next_session(date(2026, 11, 25)) == date(2026, 11, 27)  # over Thanksgiving
    assert early_close(date(2026, 11, 27)) and early_close(date(2026, 12, 24))
    assert not early_close(date(2026, 7, 3))  # the observed Independence Day: shut
    assert regular_hours(date(2026, 11, 26)) is None
    assert regular_hours(date(2026, 11, 27))[1] == datetime(2026, 11, 27, 13, tzinfo=EASTERN)


def test_session_checks_follow_the_calendar() -> None:
    def at(day: int) -> datetime:
        return datetime(2026, 11, day, 13, 30, tzinfo=EASTERN)

    assert regular_session(at(30).timestamp()) and in_session(int(at(30).timestamp()), False)
    for day in (26, 27):  # Thanksgiving, then the 1 p.m. close
        assert not regular_session(at(day).timestamp())
        assert not in_session(int(at(day).timestamp()), False)
    assert session_done("2026-11-27", at(27)) == 1.0
    assert _timing("2026-11-27T18:30:00Z") == ("2026-11-27", "after_close")
    assert _timing(datetime(2026, 11, 30, 18, 30, tzinfo=UTC).isoformat())[1] == "unknown"
