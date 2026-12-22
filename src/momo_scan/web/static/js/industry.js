import { $, api, escapeHtml, fmtPct, store, ticker, toast } from "./util.js";
import { actions, state } from "./state.js";
import { FLAG_SVG, flagCell, toggleFlag } from "./watchlists.js";
import { bindColumns, gripHtml, moved } from "./columns.js";
import { columnItems, openMenu, wantsMenu } from "./contextmenu.js";
import { pickOption } from "./picker.js";
import { COLUMNS, liveRow } from "./screener.js";
import { compareValues } from "./heldorder.js";
import {
  buzzLabel, buzzSession, flashCell, onLiveBuzz, onLiveQuotes, onSessionChange, watchBuzz, watchLive,
} from "./live.js";

// Industry group list: a floating window (or a Panels panel) with two views. The overview lists
// every industry with its median returns, breadth and RS rank (from /api/industries); an industry
// lists its stocks (an industry link in Details opens one straight away). The title switches
// industry; ‹ Industries goes back. Columns work like the screener's (sort, resize, reorder,
// choose); each view remembers its own layout and sort, and the window its place.
const DEFAULT_SHOWN = ["price", "chg", "adr", "dvol", "m1"];
const FLAG_WIDTH = 24;
const SYMBOL_WIDTH = 66;
const NAME_WIDTH = 160;
// The industry name itself (the same on every row) isn't offered; neither are the live columns
// (Ext, Buzz...) to accounts without live prices.
const OFFERED = Object.keys(COLUMNS).filter((key) => key !== "industry");
const live = () => Boolean(state.me && state.me.live);

const sign = (v) => (v == null ? "flat" : v > 0.04 ? "up" : v < -0.04 ? "down" : "flat");
const move = (row, key) => (row[key] == null ? "—" : `<span class="${sign(row[key])}">${fmtPct(row[key], 1)}</span>`);
const share = (row, key) => (row[key] == null ? "—" : `${row[key]}%`);
// The overview's columns, after the industry name. Medians are of the industry's stocks that
// trade $10M+ a day; # is those over all its stocks.
const INDUSTRY_COLUMNS = {
  rs: { label: "RS", width: 40, title: "Rank among industries, 1–99: the 1M, 3M and 6M medians, weighted to 3M",
    html: (row) => (row.rs == null ? "—" : String(row.rs)) },
  rs_chg: { label: "Δ 1W", width: 46, title: "How far the RS rank moved in five sessions",
    html: (row) => (row.rs_chg == null ? "—" : `<span class="${sign(row.rs_chg)}">${row.rs_chg > 0 ? "+" : ""}${row.rs_chg}</span>`) },
  members: { label: "#", width: 50, title: "Stocks counted ($10M+ a day) / all stocks in the industry",
    html: (row) => `${row.members}<small class="muted">/${row.count}</small>` },
  d1: { label: "1D", width: 52, html: move },
  w1: { label: "1W", width: 52, html: move },
  m1: { label: "1M", width: 56, html: move },
  m3: { label: "3M", width: 58, html: move },
  m6: { label: "6M", width: 60, html: move },
  above50: { label: "> 50d", width: 48, title: "Share of its stocks above the 50-day average", html: share },
  above20: { label: "> 20d", width: 48, title: "Share of its stocks above the 20-day average", html: share },
  above200: { label: "> 200d", width: 54, title: "Share of its stocks above the 200-day average", html: share },
  near_high: { label: "Near high", width: 64, title: "Share of its stocks within 5% of their 52-week high", html: share },
  from_open: { label: "From open", width: 68, title: "Median change since today's open", html: move },
};
const INDUSTRY_SHOWN = ["rs", "rs_chg", "members", "d1", "w1", "m1", "m3", "m6", "above50"];

const VIEWS = {
  stocks: {
    columns: COLUMNS, defaults: DEFAULT_SHOWN, layoutKey: "industryColumns", sortKey: "industrySort",
    sort: { key: "dvol", dir: "desc" },
    offered: (key) => OFFERED.includes(key) && (live() || !COLUMNS[key].unsorted),
  },
  industries: {
    columns: INDUSTRY_COLUMNS, defaults: INDUSTRY_SHOWN, layoutKey: "industryOverviewColumns",
    sortKey: "industryOverviewSort", sort: { key: "rs", dir: "desc" },
    offered: (key) => key in INDUSTRY_COLUMNS,
  },
};
for (const view of Object.values(VIEWS)) {
  view.layout = store.get(view.layoutKey, {}); // { order, hidden, widths }
  view.sort = store.get(view.sortKey, view.sort);
}

