import { FUNDAMENTAL_KEYS, FUNDAMENTAL_LABELS, ensureSummaries, fundamentalText, summaryOf } from "./fundamental-columns.js";
import { $, api, escapeHtml, fmtBig, fmtPct, fmtPrice, store, ticker, toast } from "./util.js";
import { actions, state } from "./state.js";
import { savedDoc } from "./saved.js";
import { HeldOrder } from "./heldorder.js";
import { columnItems, openMenu, wantsMenu } from "./contextmenu.js";
import { confirmDialog, promptDialog } from "./dialog.js";
import { CHART_BARS, series, showLive, warmSymbol } from "./feed.js";
import { bindColumns, gripHtml, moved } from "./columns.js";
import { askSymbolsPanel, pickAddTo, pickWatchlist } from "./listpicker.js";
import { fundamentalsTable } from "./earnings.js";
import {
  buzzLabel, buzzSession, buzzText, buzzTitle, extendedQuote, extendedVolume, flashCell, liveNow, liveStatus,
  onLiveBuzz, onLiveQuotes, onLiveStatus, onSessionChange, sessionDone, watchBuzz, watchLive,
} from "./live.js";

// Chart mode's watchlists (several, like TradingView) and a details panel for the symbol on the
// chart. Lists are saved to the server. A view shows one list at a time: the right panel's
// (whose list, columns and widths follow the account), or a copy in a Panels workspace panel
// (docs/panels.md), which keeps its own in the workspace. The lists themselves, flags,
// favorites and quotes are shared by every view.

// Flagged is built in, like TC2000 and TradingView: Shift+F flags whatever is on the chart.
const FLAGGED = "flagged";
const DEFAULT = {
  version: 1, active: "main",
  lists: [{ id: "main", name: "Watchlist", symbols: ["SPY", "QQQ"] }],
};
export const FLAG_SVG = `<svg class="flag" viewBox="0 0 10 12" width="9" height="11" aria-hidden="true"><path d="M1 0.5v11" stroke="currentColor" stroke-width="1.3"/><path d="M1.6 1h7.4l-2 2.6 2 2.6H1.6z" fill="currentColor"/></svg>`;
const doc = savedDoc("watchlists", {
  label: "watchlists", normalise,
  // Another window's change leaves the list open here open.
  keep: (mine, next) => { if (next.lists.some((list) => list.id === mine.active)) next.active = mine.active; },
  busy: () => Boolean(document.querySelector(".sorting")), // a row is being dragged
  changed: () => { renderWatchlists(); actions.flagsChanged?.(); },
});
const data = doc.value; // changed in place, by this window and by others' saves
const quotes = new Map();
const buzzes = new Map(); // ticker -> Volume Buzz
const buzzOf = (q) => buzzes.get(ticker(q.symbol));
let latestDeck = null; // every candidate in the newest scan, to flag scanned symbols

function normalise(value) {
  if (!value || !Array.isArray(value.lists) || !value.lists.length) value = structuredClone(DEFAULT);
  if (!value.lists.some((list) => list.id === FLAGGED)) value.lists.push({ id: FLAGGED, name: "Flagged", symbols: [] });
  if (!value.lists.some((list) => list.id === value.active)) value.active = value.lists[0].id;
  if ((value.version || 1) < 2) {
    if (value.columns && !value.columns.includes("earnings_days")) value.columns.push("earnings_days");
    value.version = 2;
  }
  return value;
}

// Sections are "###Name" entries, TradingView's own watchlist format.
const SECTION = "###";
const isSection = (entry) => entry.startsWith(SECTION);
const symbolsOf = (list) => list.symbols.filter((entry) => !isSection(entry));

// Columns you can show, TradingView-style. Click a header to sort by it. `price`: a live change
// flashes green or red with the move; the others (changes, volume) just flash bold.
const COLUMNS = {
  last: { label: "Last", width: "64px", price: true, value: (q) => q.last, text: (q) => fmtPrice(q.last) },
  chg: { label: "Chg", width: "56px", value: (q) => q.change, text: (q) => `${q.change >= 0 ? "+" : ""}${fmtPrice(q.change)}`, signed: true },
  chgPct: { label: "Chg%", width: "58px", value: (q) => q.change_pct, text: (q) => fmtPct(q.change_pct), signed: true },
  adr: { label: "ADR%", width: "50px", value: (q) => q.adr20, text: (q) => (q.adr20 == null ? "—" : `${q.adr20.toFixed(1)}%`) },
  dvol: { label: "$ Vol", width: "60px", value: (q) => q.volume * q.last, text: (q) => fmtBig(q.volume * q.last, "$") },
  vol: { label: "Vol", width: "56px", value: (q) => q.volume, text: (q) => fmtBig(q.volume) },
  // Pre- and post-market (live prices only): blank in the regular session.
  ext: { label: "Ext", live: true, width: "60px", title: "Pre- or post-market price", value: (q) => extendedQuote(q)?.price, text: (q) => (extendedQuote(q) ? fmtPrice(extendedQuote(q).price) : "—") },
  extPct: { label: "Ext%", live: true, width: "56px", title: "Pre- or post-market move from the regular session's last price", value: (q) => extendedQuote(q)?.pct, text: (q) => {
    const ext = extendedQuote(q);
    return ext ? `<span class="${ext.pct >= 0 ? "up" : "down"}">${fmtPct(ext.pct)}</span>` : "—";
  } },
  extVol: { label: "Ext Vol", live: true, width: "60px", title: "Pre- or post-market volume so far", value: (q) => extendedVolume(q, buzzOf(q)), text: (q) => {
    const volume = extendedVolume(q, buzzOf(q));
    return volume == null ? "—" : fmtBig(volume);
  } },
  buzz: { label: "Buzz", live: true, width: "62px", title: buzzTitle, value: (q) => buzzOf(q)?.pct, text: (q) => {
    const buzz = buzzOf(q);
    return buzz ? `<span class="${buzz.pct >= 0 ? "up" : "down"}">${buzzText(buzz)}</span>` : "—";
  } },
  industry: { label: "Industry", width: "130px", left: true, value: (q) => q.industry || "", text: (q) => escapeHtml(q.industry || "—") },
};
FUNDAMENTAL_KEYS.forEach((key, i) => {
  COLUMNS[key] = { label: FUNDAMENTAL_LABELS[i], width: "66px",
    value: (q) => summaryOf(q.symbol)?.[key], text: (q) => fundamentalText(summaryOf(q.symbol), key) };
});
const DEFAULT_COLUMNS = ["last", "chg", "chgPct", "earnings_days"];
// Live columns (extended hours, Buzz) only for accounts with live prices.
const offered = (key) => COLUMNS[key] && (!COLUMNS[key].live || Boolean(state.me && state.me.live));

// The list as shown: sections in order, each sorted by the list's sort column. The view's `held`
// order keeps rows where they are drawn while live prices move.
function groups(list, held) {
  const out = [{ name: null, symbols: [] }];
  for (const entry of list.symbols) {
    if (isSection(entry)) out.push({ name: entry.slice(SECTION.length), symbols: [] });
    else out[out.length - 1].symbols.push(entry);
  }
  const sort = list.sort;
  if (sort) {
    const value = (symbol) => {
      if (sort.key === "symbol") return ticker(symbol);
      const quote = quotes.get(symbol);
      return quote ? COLUMNS[sort.key]?.value(quote) : null;
    };
    const order = held.arrange(symbolsOf(list), { key: `${list.id}|${sort.key}|${sort.dir}`, dir: sort.dir, value });
    const rank = new Map(order.map((symbol, i) => [symbol, i]));
    for (const group of out) group.symbols.sort((a, b) => rank.get(a) - rank.get(b));
  }
  return out.filter((group) => group.name !== null || group.symbols.length);
}

// What ↑/↓ walk through: visible rows in on-screen order.
function shownSymbols(list, held) {
  const collapsed = new Set(list.collapsed || []);
  return groups(list, held).flatMap((group) => (collapsed.has(group.name) ? [] : group.symbols));
}
const flaggedList = () => data.lists.find((list) => list.id === FLAGGED);

export const isFlagged = (symbol) => Boolean(symbol) && flaggedList().symbols.some((item) => ticker(item) === ticker(symbol));

