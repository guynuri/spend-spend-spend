/** Investment holdings and the parts of them set aside for goals (D-R38). */
import { tenantGroup } from './tenant';
import { tctx } from '../ctx';
import { HttpError, body, notFound } from '../http';
import { newId, nowIso } from '../lib/crypto';
import { householdToday } from '../lib/today';
import { priceProvider } from '../lib/prices';
import type { TenantDb } from '../db/tenant';
import { norm } from '../../shared/normalize';
import { guessKind, splitHoldings, type AllocationIn, type HoldingKind } from '../../shared/domain/holdings';
import { holdingAllocations, holdingCreate, holdingPatch, holdingsImport, lotPatch, type HoldingView, type HoldingsResponse } from '../../shared/schemas/holdings';
import { reconcileLots, type Lot } from '../../shared/domain/inflation';
import { holdingTax, isShekel } from '../../shared/domain/tax';

export const holdingRoutes = tenantGroup();

interface Row {
  id: string;
  account_id: string;
  security_key: string;
  name: string;
  kind: HoldingKind;
  quantity: number;
  price: number | null;
  currency: string;
  value_minor: number;
  cost_minor: number | null;
  as_of: string;
  source: HoldingView['source'];
  market_symbol: string | null;
  archived: number;
}

/** Holdings count only in an investment account that is not archived (the same rule as the account list). */
export const ACTIVE = 'JOIN accounts a ON a.id = h.account_id AND a.household_id = ?1 AND a.is_investment = 1 AND a.archived = 0';

/** A plain US-style ticker in the security column can be priced as is. */
const tickerGuess = (securityId: string | null | undefined) => (securityId && /^[A-Z]{1,5}$/.test(securityId) ? securityId : null);

/** The value of one holding on one date (one row per day; the latest write that day wins). */
const historyStmt = (db: TenantDb, holdingId: string, date: string, valueMinor: number) =>
  db.stmt(
    `INSERT INTO holding_values (id, household_id, holding_id, date, value_minor)
       SELECT ?2, ?1, id, ?4, ?5 FROM holdings WHERE household_id = ?1 AND id = ?3
     ON CONFLICT(holding_id, date) DO UPDATE SET value_minor = excluded.value_minor`,
    newId(),
    holdingId,
    date,
    valueMinor,
  );

/**
 * The account's balance follows its holdings: a snapshot dated `date` with Σ of their values, so the
 * accounts list, net worth and (when the account counts as liquid) the safety cushion all see it.
 */
const accountSnapshotStmt = (db: TenantDb, accountId: string, date: string) =>
  db.stmt(
    `INSERT INTO account_balances (id, household_id, account_id, date, balance_minor, source)
       SELECT ?3, ?1, ?2, ?4, COALESCE((SELECT SUM(value_minor) FROM holdings WHERE household_id = ?1 AND account_id = ?2 AND archived = 0), 0), 'manual'
        WHERE EXISTS (SELECT 1 FROM accounts WHERE household_id = ?1 AND id = ?2)
     ON CONFLICT(account_id, date) DO UPDATE SET balance_minor = excluded.balance_minor, source = 'manual', import_id = NULL`,
    accountId,
    newId(),
    date,
  );

/** The purchases of the given holdings (all of the household's when no ids), by holding. */
async function lotsOf(db: TenantDb, holdingIds?: string[]): Promise<Map<string, Lot[]>> {
  const rows = holdingIds
    ? await db.all<{ id: string; holding_id: string; date: string | null; quantity: number | null; cost_minor: number }>(
        'SELECT id, holding_id, date, quantity, cost_minor FROM holding_lots WHERE household_id = ?1 AND holding_id IN (SELECT value FROM json_each(?2))',
        JSON.stringify(holdingIds),
      )
    : await db.all<{ id: string; holding_id: string; date: string | null; quantity: number | null; cost_minor: number }>('SELECT id, holding_id, date, quantity, cost_minor FROM holding_lots WHERE household_id = ?1');
  const out = new Map<string, Lot[]>();
  for (const r of rows) out.set(r.holding_id, [...(out.get(r.holding_id) ?? []), { id: r.id, date: r.date, quantity: r.quantity, costMinor: r.cost_minor }]);
  for (const l of out.values()) l.sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''));
  return out;
}