let industry = null; // the industry listed, or null for the overview
let rows = [];
let drawn = []; // the symbols as drawn, top to bottom: what the keys step through
let overview = null; // the last /api/industries
let token = 0;
let activeSymbol = null;
let cursor = null; // the overview's highlighted industry
let place = store.get("industryWindow", null);
let embedded = false; // in a Panels workspace panel, which places it

const V = () => VIEWS[industry == null ? "industries" : "stocks"];
const atOverview = () => industry == null;
const lead = () => (atOverview() ? "name" : "symbol");
const keys = () => Object.keys(V().columns).filter(V().offered);
const order = () => {
  const saved = (V().layout.order || []).filter(V().offered);
  return [...saved, ...keys().filter((key) => !saved.includes(key))];
};
// A saved layout hides what it hasn't met: the live columns came after the first layouts.
const known = () => V().layout.known || keys().filter((key) => !V().columns[key].unsorted);
const hidden = () => (V().layout.hidden
  ? [...V().layout.hidden, ...keys().filter((key) => !known().includes(key))]
  : keys().filter((key) => !V().defaults.includes(key)));
const shown = () => order().filter((key) => !hidden().includes(key));
const widthOf = (key) => (V().layout.widths && V().layout.widths[key]) || (key === "name" ? NAME_WIDTH : V().columns[key].width);
const gridOf = () => (atOverview()
  ? `${widthOf("name")}px ${shown().map((key) => `${widthOf(key)}px`).join(" ")}`
  : `${FLAG_WIDTH}px ${SYMBOL_WIDTH}px ${shown().map((key) => `${widthOf(key)}px`).join(" ")}`);
const saveLayout = () => { V().layout.known = keys(); store.set(V().layoutKey, V().layout); };
const isText = (key) => key === "symbol" || key === "name" || Boolean(V().columns[key]?.text);
const labelOf = (key) => (key === "name" ? "Industry" : V().columns[key].label);

export const industryOpen = () => !$("industry").hidden;
// Hidden by a mode or tab change, it keeps its view; × and Esc put it back to the overview.
export const closeIndustry = ({ reset = false } = {}) => {
  if (reset) industry = null;
  $("industry").hidden = true;
  watchLive("industry", []);
  watchBuzz("industry", []);
};

function applyPlace() {
  const box = $("industry");
  if (embedded) return;
  if (!place) place = { w: 560, h: Math.round(innerHeight * 0.6), x: Math.max(8, innerWidth - 1140), y: 90 };
  const [w, h] = [Math.min(place.w, innerWidth - 16), Math.min(place.h, innerHeight - 56)];
  place = { w, h, x: Math.max(0, Math.min(place.x, innerWidth - 120)), y: Math.max(44, Math.min(place.y, innerHeight - 60)) };
  Object.assign(box.style, { left: `${place.x}px`, top: `${place.y}px`, width: `${w}px`, height: `${h}px` });
}

function sorted() {
  const { key, dir } = V().sort;
  const value = (row) => (key === "symbol" ? ticker(row.symbol) : row[key]);
  return [...(atOverview() ? overview?.industries || [] : rows)].sort((a, b) => compareValues(value(a), value(b), dir));
}

function renderHeader() {
  const { sort, columns } = V();
  const arrow = (key) => (sort.key === key ? `<i class="sort-arrow">${sort.dir === "asc" ? "▲" : "▼"}</i>` : "");
  const first = atOverview()
    ? `<span data-sort="name" data-col="name" class="l${sort.key === "name" ? " sorted" : ""}">Industry${arrow("name")}${gripHtml(false)}</span>`
    : `<span class="fl" title="Flag: click a row's flag to mark it">${FLAG_SVG}</span>` +
      `<span data-sort="symbol" class="${sort.key === "symbol" ? "sorted" : ""}">Symbol${arrow("symbol")}</span>`;
  $("in-cols").innerHTML = first +
    shown().map((key) => {
      const col = columns[key];
      const label = key === "buzz" ? buzzLabel({ session: buzzSession() }) : col.label;
      return `<span data-sort="${key}" data-col="${key}" draggable="true" class="${col.text ? "l" : ""}${sort.key === key ? " sorted" : ""}"${col.title ? ` title="${escapeHtml(col.title)}"` : ""}>${label}${arrow(key)}${gripHtml(false)}</span>`;
    }).join("");
  $("industry").style.setProperty("--sc-grid", gridOf());
  $("industry").classList.toggle("overview", atOverview());
}

