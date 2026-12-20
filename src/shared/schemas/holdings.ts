import { z } from 'zod';
import { dateStr, id, posMinor, text } from './common';
import { HOLDING_KINDS, type HoldingKind } from '../domain/holdings';

const kind = z.enum(HOLDING_KINDS);
const quantity = z.number().min(0).max(1e12);
const symbol = z.string().trim().max(20).regex(/^[A-Za-z0-9^][A-Za-z0-9.\-=^]*$/);
const currency = z.string().trim().min(3).max(3).regex(/^[A-Za-z]{3}$/);

export const holdingCreate = z
  .object({
    accountId: id,
    name: text(80).min(1),
    securityId: text(30).optional(),
    kind: kind.optional(),
    quantity: quantity.optional(),
    valueMinor: posMinor,
    costMinor: posMinor.nullable().optional(),
    marketSymbol: symbol.nullable().optional(),
    /** When it was bought, if known (D-R40). */
    boughtOn: dateStr.nullable().optional(),
  })
  .strict();

/** Sets the date of one purchase (null: not known). */
export const lotPatch = z.object({ date: dateStr.nullable() }).strict();

export const holdingPatch = z
  .object({
    name: text(80).min(1).optional(),
    kind: kind.optional(),
    quantity: quantity.optional(),
    valueMinor: posMinor.optional(),
    costMinor: posMinor.nullable().optional(),
    marketSymbol: symbol.nullable().optional(),
  })
  .strict();

export const holdingsImport = z
  .object({
    accountId: id,
    asOf: dateStr,
    removeMissing: z.boolean(),
    rows: z
      .array(
        z
          .object({
            securityKey: text(60).min(1),
            securityId: text(30).nullable().optional(),
            name: text(80).min(1),
            kind,
            quantity,
            price: z.number().min(0).max(1e12).nullable().optional(),
            currency: currency.optional(),
            valueMinor: posMinor,
            costMinor: posMinor.nullable().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(300),
  })
  .strict();

/** One part: a share of the holding (basis points, 1–10 000) or a fixed amount. */
const share = { percentBp: z.number().int().min(1).max(10000).optional(), amountMinor: posMinor.refine((v) => v > 0).optional() };
const oneOf = (p: { percentBp?: number; amountMinor?: number }) => (p.percentBp === undefined) !== (p.amountMinor === undefined);

export const holdingAllocations = z.object({ parts: z.array(z.object({ goalId: id, ...share }).strict().refine(oneOf)).max(50) }).strict();
export const goalAllocations = z.object({ parts: z.array(z.object({ holdingId: id, ...share }).strict().refine(oneOf)).max(100) }).strict();

export interface HoldingPart {
  goalId: string;
  percentBp: number | null;
  amountMinor: number | null;
  valueMinor: number;
  shortMinor: number;
}

export interface HoldingView {
  id: string;
  accountId: string;
  securityKey: string;
  name: string;
  kind: HoldingKind;
  quantity: number;
  price: number | null;
  currency: string;
  valueMinor: number;
  costMinor: number | null;
  asOf: string;
  source: 'file' | 'manual' | 'market';
  marketSymbol: string | null;
  /** The value before the latest one (another day), for "since last time". */
  prevValueMinor: number | null;
  prevDate: string | null;
  allocatedMinor: number;
  freeMinor: number;
  percentBp: number;
  parts: HoldingPart[];
  /** Its purchases, oldest first (D-R40). */
  lots: { id: string; date: string | null; quantity: number | null; costMinor: number }[];
  /** Tax if all of it were sold today; null when the cost is not known. */
  tax: { taxMinor: number; inflationMinor: number; undatedMinor: number; noIndexMinor: number; shekel: boolean } | null;
}

export interface HoldingsResponse {
  accounts: { id: string; name: string; bankId: string | null; institution: string | null; valueMinor: number }[];
  holdings: HoldingView[];
  goals: { id: string; name: string; status: 'active' | 'completed'; targetMinor: number }[];
  /** gainMinor: value − cost over the holdings whose cost is known (null when none is). */
  totals: { valueMinor: number; allocatedMinor: number; freeMinor: number; gainMinor: number | null; prevValueMinor: number | null };
  pricesEnabled: boolean;
  today: string;
}
