import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";

// Loaded as text: the app's .js files are modules, and the repo has no package.json to say so.
const source = readFileSync(new URL("../../src/momo_scan/web/static/js/synced.js", import.meta.url), "utf8");
const { Synced, merge3, mergeLayout, overlay } = await import(`data:text/javascript,${encodeURIComponent(source)}`);

const lists = (symbols, more = {}) => ({ active: "main", lists: [{ id: "main", name: "Main", symbols, ...more }] });
const mainOf = (value) => value.lists[0].symbols;

// ---------- merging ----------

test("symbols added in two windows are all kept", () => {
  const out = merge3(lists(["A", "B"]), lists(["A", "B", "X", "Y"]), lists(["A", "B", "N"]));
  assert.deepEqual(mainOf(out).toSorted(), ["A", "B", "N", "X", "Y"]);
});

test("a symbol removed in one window stays removed", () => {
  assert.deepEqual(mainOf(merge3(lists(["A", "B", "C"]), lists(["A", "C"]), lists(["A", "B", "C", "D"]))), ["A", "C", "D"]);
  assert.deepEqual(mainOf(merge3(lists(["A", "B", "C"]), lists(["A", "B", "C", "D"]), lists(["A", "C"]))), ["A", "C", "D"]);
});

test("a new order is kept, with the other window's additions in place", () => {
  assert.deepEqual(mainOf(merge3(lists(["A", "B", "C"]), lists(["C", "A", "B"]), lists(["A", "X", "B", "C"]))), ["C", "A", "X", "B"]);
});

test("a symbol goes into the section it was added to, and repeated entries survive", () => {
  const base = ["###One", "A", "###Two", "B"];
  assert.deepEqual(mainOf(merge3(lists(base), lists(["###One", "A", "X", "###Two", "B"]), lists([...base, "Y"]))), ["###One", "A", "X", "###Two", "B", "Y"]);
  assert.deepEqual(merge3(["S", "S"], ["S", "S", "A"], ["S", "S", "B"]).filter((x) => x === "S").length, 2);
});

test("an edit beats a deletion; an untouched entry is deleted", () => {
  const base = { items: [{ id: "a", n: 1 }, { id: "b", n: 1 }] };
  const out = merge3(base, { items: [] }, { items: [{ id: "a", n: 2 }, { id: "b", n: 1 }] });
  assert.deepEqual(out.items, [{ id: "a", n: 2 }]);
});

test("with no shared version nothing is dropped", () => {
  assert.deepEqual(mainOf(merge3(null, lists(["A", "X"]), lists(["A", "B"]))).toSorted(), ["A", "B", "X"]);
});

test("a layout keeps its panels when saved from a window without them", () => {
  const data = (interval, workspace) => ({ arrangement: { left: { interval }, split: false }, charts: { left: { up: 1 } }, ...(workspace ? { workspace } : {}) });
  const saved = data("1D", { panels: { a: 1 } });
  assert.deepEqual(mergeLayout(data("1D"), data("1W"), saved), data("1W", { panels: { a: 1 } }));
  // Panels moved in one window, the timeframe in the other: both.
  assert.deepEqual(mergeLayout(saved, data("1W", { panels: { a: 1 } }), data("1D", { panels: { b: 2 } })), data("1W", { panels: { b: 2 } }));
});

test("overlay keeps the objects other code holds", () => {
  const target = lists(["A"]);
  const [main, symbols] = [target.lists[0], target.lists[0].symbols];
  overlay(target, { active: "main", lists: [{ id: "new", symbols: [] }, { id: "main", symbols: ["A", "B"] }] });
  assert.equal(target.lists[1], main);
  assert.equal(main.symbols, symbols);
  assert.deepEqual(symbols, ["A", "B"]);
  assert.equal("name" in main, false);
});

// ---------- saving ----------

function world(value = null) {
  const server = { value, version: value ? "v1" : "", n: 1, down: false, puts: 0 };
  const windows = [];
  let clock = 0;
  const open = (storage = new Map(), options = {}) => {
    const tab = `unsent.${windows.length}`;
    const name = (key) => (key === "unsent" ? tab : key);
    const timers = new Set();
    const messages = [];
    const io = {
      get: async (version) => {
        if (server.down) throw new Error("offline");
        return version && version === server.version ? { unchanged: true } : structuredClone({ value: server.value, version: server.version });
      },
      put: async (base, text) => {
        if (server.down) throw new Error("offline");
        server.puts++;
        if (base !== server.version) throw Object.assign(new Error("conflict"), { status: 409, data: structuredClone({ value: server.value, version: server.version }) });
        server.value = JSON.parse(text);
        server.version = `v${++server.n}`;
        return { version: server.version };
      },
      read: (key) => (storage.has(name(key)) ? JSON.parse(storage.get(name(key))) : null),
      write: (key, v) => storage.set(name(key), JSON.stringify(v)),
      remove: (key) => storage.delete(name(key)),
      leftovers: () => [...storage.keys()].filter((key) => key.startsWith("unsent.")).map((key) => ({ ...JSON.parse(storage.get(key)), drop: () => storage.delete(key) })),
      later: (ms, fn) => { const timer = { fn }; timers.add(timer); return () => timers.delete(timer); },
      now: () => `t${String(++clock).padStart(4, "0")}`,
      saved: () => {},
      failed: (error, again) => messages.push(again),
    };
    const doc = new Synced({ io, normalise: (v) => v || lists([]), ...options });
    // Run what is due until nothing is (a retry while the server is down stays waiting).
    const settle = async () => {
      for (let i = 0; i < 20 && timers.size && !server.down; i++) {
        for (const timer of [...timers]) { timers.delete(timer); await timer.fn(); }
      }
    };
    const w = { doc, storage, messages, settle, timers };
    windows.push(w);
    return w;
  };
  return { server, open };
}

