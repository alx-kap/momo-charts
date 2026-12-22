import { $, escapeHtml, store, toast } from "./util.js";
import { loadProfile, profileSnapshot } from "./chartsettings.js";
import { panels, setPanels } from "./rails.js";
import { setSideWidth, sideWidth } from "./sidebar.js";
import { fromOld, panelsOn, setWorkspace, workspaceSnapshot } from "./panels.js";
import { confirmDialog, promptDialog } from "./dialog.js";
import { openMenu, svgIcon } from "./contextmenu.js";
import { savedDoc } from "./saved.js";
import { equal, mergeLayout } from "./synced.js";

// Saved layouts, as TradingView has them: a name for the way the chart is set up. A layout keeps
// the arrangement (one chart or two, their timeframes and sync), each chart's look and
// indicators, and the open panels with the sidebar's width (with the Panels workspace on, the whole
// workspace: docs/panels.md). Not symbols or drawings: those
// follow what you're looking at. The open layout saves as you change things (Autosave, on by
// default); with it off, changes wait for Save. Layouts follow the account; which one is open
// is per computer. Several windows can have the same layout open: each saves only the parts it
// changed, and the newest is applied when a page loads. The Layouts button, beside the split-view one, lists them.

const MAX = 40;
let active = store.get("layoutActive", null);
let autosave = store.get("layoutAutosave", true);
let dirty = false; // the open layout differs from what's saved (autosave off)
let busy = false; // a layout is being applied: its changes aren't edits
let app = null; // main.js: { arrangement(), arrange(snapshot), chartMode() }
let timer = 0;
let applied = null; // the open layout as this window last applied or saved it
let settled = false; // the newest copy of the open layout is on screen (false while loading)
let ready = null; // resolves once the server's layouts are in

function normalise(value) {
  const items = Array.isArray(value?.items) ? value.items.filter((item) => item && item.id && item.data) : [];
  return { items, savedAt: value?.savedAt || "" };
}

// The same layout changed in two windows: each part goes to the one that changed it.
const mergeItem = (base, mine, theirs) => ({
  ...theirs, ...mine,
  name: mine.name === base?.name ? theirs.name : mine.name,
  savedAt: mine.savedAt > theirs.savedAt ? mine.savedAt : theirs.savedAt,
  data: mergeLayout(base?.data, mine.data, theirs.data),
});

const doc = savedDoc("layouts", {
  label: "layouts", normalise, item: mergeItem, delay: 500,
  changed: () => {
    if (active && settled && !find(active)) setActive(null); // deleted in another window
    // Changed in another window: not what's on this screen, so the next load applies it.
    const item = activeItem();
    if (item && settled && applied && !equal(item.data, applied)) store.set("layoutSeen", { id: item.id, savedAt: "" });
    render();
  },
  leaving: () => { if (timer) keepChanges(); }, // a change made in the last moment still goes in
});
const data = doc.value; // { items: [{ id, name, savedAt, data }], savedAt }, changed in place

const find = (id) => data.items.find((item) => item.id === id);
const activeItem = () => (active ? find(active) : null);

const persist = () => doc.save();

export function syncLayouts() {
  const known = activeItem(); // this browser's copy, from before the server answers
  const before = known && { savedAt: known.savedAt, data: structuredClone(known.data) };
  ready = doc.pull().then(() => {
    if (active && !find(active)) setActive(null);
    render();
    return before;
  });
}

// The page has loaded, or came back to Chart mode: if the open layout was changed elsewhere since
// this browser last showed it, show it as it is now, rather than save the old set-up over it.
export async function settleLayout() {
  if (settled || !app || !ready) return;
  const before = await ready;
  const item = activeItem();
  if (settled) return;
  if (item) {
    const seen = store.get("layoutSeen", null);
    const shown = seen?.id === item.id ? seen.savedAt : before?.savedAt;
    if (shown !== item.savedAt || (before && !equal(before.data, item.data))) {
      if (!app.chartMode()) return; // applied when Chart mode opens
      if (!autosave && before && !equal(capture(), before.data)) dirty = true; // unsaved changes stay
      else await apply(item.data);
    }
    applied = structuredClone(item.data);
    if (!dirty) markSeen(item);
  }
  settled = true;
  render();
}

