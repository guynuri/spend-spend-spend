import { describe, expect, it } from 'vitest';
import { json, ownerSetup } from './helpers';
import { todayInTz, addDays } from '../../src/shared/dates';
import type { GoalView } from '../../src/shared/domain/goals';
import type { HoldingsResponse } from '../../src/shared/schemas/holdings';
import type { Account } from '../../src/shared/schemas/ledger';
import { chainCpi, knownIndex } from '../../src/shared/domain/inflation';
import { cpiSource } from '../../src/server/lib/cpi';

describe('investments set aside for goals (D-R38)', () => {
  it('file → holdings; a holding split between goals; a goal funded by two holdings; account value follows', async () => {
    const o = await ownerSetup();
    const cookie = o.cookie;
    const today = todayInTz('Asia/Jerusalem');
    const acc = (await json<{ id: string }>('POST', '/api/accounts', { cookie, body: { name: 'IBI', type: 'investment' } })).body.id;
    const checking = (await json<{ id: string }>('POST', '/api/accounts', { cookie, body: { name: 'Chk', type: 'checking' } })).body.id;
    const car = (await json<{ id: string }>('POST', '/api/goals', { cookie, body: { name: 'Car', targetMinor: 100_000_00 } })).body.id;
    const trip = (await json<{ id: string }>('POST', '/api/goals', { cookie, body: { name: 'Trip', targetMinor: 20_000_00 } })).body.id;

    // only an investment account takes holdings
    const rows = [
      { securityKey: '5124482', securityId: '5124482', name: 'Nasdaq 100', kind: 'etf', quantity: 100, valueMinor: 50_000_00, costMinor: 40_000_00 },
      { securityKey: '5130919', securityId: '5130919', name: 'קרן כספית', kind: 'money_market', quantity: 1000, valueMinor: 20_000_00 },
    ];
    expect((await json('POST', '/api/holdings/import', { cookie, body: { accountId: checking, asOf: today, removeMissing: false, rows } })).status).toBe(400);
    const imp = await json('POST', '/api/holdings/import', { cookie, body: { accountId: acc, asOf: addDays(today, -7), removeMissing: true, rows } });
    expect(imp.body).toEqual({ added: 2, updated: 0, sold: 0 });

    const get = async () => (await json<HoldingsResponse>('GET', '/api/holdings', { cookie })).body;
    let h = await get();
    const nasdaq = h.holdings.find((x) => x.securityKey === '5124482')!;
    const mm = h.holdings.find((x) => x.securityKey === '5130919')!;
    expect(h.totals).toMatchObject({ valueMinor: 70_000_00, freeMinor: 70_000_00, gainMinor: 10_000_00 });

    // 30 % of Nasdaq → car, 20 % → trip; shares above 100 % are refused
    expect((await json('PUT', `/api/holdings/${nasdaq.id}/allocations`, { cookie, body: { parts: [{ goalId: car, percentBp: 8000 }, { goalId: trip, percentBp: 3000 }] } })).status).toBe(400);
    expect((await json('PUT', `/api/holdings/${nasdaq.id}/allocations`, { cookie, body: { parts: [{ goalId: car, percentBp: 3000 }, { goalId: trip, percentBp: 2000 }] } })).status).toBe(200);
    // the car also gets ₪5,000 of the money-market fund (from the goal's side), and Nasdaq can't go over 100 %
    expect((await json('PUT', `/api/goals/${car}/allocations`, { cookie, body: { parts: [{ holdingId: nasdaq.id, percentBp: 9000 }] } })).status).toBe(400);
    expect((await json('PUT', `/api/goals/${car}/allocations`, { cookie, body: { parts: [{ holdingId: nasdaq.id, percentBp: 3000 }, { holdingId: mm.id, amountMinor: 5_000_00 }] } })).status).toBe(200);

    const goals = async () => (await json<{ goals: GoalView[] }>('GET', '/api/goals', { cookie })).body.goals;
    let g = await goals();
    expect(g.find((x) => x.id === car)).toMatchObject({ investedMinor: 20_000_00, savedMinor: 20_000_00 });
    expect(g.find((x) => x.id === trip)).toMatchObject({ investedMinor: 10_000_00 });
    h = await get();
    expect(h.totals).toMatchObject({ allocatedMinor: 30_000_00, freeMinor: 40_000_00 });

    // a new file: Nasdaq went up, the money-market fund was sold
    const imp2 = await json('POST', '/api/holdings/import', { cookie, body: { accountId: acc, asOf: today, removeMissing: true, rows: [{ ...rows[0], valueMinor: 60_000_00 }] } });
    expect(imp2.body).toEqual({ added: 0, updated: 1, sold: 1 });
    g = await goals();
    // 30 % of 60,000; the fixed ₪5,000 is gone with the fund
    expect(g.find((x) => x.id === car)!.investedMinor).toBe(18_000_00);
    h = await get();
    expect(h.holdings).toHaveLength(1);
    expect(h.holdings[0]).toMatchObject({ valueMinor: 60_000_00, prevValueMinor: 50_000_00 });
    // an older file does not overwrite the newer value
    await json('POST', '/api/holdings/import', { cookie, body: { accountId: acc, asOf: addDays(today, -3), removeMissing: false, rows: [{ ...rows[0], valueMinor: 1 }] } });
    expect((await get()).holdings[0]!.valueMinor).toBe(60_000_00);

    // the investment account's balance is the sum of its holdings
    const accounts = (await json<{ accounts: Account[] }>('GET', '/api/accounts', { cookie })).body.accounts;
    expect(accounts.find((a) => a.id === acc)!.balanceMinor).toBe(60_000_00);

    // market prices (mock provider: 100 + n/100 ₪ per unit) for a holding with a symbol
    await json('PATCH', `/api/holdings/${h.holdings[0]!.id}`, { cookie, body: { marketSymbol: 'qqq' } });
    const r = await json<{ updated: number; failed: string[] }>('POST', '/api/holdings/refresh', { cookie });
    expect(r.body).toMatchObject({ updated: 1, failed: [] });
    const priced = (await get()).holdings[0]!;
    expect(priced).toMatchObject({ source: 'market', marketSymbol: 'QQQ', asOf: today });
    expect(priced.valueMinor).toBe(Math.round(100 * (priced.price ?? 0) * 100));

    // archiving the goal frees its part
    await json('PATCH', `/api/goals/${trip}`, { cookie, body: { status: 'archived' } });
    expect((await get()).holdings[0]!.parts.map((p) => p.goalId)).toEqual([car]);
  });

  it('review fixes: hidden parts are kept, sold holdings come back with their parts, archived accounts do not count', async () => {
    const o = await ownerSetup();
    const cookie = o.cookie;
    const today = todayInTz('Asia/Jerusalem');
    const acc = (await json<{ id: string }>('POST', '/api/accounts', { cookie, body: { name: 'Broker', type: 'investment' } })).body.id;
    const goalA = (await json<{ id: string }>('POST', '/api/goals', { cookie, body: { name: 'A', targetMinor: 100_000_00 } })).body.id;
    const goalB = (await json<{ id: string }>('POST', '/api/goals', { cookie, body: { name: 'B', targetMinor: 100_000_00 } })).body.id;
    const row = (key: string, v: number) => ({ securityKey: key, name: key, kind: 'etf', quantity: 1, valueMinor: v });
    await json('POST', '/api/holdings/import', { cookie, body: { accountId: acc, asOf: addDays(today, -20), removeMissing: true, rows: [row('NDX', 10_000_00), row('MM', 5_000_00)] } });
    const ids = async () => Object.fromEntries((await json<HoldingsResponse>('GET', '/api/holdings', { cookie })).body.holdings.map((h) => [h.securityKey, h.id]));
    const { NDX: ndx, MM: mm } = await ids();
    const invested = async (gid: string) => (await json<{ goals: GoalView[] }>('GET', '/api/goals', { cookie })).body.goals.find((g) => g.id === gid)?.investedMinor;

    // an archived goal's 40 % leaves room for others, and a holding-side save keeps it
    await json('PUT', `/api/holdings/${ndx}/allocations`, { cookie, body: { parts: [{ goalId: goalA, percentBp: 4000 }] } });
    await json('PATCH', `/api/goals/${goalA}`, { cookie, body: { status: 'archived' } });
    expect((await json('PUT', `/api/goals/${goalB}/allocations`, { cookie, body: { parts: [{ holdingId: ndx, percentBp: 10000 }] } })).status).toBe(200);
    expect((await json('PUT', `/api/holdings/${ndx}/allocations`, { cookie, body: { parts: [{ goalId: goalA, percentBp: 100 }] } })).status).toBe(400);
    await json('PUT', `/api/holdings/${ndx}/allocations`, { cookie, body: { parts: [{ goalId: goalB, percentBp: 5000 }] } });
    await json('PATCH', `/api/goals/${goalA}`, { cookie, body: { status: 'active' } });
    expect(await invested(goalA)).toBe(4_000_00);

    // MM is sold by a newer file; the goal-side save keeps B's part on it; an older file does not revive it
    await json('PUT', `/api/goals/${goalB}/allocations`, { cookie, body: { parts: [{ holdingId: ndx, percentBp: 5000 }, { holdingId: mm, amountMinor: 1_000_00 }] } });
    await json('POST', '/api/holdings/import', { cookie, body: { accountId: acc, asOf: addDays(today, -10), removeMissing: true, rows: [row('NDX', 10_000_00)] } });
    await json('PUT', `/api/goals/${goalB}/allocations`, { cookie, body: { parts: [{ holdingId: ndx, percentBp: 5000 }] } });
    expect((await json('PUT', `/api/goals/${goalB}/allocations`, { cookie, body: { parts: [{ holdingId: mm, amountMinor: 1 }] } })).status).toBe(400);
    await json('POST', '/api/holdings/import', { cookie, body: { accountId: acc, asOf: addDays(today, -15), removeMissing: false, rows: [row('NDX', 10_000_00), row('MM', 5_000_00)] } });
    expect(Object.keys(await ids())).toEqual(['NDX']);

    // added back by hand (lower-case name → same key): its value history and B's ₪1,000 come back
    const back = await json<{ id: string }>('POST', '/api/holdings', { cookie, body: { accountId: acc, name: 'mm', valueMinor: 6_000_00 } });
    expect(back.body.id).toBe(mm);
    expect(await invested(goalB)).toBe(5_000_00 + 1_000_00);

    // an archived account's holdings stop counting
    await json('PATCH', `/api/accounts/${acc}`, { cookie, body: { archived: true } });
    expect((await json<HoldingsResponse>('GET', '/api/holdings', { cookie })).body.totals.valueMinor).toBe(0);
    expect(await invested(goalB)).toBe(0);
  });
});

