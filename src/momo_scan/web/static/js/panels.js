import { $, escapeHtml, store, toast } from "./util.js";
import { actions, state } from "./state.js";
import { COLORS } from "./link.js";
import { openMenu, svgIcon, wantsMenu } from "./contextmenu.js";
import { promptDialog } from "./dialog.js";
import { createWatchlistView, watchViews } from "./watchlists.js";
import { scheduleCallouts } from "./chart.js";
import { alertsShown } from "./alerts.js";
import { closeScreener, createScreenerCopy, embedScreener, onDockedClose, openScreener, screenerOpen } from "./screener.js";
import { closeIndustry, embedIndustry, industryOpen, showIndustry } from "./industry.js";
import { CHART_MIN, MIN, ZONES, detachFrom, dockInto, fitFloat, fitZones, slotRect } from "./panelgeometry.js";
import { bindStatusBar } from "./statusbar.js";

// Panels: Chart mode as a workspace you arrange, like TC2000's (docs/panels.md). The charts fill
// the middle; panels dock in zones on the left, right and bottom, stacked with dividers or
// sharing a slot as tabs, or float over the charts. Drag a panel's header to move it: drop
// targets light up as you go, Esc cancels. The arrangement is kept per browser ("workspace")
// and in saved layouts. Behind a switch in the profile menu until it does everything the old
// right panel did; phones keep the old layout.
//
// Each kind has its original panel, whose id is the kind's name (today's markup, moved in).
// Kinds with `copy` can have more: a copy gets its own id, its own state (kept in the panel, so
// in the workspace and in layouts) and can outlive the original.
// `own()`: the kind's own element, which also opens and closes itself (a link, a palette
// command, Esc); its panel follows. `float()`: where it
// first floats. `links`: it opens symbols or follows the chart, so it can have a link colour.
// Private kinds (the Playbook) come later, through `registerPanel`.

const KINDS = {
  watchlist: {
    title: "Watchlist", body: () => $("side-home"),
    copy: createWatchlistView, links: true,
  },
  details: { title: "Details", body: () => $("details"), links: true },
  screener: {
    title: "Screener", body: () => $("screener"),
    copy: createScreenerCopy, own: () => $("screener"), float: () => windowAt("screenWindow", 780, 520), links: true,
    shown: (yes) => { if (yes && !screenerOpen()) openScreener(); else if (!yes && screenerOpen()) closeScreener(); },
  },
  alerts: { title: "Alerts", body: () => $("alerts-panel"), shown: (yes) => yes && alertsShown() },
  industry: {
    title: "Industry list", body: () => $("industry"),
    own: () => $("industry"), float: () => windowAt("industryWindow", 560, 480), links: true,
    shown: (yes) => { if (yes && !industryOpen()) showIndustry(); else if (!yes && industryOpen()) closeIndustry(); },
  },
};
// Market stays its own window: a wide table you open, read and close, not one to dock.
const ORDER = ["watchlist", "details", "screener", "alerts", "industry"];
const RETIRED = new Set(["market"]); // briefly a panel (2026-12-20)
const SIZE = { left: 300, right: 340, bottom: 260 };
const FLOAT = { w: 380, h: 460 };
const HEAD_H = 32; // a panel's header (.pn-head)
const SNAP = 8;
const EDGE = 48; // how near the charts' edge a drop docks to that zone

const on = Boolean(store.get("panelsOn", false)) && innerWidth > 820; // decided once per load
export const panelsOn = () => on;

let ws = null;
const frames = new Map(); // panel id -> its <section>
const slotEls = new WeakMap(); // slot -> its element
const zoneEls = {};
let layer = null; // floating panels
let stash = null; // closed panels wait here
let preview = null;
const copies = new Map();
// A closed built-in keeps its DOM bindings, but no longer participates in its tool group.
const group = (kind) => Object.keys(ws.panels).filter((id) => ws.panels[id].kind === kind && !ws.panels[id].closed);
const removable = (id) => group(ws.panels[id].kind).length > 1;

const inChart = () => state.mode === "chart" && !document.body.classList.contains("practice");
const el = (tag, className, html = "") => Object.assign(document.createElement(tag), { className, innerHTML: html });
// A panel of a kind not registered (yet) is kept but never shown.
const visible = (id) => Boolean(ws.panels[id] && KINDS[ws.panels[id].kind] && !ws.panels[id].hidden);
// Where an old floating window was (the screener's, the industry list's).
const windowAt = (key, w, h) => ({ x: 120, y: 80, w, h, ...store.get(key, null) });
const isCopy = (id) => ws.panels[id] && id !== ws.panels[id].kind;
// Keep panel identity separate from the selected list or scan.
const titleOf = (id) => ws.panels[id].title || KINDS[ws.panels[id].kind].title;
const shownTabs = (slot) => slot.tabs.filter(visible);
const activeOf = (slot) => (visible(slot.active) ? slot.active : shownTabs(slot)[0]);
const floatOf = (id) => ws.floating.find((item) => item.id === id);
const slotOf = (id) => {
  for (const zone of ZONES) {
    const slot = ws.zones[zone].slots.find((item) => item.tabs.includes(id));
    if (slot) return { zone, slot };
  }
  return null;
};

// ---------- the arrangement ----------

// Today's arrangement as a workspace: the right panel's watchlist (with details), alerts and
// docked screener share a slot as tabs, so it looks the same; a floating screener keeps its place.
export function fromOld({ right = "watchlist", width = SIZE.right } = {}) {
  const docked = Boolean(store.get("screenDocked", false));
  const panels = Object.fromEntries(ORDER.map((kind) => [kind, { kind, link: null, hidden: true, state: {} }]));
  const top = { size: 3, tabs: docked ? ["watchlist", "screener", "alerts"] : ["watchlist", "alerts"], active: "watchlist" };
  const shown = right === "screener" && !docked ? "watchlist" : right;
  if (shown && panels[shown]) {
    top.active = shown;
    panels[shown].hidden = false;
    if (shown === "watchlist") panels.details.hidden = false;
  }
  return {
    version: 1, panels, locked: false,
    zones: {
      left: { size: SIZE.left, slots: [] },
      right: { size: width || SIZE.right, slots: [top, { size: 2, tabs: ["details"], active: "details" }] },
      bottom: { size: SIZE.bottom, slots: [] },
    },
    floating: [...(docked ? [] : ["screener"]), "industry"].map((id) => ({ id, ...KINDS[id].float() })),
  };
}