/**
 * Statements that bring a holding's purchases in line with its new total cost (D-R40): more cost is a
 * purchase dated `date`, less a sale from the oldest purchases. A cost that is not given leaves them.
 */
function lotStmts(db: TenantDb, holdingId: string, lots: Lot[], costMinor: number | null | undefined, quantityAdded: number | null, date: string | null): D1PreparedStatement[] {
  if (costMinor === undefined) return [];
  const ch = reconcileLots(lots, costMinor, quantityAdded, date, newId);
  return [
    ...ch.delete.map((id) => db.stmt('DELETE FROM holding_lots WHERE household_id = ?1 AND id = ?2', id)),
    ...ch.update.map((u) => db.stmt('UPDATE holding_lots SET cost_minor = ?3, quantity = ?4 WHERE household_id = ?1 AND id = ?2', u.id, u.costMinor, u.quantity)),
    ...ch.insert.map((l) => db.insertStmt('holding_lots', { id: l.id, holding_id: holdingId, date: l.date, quantity: l.quantity, cost_minor: l.costMinor, created_at: nowIso() })),
  ];
}

/** The price index is fetched at most once a day; a failure only means no inflation adjustment yet. */
async function freshCpi(db: TenantDb, env: { CPI_PROVIDER?: string }) {
  try {
    await db.refreshCpi(env);
  } catch {
    /* next time */
  }
}

async function investmentAccount(db: TenantDb, accountId: string) {
  const a = await db.first<{ is_investment: number }>('SELECT is_investment FROM accounts WHERE household_id = ?1 AND id = ?2', accountId);
  if (!a) throw notFound();
  if (a.is_investment !== 1) throw new HttpError(400, 'not_investment', 'Not an investment account');
}

