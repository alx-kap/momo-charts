export const $ = (id) => document.getElementById(id);

// The time, by the server's clock: a computer's own clock can be wrong, and the market's
// sessions must not depend on it. The server's Date header sets the offset (to the second).
let clockOffset = 0;
let clockTried = false;
export const serverNow = () => new Date(Date.now() + clockOffset);
// False until the first sync has answered (or failed): a live bar placed by time waits for it.
export const clockKnown = () => clockTried;
export async function syncClock() {
  try {
    const sent = Date.now();
    const response = await fetch("/api/health", { cache: "no-store" });
    const date = Date.parse(response.headers.get("date"));
    if (!Number.isNaN(date)) clockOffset = date + 500 - (sent + Date.now()) / 2;
  } catch {}
  clockTried = true;
}
syncClock();
setInterval(syncClock, 600_000);

export const store = {
  get: (key, fallback) => {
    try { const v = localStorage.getItem("momo." + key); return v === null ? fallback : JSON.parse(v); }
    catch { return fallback; }
  },
  set: (key, value) => {
    const text = JSON.stringify(value);
    const before = localStorage.getItem("momo." + key);
    localStorage.setItem("momo." + key, text);
    if (text === before) return;
    if (followed.has(key)) prefsChanged();
    for (const fn of watchers.get(key) || []) fn();
  },
  // Call `fn` whenever one of these keys changes (layouts.js notices chart changes this way).
  watch: (keys, fn) => {
    for (const key of keys) watchers.set(key, [...(watchers.get(key) || []), fn]);
  },
  // These keys follow the account between computers (saved as the "prefs" setting).
  follow: (keys) => {
    for (const key of keys) followed.add(key);
    // Nothing on the server yet, or this browser changed them since: send this browser's. (Not
    // when the server couldn't be asked: its copy may be newer.)
    if (prefsKnown && (!serverPrefs || store.get("prefsSavedAt", "") > (serverPrefs.savedAt || ""))) prefsChanged(false);
  },
};

// Preferences kept in the browser that follow the account: the server's copy is written into
// this browser before any module reads it, unless this browser saved something newer.
const followed = new Set();
const watchers = new Map();
let serverPrefs = null;
let prefsKnown = false; // the server answered at load
let prefsTimer = 0;

function prefsChanged(stamp = true) {
  if (stamp) localStorage.setItem("momo.prefsSavedAt", JSON.stringify(new Date().toISOString()));
  // The server didn't answer at load, so its copy may be newer: keep the change here, and the
  // next load sends it if it's still the newest.
  if (!prefsKnown) return;
  clearTimeout(prefsTimer);
  prefsTimer = setTimeout(() => {
    const savedAt = store.get("prefsSavedAt", "") || new Date().toISOString();
    const values = Object.fromEntries([...followed].map((key) => [key, store.get(key, null)]).filter(([, v]) => v !== null));
    serverPrefs = { savedAt, values };
    api("/api/settings/prefs", { method: "PUT", body: JSON.stringify(serverPrefs) })
      .catch((error) => toast(`Couldn't save settings: ${error.message}`));
  }, 600);
}

// This browser's saved lists, layouts and settings belong to the account that saved them. A
// different account signing in here (a shared computer) starts clean and loads its own from
// the server, instead of syncing the last account's up as its own.
async function claimBrowser() {
  try {
    const response = await fetch("/api/me");
    if (!response.ok) return;
    const { id } = await response.json();
    const owner = localStorage.getItem("momo.account");
    if (owner && JSON.parse(owner) !== id) {
      for (const key of Object.keys(localStorage)) if (key.startsWith("momo.")) localStorage.removeItem(key);
    }
    localStorage.setItem("momo.account", JSON.stringify(id));
  } catch {}
}

async function loadPrefs() {
  try {
    const timeout = new Promise((resolve) => setTimeout(resolve, 1500, null));
    const response = await Promise.race([fetch("/api/settings/prefs"), timeout]);
    if (!response?.ok) return;
    serverPrefs = (await response.json()).value;
    prefsKnown = true;
  } catch {
    return;
  }
  if (!serverPrefs || (serverPrefs.savedAt || "") <= store.get("prefsSavedAt", "")) return;
  for (const [key, value] of Object.entries(serverPrefs.values || {})) localStorage.setItem("momo." + key, JSON.stringify(value));
  localStorage.setItem("momo.prefsSavedAt", JSON.stringify(serverPrefs.savedAt));
}

export const narrow = () => window.matchMedia("(max-width: 820px)").matches;

export function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

export const fmtPrice = (v) => v == null ? "—" : v.toFixed(Math.abs(v) < 1 && v !== 0 ? 4 : 2);
export function fmtBig(v, prefix = "") {
  if (v == null) return "—";
  const units = [[1e12, "T"], [1e9, "B"], [1e6, "M"], [1e3, "K"]];
  for (const [size, unit] of units) if (Math.abs(v) >= size) return prefix + (v / size).toFixed(2) + unit;
  return prefix + v.toFixed(0);
}
export const fmtPct = (v, digits = 2) => v == null ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(digits)}%`;
export const ticker = (symbol) => symbol.split(":").pop();

export async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { "Content-Type": "application/json", "X-Momo": "1", ...(options.headers || {}) },
  });
  if (!response.ok) {
    let detail = response.statusText;
    let data = null;
    try { data = await response.json(); detail = data.detail || detail; } catch {}
    throw Object.assign(new Error(detail), { status: response.status, data });
  }
  return response.json();
}

let toastTimer = null;
export function toast(text, ms = 1600) {
  $("toast").textContent = text;
  $("toast").hidden = false;
  $("toast").classList.remove("show");
  void $("toast").offsetWidth;
  $("toast").classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("toast").hidden = true; }, ms);
}

export function typing(target) {
  return target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT");
}

// Tags are stored lowercase; show the acronyms properly.
export const tagLabel = (tag) => tag.replace(/\bmas\b/g, "MAs").replace(/\b(rs|ma|adr|ep)\b/g, (m) => m.toUpperCase());

await claimBrowser();
await loadPrefs();
