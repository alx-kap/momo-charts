// The status bar along the foot of Chart mode, with the Panels workspace on (docs/panels.md):
// the market clock and session, the live feed, how current the data is, and the layout, lock
// and settings. Each part opens a small popover upward.
import { $, api, escapeHtml, serverNow } from "./util.js";
import { closeMinute, isSession } from "./earnings.js";
import { liveSetup, liveStatus, onLiveStatus } from "./live.js";
import { toggleLayoutsMenu } from "./layouts.js";

const PRE = 240, OPEN = 570, POST_END = 1200; // minutes after midnight, New York
const DATA_EVERY = 10 * 60_000;
let data = null; // /api/data-status
let failed = false;
let checkedAt = null;
let popped = null; // the part whose popover is open
let timer = 0;

// ---------- the calendar ----------

const plus = (day, n) => { const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const weekday = (day) => new Date(`${day}T12:00:00Z`).getUTCDay();
const dayLabel = (day, opts = { weekday: "short", month: "short", day: "numeric" }) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", ...opts }).replace(",", ""); // "Fri Dec 18"
function nextSession(day) { do day = plus(day, 1); while (!isSession(day)); return day; }

function eastern() {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(serverNow()).map((part) => [part.type, part.value]));
  const seconds = (Number(parts.hour) % 24) * 3600 + Number(parts.minute) * 60 + Number(parts.second);
  return { day: `${parts.year}-${parts.month}-${parts.day}`, seconds, minutes: Math.floor(seconds / 60) };
}