export function toggleFlag(symbol) {
  if (!symbol) return;
  const list = flaggedList();
  const flagged = isFlagged(symbol);
  list.symbols = flagged
    ? list.symbols.filter((item) => ticker(item) !== ticker(symbol))
    : [...list.symbols, symbol];
  save();
  renderWatchlists();
  actions.flagsChanged();
  toast(flagged ? `Unflagged ${ticker(symbol)}` : `Flagged ${ticker(symbol)}`);
}

const save = () => doc.save();

export async function syncWatchlists() {
  await doc.pull();
  renderWatchlists();
  if (actions.flagsChanged) actions.flagsChanged();
}

const QUOTES_AT_ONCE = 200; // the most /api/quotes answers
async function loadQuotes(symbols) {
  const missing = symbols.filter((symbol) => !quotes.has(symbol));
  if (!missing.length) return;
  for (let i = 0; i < missing.length; i += QUOTES_AT_ONCE) {
    const batch = missing.slice(i, i + QUOTES_AT_ONCE);
    try {
      const { quotes: found } = await api(`/api/quotes?symbols=${encodeURIComponent(batch.join(","))}`);
      for (const symbol of batch) quotes.set(symbol, found[symbol] || null);
    } catch {
      return;
    }
    renderRows();
  }
}

// ---------- the views ----------

const views = new Set();
let main = null; // the right panel's
let current = null; // the view last used: Shift+W, the arrow keys and a row's menu act on it
const available = (view) => !view.root.closest(".ws-stash, .ws-slot.collapsed");
const viewOf = () => current && views.has(current) && available(current)
  ? current : [...views].find(available) || main;

export function renderWatchlists() {
  for (const view of views) view.render();
}
const renderRows = () => { for (const view of views) view.renderRows(); };

// Live prices (and Buzz, where it's shown) for every symbol any view shows.
export function watchViews() {
  const all = new Set();
  const buzzing = new Set();
  for (const view of views) {
    if (!available(view)) continue;
    const symbols = symbolsOf(view.list());
    symbols.forEach((symbol) => all.add(symbol));
    if (view.buzzing()) symbols.forEach((symbol) => buzzing.add(symbol));
  }
  watchLive("watchlist", [...all]);
  // Buzz needs the symbols' minute bars (Ext Vol too, after the close): only when shown.
  watchBuzz("watchlist", [...buzzing]);
}

// Favorite lists sit under the list button as chips: click opens one, hold and drag re-orders.
const favorites = () => (data.favorites || []).filter((id) => data.lists.some((list) => list.id === id));

function toggleFavorite(id) {
  const now = favorites();
  data.favorites = now.includes(id) ? now.filter((each) => each !== id) : [...now, id];
  save();
  for (const view of views) view.renderFavorites();
}

// A chip's label: a short first word ("0", "WL") as is, otherwise the initials of its words.
function chipLabel(name) {
  const words = name.trim().split(/[\s\-–_]+/).filter(Boolean);
  if (!words.length) return "?";
  if (words[0].length <= 3) return words[0];
  return words.slice(0, 2).map((word) => word[0]).join("").toUpperCase();
}

// Creating a source from the panel directory must not switch the original view.
export async function newWatchlist() {
  const name = await promptDialog({ title: "New watchlist", value: "New list", ok: "Create" });
  if (!name?.trim()) return null;
  const id = `l${Date.now().toString(36)}`;
  data.lists.push({ id, name: name.trim(), symbols: [] });
  save();
  return id;
}

// Open the switcher (Shift+W, or the list button) of the view last used.
export const openWatchlistPicker = () => viewOf().openPicker();

// Live prices update the rows' numbers in place: no re-sort, no lost scroll or hover. A symbol in
// several views is updated once and repainted in each.
onLiveQuotes((live) => {
  const moves = new Map();
  for (const view of views) {
    for (const symbol of symbolsOf(view.list())) {
      const update = live.get(ticker(symbol));
      const quote = quotes.get(symbol);
      if (!update || !quote) continue;
      if (!moves.has(symbol)) {
        const base = update.prev_close ?? (update.day === quote.date ? quote.last - quote.change : quote.last);
        const direction = Math.sign(update.last - quote.last);
        const extDirection = update.trade && quote.trade ? Math.sign(update.trade - quote.trade) : 0;
        Object.assign(quote, {
          last: update.last, change: update.last - base, change_pct: (update.last / base - 1) * 100,
          volume: update.volume ?? quote.volume, date: update.day,
          trade: update.trade, pre_volume: update.pre_volume,
        });
        moves.set(symbol, (key) => (key === "ext" ? extDirection : COLUMNS[key].price ? direction : 0));
      }
      view.refreshRow(symbol, moves.get(symbol));
    }
  }
});

onLiveBuzz((live) => {
  for (const [symbol, buzz] of live) buzzes.set(symbol, buzz);
  for (const view of views) {
    if (!view.buzzing()) continue;
    for (const symbol of symbolsOf(view.list())) {
      if (live.has(ticker(symbol))) view.refreshRow(symbol, () => 0, ["buzz", "extVol"]);
    }
  }
});

// The session changed: the Buzz header follows it, and Ext columns fill or empty.
onSessionChange(() => renderRows());

export function markActiveSymbol() {
  renderRows();
}

// The first column of a list: click to flag or unflag. Shared by the screener.
// Outlined until flagged, then filled.
const FLAG_CELL_SVG = `<svg class="flag" viewBox="0 0 10 12" width="9" height="11" aria-hidden="true"><path d="M1 0.5v11" stroke="currentColor" stroke-width="1.3"/><path class="flag-body" d="M1.6 1.1h6.9l-1.9 2.5 1.9 2.5H1.6z" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"/></svg>`;
export const flagCell = (symbol) =>
  `<button class="flag-cell${isFlagged(symbol) ? " on" : ""}" data-flag="${escapeHtml(symbol)}" title="${isFlagged(symbol) ? "Unflag" : "Flag"} ${escapeHtml(ticker(symbol))}">${FLAG_CELL_SVG}</button>`;

// ---------- editing ----------

async function qualify(text) {
  const raw = text.trim().toUpperCase();
  if (!raw) return null;
  const { quotes: found } = await api(`/api/quotes?symbols=${encodeURIComponent(raw)}`);
  const quote = found[raw];
  if (!quote) return null;
  quotes.set(quote.symbol, quote);
  return quote.symbol;
}

export async function addToWatchlist(symbol, listId = null) {
  const list = (listId && data.lists.find((item) => item.id === listId)) || viewOf().list();
  const qualified = symbol.includes(":") ? symbol : await qualify(symbol);
  if (!qualified) return toast(`No data for ${symbol.toUpperCase()}`);
  if (symbolsOf(list).some((item) => ticker(item) === ticker(qualified))) return toast(`${ticker(qualified)} is already in ${list.name}`);
  list.symbols.push(qualified);
  save();
  renderWatchlists();
  toast(`Added ${ticker(qualified)} to ${list.name}`);
}

// Several at once, "AAPL, NVDA TSLA" or a TradingView export: sections are kept, symbols are
// looked up, and one toast sums it up.
export async function addSymbols(text, listId = null) {
  const list = (listId && data.lists.find((item) => item.id === listId)) || viewOf().list();
  const added = [];
  const skipped = [];
  for (const token of parseTradingView(text)) {
    if (isSection(token)) { list.symbols.push(token); continue; }
    const qualified = token.includes(":") ? token : await qualify(token).catch(() => null);
    if (!qualified) skipped.push(token);
    else if (symbolsOf(list).some((item) => ticker(item) === ticker(qualified))) skipped.push(ticker(qualified));
    else { list.symbols.push(qualified); added.push(ticker(qualified)); }
  }
  save();
  renderWatchlists();
  if (!added.length && !skipped.length) return toast("No symbols found");
  const said = added.length ? `Added ${added.length === 1 ? added[0] : `${added.length} symbols`} to ${list.name}` : "";
  toast(said + (skipped.length ? `${said ? " · " : ""}skipped ${skipped.join(", ")}` : ""), skipped.length ? 4000 : undefined);
}