const markSeen = (item) => store.set("layoutSeen", { id: item.id, savedAt: item.savedAt });

// ---------- capturing and applying ----------

const capture = () => ({
  arrangement: app.arrangement(),
  charts: { left: profileSnapshot("chart"), right: profileSnapshot("chart_right") },
  panels: { ...panels(), width: sideWidth() },
  ...(panelsOn() ? { workspace: workspaceSnapshot() } : {}),
});

async function apply(snapshot) {
  busy = true;
  try {
    loadProfile("chart", snapshot.charts.left);
    loadProfile("chart_right", snapshot.charts.right);
    setPanels(snapshot.panels);
    // A layout saved before panels opens as its right panel did.
    if (panelsOn()) setWorkspace(snapshot.workspace || fromOld(snapshot.panels));
    else if (snapshot.panels.width) setSideWidth(snapshot.panels.width);
    await app.arrange(snapshot.arrangement);
  } finally {
    busy = false;
  }
}

// ---------- the open layout ----------

function setActive(id) {
  active = id;
  dirty = false;
  applied = activeItem() ? structuredClone(activeItem().data) : null;
  store.set("layoutActive", id);
  if (activeItem()) markSeen(activeItem());
}

// Something about the chart changed: save it into the open layout, or mark the layout unsaved.
function touch() {
  if (busy || !app || !settled) return;
  clearTimeout(timer);
  timer = setTimeout(() => {
    keepChanges();
    render();
  }, 600);
}

function keepChanges() {
  clearTimeout(timer);
  timer = 0;
  const item = activeItem();
  if (!item || busy || !settled) return;
  const now = capture();
  if (!autosave) dirty = !equal(mergeLayout(null, now, item.data), item.data);
  else if (!equal(mergeLayout(applied, now, applied), applied)) writeInto(item, now, applied);
}

// Save the chart as it is into a layout: only the parts changed since `since`, or all of it. The
// panels' places are kept when this window has no panels.
function writeInto(item, snapshot, since = null) {
  item.data = mergeLayout(since, snapshot, item.data);
  item.savedAt = new Date().toISOString();
  if (item.id === active) {
    dirty = false;
    applied = mergeLayout(null, snapshot, applied);
    // Another window's changes to it aren't on this screen: the next load brings them.
    if (equal(applied, item.data)) markSeen(item);
  }
  persist();
  flashSaved();
}

let savedTimer = 0;
function flashSaved() {
  const mark = $("lm-saved-mark");
  if (!mark) return;
  mark.classList.add("show");
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => mark.classList.remove("show"), 1400);
}

