// One saved document (the watchlists, the drawings, the layouts, the saved scans), open in
// several windows at once: tabs, the desktop app, another computer. Each save names the version
// it started from. When the server holds something newer it refuses, and this window merges the
// two (what each changed since the version they share) and saves again, so no window can erase
// another's work. No page or network code here, so `node --test tests/js` can run it; saved.js
// connects it to the browser.

const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
export const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

export function equal(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, i) => equal(item, b[i]));
  if (!plain(a) || !plain(b)) return false;
  const keys = Object.keys(a).filter((key) => a[key] !== undefined);
  return keys.length === Object.keys(b).filter((key) => b[key] !== undefined).length && keys.every((key) => equal(a[key], b[key]));
}

// ---------- merging ----------

// What both sides changed since `base`. A change beats no change, and beats a deletion; when both
// changed the same value, mine wins. `item` merges two versions of one list entry that both sides
// changed (an object with an id or a name).
export function merge3(base, mine, theirs, item = null) {
  if (equal(mine, theirs) || equal(theirs, base)) return mine;
  if (equal(mine, base) || mine === undefined) return theirs;
  if (theirs === undefined) return mine;
  if (plain(mine) && plain(theirs)) {
    const from = plain(base) ? base : {};
    const out = {};
    for (const key of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
      const value = merge3(from[key], mine[key], theirs[key], item);
      if (value !== undefined) out[key] = value;
    }
    return out;
  }
  if (Array.isArray(mine) && Array.isArray(theirs)) return mergeList(Array.isArray(base) ? base : [], mine, theirs, item);
  return mine;
}

// A list's entries by identity: an id, a name, or the value itself (numbered if repeated).
function keyed(list) {
  const seen = new Map();
  return new Map(list.map((entry) => {
    const name = plain(entry) ? String(entry.id ?? entry.name ?? JSON.stringify(entry)) : JSON.stringify(entry);
    const nth = seen.get(name) || 0;
    seen.set(name, nth + 1);
    return [`${name}#${nth}`, entry];
  }));
}

function mergeList(base, mine, theirs, item) {
  const [b, m, t] = [base, mine, theirs].map(keyed);
  const out = new Map();
  for (const key of new Set([...t.keys(), ...m.keys()])) {
    const value = m.has(key) && t.has(key) && item && plain(m.get(key)) && !equal(m.get(key), b.get(key)) && !equal(t.get(key), b.get(key))
      ? item(b.get(key), m.get(key), t.get(key))
      : merge3(b.get(key), m.get(key), t.get(key), item);
    if (value !== undefined) out.set(key, value);
  }
  // The order is theirs unless this side re-ordered; the other side's additions go after the
  // entry they followed there.
  const common = (map) => [...map.keys()].filter((key) => b.has(key) && m.has(key));
  const [frame, other] = equal(common(m), common(b)) ? [t, m] : [m, t];
  const order = [...frame.keys()].filter((key) => out.has(key));
  const placed = new Set(order);
  let after = -1;
  for (const key of other.keys()) {
    if (!out.has(key)) continue;
    if (placed.has(key)) { after = order.indexOf(key); continue; }
    order.splice(++after, 0, key);
    placed.add(key);
  }
  return order.map((key) => out.get(key));
}

// A layout's contents, merged part by part: a part (one chart's look, the panels' places) is
// taken whole, since half of each would be neither. A part this window can't see (the workspace,
// with panels off) stays as it was.
const LAYOUT_PARTS = [
  ...["split", "ratio", "sync", "links", "left", "right"].map((key) => ["arrangement", key]),
  ["charts", "left"], ["charts", "right"], ["panels"], ["workspace"],
];
export function mergeLayout(base, mine, theirs) {
  const out = clone(theirs) || {};
  for (const path of LAYOUT_PARTS) {
    const [from, here, there] = [base, mine, theirs].map((data) => path.reduce((value, key) => value?.[key], data));
    if (here === undefined || equal(here, from) || equal(here, there)) continue;
    if (path.length === 1) out[path[0]] = clone(here);
    else (out[path[0]] ||= {})[path[1]] = clone(here);
  }
  return out;
}

// Make `target` equal `next`, keeping the objects other code may hold: `target` itself, and list
// entries by id.
export function overlay(target, next) {
  for (const key of Object.keys(target)) if (!(key in next)) delete target[key];
  for (const [key, value] of Object.entries(next)) {
    const here = target[key];
    if (plain(here) && plain(value)) overlay(here, value);
    else if (Array.isArray(here) && Array.isArray(value)) {
      const byId = new Map(here.filter((entry) => plain(entry) && entry.id).map((entry) => [entry.id, entry]));
      here.splice(0, here.length, ...value.map((entry) => {
        const old = plain(entry) && byId.get(entry.id);
        return old ? overlay(old, entry) : entry;
      }));
    } else target[key] = value;
  }
  return target;
}

// ---------- the document ----------