// Your own lists, for "Add to watchlist": [{ id, name, has }] (Flagged has its own command).
export const watchlistChoices = (symbol) => data.lists.filter((list) => list.id !== FLAGGED).map((list) => ({
  id: list.id, name: list.name, has: symbolsOf(list).some((item) => ticker(item) === ticker(symbol)),
}));
// The list of the view last used (a row's right-click makes its view the one).
export const inActiveList = (symbol) => viewOf().list().id !== FLAGGED && symbolsOf(viewOf().list()).some((item) => ticker(item) === ticker(symbol));
export const activeListName = () => viewOf().list().name;
export const activeListId = () => viewOf().list().id;

// Cmd+Alt+W: tick the lists the symbol belongs in.
export async function openAddToWatchlist(symbol) {
  const qualified = symbol.includes(":") ? symbol : await qualify(symbol).catch(() => null);
  if (!qualified) return toast(`No data for ${symbol.toUpperCase()}`);
  const lists = watchlistChoices(qualified).map((choice) => ({ ...choice, count: symbolsOf(data.lists.find((list) => list.id === choice.id)).length }));
  await pickAddTo({
    symbol: ticker(qualified),
    lists,
    toggle: (id) => {
      const list = data.lists.find((item) => item.id === id);
      const has = symbolsOf(list).some((item) => ticker(item) === ticker(qualified));
      if (has) list.symbols = list.symbols.filter((item) => isSection(item) || ticker(item) !== ticker(qualified));
      else list.symbols.push(qualified);
      save();
      renderWatchlists();
      return !has;
    },
  });
}

// A section header placed just before `entry`.
export async function addSectionBefore(entry) {
  const list = viewOf().list();
  const name = await promptDialog({ title: "Add a section here", placeholder: "Section name", ok: "Add" });
  if (!name || !name.trim()) return;
  const at = list.symbols.indexOf(entry);
  if (at < 0) return;
  list.symbols.splice(at, 0, SECTION + name.trim().replace(/,/g, " "));
  save();
  renderWatchlists();
}

// Move a symbol from a list (the view last used's) to another.
export function moveSymbol(entry, listId, keep = false, from = viewOf().list()) {
  const to = data.lists.find((item) => item.id === listId);
  if (!to) return;
  const has = symbolsOf(to).some((item) => ticker(item) === ticker(entry));
  if (!has) to.symbols.push(entry);
  const copy = keep || from.id === FLAGGED; // a flag stays; moving it to a list just adds it there
  if (!copy) from.symbols = from.symbols.filter((item) => item !== entry);
  save();
  renderWatchlists();
  if (copy) return toast(has ? `${ticker(entry)} is already in ${to.name}` : `Added ${ticker(entry)} to ${to.name}`);
  toast(has ? `${ticker(entry)} was already in ${to.name}; removed from ${from.name}` : `Moved ${ticker(entry)} to ${to.name}`);
}

export function removeSymbol(symbol, list = viewOf().list()) {
  list.symbols = list.symbols.filter((item) => item !== symbol);
  save();
  renderWatchlists();
}

// Arrow keys and Space walk the list of the view last used, like TradingView's watchlist.
export function stepWatchlist(delta, root = null) {
  const view = root ? [...views].find((each) => each.root === root) : viewOf();
  if (view && available(view)) view.step(delta);
}
export const watchlistNeighbors = (offsets) => viewOf().neighbors(offsets);

// TradingView exports a watchlist as text: "###SECTION NAME,NASDAQ:AAPL,NYSE:BRK.B,…".
// Section names can hold spaces, so split on commas and lines first.
function parseTradingView(text) {
  return text.split(/[,\n]+/).flatMap((part) => {
    const token = part.trim();
    if (token.startsWith(SECTION)) return token.length > SECTION.length ? [token] : [];
    return token.split(/\s+/).map((word) => word.toUpperCase())
      .filter((word) => /^[A-Z0-9_]+:[A-Z0-9._\-!]+$|^[A-Z0-9.\-]+$/.test(word));
  });
}

// ---------- details ----------

const perf = (bars, back) => {
  if (bars.length <= back) return null;
  return (bars[bars.length - 1].close / bars[bars.length - 1 - back].close - 1) * 100;
};

function ytd(bars) {
  const year = bars[bars.length - 1].time.slice(0, 4);
  const before = [...bars].reverse().find((bar) => bar.time.slice(0, 4) < year);
  return before ? (bars[bars.length - 1].close / before.close - 1) * 100 : null;
}

// Jeff Sun's "ATR % multiple from the 50d", as on TradingView: the percent the close is above the
// 50-day average, divided by the 14-day ATR (Wilder) as a percent of the close. That is
// (close - SMA50) / ATR scaled by close / SMA50, so a very extended stock reads higher than in
// plain ATRs. Needs 64 bars: 50 for the average and 14 for the ATR.
function atrExtension(bars) {
  if (bars.length < 64) return null;
  const sma50 = bars.slice(-50).reduce((sum, bar) => sum + bar.close, 0) / 50;
  let atr = null;
  for (let i = 1; i < bars.length; i++) {
    const { high, low } = bars[i];
    const range = Math.max(high - low, Math.abs(high - bars[i - 1].close), Math.abs(low - bars[i - 1].close));
    if (i < 14) atr = (atr || 0) + range;
    else atr = i === 14 ? (atr + range) / 14 : (atr * 13 + range) / 14;
  }
  const close = bars[bars.length - 1].close;
  return atr ? ((close - sma50) / sma50) / (atr / close) : null;
}

const pctCell = (value) => `<span class="${value == null ? "" : value >= 0 ? "up" : "down"}">${fmtPct(value, 1)}</span>`;

let detailsData = null; // the daily bars the panel shows (shared with the chart; kept live by the feed)
let paintedClose = null;
let unsubscribeDetails = null;
let detailsBox = null; // where it is painted: the watchlist's panel, or Daily review's
let detailsToken = 0;
let detailsFundamentals = null;
let detailsThrough = null; // the day the panel's bars run through (null: today)

export function setDetailsFundamentals(record) {
  detailsFundamentals = record;
  if (detailsData && detailsBox) paintDetails();
}

// Daily review shows the same panel as of the scan date: `through` cuts the bars there.
export async function renderDetails(symbol, { box = $("details"), through = null, count = CHART_BARS.D } = {}) {
  const token = ++detailsToken;
  // Bar Replay moving forward keeps the table until the new day's arrives, so the panel doesn't
  // jump each bar; an earlier day's table is still honest. Anything else starts clean.
  const stepping = detailsData && ticker(detailsData.symbol) === ticker(symbol) &&
    through && detailsThrough && detailsThrough <= through;
  detailsThrough = through;
  if (!stepping) {
    detailsFundamentals = null;
    box.querySelector(".dt-fund, .dt-fund-empty")?.remove();
  }
  const daily = series(symbol, { through, interval: "1D", count });
  let data;
  try {
    data = await daily.load();
  } catch {
    if (token !== detailsToken) return;
    box.innerHTML = "";
    detailsData = null;
    return;
  }
  if (token !== detailsToken) return;
  if (unsubscribeDetails) unsubscribeDetails();
  detailsBox = box;
  detailsData = data;
  paintedClose = null;
  // Live: the price flashes green or red with the move, the change bold.
  unsubscribeDetails = showLive("details", daily, () => paintDetails());
  paintDetails();
}

