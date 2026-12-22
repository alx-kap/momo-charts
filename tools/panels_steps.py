"""UI check for the Panels workspace (docs/panels.md): run with tools/ui_check.py --steps.

    uvx --from playwright==1.55.0 python -I tools/ui_check.py --steps tools/panels_steps.py

Turns the workspace on in the headless browser only, then docks, floats, folds, locks and
reloads, checking the arrangement each time. Screenshots go to /tmp/momo-panels-*.png.
"""
# ruff: noqa: F821  (page and log come from ui_check.py)

SHOTS = "/tmp/momo-panels-{}.png"
TURN_ON = """() => {
    localStorage.setItem('momo.panelsOn', 'true');
    localStorage.removeItem('momo.workspace');
}"""
TURN_OFF = """() => {
    localStorage.removeItem('momo.panelsOn');
    localStorage.removeItem('momo.workspace');
}"""


def shot(name: str) -> None:
    page.screenshot(path=SHOTS.format(name))


def where() -> dict:
    return page.evaluate("""() => {
        const ids = (root, sel) => [...root.querySelectorAll(sel)].map((pn) => pn.dataset.panel);
        const out = {};
        for (const zone of ["left", "right", "bottom"]) {
            const box = document.querySelector(`.ws-${zone}`);
            const slots = box.hidden ? [] : [...box.querySelectorAll(":scope > .ws-slot")];
            out[zone] = slots.map((slot) => ids(slot, ".ws-panes > .pn").join("+"));
        }
        out.floating = ids(document, ".ws-float > .pn");
        return out;
    }""")


def head(panel: str):
    return page.locator(f'.pn[data-panel="{panel}"] .pn-head').first


def drag(panel: str, x: float, y: float, *, escape: bool = False) -> None:
    box = head(panel).bounding_box()
    page.mouse.move(box["x"] + 30, box["y"] + box["height"] / 2)
    page.mouse.down()
    x0, y0 = box["x"] + 30, box["y"]
    for i in range(1, 11):
        page.mouse.move(x0 + (x - x0) * i / 10, y0 + (y - y0) * i / 10)
        page.wait_for_timeout(15)
    if escape:
        page.keyboard.press("Escape")
    page.mouse.up()
    page.wait_for_timeout(250)


def check(label: str, ok: bool) -> None:
    assert ok, label
    log(f"ok   {label}")


page.set_default_timeout(6000)
page.evaluate(TURN_ON)
page.evaluate("localStorage.setItem('momo.interval', JSON.stringify('1D'))")
page.reload()
page.wait_for_timeout(2500)
check("workspace on", page.evaluate("document.body.classList.contains('panels')"))
start = where()
log(f"start: {start}")
check("watchlist over details on the right", start["right"] == ["watchlist", "details"])
shot("1-start")

page.click('[data-rail="screener"]')
page.wait_for_timeout(600)
log(f"screener opened: {where()}")
check("screener shows", "screener" in str(where()))

charts = page.locator("#charts").bounding_box()
drag("screener", charts["x"] + charts["width"] / 2, charts["y"] + charts["height"] - 10)
after = where()
log(f"screener to the bottom edge: {after}")
check("screener docked bottom", after["bottom"] == ["screener"])

drag("details", charts["x"] + 10, charts["y"] + charts["height"] / 3)
after = where()
log(f"details to the left edge: {after}")
check("details docked left", after["left"] == ["details"])

before = where()
mid = page.locator("#charts").bounding_box()
drag("details", mid["x"] + mid["width"] / 2, mid["y"] + 120, escape=True)
check("Esc cancels a drag", where() == before)

drag("details", mid["x"] + mid["width"] / 2, mid["y"] + 120)
after = where()
log(f"details floated: {after}")
check("details floats", "details" in after["floating"])

wl = page.locator(".ws-right .ws-slot").first.bounding_box()
drag("details", wl["x"] + wl["width"] / 2, wl["y"] + wl["height"] / 2)
after = where()
log(f"details onto the watchlist (tab): {after}")
check("details joins as a tab", page.locator(".ws-right .ws-tab").count() == 2)
shot("2-arranged")

page.locator('.ws-right .ws-tab[data-tab="watchlist"]').click()
page.wait_for_timeout(200)
check("tab switch shows the watchlist", where()["right"] == ["watchlist"])

page.click("#ws-lock")
page.wait_for_timeout(150)
locked = where()
drag("screener", charts["x"] + 200, charts["y"] + 150)
check("locked: drags do nothing", where() == locked)
page.click("#ws-lock")

page.reload()
page.wait_for_timeout(2500)
check("arrangement survives a reload", where() == locked)
shot("3-reloaded")

def fold(panel, action):
    head(panel).locator('[data-pn="more"]').click()
    page.locator(".ctx-item", has_text=action).click()