holdingRoutes.get('/', async (c) => {
  const { db, hh } = tctx(c);
  const today = householdToday(hh);
  const [lots, cpi] = await Promise.all([lotsOf(db), db.cpi()]);
  const [accounts, rows, goals, allocs, prev] = await db.batch([
    db.stmt('SELECT id, name, bank_id, institution FROM accounts WHERE household_id = ?1 AND is_investment = 1 AND archived = 0 ORDER BY created_at'),
    db.stmt(`SELECT h.* FROM holdings h ${ACTIVE} WHERE h.household_id = ?1 AND h.archived = 0 ORDER BY h.value_minor DESC, h.name`),
    db.stmt("SELECT id, name, status, target_minor FROM goals WHERE household_id = ?1 AND status <> 'archived' ORDER BY priority, created_at"),
    db.stmt('SELECT goal_id, holding_id, percent_bp, amount_minor FROM goal_allocations WHERE household_id = ?1'),
    // the latest value recorded on an earlier day than the current one
    db.stmt(
      `SELECT v.holding_id, v.date, v.value_minor FROM holding_values v JOIN holdings h ON h.id = v.holding_id AND h.household_id = ?1
        WHERE v.household_id = ?1 AND v.date < h.as_of
          AND v.date = (SELECT MAX(w.date) FROM holding_values w WHERE w.household_id = ?1 AND w.holding_id = v.holding_id AND w.date < h.as_of)`,
    ),
  ]);
  const hs = rows!.results as unknown as Row[];
  const gs = goals!.results as unknown as { id: string; name: string; status: 'active' | 'completed'; target_minor: number }[];
  const rank = new Map(gs.map((g, i) => [g.id, i]));
  const al = (allocs!.results as unknown as AllocationIn[]).filter((a) => rank.has(a.goal_id));
  const split = splitHoldings(new Map(hs.map((h) => [h.id, h.value_minor])), al, rank);
  const pm = new Map((prev!.results as { holding_id: string; date: string; value_minor: number }[]).map((p) => [p.holding_id, p]));
  const holdings: HoldingView[] = hs.map((h) => {
    const s = split.holdings.get(h.id)!;
    const p = pm.get(h.id);
    return {
      id: h.id,
      accountId: h.account_id,
      securityKey: h.security_key,
      name: h.name,
      kind: h.kind,
      quantity: h.quantity,
      price: h.price,
      currency: h.currency,
      valueMinor: h.value_minor,
      costMinor: h.cost_minor,
      asOf: h.as_of,
      source: h.source,
      marketSymbol: h.market_symbol,
      prevValueMinor: p?.value_minor ?? null,
      prevDate: p?.date ?? null,
      allocatedMinor: s.allocatedMinor,
      freeMinor: s.freeMinor,
      percentBp: s.percentBp,
      parts: split.parts.filter((x) => x.holdingId === h.id).map(({ goalId, percentBp, amountMinor, valueMinor, shortMinor }) => ({ goalId, percentBp, amountMinor, valueMinor, shortMinor })),
      lots: (lots.get(h.id) ?? []).map((l) => ({ id: l.id, date: l.date, quantity: l.quantity, costMinor: l.costMinor })),
      tax: (() => {
        const t = holdingTax({ id: h.id, kind: h.kind, valueMinor: h.value_minor, costMinor: h.cost_minor, currency: h.currency, lots: lots.get(h.id) ?? [] }, cpi, today);
        return t.known ? { taxMinor: t.taxMinor, inflationMinor: t.inflationMinor, undatedMinor: t.undatedMinor, noIndexMinor: t.noIndexMinor, shekel: isShekel(h.currency) } : null;
      })(),
    };
  });
  const sum = (f: (h: HoldingView) => number) => holdings.reduce((a, h) => a + f(h), 0);
  const withCost = holdings.filter((h) => h.costMinor !== null);
  const withPrev = holdings.filter((h) => h.prevValueMinor !== null);
  const res: HoldingsResponse = {
    accounts: (accounts!.results as { id: string; name: string; bank_id: string | null; institution: string | null }[]).map((a) => ({ id: a.id, name: a.name, bankId: a.bank_id, institution: a.institution, valueMinor: holdings.filter((h) => h.accountId === a.id).reduce((s, h) => s + h.valueMinor, 0) })),
    holdings,
    goals: gs.map((g) => ({ id: g.id, name: g.name, status: g.status, targetMinor: g.target_minor })),
    totals: {
      valueMinor: sum((h) => h.valueMinor),
      allocatedMinor: sum((h) => h.allocatedMinor),
      freeMinor: sum((h) => h.freeMinor),
      gainMinor: withCost.length ? withCost.reduce((s, h) => s + h.valueMinor - h.costMinor!, 0) : null,
      // change since last time, over the holdings that have an earlier value
      prevValueMinor: withPrev.length ? sum((h) => (h.prevValueMinor ?? h.valueMinor)) : null,
    },
    pricesEnabled: priceProvider(c.env) !== null,
    today,
  };
  return c.json(res);
});

holdingRoutes.post('/', async (c) => {
  const b = await body(c, holdingCreate);
  const { db, hh, userId } = tctx(c);
  await investmentAccount(db, b.accountId);
  const today = householdToday(hh);
  // the same key as a file import would give (upper case), so a later file updates this row
  const key = (b.securityId ? b.securityId.replace(/\s+/g, '') : norm(b.name)).toUpperCase().slice(0, 60);
  const old = await db.first<{ id: string; archived: number }>('SELECT id, archived FROM holdings WHERE household_id = ?1 AND account_id = ?2 AND security_key = ?3', b.accountId, key);
  if (old && old.archived === 0) throw new HttpError(409, 'duplicate', 'Already in this account');
  const symbol = b.marketSymbol?.toUpperCase() ?? tickerGuess(b.securityId?.toUpperCase());
  if (old) {
    // a sold holding comes back with its goal parts and history (D-R38), and new purchases (D-R40)
    await db.batch([
      db.stmt('DELETE FROM holding_lots WHERE household_id = ?1 AND holding_id = ?2', old.id),
      ...lotStmts(db, old.id, [], b.costMinor ?? null, b.quantity ?? null, b.boughtOn ?? null),
      db.stmt(
        `UPDATE holdings SET name = ?3, kind = ?4, quantity = ?5, price = NULL, value_minor = ?6, cost_minor = ?7, as_of = ?8, source = 'manual',
           market_symbol = COALESCE(?9, market_symbol), archived = 0 WHERE household_id = ?1 AND id = ?2`,
        old.id,
        b.name,
        b.kind ?? guessKind(b.name),
        b.quantity ?? 0,
        b.valueMinor,
        b.costMinor ?? null,
        today,
        symbol,
      ),
      historyStmt(db, old.id, today, b.valueMinor),
      accountSnapshotStmt(db, b.accountId, today),
    ]);
    return c.json({ id: old.id }, 201);
  }
  const id = newId();
  await db.batch([
    db.insertStmt('holdings', {
      id,
      account_id: b.accountId,
      security_key: key,
      name: b.name,
      kind: b.kind ?? guessKind(b.name),
      quantity: b.quantity ?? 0,
      price: null,
      currency: 'ILS',
      value_minor: b.valueMinor,
      cost_minor: b.costMinor ?? null,
      as_of: today,
      source: 'manual',
      market_symbol: symbol,
      created_at: nowIso(),
    }),
    historyStmt(db, id, today, b.valueMinor),
    ...lotStmts(db, id, [], b.costMinor ?? null, b.quantity ?? null, b.boughtOn ?? null),
    accountSnapshotStmt(db, b.accountId, today),
    db.audit(userId, 'holding.create', 'holding', id),
  ]);
  return c.json({ id }, 201);
});