function paintDetails() {
  const box = detailsBox;
  const data = detailsData;
  const symbol = data.symbol;
  const bars = data.bars;
  const last = bars[bars.length - 1];
  const prev = bars.length > 1 ? bars[bars.length - 2].close : last.open;
  const year = bars.slice(-252);
  const high = Math.max(...year.map((bar) => bar.high));
  const low = Math.min(...year.map((bar) => bar.low));
  const extension = atrExtension(bars);
  const avgVol = bars.length >= 20 ? bars.slice(-21, -1).reduce((sum, bar) => sum + bar.volume, 0) / 20 : null;
  // While today trades, its volume so far is set against the same share of an average day.
  const pace = last.live ? sessionDone(last.time) : 1;
  const change = last.close - prev;
  // A chart cut before the newest scan (Bar Replay) can't know about it or your call on it.
  const listed = box.id === "details" && latestDeck && latestDeck.get(ticker(symbol));
  const scan = listed && listed.date <= last.time ? listed : null;
  const known = (name) => name && name !== "Unknown";
  const place = [data.sector, data.industry].filter(known);
  const fundamentals = (state.mode === "chart" ? box.id === "details" : state.mode === "review" && box.id === "rv-details") &&
    detailsFundamentals && ticker(detailsFundamentals.symbol) === ticker(symbol)
    ? fundamentalsTable(detailsFundamentals.data, detailsFundamentals.error) : "";
  const simulated = document.body.classList.contains("ws-active") && liveStatus()?.simulated;
  const source = !last.live ? "Close" : simulated ? '<span class="sb-warn">Simulated</span>' :
    liveNow() ? '<i class="dt-live"></i>Live' : "Last";
  box.innerHTML =
    `<div class="dt-name">${escapeHtml(data.company || ticker(symbol))}</div>` +
    `<div class="dt-sub">${escapeHtml(symbol)}</div>` +
    (place.length ? `<div class="dt-ind" title="${escapeHtml(place.join(" · "))}">${[
      known(data.sector) ? escapeHtml(data.sector) : "",
      known(data.industry) ? `<button class="ind-link" data-industry="${escapeHtml(data.industry)}" title="Every stock in this industry">${escapeHtml(data.industry)}</button>` : "",
    ].filter(Boolean).join(" · ")}</div>` : "") +
    `<div class="dt-price"><b>${fmtPrice(last.close)}</b><span class="dt-chg ${change >= 0 ? "up" : "down"}">${change >= 0 ? "+" : ""}${fmtPrice(change)} (${fmtPct((change / prev) * 100)})</span></div>` +
    // With the feed down, today's price is only the last one heard: no longer "Live".
    `<div class="dt-asof">${source} · ${last.time}</div>` +
    (scan ? `<button class="dt-scan" data-run="${escapeHtml(scan.run)}" data-symbol="${escapeHtml(scan.symbol)}">` +
      `<i class="dot ${scan.verdict || ""}"></i><span class="dt-scan-text"><b>In the ${escapeHtml(scan.date)} scan</b>` +
      `${scan.verdict ? `<em>You said ${escapeHtml(scan.verdict)}</em>` : ""}</span><span class="dt-go">Review →</span></button>` : "") +
    fundamentals + `<div class="dt-grid">` +
    `<span>Market cap</span><b>${fmtBig(data.market_cap)}</b>` +
    `<span>ADR % (20)</span><b>${data.adr20 == null ? "—" : `${data.adr20.toFixed(2)}%`}</b>` +
    `<span>Avg $ vol (20)</span><b>${fmtBig(data.adv20, "$")}</b>` +
    `<span>Rel. volume</span><b>${avgVol ? `${(last.volume / (avgVol * pace)).toFixed(2)}x` : "—"}</b>` +
    `<span>52-wk high</span><b>${fmtPrice(high)} ${pctCell((last.close / high - 1) * 100)}</b>` +
    `<span>52-wk low</span><b>${fmtPrice(low)} ${pctCell((last.close / low - 1) * 100)}</b>` +
    `<span title="Percent above the 50-day average divided by the 14-day ATR as a percent of price (Jeff Sun's ATR % multiple)">ATR % mult. from 50d</span>` +
    `<b>${extension == null ? "—" : `<span class="${extension > 10 ? "stretched" : extension >= 0 ? "up" : "down"}"${extension > 10 ? ' title="Over 10x: extended"' : ""}>${extension >= 0 ? "+" : "−"}${Math.abs(extension).toFixed(1)}x</span>`}</b>` +
    `</div>` +
    `<div class="dt-perf">${[["1W", 5], ["1M", 21], ["3M", 63], ["6M", 126], ["YTD", null], ["1Y", 252]].map(([label, back]) =>
      `<div><span>${label}</span>${pctCell(back == null ? ytd(bars) : perf(bars, back))}</div>`).join("")}</div>`;
  const direction = paintedClose == null ? 0 : Math.sign(last.close - paintedClose);
  if (paintedClose != null && last.close !== paintedClose) {
    box.querySelector(".dt-price b").classList.add(direction > 0 ? "tick-up" : "tick-down");
    box.querySelector(".dt-chg").classList.add("tick");
  }
  paintedClose = last.close;
}

onLiveStatus(() => { if (detailsData && detailsBox) paintDetails(); });

// The newest scan's candidates (and your calls on them), to mark scanned symbols.
export async function loadLatestScan() {
  const run = state.runs[0];
  if (!run) return;
  try {
    const deck = await api(`/api/runs/${run.run_id}/deck?section=all`);
    latestDeck = new Map(deck.cards.map((card) => [ticker(card.symbol), {
      run: run.run_id, date: run.as_of, symbol: card.symbol, verdict: card.review ? card.review.verdict : null,
    }]));
    renderRows();
  } catch {}
}

// ---------- a view ----------

const VIEW_HTML =
  `<div class="hw-head"><button type="button" class="pick wv-select" title="Switch watchlist"></button><button class="wv-plus" title="Add symbols">+</button></div>` +
  `<div class="wv-favs" hidden></div><div class="wv-tray" hidden></div>` +
  `<div class="wv-head"><div class="hw-row hw-cols wv-cols"></div></div><div class="wv-rows"></div>`;

// Drag and drop, within a view: drag a row to reorder it or move it into another section: drop on
// a row (above or below its middle), on a section header (its top third: just above the
// section, so out of it; the rest: the top of that section) or on the empty space (the end).
// Drop it on one of the list chips that appear over the header and it moves to that list. Drag
// a section header to move the whole section (its symbols with it).

// A section's header and the symbols under it: [start, end) in list.symbols.
function blockOf(symbols, name) {
  const start = symbols.indexOf(SECTION + name);
  let end = start + 1;
  while (end < symbols.length && !isSection(symbols[end])) end++;
  return [start, end];
}

const DROP_MARKS = ["drop-into", "drop-over", "lifted"];
// Take the drop indicators off (and, at the end of a drag, the dimming of what was dragged).
function clearDrop(root, marks = DROP_MARKS) {
  for (const el of root.querySelectorAll(marks.map((name) => `.${name}`).join(", "))) el.classList.remove(...marks);
}
const topOf = (el) => el.offsetTop;
const blockEnd = (els, start) => {
  let end = start + 1;
  if (els[start].classList.contains("hw-sec")) while (end < els.length && !els[end].classList.contains("hw-sec")) end++;
  return end;
};

