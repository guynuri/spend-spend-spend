import { describe, expect, it } from 'vitest';
import { guessKind, investedByGoal, investedSeries, percentTaken, splitHoldings, valueOn, valuesAt, type AllocationIn } from '../../src/shared/domain/holdings';
import { goalView, netOfTax, type GoalIn } from '../../src/shared/domain/goals';
import { goalTaxes, holdingTax, type TaxHolding } from '../../src/shared/domain/tax';
import { currencyOf, parseHoldings } from '../../src/shared/import/holdings';
import { major } from '../../src/server/lib/prices';

const a = (goal: string, holding: string, pct: number | null, amt: number | null = null): AllocationIn => ({ goal_id: goal, holding_id: holding, percent_bp: pct, amount_minor: amt });

describe('splitHoldings (D-R38)', () => {
  it('30 % of the Nasdaq fund to the car and 20 % to the trip, whatever it is worth', () => {
    const rank = new Map([['car', 0], ['trip', 1]]);
    const al = [a('car', 'nasdaq', 3000), a('trip', 'nasdaq', 2000)];
    for (const value of [100_000_00, 80_000_00]) {
      const s = splitHoldings(new Map([['nasdaq', value]]), al, rank);
      const by = investedByGoal(s.parts);
      expect(by.get('car')).toBe(value * 0.3);
      expect(by.get('trip')).toBe(value * 0.2);
      expect(s.holdings.get('nasdaq')).toMatchObject({ allocatedMinor: value * 0.5, freeMinor: value * 0.5, percentBp: 5000 });
    }
  });

  it('a goal combines several holdings (Nasdaq + money-market fund)', () => {
    const s = splitHoldings(new Map([['nasdaq', 50_000_00], ['mm', 20_000_00]]), [a('car', 'nasdaq', 3000), a('car', 'mm', null, 5_000_00)], new Map([['car', 0]]));
    expect(investedByGoal(s.parts).get('car')).toBe(15_000_00 + 5_000_00);
  });

  it('fixed amounts come after shares, by goal priority, and show what is missing', () => {
    const rank = new Map([['first', 0], ['second', 1]]);
    const s = splitHoldings(new Map([['h', 10_000_00]]), [a('second', 'h', null, 3_000_00), a('first', 'h', null, 4_000_00), a('pct', 'h', 5000)], rank);
    const part = (g: string) => s.parts.find((p) => p.goalId === g)!;
    expect(part('pct').valueMinor).toBe(5_000_00);
    expect(part('first')).toMatchObject({ valueMinor: 4_000_00, shortMinor: 0 });
    expect(part('second')).toMatchObject({ valueMinor: 1_000_00, shortMinor: 2_000_00 });
    expect(s.holdings.get('h')!.freeMinor).toBe(0);
  });

  it('percentTaken leaves out the goal being edited', () => {
    const al = [a('car', 'h', 3000), a('trip', 'h', 2000)];
    expect(percentTaken(al, 'h')).toBe(5000);
    expect(percentTaken(al, 'h', 'car')).toBe(2000);
  });

  it('valuesAt takes the latest value on or before the date', () => {
    const hist = [
      { holding_id: 'h', date: '2026-01-01', value_minor: 100 },
      { holding_id: 'h', date: '2026-03-01', value_minor: 300 },
      { holding_id: 'g', date: '2026-04-01', value_minor: 9 },
    ];
    expect([...valuesAt(hist, '2026-02-15')]).toEqual([['h', 100]]);
    expect(valuesAt(hist, '2026-05-01').get('h')).toBe(300);
  });
});

describe('goals with investments', () => {
  const g: GoalIn = { id: 'car', name: 'Car', target_minor: 100_000_00, start_minor: 10_000_00, start_date: '2026-01-01', target_date: '2027-01-01', priority: 1, status: 'active' };
  it('investments count toward saved and progress, not toward pace', () => {
    const v = goalView(g, [{ goal_id: 'car', date: '2026-02-10', amount_minor: 5_000_00 }], '2026-04-15', 40_000_00);
    expect(v.savedMinor).toBe(55_000_00);
    expect(v.investedMinor).toBe(40_000_00);
    expect(v.progress).toBeCloseTo(0.55);
    expect(v.status).toBe('on_track');
    expect(v.milestones.map((m) => m.pct)).toEqual([25, 50]);
    expect(v.milestones.find((m) => m.pct === 50)!.date).toBe('2026-04-15');
  });
  it('without investments nothing changes', () => {
    expect(goalView(g, [], '2026-04-15').investedMinor).toBe(0);
  });
});

