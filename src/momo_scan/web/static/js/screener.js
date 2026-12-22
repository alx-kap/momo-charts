import { FUNDAMENTAL_KEYS, FUNDAMENTAL_LABELS, fundamentalText } from "./fundamental-columns.js";
import { $, api, escapeHtml, fmtBig, fmtPct, store, ticker, toast } from "./util.js";
import { savedDoc } from "./saved.js";
import { actions } from "./state.js";
import { FLAG_SVG, flagCell, toggleFlag } from "./watchlists.js";
import { bindColumns, gripHtml, moved } from "./columns.js";
import { bindReorder } from "./reorder.js";
import { columnItems, openMenu, wantsMenu } from "./contextmenu.js";
import { pickOption } from "./picker.js";
import { confirmDialog, promptDialog } from "./dialog.js";
import {
  buzzLabel, buzzSession, buzzText, buzzTitle, extendedQuote, extendedVolume, flashCell,
  onLiveBuzz, onLiveQuotes, onSessionChange, sessionDone, watchBuzz, watchLive,
} from "./live.js";
import { warmSymbol } from "./feed.js";

// Screener: filters every stock on today's readings, TC2000-style, and lists the matches like a
// watchlist: sort, resize, reorder and choose columns. Nothing is reviewed or kept except the
// filter sets you save, and each screener's filters, place and columns. The original is the
// #screener window (or the first Screener panel); the Panels workspace can add copies.
const STARTERS = [
  { name: "Tight above rising averages", rules: [
    { field: "stack", value: true }, { field: "range5", op: "<=", value: 1.5 },
    { field: "adr", op: ">=", value: 4 }, { field: "dvol", op: ">=", value: 20 }] },
  { name: "Breaking out on volume", rules: [
    { field: "new_high", value: true }, { field: "rvol", op: ">=", value: 1.5 },
    { field: "dvol", op: ">=", value: 20 }] },
  { name: "Pullback to the 20-day", rules: [
    { field: "m3", op: ">=", value: 30 }, { field: "d20", op: "<=", value: 2 },
    { field: "d20", op: ">=", value: -3 }, { field: "d50", op: ">=", value: 0 },
    { field: "dvol", op: ">=", value: 20 }] },
  { name: "Liquid movers ($50M, 5% ADR)", rules: [
    { field: "dvol", op: ">=", value: 50 }, { field: "adr", op: ">=", value: 5 }] },
  { name: "1/3/6-month gainers (top 10%)", rules: [
    { field: "m1_rank", op: ">=", value: 90, any: true }, { field: "m3_rank", op: ">=", value: 90, any: true },
    { field: "m6_rank", op: ">=", value: 90, any: true }, { field: "dvol", op: ">=", value: 60 },
    { field: "adr", op: ">=", value: 2.5 }] },
  { name: "Relentless (riding the 10/20/50)", rules: [
    { field: "stack", value: true }, { field: "run50", op: ">=", value: 40 },
    { field: "held20", op: ">=", value: 75 }, { field: "m6", op: ">=", value: 30 },
    { field: "adr", op: ">=", value: 3 }, { field: "dvol", op: ">=", value: 8 },
    { field: "price", op: ">=", value: 5 }] },
  { name: "Growth leaders", rules: [
    { field: "eps_yoy_pct", op: ">=", value: 25 },
    { field: "revenue_yoy_pct", op: ">=", value: 20 },
    { field: "eps_acceleration", value: true },
    { field: "dvol", op: ">=", value: 10 }, { field: "d50", op: ">=", value: 0 }] },
];

const FILTER_SVG = `<svg class="sc-ico" viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" d="M2 3h12l-4.5 5.5V13l-3 1.5V8.5z"/></svg>`;

const sign = (v) => (v == null ? "flat" : v > 0.04 ? "up" : v < -0.04 ? "down" : "flat");
const text = (key) => (row) => escapeHtml(row[key] ?? "—");
const move = (digits = 1) => (row, key) => (row[key] == null ? "—" : `<span class="${sign(row[key])}">${fmtPct(row[key], digits)}</span>`);
const millions = (v) => (v >= 1000 ? `$${(v / 1000).toFixed(1)}B` : `$${v.toFixed(v < 10 ? 1 : 0)}M`);
const level = (row, key) => (row[key] == null ? "—" : `${row[key] > 0 ? "+" : ""}${row[key].toFixed(1)}%`);