// Whatever was saved, made whole: every kind once, each in exactly one place.
function normalise(value) {
  const next = value && value.version === 1 && value.zones ? structuredClone(value) : fromOld();
  next.panels = Object.fromEntries(Object.entries(next.panels || {})
    .filter(([id, panel]) => typeof panel?.kind === "string" && !RETIRED.has(panel.kind)
      && (id === panel.kind || KINDS[panel.kind]?.copy)));
  const seen = new Set();
  for (const zone of ZONES) {
    next.zones[zone] = { size: next.zones[zone]?.size || SIZE[zone], slots: next.zones[zone]?.slots || [] };
    for (const slot of next.zones[zone].slots) {
      slot.tabs = (slot.tabs || []).filter((id) => next.panels[id] && !seen.has(id) && seen.add(id));
      slot.size = slot.size > 0 ? slot.size : 1;
    }
    next.zones[zone].slots = next.zones[zone].slots.filter((slot) => slot.tabs.length);
  }
  next.floating = (next.floating || []).filter((item) => next.panels[item.id] && !seen.has(item.id) && seen.add(item.id));
  for (const kind of ORDER) {
    if (!next.panels[kind]) next.panels[kind] = { kind, link: null, hidden: true, state: {} };
    if (!seen.has(kind)) next.floating.push({ id: kind, x: 120, y: 80, ...FLOAT, ...KINDS[kind].float?.() });
  }
  // Legacy copies had no name outside the source picker.
  for (const [id, panel] of Object.entries(next.panels)) {
    delete panel.minimized; // older hidden views return on the next group restore
    if (panel.closed) panel.hidden = true;
    if (id !== panel.kind && !panel.title) panel.title = copyTitle(next.panels, KINDS[panel.kind].title);
  }
  for (const kind of ORDER) {
    if (!Object.values(next.panels).some((panel) => panel.kind === kind && !panel.closed)) delete next.panels[kind].closed;
  }
  next.locked = Boolean(next.locked);
  return next;
}

function persist() { store.set("workspace", ws); }

export const workspaceSnapshot = () => structuredClone(ws);
export function setWorkspace(value) {
  for (const id of [...copies.keys()]) dispose(id); // their state objects are replaced
  conceal(false);
  ws = normalise(value);
  persist();
  render();
}

// ---------- building ----------

function frameFor(id) {
  if (frames.has(id)) return frames.get(id);
  const panel = ws.panels[id];
  const kind = KINDS[panel.kind];
  const frame = el("section", "pn");
  frame.dataset.panel = id;
  stash.append(frame); // in the page at once: the next kind finds its parts by id
  let body;
  if (isCopy(id)) {
    panel.state ??= {};
    const copy = kind.copy(panel.state, () => { persist(); render(); });
    copies.set(id, copy);
    body = copy.root;
  } else {
    body = kind.body();
  }
  const head = el("div", "pn-head", '<span class="pn-grip" aria-hidden="true">⠿</span><div class="ws-tabs"></div>');
  frame.append(head, body);
  frame.addEventListener("pointerdown", () => raise(id), true);
  const tools = el("span", "pn-tools",
    (kind.links ? `<button data-pn="link" aria-haspopup="true"><i class="link-dot"></i><span></span></button>` : "") +
    `<button data-pn="more" title="Panel options"><svg viewBox="0 0 12 12"><circle cx="2.5" cy="6" r=".9"/><circle cx="6" cy="6" r=".9"/><circle cx="9.5" cy="6" r=".9"/></svg></button>` +
    `<button data-pn="close" title="Close panel" aria-label="Close panel"><svg viewBox="0 0 12 12"><path d="m3 3 6 6M9 3 3 9"/></svg></button>`);
  head.append(tools);
  head.addEventListener("click", (event) => {
    const tab = event.target.closest("[data-tab]");
    if (tab) showPanel(tab.dataset.tab);
  });
  tools.addEventListener("click", (event) => {
    const button = event.target.closest("[data-pn]");
    if (!button) return;
    event.stopPropagation();
    if (button.dataset.pn === "close") closePanel(id);
    else if (button.dataset.pn === "link") linkMenu(id, button);
    else panelMenu(id, button);
  });
  head.addEventListener("pointerdown", (event) => grab(event, event.target.closest("[data-tab]")?.dataset.tab || id, frame));
  head.addEventListener("dblclick", (event) => {
    if (event.target.closest("button, input, select, textarea") || ws.locked) return;
    if (floatOf(id)) dockAt(id, ws.panels[id].lastDock || "right", null, "edge");
    else floatAt(id, null);
  });
  new ResizeObserver(() => frame.classList.toggle("compact-sidebar", frame.offsetWidth > 0 && frame.offsetWidth < 310)).observe(frame);
  // Only a deliberate corner resize should change a saved preference.
  const corner = el("div", "pn-resize");
  corner.addEventListener("pointerdown", (event) => resizeFloat(event, id, frame));
  frame.append(corner);
  frames.set(id, frame);
  return frame;
}

function dispose(id) {
  copies.get(id)?.drop();
  copies.delete(id);
  frames.get(id)?.remove();
  frames.delete(id);
}