fold("screener", "Fold bottom")
check("fold hides the bottom row body", page.locator(".ws-bottom").bounding_box()["height"] < 40
      and not page.locator("#screener").is_visible())
fold("screener", "Expand bottom")
check("bottom row expands", page.locator("#screener").is_visible())
fold("watchlist", "Fold slot")
page.wait_for_timeout(200)
height = page.locator('.ws-right .ws-slot').first.bounding_box()["height"]
check(f"fold keeps only the tabs and header ({height:.0f}px)", height < 90)
fold("watchlist", "Expand slot")
page.wait_for_timeout(200)

page.click('[data-rail="watchlist"]')
page.wait_for_timeout(200)
check("rail hides the watchlist", "watchlist" not in str(where()))
page.click('[data-rail="watchlist"]')
page.wait_for_timeout(200)
check("and shows it again in place", "watchlist" in where()["right"][0])

# ---------- copies (phase 2) ----------


def pick(label: str) -> None:
    page.locator(".ctx-menu .ctx-item", has_text=label).first.click()
    page.wait_for_timeout(400)


def panel_ids(kind: str) -> list:
    return page.evaluate(f"[...document.querySelectorAll('.pn')].map((p) => p.dataset.panel)"
                         f".filter((id) => id.startsWith('{kind}-'))")


def saved() -> dict:
    return page.evaluate("JSON.parse(localStorage.getItem('momo.workspace'))")


head("watchlist").locator('[data-pn="more"]').click()
pick("Duplicate")
page.locator('.pn[data-panel^="watchlist-"] [data-pn="more"]').click()
pick("Move to")
pick("Floating")
made = panel_ids("watchlist")
check("New watchlist opens a copy, floating", len(made) == 1 and made[0] in where()["floating"])
copy = made[0] if made else "none"
mine = f'.pn[data-panel="{copy}"]'
main_name = page.locator("#side-home .wv-select").inner_text()
page.locator(f"{mine} .wv-select").click()
page.wait_for_timeout(150)
page.locator(".ctx-menu .ctx-item").nth(1).click()
page.wait_for_timeout(600)
copy_name = page.locator(f"{mine} .wv-select").inner_text()
still = page.locator("#side-home .wv-select").inner_text()
check(f"the copy switches list on its own ({copy_name!r}; right panel {still!r})",
      copy_name != main_name and still == main_name)
rows = page.locator(f"{mine} .wv-rows .hw-row").count()
log(f"copy rows: {rows}")

page.locator(f'{mine} [data-pn="more"]').click()
page.wait_for_timeout(150)
pick("Rename")
page.keyboard.press("Control+A")
page.keyboard.type("Leaders")
page.keyboard.press("Enter")
page.wait_for_timeout(300)
check("Rename names the panel", saved()["panels"][copy].get("title") == "Leaders")

page.locator('.pn[data-panel="watchlist"] [data-pn="more"]').click()
page.wait_for_timeout(150)
pick("Duplicate")
twins = [each for each in panel_ids("watchlist") if each != copy]
check("Duplicate puts a copy beside the original", len(twins) == 1 and len(where()["right"]) == 2)
shot("4-copies")

page.reload()
page.wait_for_timeout(2500)
check("copies survive a reload", sorted(panel_ids("watchlist")) == sorted([copy, *twins]))
after = page.locator(f"{mine} .wv-select").inner_text()
check(f"and keep their list ({after!r})", after == copy_name)

page.click('[data-rail="watchlist"]')
check("rail hides every watchlist",
      saved()["panels"][copy]["hidden"] and copy not in where()["floating"])
page.click('[data-rail="watchlist"]')
check("restore keeps the list", page.locator(f"{mine} .wv-select").inner_text() == copy_name)
page.locator(f'{mine} [data-pn="close"]').click()
check("explicit removal deletes the view", copy not in saved()["panels"])

head("screener").locator('[data-pn="more"]').click()
pick("Duplicate")
made = panel_ids("screener")
check("New screener opens a copy", len(made) == 1)
scan = made[0] if made else "none"
theirs = f'.pn[data-panel="{scan}"]'
page.wait_for_timeout(1500)
check("the copy screens", page.locator(f"{theirs} .sc-line").count() > 0)
RULES = "localStorage.getItem('momo.screenRules')"
before = page.evaluate(RULES)
page.locator(f"{theirs} .sx-presets-button").click()
page.wait_for_timeout(150)
page.locator(f"{theirs} .sx-presets [data-preset]").nth(3).click()
page.wait_for_timeout(1500)
label = page.locator(f"{theirs} .sx-presets-button .sc-lbl").inner_text()
check(f"the copy loads its own scan ({label!r})", label != "Presets")
check("the original's filters are untouched", page.evaluate(RULES) == before)
shot("6-screeners")
page.reload()
page.wait_for_timeout(3000)
again = page.locator(f"{theirs} .sx-presets-button .sc-lbl").inner_text()
check(f"the copy keeps its scan after a reload ({again!r})", again == label)
page.locator(f'{theirs} [data-pn="close"]').click()
page.wait_for_timeout(300)
check("× closes the screener copy", scan not in saved()["panels"])
page.click(".ws-undo")
check("undo restores the scan",
      page.locator(f"{theirs} .sx-presets-button .sc-lbl").inner_text() == label)