// Columns after Symbol; all of them are in each row the server sends. `live`: updated as
// prices come in (`price`: flashes green or red with the move, the rest flash bold).
export const COLUMNS = {
  price: { label: "Price", width: 62, live: true, price: true, html: (row) => row.price.toFixed(2) },
  chg: { label: "1D", width: 56, live: true, html: move() },
  gap: { label: "Gap", width: 56, live: true, html: move() },
  w1: { label: "1W", width: 58, html: move() },
  m1: { label: "1M", width: 60, html: move() },
  m3: { label: "3M", width: 62, html: move() },
  m6: { label: "6M", width: 62, html: move() },
  adr: { label: "ADR", width: 48, html: (row) => (row.adr == null ? "—" : `${row.adr.toFixed(1)}%`) },
  dvol: { label: "$ Vol", width: 58, html: (row) => millions(row.dvol) },
  dvol1: { label: "$ Vol 1D", width: 64, live: true, html: (row) => (row.dvol1 == null ? "—" : millions(row.dvol1)) },
  vol: { label: "Vol 1D", width: 60, live: true, html: (row) => (row.vol == null ? "—" : fmtBig(row.vol)) },
  rvol: { label: "RVol", width: 50, live: true, title: "Volume vs the 50-day average; during the session, vs the share of an average day traded by now", html: (row) => (row.rvol == null ? "—" : `${row.rvol.toFixed(1)}×`) },
  // Live only, for the rows in view: the whole market can't be sorted on them (`unsorted`).
  ext: { label: "Ext", width: 60, live: true, price: true, unsorted: true, title: "Pre- or post-market price", html: (row) => (row.ext == null ? "—" : row.ext.toFixed(2)) },
  ext_pct: { label: "Ext%", width: 56, live: true, unsorted: true, title: "Pre- or post-market move from the regular session's last price", html: move() },
  ext_vol: { label: "Ext Vol", width: 60, live: true, unsorted: true, title: "Pre- or post-market volume so far", html: (row) => (row.ext_vol == null ? "—" : fmtBig(row.ext_vol)) },
  buzz: { label: "Buzz", width: 62, live: true, unsorted: true, title: buzzTitle, html: (row) => (row.buzz == null ? "—" : `<span class="${row.buzz.pct >= 0 ? "up" : "down"}">${buzzText(row.buzz)}</span>`) },
  from_high: { label: "Off high", width: 66, html: (row) => (row.from_high < 0.05 ? "0%" : `−${row.from_high.toFixed(1)}%`) },
  from_low: { label: "Off low", width: 62, html: level },
  d10: { label: "vs 10d", width: 58, html: level },
  d20: { label: "vs 20d", width: 58, html: level },
  d50: { label: "vs 50d", width: 58, html: level },
  d200: { label: "vs 200d", width: 64, html: level },
  run50: { label: "50d run", width: 62, title: "Sessions in a row closing above the 50-day average", html: (row) => (row.run50 == null ? "—" : `${row.run50}d`) },
  held20: { label: "Held 20d", width: 66, title: "Share of the last 63 closes above the 20-day average", html: (row) => (row.held20 == null ? "—" : `${row.held20}%`) },
  range5: { label: "5d range", width: 66, html: (row) => (row.range5 == null ? "—" : `${row.range5.toFixed(1)} ADR`) },
  range1: { label: "Day range", width: 70, title: "The last session's high to low: the risk of buying over the high with a stop under the low", html: (row) => (row.range1 == null ? "—" : `${row.range1.toFixed(1)} ADR`) },
  rs_high: { label: "RS off high", width: 74, title: "The RS line (close over SPY's) below its high of the last 3 months; 0% at a new high", html: (row) => (row.rs_high == null ? "—" : row.rs_high < 0.05 ? "0%" : `−${row.rs_high.toFixed(1)}%`) },
  group50: { label: "Ind >50d", width: 66, title: "Share of the industry's liquid stocks above their 50-day average", html: (row) => (row.group50 == null ? "—" : `${row.group50}%`) },
  theme50: { label: "Theme >50d", width: 76, title: "Share of the stock's strongest theme above their 50-day average", html: (row) => (row.theme50 == null ? "—" : `${row.theme50}%`) },
  name: { label: "Name", width: 170, text: true, html: text("name") },
  sector: { label: "Sector", width: 130, text: true, html: text("sector") },
  industry: { label: "Industry", width: 170, text: true, html: text("industry") },
};
FUNDAMENTAL_KEYS.forEach((key, i) => {
  COLUMNS[key] = { label: FUNDAMENTAL_LABELS[i], width: 70, html: fundamentalText };
});
const FLAG_WIDTH = 24;
const SYMBOL_WIDTH = 66;
const DEFAULT_SHOWN = ["price", "chg", "w1", "m1", "m3", "adr", "dvol", "dvol1", "rvol", "from_high", "industry"];

// What a screener keeps (its prefs): the filters, sort, pinned column, columns, the ETFs and Live
// switches, whether the filters are folded away, and the scan it loaded. The original (the
// screener window, or the Panels workspace's first Screener panel) keeps them per browser, as
// it always has; a copy keeps its own in its panel. Saved scans are the account's, shared.
const STORE_KEYS = {
  rules: "screenRules", sort: "screenSort", etfs: "screenEtfs", live: "screenLive", pin: "screenPin",
  layout: "screenColumns", filtersHidden: "screenFiltersHidden",
};
const DEFAULTS = () => ({
  rules: structuredClone(STARTERS[0].rules), sort: { key: "m1", dir: "desc" }, etfs: false, live: false, pin: null,
  layout: {}, filtersHidden: false, loadedName: null, loadedStarter: null,
});

function storedPrefs() {
  const prefs = DEFAULTS();
  for (const [key, name] of Object.entries(STORE_KEYS)) prefs[key] = store.get(name, prefs[key]);
  prefs.live = Boolean(prefs.live);
  return prefs;
}

let fields = [];
let sectors = [];
const doc = savedDoc("screens", {
  label: "scans",
  // The browser used to keep the bare list.
  normalise: (value) => (Array.isArray(value) ? { screens: value } : { screens: [], ...value }),
  item: (_, mine) => mine,
  changed: () => { for (const screen of screens) screen.renderPresets(); },
});
const saved = doc.value.screens; // changed in place, by this window and by others' saves
let serial = 0;
const screens = new Set();
let original = null;
let current = null; // the screener last used: the arrow keys walk its matches first

const fieldOf = (key) => fields.find((f) => f.key === key);