function lineHtml(row) {
  const mark = row.symbol === activeSymbol ? " active" : "";
  return `<div class="sc-row sc-line${mark}" data-symbol="${escapeHtml(row.symbol)}" title="${escapeHtml(row.name)}">` +
    flagCell(row.symbol) + `<span class="sym">${escapeHtml(ticker(row.symbol))}</span>` +
    shown().map((key) => `<span class="${COLUMNS[key].text ? "l" : ""}"${COLUMNS[key].live ? ` data-live="${key}"` : ""}>${COLUMNS[key].html(row, key)}</span>`).join("") + `</div>`;
}

function industryHtml(row) {
  return `<div class="sc-row sc-line${row.name === cursor ? " active" : ""}" data-industry="${escapeHtml(row.name)}">` +
    `<span class="l in-nm" title="${escapeHtml(row.name)}">${escapeHtml(row.name)}</span>` +
    shown().map((key) => `<span>${INDUSTRY_COLUMNS[key].html(row, key)}</span>`).join("") + `</div>`;
}

function renderBody() {
  if (atOverview()) {
    $("in-body").innerHTML = overview
      ? sorted().map(industryHtml).join("") || `<div class="sc-empty">No industries.</div>`
      : `<div class="sc-empty">Loading…</div>`;
  } else {
    const lines = sorted();
    drawn = lines.map((row) => row.symbol);
    $("in-body").innerHTML = lines.length ? lines.map(lineHtml).join("") : `<div class="sc-empty">No stocks found.</div>`;
  }
  watchShown();
}

// ---------- live prices ----------
// Rows in view (and a screenful either side) are watched, so a long group doesn't crowd out
// the chart and watchlists. Sorting stays on the last close until the list is next drawn.
const SPARE_ROWS = 30;
let watchFrame = 0;

function watchShown() {
  if (!industryOpen()) return;
  if (atOverview()) {
    watchLive("industry", []);
    watchBuzz("industry", []);
    return;
  }
  const scroller = $("in-scroll");
  const lines = [...$("in-body").querySelectorAll(".sc-line")];
  const height = lines[0] ? lines[0].offsetHeight || 22 : 22;
  const first = Math.max(0, Math.floor(scroller.scrollTop / height) - SPARE_ROWS);
  const last = Math.ceil((scroller.scrollTop + scroller.clientHeight) / height) + SPARE_ROWS;
  const symbols = lines.slice(first, last).map((line) => line.dataset.symbol);
  watchLive("industry", symbols);
  watchBuzz("industry", shown().some((key) => key === "buzz" || key === "ext_vol") ? symbols : []);
}

const lineMap = () => new Map([...$("in-body").querySelectorAll(".sc-line")].map((line) => [ticker(line.dataset.symbol), line]));

onLiveQuotes((quotes) => {
  if (!industryOpen() || atOverview() || !rows.length) return;
  const lines = lineMap();
  rows.forEach((row, i) => {
    const quote = quotes.get(ticker(row.symbol));
    if (!quote || quote.day < row.date) return;
    const next = liveRow(row, quote);
    const direction = Math.sign(next.price - row.price);
    rows[i] = next;
    const line = lines.get(ticker(row.symbol));
    for (const cell of line ? line.querySelectorAll("[data-live]") : []) {
      const key = cell.dataset.live;
      flashCell(cell, COLUMNS[key].html(next, key), COLUMNS[key].price ? direction : 0);
    }
  });
});

onLiveBuzz((updates) => {
  if (!industryOpen() || atOverview() || !rows.length) return;
  const lines = lineMap();
  rows.forEach((row, i) => {
    const buzz = updates.get(ticker(row.symbol));
    if (!buzz) return;
    rows[i] = { ...row, buzz, ext_vol: row.quote ? liveRow(row, row.quote).ext_vol : row.ext_vol };
    const line = lines.get(ticker(row.symbol));
    for (const cell of line ? line.querySelectorAll('[data-live="buzz"], [data-live="ext_vol"]') : []) {
      flashCell(cell, COLUMNS[cell.dataset.live].html(rows[i], cell.dataset.live));
    }
  });
});