page.locator(f'{theirs} [data-pn="close"]').click()

# ---------- Industry, Playbook (phase 3); Market stays a window ----------

MARKET = """() => {
    const box = document.getElementById('themes');
    return { open: !box.hidden, inPanel: Boolean(box.closest('.pn')),
             z: getComputedStyle(box).zIndex,
             lit: document.querySelector('[data-rail="market"]').classList.contains('active') };
}"""
page.click('[data-rail="market"]')
page.wait_for_timeout(1500)
market = page.evaluate(MARKET)
check(f"Market opens as its own window, over floating panels ({market})",
      market["open"] and not market["inPanel"] and int(market["z"]) > 9 and market["lit"])
shot("7-market")
page.mouse.click(5, 450)  # the chart side, so Esc reaches the app
page.keyboard.press("Escape")
page.wait_for_timeout(300)
check("Esc closes it", not page.evaluate(MARKET)["open"])
check("and Market isn't in the panels menu", "market" not in saved()["panels"])

page.locator('.pn[data-panel="screener"] .sc-line').first.click()
page.wait_for_timeout(1500)
page.locator('.ws-tab[data-tab="details"]').click()
page.wait_for_timeout(500)
link = page.locator(".pn[data-panel=details] .ind-link")
if link.count():
    name = link.first.inner_text()
    link.first.click()
    page.wait_for_timeout(1500)
    check(f"an industry link opens the Industry panel ({name})", "industry" in str(where()))
    check("listing its stocks", page.locator('.pn[data-panel="industry"] .sc-line').count() > 0)
    target = page.locator('.ws-bottom .ws-slot').first.bounding_box()
    drag("industry", target["x"] + target["width"] / 2, target["y"] + target["height"] / 2)
    tabs = page.locator(".ws-bottom .ws-tab").count()
    check("Industry docks as a tab beside the screener", tabs == 2)
    shot("8-industry")
    page.locator('.pn[data-panel="industry"] [data-pn="close"]').click()
    page.wait_for_timeout(300)
    check("its × hides the panel", "industry" not in str(where()))
else:
    log("skip: no industry link in Details")

if page.locator('[data-rail="playbook"]').count():
    page.click('[data-rail="playbook"]')
    page.wait_for_timeout(1200)
    shown = page.evaluate(
        "[...document.querySelectorAll('.ws-zone .pn, .ws-float .pn')].map((p) => p.dataset.panel)")
    check("the Playbook is a panel", "playbook" in shown)
    loaded = page.locator(".ws-left .pn[data-panel=playbook] .pb-body *").count()
    check("in the left zone, loaded", loaded > 0)
    shot("9-playbook")
    page.click('[data-rail="playbook"]')
    page.wait_for_timeout(300)
    check("rail hides it", "playbook" not in str(where()))

# ---------- link colours (phase 4) ----------

page.evaluate("""() => {
    const layout = JSON.parse(localStorage.getItem('momo.layout') || '{}');
    localStorage.setItem('momo.layout', JSON.stringify({
        ...layout, split: true, links: {}, right: { ...layout.right, interval: '1D' } }));
}""")
page.reload()
page.wait_for_timeout(3000)


def legend(side: str) -> str:
    box = "#chart-area" if side == "left" else "#chart-right"
    return page.locator(f'{box} [data-part="legend-title"]').inner_text().split(" ")[0]  # ticker


def colour(opener, name: str) -> None:
    opener()
    page.wait_for_timeout(200)
    page.locator(".ctx-menu").get_by_role("button", name=name, exact=True).click()
    page.wait_for_timeout(500)


right = page.locator("#chart-right").bounding_box()
page.mouse.click(right["x"] + right["width"] / 2, right["y"] + 200, button="right")
page.wait_for_timeout(200)
pick("Link colour")
page.locator(".ctx-menu.sub").get_by_role("button", name="Blue").click()
page.wait_for_timeout(300)
classes = page.locator("#chart-right").get_attribute("class")
check("a chart takes a colour from its menu", "linked" in classes)
page.locator('.ws-tab[data-tab="watchlist"]').click()
page.wait_for_timeout(200)
colour(lambda: page.locator('.pn[data-panel="watchlist"] [data-pn="link"]').click(), "Blue")
check("and a panel from its dot", saved()["panels"]["watchlist"].get("link") == "blue")