// How the filter picker groups the fields, in order; a field the server adds that isn't here
// lands under Other.
const FIELD_GROUPS = [
  ["Price and volume", ["price", "chg", "gap", "adr", "dvol", "dvol1", "vol", "rvol"]],
  ["Performance", ["w1", "m1", "m3", "m6", "m1_rank", "m3_rank", "m6_rank"]],
  ["Trend and averages", ["stack", "d10", "d20", "d50", "d200", "run50", "held20", "range5", "range1", "rs_high", "new_high", "from_high", "from_low"]],
  ["Fundamentals", ["earnings_days", "eps_yoy_pct", "revenue_yoy_pct", "eps_annual_yoy_pct", "net_margin_pct", "eps_acceleration"]],
  ["Sector and theme", ["sector", "industry", "theme", "group50", "theme50"]],
];
const fieldGroups = () => {
  const groups = FIELD_GROUPS.map(([label, keys]) => ({ label, items: keys.map(fieldOf).filter(Boolean).map((f) => ({ value: f.key, label: f.label })) }));
  const known = new Set(FIELD_GROUPS.flatMap(([, keys]) => keys));
  const other = fields.filter((f) => !known.has(f.key)).map((f) => ({ value: f.key, label: f.label }));
  return other.length ? [...groups, { label: "Other", items: other }] : groups;
};
const OPS = [{ value: ">=", label: "at least" }, { value: "<=", label: "at most" }];
const TEXT_OPS = [{ value: "has", label: "contains" }, { value: "not", label: "excludes" }];
const YES_NO = [{ value: "true", label: "yes" }, { value: "false", label: "no" }];
const pickButton = (part, value, label, extra = "") =>
  `<button type="button" class="pick ${extra}" data-part="${part}" data-value="${escapeHtml(String(value))}"><span>${escapeHtml(label)}</span><i aria-hidden="true">▾</i></button>`;

const PIN_SVG = `<svg viewBox="0 0 16 16" width="9" height="9" aria-hidden="true"><path fill="currentColor" d="M10.5 1.5 14.5 5.5 13 6l-2.6 2.6.4 3.4-1.3 1.3L6.6 10.4 2.7 14.3 1.7 13.3 5.6 9.4 2.7 6.5 4 5.2l3.4.4L10 3z"/></svg>`;
const isText = (key) => key === "symbol" || Boolean(COLUMNS[key]?.text);

const blank = (key) => {
  const kind = fieldOf(key)?.kind || "number";
  return kind === "flag" ? { field: key, value: true } : kind === "text" ? { field: key, value: "" } : { field: key, op: ">=", value: 0 };
};

function saveScans() {
  doc.save();
  for (const screen of screens) screen.renderPresets();
}

// ---------- live prices ----------
// Only the rows in view (and a screenful either side) are watched, so a long result list
// doesn't crowd out the chart and watchlists. Filters still run on the last close. Every
// screener's rows in view go in one request.
const SPARE_ROWS = 30;

function watchAll() {
  const live = new Set();
  const buzz = new Set();
  for (const screen of screens) {
    const { symbols, buzzing } = screen.inView();
    symbols.forEach((symbol) => live.add(symbol));
    if (buzzing) symbols.forEach((symbol) => buzz.add(symbol));
  }
  watchLive("screener", [...live]);
  watchBuzz("screener", [...buzz]);
}

// A row from the last close, brought up to today's trading by a live quote.
export const buzzes = new Map(); // ticker -> Volume Buzz
export function liveRow(row, quote) {
  const base = quote.prev_close;
  const volume = quote.volume ?? row.vol;
  const ext = extendedQuote(quote);
  const buzz = buzzes.get(ticker(row.symbol));
  return {
    ...row, price: quote.last, quote,
    ext: ext ? ext.price : null, ext_pct: ext ? ext.pct : null, ext_vol: extendedVolume(quote, buzz),
    chg: base ? (quote.last / base - 1) * 100 : row.chg,
    gap: base && quote.open ? (quote.open / base - 1) * 100 : row.gap,
    vol: volume, dvol1: volume * quote.last / 1e6,
    rvol: row.avg_vol ? volume / (row.avg_vol * sessionDone(quote.day)) : row.rvol,
  };
}

onLiveBuzz((updates) => {
  for (const [symbol, buzz] of updates) buzzes.set(symbol, buzz);
  for (const screen of screens) screen.liveBuzz(updates);
});

// The session changed: the Buzz header follows it, and Ext columns fill or empty.
onSessionChange(() => { for (const screen of screens) screen.newSession(); });
onLiveQuotes((quotes) => { for (const screen of screens) screen.liveQuotes(quotes); });

// ---------- one screener ----------