test("two windows adding and flagging lose nothing, and both end up the same", async () => {
  const { server, open } = world(lists(["SPY"]));
  const [a, b] = [open(), open()];
  await a.doc.pull();
  await b.doc.pull();
  a.doc.value.lists[0].symbols.push("AAPL", "TSLA");
  a.doc.save();
  await a.settle();
  b.doc.value.lists[0].symbols.push("NVDA");
  b.doc.save();
  await b.settle();
  await a.doc.pull();
  assert.deepEqual(mainOf(server.value).toSorted(), ["AAPL", "NVDA", "SPY", "TSLA"]);
  assert.deepEqual(a.doc.value.lists, server.value.lists);
  assert.deepEqual(b.doc.value.lists, server.value.lists);
  assert.equal(a.doc.dirty || b.doc.dirty, false);
});

test("a change made while a save is on its way is sent too", async () => {
  const { server, open } = world(lists(["SPY"]));
  const a = open();
  await a.doc.pull();
  mainOf(a.doc.value).push("A");
  a.doc.save();
  const sending = a.doc.send();
  mainOf(a.doc.value).push("B");
  a.doc.save();
  await sending;
  await a.settle();
  assert.deepEqual(mainOf(server.value), ["SPY", "A", "B"]);
});

test("a save that failed is sent when the server is back", async () => {
  const { server, open } = world(lists(["SPY"]));
  const a = open();
  await a.doc.pull();
  server.down = true;
  mainOf(a.doc.value).push("A");
  a.doc.save();
  await a.doc.send();
  await a.doc.send();
  assert.deepEqual(a.messages, [true]); // said once
  server.down = false;
  await a.settle();
  assert.deepEqual(mainOf(server.value), ["SPY", "A"]);
});

test("a change a closed tab never sent goes in at the next load, beside newer ones", async () => {
  const { server, open } = world(lists(["SPY"]));
  const a = open();
  await a.doc.pull();
  mainOf(a.doc.value).push("A");
  a.doc.save(); // closed here, before the save
  const laptop = open();
  await laptop.doc.pull();
  mainOf(laptop.doc.value).push("L");
  laptop.doc.save();
  await laptop.settle();
  const again = open(a.storage);
  assert.deepEqual(mainOf(again.doc.value), ["SPY", "A"]);
  await again.doc.pull();
  await again.settle();
  assert.deepEqual(mainOf(server.value).toSorted(), ["A", "L", "SPY"]);
  assert.deepEqual([...a.storage.keys()].filter((key) => key.startsWith("unsent")), []);
});

test("a browser from before versions: older copies give way, newer ones are added", async () => {
  for (const [stamp, expected] of [["a", ["SPY"]], ["z", ["OLD", "SPY"]]]) {
    const { server, open } = world({ ...lists(["SPY"]), savedAt: "m" });
    const a = open(new Map([["value", JSON.stringify({ ...lists(["OLD"]), savedAt: stamp })]]));
    await a.doc.pull();
    await a.settle();
    assert.deepEqual(mainOf(a.doc.value).toSorted(), expected);
    assert.deepEqual(mainOf(server.value).toSorted(), expected);
  }
});

test("nothing moves under a drag; it arrives after", async () => {
  const { server, open } = world(lists(["SPY"]));
  let busy = false;
  const a = open(new Map(), { busy: () => busy });
  await a.doc.pull();
  server.value = lists(["SPY", "N"]);
  server.version = "v9";
  busy = true;
  await a.doc.pull();
  assert.deepEqual(mainOf(a.doc.value), ["SPY"]);
  busy = false;
  await a.settle();
  assert.deepEqual(mainOf(a.doc.value), ["SPY", "N"]);
});

test("a window that changed nothing never writes", async () => {
  const { server, open } = world(lists(["SPY"]));
  const a = open();
  await a.doc.pull();
  await a.doc.pull();
  await a.settle();
  assert.equal(server.puts, 0);
});
