from __future__ import annotations

import asyncio
import sqlite3
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

from test_live import FakeProvider

from momo_scan.alerts import Alerts, AlertWatcher
from momo_scan.config import ProviderConfig, RegimeConfig
from momo_scan.live import LiveHub, Quote
from momo_scan.live.base import MARKET_TZ
from momo_scan.providers.sqlite import LocalSQLiteProvider
from momo_scan.splits import (
    Split,
    SplitKeeper,
    history_adjusted,
    looks_split,
    made_at,
    move_drawing,
    undo,
)
from momo_scan.storage import Storage

DAY = date(2026, 11, 20)  # a Friday, 10-for-1
SPLIT = Split("SNDK", DAY, 10.0, datetime(2026, 12, 3, 17, tzinfo=MARKET_TZ))
DIGITS = "0123456789abcdefghijklmnopqrstuvwxyz"


def drawing(made: datetime, kind: str = "trend", **more: Any) -> dict[str, Any]:
    stamp, text = int(made.timestamp() * 1000), ""
    while stamp:
        stamp, digit = divmod(stamp, 36)
        text = DIGITS[digit] + text
    return {"id": f"d{text}abc", "type": kind, "p1": {"t": "2026-11-10", "p": 800.0}, **more}


def at(day: date, hour: int = 12) -> datetime:
    return datetime(day.year, day.month, day.day, hour, tzinfo=MARKET_TZ)


def bar(_: str, day: str) -> float:
    return 80.0  # the adjusted close, whatever the day


def test_what_a_split_looks_like() -> None:
    assert looks_split(900.0, 90.0, 91.0) and looks_split(1.0, 10.0, 10.2)
    assert not looks_split(100.0, 100.0, 45.0)  # a crash: the previous close is the same
    assert looks_split(900.0, 900.0, 90.0)  # a feed that doesn't adjust it
    assert history_adjusted(90.0, 91.0, 10.0) and not history_adjusted(900.0, 91.0, 10.0)
    assert SPLIT.text == "10-for-1 split on Nov 20"
    assert Split("X", DAY, 0.1).text == "1-for-10 split on Nov 20"


def test_drawings_from_before_a_split_move_once() -> None:
    made = at(DAY - timedelta(days=3))
    line = drawing(made, p2={"t": "2026-12-30", "p": 900.0}, color="red")
    assert abs((made_at(line) - made).total_seconds()) < 1
    moved = move_drawing(line, SPLIT, bar)
    assert (moved["p1"]["p"], moved["p2"]["p"], moved["color"]) == (80.0, 90.0, "red")
    assert moved["p1"]["t"] == "2026-11-10" and moved["splits"] == ["2026-11-20"]
    assert move_drawing(moved, SPLIT, bar) is None
    assert move_drawing({"id": "odd", "p1": {"t": "2026-11-10", "p": 1}}, SPLIT, bar) is None


def test_lines_from_between_the_split_and_the_archive_go_by_their_bars() -> None:
    made = at(DAY + timedelta(days=4))
    across = drawing(made, p2={"t": "2026-11-24", "p": 82.0})
    moved = move_drawing(across, SPLIT, bar)
    assert (moved["p1"]["p"], moved["p2"]["p"]) == (80.0, 82.0)  # only the end on old bars
    fine = drawing(made, p1={"t": "2026-11-10", "p": 81.0}, p2={"t": "2026-11-24", "p": 82.0})
    assert move_drawing(fine, SPLIT, bar) is None  # those bars were right already
    assert move_drawing(drawing(made, "hline", p1={"t": "2026-11-24", "p": 85.0}), SPLIT, bar) \
        is None
    assert move_drawing(drawing(at(date(2026, 12, 4))), SPLIT, bar) is None  # adjusted by then
    # Made before, but moved to the new prices since.
    assert move_drawing(drawing(at(date(2026, 11, 2)), at=at(date(2026, 12, 4)).timestamp() * 1000),
                        SPLIT, bar) is None


def quote(last: float, when: datetime, prev: float | None = None, trade: float | None = None,
          day: date | None = None) -> Quote:
    return Quote(symbol="SNDK", last=last, day=day or when.date(), time=when.timestamp(),
                 prev_close=prev, trade=trade)


