import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { chainCpi, inflationAmount, knownIndex, reconcileLots, type CbsMonth, type Lot } from '../../src/shared/domain/inflation';
import { holdingTax } from '../../src/shared/domain/tax';

// the real published index (CBS series 120010), January 2000 – November 2026
const months = JSON.parse(readFileSync('fixtures/cpi/cbs-120010.json', 'utf8')) as CbsMonth[];
const cpi = chainCpi(months);
const at = (m: string) => cpi.get(m)!;

describe('price index (D-R40)', () => {
  it('chains the published bases into one series', () => {
    expect(cpi.size).toBe(323);
    // across the 2022 → 2024 base change and the 2020 → 2022 one: the published monthly change
    expect(at('2023-01') / at('2022-12')).toBeCloseTo(1.003, 6);
    // within a base: the ratio of published values (2024 base: Nov 105.0, Oct 105.2)
    expect(at('2026-11') / at('2026-10')).toBeCloseTo(105.0 / 105.2, 6);
    // a year across months matches the published yearly change (+1.4 % to November 2026) to rounding
    expect(at('2026-11') / at('2025-11') - 1).toBeCloseTo(0.014, 2);
  });

  it('the known index: last month from the 15th, the month before that until then', () => {
    expect(knownIndex(cpi, '2026-12-20')).toBe(at('2026-11'));
    expect(knownIndex(cpi, '2026-12-14')).toBe(at('2026-10'));
    // not out yet: the latest earlier month
    expect(knownIndex(cpi, '2027-02-20')).toBe(at('2026-11'));
    expect(knownIndex(new Map(), '2026-12-20')).toBeNull();
  });

  it('inflation on dated purchases only', () => {
    const lots: Lot[] = [
      { id: 'a', date: '2024-01-20', quantity: null, costMinor: 10_000_00 },
      { id: 'b', date: null, quantity: null, costMinor: 5_000_00 },
    ];
    const r = inflationAmount(lots, cpi, '2026-12-20');
    expect(r.datedMinor).toBe(10_000_00);
    expect(r.inflationMinor).toBe(Math.round(10_000_00 * (at('2026-11') / at('2023-12') - 1)));
    expect(r.inflationMinor).toBeGreaterThan(0);
  });
});

describe('purchases follow the total cost (D-R40)', () => {
  let n = 0;
  const id = () => `n${++n}`;
  const lots: Lot[] = [
    { id: 'old', date: null, quantity: 100, costMinor: 10_000_00 },
    { id: 'mar', date: '2026-03-01', quantity: 10, costMinor: 1_000_00 },
  ];

  it('more cost is a purchase on the file date', () => {
    expect(reconcileLots(lots, 12_500_00, 12, '2026-12-01', id)).toEqual({ insert: [{ id: 'n1', date: '2026-12-01', quantity: 12, costMinor: 1_500_00 }], update: [], delete: [] });
    expect(reconcileLots(lots, 11_000_00, 0, '2026-12-01', id)).toEqual({ insert: [], update: [], delete: [] });
  });

  it('less cost is a sale from the oldest purchases (undated first)', () => {
    expect(reconcileLots(lots, 6_000_00, -40, '2026-12-01', id)).toEqual({ insert: [], update: [{ id: 'old', costMinor: 5_000_00, quantity: 50 }], delete: [] });
    expect(reconcileLots(lots, 500_00, -105, '2026-12-01', id)).toEqual({ insert: [], update: [{ id: 'mar', costMinor: 500_00, quantity: 5 }], delete: ['old'] });
  });

  it('a first cost with no date', () => {
    expect(reconcileLots([], 2_000_00, 3, null, id).insert[0]).toMatchObject({ date: null, costMinor: 2_000_00, quantity: 3 });
  });
});

describe('tax on the real gain (D-R40)', () => {
  const T = '2026-12-20';
  const fund = (currency: string | null, date: string | null) =>
    holdingTax({ id: 'f', kind: 'fund', valueMinor: 120_000_00, costMinor: 100_000_00, currency, lots: [{ id: 'l', date, quantity: null, costMinor: 100_000_00 }] }, cpi, T);

  it('a shekel fund: 25 % of the gain above inflation', () => {
    const infl = Math.round(100_000_00 * (at('2026-11') / at('2023-05') - 1));
    const r = fund('ILS', '2023-06-20');
    expect(r.inflationMinor).toBe(infl);
    expect(r.taxMinor).toBe(Math.round((20_000_00 - infl) * 0.25));
    expect(r.undatedMinor).toBe(0);
    // TASE agorot quotes are shekels too
    expect(fund('ILA', '2023-06-20').taxMinor).toBe(r.taxMinor);
  });

  it('a dated purchase whose index is not loaded is not "undated" (PR #38 review)', () => {
    const r = holdingTax({ id: 'f', kind: 'fund', valueMinor: 120_000_00, costMinor: 100_000_00, currency: 'ILS', lots: [{ id: 'l', date: '2023-06-20', quantity: null, costMinor: 100_000_00 }] }, new Map(), T);
    expect(r).toMatchObject({ taxMinor: 5_000_00, inflationMinor: 0, undatedMinor: 0, noIndexMinor: 100_000_00 });
  });

  it('no date, or a foreign currency: the whole gain', () => {
    expect(fund('ILS', null)).toMatchObject({ taxMinor: 5_000_00, inflationMinor: 0, undatedMinor: 100_000_00 });
    expect(fund('USD', '2023-06-20')).toMatchObject({ taxMinor: 5_000_00, inflationMinor: 0 });
  });

  it('inflation above the gain: no tax', () => {
    const r = holdingTax({ id: 'm', kind: 'money_market', valueMinor: 101_000_00, costMinor: 100_000_00, currency: 'ILS', lots: [{ id: 'l', date: '2020-01-20', quantity: null, costMinor: 100_000_00 }] }, cpi, T);
    expect(r.taxMinor).toBe(0);
    expect(r.inflationMinor).toBe(1_000_00);
  });
});
