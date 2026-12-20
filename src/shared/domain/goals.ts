/** Goals (PLAN §10.5). */
import { addDays, addMonths, daysBetween, monthEnd, monthOf, monthStart, type DateStr } from '../dates';
import { mean } from './common';

export interface GoalIn {
  id: string;
  name: string;
  target_minor: number;
  start_minor: number;
  start_date: DateStr;
  target_date: DateStr | null;
  priority: number;
  status: 'active' | 'completed' | 'archived';
}
export interface ContributionIn {
  goal_id: string;
  date: DateStr;
  amount_minor: number;
}
export type GoalStatus = 'completed' | 'on_track' | 'behind' | 'no_deadline';
export interface GoalView {
  id: string;
  name: string;
  targetMinor: number;
  /** Cash put aside (start + contributions) plus investments set aside for the goal. */
  savedMinor: number;
  /** The investments' part of savedMinor, at their latest value (D-R38). */
  investedMinor: number;
  /** Estimated tax on investedMinor's gains if sold now (D-R39). */
  taxMinor: number;
  /** Part of investedMinor whose cost is unknown, so its tax is not in taxMinor. */
  noCostMinor: number;
  /** Inflation taken off the gains before the tax (D-R40). */
  inflationMinor: number;
  /** Part of investedMinor in shekel holdings with a purchase of unknown date (no inflation taken off). */
  noDateMinor: number;
  progress: number;
  remainingMinor: number;
  requiredMonthlyMinor: number | null;
  expectedByNowMinor: number | null;
  status: GoalStatus;
  paceMinor: number;
  projectedFinish: DateStr | null;
  milestones: { pct: 25 | 50 | 75 | 100; date: DateStr }[];
  targetDate: DateStr | null;
  startDate: DateStr;
  priority: number;
  archived: boolean;
}

const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));

function statusOf(saved: number, target: number, targetDate: DateStr | null, expected: number | null, T: DateStr): GoalStatus {
  if (saved >= target) return 'completed';
  if (!targetDate) return 'no_deadline';
  if (targetDate < T) return 'behind';
  return saved >= expected! - 0.05 * target ? 'on_track' : 'behind';
}

/**
 * The goal as it would stand after paying the tax on its investments' gains (D-R39): what is saved, what is
 * left and what is needed each month count the investments net of tax. Milestones and pace are unchanged.
 */
export function netOfTax(v: GoalView, T: DateStr): GoalView {
  if (v.taxMinor <= 0) return v;
  const saved = v.savedMinor - v.taxMinor;
  const remaining = Math.max(0, v.targetMinor - saved);
  const required = v.targetDate ? Math.ceil(remaining / Math.max(1, Math.ceil(daysBetween(T, v.targetDate) / 30.4375))) : null;
  const status = v.archived ? v.status : statusOf(saved, v.targetMinor, v.targetDate, v.expectedByNowMinor, T);
  return {
    ...v,
    savedMinor: saved,
    investedMinor: v.investedMinor - v.taxMinor,
    progress: v.targetMinor > 0 ? clamp(saved / v.targetMinor, 0, 1) : 1,
    remainingMinor: remaining,
    requiredMonthlyMinor: required,
    status,
    projectedFinish: status === 'completed' ? null : v.paceMinor > 0 ? addDays(T, Math.ceil((remaining / v.paceMinor) * 30.4375)) : null,
  };
}

/** What the goal's investments were worth from `date` on (a step series, oldest first). */
export interface InvestedPoint {
  date: DateStr;
  minor: number;
}

/**
 * `investedSeries` dates the milestones the investments help reach: the first day the cash plus the
 * investments' value then crossed each threshold, so a milestone keeps its date (and is not "new" in every
 * monthly review).
 * `investedMinor`: what the holdings set aside for this goal are worth at T (D-R38). It counts toward
 * saved, progress and status; the pace counts only money added (contributions), since market moves are
 * not something to plan on.
 */