const RETRY = [2_000, 5_000, 15_000, 60_000];
const newest = (a, b) => ((a || "") > (b || "") ? a : b) || "";

export class Synced {
  // `io` is the browser (saved.js) or a test: get(version), put(version, text), read(name),
  // write(name, value), remove(name), leftovers(), later(ms, fn) -> cancel, now(), saved(),
  // failed(error, willRetry).
  // `normalise(value)` fills in defaults; `changed(before)` redraws after another window's
  // changes came in; `keep(mine, next)` holds on to what is this window's own (the open list);
  // `busy()` puts that off while something is being dragged; `item` is merge3's.
  constructor({ io, normalise, changed = () => {}, keep = () => {}, busy = () => false, item = null, delay = 400 }) {
    Object.assign(this, { io, normalise, changed, keep, busy, item, delay });
    this.version = io.read("version") || "";
    const cached = io.read("value");
    this.value = normalise(clone(cached) ?? null);
    this.base = clone(this.value); // what the server had at `version`
    this.unversioned = Boolean(cached) && !this.version; // saved by a page from before versions
    this.dirty = false;
    this.edits = 0;
    this.failures = 0;
    this.met = false; // the server has answered since the page loaded
    this.sending = false;
    this.cancel = () => {};
    // Changes a closed tab, or one that couldn't reach the server, never got to send.
    for (const { base, value, drop } of io.leftovers()) {
      this.value = this.normalise(clone(this.merge(base, value, this.value)));
      this.dirty = true;
      this.note();
      drop();
    }
  }

  merge(base, mine, theirs) {
    const out = merge3(base, mine, theirs, this.item);
    return { ...out, savedAt: newest(mine?.savedAt, theirs?.savedAt) };
  }

  // Unsent changes, kept in the browser until the server has them.
  note() { this.io.write("unsent", { base: this.base, value: this.value }); }

  confirm(value, version) {
    this.base = clone(value);
    this.version = version ?? this.version;
    this.unversioned = false;
    this.io.write("value", this.base);
    this.io.write("version", this.version);
  }

  // `value` was changed in place: keep it, and send it shortly.
  save() {
    this.value.savedAt = this.io.now();
    this.dirty = true;
    this.edits++;
    this.note();
    this.schedule(this.delay);
  }

  schedule(ms) {
    this.cancel();
    this.cancel = this.io.later(ms, () => this.send());
  }

  async send() {
    if (!this.dirty || this.sending) return;
    this.sending = true;
    this.cancel();
    const edits = this.edits;
    const text = JSON.stringify(this.value);
    let next = null; // when to try again
    try {
      const { version } = await this.io.put(this.version, text);
      this.met = true;
      this.failures = 0;
      this.confirm(JSON.parse(text), version);
      if (this.edits === edits) {
        this.dirty = false;
        this.io.remove("unsent");
      } else {
        this.note();
        next = this.delay;
      }
      this.io.saved();
    } catch (error) {
      if (error.status === 409 && error.data) {
        next = this.take(error.data.value, error.data.version) ? 0 : 500;
      } else {
        const again = !error.status || error.status >= 500; // else it's refused: too big, not allowed
        if (again) next = RETRY[Math.min(this.failures, RETRY.length - 1)];
        if (!this.failures++) this.io.failed(error, again);
      }
    }
    this.sending = false;
    if (next !== null && this.dirty) this.schedule(next);
  }

  // Ask whether another window saved something since.
  async pull() {
    const asked = this.version;
    let found;
    try {
      found = await this.io.get(asked);
    } catch {
      return; // the next focus or save asks again
    }
    if (this.version !== asked) return; // a save got there first, and knows better
    if (!found.unchanged) {
      if (!found.value) {
        this.met = true;
        if (this.io.read("value") || this.dirty) { this.version = ""; this.save(); }
      } else if (!this.take(found.value, found.version)) {
        this.io.later(500, () => this.pull());
        return;
      }
    }
    this.met = true;
    if (this.dirty) this.schedule(0);
  }

  // The server's newer copy, with this window's unsent changes on top. False while busy.
  take(theirs, version) {
    if (this.busy()) return false;
    // A page from before versions left something newer than the server has: add it to theirs.
    const unsent = this.unversioned && (this.value.savedAt || "") > (theirs.savedAt || "");
    if (unsent) this.dirty = true;
    const before = clone(this.value);
    const next = this.normalise(clone(this.merge(unsent ? null : this.base, this.value, theirs)));
    if (this.met) this.keep(before, next);
    this.met = true;
    this.confirm(theirs, version);
    const others = !equal({ ...next, savedAt: 0 }, { ...before, savedAt: 0 });
    overlay(this.value, next);
    if (this.dirty && equal({ ...next, savedAt: 0 }, { ...theirs, savedAt: 0 })) this.dirty = false;
    if (this.dirty) this.note();
    else this.io.remove("unsent");
    if (others) this.changed(before);
    return true;
  }
}