// One list on screen in `root`. `prefs()` holds which list (`active`), its `columns` and
// `widths`; `keep()` saves them. Everything else is shared.
function createView(root, { prefs, keep }) {
  const part = (name) => root.querySelector(`.wv-${name}`);
  const [select, plus, favs, tray, head, cols, rows] = ["select", "plus", "favs", "tray", "head", "cols", "rows"].map(part);
  // The row last opened from the list keeps its highlight when the chart moves elsewhere (a
  // typed symbol, the screener); the chart's own symbol, if it's in the list, is outlined instead.
  let picked = null;
  const held = new HeldOrder();
  let charted = null; // the chart's symbol at the last redraw
  let revealed = ""; // the row last scrolled into view, so a redraw only scrolls when it changes
  const view = { root };

  const list = () => data.lists.find((item) => item.id === prefs().active) || data.lists[0];
  // The chart this view follows: its panel's link colour's, else the active one.
  const chartSymbol = () => actions.chartSymbolFor?.(root) ?? state.home.symbol;
  const columns = () => (prefs().columns || DEFAULT_COLUMNS).filter(offered);
  // Widths you've dragged win over the defaults; double-click a grip to forget one.
  const widthOf = (key) => Math.max(44, (prefs().widths && prefs().widths[key]) || (key === "symbol" ? 84 : parseInt(COLUMNS[key].width, 10)));
  // Columns keep their widths; the last one stretches to the remove button, so it has no grip of
  // its own. When they don't all fit, the list scrolls sideways (the flag and Symbol stay put).
  const setGrid = () => {
    const keys = ["symbol", ...columns()];
    root.style.setProperty("--wl-grid", `16px ${keys.map((key, i) => (i === keys.length - 1 ? `minmax(${widthOf(key)}px, 1fr)` : `${widthOf(key)}px`)).join(" ")} 16px`);
    root.style.setProperty("--wl-sum", `${keys.reduce((sum, key) => sum + widthOf(key), 32)}px`);
    root.style.setProperty("--wl-gaps", keys.length + 1);
  };

  // ---------- rendering ----------

  async function openPicker() {
    const chosen = await pickWatchlist({
      state: () => ({
        lists: data.lists.map((each) => ({ id: each.id, name: each.name, count: symbolsOf(each).length, flagged: each.id === FLAGGED, fav: favorites().includes(each.id) })),
        active: list().id,
      }),
      favorite: toggleFavorite,
      reorder: (from, to) => {
        data.lists.splice(to, 0, ...data.lists.splice(from, 1));
        save();
        renderWatchlists();
      },
      recent: data.recent || [],
      rename: (id, name) => {
        data.lists.find((each) => each.id === id).name = name;
        save();
        renderWatchlists();
      },
      duplicate: (id) => {
        const at = data.lists.findIndex((each) => each.id === id);
        const copy = { id: `l${Date.now().toString(36)}`, name: `${data.lists[at].name} copy`, symbols: [...data.lists[at].symbols] };
        if (data.lists[at].collapsed) copy.collapsed = [...data.lists[at].collapsed];
        data.lists.splice(at + 1, 0, copy);
        save();
        renderWatchlists();
      },
      remove: async (id) => {
        const gone = data.lists.find((each) => each.id === id);
        if (data.lists.length === 1) return toast("Keep at least one list");
        const sure = await confirmDialog({
          title: `Delete “${gone.name}”?`, message: `The list and its ${symbolsOf(gone).length} symbols are removed.`, ok: "Delete list", danger: true,
        });
        if (!sure) return;
        data.lists = data.lists.filter((each) => each.id !== id);
        if (data.active === id) data.active = data.lists[0].id; // other views fall back to the first
        save();
        renderWatchlists();
      },
    });
    if (!chosen) return;
    if (chosen.id) switchList(chosen.id);
    if (chosen.action) menu(chosen.action);
  }

  function renderFavorites() {
    const ids = favorites();
    favs.hidden = !ids.length;
    favs.innerHTML = ids.map((id) => {
      const each = data.lists.find((item) => item.id === id);
      return `<button type="button" class="fav${id === list().id ? " on" : ""}" data-id="${escapeHtml(id)}" data-list="${escapeHtml(id)}" title="${escapeHtml(each.name)} · ${symbolsOf(each).length}">` +
        `${id === FLAGGED ? FLAG_SVG : `<span>${escapeHtml(chipLabel(each.name))}</span>`}</button>`;
    }).join("");
  }

  function bindFavorites() {
    let press = null;
    const chipsOf = () => [...favs.querySelectorAll(".fav")];
    // While a chip is held the others slide aside to open its landing slot.
    const startDrag = () => {
      const chips = chipsOf();
      const from = chips.indexOf(press.chip);
      Object.assign(press, {
        drag: true, chips, from, at: from, scroll0: favs.scrollLeft,
        step: chips.length > 1 ? chips[1].offsetLeft - chips[0].offsetLeft : 38,
      });
      press.chip.classList.add("held");
      favs.classList.add("sorting");
    };
    const shift = (chips, from, at, step) => chips.forEach((chip, i) => {
      if (i === from) return;
      const slot = from < at && i > from && i <= at ? i - 1 : from > at && i >= at && i < from ? i + 1 : i;
      chip.style.transform = slot === i ? "" : `translateX(${(slot - i) * step}px)`;
    });
    favs.addEventListener("pointerdown", (event) => {
      const chip = event.target.closest(".fav");
      if (!chip || event.button !== 0) return;
      press = { chip, id: chip.dataset.id, x: event.clientX, y: event.clientY, drag: false };
      press.timer = setTimeout(() => { if (press) startDrag(); }, 280);
      chip.setPointerCapture(event.pointerId);
    });
    favs.addEventListener("pointermove", (event) => {
      if (!press) return;
      if (!press.drag) {
        if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < 6) return;
        clearTimeout(press.timer);
        startDrag();
      }
      const edge = favs.getBoundingClientRect();
      if (event.clientX < edge.left + 20) favs.scrollLeft -= 10;
      else if (event.clientX > edge.right - 20) favs.scrollLeft += 10;
      const { chips, from, step, chip } = press;
      const dx = event.clientX - press.x + favs.scrollLeft - press.scroll0;
      chip.style.transform = `translateX(${dx}px) scale(1.1)`;
      press.at = Math.max(0, Math.min(chips.length - 1, Math.round((chip.offsetLeft + dx - chips[0].offsetLeft) / step)));
      shift(chips, from, press.at, step);
    });
    const end = (event) => {
      if (!press) return;
      const { chip, id, drag, from, at, step } = press;
      clearTimeout(press.timer);
      press = null;
      if (!drag) return event.type === "pointerup" ? switchList(id) : undefined;
      // A drag that ends isn't a click: swallow the click the release would send.
      window.addEventListener("click", (click) => { click.stopPropagation(); click.preventDefault(); }, { capture: true, once: true });
      const done = () => { favs.classList.remove("sorting"); for (const each of views) each.renderFavorites(); };
      if (event.type !== "pointerup" || at === from) {
        chip.classList.remove("held");
        chip.style.transform = "";
        shift(chipsOf(), -1, -1, step);
        return setTimeout(done, 180);
      }
      const order = favorites().filter((each) => each !== id);
      order.splice(at, 0, id);
      data.favorites = order;
      save();
      chip.classList.replace("held", "settling");
      chip.style.transform = `translateX(${(at - from) * step}px)`;
      setTimeout(done, 180);
    };
    favs.addEventListener("wheel", (event) => {
      if (favs.scrollWidth <= favs.clientWidth || Math.abs(event.deltaY) < Math.abs(event.deltaX)) return;
      favs.scrollLeft += event.deltaY;
      event.preventDefault();
    }, { passive: false });
    favs.addEventListener("pointerup", end);
    favs.addEventListener("pointercancel", end);
    favs.addEventListener("contextmenu", (event) => {
      const chip = event.target.closest(".fav");
      if (!chip) return;
      openMenu(event, [{ label: "Remove from favorites", run: () => toggleFavorite(chip.dataset.id) }]);
    });
  }

  function switchList(id) {
    if (id === list().id) return;
    data.recent = [id, list().id, ...(data.recent || [])].filter((each, i, all) => all.indexOf(each) === i).slice(0, 8);
    prefs().active = id;
    picked = null;
    save();
    keep();
    view.render();
  }

  // The list button's dropdown: a few recent lists to jump between, and "Open list…" for all of them.
  function openDropdown(event) {
    const box = event.currentTarget.getBoundingClientRect();
    const byId = new Map(data.lists.map((each) => [each.id, each]));
    const active = list().id;
    const ids = [...new Set([active, ...(data.recent || []), ...data.lists.map((each) => each.id)])].filter((id) => byId.has(id)).slice(0, 5);
    const flags = active === FLAGGED;
    openMenu({ clientX: box.left, clientY: box.bottom + 4, preventDefault() {} }, [
      { heading: "Recently used" },
      ...ids.map((id) => ({ label: `${byId.get(id).name} · ${symbolsOf(byId.get(id)).length}`, checked: id === active, run: () => switchList(id) })),
      { label: "Open list…", hint: "⇧W", run: openPicker },
      { label: favorites().includes(active) ? "Remove from favorites" : "Add to favorites", run: () => toggleFavorite(active) },
      "-",
      { label: "New list…", run: () => menu("new") },
      !flags && { label: "Rename list…", run: () => menu("rename") },
      { label: "Import from TradingView…", run: () => menu("import") },
      "-",
      { label: flags ? "Clear all flags…" : "Delete list…", danger: true, run: () => menu("delete") },
    ], event.currentTarget);
  }

  function render() {
    const shown = list();
    select.innerHTML = `<span>${escapeHtml(shown.name)} · ${symbolsOf(shown).length}</span><i aria-hidden="true">▾</i>`;
    renderFavorites();
    renderRows();
    loadQuotes(symbolsOf(shown));
  }

  function renderHeader(shown) {
    const keys = ["symbol", ...columns()];
    const sort = shown.sort || {};
    const arrow = (key) => (sort.key === key ? `<i class="sort-arrow">${sort.dir === "asc" ? "▲" : "▼"}</i>` : "");
    cols.innerHTML =
      `<span class="fl" title="Flag: click a row's flag to mark it">${FLAG_SVG}</span>` +
      `<span data-sort="symbol" data-col="symbol">Symbol${arrow("symbol")}${keys.length > 1 ? gripHtml(false) : ""}</span>` +
      columns().map((key) => `<span data-sort="${key}" data-col="${key}" draggable="true"${COLUMNS[key].title ? ` title="${escapeHtml(COLUMNS[key].title)}"` : ""}>${key === "buzz" ? buzzLabel({ session: buzzSession() }) : COLUMNS[key].label}${arrow(key)}${key === keys[keys.length - 1] ? "" : gripHtml(false)}</span>`).join("") +
      `<span></span>`;
    setGrid();
  }

  // Click a header: descending first for numbers (A–Z for symbols), then flipped, then off. The
  // sort belongs to the list, so every view of it follows.
  function cycleSort(key) {
    const shown = list();
    const first = key === "symbol" || COLUMNS[key]?.left ? "asc" : "desc";
    const sort = shown.sort;
    if (!sort || sort.key !== key) shown.sort = { key, dir: first };
    else if (sort.dir === first) shown.sort = { key, dir: first === "asc" ? "desc" : "asc" };
    else delete shown.sort;
    save();
    renderRows();
  }

  function rowHtml(symbol, chart, mine) {
    const quote = quotes.get(symbol);
    const cls = quote ? (quote.change >= 0 ? "up" : "down") : "";
    const scanned = latestDeck && latestDeck.has(ticker(symbol));
    const mark = ticker(symbol) === mine ? " active" : ticker(symbol) === chart ? " found" : "";
    return `<div class="hw-row${mark}" data-symbol="${escapeHtml(symbol)}" draggable="true">` +
      flagCell(symbol) +
      `<span class="sym">${escapeHtml(ticker(symbol))}${scanned ? `<i class="in-scan" title="In the latest scan"></i>` : ""}</span>` +
      columns().map((key) => {
        const col = COLUMNS[key];
        return `<span class="num ${col.signed ? cls : ""}${col.left ? " l" : ""}"${col.left && quote?.industry ? ` title="${escapeHtml(quote.industry)}"` : ""}>${quote ? col.text(quote) : key === "last" ? "—" : ""}</span>`;
      }).join("") +
      `<button class="hw-x" data-remove="${escapeHtml(symbol)}" title="Remove from list">×</button></div>`;
  }

  function renderOwnRows() {
    const shown = list();
    if (columns().some((key) => FUNDAMENTAL_KEYS.includes(key))) ensureSummaries(symbolsOf(shown), null, renderOwnRows);
    watchViews();
    const chart = ticker(chartSymbol());
    // A symbol opened from elsewhere, not by working through this list: sort by prices now.
    if (chart !== charted && chart !== picked) held.release();
    charted = chart;
    const listed = new Set(symbolsOf(shown).map(ticker));
    if (!picked || !listed.has(picked)) picked = listed.has(chart) ? chart : null;
    const collapsed = new Set(shown.collapsed || []);
    renderHeader(shown);
    rows.innerHTML = shown.symbols.length ? groups(shown, held).map((group) =>
      (group.name === null ? "" :
        `<div class="hw-sec${collapsed.has(group.name) ? " collapsed" : ""}" data-section="${escapeHtml(group.name)}" draggable="true" title="${collapsed.has(group.name) ? "Click to expand" : "Click to collapse"}">` +
        `<i class="caret"><svg viewBox="0 0 12 12"><path d="M2.5 4.5 6 8l3.5-3.5"/></svg></i><span>${escapeHtml(group.name)}</span><em>${group.symbols.length}${collapsed.has(group.name) && group.symbols.length ? " hidden" : ""}</em>` +
        `<button class="hw-x" data-remove-section="${escapeHtml(group.name)}" title="Remove section (keeps its symbols)">×</button></div>`) +
      (collapsed.has(group.name) ? "" : group.symbols.map((symbol) => rowHtml(symbol, chart, picked)).join(""))).join("")
      : "";
    if (!shown.symbols.length && document.body.classList.contains("panels")) {
      rows.innerHTML = shown.id === FLAGGED
        ? '<div class="pn-empty">Press Shift+F to flag the chart symbol.</div>'
        : '<div class="pn-empty">This list is empty.<button class="mini">＋ Add symbols</button></div>';
      rows.querySelector("button")?.addEventListener("click", askSymbols);
    }
    // Scroll to the outlined or active row only when it changes: a redraw for a flag or a price
    // keeps the list where you left it.
    const found = rows.querySelector(".found") || rows.querySelector(".active");
    const reveal = found ? `${shown.id}|${found.dataset.symbol}` : "";
    if (found && reveal !== revealed) {
      const across = rows.scrollLeft;
      found.scrollIntoView({ block: "nearest" });
      rows.scrollLeft = across;
    }
    revealed = reveal;
  }

  function refreshRow(symbol, directionOf, only = null) {
    const quote = quotes.get(symbol);
    const row = quote && rows.querySelector(`.hw-row[data-symbol="${CSS.escape(symbol)}"]`);
    if (!row) return;
    const cells = row.querySelectorAll(".num");
    columns().forEach((key, i) => {
      const col = COLUMNS[key];
      if (col.left || !cells[i] || (only && !only.includes(key))) return;
      flashCell(cells[i], col.text(quote), directionOf(key));
      if (col.signed) {
        cells[i].classList.toggle("up", quote.change >= 0);
        cells[i].classList.toggle("down", quote.change < 0);
      }
    });
  }

  // ---------- editing ----------

  async function askSymbols() {
    const text = await askSymbolsPanel({ listName: list().name });
    if (text) addSymbols(text, list().id);
  }

  // Removing a section keeps its symbols: they join the section above.
  function removeSection(name) {
    const shown = list();
    shown.symbols = shown.symbols.filter((entry) => entry !== SECTION + name);
    shown.collapsed = (shown.collapsed || []).filter((item) => item !== name);
    save();
    renderWatchlists();
  }

  function toggleSection(name) {
    const shown = list();
    const collapsed = new Set(shown.collapsed || []);
    collapsed.has(name) ? collapsed.delete(name) : collapsed.add(name);
    shown.collapsed = [...collapsed];
    save();
    renderRows();
  }

  function step(delta) {
    const symbols = shownSymbols(list(), held);
    if (!symbols.length) return;
    // From the chart's symbol, or the highlighted row when the chart is on one not in the list.
    let at = symbols.findIndex((symbol) => ticker(symbol) === ticker(chartSymbol()));
    if (at < 0) at = symbols.findIndex((symbol) => ticker(symbol) === picked);
    const next = at < 0 ? 0 : at + delta;
    if (next < 0 || next >= symbols.length) return toast(next < 0 ? "Top of the list" : "End of the list");
    picked = ticker(symbols[next]);
    actions.openSymbol(symbols[next], { from: root });
  }

  function neighbors(offsets) {
    const symbols = shownSymbols(list(), held);
    const at = symbols.findIndex((symbol) => ticker(symbol) === ticker(chartSymbol()));
    if (at < 0) return [];
    return offsets.map((offset) => symbols[at + offset]).filter(Boolean);
  }

  async function menu(action) {
    const shown = list();
    if (action.startsWith("col:")) {
      const key = action.slice(4);
      const now = columns();
      prefs().columns = now.includes(key) ? now.filter((item) => item !== key) : [...now, key];
      if (shown.sort && !prefs().columns.includes(shown.sort.key) && shown.sort.key !== "symbol") delete shown.sort;
    } else if (action === "section") {
      const name = await promptDialog({ title: "Add a section", placeholder: "Section name", ok: "Add" });
      if (!name || !name.trim()) return;
      shown.symbols.push(SECTION + name.trim().replace(/,/g, " "));
    } else if (action === "new") {
      const id = await newWatchlist();
      if (!id) return;
      prefs().active = id;
    } else if (shown.id === FLAGGED && action === "rename") {
      return toast("Flagged is built in");
    } else if (shown.id === FLAGGED && action === "delete") {
      if (!shown.symbols.length || !(await confirmDialog({ title: `Clear all ${shown.symbols.length} flags?`, ok: "Clear flags", danger: true }))) return;
      shown.symbols = [];
      actions.flagsChanged();
    } else if (action === "rename") {
      const name = await promptDialog({ title: "Rename watchlist", value: shown.name, ok: "Rename" });
      if (!name || !name.trim()) return;
      shown.name = name.trim();
    } else if (action === "delete") {
      if (data.lists.length === 1) return toast("Keep at least one list");
      const sure = await confirmDialog({
        title: `Delete “${shown.name}”?`, message: `The list and its ${symbolsOf(shown).length} symbols are removed.`, ok: "Delete list", danger: true,
      });
      if (!sure) return;
      data.lists = data.lists.filter((item) => item.id !== shown.id);
      if (data.active === shown.id) data.active = data.lists[0].id;
      prefs().active = data.lists[0].id;
    } else if (action === "import") {
      const text = await promptDialog({
        title: "Import from TradingView", message: "Paste a watchlist export (the .txt contents), or tickers separated by commas.",
        multiline: true, ok: "Import", hint: "Ctrl+Enter imports",
      });
      if (!text) return;
      const symbols = parseTradingView(text).map((token) => (token.startsWith("NYSEARCA:") ? token.replace("NYSEARCA:", "AMEX:") : token));
      const added = symbols.filter((entry) => !shown.symbols.includes(entry));
      shown.symbols.push(...added);
      const count = added.filter((entry) => !isSection(entry)).length;
      toast(`Imported ${count} symbol${count === 1 ? "" : "s"} into ${shown.name}`);
    }
    save();
    keep();
    renderWatchlists();
  }

  function listItems() {
    const shown = list();
    return [
      { heading: shown.name },
      shown.id !== FLAGGED && { label: "Add symbols…", run: askSymbols },
      { label: "Add section…", run: () => menu("section") },
      { label: favorites().includes(shown.id) ? "Remove from favorites" : "Add to favorites", run: () => toggleFavorite(shown.id) },
    ];
  }

  // Right-click a column header: sort, hide, reset its width, tick columns, reset them all.
  function headerMenu(event, key) {
    const shown = list();
    const asc = key === "symbol" || COLUMNS[key]?.left;
    const sorts = !key ? [] : [[asc ? "A–Z" : "Low–high", "asc"], [asc ? "Z–A" : "High–low", "desc"]].map(([label, dir]) => ({
      label: `Sort ${label}`, checked: shown.sort?.key === key && shown.sort.dir === dir,
      run: () => { shown.sort = { key, dir }; held.release(); save(); renderRows(); },
    }));
    if (key && shown.sort?.key === key) sorts.push({ label: "Clear sort", run: () => { delete shown.sort; save(); renderRows(); } });
    openMenu(event, columnItems({
      label: !key ? "Columns" : key === "symbol" ? "Symbol" : COLUMNS[key].label, sorts,
      hide: key && key !== "symbol" && (() => menu(`col:${key}`)),
      resetWidth: key && prefs().widths?.[key] && (() => { delete prefs().widths[key]; save(); keep(); view.render(); }),
      columns: Object.entries(COLUMNS).filter(([each]) => offered(each)).map(([each, col]) => ({
        label: col.label, checked: columns().includes(each), run: () => menu(`col:${each}`),
      })),
      reset: () => { delete prefs().columns; delete prefs().widths; save(); keep(); view.render(); },
    }));
  }

  // ---------- drag and drop ----------

  let dragged = null; // the list entry being dragged
  let draggedSection = null; // or the section's name
  // While a row or section is held the rows below slide aside to open its landing slot. Rows are
  // measured by layout (offsetTop), not by where a slide has put them, so the target can't flicker.
  let lift = null; // { els: the list's rows and headers, start, end: the held block, before: where it lands }
  const contentY = (event) => event.clientY - rows.getBoundingClientRect().top + rows.scrollTop + rows.offsetTop;

  function slide(before) {
    const { els, start, end } = lift;
    const t = before ? els.indexOf(before) : els.length;
    lift.before = before;
    const room = (end < els.length ? topOf(els[end]) : topOf(els[end - 1]) + els[end - 1].offsetHeight) - topOf(els[start]);
    els.forEach((el, i) => {
      const shift = t > end && i >= end && i < t ? -room : t < start && i >= t && i < start ? room : 0;
      el.style.transform = shift ? `translateY(${shift}px)` : "";
    });
  }

  // Where a drop at this pointer goes: { index, before: the element it lands in front of (null:
  // the end), mark(): extra highlight } or null.
  function dropTarget(event) {
    const shown = list();
    if (draggedSection != null) return sectionTarget(event, shown);
    const { els } = lift;
    const y = contentY(event);
    const without = shown.symbols.filter((entry) => entry !== dragged);
    const hit = els.find((el) => y < topOf(el) + el.offsetHeight);
    if (!hit) return { index: without.length, before: null, mark() {} };
    if (hit.dataset.symbol != null) {
      if (hit.dataset.symbol === dragged) return null;
      const after = y > topOf(hit) + hit.offsetHeight / 2;
      return { index: without.indexOf(hit.dataset.symbol) + (after ? 1 : 0), before: after ? hit.nextElementSibling : hit, mark() {} };
    }
    // A header's top third is just above the section (out of it), the rest the top of it.
    const above = y < topOf(hit) + hit.offsetHeight / 3;
    const at = without.indexOf(SECTION + hit.dataset.section);
    return {
      index: above ? at : at + 1, before: above ? hit : hit.nextElementSibling,
      mark: () => !above && hit.classList.add("drop-into"),
    };
  }

  // A section goes before or after another (by where the pointer is in its block), or to the end.
  function sectionTarget(event, shown) {
    const [start, end] = blockOf(shown.symbols, draggedSection);
    const without = [...shown.symbols.slice(0, start), ...shown.symbols.slice(end)];
    const { els } = lift;
    const y = contentY(event);
    const hit = els.find((el) => y < topOf(el) + el.offsetHeight);
    const none = { index: without.length, before: null, mark() {} };
    if (!hit) return none;
    let at = els.indexOf(hit);
    while (at >= 0 && !els[at].classList.contains("hw-sec")) at--;
    const first = els.findIndex((el) => el.classList.contains("hw-sec"));
    if (at < 0) return { index: blockOf(without, els[first].dataset.section)[0], before: els[first], mark() {} }; // symbols above the first section
    const header = els[at];
    if (header.dataset.section === draggedSection) return null;
    const last = blockEnd(els, at);
    const after = y > (topOf(header) + topOf(els[last - 1]) + els[last - 1].offsetHeight) / 2;
    const [from, to] = blockOf(without, header.dataset.section);
    return { index: after ? to : from, before: after ? els[last] || null : header, mark() {} };
  }

  function bindDrag() {
    const endDrag = () => {
      dragged = null;
      draggedSection = null;
      tray.hidden = true;
      if (lift) {
        for (const el of lift.els) el.style.transform = "";
        lift = null;
      }
      rows.classList.remove("sorting");
      clearDrop(root, [...DROP_MARKS, "dragging"]);
    };
    rows.addEventListener("dragstart", (event) => {
      const row = event.target.closest(".hw-row[data-symbol]");
      const section = !row && event.target.closest(".hw-sec");
      if (!row && !section) return;
      if (row) dragged = row.dataset.symbol;
      else draggedSection = section.dataset.section;
      event.dataTransfer.effectAllowed = "copyMove";
      event.dataTransfer.setData("text/plain", row ? ticker(dragged) : section.dataset.section);
      const els = [...rows.children];
      const start = els.indexOf(row || section);
      lift = { els, start, end: blockEnd(els, start), before: undefined };
      // Hide the held rows once the browser has taken its drag picture of them.
      setTimeout(() => {
        if (!lift) return;
        rows.classList.add("sorting");
        lift.els.slice(lift.start, lift.end).forEach((el) => el.classList.add("lifted"));
      }, 0);
      // A symbol can also be dropped on another watchlist: a favorite's circle, or the tray.
      const others = data.lists.filter((each) => each.id !== list().id && each.id !== FLAGGED);
      const loose = others.filter((each) => !favorites().includes(each.id));
      tray.hidden = !row || !loose.length;
      tray.style.top = favs.hidden ? "" : `${favs.offsetTop + favs.offsetHeight + 6}px`;
      tray.innerHTML = `<span>Move to</span>` + loose.map((each) =>
        `<button data-list="${escapeHtml(each.id)}">${escapeHtml(each.name)}</button>`).join("");
    });
    // Rows sliding under a still pointer make the browser enter a new element: accept it too, or
    // a release right then would be refused.
    rows.addEventListener("dragenter", (event) => { if (lift) event.preventDefault(); });
    rows.addEventListener("dragover", (event) => {
      if (!lift || (dragged == null && draggedSection == null)) return;
      const target = dropTarget(event);
      clearDrop(rows, ["drop-into"]);
      if (!target) return slide(lift.start < lift.els.length ? lift.els[lift.start] : null);
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      if (target.before !== lift.before) slide(target.before);
      target.mark();
    });
    rows.addEventListener("drop", (event) => {
      if (!lift || (dragged == null && draggedSection == null)) return;
      const target = dropTarget(event);
      const entry = dragged;
      const section = draggedSection;
      const moving = lift.els[lift.start];
      endDrag();
      if (!target) return;
      event.preventDefault();
      const shown = list();
      if (section != null) {
        const [start, end] = blockOf(shown.symbols, section);
        const block = shown.symbols.slice(start, end);
        const without = [...shown.symbols.slice(0, start), ...shown.symbols.slice(end)];
        without.splice(target.index, 0, ...block);
        shown.symbols = without;
        save();
        return renderRows();
      }
      let at = target.index;
      if (shown.sort) {
        // A sorted list has no hand order to change: keep the order on screen, drop the sort,
        // and place the symbol where the gap was.
        let next = target.before;
        if (next === moving) next = moving.nextElementSibling;
        shown.symbols = groups(shown, held).flatMap((group) => (group.name === null ? group.symbols : [SECTION + group.name, ...group.symbols]));
        delete shown.sort;
        const rest = shown.symbols.filter((item) => item !== entry);
        const ahead = next && (next.dataset.symbol ?? SECTION + next.dataset.section);
        at = ahead == null ? rest.length : rest.indexOf(ahead);
        if (at < 0) at = rest.length;
        toast("Sort cleared: the list keeps the order you set");
      }
      const without = shown.symbols.filter((item) => item !== entry);
      without.splice(at, 0, entry);
      shown.symbols = without;
      save();
      renderRows();
    });
    rows.addEventListener("dragend", endDrag);
    // A list to drop a symbol on: the tray's buttons and the favorites' circles. ⌥ copies.
    const dropOn = (zone, selector) => {
      zone.addEventListener("dragenter", (event) => { if (dragged != null && event.target.closest(selector)) event.preventDefault(); });
      zone.addEventListener("dragover", (event) => {
        const chip = event.target.closest(selector);
        clearDrop(zone, ["drop-over"]);
        if (!chip || dragged == null || chip.dataset.list === list().id || chip.dataset.list === FLAGGED) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = event.altKey ? "copy" : "move";
        chip.classList.add("drop-over");
      });
      zone.addEventListener("dragleave", (event) => {
        if (!zone.contains(event.relatedTarget)) clearDrop(zone, ["drop-over"]);
      });
      zone.addEventListener("drop", (event) => {
        const chip = event.target.closest(selector);
        const entry = dragged;
        endDrag();
        if (!chip || entry == null || chip.dataset.list === list().id || chip.dataset.list === FLAGGED) return;
        event.preventDefault();
        moveSymbol(entry, chip.dataset.list, event.altKey, list());
      });
    };
    dropOn(tray, "[data-list]");
    dropOn(favs, ".fav");
  }

  // ---------- binding ----------

  // The view you press, right-click or type in becomes the one the keys and menus act on.
  for (const type of ["pointerdown", "contextmenu", "focusin"]) root.addEventListener(type, () => { current = view; }, true);
  bindDrag();
  bindFavorites();
  select.addEventListener("click", openDropdown);
  rows.addEventListener("pointerover", (event) => {
    const row = event.target.closest(".hw-row[data-symbol]");
    if (row) warmSymbol(row.dataset.symbol);
  });
  // The list's own actions: right-click the list name or the empty part of the list.
  const listMenuAt = (event) => {
    if (event.shiftKey || event.target.closest(".hw-row[data-symbol]")) return;
    openMenu(event, listItems());
  };
  root.querySelector(".hw-head").addEventListener("contextmenu", listMenuAt);
  plus.addEventListener("click", () => (list().id === FLAGGED ? toast("Flag symbols with Shift+F") : askSymbols()));
  rows.addEventListener("contextmenu", listMenuAt);
  bindColumns(cols, {
    width: widthOf,
    setWidth(key, px, final) {
      prefs().widths = { ...prefs().widths, [key]: px };
      if (px == null) delete prefs().widths[key];
      setGrid();
      if (final) { save(); keep(); }
    },
    move(key, target) {
      if (target === "symbol") return; // Symbol stays first
      prefs().columns = moved(columns(), key, target);
      save();
      keep();
      view.render();
    },
  });
  // The header follows the rows sideways, and a sideways scroll on it scrolls them.
  rows.addEventListener("scroll", () => {
    head.scrollLeft = rows.scrollLeft;
    root.classList.toggle("wl-across", rows.scrollLeft > 0);
  });
  head.addEventListener("wheel", (event) => {
    if (!event.deltaX && !event.shiftKey) return;
    event.preventDefault();
    rows.scrollLeft += event.deltaX || event.deltaY;
  }, { passive: false });
  cols.addEventListener("contextmenu", (event) => {
    const header = event.target.closest("[data-col]");
    if (wantsMenu(event)) headerMenu(event, header ? header.dataset.col : null);
  });
  cols.addEventListener("click", (event) => {
    const header = event.target.closest("[data-sort]");
    if (header) cycleSort(header.dataset.sort);
  });
  rows.addEventListener("click", (event) => {
    const removeSec = event.target.closest("[data-remove-section]");
    if (removeSec) return removeSection(removeSec.dataset.removeSection);
    const section = event.target.closest(".hw-sec");
    if (section) return toggleSection(section.dataset.section);
    const flag = event.target.closest("[data-flag]");
    if (flag) return toggleFlag(flag.dataset.flag);
    const remove = event.target.closest("[data-remove]");
    if (remove) return removeSymbol(remove.dataset.remove, list());
    const row = event.target.closest(".hw-row");
    if (!row) return;
    picked = ticker(row.dataset.symbol);
    actions.openSymbol(row.dataset.symbol, { from: root });
  });

  return Object.assign(view, {
    list, render, renderFavorites, renderRows: renderOwnRows, refreshRow, openPicker, step, neighbors,
    buzzing: () => columns().includes("buzz") || columns().includes("extVol"),
  });
}

