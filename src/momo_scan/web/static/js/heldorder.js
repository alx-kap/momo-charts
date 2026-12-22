// The order of a list sorted by a column that moves with live prices. It holds while you work
// through the list, so ↓ always goes to the row below and no stock is skipped; it is worked out
// again for another list or sort, a new symbol, a blank that got its value, or when asked.

// Blanks last, whichever way the sort runs.
export function compareValues(x, y, dir) {
  if (x == null || y == null) return x == null ? (y == null ? 0 : 1) : -1;
  const by = typeof x === "string" ? x.localeCompare(y) : x - y;
  return dir === "asc" ? by : -by;
}

export class HeldOrder {
  constructor() { this.key = null; }

  // A new sort at the next `arrange`.
  release() { this.key = null; }

  // `symbols` in order. `key` names the list and its sort; `value(symbol)` is what it sorts by.
  arrange(symbols, { key, dir, value }) {
    const stale = key !== this.key || symbols.some((symbol) =>
      !this.ranks.has(symbol) || (this.blanks.has(symbol) && value(symbol) != null));
    if (stale) {
      const values = new Map(symbols.map((symbol) => [symbol, value(symbol)]));
      const sorted = [...symbols].sort((a, b) => compareValues(values.get(a), values.get(b), dir));
      this.key = key;
      this.ranks = new Map(sorted.map((symbol, i) => [symbol, i]));
      this.blanks = new Set(symbols.filter((symbol) => values.get(symbol) == null));
    }
    return [...symbols].sort((a, b) => this.ranks.get(a) - this.ranks.get(b));
  }
}