// A screener in `root` (the #screener markup, or a copy of it): `prefs` and `keep()` as above,
// `isOpen()` whether it's on screen, `onClose()` for its ×.
function createScreener(root, { prefs: p, keep, isOpen, onClose }) {
  const part = (name) => root.querySelector(`.sx-${name}`);
  const el = Object.fromEntries(["drag", "count", "filters-toggle", "presets-button", "cols-button", "close", "colmenu", "presets",
    "rules", "add", "clear", "save", "live-label", "live", "etfs", "scroll", "cols", "body", "foot"].map((name) => [name, part(name)]));
  const listId = `sc-sectors-${++serial}`;
  const screen = { root };
  let rows = [];
  let rulesShown = false; // the filters are drawn once the fields are known
  let sweepTimer = 0;
  let activeSymbol = null; // the row last opened from the results: it keeps the highlight
  let chartSymbol = null; // outlined when it's another row of the results
  let timer = 0;
  let token = 0;
  let watchFrame = 0;
  if (!p.layout.fundamentals) {
    if (p.layout.hidden) p.layout.hidden.push(...FUNDAMENTAL_KEYS);
    p.layout.fundamentals = true;
  }

  const layout = () => p.layout;
  const order = () => {
    const keys = (layout().order || []).filter((key) => COLUMNS[key]);
    return [...keys, ...Object.keys(COLUMNS).filter((key) => !keys.includes(key))];
  };
  const hidden = () => layout().hidden || Object.keys(COLUMNS).filter((key) => !DEFAULT_SHOWN.includes(key));
  const shown = () => order().filter((key) => !hidden().includes(key));
  const widthOf = (key) => (layout().widths && layout().widths[key]) || (key === "symbol" ? SYMBOL_WIDTH : COLUMNS[key].width);
  const gridOf = () => `${FLAG_WIDTH}px ${widthOf("symbol")}px ${shown().map((key) => `${widthOf(key)}px`).join(" ")}`;
  const saveLayout = () => { layout().fundamentals = true; keep(); };

  function open() {
    root.classList.remove("in");
    void root.offsetWidth;
    root.classList.add("in");
    root.classList.toggle("no-filters", Boolean(p.filtersHidden));
    syncFiltersButton();
    renderPresets();
    renderHeader();
    run();
  }

  function close() {
    clearTimeout(sweepTimer);
    watchAll();
  }

  function ruleHtml(rule, index) {
    const kind = fieldOf(rule.field)?.kind || "number";
    let value;
    if (kind === "number") {
      value = pickButton("op", rule.op === "<=" ? "<=" : ">=", rule.op === "<=" ? "at most" : "at least") +
        `<input data-part="value" type="number" step="any" value="${rule.value ?? ""}">`;
    } else if (kind === "flag") {
      value = pickButton("value", rule.value ? "true" : "false", rule.value ? "yes" : "no");
    } else {
      const list = rule.field === "sector" ? `list="${listId}"` : "";
      value = pickButton("op", rule.op === "not" ? "not" : "has", rule.op === "not" ? "excludes" : "contains") + `<input data-part="value" type="text" ${list} value="${escapeHtml(rule.value ?? "")}" placeholder="${rule.field === "theme" ? "e.g. AI" : "type a name"}">`;
    }
    const join = `<button class="sc-join${rule.any ? " any" : ""}" data-part="any" title="and: every stock must pass this filter. or: a stock must pass at least one of the &quot;or&quot; filters.">${rule.any ? "or" : "and"}</button>`;
    return `<div class="sc-rule" data-index="${index}">${join}${pickButton("field", rule.field, fieldOf(rule.field)?.label || rule.field)}${value}<button class="icon" data-part="remove" title="Remove filter">×</button></div>`;
  }

  function renderRules() {
    // The "or" filters sit together in one box at the top, since a stock needs only one of them.
    const some = p.rules.map((rule, i) => (rule.any ? ruleHtml(rule, i) : "")).join("");
    const group = some && `<div class="sc-any"><div class="sc-any-label">Any one of</div>${some}</div>`;
    el.rules.innerHTML = group + p.rules.map((rule, i) => (rule.any ? "" : ruleHtml(rule, i))).join("") +
      `<datalist id="${listId}">${sectors.map((s) => `<option value="${escapeHtml(s)}">`).join("")}</datalist>`;
    syncFiltersButton();
  }

  function syncFiltersButton() {
    const off = root.classList.contains("no-filters");
    el["filters-toggle"].innerHTML = `${FILTER_SVG}<span class="sc-lbl">Filters ·</span> ${p.rules.length}`;
    el["filters-toggle"].classList.toggle("active", !off);
  }

  function renderPresets() {
    const loaded = saved.find((preset) => preset.name === p.loadedName)?.name || p.loadedStarter;
    el["presets-button"].querySelector(".sc-lbl").textContent = loaded || "Presets";
    el["presets-button"].title = loaded ? `Scan: ${loaded} · load a starter or saved scan` : "Load a starter or saved scan";
    const item = (preset, key, extra = "") =>
      `<div class="sc-preset${(key[0] === "s" ? preset.name === p.loadedStarter : preset.name === p.loadedName) ? " on" : ""}"${key[0] === "u" ? ` draggable="true" data-saved` : ""}><button data-preset="${key}" title="${preset.rules.length} filters">${escapeHtml(preset.name)}</button>${extra}</div>`;
    el.presets.innerHTML = `<div class="sc-head-label">Starters</div>` + STARTERS.map((preset, i) => item(preset, `s${i}`)).join("") +
      (saved.length ? `<div class="sc-head-label">Saved</div>` : "") +
      saved.map((preset, i) => item(preset, `u${i}`, `<button class="sc-del" data-delete="${i}" title="Delete this saved scan">×</button>`)).join("");
  }

  function renderHeader() {
    const { sort, pin } = p;
    const arrow = (key) => {
      if (pin?.key === key) return `<i class="sort-arrow pin">${PIN_SVG}${pin.dir === "asc" ? "▲" : "▼"}</i>`;
      return sort.key === key ? `<i class="sort-arrow">${sort.dir === "asc" ? "▲" : "▼"}</i>` : "";
    };
    const marks = (key) => `${sort.key === key ? " sorted" : ""}${pin?.key === key ? " pinned" : ""}`;
    el.cols.innerHTML =
      `<span class="fl" title="Flag: click a row's flag to mark it">${FLAG_SVG}</span>` +
      `<span data-sort="symbol" data-col="symbol" class="${marks("symbol")}" title="Right-click to pin">Symbol${arrow("symbol")}${gripHtml(false)}</span>` +
      shown().map((key) => {
        const col = COLUMNS[key];
        const label = key === "buzz" ? buzzLabel({ session: buzzSession() }) : col.label;
        const hint = col.unsorted ? "Live, for the rows in view; can't sort the whole market on it" : "Right-click to pin";
        return `<span data-sort="${key}" data-col="${key}" draggable="true" class="${col.text ? "l" : ""}${marks(key)}" title="${col.title ? `${escapeHtml(col.title)} · ` : ""}${hint}">${label}${arrow(key)}${gripHtml(false)}</span>`;
      }).join("");
    root.style.setProperty("--sc-grid", gridOf());
  }

  function lineHtml(row) {
    const mark = row.symbol === activeSymbol ? " active" : ticker(row.symbol) === chartSymbol ? " found" : "";
    return `<div class="sc-row sc-line${mark}" data-symbol="${escapeHtml(row.symbol)}" title="${escapeHtml(row.name)}">` +
      flagCell(row.symbol) + `<span class="sym">${escapeHtml(ticker(row.symbol))}</span>` +
      shown().map((key) => `<span class="${COLUMNS[key].text ? "l" : ""}"${COLUMNS[key].live ? ` data-live="${key}"` : ""}>${COLUMNS[key].html(row, key)}</span>`).join("") + `</div>`;
  }

  function renderBody() {
    el.body.innerHTML = rows.length ? rows.map(lineHtml).join("") : `<div class="sc-empty">Nothing matches. Loosen a filter.</div>`;
    watchAll();
  }

  // The symbols in view (and a screenful either side), for live prices.
  function inView() {
    if (!isOpen()) return { symbols: [], buzzing: false };
    const lines = [...el.body.querySelectorAll(".sc-line")];
    const height = lines[0] ? lines[0].offsetHeight || 22 : 22;
    const first = Math.max(0, Math.floor(el.scroll.scrollTop / height) - SPARE_ROWS);
    const last = Math.ceil((el.scroll.scrollTop + el.scroll.clientHeight) / height) + SPARE_ROWS;
    return {
      symbols: lines.slice(first, last).map((line) => line.dataset.symbol),
      buzzing: shown().some((key) => key === "buzz" || key === "ext_vol"),
    };
  }

  const linesBySymbol = () => new Map([...el.body.querySelectorAll(".sc-line")].map((line) => [ticker(line.dataset.symbol), line]));

  function liveBuzz(updates) {
    if (!isOpen() || !rows.length) return;
    const lines = linesBySymbol();
    rows.forEach((row, i) => {
      const buzz = updates.get(ticker(row.symbol));
      if (!buzz) return;
      rows[i] = { ...row, buzz, ext_vol: row.quote ? extendedVolume(row.quote, buzz) : row.ext_vol };
      const line = lines.get(ticker(row.symbol));
      for (const cell of line ? line.querySelectorAll('[data-live="buzz"], [data-live="ext_vol"]') : []) {
        flashCell(cell, COLUMNS[cell.dataset.live].html(rows[i], cell.dataset.live));
      }
    });
  }

  function newSession() {
    if (!isOpen()) return;
    rows = rows.map((row) => (row.quote ? liveRow(row, row.quote) : row));
    renderHeader();
    renderBody();
  }

  function liveQuotes(quotes) {
    if (!isOpen() || !rows.length) return;
    const lines = linesBySymbol();
    rows.forEach((row, i) => {
      const quote = quotes.get(ticker(row.symbol));
      if (!quote || quote.day < row.date) return;
      const next = liveRow(row, quote);
      const direction = Math.sign(next.price - row.price);
      rows[i] = next;
      const line = lines.get(ticker(row.symbol));
      if (!line) return;
      for (const cell of line.querySelectorAll("[data-live]")) {
        const key = cell.dataset.live;
        flashCell(cell, COLUMNS[key].html(next, key), COLUMNS[key].price ? direction : 0);
      }
    });
  }

  async function run() {
    const mine = ++token;
    // The first screen after a restart or a new session waits on the server building its table.
    if (!rows.length) el.body.innerHTML = `<div class="sc-empty">Screening…</div>`;
    clearTimeout(sweepTimer);
    const query = new URLSearchParams({ filters: JSON.stringify(p.rules), sort: p.sort.key, dir: p.sort.dir, etfs: p.etfs });
    if (p.live) query.set("live", true);
    if (p.pin) {
      query.set("pin", p.pin.key);
      query.set("pin_dir", p.pin.dir);
    }
    try {
      const result = await api(`/api/screen?${query}`);
      if (mine !== token) return;
      fields = result.fields;
      sectors = result.sectors;
      if (!rulesShown) { rulesShown = true; renderRules(); }
      rows = result.rows;
      // " · top N" gives way first when the window is narrow; the count itself always shows.
      const top = result.total === rows.length ? "" : ` · top ${rows.length}`;
      el.count.innerHTML = `${result.total} match<span class="sc-top">${top}</span>`;
      el.count.title = `${result.total} match${top}`;
      const funds = result.etfs ? ` + ${result.etfs.toLocaleString()} ETFs` : "";
      el.foot.textContent = `${result.universe.toLocaleString()} stocks${funds} · through ${result.as_of}`;
      const scroll = el.scroll.scrollTop;
      renderBody();
      el.scroll.scrollTop = scroll;
      el["live-label"].hidden = !result.can_sweep;
      if (!result.can_sweep && p.live) p.live = false;
      el.live.checked = p.live;
      const sweep = result.sweep;
      if (sweep) {
        const when = sweep.stamp ? new Date(sweep.stamp * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" }) : "waiting";
        const note = sweep.error ? ` · ${sweep.error}` : "";
        el.foot.textContent += ` · live ${sweep.quotes.toLocaleString()} of ${sweep.symbols.toLocaleString()} quotes at ${when} · ${sweep.requests} requests every ${sweep.seconds} s${note}`;
        sweepTimer = setTimeout(() => isOpen() && p.live && run(), sweep.seconds * 1000);
      }
    } catch (error) {
      if (mine === token) el.body.innerHTML = `<div class="sc-empty">Couldn't screen: ${escapeHtml(error.message)}</div>`;
    }
  }

  function changed(redraw = false) {
    keep();
    if (redraw) renderRules();
    syncFiltersButton();
    clearTimeout(timer);
    timer = setTimeout(run, 250);
  }

  function pick(symbol) {
    activeSymbol = symbol;
    el.body.querySelectorAll(".sc-line.active, .sc-line.found").forEach((line) => line.classList.remove("active", "found"));
    const line = [...el.body.children].find((item) => item.dataset.symbol === symbol);
    if (line) {
      line.classList.add("active");
      line.scrollIntoView({ block: "nearest" });
    }
    actions.openSymbol(symbol, { from: root });
  }

  // The chart this screener follows: its panel's link colour's, else the one given (the active).
  const followed = (symbol) => actions.chartSymbolFor?.(root) ?? symbol;

  function markSymbol(symbol) {
    symbol = followed(symbol);
    chartSymbol = symbol ? ticker(symbol) : null;
    let found = null;
    for (const line of el.body.querySelectorAll(".sc-line")) {
      const hit = !line.classList.contains("active") && ticker(line.dataset.symbol) === chartSymbol;
      line.classList.toggle("found", hit);
      if (hit) found = line;
    }
    if (found && isOpen()) found.scrollIntoView({ block: "nearest" });
  }

  function step(delta, from) {
    if (!isOpen() || !rows.length) return false;
    const at = rows.findIndex((row) => ticker(row.symbol) === ticker(followed(from) || ""));
    if (at < 0) return false;
    const next = at + delta;
    if (next < 0 || next >= rows.length) {
      toast(next < 0 ? "Top of the results" : "End of the results");
      return true;
    }
    pick(rows[next].symbol);
    return true;
  }

  function neighbors(from, offsets) {
    if (!isOpen() || !rows.length) return [];
    const at = rows.findIndex((row) => ticker(row.symbol) === ticker(followed(from) || ""));
    if (at < 0) return [];
    return offsets.map((offset) => rows[at + offset]).filter(Boolean).map((row) => row.symbol);
  }

  // Right-click a header: pin it so it sorts first; header clicks then sort within each group.
  function pinMenu(event, key) {
    const [up, down] = isText(key) ? ["A–Z", "Z–A"] : ["Low–high", "High–low"];
    const pins = ["asc", "desc"].map((dir) => ({
      label: `Pin ${dir === "asc" ? up : down}`, checked: p.pin?.key === key && p.pin.dir === dir, run: () => setPin({ key, dir }),
    }));
    if (COLUMNS[key]?.unsorted) pins.length = 0; // live columns can't sort the whole market
    else if (p.pin) pins.push({ label: `Unpin ${p.pin.key === "symbol" ? "Symbol" : COLUMNS[p.pin.key]?.label || ""}`, run: () => setPin(null) });
    openMenu(event, columnItems({
      label: key === "symbol" ? "Symbol" : COLUMNS[key].label, sorts: pins,
      hide: key !== "symbol" && (() => toggleColumn(key)),
      resetWidth: layout().widths?.[key] && (() => { delete layout().widths[key]; saveLayout(); root.style.setProperty("--sc-grid", gridOf()); }),
      columns: order().map((each) => ({ label: COLUMNS[each].label, checked: !hidden().includes(each), run: () => toggleColumn(each) })),
      reset: () => { p.layout = {}; saveLayout(); renderHeader(); renderBody(); },
    }));
  }

  function toggleColumn(key, on = hidden().includes(key)) {
    const off = new Set(hidden());
    if (on) off.delete(key);
    else off.add(key);
    layout().hidden = [...off];
    saveLayout();
    renderHeader();
    renderBody();
  }

  function setPin(next) {
    p.pin = next;
    keep();
    renderHeader();
    run();
  }

  function columnMenu() {
    el.colmenu.innerHTML = order().map((key) =>
      `<label><input type="checkbox" data-col="${key}"${hidden().includes(key) ? "" : " checked"}> ${COLUMNS[key].label}</label>`).join("");
    el.presets.hidden = true;
    el.colmenu.hidden = !el.colmenu.hidden;
  }

  // ---------- binding ----------

  for (const type of ["pointerdown", "focusin"]) root.addEventListener(type, () => { current = screen; }, true);
  el.close.addEventListener("click", onClose);
  el["filters-toggle"].addEventListener("click", () => {
    p.filtersHidden = root.classList.toggle("no-filters");
    keep();
    syncFiltersButton();
  });
  el["cols-button"].addEventListener("click", columnMenu);
  el["presets-button"].addEventListener("click", () => {
    el.colmenu.hidden = true;
    el.presets.hidden = !el.presets.hidden;
  });
  el.colmenu.addEventListener("change", (event) => toggleColumn(event.target.dataset.col, event.target.checked));
  const closed = new AbortController(); // takes the page-wide listener with a closed copy
  screen.forget = () => closed.abort();
  document.addEventListener("pointerdown", (event) => {
    if (!el.colmenu.contains(event.target) && !el["cols-button"].contains(event.target)) el.colmenu.hidden = true;
    if (!el.presets.contains(event.target) && !el["presets-button"].contains(event.target)) el.presets.hidden = true;
  }, { signal: closed.signal });
  el.add.addEventListener("click", async () => {
    const used = new Set(p.rules.map((r) => r.field));
    const groups = fieldGroups().map((g) => ({ ...g, items: g.items.filter((item) => !used.has(item.value)) })).filter((g) => g.items.length);
    const chosen = await pickOption(el.add, { groups: groups.length ? groups : fieldGroups(), search: true });
    if (chosen === null) return;
    p.rules.push(blank(chosen));
    changed(true);
  });
  el.etfs.checked = p.etfs;
  el.etfs.addEventListener("change", (event) => {
    p.etfs = event.target.checked;
    keep();
    run();
  });
  el.live.checked = p.live;
  el.live.addEventListener("change", (event) => {
    p.live = event.target.checked;
    keep();
    run();
  });
  el.clear.addEventListener("click", () => { p.rules = []; p.loadedName = p.loadedStarter = null; renderPresets(); changed(true); });
  el.save.addEventListener("click", async (event) => {
    const existing = !event.shiftKey && saved.find((preset) => preset.name === p.loadedName);
    if (existing && !(await confirmDialog({ title: `Update "${existing.name}"?`, message: "Replaces its saved filters with the ones on screen. Shift-click Save to keep it and save a new one.", ok: "Update" }))) return;
    const name = existing ? existing.name
      : ((await promptDialog({ title: "Save this scan", placeholder: "Name", ok: "Save" })) || "").trim();
    if (!name) return;
    const old = saved.findIndex((preset) => preset.name === name);
    if (old >= 0) saved.splice(old, 1);
    saved.push({ name, rules: structuredClone(p.rules) });
    p.loadedName = name;
    p.loadedStarter = null;
    keep();
    saveScans();
  });
  bindReorder(el.presets, {
    item: ".sc-preset[data-saved]",
    onMove: (from, to) => {
      saved.splice(to, 0, ...saved.splice(from, 1));
      saveScans();
    },
  });
  el.presets.addEventListener("click", (event) => {
    const del = event.target.closest("[data-delete]");
    if (del) {
      saved.splice(Number(del.dataset.delete), 1);
      return saveScans();
    }
    const chosen = event.target.closest("[data-preset]");
    if (!chosen) return;
    const [kind, index] = [chosen.dataset.preset[0], Number(chosen.dataset.preset.slice(1))];
    const preset = (kind === "s" ? STARTERS : saved)[index];
    p.rules = structuredClone(preset.rules);
    p.loadedName = kind === "u" ? preset.name : null;
    p.loadedStarter = kind === "s" ? preset.name : null;
    renderPresets();
    el.presets.hidden = true;
    changed(true);
  });
  const setPart = (row, which, value) => {
    const rule = p.rules[Number(row.dataset.index)];
    if (which === "field") {
      p.rules[Number(row.dataset.index)] = { ...blank(value), ...(rule.any ? { any: true } : {}) };
      return changed(true);
    }
    const kind = fieldOf(rule.field)?.kind;
    if (which === "op" && kind === "text") {
      if (value === "not") rule.op = "not";
      else delete rule.op;
    } else if (which === "op") rule.op = value;
    else if (kind === "number") {
      if (value === "") return;
      rule.value = Number(value);
    } else if (kind === "flag") rule.value = value === "true";
    else rule.value = value;
    changed(which === "op" || kind === "flag");
  };
  el.rules.addEventListener("input", (event) => {
    const row = event.target.closest(".sc-rule");
    const which = event.target.dataset.part;
    if (!row || !which || which === "remove" || event.target.closest(".pick")) return;
    setPart(row, which, event.target.value);
  });
  el.rules.addEventListener("click", async (event) => {
    const trigger = event.target.closest(".pick");
    if (trigger) {
      const which = trigger.dataset.part;
      const kind = fieldOf(p.rules[Number(trigger.closest(".sc-rule").dataset.index)]?.field)?.kind;
      const chosen = await pickOption(trigger, which === "field"
        ? { groups: fieldGroups(), current: trigger.dataset.value, search: true }
        : { groups: [{ items: which !== "op" ? YES_NO : kind === "text" ? TEXT_OPS : OPS }], current: trigger.dataset.value });
      if (chosen !== null && kind !== undefined && chosen !== trigger.dataset.value) setPart(trigger.closest(".sc-rule"), which, chosen);
      return;
    }
    const join = event.target.closest("[data-part=any]");
    if (join) {
      const rule = p.rules[Number(join.closest(".sc-rule").dataset.index)];
      if (rule.any) delete rule.any;
      else rule.any = true;
      return changed(true);
    }
    const remove = event.target.closest("[data-part=remove]");
    if (!remove) return;
    p.rules.splice(Number(remove.closest(".sc-rule").dataset.index), 1);
    changed(true);
  });

  // Click a header: descending first for numbers (A–Z for text), then flipped.
  el.cols.addEventListener("click", (event) => {
    const head = event.target.closest("[data-sort]");
    if (!head) return;
    const key = head.dataset.sort;
    if (COLUMNS[key]?.unsorted) return;
    if (p.pin?.key === key) return setPin({ key, dir: p.pin.dir === "asc" ? "desc" : "asc" });
    const first = isText(key) ? "asc" : "desc";
    p.sort = { key, dir: p.sort.key === key ? (p.sort.dir === "desc" ? "asc" : "desc") : first };
    keep();
    renderHeader();
    run();
  });
  el.cols.addEventListener("contextmenu", (event) => {
    const head = event.target.closest("[data-sort]");
    if (head && wantsMenu(event)) pinMenu(event, head.dataset.sort);
  });
  bindColumns(el.cols, {
    width: widthOf,
    setWidth(key, px, final) {
      layout().widths = { ...layout().widths, [key]: px };
      if (px == null) delete layout().widths[key];
      root.style.setProperty("--sc-grid", gridOf());
      if (final) saveLayout();
    },
    move(key, target) {
      layout().order = moved(order(), key, target);
      saveLayout();
      renderHeader();
      renderBody();
    },
  });
  el.body.addEventListener("click", (event) => {
    const flag = event.target.closest("[data-flag]");
    if (flag) return toggleFlag(flag.dataset.flag);
    const line = event.target.closest(".sc-line");
    if (line) pick(line.dataset.symbol);
  });
  // Arrow keys step through the matches while the screener has focus.
  root.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && screen === original) return closeScreener();
    if (event.target.closest("input, select, textarea")) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      if (!step(event.key === "ArrowDown" ? 1 : -1, activeSymbol) && rows.length) pick(rows[0].symbol);
    }
  });
  el.body.addEventListener("pointerdown", () => root.focus({ preventScroll: true }));
  el.body.addEventListener("pointerover", (event) => {
    const line = event.target.closest(".sc-line[data-symbol]");
    if (line) warmSymbol(line.dataset.symbol);
  });
  el.scroll.addEventListener("scroll", () => {
    if (!watchFrame) watchFrame = requestAnimationFrame(() => { watchFrame = 0; watchAll(); });
  }, { passive: true });

  return Object.assign(screen, {
    open, close, renderPresets, renderBody: () => isOpen() && renderBody(), inView, liveBuzz, newSession, liveQuotes,
    markSymbol, step, neighbors,
  });
}

