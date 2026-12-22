"""Stock splits: keep saved alerts and drawings on the same bars when a price history is adjusted.

The archive notes a split and divides the bars before it by its ratio, the next night or weeks
later. Anything saved at the old prices then sits off by the ratio. `SplitKeeper` looks every few
minutes and moves it once: an alert or drawing made before the split entirely; a line drawn after
the split but before the archive recorded it, only at the ends whose own bars show they are on the
old prices (it records some splits whose bars were right all along). What it was before is kept
in `split_log` (`momo split-undo` puts it back).

An alert can't wait for the archive: on the morning of a split its level would be crossed by the
new price scale. `looks_split` spots that from the feed and `alerts.AlertWatcher` pauses it.
"""

from __future__ import annotations

import asyncio
import json
import logging
import math
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, date, datetime
from typing import Any

from momo_scan.sessions import EASTERN
from momo_scan.storage import Storage

log = logging.getLogger(__name__)

SCHEMA = """
CREATE TABLE IF NOT EXISTS split_log (
    id INTEGER PRIMARY KEY,
    user_id TEXT NOT NULL,
    ticker TEXT NOT NULL,
    split_date TEXT NOT NULL,
    ratio REAL NOT NULL,
    kind TEXT NOT NULL,
    item_id TEXT NOT NULL,
    before_json TEXT NOT NULL,
    at TEXT NOT NULL,
    undone_at TEXT
);
"""
CHECK_SECONDS = 600.0
FEED_GAP = 1.2  # the feed's previous close against the one we knew: more is an adjustment
NEAR = 1.25  # how close a line's end must land to its bar to be called on the old prices
PRICE_GAP = 5.0  # overnight, with a feed that doesn't adjust: hardly ever a real move
LEVELS = {"hline", "hray"}  # drawings that are a price, wherever they were clicked


@dataclass(frozen=True)
class Split:
    ticker: str
    day: date  # the first session at the new prices
    ratio: float  # new shares per old one: 10 for a 10-for-1, 0.1 for a 1-for-10
    recorded_at: datetime | None = None  # when the archive worked it in, if it's known

    @property
    def text(self) -> str:
        forward = self.ratio >= 1
        size = self.ratio if forward else 1 / self.ratio
        size_text = f"{size:.4g}"
        name = f"{size_text}-for-1" if forward else f"1-for-{size_text}"
        return f"{name} split on {self.day:%b} {self.day.day}"


def apart(a: float, b: float) -> float:
    """How many times one price is the other, whichever way."""
    return max(a / b, b / a) if a > 0 and b > 0 else 1.0


def looks_split(known: float, base: float | None, price: float) -> bool:
    """On a new session: does the feed count from another scale than yesterday's close `known`?
    `base` is the previous close it reports. A crash leaves that alone; a split moves it."""
    return bool(base and apart(known, base) >= FEED_GAP) or apart(known, price) >= PRICE_GAP


def history_adjusted(before: float, after: float, ratio: float) -> bool:
    """Whether the bars before a split were divided by it: is the step from the last old close to
    the first new one nearer to none than to the ratio?"""
    step = math.log(before / after)
    return abs(step) < abs(step - math.log(ratio))


def made_at(drawing: dict[str, Any]) -> datetime | None:
    """When a drawing was last placed: `at`, stamped when it moves, else the time in its id."""
    try:
        stamp = drawing.get("at") or int(str(drawing["id"])[1:-3], 36)
        made = datetime.fromtimestamp(stamp / 1000, UTC)
    except (KeyError, ValueError, TypeError, OverflowError, OSError):
        return None
    return made if made.year >= 2020 else None


def move_drawing(
    drawing: dict[str, Any], split: Split, close_on: Callable[[str, str], float | None],
) -> dict[str, Any] | None:
    """The drawing on the adjusted prices, or None when it is already. `close_on(ticker, day)` is
    the adjusted close of a day."""
    mark = split.day.isoformat()
    made = made_at(drawing)
    if made is None or mark in drawing.get("splits", []):
        return None
    ends = [end for end in ("p1", "p2") if isinstance(drawing.get(end), dict)]
    if made.astimezone(EASTERN).date() >= split.day:
        if split.recorded_at is None or made >= split.recorded_at:
            return None  # drawn on the new prices

        # Drawn on bars that may have had the step in them: ask the bar under each end.
        def old(end: str) -> bool:
            day, price = str(drawing[end]["t"])[:10], drawing[end]["p"]
            if day >= mark and drawing.get("type") not in LEVELS:
                return False
            close = close_on(split.ticker, day)
            if not close:
                return False
            after = apart(price / split.ratio, close)
            return after < NEAR and after < apart(price, close)

        ends = [end for end in ends if old(end)]
    if not ends:
        return None
    moved = {end: {**drawing[end], "p": round(drawing[end]["p"] / split.ratio, 6)} for end in ends}
    return {**drawing, **moved, "splits": [*drawing.get("splits", []), mark]}