// The session changed: the Buzz header follows it, and Ext columns fill or empty.
onSessionChange(() => {
  if (!industryOpen() || atOverview()) return;
  rows = rows.map((row) => (row.quote ? liveRow(row, row.quote) : row));
  renderHeader();
  renderBody();
});

// The chart the list follows: its panel's link colour's, else the one given (the active).
const followed = (symbol) => actions.chartSymbolFor?.($("industry")) ?? symbol;

// Mark the chart's own stock so you can see where it stands in its group.
export function markIndustrySymbol(symbol) {
  activeSymbol = followed(symbol) || null;
  if (!industryOpen() || atOverview()) return;
  for (const line of $("in-body").querySelectorAll(".sc-line")) {
    const hit = ticker(line.dataset.symbol) === ticker(activeSymbol || "");
    line.classList.toggle("active", hit);
    if (hit) line.scrollIntoView({ block: "nearest" });
  }
}

// Walk the rows as drawn (live prices may have moved on) from the symbol on the chart (Space, ↑↓). False when the
// chart isn't on one of its stocks, so the screener or watchlist keeps its own stepping.
export function stepIndustry(delta, current) {
  if (!industryOpen() || atOverview() || !rows.length) return false;
  const at = drawn.findIndex((symbol) => ticker(symbol) === ticker(followed(current) || ""));
  if (at < 0) return false;
  const next = at + delta;
  if (next < 0 || next >= drawn.length) {
    toast(next < 0 ? "Top of the list" : "End of the list");
    return true;
  }
  actions.openSymbol(drawn[next], { from: $("industry") });
  return true;
}

// Symbols a few steps ahead of (and one behind) the chart, for prefetching.
export function industryNeighbors(current, offsets) {
  if (!industryOpen() || atOverview() || !rows.length) return [];
  const at = drawn.findIndex((symbol) => ticker(symbol) === ticker(current || ""));
  return at < 0 ? [] : offsets.map((offset) => drawn[at + offset]).filter(Boolean);
}

export const industryName = () => industry;

// In the Panels workspace the industry list lives in a panel, which moves and sizes it.
export function embedIndustry() {
  embedded = true;
  ["left", "top", "width", "height"].forEach((prop) => $("industry").style.removeProperty(prop));
}

// The window opening on its own (the rail, the panels menu, a page load): where it was, or the
// overview.
export function showIndustry() {
  if (industry != null) return openIndustry(industry, activeSymbol);
  return openOverview();
}

// Show the window (fading in if it was closed) with the title of what it lists.
function reveal(title) {
  const box = $("industry");
  const fresh = box.hidden;
  box.hidden = false;
  applyPlace();
  if (fresh) {
    box.classList.remove("in");
    void box.offsetWidth;
    box.classList.add("in");
  }
  $("in-name").textContent = title;
  $("in-back").hidden = atOverview();
  $("in-colmenu").hidden = true;
}

const countText = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function showOverviewData() {
  $("in-count").textContent = overview ? countText(overview.industries.length, "industry", "industries") : "";
  $("in-foot").textContent = overview ? `Medians of stocks trading $10M+ a day · through ${overview.as_of}` : "";
  renderBody();
  $("in-body").querySelector(".sc-line.active")?.scrollIntoView({ block: "nearest" });
}

// The overview: every industry, last copy at once, refreshed behind it.
export async function openOverview() {
  if (industry != null) cursor = industry;
  industry = null;
  const mine = ++token;
  rows = [];
  reveal("Industries");
  renderHeader();
  showOverviewData();
  try {
    const result = await api("/api/industries");
    if (mine !== token) return;
    overview = result;
    showOverviewData();
  } catch (error) {
    if (mine === token && !overview) $("in-body").innerHTML = `<div class="sc-empty">Couldn't load: ${escapeHtml(error.message)}</div>`;
  }
}

