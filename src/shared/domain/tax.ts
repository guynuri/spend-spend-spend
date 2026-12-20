/**
 * Israeli tax on investment gains, estimated for goals (D-R39). The rules live here only, so a change in
 * the law is a change to this file.
 *
 * Rules as of 2026, for an individual:
 * - Shares, ETFs (קרנות סל), mutual funds, money-market funds (קרן כספית) and bonds: 25 % capital-gains tax
 *   on the gain when sold. The law taxes the real gain (above inflation since purchase). The app does not
 *   know the price index on each purchase date, so it taxes the whole gain: the estimate is a little high,
 *   and the "after tax" amount errs on the safe side. In a money-market fund most of the gain is often
 *   inflation, so its real tax is usually much lower than this estimate.
 * - A loss is not taxed (a holding at a loss counts as 0 here; offsetting it against gains is not assumed).
 * - Cash in the trading account is not taxed.
 * - Not covered: the surtax on very high incomes (מס יסף), a substantial shareholder's 30 %, and
 *   pension savings (קרן השתלמות, קופת גמל להשקעה), which have their own rules.
 */
import type { AllocatedPart, HoldingKind } from './holdings';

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
}

/** Tax if the whole holding were sold at its current value. `known` is false when its cost is missing. */
export function holdingTax(h: TaxHolding): { taxMinor: number; known: boolean } {
  const rate = GAIN_TAX_RATE[h.kind] ?? GAIN_TAX_RATE.other;
  if (rate === 0) return { taxMinor: 0, known: true };
  if (h.costMinor === null) return { taxMinor: 0, known: false };
  return { taxMinor: Math.round(Math.max(0, h.valueMinor - h.costMinor) * rate), known: true };
}

export interface GoalTax {
  /** Estimated tax on the investments set aside for the goal, if they were sold now. */
  taxMinor: number;
  /** Part of the goal's investments whose cost is unknown, so its tax could not be estimated. */
  noCostMinor: number;
}

/**
 * Tax per goal: each part of a holding carries its share of that holding's tax (part value ÷ holding value),
 * since selling 30 % of a fund realises 30 % of its gain.
 */
export function goalTaxes(parts: AllocatedPart[], holdings: Map<string, TaxHolding>): Map<string, GoalTax> {
  const out = new Map<string, GoalTax>();
  for (const p of parts) {
    const h = holdings.get(p.holdingId);
    if (!h || p.valueMinor <= 0 || h.valueMinor <= 0) continue;
    const { taxMinor, known } = holdingTax(h);
    const g = out.get(p.goalId) ?? { taxMinor: 0, noCostMinor: 0 };
    if (known) g.taxMinor += (taxMinor * p.valueMinor) / h.valueMinor;
    else g.noCostMinor += p.valueMinor;
    out.set(p.goalId, g);
  }
  for (const g of out.values()) g.taxMinor = Math.round(g.taxMinor);
  return out;
}
