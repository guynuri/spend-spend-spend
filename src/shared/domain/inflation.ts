/**
 * Inflation for the tax on investment gains (D-R40): the consumer price index (מדד המחירים לצרכן) and the
 * purchases ("lots") of each holding, so the tax is on the real gain, as the law has it.
 */
import { addMonths, dayOf, monthOf, type DateStr, type MonthStr } from '../dates';

/** One month of the index as the Central Bureau of Statistics publishes it. */
export interface CbsMonth {
  year: number;
  month: number;
  /** Change from the month before, in percent (rounded to 0.1). */
  percent: number;
  /** The index on the base current when it was published; bases change every few years. */
  currBase: { baseDesc: string; value: number };
}

/**
 * One continuous series from the published months: within a base the ratio of values, across a change of
 * base the published monthly change. Only ratios of the result mean anything.
 */
export function chainCpi(months: CbsMonth[]): Map<MonthStr, number> {
  const sorted = [...months].sort((a, b) => a.year - b.year || a.month - b.month);
  const out = new Map<MonthStr, number>();
  let prev: CbsMonth | null = null;
  let idx = 100;
  for (const m of sorted) {
    if (!(m.currBase?.value > 0)) continue;
    if (prev) idx = prev.currBase.baseDesc === m.currBase.baseDesc ? (idx * m.currBase.value) / prev.currBase.value : idx * (1 + m.percent / 100);
    out.set(`${m.year}-${String(m.month).padStart(2, '0')}` as MonthStr, idx);
    prev = m;
  }
  return out;
}

/**
 * The index known on date `d` (המדד הידוע): a month's index is published on the 15th of the next month, so
 * from the 15th it is last month's, before it the month before that. When that month is not out yet (or
 * not loaded), the latest earlier month in `cpi`.
 */
export function knownIndex(cpi: Map<MonthStr, number>, d: DateStr): number | null {
  let m = addMonths(monthOf(d), dayOf(d) >= 15 ? -1 : -2);
  for (let k = 0; k < 3; k++, m = addMonths(m, -1)) {
    const v = cpi.get(m);
    if (v !== undefined) return v;
  }
  return null;
}

/** A purchase of a holding: its cost and the date it was bought (null: not known). */
export interface Lot {
  id: string;
  date: DateStr | null;
  quantity: number | null;
  costMinor: number;
}

/**
 * The part of the gain that is only inflation: each purchase's cost times the rise of the known index from
 * its date to `today` (no rise, nothing). Purchases without a date add nothing, so their gain is taxed in
 * full. `dated` is the cost of the purchases that have a date; `noIndex` the part of it whose index is not
 * loaded (no inflation taken off).
 */
export function inflationAmount(lots: Lot[], cpi: Map<MonthStr, number>, today: DateStr): { inflationMinor: number; datedMinor: number; noIndexMinor: number } {
  const now = knownIndex(cpi, today);
  let inflation = 0;
  let dated = 0;
  let noIndex = 0;
  for (const l of lots) {
    if (!l.date || l.costMinor <= 0) continue;
    dated += l.costMinor;
    const then = knownIndex(cpi, l.date);
    // dated, but the index for it is not loaded (not fetched yet, or before 2000)
    if (now === null || then === null) noIndex += l.costMinor;
    else inflation += l.costMinor * Math.max(0, now / then - 1);
  }
  return { inflationMinor: Math.round(inflation), datedMinor: dated, noIndexMinor: noIndex };
}

export interface LotChanges {
  insert: Lot[];
  update: { id: string; costMinor: number; quantity: number | null }[];
  delete: string[];
}

/**
 * Keeps a holding's purchases in step with its total cost. More cost than the purchases add up to is a new
 * purchase dated `date` (null when not known, e.g. a holding first seen in a file); less is a sale,
 * taken from the oldest purchases first (undated ones count as oldest).
 */
export function reconcileLots(lots: Lot[], costMinor: number | null, quantityAdded: number | null, date: DateStr | null, newId: () => string): LotChanges {
  const out: LotChanges = { insert: [], update: [], delete: [] };
  const total = lots.reduce((s, l) => s + l.costMinor, 0);
  const cost = Math.max(0, costMinor ?? 0);
  if (cost > total) {
    out.insert.push({ id: newId(), date, quantity: quantityAdded !== null && quantityAdded > 0 ? quantityAdded : null, costMinor: cost - total });
    return out;
  }
  let cut = total - cost;
  const oldest = [...lots].sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''));
  for (const l of oldest) {
    if (cut <= 0) break;
    if (l.costMinor <= cut) {
      cut -= l.costMinor;
      out.delete.push(l.id);
    } else {
      const left = l.costMinor - cut;
      out.update.push({ id: l.id, costMinor: left, quantity: l.quantity !== null ? (l.quantity * left) / l.costMinor : null });
      cut = 0;
    }
  }
  return out;
}