function uniqueName(base) {
  const taken = new Set(data.items.map((item) => item.name.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base} ${n}`.toLowerCase())) return `${base} ${n}`;
}

async function askName(title, value, ok) {
  const answer = await promptDialog({ title, value, placeholder: "Name this layout", ok });
  const name = (answer || "").trim().slice(0, 40);
  return name || null;
}

function add(name, snapshot) {
  const item = { id: Math.random().toString(36).slice(2, 10), name, savedAt: new Date().toISOString(), data: snapshot };
  data.items.push(item);
  persist();
  return item;
}

// ---------- actions ----------

export async function saveAs() {
  if (data.items.length >= MAX) return toast(`Up to ${MAX} layouts`);
  const name = await askName("Save layout as", uniqueName(`Layout ${data.items.length + 1}`), "Save");
  if (!name) return;
  const item = add(uniqueName(name), capture());
  setActive(item.id);
  render();
  toast(`Saved layout “${item.name}”`);
}

export async function openLayout(id) {
  if (!app.chartMode()) await app.toChart(); // from Daily review or Practice
  const item = find(id);
  if (!item || id === active || !app.chartMode()) return;
  if (dirty && !autosave && !(await confirmDialog({
    title: `Leave “${activeItem().name}”?`, message: "It has changes you haven't saved.", ok: "Leave", danger: true,
  }))) return;
  if (autosave) keepChanges(); // a change made in the last moment still goes in
  settled = true;
  setActive(id);
  render();
  await apply(item.data);
  render();
  toast(`Opened “${item.name}”`);
}

async function rename(item) {
  const name = await askName("Rename layout", item.name, "Rename");
  if (!name || name === item.name) return;
  item.name = uniqueName(name);
  persist();
  render();
}

function duplicate(item) {
  if (data.items.length >= MAX) return toast(`Up to ${MAX} layouts`);
  const copy = add(uniqueName(`${item.name} copy`), structuredClone(item.data));
  setActive(copy.id);
  render();
  apply(copy.data).then(() => toast(`Made “${copy.name}”`));
}

async function remove(item) {
  if (!(await confirmDialog({ title: `Delete “${item.name}”?`, message: "The chart stays as it is.", ok: "Delete", danger: true }))) return;
  data.items = data.items.filter((other) => other !== item);
  if (active === item.id) setActive(null);
  persist();
  render();
}

function saveNow() {
  const item = activeItem();
  if (!item) return;
  writeInto(item, capture());
  render();
  toast(`Saved “${item.name}”`);
}

// Ctrl/⌘+S and the save button: save the open layout, or name a new one.
export function saveLayout() {
  if (!app) return;
  return activeItem() ? saveNow() : saveAs();
}

async function revert() {
  const item = activeItem();
  if (!item) return;
  dirty = false;
  applied = structuredClone(item.data);
  await apply(item.data);
  render();
}

// The ⋯ button's menu, or the right-click menu: `at` is a pointer event or a point.
function more(at, item, from) {
  openMenu(at, [
    { label: "Rename…", icon: svgIcon("M4 20h4L19 9l-4-4L4 16z"), run: () => rename(item) },
    { label: "Make a copy", icon: svgIcon("M9 9h10v10H9z", "M5 15V5h10"), run: () => duplicate(item) },
    item.id === active && dirty && !autosave ? { label: "Revert changes", icon: svgIcon("M5 9l-2 3 3 2M3 12a8 8 0 1 0 2-6"), run: revert } : null,
    item.id === active ? null : { label: "Replace with the current chart", icon: svgIcon("M5 12l4 4 10-10"), run: () => { writeInto(item, capture()); render(); toast(`Updated “${item.name}”`); } },
    "-",
    { label: "Delete", danger: true, icon: svgIcon("M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"), run: () => remove(item) },
  ], from);
}

// ---------- the menu ----------

// One quiet line per layout: its name, and the timeframes it shows.
const summary = ({ arrangement: { split, left, right } }) =>
  (split && right.interval !== left.interval ? [left.interval, right.interval] : [left.interval]).join(" · ");

const CHECK = '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7.5l2.8 2.8L11 4.5"/></svg>';

function render() {
  const list = $("lm-saved");
  if (!list) return;
  const item = activeItem();
  const pending = Boolean(item && dirty && !autosave);
  const button = $("layouts-button");
  button.classList.toggle("named", Boolean(item));
  button.classList.toggle("unsaved", pending);
  $("layouts-name").textContent = item ? item.name : "";
  button.title = item ? `Layout “${item.name}”${pending ? " · unsaved changes" : ""}` : "Layouts: saved chart set-ups";
  $("layouts-save").hidden = !pending;
  $("lm-auto").checked = autosave;
  $("lm-auto-row").classList.toggle("off", !item);
  $("lm-save-new").hidden = !data.items.length;
  $("lm-footer").hidden = !data.items.length;
  list.innerHTML = data.items.length ? data.items.map((it) => {
    const on = it.id === active;
    return `<div class="lm-item${on ? " active" : ""}" data-id="${it.id}" tabindex="0" role="button">` +
      `<span class="lm-name"><b>${escapeHtml(it.name)}</b>${on && pending ? '<i class="lm-dot" title="Unsaved changes"></i>' : ""}</span>` +
      `<span class="lm-meta">${escapeHtml(summary(it.data))}</span>` +
      (on && pending ? `<button class="lm-savebtn" data-save>Save</button>` : on ? `<span class="lm-check">${CHECK}</span>` : "") +
      `<button class="lm-more icon" aria-label="More" data-more>⋯</button></div>`;
  }).join("") : `<div class="lm-empty"><span>Keep this set-up (timeframes, indicators, colours, panels) and come back to it in one click.</span>` +
    `<button data-new class="lm-new">Save this layout…</button></div>`;
}

function bindMenu() {
  const menu = $("layouts-menu");
  menu.addEventListener("click", (event) => {
    const target = event.target;
    if (target.closest("[data-new], #lm-save-new")) return saveAs();
    if (target.closest("[data-save]")) return saveNow();
    const row = target.closest(".lm-item");
    if (!row) return;
    if (target.closest("[data-more]")) {
      const rect = target.closest("[data-more]").getBoundingClientRect();
      return more({ clientX: rect.left, clientY: rect.bottom + 4, preventDefault() {} }, find(row.dataset.id), target.closest("[data-more]"));
    }
    openLayout(row.dataset.id);
  });
  menu.addEventListener("keydown", (event) => {
    const row = event.target.closest?.(".lm-item");
    if (row && (event.key === "Enter" || event.key === " ") && event.target === row) {
      event.preventDefault();
      openLayout(row.dataset.id);
    }
  });
  menu.addEventListener("contextmenu", (event) => {
    const row = event.target.closest(".lm-item");
    if (row) more(event, find(row.dataset.id), null);
  });
  $("layouts-save").addEventListener("click", saveNow);
  $("layouts-button").addEventListener("click", (event) => {
    event.currentTarget.blur();
    toggleLayoutsMenu();
  });
  document.addEventListener("pointerdown", (event) => {
    if (!menu.hidden && !event.target.closest(".layouts-wrap, #sb-layout, .ctx-root, .dlg-back")) menu.hidden = true;
  });
  $("lm-auto").addEventListener("change", (event) => {
    autosave = event.target.checked;
    store.set("layoutAutosave", autosave);
    if (autosave && dirty) saveNow();
    else render();
  });
}

// Palette commands: save, and open any layout by name.
export const layoutCommands = () => [
  { group: "Commands", label: "Save layout", hint: "⌃S", run: saveLayout },
  { group: "Commands", label: "Save layout as…", hint: "layout", run: saveAs },
  ...data.items.map((item) => ({ group: "Commands", label: `Open layout: ${item.name}`, hint: "layout", run: () => openLayout(item.id) })),
];

export function bindLayouts(hooks) {
  app = hooks;
  bindMenu();
  store.watch(["layout", "interval", "chart", "chart_right", "rightPanel", "leftPanel", "sideWidth", "workspace"], touch);
  render();
}

// Open or close the menu: under its button, or above `anchor` (the status bar's layout name).
export function toggleLayoutsMenu(anchor = null) {
  const menu = $("layouts-menu");
  const up = Boolean(anchor);
  if (!menu.hidden && menu.classList.contains("up") === up) { menu.hidden = true; return; }
  render();
  menu.classList.toggle("up", up);
  menu.style.left = menu.style.bottom = "";
  menu.hidden = false;
  if (!up) return;
  const rect = anchor.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(rect.right - menu.offsetWidth, innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.bottom = `${innerHeight - rect.top + 6}px`;
}

export const layoutsMenuOpen = () => !$("layouts-menu").hidden;
export const closeLayoutsMenu = () => { $("layouts-menu").hidden = true; };