// A watchlist for a Panels workspace panel: `prefs` is its own { active, columns, widths }
// (filled from the right panel's when missing), saved by `keep`. `drop()` forgets it.
export function createWatchlistView(prefs, keep) {
  prefs.active ??= data.active;
  if (prefs.columns === undefined && data.columns) prefs.columns = [...data.columns];
  if (prefs.widths === undefined && data.widths) prefs.widths = { ...data.widths };
  const root = document.createElement("div");
  root.className = "wv";
  root.innerHTML = VIEW_HTML;
  const view = createView(root, { prefs: () => prefs, keep });
  views.add(view);
  view.render();
  return {
    root,
    drop() {
      views.delete(view);
      if (current === view) current = null;
      watchViews();
    },
  };
}

export function bindWatchlists() {
  $("details").addEventListener("toggle", (event) => {
    if (event.target.matches(".dt-fund")) store.set("fundamentalsFold", !event.target.open);
  }, true);
  $("details").addEventListener("click", (event) => {
    const button = event.target.closest(".dt-scan");
    if (button) actions.reviewSymbol(button.dataset.run, button.dataset.symbol);
    const industry = event.target.closest(".ind-link");
    if (industry) actions.openIndustry(industry.dataset.industry, detailsData?.symbol);
  });
  main = createView($("side-home"), { prefs: () => data, keep: () => {} });
  views.add(main);
  renderWatchlists();
}