holdingRoutes.patch('/:id', async (c) => {
  const b = await body(c, holdingPatch);
  const { db, hh } = tctx(c);
  const h = await db.first<Row>('SELECT * FROM holdings WHERE household_id = ?1 AND id = ?2', c.req.param('id'));
  if (!h) throw notFound();
  const today = householdToday(hh);
  const valueChanged = b.valueMinor !== undefined && b.valueMinor !== h.value_minor;
  // a new total cost is a purchase today (more) or a sale (less); the date can be changed on the purchase
  const lotChanges =
    b.costMinor !== undefined && b.costMinor !== h.cost_minor ? lotStmts(db, h.id, (await lotsOf(db, [h.id])).get(h.id) ?? [], b.costMinor, b.quantity !== undefined ? b.quantity - h.quantity : null, h.cost_minor === null ? null : today) : [];
  await db.batch([
    ...lotChanges,
    db.stmt(
      `UPDATE holdings SET name = COALESCE(?3, name), kind = COALESCE(?4, kind), quantity = COALESCE(?5, quantity),
         cost_minor = CASE WHEN ?6 = 1 THEN ?7 ELSE cost_minor END, market_symbol = CASE WHEN ?8 = 1 THEN ?9 ELSE market_symbol END,
         value_minor = CASE WHEN ?10 = 1 THEN ?11 ELSE value_minor END,
         as_of = CASE WHEN ?10 = 1 THEN ?12 ELSE as_of END, source = CASE WHEN ?10 = 1 THEN 'manual' ELSE source END,
         price = CASE WHEN ?10 = 1 THEN NULL ELSE price END
       WHERE household_id = ?1 AND id = ?2`,
      h.id,
      b.name ?? null,
      b.kind ?? null,
      b.quantity ?? null,
      b.costMinor !== undefined ? 1 : 0,
      b.costMinor ?? null,
      b.marketSymbol !== undefined ? 1 : 0,
      b.marketSymbol ? b.marketSymbol.toUpperCase() : null,
      valueChanged ? 1 : 0,
      b.valueMinor ?? null,
      today,
    ),
    ...(valueChanged ? [historyStmt(db, h.id, today, b.valueMinor!), accountSnapshotStmt(db, h.account_id, today)] : []),
  ]);
  return c.json({ ok: true });
});

holdingRoutes.delete('/:id', async (c) => {
  const { db, hh, userId } = tctx(c);
  const h = await db.first<{ account_id: string }>('SELECT account_id FROM holdings WHERE household_id = ?1 AND id = ?2', c.req.param('id'));
  if (!h) throw notFound();
  await db.batch([
    db.stmt('DELETE FROM holdings WHERE household_id = ?1 AND id = ?2', c.req.param('id')),
    accountSnapshotStmt(db, h.account_id, householdToday(hh)),
    db.audit(userId, 'holding.delete', 'holding', c.req.param('id')),
  ]);
  return c.json({ ok: true });
});

/**
 * A broker holdings file for one account, parsed in the browser. Each row updates the holding with the
 * same security key (or adds it); an older file never overwrites a newer value. With removeMissing,
 * holdings that are not in the file count as sold: their value becomes 0 and they leave the list, while
 * their goal parts stay (they return if the security is bought again).
 */
