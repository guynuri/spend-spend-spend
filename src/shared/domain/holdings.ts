/**
 * Investment holdings set aside for goals (D-R38).
 *
 * A holding can be split between several goals and a goal can draw on several holdings. Each part is
 * either a share of the holding (a percentage of whatever it is worth that day, so it moves with the
 * market) or a fixed amount. Shares are taken first; fixed amounts come out of what is left, goal by
 * goal in priority order, and a fixed amount the holding cannot cover shows how much is missing.
 * Whatever is not set aside is "free".
 */

export interface AllocationIn {
  goal_id: string;
  holding_id: string;
  percent_bp: number | null;
  amount_minor: number | null;
}

export interface AllocatedPart {
  goalId: string;
  holdingId: string;
  percentBp: number | null;
  amountMinor: number | null;
  /** What this part is worth now. */
  valueMinor: number;
  /** A fixed amount the holding could not cover. */
  shortMinor: number;
}

export interface HoldingSplit {
  holdingId: string;
  valueMinor: number;
  allocatedMinor: number;
  freeMinor: number;
  /** Σ percentage shares, in basis points (≤ 10 000). */
  percentBp: number;
}

/**
 * Splits each holding's value between its goals.
 * `goalRank` orders fixed amounts (lower first); goals missing from it go last.
 */
export function splitHoldings(values: Map<string, number>, allocations: AllocationIn[], goalRank: Map<string, number>): { parts: AllocatedPart[]; holdings: Map<string, HoldingSplit> } {
  const parts: AllocatedPart[] = [];
  const holdings = new Map<string, HoldingSplit>();
  const byHolding = new Map<string, AllocationIn[]>();
  for (const a of allocations) {
    const l = byHolding.get(a.holding_id) ?? [];
    l.push(a);
    byHolding.set(a.holding_id, l);
  }
  const rank = (g: string) => goalRank.get(g) ?? Number.MAX_SAFE_INTEGER;
  for (const [hid, raw] of values) {
    const value = Math.max(0, raw);
    const list = byHolding.get(hid) ?? [];
    let left = value;
    let bp = 0;
    for (const a of list.filter((x) => x.percent_bp !== null)) {
      const share = Math.min(left, Math.round((value * a.percent_bp!) / 10000));
      left -= share;
      bp += a.percent_bp!;
      parts.push({ goalId: a.goal_id, holdingId: hid, percentBp: a.percent_bp, amountMinor: null, valueMinor: share, shortMinor: 0 });
    }
    const fixed = list.filter((x) => x.amount_minor !== null).sort((x, y) => rank(x.goal_id) - rank(y.goal_id) || (x.goal_id < y.goal_id ? -1 : 1));
    for (const a of fixed) {
      const take = Math.min(left, a.amount_minor!);
      left -= take;
      parts.push({ goalId: a.goal_id, holdingId: hid, percentBp: null, amountMinor: a.amount_minor, valueMinor: take, shortMinor: a.amount_minor! - take });
    }
    holdings.set(hid, { holdingId: hid, valueMinor: value, allocatedMinor: value - left, freeMinor: left, percentBp: bp });
  }
  return { parts, holdings };
}

/** Σ investment value per goal. */
export function investedByGoal(parts: AllocatedPart[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const p of parts) m.set(p.goalId, (m.get(p.goalId) ?? 0) + p.valueMinor);
  return m;
}

/**
 * The value of each holding at date `d`: its latest recorded value on or before `d` (0 before the first).
 * `history` rows are (holding_id, date, value_minor) in any order.
 */
export function valuesAt(history: { holding_id: string; date: string; value_minor: number }[], d: string): Map<string, number> {
  const best = new Map<string, { date: string; v: number }>();
  for (const h of history) {
    if (h.date > d) continue;
    const b = best.get(h.holding_id);
    if (!b || h.date > b.date) best.set(h.holding_id, { date: h.date, v: h.value_minor });
  }
  return new Map([...best].map(([k, v]) => [k, v.v]));
}

/**
 * What the holdings set aside for each goal were worth over time: one point per day on which any holding's
 * value changed (and the goal's amount with it). Built in one pass over the value history.
 */
export function investedSeries(history: { holding_id: string; date: string; value_minor: number }[], allocations: AllocationIn[], goalRank: Map<string, number>): Map<string, { date: string; minor: number }[]> {
  const out = new Map<string, { date: string; minor: number }[]>();
  if (!allocations.length) return out;
  const used = new Set(allocations.map((a) => a.holding_id));
  const sorted = history.filter((h) => used.has(h.holding_id)).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const values = new Map<string, number>();
  for (let i = 0; i < sorted.length; ) {
    const d = sorted[i]!.date;
    for (; i < sorted.length && sorted[i]!.date === d; i++) values.set(sorted[i]!.holding_id, sorted[i]!.value_minor);
    const by = investedByGoal(splitHoldings(values, allocations, goalRank).parts);
    for (const g of new Set(allocations.map((a) => a.goal_id))) {
      const pts = out.get(g) ?? [];
      const v = by.get(g) ?? 0;
      if (!pts.length || pts[pts.length - 1]!.minor !== v) pts.push({ date: d, minor: v });
      out.set(g, pts);
    }
  }
  return out;
}

/** A step series' value on date `d` (0 before its first point). */
export const valueOn = (pts: { date: string; minor: number }[] | undefined, d: string) => {
  let v = 0;
  for (const p of pts ?? []) {
    if (p.date > d) break;
    v = p.minor;
  }
  return v;
};

/** Total percentage share of one holding across goals, leaving out one goal's own share (for "is there room?" checks). */
export function percentTaken(allocations: AllocationIn[], holdingId: string, exceptGoal?: string): number {
  return allocations.filter((a) => a.holding_id === holdingId && a.goal_id !== exceptGoal && a.percent_bp !== null).reduce((s, a) => s + a.percent_bp!, 0);
}

export const HOLDING_KINDS = ['stock', 'etf', 'fund', 'money_market', 'bond', 'cash', 'other'] as const;
export type HoldingKind = (typeof HOLDING_KINDS)[number];

/** A first guess of the kind from the security's name (Hebrew and English); the user can change it. */
export function guessKind(name: string): HoldingKind {
  const n = name.toLowerCase();
  if (/כספית|money market|כספי/.test(n)) return 'money_market';
  if (/מזומן|יתרה כספית|\bcash\b/.test(n)) return 'cash';
  if (/אג"ח|אג''ח|אגח|שקלית|גליל|ממשלתי|bond|treasury/.test(n)) return 'bond';
  if (/\betf\b|מחקה|תעודת סל|ת\.?סל|ishares|invesco|vanguard|spdr|קסם|הראל סל|תכלית|\bmtf\b/.test(n)) return 'etf';
  if (/קרן|קרנות|fund/.test(n)) return 'fund';
  return name.trim() ? 'stock' : 'other';
}