class SplitKeeper:
    def __init__(self, storage: Storage, provider: Any, alerts: Any, watcher: Any, hub: Any):
        self.storage, self.provider = storage, provider
        self.alerts, self.watcher, self.hub = alerts, watcher, hub
        storage.connection.executescript(SCHEMA)

    async def run(self) -> None:
        while True:
            try:
                await self.watcher.reload()  # `momo split-undo` may have moved some back
                await self.check()
            except Exception as error:  # the next round may do better
                log.warning("Split check failed: %s", error)
            await asyncio.sleep(CHECK_SECONDS)

    async def check(self) -> None:
        documents = self.storage.settings_of_all("drawings")
        saved = [(user, name, items) for user, value, _ in documents
                 for name, items in (value.get("symbols") or {}).items()]
        alerts = self.alerts.waiting()
        tickers = {name for _, name, _ in saved} | {alert["ticker"] for alert in alerts}
        times = [made for _, _, items in saved for item in items if (made := made_at(item))]
        times += [alert["priced"] for alert in alerts]
        if not times:
            return
        splits: dict[str, list[Split]] = {}
        for split in await self.provider.splits_since(tickers, min(times).date()):
            splits.setdefault(split.ticker, []).append(split)
        if not splits:
            return
        told: dict[tuple[str, str], str] = {}
        lines: dict[tuple[str, str], float] = {}  # (account, drawing) -> its price now
        for user, value, version in documents:
            moved = self._drawings(user, value, version, splits)
            for name, split, item in moved:
                told[user, name] = f"{name} {split.text}: drawings moved to the new prices"
                lines[user, item["id"]] = item["p1"]["p"]
        changed = False
        for alert in alerts:
            user, name = alert["user_id"], alert["ticker"]
            for split in splits.get(name, []):
                line = lines.get((user, alert["drawing_id"]))
                before = alert["priced"].astimezone(EASTERN).date() < split.day
                if line is None and (alert["drawing_id"] or not before):
                    continue
                price = line if line is not None else round(alert["price"] / split.ratio, 6)
                self._log(user, split, "alert", str(alert["id"]), {"price": alert["price"]})
                self.alerts.rescale(alert["id"], price, f"Moved for the {split.text}")
                told[user, name] = f"{name} {split.text}: moved to the new prices"
                alert["price"] = price
                changed = True
        if changed:
            await self.watcher.reload()
        for (user, _), text in told.items():
            self.hub.notify(user, {"split": True, "text": text})

    def _drawings(
        self, user: str, value: dict[str, Any], version: str, splits: dict[str, list[Split]],
    ) -> list[tuple[str, Split, dict[str, Any]]]:
        moved, log_rows = [], []
        for name, items in value.get("symbols", {}).items():
            for split in splits.get(name, []):
                for i, item in enumerate(items):
                    after = move_drawing(item, split, self.provider.close_on)
                    if after:
                        log_rows.append((split, item))
                        moved.append((name, split, after))
                        items[i] = after
        if not moved:
            return []
        value["savedAt"] = datetime.now(UTC).isoformat(timespec="milliseconds").replace(
            "+00:00", "Z")
        # Saved by a window meanwhile: nothing is lost, the next round starts from its copy.
        if self.storage.save_setting("drawings", value, user, version) is None:
            return []
        for split, item in log_rows:
            self._log(user, split, "drawing", item["id"], item)
        return moved

    def _log(self, user: str, split: Split, kind: str, item_id: str, before: Any) -> None:
        with self.storage.connection as db:
            db.execute(
                "INSERT INTO split_log(user_id, ticker, split_date, ratio, kind, item_id, "
                "before_json, at) VALUES(?,?,?,?,?,?,?,?)",
                (user, split.ticker, split.day.isoformat(), split.ratio, kind, item_id,
                 json.dumps(before), datetime.now(UTC).isoformat(timespec="seconds")),
            )


def undo(storage: Storage, alerts: Any, ticker: str, day: str, user: str) -> int:
    """Put back what a split moved. It isn't moved for that split again."""
    db = storage.connection
    db.executescript(SCHEMA)
    rows = db.execute(
        "SELECT * FROM split_log WHERE user_id=? AND ticker=? AND split_date=? "
        "AND undone_at IS NULL", (user, ticker.upper(), day)).fetchall()
    before = {(row["kind"], row["item_id"]): json.loads(row["before_json"]) for row in rows}
    if not before:
        return 0
    value, version = storage.load_versioned_setting("drawings", user)
    items = ((value or {}).get("symbols") or {}).get(ticker.upper(), [])
    count = 0
    for i, item in enumerate(items):
        old = before.get(("drawing", item["id"]))
        if old:
            items[i] = {**old, "splits": [*old.get("splits", []), day]}
            count += 1
    if count and storage.save_setting("drawings", value, user, version) is None:
        raise RuntimeError("A window saved drawings just now. Run this again")
    for (kind, item_id), old in before.items():
        if kind == "alert" and alerts.rescale(int(item_id), old["price"], ""):
            count += 1
    with db:
        db.executemany("UPDATE split_log SET undone_at=? WHERE id=?",
                       [(datetime.now(UTC).isoformat(timespec="seconds"), r["id"]) for r in rows])
    return count
