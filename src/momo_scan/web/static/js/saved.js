// The browser's side of synced.js: the account's documents, kept in this browser and on the
// server. Changes from this browser's other tabs arrive at once; another computer's when this
// window gets the focus, or when either saves.

import { api, store, toast } from "./util.js";
import { Synced } from "./synced.js";

const tab = Math.random().toString(36).slice(2, 10);
const channel = "BroadcastChannel" in window ? new BroadcastChannel("momo-saved") : null;
const docs = new Map(); // key -> { doc, leaving }
const KEEPALIVE_BYTES = 60_000; // the most a browser sends from a page that is closing
let closing = false;

// `label` names it in messages; `leaving()` runs before the page closes, for a last change.
export function savedDoc(key, { label, leaving = () => {}, ...options }) {
  const unsent = `unsent.${key}.`;
  const names = { value: key, version: `${key}.version`, unsent: unsent + tab };
  const url = (query) => `/api/settings/${key}?${new URLSearchParams(query)}`;
  const io = {
    get: (version) => api(url({ version })),
    put: (base, body) => api(url({ base }), { method: "PUT", body, keepalive: closing && body.length < KEEPALIVE_BYTES }),
    read: (name) => store.get(names[name], null),
    write: (name, value) => {
      try { store.set(names[name], value); } catch {} // the browser's storage is full: the server still gets it
    },
    remove: (name) => localStorage.removeItem(`momo.${names[name]}`),
    leftovers: () => Object.keys(localStorage).filter((name) => name.startsWith(`momo.${unsent}`)).map((name) => {
      const { base = null, value = null } = store.get(name.slice(5), null) || {};
      return { base, value, drop: () => localStorage.removeItem(name) };
    }).filter(({ value }) => value),
    later: (ms, fn) => { const timer = setTimeout(fn, ms); return () => clearTimeout(timer); },
    now: () => new Date().toISOString(),
    saved: () => channel?.postMessage(key),
    failed: (error, again) => toast(`Couldn't save ${label}: ${error.message}${again ? ". Trying again" : ""}`, 4000),
  };
  const doc = new Synced({ io, ...options });
  docs.set(key, { doc, leaving });
  return doc;
}

channel?.addEventListener("message", ({ data }) => docs.get(data)?.doc.pull());

let looked = 0;
function look() {
  if (document.hidden || Date.now() - looked < 2000) return;
  looked = Date.now();
  for (const { doc } of docs.values()) doc.pull();
}
window.addEventListener("focus", look);
window.addEventListener("online", look);
document.addEventListener("visibilitychange", look);
window.addEventListener("pagehide", () => {
  closing = true;
  for (const { doc, leaving } of docs.values()) {
    leaving();
    doc.send();
  }
});
window.addEventListener("pageshow", () => { closing = false; });