describe('parseHoldings', () => {
  it('reads an Israeli broker export (Hebrew headers, shekel value column, total row)', () => {
    const grid = [
      ['תיק ניירות ערך', null, null, null, null, null],
      [null, null, null, null, null, null],
      ['שם נייר', 'מספר נייר', 'כמות', 'שער', 'שווי בש"ח', '% מהתיק'],
      ['קסם KTF נאסד"ק 100', '5124482', '1,200', '3,250.5', '39,006.00', '65%'],
      ['מיטב קרן כספית שקלית', '5130919', 15000, 140.2, 21030, '35%'],
      ['סה"כ', null, null, null, '60,036.00', '100%'],
    ];
    const p = parseHoldings(grid)!;
    expect(p.headerRow).toBe(2);
    expect(p.rows).toHaveLength(2);
    expect(p.rows[0]).toMatchObject({ securityKey: '5124482', quantity: 1200, valueMinor: 39_006_00, kind: 'etf', currency: 'ILS', computed: false });
    expect(p.rows[1]).toMatchObject({ securityKey: '5130919', kind: 'money_market', valueMinor: 21_030_00 });
  });

  it('reads an English CSV-style export and computes value from units × price when needed', () => {
    const grid = [
      ['Account Number', 'Symbol', 'Description', 'Quantity', 'Last Price', 'Cost Basis Total'],
      ['X1', 'QQQ', 'INVESCO QQQ TRUST', 10, 500, 4000],
    ];
    const r = parseHoldings(grid)!.rows[0]!;
    expect(r).toMatchObject({ securityKey: 'QQQ', name: 'INVESCO QQQ TRUST', valueMinor: 5000_00, costMinor: 4000_00, computed: true, kind: 'etf' });
  });

  it('null for a bank statement', () => {
    expect(parseHoldings([['תאריך', 'תיאור', 'חובה', 'זכות', 'יתרה'], ['01/01/2026', 'x', 1, null, 2]])).toBeNull();
  });

  it('guesses kinds', () => {
    expect(guessKind('הראל קרן כספית')).toBe('money_market');
    expect(guessKind('iShares S&P 500')).toBe('etf');
    expect(guessKind('טבע')).toBe('stock');
    expect(guessKind('ממשלתי שקלית 0327')).toBe('bond');
  });
});

describe('review fixes (PR #37)', () => {
  const head = ['שם נייר', 'מספר נייר', 'כמות', 'שער', 'מטבע'];
  it('a Hebrew price (שער) without a value column is in agorot', () => {
    const r = parseHoldings([head, ['קסם נאסד"ק', '5124482', 1850, 4321.1, 'ש"ח']])!.rows[0]!;
    expect(r.valueMinor).toBe(Math.round(1850 * 4321.1));
    expect(r.computed).toBe(true);
  });
  it('total rows in every Hebrew spelling are skipped', () => {
    for (const label of ['סך הכל', 'סך הכול', 'סה"כ', 'סך הכל:'])
      expect(parseHoldings([['שם נייר', 'שווי'], ['א', 100], [label, 100]])!.rows.map((x) => x.name)).toEqual(['א']);
  });
  it('currency names map to ISO codes; unknown text is not sent', () => {
    expect(currencyOf('דולר')).toBe('USD');
    expect(currencyOf('$')).toBe('USD');
    expect(currencyOf('אירו')).toBe('EUR');
    expect(currencyOf('ש"ח')).toBe('ILS');
    expect(currencyOf('usd')).toBe('USD');
    expect(currencyOf('מטבע זר')).toBeNull();
    const rows = parseHoldings([['שם נייר', 'שווי בש"ח', 'מטבע'], ['Apple', 1000, 'דולר'], ['X', 5, 'מטבע זר']])!.rows;
    expect(rows.map((x) => x.currency)).toEqual(['USD', 'ILS']);
  });
  it('a negative line is skipped, the rest imports', () => {
    const p = parseHoldings([['שם נייר', 'שווי'], ['יתרה במזומן', '(1,250.00)'], ['קרן', 500]])!;
    expect(p.rows.map((x) => x.name)).toEqual(['קרן']);
    expect(p.skipped).toBe(1);
  });
  it('keys are upper case (a file and a hand entry match)', () => {
    expect(parseHoldings([['Name', 'Value'], ['iShares Core S&P 500', 10]])!.rows[0]!.securityKey).toBe('ISHARES CORE S&P 500');
  });
  it('quotes in minor units are divided by 100 before the exchange rate', () => {
    expect(major('GBp')).toEqual({ cur: 'GBP', div: 100 });
    expect(major('ILA')).toEqual({ cur: 'ILS', div: 100 });
    expect(major('GBP')).toEqual({ cur: 'GBP', div: 1 });
    expect(major('usd')).toEqual({ cur: 'USD', div: 1 });
  });
  it('a milestone reached through investments keeps the date it was first reached', () => {
    const g: GoalIn = { id: 'car', name: 'Car', target_minor: 100_00, start_minor: 0, start_date: '2026-01-01', target_date: null, priority: 1, status: 'active' };
    const hist = [
      { holding_id: 'h', date: '2026-02-01', value_minor: 100_00 },
      { holding_id: 'h', date: '2026-03-10', value_minor: 200_00 },
      { holding_id: 'h', date: '2026-04-01', value_minor: 180_00 },
    ];
    const ser = investedSeries(hist, [a('car', 'h', 3000)], new Map([['car', 0]])).get('car')!;
    expect(ser).toEqual([{ date: '2026-02-01', minor: 30_00 }, { date: '2026-03-10', minor: 60_00 }, { date: '2026-04-01', minor: 54_00 }]);
    expect(valueOn(ser, '2026-03-31')).toBe(60_00);
    expect(valueOn(ser, '2026-01-15')).toBe(0);
    for (const T of ['2026-05-31', '2026-06-30']) {
      const v = goalView(g, [], T, valueOn(ser, T), ser);
      expect(v.milestones).toEqual([{ pct: 25, date: '2026-02-01' }, { pct: 50, date: '2026-03-10' }]);
    }
  });
});