export function goalView(g: GoalIn, contribs: ContributionIn[], T: DateStr, investedMinor = 0, investedSeries: InvestedPoint[] = [], tax: { taxMinor: number; noCostMinor: number; inflationMinor?: number; noDateMinor?: number } = { taxMinor: 0, noCostMinor: 0 }): GoalView {
  const mine = contribs.filter((c) => c.goal_id === g.id && c.date <= T).sort((a, b) => (a.date < b.date ? -1 : 1));
  const invested = Math.max(0, Math.round(investedMinor));
  const saved = g.start_minor + mine.reduce((s, c) => s + c.amount_minor, 0) + invested;
  const progress = g.target_minor > 0 ? clamp(saved / g.target_minor, 0, 1) : 1;
  const remaining = Math.max(0, g.target_minor - saved);
  let required: number | null = null;
  let expected: number | null = null;
  if (g.target_date) {
    const monthsLeft = Math.max(1, Math.ceil(daysBetween(T, g.target_date) / 30.4375));
    required = Math.ceil(remaining / monthsLeft);
    expected = g.target_date <= g.start_date ? g.target_minor : Math.round(g.target_minor * clamp(daysBetween(g.start_date, T) / daysBetween(g.start_date, g.target_date), 0, 1));
  }
  const status = statusOf(saved, g.target_minor, g.target_date, expected, T);
  // pace: mean monthly contributions over the last 3 full months
  const cur = monthOf(T);
  const full = [1, 2, 3].map((k) => addMonths(cur, -k));
  const pace = Math.round(mean(full.map((m) => mine.filter((c) => c.date >= monthStart(m) && c.date <= monthEnd(m)).reduce((s, c) => s + c.amount_minor, 0))));
  const projectedFinish = status === 'completed' ? null : pace > 0 ? addDays(T, Math.ceil((remaining / pace) * 30.4375)) : null;
  // milestones: the first date on which the saved amount (cash + investments then) crossed each threshold
  const milestones: GoalView['milestones'] = [];
  const cross = (pct: 25 | 50 | 75 | 100, d: DateStr) => !milestones.some((m) => m.pct === pct) && milestones.push({ pct, date: d });
  const ser = investedSeries.filter((p) => p.date <= T).sort((a, b) => (a.date < b.date ? -1 : 1));
  const dates = [...new Set([g.start_date, ...mine.map((c) => c.date), ...ser.map((p) => p.date)])].sort();
  let ci = 0;
  let si = 0;
  let cash = g.start_minor;
  let inv = 0;
  for (const d of dates) {
    while (ci < mine.length && mine[ci]!.date <= d) cash += mine[ci++]!.amount_minor;
    while (si < ser.length && ser[si]!.date <= d) inv = Math.max(0, ser[si++]!.minor);
    for (const p of [25, 50, 75, 100] as const) if (g.target_minor > 0 && cash + inv >= (g.target_minor * p) / 100) cross(p, d < g.start_date ? g.start_date : d);
  }
  // investments with no value history given: reached by T
  if (invested > 0 && !ser.length) for (const p of [25, 50, 75, 100] as const) if (g.target_minor > 0 && saved >= (g.target_minor * p) / 100) cross(p, T);
  return {
    id: g.id,
    name: g.name,
    targetMinor: g.target_minor,
    savedMinor: saved,
    investedMinor: invested,
    taxMinor: Math.min(invested, Math.max(0, Math.round(tax.taxMinor))),
    noCostMinor: Math.max(0, Math.round(tax.noCostMinor)),
    inflationMinor: Math.max(0, Math.round(tax.inflationMinor ?? 0)),
    noDateMinor: Math.max(0, Math.round(tax.noDateMinor ?? 0)),
    progress,
    remainingMinor: remaining,
    requiredMonthlyMinor: required,
    expectedByNowMinor: expected,
    status,
    paceMinor: pace,
    projectedFinish,
    milestones,
    targetDate: g.target_date,
    startDate: g.start_date,
    priority: g.priority,
    archived: g.status === 'archived',
  };
}

export interface GoalsSummary {
  activeCount: number;
  totalSavedMinor: number;
  totalTargetMinor: number;
  behindCount: number;
  committedMonthlyMinor: number;
  surplusMinor: number;
  pctAllocated: number | null;
  noSurplus: boolean;
}

export function goalsSummary(views: GoalView[], surplusMonthly: number): GoalsSummary {
  const active = views.filter((v) => !v.archived && v.status !== 'completed');
  const committed = active.reduce((s, v) => s + (v.requiredMonthlyMinor ?? 0), 0);
  return {
    activeCount: active.length,
    totalSavedMinor: views.filter((v) => !v.archived).reduce((s, v) => s + v.savedMinor, 0),
    totalTargetMinor: views.filter((v) => !v.archived).reduce((s, v) => s + v.targetMinor, 0),
    behindCount: active.filter((v) => v.status === 'behind').length,
    committedMonthlyMinor: committed,
    surplusMinor: Math.round(surplusMonthly),
    pctAllocated: surplusMonthly > 0 ? committed / surplusMonthly : null,
    noSurplus: surplusMonthly <= 0,
  };
}