describe('inflation: purchases follow the monthly files; tax on the real gain (D-R40)', () => {
  it('first file undated → date set by hand → a monthly purchase → a sale from the oldest', async () => {
    const o = await ownerSetup();
    const cookie = o.cookie;
    const today = todayInTz('Asia/Jerusalem');
    const cpi = chainCpi((await cpiSource({ CPI_PROVIDER: 'mock' })!.months())!);
    const rise = (from: string) => knownIndex(cpi, today)! / knownIndex(cpi, from)! - 1;
    const acc = (await json<{ id: string }>('POST', '/api/accounts', { cookie, body: { name: 'Broker', type: 'investment' } })).body.id;
    const trip = (await json<{ id: string }>('POST', '/api/goals', { cookie, body: { name: 'Trip', targetMinor: 100_000_00 } })).body.id;
    const row = { securityKey: '5130919', securityId: '5130919', name: 'קרן כספית', kind: 'money_market', currency: 'ILS' };
    const imp = (asOf: string, quantity: number, valueMinor: number, costMinor: number) =>
      json('POST', '/api/holdings/import', { cookie, body: { accountId: acc, asOf, removeMissing: false, rows: [{ ...row, quantity, valueMinor, costMinor }] } });
    const get = async () => (await json<HoldingsResponse>('GET', '/api/holdings', { cookie })).body.holdings[0]!;
    const goal = async () => (await json<{ goals: GoalView[] }>('GET', '/api/goals', { cookie })).body.goals.find((g) => g.id === trip)!;

    // the account's first file: what is held was bought on dates the file does not give
    expect((await imp(addDays(today, -60), 1000, 90_000_00, 80_000_00)).status).toBe(200);
    let h = await get();
    expect(h.lots).toEqual([expect.objectContaining({ date: null, costMinor: 80_000_00, quantity: 1000 })]);
    await json('PUT', `/api/holdings/${h.id}/allocations`, { cookie, body: { parts: [{ goalId: trip, percentBp: 10000 }] } });
    expect(await goal()).toMatchObject({ taxMinor: 2_500_00, inflationMinor: 0, noDateMinor: 90_000_00 });

    // the date, set by hand: the inflation since then is not taxed
    const bought = addDays(today, -730);
    expect((await json('PATCH', `/api/holdings/${h.id}/lots/${h.lots[0]!.id}`, { cookie, body: { date: addDays(today, 5) } })).status).toBe(400);
    expect((await json('PATCH', `/api/holdings/${h.id}/lots/nope`, { cookie, body: { date: bought } })).status).toBe(404);
    expect((await json('PATCH', `/api/holdings/${h.id}/lots/${h.lots[0]!.id}`, { cookie, body: { date: bought } })).status).toBe(200);
    const infl1 = Math.round(80_000_00 * rise(bought));
    expect(infl1).toBeGreaterThan(0);
    expect(await goal()).toMatchObject({ inflationMinor: infl1, taxMinor: Math.round((10_000_00 - infl1) * 0.25), noDateMinor: 0 });

    // next month's file: 100 more units for ₪9,000 — a purchase on the file's date
    const month2 = addDays(today, -30);
    await imp(month2, 1100, 100_500_00, 89_000_00);
    h = await get();
    expect(h.lots).toEqual([expect.objectContaining({ date: bought, costMinor: 80_000_00 }), expect.objectContaining({ date: month2, costMinor: 9_000_00, quantity: 100 })]);

    // a sale: cost down to ₪50,000, taken from the oldest purchase
    await imp(today, 600, 55_000_00, 50_000_00);
    h = await get();
    expect(h.lots).toEqual([expect.objectContaining({ date: bought, costMinor: 41_000_00, quantity: 512.5 }), expect.objectContaining({ date: month2, costMinor: 9_000_00 })]);
    const infl = Math.min(5_000_00, Math.round(41_000_00 * rise(bought) + 9_000_00 * rise(month2)));
    expect(h.tax).toMatchObject({ inflationMinor: infl, taxMinor: Math.round((5_000_00 - infl) * 0.25), undatedMinor: 0, shekel: true });
    expect((await goal()).taxMinor).toBe(h.tax!.taxMinor);

    // review fixes (PR #38): sold, then back in a file without a cost — no stale cost without purchases
    await json('POST', '/api/holdings/import', { cookie, body: { accountId: acc, asOf: today, removeMissing: true, rows: [{ ...row, securityKey: 'OTHER', securityId: 'OTHER', name: 'Other', quantity: 1, valueMinor: 1_00 }] } });
    await json('POST', '/api/holdings/import', { cookie, body: { accountId: acc, asOf: today, removeMissing: false, rows: [{ ...row, quantity: 10, valueMinor: 1_000_00 }] } });
    h = (await json<HoldingsResponse>('GET', '/api/holdings', { cookie })).body.holdings.find((x) => x.securityKey === '5130919')!;
    expect(h).toMatchObject({ costMinor: null, lots: [], tax: null });
    // a cost given for the first time is not a purchase on the file's date
    await json('POST', '/api/holdings/import', { cookie, body: { accountId: acc, asOf: today, removeMissing: false, rows: [{ ...row, quantity: 10, valueMinor: 1_000_00, costMinor: 900_00 }] } });
    h = (await json<HoldingsResponse>('GET', '/api/holdings', { cookie })).body.holdings.find((x) => x.securityKey === '5130919')!;
    expect(h.lots).toEqual([expect.objectContaining({ date: null, costMinor: 900_00 })]);
  });
});
