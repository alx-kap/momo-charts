// Placement math is shared by the drag preview and the rendered workspace. Coordinates
// are viewport pixels. Fitting a smaller viewport never rewrites the saved preferences.
export const ZONES = ["left", "right", "bottom"];
export const MIN = { left: 220, right: 220, bottom: 120 };
export const CHART_MIN = { w: 420, h: 200 };
export const HEAD = 32;

export function fitFloat(item, work) {
  const w = Math.min(work.width, Math.max(240, item.w));
  const h = Math.min(work.height, Math.max(120, item.h));
  const x = Math.max(work.left, Math.min(item.x, work.right - w));
  const y = Math.max(work.top, Math.min(item.y, work.bottom - h));
  return { x: Math.round(x), y: Math.round(y), w, h };
}

export function fitZones(zones, work, visible, folded) {
  const slots = {};
  const size = {};
  for (const zone of ZONES) {
    slots[zone] = zones[zone].slots.filter((slot) => slot.tabs.some(visible));
    size[zone] = slots[zone].length ? Math.max(MIN[zone], zones[zone].size) : 0;
  }
  const room = Math.max(0, work.width - CHART_MIN.w);
  const compact = Boolean(size.left && size.right && room < MIN.left + MIN.right);
  if (compact) {
    slots.right.push(...slots.left);
    slots.left = [];
    size.left = 0;
  }
  size.right = Math.min(size.right, Math.max(0, room - (size.left ? MIN.left : 0)));
  size.left = Math.min(size.left, room - size.right);
  if (size.bottom) size.bottom = folded ? HEAD + 1 : Math.min(size.bottom, Math.max(0, work.height - CHART_MIN.h));
  return { slots, size, compact };
}

// One pixel for the zone border and each divider. The remaining space is shared by
// expanded slots. Normalise the weights since flex-grow values can sum to less than 1.
export function slotRect(layout, work, slot) {
  const { slots, size } = layout;
  const zone = ZONES.find((z) => slots[z].includes(slot));
  const across = zone === "bottom";
  const group = slots[zone];
  const folded = (s) => !across && s.collapsed;
  const weight = group.reduce((sum, s) => sum + (folded(s) ? 0 : s.size), 0);
  const length = across ? work.width - size.left - size.right : work.height;
  const room = length - group.length + 1 - group.filter(folded).length * HEAD;
  const span = (s) => folded(s) ? HEAD : Math.max(0, room) * s.size / weight;
  const offset = group.slice(0, group.indexOf(slot)).reduce((n, s) => n + span(s) + 1, 0);
  return across
    ? { left: work.left + size.left + offset, top: work.bottom - size.bottom + 1, width: span(slot), height: size.bottom - 1 }
    : { left: zone === "left" ? work.left : work.right - size.right + 1, top: work.top + offset, width: size[zone] - 1, height: span(slot) };
}

export function detachFrom(zones, id) {
  for (const zone of ZONES) {
    for (const slot of zones[zone].slots) {
      slot.tabs = slot.tabs.filter((tab) => tab !== id);
      if (slot.active === id) slot.active = slot.tabs[0];
    }
    zones[zone].slots = zones[zone].slots.filter((slot) => slot.tabs.length);
  }
}

export function dockInto(zones, id, zone, target, where) {
  detachFrom(zones, id);
  const slots = zones[zone].slots;
  if (where === "tab" && target && slots.includes(target)) {
    target.tabs.push(id);
    target.active = id;
    target.collapsed = false;
    return target;
  }
  const size = target?.size || 1;
  const slot = { size, tabs: [id], active: id };
  const at = target && slots.includes(target) ? slots.indexOf(target) + (where === "after" ? 1 : 0) : slots.length;
  slots.splice(at, 0, slot);
  return slot;
}
