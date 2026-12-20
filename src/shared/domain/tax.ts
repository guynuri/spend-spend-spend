/**
 * Israeli tax on investment gains, estimated for goals (D-R39, D-R40). The rules live here only, so a change
 * in the law is a change to this file.
 *
 * Rules as of 2026, for an individual:
 * - Shares, ETFs (קרנות סל), mutual funds, money-market funds (קרן כספית) and bonds: 25 % capital-gains tax
 *   on the real gain when sold — the gain above inflation since each purchase (by the known consumer price
 *   index on the purchase and sale dates; see inflation.ts).
 * - Inflation is taken off only for shekel holdings, and only for purchases with a date. A holding quoted in
 *   another currency (a US share or ETF bought directly) is measured differently by law, which the app
 *   does not model, so its whole gain is taxed; so is a purchase whose date is not known. Both make the
 *   estimate a little high, never low.
 * - A loss is not taxed (a holding at a loss counts as 0 here; offsetting it against gains is not assumed).
 * - Cash in the trading account is not taxed.
 * - Not covered: the surtax on very high incomes (מס יסף), a substantial shareholder's 30 %, and
 *   pension savings (קרן השתלמות, קופת גמל להשקעה), which have their own rules.
 */
import type { MonthStr, DateStr } from '../dates';
import type { AllocatedPart, HoldingKind } from './holdings';
import { inflationAmount, type Lot } from './inflation';

type TaxKind = HoldingKind;

/** Tax rate on the gain, by kind of holding. */
export const GAIN_TAX_RATE: Record<TaxKind, number> = {
  stock: 0.25,
  etf: 0.25,
  fund: 0.25,
  money_market: 0.25,
  bond: 0.25,
  other: 0.25,
  cash: 0,
};

export interface TaxHolding {
  id: string;
  kind: TaxKind;
  valueMinor: number;
  /** What was paid for it; null when the file or the user did not give it. */
  costMinor: number | null;
  /** Quote currency (ILS, ILA = agorot, USD, …); null when not known (taken as shekels). */
  currency: string | null;
  /** Its purchases; their costs add up to costMinor. */
  lots: Lot[];
}

/** Shekel holdings get the inflation adjustment (D-R40). */
export const isShekel = (currency: string | null) => !currency || currency === 'ILS' || currency === 'ILA';

export interface HoldingTax {
  taxMinor: number;
  /** False when the cost is missing, so no tax could be estimated. */
  known: boolean;
  /** The part of the gain that is only inflation (not taxed). */
  inflationMinor: number;
  /** Cost of shekel purchases without a date, whose inflation is not taken off. */
  undatedMinor: number;
  /** Cost of dated purchases whose price index is not loaded yet (no inflation taken off for now). */
  noIndexMinor: number;
}

/** Tax if the whole holding were sold at its current value, on its real gain. */
export function holdingTax(h: TaxHolding, cpi: Map<MonthStr, number>, today: DateStr): HoldingTax {
  const rate = GAIN_TAX_RATE[h.kind] ?? GAIN_TAX_RATE.other;
  if (rate === 0) return { taxMinor: 0, known: true, inflationMinor: 0, undatedMinor: 0, noIndexMinor: 0 };
  if (h.costMinor === null) return { taxMinor: 0, known: false, inflationMinor: 0, undatedMinor: 0, noIndexMinor: 0 };
  const gain = Math.max(0, h.valueMinor - h.costMinor);
  if (!isShekel(h.currency)) return { taxMinor: Math.round(gain * rate), known: true, inflationMinor: 0, undatedMinor: 0, noIndexMinor: 0 };
  const { inflationMinor, datedMinor, noIndexMinor } = inflationAmount(h.lots, cpi, today);
  const inflation = Math.min(gain, inflationMinor);
  return { taxMinor: Math.round((gain - inflation) * rate), known: true, inflationMinor: inflation, undatedMinor: Math.max(0, h.costMinor - datedMinor), noIndexMinor };
}

export interface GoalTax {
  /** Estimated tax on the investments set aside for the goal, if they were sold now. */
  taxMinor: number;
  /** Part of the goal's investments whose cost is unknown, so its tax could not be estimated. */
  noCostMinor: number;
  /** The goal's share of the inflation taken off its investments' gains. */
  inflationMinor: number;
  /** Part of the goal's investments in shekel holdings with purchases of unknown date. */
  noDateMinor: number;
}

/**
 * Tax per goal: each part of a holding carries its share of that holding's tax (part value ÷ holding value),
 * since selling 30 % of a fund realises 30 % of its gain.
 */
export function goalTaxes(parts: AllocatedPart[], holdings: Map<string, TaxHolding>, cpi: Map<MonthStr, number>, today: DateStr): Map<string, GoalTax> {
  const out = new Map<string, GoalTax>();
  const taxes = new Map<string, HoldingTax>();
  for (const p of parts) {
    const h = holdings.get(p.holdingId);
    if (!h || p.valueMinor <= 0 || h.valueMinor <= 0) continue;
    const t = taxes.get(h.id) ?? holdingTax(h, cpi, today);
    taxes.set(h.id, t);
    const g = out.get(p.goalId) ?? { taxMinor: 0, noCostMinor: 0, inflationMinor: 0, noDateMinor: 0 };
    const share = p.valueMinor / h.valueMinor;
    if (!t.known) g.noCostMinor += p.valueMinor;
    else {
      g.taxMinor += t.taxMinor * share;
      g.inflationMinor += t.inflationMinor * share;
      if (t.undatedMinor > 0 && t.taxMinor > 0) g.noDateMinor += p.valueMinor;
    }
    out.set(p.goalId, g);
  }
  for (const g of out.values()) {
    g.taxMinor = Math.round(g.taxMinor);
    g.inflationMinor = Math.round(g.inflationMinor);
  }
  return out;
}