holdingRoutes.post('/import', async (c) => {
  const b = await body(c, holdingsImport);
  const { db, hh, userId } = tctx(c);
  await investmentAccount(db, b.accountId);
  const today = householdToday(hh);
  if (b.asOf > today) throw new HttpError(400, 'date_in_future', 'Date in the future');
  const existing = await db.all<Row>('SELECT * FROM holdings WHERE household_id = ?1 AND account_id = ?2', b.accountId);
  const byKey = new Map(existing.map((h) => [h.security_key, h]));
  const lots = await lotsOf(db, existing.map((h) => h.id));
  // a holding new to an account that was already followed was bought since then: dated by the file (D-R40);
  // in the account's first file the purchase dates are not known
  const firstFile = !existing.some((h) => h.archived === 0);
  const newDate = firstFile ? null : b.asOf;
  const keys = new Set<string>();
  const stmts: D1PreparedStatement[] = [];
  let added = 0;
  let updated = 0;
  let sold = 0;
  for (const r of b.rows) {
    const key = r.securityKey.toUpperCase();
    if (keys.has(key)) continue;
    keys.add(key);
    const h = byKey.get(key);
    if (!h) {
      const id = newId();
      stmts.push(
        db.insertStmt('holdings', {
          id,
          account_id: b.accountId,
          security_key: key,
          name: r.name,
          kind: r.kind,
          quantity: r.quantity,
          price: r.price ?? null,
          currency: (r.currency ?? 'ILS').toUpperCase(),
          value_minor: r.valueMinor,
          cost_minor: r.costMinor ?? null,
          as_of: b.asOf,
          source: 'file',
          market_symbol: tickerGuess(r.securityId?.toUpperCase()),
          created_at: nowIso(),
        }),
        historyStmt(db, id, b.asOf, r.valueMinor),
        ...lotStmts(db, id, [], r.costMinor ?? null, r.quantity, newDate),
      );
      added++;
      continue;
    }
    stmts.push(historyStmt(db, h.id, b.asOf, r.valueMinor));
    if (h.as_of > b.asOf) continue; // a newer value (or a newer "sold") is already in
    // a sold holding bought again starts its purchases afresh
    if (h.archived === 1) stmts.push(db.stmt('DELETE FROM holding_lots WHERE household_id = ?1 AND holding_id = ?2', h.id));
    if (r.costMinor !== undefined && r.costMinor !== null) {
      // a cost given for the first time is what was paid before, on dates the file does not give
      const date = h.archived === 1 ? newDate : h.cost_minor === null ? null : b.asOf;
      stmts.push(...lotStmts(db, h.id, h.archived === 1 ? [] : (lots.get(h.id) ?? []), r.costMinor, h.archived === 1 ? r.quantity : r.quantity - h.quantity, date));
    }
    stmts.push(
      db.stmt(
        `UPDATE holdings SET name = ?3, quantity = ?4, price = ?5, currency = ?6, value_minor = ?7, cost_minor = CASE WHEN ?10 = 1 THEN ?8 ELSE COALESCE(?8, cost_minor) END,
           as_of = ?9, source = 'file', archived = 0 WHERE household_id = ?1 AND id = ?2`,
        h.id,
        r.name,
        r.quantity,
        r.price ?? null,
        (r.currency ?? 'ILS').toUpperCase(),
        r.valueMinor,
        r.costMinor ?? null,
        b.asOf,
        // bought again: the old cost went with the sale, so a file without a cost leaves none
        h.archived,
      ),
    );
    updated++;
  }
  if (b.removeMissing)
    for (const h of existing)
      if (!keys.has(h.security_key) && h.archived === 0 && h.as_of <= b.asOf) {
        stmts.push(
          db.stmt("UPDATE holdings SET archived = 1, value_minor = 0, quantity = 0, as_of = ?3, source = 'file' WHERE household_id = ?1 AND id = ?2", h.id, b.asOf),
          historyStmt(db, h.id, b.asOf, 0),
          db.stmt('DELETE FROM holding_lots WHERE household_id = ?1 AND holding_id = ?2', h.id),
        );
        sold++;
      }
  stmts.push(accountSnapshotStmt(db, b.accountId, b.asOf), db.audit(userId, 'holding.import', 'account', b.accountId, { added, updated, sold }));
  await db.batch(stmts);
  await freshCpi(db, c.env);
  return c.json({ added, updated, sold });
});