left = page.locator("#chart-area").bounding_box()
page.mouse.click(left["x"] + 200, left["y"] + 200)
page.wait_for_timeout(500)
rows = page.locator("#side-home .wv-rows .hw-row")
if rows.count() > 1:
    before_left = legend("left")
    row = rows.nth(1)
    sym = row.get_attribute("data-symbol").split(":")[-1]
    row.click()
    page.wait_for_timeout(2000)
    check(f"a blue watchlist opens {sym} on the blue chart; the other keeps {before_left}",
          legend("right") == sym and legend("left") == before_left)
    classes = page.locator("#chart-right").get_attribute("class")
    check("which becomes the active chart", "active-pane" in classes)
    page.locator('.ws-tab[data-tab="details"]').click()
    page.wait_for_timeout(300)
    colour(lambda: page.locator('.pn[data-panel="details"] [data-pn="link"]').click(), "Blue")
    page.mouse.click(left["x"] + 200, left["y"] + 200)
    page.wait_for_timeout(1500)
    shown = page.locator("#details .dt-sub").inner_text()
    check(f"a blue Details keeps the blue chart's {sym} with the other chart active ({shown})",
          sym in shown and "active-pane" in page.locator("#chart-area").get_attribute("class"))
    shot("10-links")
else:
    log("skip: the watchlist has too few rows")
# ---------- the status bar (phase 5) ----------

bar = page.locator("#statusbar")
box = bar.bounding_box()
height = page.evaluate("innerHeight")
check(f"the status bar runs along the foot ({box and round(box['height'])}px)",
      bool(box) and abs(box["y"] + box["height"] - height) < 1 and box["height"] <= 26)
page.wait_for_timeout(1500)
clock, sess = page.locator("#sb-clock").inner_text(), page.locator("#sb-session").inner_text()
check(f"clock and session: {clock} | {sess}", clock.endswith("ET") and any(
    word in sess for word in ("Open", "Closed", "Pre-market", "After hours")))
live, data = page.locator("#sb-live").inner_text(), page.locator("#sb-data").inner_text()
check(f"live feed and data: {live} | {data}", bool(live) and data.startswith(("Daily ", "No ")))
check("the lock moved into the bar and the avatar's live dot is gone",
      page.locator("#statusbar #ws-lock").count() == 1
      and not page.locator("#live-dot").is_visible())
page.locator("#sb-session").click()
page.wait_for_timeout(200)
pop = page.locator("#sb-pop")
check("the session opens this week's hours",
      pop.is_visible() and pop.locator(".sb-row").count() == 5)
page.keyboard.press("Escape")
page.wait_for_timeout(150)
check("Escape closes it", not pop.is_visible())
page.locator("#sb-data").click()
page.wait_for_timeout(200)
check("the data popover lists the sources", "Daily bars" in pop.inner_text())
shot("11-status-data")
page.locator("#sb-live").click()
page.wait_for_timeout(200)
check("the live popover replaces it", "Live prices" in pop.inner_text())
page.mouse.click(400, 300)
page.wait_for_timeout(150)
check("a click elsewhere closes it", not pop.is_visible())
page.locator("#sb-layout").click()
page.wait_for_timeout(250)
menu = page.locator("#layouts-menu")
mbox = menu.bounding_box()
check("the layout name opens the layouts menu above the bar",
      menu.is_visible() and mbox["y"] + mbox["height"] <= box["y"])
shot("12-status-layouts")
page.locator("#sb-layout").click()
page.wait_for_timeout(150)
check("and closes it again", not menu.is_visible())
page.locator("#statusbar #ws-lock").click()
page.wait_for_timeout(150)
locked = page.evaluate("document.body.classList.contains('ws-locked')")
page.locator("#statusbar #ws-lock").click()
page.wait_for_timeout(150)
check("the bar's lock locks and unlocks", locked and not page.evaluate(
    "document.body.classList.contains('ws-locked')"))
page.locator("#sb-settings").click()
page.wait_for_timeout(300)
check("the gear opens Settings", page.locator("#cs").is_visible())
page.keyboard.press("Escape")
page.wait_for_timeout(200)
if page.locator('[data-mode="review"]').count():
    page.locator('[data-mode="review"]').click()
    page.wait_for_timeout(1200)
    check("Daily review has no status bar, and the scan's progress is back in the top bar",
          not bar.is_visible() and page.locator("#topbar #scan-status").count() == 1)
    page.locator('[data-mode="chart"]').click()
    page.wait_for_timeout(1200)
    check("back in Chart mode it returns", bar.is_visible()
          and page.locator("#statusbar #scan-status").count() == 1)
shot("5-end")
page.evaluate(TURN_OFF)
page.reload()
page.wait_for_timeout(2500)
check("with the workspace off there's no status bar", not page.locator("#statusbar").is_visible())