// The account's saved scans, fetched each time a screener opens.
const syncScans = () => doc.pull();

// ---------- the original: a window, docked, or the first Screener panel ----------

let place = store.get("screenWindow", null); // { x, y, w, h }
let docked = Boolean(store.get("screenDocked", false)); // in the right panel instead of a window
let closeDocked = () => {};
let template = null; // the markup, untouched, for copies

export const screenerOpen = () => !$("screener").hidden;
export const closeScreener = () => {
  $("screener").hidden = true;
  original?.close();
};

function clamp() {
  const [w, h] = [Math.min(place.w, innerWidth - 16), Math.min(place.h, innerHeight - 56)];
  place = { w, h, x: Math.max(0, Math.min(place.x, innerWidth - 120)), y: Math.max(44, Math.min(place.y, innerHeight - 60)) };
}

function applyPlace() {
  const box = $("screener");
  if (docked) { ["left", "top", "width", "height"].forEach((prop) => box.style.removeProperty(prop)); return; }
  if (!place) place = { w: 780, h: Math.round(innerHeight * 0.7), x: Math.max(8, innerWidth - 1160 - 20), y: 60 };
  clamp();
  Object.assign(box.style, { left: `${place.x}px`, top: `${place.y}px`, width: `${place.w}px`, height: `${place.h}px` });
}