export async function openIndustry(name, symbol) {
  industry = name;
  activeSymbol = symbol || null;
  const mine = ++token;
  reveal(name);
  $("in-count").textContent = "";
  $("in-foot").textContent = "";
  rows = [];
  renderHeader();
  $("in-body").innerHTML = `<div class="sc-empty">Loading…</div>`;
  try {
    const result = await api(`/api/industry?name=${encodeURIComponent(name)}`);
    if (mine !== token) return;
    rows = result.rows;
    $("in-count").textContent = countText(rows.length, "stock", "stocks");
    $("in-foot").textContent = `Through ${result.as_of}`;
    renderBody();
    markIndustrySymbol(symbol);
    $("in-body").querySelector(".sc-line.active")?.scrollIntoView({ block: "nearest" });
  } catch (error) {
    if (mine === token) $("in-body").innerHTML = `<div class="sc-empty">Couldn't load: ${escapeHtml(error.message)}</div>`;
  }
}

// The title: every industry by name, with its RS rank, and the overview first.
async function pickIndustry() {
  if (!overview) {
    try { overview = await api("/api/industries"); } catch { /* the overview item still works */ }
  }
  const names = [...(overview?.industries || [])].sort((a, b) => a.name.localeCompare(b.name));
  const chosen = await pickOption($("in-title"), {
    search: true, placeholder: "Search industries…", current: industry ?? "",
    groups: [
      { items: [{ value: "", label: "All industries" }] },
      { label: "Industries", items: names.map((row) => ({ value: row.name, label: row.name, hint: row.rs == null ? "" : `RS ${row.rs}` })) },
    ],
  });
  if (chosen == null) return;
  if (chosen === "") openOverview();
  else openIndustry(chosen, activeSymbol);
}

// ↑ ↓ move the overview's highlight, Enter opens it.
function stepCursor(delta) {
  const list = sorted();
  if (!list.length) return;
  const at = list.findIndex((row) => row.name === cursor);
  cursor = list[at < 0 ? (delta > 0 ? 0 : list.length - 1) : Math.max(0, Math.min(list.length - 1, at + delta))].name;
  for (const line of $("in-body").querySelectorAll(".sc-line")) {
    const hit = line.dataset.industry === cursor;
    line.classList.toggle("active", hit);
    if (hit) line.scrollIntoView({ block: "nearest" });
  }
}

function toggleColumn(key) {
  const off = new Set(hidden());
  if (off.has(key)) off.delete(key);
  else off.add(key);
  V().layout.hidden = [...off];
  saveLayout();
  renderHeader();
  renderBody();
}

function setSort(next) {
  V().sort = next;
  store.set(V().sortKey, next);
  renderHeader();
  renderBody();
}

function resetLayout() {
  V().layout = {};
  saveLayout();
}

function bindWindow() {
  const box = $("industry");
  const remember = () => {
    const rect = box.getBoundingClientRect();
    place = { x: Math.round(rect.left), y: Math.round(rect.top), w: Math.round(rect.width), h: Math.round(rect.height) };
    store.set("industryWindow", place);
  };
  const head = $("in-drag");
  head.addEventListener("pointerdown", (event) => {
    if (event.button || embedded || event.target.closest("button")) return;
    const start = { x: event.clientX - box.offsetLeft, y: event.clientY - box.offsetTop };
    head.setPointerCapture(event.pointerId);
    head.classList.add("moving");
    const drag = (e) => {
      box.style.left = `${Math.max(0, Math.min(e.clientX - start.x, innerWidth - 120))}px`;
      box.style.top = `${Math.max(44, Math.min(e.clientY - start.y, innerHeight - 60))}px`;
    };
    const stop = () => {
      head.removeEventListener("pointermove", drag);
      head.removeEventListener("pointerup", stop);
      head.removeEventListener("pointercancel", stop);
      head.classList.remove("moving");
      remember();
    };
    head.addEventListener("pointermove", drag);
    head.addEventListener("pointerup", stop);
    head.addEventListener("lostpointercapture", stop, { once: true }); // a missed pointerup
    head.addEventListener("pointercancel", stop);
  });
  let settle = 0;
  new ResizeObserver(() => {
    if (box.hidden || embedded) return;
    clearTimeout(settle);
    settle = setTimeout(remember, 250);
  }).observe(box);
  addEventListener("resize", () => { if (!box.hidden && place) applyPlace(); });
}