function build() {
  document.body.classList.add("panels");
  const charts = $("charts");
  const mid = el("div", "ws-mid");
  mid.id = "ws-mid";
  charts.before(mid);
  for (const zone of ZONES) {
    const box = el("div", `ws-zone ws-${zone}`);
    box.dataset.zone = zone;
    const grip = el("div", `ws-resizer ws-resizer-${zone}`);
    grip.title = "Drag to resize";
    grip.addEventListener("pointerdown", (event) => resizeZone(event, zone, grip));
    zoneEls[zone] = { box, grip };
  }
  mid.append(charts, zoneEls.bottom.grip, zoneEls.bottom.box);
  mid.before(zoneEls.left.box, zoneEls.left.grip);
  mid.after(zoneEls.right.grip, zoneEls.right.box);
  layer = el("div", "ws-float");
  stash = el("div", "ws-stash");
  preview = el("div", "ws-drop");
  preview.hidden = true;
  preview.append(el("span", "ws-ghost"));
  document.body.append(layer, stash, preview);
  for (const kind of ORDER) frameFor(kind);
}

// ---------- rendering ----------

// Put exactly these children in this order, moving only what has to move (a moved list loses
// its scroll position).
function place(parent, nodes) {
  nodes.forEach((node, i) => { if (parent.children[i] !== node) parent.insertBefore(node, parent.children[i] || null); });
  while (parent.children.length > nodes.length) parent.lastElementChild.remove();
}

function slotEl(slot) {
  if (!slotEls.has(slot)) {
    const node = el("div", "ws-slot");
    node.append(el("div", "ws-panes"));
    slotEls.set(slot, node);
  }
  return slotEls.get(slot);
}

function foldLabel(id) {
  const home = slotOf(id);
  if (home.zone === "bottom") return ws.bottomFolded ? "Expand bottom row" : "Fold bottom row";
  return home.slot.collapsed ? "Expand slot" : "Fold slot";
}

function renderHead(frame, id, tabs) {
  const strip = frame.querySelector(".ws-tabs");
  const html = tabs.length === 1 ? `<b class="pn-title">${escapeHtml(titleOf(id))}</b>` :
    tabs.map((tab) => `<button class="ws-tab${tab === id ? " on" : ""}" data-tab="${escapeHtml(tab)}">${escapeHtml(titleOf(tab))}</button>`).join("");
  if (strip.innerHTML !== html) strip.innerHTML = html;
  frame.querySelector('[data-pn="close"]').disabled = Boolean(ws.locked && removable(id));
}

export function refreshPanelLinks() {
  if (!ws || !inChart()) return;
  for (const [id, frame] of frames) {
    const button = frame.querySelector('[data-pn="link"]');
    if (!button) continue;
    const color = panelLinkOf(id);
    const { label, hint, missing } = actions.panelDestination(color);
    frame.classList.toggle("pn-linked", Boolean(color));
    frame.style.setProperty("--pn-link", COLORS[color] || "transparent");
    button.lastChild.textContent = label;
    button.classList.toggle("missing", missing);
    if (missing) button.dataset.tip = hint;
    else delete button.dataset.tip;
    button.setAttribute("aria-label", `${label} · ${color || "No colour"}. ${hint}`);
  }
}

function divider(zone, before, after) {
  const node = el("div", "ws-divider");
  node.title = "Drag to resize · double-click to even out";
  node.addEventListener("pointerdown", (event) => resizeSlots(event, zone, before, after, node));
  node.addEventListener("dblclick", () => {
    const layout = fitZones(ws.zones, workRect(), visible, ws.bottomFolded);
    for (const slot of layout.slots[zone]) slot.size = 1;
    persist();
    render();
  });
  return node;
}

function render() {
  if (!ws || !layer) return;
  const placed = new Set();
  const work = workRect();
  const layout = fitZones(ws.zones, work, visible, ws.bottomFolded);
  document.body.classList.toggle("ws-compact", layout.compact);
  for (const zone of ZONES) {
    const { box, grip } = zoneEls[zone];
    const slots = layout.slots[zone];
    // CSS flex-grow underfills when the remaining weights sum to less than one.
    const scale = 1 / Math.min(1, ...slots.map((slot) => slot.size));
    const nodes = [];
    slots.forEach((slot, i) => {
      const node = slotEl(slot);
      const tabs = shownTabs(slot);
      const active = activeOf(slot);
      const folded = zone === "bottom" ? ws.bottomFolded : slot.collapsed;
      node.classList.toggle("collapsed", Boolean(folded));
      node.style.flexGrow = folded && zone !== "bottom" ? 0 : slot.size * scale;
      const frame = frameFor(active);
      renderHead(frame, active, tabs);
      frame.classList.remove("pn-float");
      frame.removeAttribute("style");
      place(node.lastChild, [frame]);
      placed.add(active);
      if (i) nodes.push(divider(zone, slots[i - 1], slot));
      nodes.push(node);
    });
    place(box, nodes);
    const used = nodes.length > 0;
    box.hidden = !used;
    grip.hidden = !used || (zone === "bottom" && Boolean(ws.bottomFolded));
    box.style.setProperty(zone === "bottom" ? "height" : "width", `${layout.size[zone]}px`);
  }
  const floats = [];
  ws.floating.forEach((saved, i) => {
    if (!visible(saved.id)) return;
    const item = { id: saved.id, ...fitFloat(saved, work) };
    const frame = frameFor(item.id);
    frame.classList.add("pn-float");
    renderHead(frame, item.id, [item.id]);
    Object.assign(frame.style, { left: `${item.x}px`, top: `${item.y}px`, width: `${item.w}px`, height: `${item.h}px`, zIndex: i + 1 });
    floats.push(frame);
    placed.add(item.id);
  });
  place(layer, floats);
  place(stash, [...frames.entries()].filter(([id]) => !placed.has(id)).map(([, frame]) => frame));
  for (const strip of stash.querySelectorAll(".ws-tabs:has(.ws-tab)")) strip.replaceChildren();
  for (const strip of document.querySelectorAll(".ws-zone .ws-tabs")) {
    const current = strip.querySelector(".on");
    if (!current) continue;
    const tab = current.getBoundingClientRect();
    const bounds = strip.getBoundingClientRect();
    if (tab.right > bounds.right) strip.scrollLeft += tab.right - bounds.right;
    if (tab.left < bounds.left) strip.scrollLeft -= bounds.left - tab.left;
  }
  refreshPanelLinks();
  document.body.classList.toggle("ws-locked", ws.locked);
  $("ws-reset").disabled = ws.locked;
  const lock = $("ws-lock");
  lock.classList.toggle("active", ws.locked);
  lock.setAttribute("aria-pressed", String(ws.locked));
  apply();
}