export async function openScreener() {
  $("screener").hidden = false;
  applyPlace();
  syncScans();
  original.open();
}

// The chart moved to a symbol (typed, or opened from a watchlist): outline it in each screener's
// results and scroll it into view, leaving the highlighted row where it was.
export function markScreenerSymbol(symbol) {
  for (const screen of screens) screen.markSymbol(symbol);
}

// Walk the matches from the symbol on the chart (Space, ↑↓): in the screener last used, else the
// first open one that has it. False when none has it, so the watchlist keeps its own stepping.
const byUse = () => [...screens].sort((a, b) => (b === current) - (a === current));
export function stepScreener(delta, from, root = null) {
  return byUse().some((screen) => (!root || root === screen.root) && screen.step(delta, from));
}

// Symbols a few steps ahead of (and one behind) the chart, for prefetching.
export function screenerNeighbors(from, offsets) {
  for (const screen of byUse()) {
    const found = screen.neighbors(from, offsets);
    if (found.length) return found;
  }
  return [];
}

// Flags changed: redraw the rows so the flag marks follow.
export function refreshScreener() {
  for (const screen of screens) screen.renderBody();
}

function bindWindow() {
  const box = $("screener");
  const remember = () => {
    const rect = box.getBoundingClientRect();
    place = { x: Math.round(rect.left), y: Math.round(rect.top), w: Math.round(rect.width), h: Math.round(rect.height) };
    store.set("screenWindow", place);
  };
  // Drag the title bar to move the window.
  $("sc-drag").addEventListener("pointerdown", (event) => {
    if (event.button || docked || event.target.closest("button")) return;
    const head = $("sc-drag");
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
  // The corner handle resizes it; keep the size for next time.
  let settle = 0;
  new ResizeObserver(() => {
    if (box.hidden || docked) return;
    clearTimeout(settle);
    settle = setTimeout(remember, 250);
  }).observe(box);
  addEventListener("resize", () => { if (!box.hidden && place) applyPlace(); });
}

// Docked, the screener takes the watchlist's place in the right panel; floating, it's a window
// you move and resize. Its × then goes back to the watchlist (`onDockedClose`).
export const screenerDocked = () => docked;
export const onDockedClose = (fn) => { closeDocked = fn; };

export function dockScreener(on) {
  docked = on;
  store.set("screenDocked", on);
  const box = $("screener");
  box.classList.toggle("docked", on);
  if (on) $("side-home").before(box);
  else $("charts").after(box);
  applyPlace();
  // Like the other header buttons, a narrow window shows the icon instead of the word.
  $("sc-dock").innerHTML = on
    ? `<svg class="sc-ico" viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" d="M5.5 2.5h8v8M2.5 5.5h8v8h-8z"/></svg><span class="sc-lbl">Float</span>`
    : `<svg class="sc-ico" viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.5" d="M2.5 3h11v10h-11zM9.5 3v10"/></svg><span class="sc-lbl">Dock</span>`;
}

// In the Panels workspace the screener lives in a panel, which moves and sizes it: it's docked
// for good, and its Dock button goes.
export function embedScreener() {
  docked = true;
  // A short bottom dock needs room for matches. Keep any explicit filter preference.
  if (store.get("screenFiltersHidden", null) == null) original.prefs().filtersHidden = true;
  $("screener").classList.add("docked");
  $("sc-dock").hidden = true;
  applyPlace();
}

// A screener for a Panels workspace panel: `prefs` is its own (filled from the original's when
// empty), kept by `keep`. The panel says when it's on screen (`shown`) and supplies the ×.
export function createScreenerCopy(prefs, keep) {
  if (!prefs.rules) Object.assign(prefs, structuredClone(original.prefs()));
  const root = template.cloneNode(true);
  root.hidden = false;
  root.classList.add("docked");
  let on = false;
  const screen = createScreener(root, { prefs, keep, isOpen: () => on, onClose: () => {} });
  screens.add(screen);
  part(root, "close").hidden = true;
  part(root, "dock").hidden = true;
  return {
    root,
    shown(yes) {
      if (yes === on) return;
      on = yes;
      if (yes) { syncScans(); screen.open(); } else screen.close();
    },
    drop() {
      on = false;
      screens.delete(screen);
      screen.close();
      screen.forget();
    },
  };
}
const part = (root, name) => root.querySelector(`.sx-${name}`);

export function bindScreener() {
  // The markup as written, ids gone, before anything fills it: copies start from it.
  template = $("screener").cloneNode(true);
  for (const node of [template, ...template.querySelectorAll("[id]")]) node.removeAttribute("id");
  const prefs = storedPrefs();
  original = createScreener($("screener"), {
    prefs,
    keep: () => { for (const [key, name] of Object.entries(STORE_KEYS)) store.set(name, prefs[key]); },
    isOpen: screenerOpen,
    onClose: () => (docked ? closeDocked() : closeScreener()),
  });
  original.prefs = () => prefs;
  screens.add(original);
  bindWindow();
  dockScreener(docked);
}