describe('tax on gains, per goal (D-R39)', () => {
  const H = (id: string, kind: TaxHolding['kind'], valueMinor: number, costMinor: number | null): TaxHolding => ({ id, kind, valueMinor, costMinor, currency: 'ILS', lots: [] });
  const NO_CPI = new Map<string, number>();
  const T = '2026-12-20';
  const tax = (h: TaxHolding) => {
    const r = holdingTax(h, NO_CPI, T);
    return { taxMinor: r.taxMinor, known: r.known };
  };

  it('25 % of the gain; no tax on a loss or on cash; unknown when the cost is missing', () => {
    expect(tax(H('a', 'etf', 80_000_00, 60_000_00))).toEqual({ taxMinor: 5_000_00, known: true });
    expect(tax(H('b', 'money_market', 36_465_00, 35_900_00))).toEqual({ taxMinor: 141_25, known: true });
    expect(tax(H('c', 'stock', 9_000_00, 10_000_00))).toEqual({ taxMinor: 0, known: true });
    expect(tax(H('d', 'cash', 5_000_00, null))).toEqual({ taxMinor: 0, known: true });
    expect(tax(H('e', 'fund', 5_000_00, null))).toEqual({ taxMinor: 0, known: false });
  });

  it('a goal carries its share of each holding it draws on', () => {
    const held = new Map([
      ['nas', H('nas', 'etf', 80_000_00, 60_000_00)], // tax 5,000
      ['mm', H('mm', 'money_market', 40_000_00, 38_000_00)], // tax 500
      ['x', H('x', 'stock', 10_000_00, null)],
    ]);
    const al = [
      { goal_id: 'car', holding_id: 'nas', percent_bp: 3000, amount_minor: null },
      { goal_id: 'trip', holding_id: 'nas', percent_bp: 2000, amount_minor: null },
      { goal_id: 'trip', holding_id: 'mm', percent_bp: null, amount_minor: 10_000_00 },
      { goal_id: 'car', holding_id: 'x', percent_bp: 5000, amount_minor: null },
    ];
    const { parts } = splitHoldings(new Map([...held].map(([k, h]) => [k, h.valueMinor])), al, new Map());
    const t = goalTaxes(parts, held, NO_CPI, T);
    expect(t.get('car')).toEqual({ taxMinor: 1_500_00, noCostMinor: 5_000_00, inflationMinor: 0, noDateMinor: 24_000_00 }); // no purchase dates: all undated
    expect(t.get('trip')).toEqual({ taxMinor: 1_000_00 + 125_00, noCostMinor: 0, inflationMinor: 0, noDateMinor: 26_000_00 });
  });

  it('after tax: saved, remaining, monthly need and status count the investments net of tax', () => {
    const g = goalView(
      { id: 'trip', name: 'Trip', target_minor: 80_000_00, start_minor: 0, start_date: '2026-01-01', target_date: '2027-01-01', priority: 1, status: 'active' },
      [],
      '2026-12-01',
      80_000_00,
      [],
      { taxMinor: 2_000_00, noCostMinor: 0 },
    );
    expect(g.status).toBe('completed');
    const n = netOfTax(g, '2026-12-01');
    expect(n.savedMinor).toBe(78_000_00);
    expect(n.investedMinor).toBe(78_000_00);
    expect(n.remainingMinor).toBe(2_000_00);
    expect(n.requiredMonthlyMinor).toBe(1_000_00); // 2 months left
    expect(n.status).toBe('on_track');
    expect(n.progress).toBeCloseTo(0.975);
    // no investments: nothing changes
    const plain = goalView({ id: 'p', name: 'P', target_minor: 100, start_minor: 50, start_date: '2026-01-01', target_date: null, priority: 1, status: 'active' }, [], '2026-12-01');
    expect(netOfTax(plain, '2026-12-01')).toBe(plain);
  });
});