/** Today's market prices for the holdings that have a symbol. Holdings without one keep their value. */
holdingRoutes.post('/refresh', async (c) => {
  const { db, hh } = tctx(c);
  const provider = priceProvider(c.env);
  if (!provider) throw new HttpError(400, 'prices_off', 'Market prices are turned off');
  await freshCpi(db, c.env);
  const today = householdToday(hh);
  const hs = await db.all<Row>(`SELECT h.* FROM holdings h ${ACTIVE} WHERE h.household_id = ?1 AND h.archived = 0 AND h.market_symbol IS NOT NULL`);
  if (!hs.length) return c.json({ updated: 0, failed: [] as string[] });
  const quotes = await provider.quotes(hs.map((h) => h.market_symbol!));
  const stmts: D1PreparedStatement[] = [];
  const failed: string[] = [];
  const accounts = new Set<string>();
  for (const h of hs) {
    const q = quotes.get(h.market_symbol!.toUpperCase());
    if (!q || !(h.quantity > 0)) {
      failed.push(h.market_symbol!);
      continue;
    }
    const value = Math.round(h.quantity * q.priceIls * 100);
    stmts.push(
      db.stmt("UPDATE holdings SET value_minor = ?3, price = ?4, currency = ?5, as_of = ?6, source = 'market' WHERE household_id = ?1 AND id = ?2", h.id, value, q.price, q.currency, today),
      historyStmt(db, h.id, today, value),
    );
    accounts.add(h.account_id);
  }
  for (const a of accounts) stmts.push(accountSnapshotStmt(db, a, today));
  if (stmts.length) await db.batch(stmts);
  return c.json({ updated: hs.length - failed.length, failed: [...new Set(failed)] });
});

/** Sets when one purchase was made (D-R40); not in the future. */
holdingRoutes.patch('/:id/lots/:lotId', async (c) => {
  const b = await body(c, lotPatch);
  const { db, hh } = tctx(c);
  if (b.date && b.date > householdToday(hh)) throw new HttpError(400, 'date_in_future', 'Date in the future');
  const r = await db.run('UPDATE holding_lots SET date = ?4 WHERE household_id = ?1 AND id = ?2 AND holding_id = ?3', c.req.param('lotId'), c.req.param('id'), b.date);
  if (!r.meta.changes) throw notFound();
  return c.json({ ok: true });
});

/** Replaces the goal parts of one holding. Shares may add up to 100 % at most. */
holdingRoutes.put('/:id/allocations', async (c) => {
  const b = await body(c, holdingAllocations);
  const { db } = tctx(c);
  const hid = c.req.param('id');
  if (!(await db.owns('holdings', hid))) throw notFound();
  await db.assertOwned({ goals: b.parts.map((p) => p.goalId) });
  if (new Set(b.parts.map((p) => p.goalId)).size !== b.parts.length) throw new HttpError(400, 'duplicate', 'One part per goal');
  if (b.parts.length && (await db.first("SELECT 1 FROM goals WHERE household_id = ?1 AND status = 'archived' AND id IN (SELECT value FROM json_each(?2))", JSON.stringify(b.parts.map((p) => p.goalId)))))
    throw new HttpError(400, 'goal_archived', 'Archived goal');
  if (b.parts.reduce((s, p) => s + (p.percentBp ?? 0), 0) > 10000) throw new HttpError(400, 'over_allocated', 'More than 100 %');
  await db.batch([
    // parts of archived goals are not shown in the editor, so they are kept as they are
    db.stmt("DELETE FROM goal_allocations WHERE household_id = ?1 AND holding_id = ?2 AND goal_id IN (SELECT id FROM goals WHERE household_id = ?1 AND status <> 'archived')", hid),
    ...b.parts.map((p) => db.insertStmt('goal_allocations', { id: newId(), goal_id: p.goalId, holding_id: hid, percent_bp: p.percentBp ?? null, amount_minor: p.amountMinor ?? null, created_at: nowIso() })),
  ]);
  return c.json({ ok: true });
});