// Kinds that do work while shown (the screener's live sweep, alerts marked seen) follow what's on
// screen; the rail lights what's open.
export function applyWorkspace() {
  if (!on || !ws) return;
  document.body.classList.toggle("ws-active", inChart());
  render();
}

function apply() {
  const shown = (id) => inChart() && visible(id) && (Boolean(floatOf(id)) || activeOf(slotOf(id)?.slot || { tabs: [] }) === id);
  for (const [id, panel] of Object.entries(ws.panels)) (isCopy(id) ? copies.get(id) : KINDS[panel.kind])?.shown?.(shown(id));
  document.querySelectorAll("[data-rail]").forEach((button) => {
    const kind = button.dataset.rail;
    if (!KINDS[kind]) return;
    const ids = group(kind);
    const active = ids.some(shown);
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
    const count = ids.length > 1 ? ` (${ids.length})` : "";
    button.setAttribute("aria-label", KINDS[kind].title + count);
    if (count) button.dataset.count = ids.length;
    else delete button.dataset.count;
  });
  watchViews();
  scheduleCallouts();
}

// ---------- showing and hiding ----------

export const panelShown = (id) => Boolean(ws) && visible(id);

export function showPanel(id) {
  if (!ws?.panels[id]) return;
  conceal(false);
  const opening = ws.panels[id].hidden;
  if (ws.panels[id].closed) return showPanel(group(ws.panels[id].kind)[0]);
  ws.panels[id].hidden = false;
  const home = slotOf(id);
  if (home) {
    home.slot.active = id;
    if (home.zone === "bottom") ws.bottomFolded = false;
    else home.slot.collapsed = false;
  } else {
    const at = ws.floating.findIndex((item) => item.id === id);
    const [item] = ws.floating.splice(at, 1);
    if (opening) stepAside(item);
    ws.floating.push(item); // to the front
  }
  persist();
  render();
}

// Panels start out in the same spot: one opened exactly over another moves clear of its header.
const ASIDE = 32;
function stepAside(item) {
  if (ws.locked) return;
  const taken = () => ws.floating.some((other) => other.id !== item.id && visible(other.id)
    && Math.abs(other.x - item.x) < ASIDE / 2 && Math.abs(other.y - item.y) < ASIDE / 2);
  const start = { x: item.x, y: item.y };
  for (let i = 0; i < 8 && taken(); i++) { item.x += ASIDE; item.y += ASIDE; }
  if (taken()) Object.assign(item, start);
  Object.assign(item, fitFloat(item, workRect()));
}

function hideGroup(kind) {
  for (const id of group(kind)) ws.panels[id].hidden = true;
  persist();
  render();
}

function offerUndo(message, restore) {
  const current = ws;
  toast(message, 6000);
  const undo = el("button", "ws-undo", "Undo");
  undo.onclick = () => {
    if (ws === current) restore();
    $("toast").hidden = true;
  };
  $("toast").append(undo);
}

// The last view is the tool's saved configuration, regardless of creation order.
function closePanel(id) {
  const panel = ws.panels[id];
  const remove = removable(id);
  if (ws.locked && remove) return;
  const title = titleOf(id);
  const home = slotOf(id);
  const index = home && ws.zones[home.zone].slots.indexOf(home.slot);
  const tab = home?.slot.tabs.indexOf(id);
  const floating = floatOf(id);
  const order = ws.floating.indexOf(floating);
  if (remove && isCopy(id)) {
    detach(id);
    delete ws.panels[id];
    dispose(id);
  } else {
    panel.hidden = true;
    if (remove) panel.closed = true;
  }
  persist();
  render();
  offerUndo(`Closed ${title}`, () => {
    if (!ws.panels[id]) {
      ws.panels[id] = panel;
      if (floating) ws.floating.splice(order, 0, floating);
      else {
        const slots = ws.zones[home.zone].slots;
        if (!slots.includes(home.slot)) slots.splice(index, 0, home.slot);
        home.slot.tabs.splice(tab, 0, id);
      }
    }
    delete panel.closed;
    panel.hidden = false;
    if (home) home.slot.active = id;
    persist();
    render();
  });
}

function copyTitle(panels, base) {
  const names = new Set(Object.values(panels).map((panel) => panel.title || KINDS[panel.kind]?.title));
  let n = 2;
  while (names.has(`${base} ${n}`)) n++;
  return `${base} ${n}`;
}