async def test_a_split_morning_pauses_alerts_and_a_crash_fires_them(tmp_path: Path) -> None:
    storage = Storage(str(tmp_path / "momo.db"))
    alerts = Alerts(storage)
    thursday, friday = at(DAY - timedelta(days=1), 15), at(DAY, 10)
    for prev, price, expected in ((90.0, 91.0, "paused"), (900.0, 420.0, "triggered")):
        hub = LiveHub(FakeProvider())
        watcher = AlertWatcher(alerts, hub)
        one = alerts.add("owner", symbol="NASDAQ:SNDK", price=500.0)
        await watcher.reload()
        client = hub.attach("owner")
        watcher.check(quote(900.0, thursday, 880.0))
        watcher.check(quote(price, friday, prev))
        await asyncio.sleep(0)
        got = alerts.get("owner", one["id"])
        assert got["status"] == expected and got["split_hold"] is (expected == "paused")
        assert hub.drain(client)["alerts"][0].get("split", False) is (expected == "paused")
        alerts.delete("owner", one["id"])


async def test_a_restart_before_the_open_still_notices(tmp_path: Path) -> None:
    alerts = Alerts(Storage(str(tmp_path / "momo.db")))

    async def last_close(symbol: str) -> tuple[date, float]:
        return DAY - timedelta(days=1), 900.0

    watcher = AlertWatcher(alerts, LiveHub(FakeProvider()), last_close)
    one = alerts.add("owner", symbol="SNDK", price=500.0, extended=True)
    await watcher.reload()
    # Pre-market: yesterday's date and price on the quote, the trade on the new scale.
    watcher.check(quote(900.0, at(DAY, 8), trade=91.0, day=DAY - timedelta(days=1)))
    await asyncio.sleep(0)
    assert alerts.get("owner", one["id"])["split_hold"]
    # You arm it again yourself: the note goes and it isn't paused twice.
    alerts.update("owner", one["id"], {"status": "active", "price": 95.0})
    await watcher.reload()
    watcher.check(quote(91.0, at(DAY, 10), 90.0))
    watcher.check(quote(96.0, at(DAY, 11), 90.0))
    assert alerts.get("owner", one["id"])["status"] == "triggered"


def archive(path: Path, *, adjusted: bool, recorded: bool) -> None:
    db = sqlite3.connect(path)
    db.executescript("""
        CREATE TABLE IF NOT EXISTS ohlcv (ticker TEXT, date TEXT, open REAL, high REAL, low REAL,
            close REAL, volume INTEGER, PRIMARY KEY (ticker, date));
        CREATE TABLE IF NOT EXISTS splits (ticker TEXT, date TEXT, ratio REAL,
            PRIMARY KEY (ticker, date));
        CREATE TABLE IF NOT EXISTS splits_applied (ticker TEXT, date TEXT, ratio REAL,
            applied_at TEXT, PRIMARY KEY (ticker, date));
        INSERT OR IGNORE INTO splits VALUES ('SNDK', '2026-11-20', 10.0);
    """)
    old = 80.0 if adjusted else 800.0
    for day, close in (("2026-11-10", old), ("2026-11-19", old), ("2026-11-20", 81.0)):
        db.execute("INSERT OR REPLACE INTO ohlcv VALUES ('SNDK',?,?,?,?,?,1)",
                   (day, close, close, close, close))
    if recorded:
        db.execute("INSERT OR REPLACE INTO splits_applied VALUES "
                   "('SNDK', '2026-11-20', 10.0, '2026-12-03 17:34:24')")
    db.commit()
    db.close()