export function bindIndustry() {
  bindWindow();
  $("in-close").addEventListener("click", () => closeIndustry({ reset: true }));
  // The button hides as the overview shows: keep the focus in the list, for ↑ ↓ and Enter.
  $("in-back").addEventListener("click", () => { openOverview(); $("industry").focus({ preventScroll: true }); });
  $("in-title").addEventListener("click", pickIndustry);
  $("in-cols-button").addEventListener("click", () => {
    const menu = $("in-colmenu");
    menu.innerHTML = order().map((key) =>
      `<label><input type="checkbox" data-col="${key}"${hidden().includes(key) ? "" : " checked"}> ${labelOf(key)}</label>`).join("") +
      `<label><button type="button" class="mini" data-reset>Reset columns and sort</button></label>`;
    menu.hidden = !menu.hidden;
  });
  $("in-colmenu").addEventListener("change", (event) => {
    if (event.target.dataset.col) toggleColumn(event.target.dataset.col);
  });
  $("in-colmenu").addEventListener("click", (event) => {
    if (!event.target.closest("[data-reset]")) return;
    resetLayout();
    $("in-colmenu").hidden = true;
    setSort(atOverview() ? { key: "rs", dir: "desc" } : { key: "dvol", dir: "desc" });
  });
  document.addEventListener("pointerdown", (event) => {
    if (!event.target.closest("#in-colmenu, #in-cols-button")) $("in-colmenu").hidden = true;
  });
  // Click a header: descending first for numbers (A–Z for text), then flipped.
  $("in-cols").addEventListener("click", (event) => {
    const head = event.target.closest("[data-sort]");
    if (!head) return;
    const key = head.dataset.sort;
    const { sort } = V();
    setSort({ key, dir: sort.key === key ? (sort.dir === "desc" ? "asc" : "desc") : isText(key) ? "asc" : "desc" });
  });
  $("in-cols").addEventListener("contextmenu", (event) => {
    const head = event.target.closest("[data-col]");
    if (!head || !wantsMenu(event)) return;
    const key = head.dataset.col;
    const [up, down] = isText(key) ? ["A–Z", "Z–A"] : ["Low–high", "High–low"];
    const { sort, layout } = V();
    openMenu(event, columnItems({
      label: labelOf(key),
      sorts: [["asc", up], ["desc", down]].map(([dir, label]) => ({
        label: `Sort ${label}`, checked: sort.key === key && sort.dir === dir, run: () => setSort({ key, dir }),
      })),
      hide: key !== "name" && (() => toggleColumn(key)),
      resetWidth: layout.widths?.[key] && (() => { delete layout.widths[key]; saveLayout(); $("industry").style.setProperty("--sc-grid", gridOf()); }),
      columns: order().map((each) => ({ label: labelOf(each), checked: !hidden().includes(each), run: () => toggleColumn(each) })),
      reset: () => { resetLayout(); renderHeader(); renderBody(); },
    }));
  });
  bindColumns($("in-cols"), {
    width: widthOf,
    setWidth(key, px, final) {
      const view = V();
      view.layout.widths = { ...view.layout.widths, [key]: px };
      if (px == null) delete view.layout.widths[key];
      $("industry").style.setProperty("--sc-grid", gridOf());
      if (final) saveLayout();
    },
    move(key, target) {
      if (key === "name" || target === "name") return;
      V().layout.order = moved(order(), key, target);
      saveLayout();
      renderHeader();
      renderBody();
    },
  });
  $("in-body").addEventListener("click", (event) => {
    const flag = event.target.closest("[data-flag]");
    if (flag) return toggleFlag(flag.dataset.flag);
    const line = event.target.closest(".sc-line");
    if (line?.dataset.industry) openIndustry(line.dataset.industry, activeSymbol);
    else if (line) actions.openSymbol(line.dataset.symbol, { from: $("industry") });
  });
  $("in-scroll").addEventListener("scroll", () => {
    if (!watchFrame) watchFrame = requestAnimationFrame(() => { watchFrame = 0; watchShown(); });
  }, { passive: true });
  $("industry").addEventListener("keydown", (event) => {
    if (event.key === "Escape") return closeIndustry({ reset: true });
    if (!atOverview() || event.altKey || event.metaKey || event.ctrlKey) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step) stepCursor(step);
    else if (event.key === "Enter" && cursor) openIndustry(cursor, activeSymbol);
    else return;
    event.preventDefault();
    event.stopPropagation(); // the chart's ↑ ↓ step its own lists
  });
}