// Duplicate beside the source. Each kind fills missing preferences from its built-in view.
function duplicate(source) {
  const { kind, state, link } = ws.panels[source];
  const id = `${kind}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const title = copyTitle(ws.panels, KINDS[kind].title);
  ws.panels[id] = { kind, title, link, hidden: false, state: isCopy(source) ? structuredClone(state) : {} };
  const home = slotOf(source);
  if (home) {
    if (home.zone === "bottom") ws.bottomFolded = false;
    const slots = ws.zones[home.zone].slots;
    slots.splice(slots.indexOf(home.slot) + 1, 0, { size: home.slot.size, tabs: [id], active: id });
  } else {
    const from = floatOf(source);
    ws.floating.push({ id, x: from.x + 24, y: from.y + 24, w: from.w, h: from.h });
  }
  render();
  persist();
}

// ---------- link colours ----------

// A panel's link colour (null: none), by its id or by anything inside it.
export const panelLinkOf = (id) => (on && ws?.panels[id]?.link) || null;
export const panelLink = (node) => panelLinkOf(node?.closest?.(".pn")?.dataset.panel);

function setLink(id, color) {
  ws.panels[id].link = color;
  persist();
  actions.linksChanged();
}

export function linkSwatches(selected, choose) {
  return Object.entries(COLORS).map(([name, hex]) => ({
    label: name[0].toUpperCase() + name.slice(1), swatch: hex,
    checked: selected === name, run: () => choose(name),
  }));
}

function linkMenu(id, button) {
  const rect = button.getBoundingClientRect();
  const now = ws.panels[id].link;
  openMenu({ clientX: rect.right, clientY: rect.bottom + 4, preventDefault() {} }, [
    { label: "Follow active chart", checked: !now, run: () => setLink(id, null) },
    ...actions.panelCharts().map(({ side, label, color, selected }) => ({
      label, checked: selected && now === color,
      icon: `<i class="link-dot"${color ? ` style="--c:${COLORS[color]}"` : ""}></i>`,
      run: () => setLink(id, actions.assignPanelChart(side)),
    })),
    "-",
    ...linkSwatches(now, (name) => setLink(id, name)),
  ], button, "right");
}

async function rename(id) {
  const name = await promptDialog({ title: "Rename panel", value: titleOf(id), ok: "Rename", message: "The source keeps its name. Leave blank to use the panel type." });
  if (name == null) return;
  const type = KINDS[ws.panels[id].kind].title;
  ws.panels[id].title = name.trim() || (isCopy(id) ? copyTitle(ws.panels, type) : undefined);
  persist();
  render();
}

// Toggle the entire tool without disturbing tab selections, folds or floating order.
export function toggleTool(kind) {
  const ids = group(kind);
  if (!concealed() && ids.some(onScreen)) return hideGroup(kind);
  conceal(false);
  for (const id of ids) ws.panels[id].hidden = false;
  for (const item of ids.map(floatOf)) if (item) stepAside(item);
  // If every instance is behind another tool's tab, bring one into view.
  if (!ids.some(onScreen)) slotOf(ids[0]).slot.active = ids[0];
  persist();
  render();
  const frame = frames.get(ids.find(onScreen));
  const list = frame?.querySelector(":scope > :is(.wv, .sx, #industry)");
  if (list) {
    list.tabIndex = -1;
    list.focus({ preventScroll: true });
    actions.focusPanelList(list);
  }
}

function toggleCollapse(id) {
  const home = slotOf(id);
  if (!home) return;
  if (home.zone === "bottom") ws.bottomFolded = !ws.bottomFolded;
  else home.slot.collapsed = !home.slot.collapsed;
  persist();
  render();
}

function panelMenu(id, button) {
  const rect = button.getBoundingClientRect();
  const home = slotOf(id);
  const moving = !ws.locked;
  openMenu({ clientX: rect.left, clientY: rect.bottom + 4, preventDefault() {} }, [
    KINDS[ws.panels[id].kind].copy ? { label: "Duplicate", disabled: !moving, run: () => duplicate(id) } : null,
    { label: "Rename…", run: () => rename(id) },
    "-",
    { label: "Move to", disabled: !moving, items: [
      ...ZONES.map((zone) => ({
        label: zone[0].toUpperCase() + zone.slice(1), checked: home?.zone === zone,
        run: () => { if (home?.zone !== zone) dockAt(id, zone, null, "edge"); },
      })),
      { label: "Floating", checked: !home, run: () => { if (home) floatAt(id, null); } },
    ] },
    home && { label: foldLabel(id), run: () => toggleCollapse(id) },
  ], button);
}

function resetWorkspace() {
  const previous = workspaceSnapshot();
  setWorkspace(fromOld());
  offerUndo("Panels reset", () => setWorkspace(previous));
}

// Chart-only view never writes to the workspace or changes which tabs are active.
const concealed = () => document.body.classList.contains("ws-concealed");
function conceal(hide) {
  document.body.classList.toggle("ws-concealed", hide);
  $("ws-focus").classList.toggle("active", hide);
  $("ws-focus").setAttribute("aria-pressed", String(hide));
  scheduleCallouts();
}

export function toggleAllPanels() {
  if (!on || !inChart() || document.body.classList.contains("ws-dragging")) return;
  conceal(!concealed());
}

function toggleLock() {
  ws.locked = !ws.locked;
  persist();
  render();
}

// ---------- moving ----------

function detach(id) {
  detachFrom(ws.zones, id);
  ws.floating = ws.floating.filter((item) => item.id !== id);
}

function dockAt(id, zone, target, where) {
  const last = floatOf(id);
  if (last) ws.panels[id].float = { w: last.w, h: last.h };
  ws.floating = ws.floating.filter((item) => item.id !== id);
  dockInto(ws.zones, id, zone, target, where);
  if (zone === "bottom") ws.bottomFolded = false;
  persist();
  render();
}

// Float at a point (the panel's top left), or beside the zones when there's none.
function floatAt(id, at) {
  const size = floatOf(id) || ws.panels[id].float || FLOAT;
  const work = workRect();
  const spot = at || { x: work.left + (work.width - size.w) / 2, y: work.top + 60 };
  ws.panels[id].lastDock = slotOf(id)?.zone;
  detach(id);
  ws.panels[id].hidden = false;
  const { x, y } = fitFloat({ ...size, ...spot }, work);
  ws.floating.push({ id, x, y, w: size.w, h: size.h });
  persist();
  render();
}

// The area panels live in: between the rails, under the top bar.
function workRect() {
  const main = document.querySelector("main").getBoundingClientRect();
  const left = [$("rail-left")].filter((node) => node?.offsetWidth).map((node) => node.getBoundingClientRect().right);
  const right = $("rail-right")?.offsetWidth ? $("rail-right").getBoundingClientRect().left : main.right;
  const x = Math.max(main.left, ...left);
  return { left: x, top: main.top, right, bottom: main.bottom, width: right - x, height: main.height };
}

// Stacking is independent of locking and must not interrupt a click inside a list.
function raise(id) {
  const item = floatOf(id);
  if (!item || ws.floating.at(-1) === item) return;
  ws.floating.push(...ws.floating.splice(ws.floating.indexOf(item), 1));
  ws.floating.forEach((entry, i) => {
    const frame = frames.get(entry.id);
    if (frame) frame.style.zIndex = i + 1;
  });
  persist();
}

function resizeFloat(event, id, frame) {
  if (event.button || ws.locked) return;
  const corner = event.currentTarget;
  const item = floatOf(id);
  const work = workRect();
  const { left, top } = frame.getBoundingClientRect();
  corner.setPointerCapture(event.pointerId);
  const move = (e) => {
    frame.style.width = `${Math.min(work.right - left, Math.max(240, e.clientX - left))}px`;
    frame.style.height = `${Math.min(work.bottom - top, Math.max(120, e.clientY - top))}px`;
  };
  const stop = (e) => {
    corner.removeEventListener("pointermove", move);
    corner.removeEventListener("pointerup", stop);
    corner.removeEventListener("pointercancel", stop);
    if (e.type !== "pointercancel") {
      Object.assign(item, { x: left, y: top, w: frame.offsetWidth, h: frame.offsetHeight });
      persist();
    }
    render();
  };
  corner.addEventListener("pointermove", move);
  corner.addEventListener("pointerup", stop);
  corner.addEventListener("pointercancel", stop);
  corner.addEventListener("lostpointercapture", stop, { once: true }); // a missed pointerup
}

// Snap a floating panel's edges to the work area's and to the other floating panels'.
function snap(id, x, y, w, h, work) {
  const xs = [work.left, work.right];
  const ys = [work.top, work.bottom];
  for (const item of ws.floating) {
    if (item.id === id || !visible(item.id)) continue;
    const box = fitFloat(item, work);
    xs.push(box.x, box.x + box.w);
    ys.push(box.y, box.y + box.h);
  }
  const near = (value, size, lines) => {
    let best = value;
    let gap = SNAP + 1;
    for (const line of lines) {
      for (const candidate of [line, line - size]) {
        if (Math.abs(candidate - value) < gap) { gap = Math.abs(candidate - value); best = candidate; }
      }
    }
    return best;
  };
  return { x: near(x, w, xs), y: near(y, h, ys) };
}

// What a drop here would do.
function targetAt(x, y, id) {
  for (const zone of ZONES) {
    for (const slot of ws.zones[zone].slots) {
      const node = slotEls.get(slot);
      if (!node?.isConnected || !shownTabs(slot).length) continue;
      const r = node.getBoundingClientRect();
      if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
      if (shownTabs(slot).length === 1 && slot.tabs.includes(id)) return { own: true };
      const across = zone === "bottom";
      const f = across ? (x - r.left) / r.width : (y - r.top) / r.height;
      const where = f < 0.3 ? "before" : f > 0.7 ? "after" : "tab";
      if (where === "tab" && slot.tabs.includes(id)) return { own: true };
      return { zone, slot, where };
    }
  }
  const charts = $("charts").getBoundingClientRect();
  if (y <= charts.top || y >= charts.bottom || x <= charts.left || x >= charts.right) return null;
  if (x < charts.left + EDGE) return { zone: "left", where: "edge" };
  if (x > charts.right - EDGE) return { zone: "right", where: "edge" };
  if (y > charts.bottom - EDGE) return { zone: "bottom", where: "edge" };
  return null;
}

// Project only the small placement tree, never panel data or the live DOM.
function showDrop(id, target, work) {
  const { zone, where } = target;
  const zones = structuredClone(ws.zones);
  const ref = zones[zone].slots[ws.zones[zone].slots.indexOf(target.slot)];
  const slot = dockInto(zones, id, zone, ref, where);
  const layout = fitZones(zones, work, visible, ws.bottomFolded && zone !== "bottom");
  const rect = slotRect(layout, work, slot);
  const { left, top, width, height } = rect;
  const across = zone === "bottom";
  const label = { tab: "Join as tab", edge: `Dock ${zone}`, before: across ? "Place left" : "Stack above", after: across ? "Place right" : "Stack below" }[where];
  Object.assign(preview.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
  preview.firstChild.textContent = `${titleOf(id)} · ${label} · ${Math.round(width)} × ${Math.round(height)}`;
  preview.classList.toggle("tab", where === "tab");
  preview.hidden = false;
  return rect;
}

// Transform around the top left so the window and outline share the same path.
// Only the outline changes layout. Lists and charts keep their dimensions until release.
function transformBetween(from, to) {
  return `translate(${to.left - from.left}px, ${to.top - from.top}px) scale(${to.width / from.width}, ${to.height / from.height})`;
}

// A panel lifted out of a dock grows (or shrinks) from the box it filled into its window.
function morphFrom(frame, from, to) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  frame.style.transformOrigin = "top left";
  const animation = frame.animate([
    { transform: transformBetween(to, from), opacity: 0.6 },
    { transform: "none", opacity: 1 },
  ], { duration: 175, easing: "cubic-bezier(.2,.75,.25,1)" });
  const done = () => frame.style.removeProperty("transform-origin");
  animation.onfinish = done;
  animation.oncancel = done;
}

// Press on a header: past a few pixels it's a move, and the click that ends it is swallowed.
function grab(event, id, grip) {
  if (event.button || ws.locked || !inChart() || event.target.closest("input, select, textarea, .pn-tools, [data-sort], .col-grip")) return;
  const start = { x: event.clientX, y: event.clientY };
  const floating = floatOf(id);
  const box = grip.getBoundingClientRect();
  const size = floating ? { w: box.width, h: box.height } : ws.panels[id].float || FLOAT;
  // Where the header was grabbed. Lifted from a dock, the panel takes its floating size, so the
  // grab keeps its share of the header's width (and its height in the header).
  const within = (value, low, high) => Math.max(low, Math.min(value, high));
  const offset = floating ? { x: start.x - box.left, y: start.y - box.top } : {
    x: within(Math.round(((start.x - box.left) / box.width) * size.w), 12, size.w - 12),
    y: within(start.y - box.top, 6, HEAD_H - 6),
  };
  let frame = null;
  let dragging = false;
  let target = null;
  let at = null;
  let morph = [];
  const resetPreview = () => {
    for (const animation of morph) animation.cancel();
    morph = [];
    preview.hidden = true;
    frame?.classList.remove("pn-docking");
  };
  // No pointer capture: a press that never moves stays a click on whatever was pressed.
  const move = (e) => {
    if (!dragging) {
      if (Math.hypot(e.clientX - start.x, e.clientY - start.y) < 5) return;
      dragging = true;
      document.body.classList.add("ws-dragging");
    }
    const next = targetAt(e.clientX, e.clientY, id);
    if (next && target && next.zone === target.zone && next.slot === target.slot && next.where === target.where) return;
    target = next;
    if (target?.own) {
      resetPreview();
      if (frame) render();
      frame = null;
      return;
    }
    const work = workRect();
    const x = e.clientX - offset.x;
    const y = e.clientY - offset.y;
    const pos = e.altKey ? { x, y } : snap(id, x, y, size.w, size.h, work);
    at = fitFloat({ ...size, ...pos }, work);
    // Lift the live view, leaving its slot in the docking geometry until release.
    if (!frame) {
      frame = frameFor(id);
      if (!floating) {
        layer.append(frame);
        frame.classList.add("pn-float");
        renderHead(frame, id, [id]);
        Object.assign(frame.style, {
          left: `${at.x}px`, top: `${at.y}px`, width: `${at.w}px`, height: `${at.h}px`, zIndex: ws.floating.length + 1,
        });
        // Kept inside the work area, the window may have shifted: hold the grab where it now
        // sits under the pointer, so the window doesn't jump once it's clear of the edge.
        offset.x = within(e.clientX - at.x, 12, at.w - 12);
        offset.y = within(e.clientY - at.y, 6, HEAD_H - 6);
        morphFrom(frame, box, { left: at.x, top: at.y, width: at.w, height: at.h });
      }
    }
    if (!target) {
      if (!preview.hidden) resetPreview();
      frame.style.left = `${at.x}px`;
      frame.style.top = `${at.y}px`;
      return;
    }

    // Retarget an in-flight preview from its current visual bounds, never its endpoint.
    const entering = preview.hidden;
    const from = (entering ? frame : preview).getBoundingClientRect();
    const opacity = entering ? 0 : Number(getComputedStyle(preview).opacity);
    resetPreview();
    const to = showDrop(id, target, work);
    frame.classList.add("pn-docking");
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timing = { duration: 175, easing: "cubic-bezier(.2,.75,.25,1)" };
    morph.push(preview.animate([
      { transform: transformBetween(to, from), opacity },
      { transform: "none", opacity: 1 },
    ], timing));
    if (opacity < 1) {
      const base = entering ? from : frame.getBoundingClientRect();
      morph.push(frame.animate([
        { transform: transformBetween(base, from), opacity: 1 - opacity },
        { transform: transformBetween(base, to), opacity: 0 },
      ], timing));
    }
  };
  const end = (cancelled) => {
    removeEventListener("pointermove", move);
    removeEventListener("pointerup", up);
    removeEventListener("pointercancel", cancel);
    removeEventListener("blur", cancel);
    removeEventListener("keydown", esc, true);
    removeEventListener("resize", cancel);
    removeEventListener("dragstart", noDrag, true);
    resetPreview();
    document.body.classList.remove("ws-dragging");
    if (!dragging) return;
    dragging = false;
    addEventListener("click", swallow, true);
    setTimeout(() => removeEventListener("click", swallow, true), 0);
    if (cancelled || target?.own) return render();
    if (target) dockAt(id, target.zone, target.slot, target.where);
    else if (floating) {
      Object.assign(floating, { x: at.x, y: at.y });
      ws.floating.push(...ws.floating.splice(ws.floating.indexOf(floating), 1));
      persist();
      render();
    } else floatAt(id, at);
  };
  const swallow = (e) => { e.stopPropagation(); e.preventDefault(); };
  const up = () => end(false);
  const cancel = () => end(true);
  // The browser looks for something to drag where the press began. The panel has moved on by
  // then, so it would pick up a legend or list row underneath and cancel this drag.
  const noDrag = swallow;
  const esc = (e) => {
    if (e.key !== "Escape" || !dragging) return;
    e.stopPropagation();
    e.preventDefault();
    end(true);
  };
  addEventListener("pointermove", move);
  addEventListener("pointerup", up);
  addEventListener("pointercancel", cancel);
  addEventListener("blur", cancel);
  addEventListener("resize", cancel);
  addEventListener("keydown", esc, true);
  addEventListener("dragstart", noDrag, true);
}

// Drag a zone's inner edge to size it; the charts keep at least CHART_MIN.
function resizeZone(event, zone, grip) {
  if (event.button || ws.locked) return;
  event.preventDefault();
  grip.setPointerCapture(event.pointerId);
  document.body.classList.add(zone === "bottom" ? "resizing-v" : "resizing");
  grip.classList.add("drag");
  const box = zoneEls[zone].box.getBoundingClientRect();
  const mid = $("ws-mid").getBoundingClientRect();
  const move = (e) => {
    const raw = zone === "left" ? e.clientX - box.left : zone === "right" ? box.right - e.clientX : box.bottom - e.clientY;
    const room = zone === "bottom" ? mid.height - CHART_MIN.h : mid.width + box.width - CHART_MIN.w;
    ws.zones[zone].size = Math.round(Math.max(MIN[zone], Math.min(raw, Math.max(room, MIN[zone]))));
    zoneEls[zone].box.style.setProperty(zone === "bottom" ? "height" : "width", `${ws.zones[zone].size}px`);
    scheduleCallouts();
  };
  const stop = () => {
    grip.removeEventListener("pointermove", move);
    grip.removeEventListener("pointerup", stop);
    grip.removeEventListener("pointercancel", stop);
    grip.classList.remove("drag");
    document.body.classList.remove("resizing", "resizing-v");
    persist();
  };
  grip.addEventListener("pointermove", move);
  grip.addEventListener("pointerup", stop);
  grip.addEventListener("pointercancel", stop);
  grip.addEventListener("lostpointercapture", stop, { once: true }); // a missed pointerup
}

// Drag a divider: the two slots beside it share their room differently.
function resizeSlots(event, zone, a, b, node) {
  if (event.button || ws.locked || a.collapsed || b.collapsed) return;
  event.preventDefault();
  node.setPointerCapture(event.pointerId);
  const across = zone === "bottom";
  const ra = slotEls.get(a).getBoundingClientRect();
  const rb = slotEls.get(b).getBoundingClientRect();
  const total = across ? ra.width + rb.width : ra.height + rb.height;
  const weight = a.size + b.size;
  const scale = Number(slotEls.get(a).style.flexGrow) / a.size;
  const start = across ? event.clientX : event.clientY;
  const first = across ? ra.width : ra.height;
  document.body.classList.add(across ? "resizing" : "resizing-v");
  node.classList.add("drag");
  const move = (e) => {
    const size = Math.max(60, Math.min(first + (across ? e.clientX : e.clientY) - start, total - 60));
    a.size = (weight * size) / total;
    b.size = weight - a.size;
    slotEls.get(a).style.flexGrow = a.size * scale;
    slotEls.get(b).style.flexGrow = b.size * scale;
  };
  const stop = () => {
    node.removeEventListener("pointermove", move);
    node.removeEventListener("pointerup", stop);
    node.removeEventListener("pointercancel", stop);
    node.classList.remove("drag");
    document.body.classList.remove("resizing", "resizing-v");
    persist();
  };
  node.addEventListener("pointermove", move);
  node.addEventListener("pointerup", stop);
  node.addEventListener("pointercancel", stop);
  node.addEventListener("lostpointercapture", stop, { once: true }); // a missed pointerup
}

// ---------- start ----------

// A kind that opens and closes itself (an industry link, a palette command, Esc): its panel
// shows when it opens and hides when it closes, unless a mode change did it.
const onScreen = (id) => visible(id) && (Boolean(floatOf(id)) || activeOf(slotOf(id)?.slot || { tabs: [] }) === id);
function follow(id) {
  const own = KINDS[id].own?.();
  if (!own) return;
  new MutationObserver(() => {
    if (!inChart() || !ws.panels[id]) return;
    if (own.hidden && onScreen(id)) hideGroup(id);
    else if (!own.hidden && !onScreen(id)) showPanel(id);
  }).observe(own, { attributes: true, attributeFilter: ["hidden"] });
}

// A kind from private.js: it joins the panels menu and its rail icon; the first time, it goes
// where `kind.home` says (a zone), shown if `kind.open()`.
export const panelKind = (id) => Boolean(KINDS[id]);
export function registerPanel(id, kind) {
  KINDS[id] = kind;
  if (!ORDER.includes(id)) ORDER.push(id);
  if (!on || !ws) return;
  if (!ws.panels[id]) {
    ws.panels[id] = { kind: id, link: null, hidden: !kind.open?.(), state: {} };
    const zone = ws.zones[kind.home] ? kind.home : null;
    if (zone) ws.zones[zone].slots.unshift({ size: 1, tabs: [id], active: id });
    else ws.floating.push({ id, x: 120, y: 80, ...FLOAT });
    persist();
  }
  follow(id);
  render();
}

// The switch, in the profile menu. Turning it on or off reloads the page.
function bindSwitch() {
  const box = $("panels-toggle");
  if (!box) return;
  box.checked = Boolean(store.get("panelsOn", false));
  box.addEventListener("change", () => {
    store.set("panelsOn", box.checked);
    location.reload();
  });
}

export function bindPanels() {
  bindSwitch();
  if (!on) return;
  ws = normalise(store.get("workspace", null));
  build();
  embedScreener();
  embedIndustry();
  onDockedClose(() => hideGroup("screener"));
  for (const kind of ORDER) follow(kind);
  bindStatusBar();
  const lock = $("ws-lock");
  lock.setAttribute("aria-description", lock.dataset.tipSub);
  lock.hidden = false;
  lock.addEventListener("click", toggleLock);
  $("ws-focus").addEventListener("click", toggleAllPanels);
  for (const kind of ["watchlist", "details", "industry"]) {
    const button = document.querySelector(`[data-rail="${kind}"]`);
    button.hidden = false;
    button.title = KINDS[kind].title;
  }
  for (const kind of ["watchlist", "screener"]) {
    const button = document.querySelector(`[data-rail="${kind}"]`);
    button.dataset.tipSub = "Right-click to open another panel";
    button.addEventListener("contextmenu", (event) => {
      if (!inChart() || !wantsMenu(event)) return;
      openMenu(event, [{
        label: `New ${kind} panel`, icon: svgIcon("M5 12h14M12 5v14"),
        disabled: ws.locked, hint: ws.locked ? "Locked" : "",
        run: () => {
          const ids = group(kind);
          const source = ids.find(onScreen) || ids.find(visible) || ids[0];
          conceal(false);
          for (const id of ids) ws.panels[id].hidden = false;
          duplicate(source);
        },
      }], button);
    });
  }
  const reset = el("button", "lm-link", "Reset panels to default");
  reset.id = "ws-reset";
  reset.onclick = () => {
    $("layouts-menu").hidden = true;
    resetWorkspace();
  };
  $("layouts-menu").append(reset);
  document.querySelector("#help-body section").append(el("div", "hk",
    '<span>Focus mode (hide or restore panels)</span><span class="hk-keys"><kbd>&#92;</kbd></span>'));
  addEventListener("resize", () => render());
  render();
  applyWorkspace();
}