// "5h 18m", "42m", "<1m"
function span(seconds) {
  const m = Math.ceil(seconds / 60);
  return m < 1 ? "<1m" : m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`;
}
const hhmm = (minute) => `${(Math.floor(minute / 60) + 11) % 12 + 1}:${String(minute % 60).padStart(2, "0")}`;
// Within the coming week the weekday says it ("Mon"); further off, the date.
const when = (day, today) => day === today ? "" : `${dayLabel(day, plus(today, 6) >= day ? { weekday: "short" } : undefined)} `;

// [dot, word, detail] for the session now, by the exchange's calendar.
function session(now) {
  const { day, minutes: m, seconds: s } = now;
  const open = isSession(day);
  const close = closeMinute(day);
  const half = close < 960;
  if (open && m >= OPEN && m < close) {
    return ["on", "Open", `${half ? `half day · closes ${hhmm(close)} ` : "closes "}in ${span(close * 60 - s)}`];
  }
  if (open && m >= PRE && m < OPEN) return ["amber", "Pre-market", `opens in ${span(OPEN * 60 - s)}`];
  if (open && m >= close && m < POST_END) return ["amber", "After hours", `ends in ${span(POST_END * 60 - s)}`];
  const next = open && m < PRE ? day : nextSession(day);
  const holiday = !open && weekday(day) % 6 !== 0;
  return ["grey", "Closed", `${holiday ? "holiday · " : ""}opens ${when(next, day)}9:30`];
}

function clockText(now) {
  const t = serverNow().toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit", second: "2-digit" });
  const trading = isSession(now.day) && now.minutes >= PRE && now.minutes < POST_END;
  if (trading) return t.replace(/\s?[AP]M$/, "");
  return `${dayLabel(now.day, { weekday: "short" })} ${t.replace(/:\d\d(\s?[AP]M)$/, "$1")}`;
}

// ---------- the live feed ----------

function feed() {
  const s = liveStatus();
  if (!s || !s.provider) return ["grey", "Live off"];
  if (s.sign_in) return ["amber", "Sign in needed"];
  if (s.state === "live") {
    if (s.simulated) return ["amber", "Simulated"];
    const hours = s.sign_in_by ? (s.sign_in_by * 1000 - Date.now()) / 3_600_000 : null;
    if (hours != null && hours < 24) return ["amber", `Live · sign-in ${Math.max(0, hours).toFixed(0)}h left`];
    return ["on", "Live"];
  }
  return ["amber", s.state === "connecting" ? "Connecting…" : s.state === "down" ? "Reconnecting…" : `Live ${s.state}`];
}

// ---------- the data ----------

const daysOld = (iso) => Math.floor((serverNow() - new Date(iso)) / 86_400_000);
function dataParts() {
  if (failed) return { label: "Data unavailable ↻", stale: true, warn: [] };
  if (!data) return { label: "Daily …", warn: [] };
  const warn = [];
  const { bars, fundamentals, calendar, cot } = data;
  if (fundamentals?.stale) warn.push(`Fundamentals ${daysOld(fundamentals.updated)}d old`);
  if (calendar?.stale) warn.push(`Earnings dates ${daysOld(calendar.updated)}d old`);
  if (cot?.stale) warn.push(`Positioning ${Math.round(daysOld(`${cot.report}T12:00:00Z`) / 7)}w old`);
  return { label: bars ? `Daily · ${dayLabel(bars.date, { month: "short", day: "numeric" })}` : "No daily bars yet", stale: Boolean(bars?.stale), warn };
}

async function loadData() {
  try {
    data = await api("/api/data-status");
    checkedAt = new Date(serverNow()).toISOString();
    failed = false;
  } catch {
    failed = true;
  }
  paint();
}

// ---------- drawing ----------

function paint() {
  const now = eastern();
  $("sb-clock").innerHTML = `<b>${clockText(now)}</b> ET`;
  const [dot, word, detail] = session(now);
  $("sb-session").innerHTML = `<i class="sb-dot ${dot}"></i><b>${word}</b><span class="sb-detail">· ${detail}</span>`;
  const [fdot, ftext] = feed();
  $("sb-live").innerHTML = `<i class="sb-dot ${fdot}"></i>${escapeHtml(ftext)}`;
  const d = dataParts();
  $("sb-data").innerHTML = `<span class="${d.stale ? "sb-warn" : ""}">${escapeHtml(d.label)}</span>` +
    (d.warn.length > 1 ? [`${d.warn.length} delayed`] : d.warn).map((text) => ` <span class="sb-warn">· ${escapeHtml(text)}</span>`).join("");
  if (popped) fill(popped);
}

function hoursRows(today) {
  // This week's sessions (next week's at the weekend).
  let monday = plus(today, 1 - weekday(today));
  if (weekday(today) % 6 === 0) monday = plus(today, weekday(today) === 6 ? 2 : 1);
  return Array.from({ length: 5 }, (_, i) => {
    const day = plus(monday, i);
    const close = closeMinute(day);
    const hours = !isSession(day) ? "Closed · holiday"
      : close < 960 ? `<span class="sb-warn">9:30 – ${hhmm(close)} · half day</span>` : `9:30 – ${hhmm(close)}`;
    return `<div class="sb-row${day === today ? " on" : ""}"><span>${dayLabel(day)}${day === today ? " · today" : ""}</span><span>${hours}</span></div>`;
  }).join("");
}

function liveRows() {
  const s = liveStatus();
  const rows = [];
  if (!s || !s.provider) rows.push(["Feed", "none set up"]);
  else {
    rows.push(["Feed", `${escapeHtml(s.provider)}${s.simulated ? " · simulated, not real prices" : ""}`]);
    rows.push(["State", escapeHtml(s.state === "down" ? "reconnecting" : s.state)]);
    if (s.mode) rows.push(["Mode", s.mode === "stream" ? "streaming" : s.mode === "poll" ? "every second" : escapeHtml(s.mode)]);
    if (s.sign_in_by) {
      const hours = (s.sign_in_by * 1000 - Date.now()) / 3_600_000;
      rows.push(["Sign-in", hours > 48 ? `${Math.floor(hours / 24)}d left` : `${Math.max(0, hours).toFixed(0)}h left`]);
    }
    if (s.error) rows.push(["Last error", escapeHtml(s.error)]);
  }
  return rows.map(([a, b]) => `<div class="sb-row"><span>${a}</span><span>${b}</span></div>`).join("") +
    (liveSetup() ? '<div class="sb-sep"></div><button class="sb-row sb-btn" data-act="live">Live data settings…</button>' : "");
}

function stamp(iso) {
  const at = new Date(iso);
  const day = at.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const time = at.toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
  return `${day === eastern().day ? "today" : dayLabel(day)} ${time}`;
}

function dataRows() {
  if (failed) return `<div class="sb-hint">Could not check for updates.${checkedAt ? " Last checked " + stamp(checkedAt) + " ET." : ""}</div>` +
    '<button class="sb-row sb-btn" data-act="retry">Retry check</button>';
  if (!data) return '<div class="sb-hint">Loading…</div>';
  const { bars, fundamentals, calendar, cot } = data;
  const row = (name, text, stale) => `<div class="sb-row"><span>${name}</span><span class="${stale ? "sb-warn" : ""}">${text}</span></div>`;
  const job = (part) => (part ? `${stamp(part.updated)}${part.stale ? ` · ${daysOld(part.updated)}d old` : ""}` : "not filled");
  const stale = [bars?.stale, fundamentals?.stale, calendar?.stale, cot?.stale].some(Boolean);
  return row("Daily bars", bars ? dayLabel(bars.date) : "none yet", bars?.stale) +
    row("Fundamentals", job(fundamentals), fundamentals?.stale) +
    row("Earnings dates", job(calendar), calendar?.stale) +
    row("Positioning (COT)", cot ? `report ${dayLabel(cot.report)}` : "not filled", cot?.stale) +
    (stale ? '<div class="sb-sep"></div><div class="sb-hint">Amber: missed its scheduled update. Fundamentals and earnings dates update weekdays at 7:30 AM, positioning weekdays at 3:35 PM, daily bars overnight.</div>' : "");
}

function fill(name) {
  const pop = $("sb-pop");
  const html = name === "clock"
    ? `<div class="sb-ttl">Market hours · Eastern</div>${hoursRows(eastern().day)}<div class="sb-sep"></div><div class="sb-hint">Pre-market from 4:00 AM, after hours until 8:00 PM.</div>`
    : name === "live" ? `<div class="sb-ttl">Live prices</div>${liveRows()}`
    : `<div class="sb-ttl">Data</div>${dataRows()}`;
  // The clock ticks every second. Leave focused controls intact between updates.
  if (pop.innerHTML !== html) {
    const focused = pop.contains(document.activeElement) && document.activeElement.dataset.act;
    pop.innerHTML = html;
    if (focused) (pop.querySelector(`[data-act="${focused}"]`) || $("sb-data")).focus();
  }
}

function openPop(name, anchor) {
  const pop = $("sb-pop");
  const again = popped === name;
  closePop();
  if (again) return;
  popped = name;
  fill(name);
  anchor.classList.add("open");
  pop.hidden = false;
  const rect = anchor.getBoundingClientRect();
  pop.style.left = `${Math.max(6, Math.min(rect.left, innerWidth - pop.offsetWidth - 6))}px`;
  pop.style.bottom = `${innerHeight - rect.top + 6}px`;
}

function closePop() {
  popped = null;
  $("sb-pop").hidden = true;
  for (const el of document.querySelectorAll("#statusbar .sb-it.open")) el.classList.remove("open");
}

function tick() {
  clearTimeout(timer);
  if (document.hidden) return;
  paint();
  timer = setTimeout(tick, 1000 - (serverNow().getTime() % 1000) + 5);
}

// ---------- wiring ----------

export function bindStatusBar() {
  const bar = $("statusbar");
  bar.hidden = false;
  // The lock and the scan's progress move down from the top bar.
  $("sb-lock-slot").replaceWith($("ws-lock"));
  // The scan's progress is down here in Chart mode and back in the top bar elsewhere.
  const scan = $("scan-status");
  const slot = $("sb-scan-slot");
  if (scan) {
    const home = document.createComment("scan-status");
    scan.before(home);
    const place = () => {
      const down = document.body.classList.contains("ws-active") && !document.body.classList.contains("practice");
      if (down && scan.parentElement !== bar) slot.after(scan);
      else if (!down && scan.parentElement === bar) home.after(scan);
    };
    new MutationObserver(place).observe(document.body, { attributes: true, attributeFilter: ["class"] });
    place();
  }
  // The layout's name, as the layouts button shows it.
  const name = $("layouts-name");
  const showName = () => {
    $("sb-layout-name").textContent = (name.textContent || "Layouts") + ($("layouts-save").hidden ? "" : " •");
  };
  new MutationObserver(showName).observe($("layouts-save"), { attributes: true, attributeFilter: ["hidden"] });
  new MutationObserver(showName).observe(name, { childList: true, characterData: true, subtree: true });
  showName();

  bar.addEventListener("click", (event) => {
    const it = event.target.closest(".sb-it");
    if (!it) return;
    if (it.id === "sb-layout") { closePop(); toggleLayoutsMenu(it); return; }
    if (it.id === "sb-settings") { closePop(); document.dispatchEvent(new CustomEvent("momo:open-settings", { detail: "symbol" })); return; }
    if (it.dataset.pop) { event.stopPropagation(); openPop(it.dataset.pop, it); }
  });
  $("sb-pop").addEventListener("click", (event) => {
    if (event.target.closest('[data-act="retry"]')) loadData();
    if (event.target.closest('[data-act="live"]')) {
      closePop();
      document.dispatchEvent(new CustomEvent("momo:open-settings", { detail: "live" }));
    }
  });
  document.addEventListener("pointerdown", (event) => {
    if (popped && !event.target.closest("#sb-pop, #statusbar")) closePop();
  });
  addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !popped) return;
    document.querySelector("#statusbar .sb-it.open")?.focus();
    closePop();
  });
  onLiveStatus(paint);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) { loadData(); tick(); } });
  setInterval(loadData, DATA_EVERY);
  loadData();
  tick();
}