async def test_the_keeper_waits_for_the_bars_moves_once_and_undoes(tmp_path: Path) -> None:
    market = tmp_path / "market.db"
    archive(market, adjusted=False, recorded=False)
    storage = Storage(str(tmp_path / "momo.db"))
    alerts = Alerts(storage)
    before = at(DAY - timedelta(days=5))
    level = drawing(before, "hline")
    other = {"id": level["id"], "type": "hline", "p1": {"t": "2026-11-10", "p": 5.0}}
    storage.save_setting("drawings", {"version": 1, "symbols": {"SNDK": [level], "AMD": [other]}})
    storage.save_setting("drawings", {"version": 1, "symbols": {"SNDK": [level]}}, "kim")
    held = alerts.add("owner", symbol="NASDAQ:SNDK", price=500.0)
    lined = alerts.add("owner", symbol="SNDK", price=800.0, drawing_id=level["id"])
    paused = alerts.add("owner", symbol="SNDK", price=600.0)
    late = alerts.add("owner", symbol="SNDK", price=85.0)
    alerts.update("owner", paused["id"], {"status": "paused"})
    with storage.connection as db:
        db.execute("UPDATE alerts SET created_at=? WHERE id!=?",
                   (before.astimezone(UTC).isoformat(), late["id"]))
        db.execute("UPDATE alerts SET priced_at=NULL")
    alerts.hold(held["id"], "Paused: the stock looks to have split")

    provider = LocalSQLiteProvider(ProviderConfig(database=str(market)), RegimeConfig())
    provider.connection = provider._open()
    hub = LiveHub(FakeProvider())
    keeper = SplitKeeper(storage, provider, alerts, AlertWatcher(alerts, hub), hub)

    def lines(user: str = "owner") -> list[float]:
        return [d["p1"]["p"] for d in storage.load_setting("drawings", user)["symbols"]["SNDK"]]

    def prices() -> list[tuple[float, str]]:
        return [(a["price"], a["status"]) for a in
                (alerts.get("owner", x["id"]) for x in (held, lined, paused, late))]

    await keeper.check()  # the archive knows the split, but its older bars aren't adjusted yet
    assert lines() == [800.0] and prices()[0] == (500.0, "paused")
    archive(market, adjusted=True, recorded=False)  # adjusted, and no record of when
    moved = [(50.0, "active"), (80.0, "active"), (60.0, "paused"), (85.0, "active")]
    client = hub.attach("owner")
    await keeper.check()
    assert lines() == [80.0] == lines("kim") and prices() == moved
    assert storage.load_setting("drawings")["symbols"]["AMD"][0]["p1"]["p"] == 5.0
    assert "10-for-1" in hub.drain(client)["alerts"][0]["text"]
    archive(market, adjusted=True, recorded=True)
    _, version = storage.load_versioned_setting("drawings")
    await keeper.check()
    assert prices() == moved and storage.load_versioned_setting("drawings")[1] == version

    assert undo(storage, alerts, "sndk", "2026-11-20", "owner") == 4
    assert lines() == [800.0] and prices()[0][0] == 500.0 and lines("kim") == [80.0]
    await keeper.check()
    assert lines() == [800.0] and prices()[0][0] == 500.0
    assert undo(storage, alerts, "SNDK", "2026-11-20", "owner") == 0
    provider.connection.close()


def test_an_older_alerts_table_gets_the_new_columns(tmp_path: Path) -> None:
    path = tmp_path / "momo.db"
    storage = Storage(str(path))
    storage.connection.executescript("""
        CREATE TABLE alerts (id INTEGER PRIMARY KEY, user_id TEXT NOT NULL, symbol TEXT NOT NULL,
            price REAL NOT NULL, direction TEXT NOT NULL DEFAULT 'cross',
            repeat INTEGER NOT NULL DEFAULT 0, extended INTEGER NOT NULL DEFAULT 0,
            note TEXT NOT NULL DEFAULT '', drawing_id TEXT, status TEXT NOT NULL DEFAULT 'active',
            created_at TEXT NOT NULL, fired_at TEXT, fired_price REAL,
            seen INTEGER NOT NULL DEFAULT 1);
        INSERT INTO alerts(user_id, symbol, price, created_at)
            VALUES ('owner', 'NVDA', 100, '2026-12-17T13:51:11+00:00');
    """)
    for _ in range(2):  # and again on the next start
        alert = Alerts(storage).list("owner")[0]
    assert (alert["price"], alert["split_hold"], alert["split_note"]) == (100, False, "")
