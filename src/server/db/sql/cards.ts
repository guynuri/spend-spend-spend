/**
 * Links bank card charges to credit-card accounts and books them (D-R20). A linked charge gets split lines
 * the app owns: the bill payment (transfer category) and the part not itemized yet ("card not split"
 * category, still spending), dated the last day of the purchases' month so it counts in the month it was
 * spent, not on the day the bank charged the card (D-R36). Run after anything that changes card purchases, charges or card accounts;
 * it rewrites only linked charges, so it is cheap and idempotent.
 */
import { BILL_WINDOW_DAYS, cardPaymentParts, chooseCardAccount, cycleMonth, possibleDoubles, type CardAccountIn, type CardBill, type CardBills } from '../../../shared/domain/cards';
import { addDays, monthEnd } from '../../../shared/dates';
import { newId, nowIso } from '../../lib/crypto';
import type { TenantDb } from '../tenant';

export const NEVER_LINK = 'none';

interface Lump {
  id: string;
  date: string;
  amount_minor: number;
  description_norm: string;
  card_account_id: string | null;
  has_splits: number;
  category_id: string | null;
}

export async function refreshCardPayments(q: TenantDb): Promise<void> {
  await rememberHandMarked(q);
  const [accs, lumps, cov, cats, cur] = await q.batch([
    q.stmt("SELECT id, bank_id, account_mask FROM accounts WHERE household_id = ?1 AND type = 'credit_card' AND archived = 0"),
    // linked charges, and placeholder ones that could be linked (never a charge the user split or categorized)
    q.stmt(
      `SELECT t.id, t.date, t.amount_minor, t.description_norm, t.card_account_id, t.has_splits, t.category_id FROM transactions t
        WHERE t.household_id = ?1 AND t.kind = 'card_lump' AND t.amount_minor < 0
          AND ((t.card_account_id IS NOT NULL AND t.card_account_id <> '${NEVER_LINK}')
            OR (t.card_account_id IS NULL AND t.has_splits = 0
                AND (t.category_id IS NULL OR t.category_id IN (SELECT id FROM categories WHERE household_id = ?1 AND system_key = 'card_unsplit'))))
        ORDER BY t.date, t.id`,
    ),
    // purchases per card account and month, net of refunds
    q.stmt(
      `SELECT t.account_id AS a, substr(t.date, 1, 7) AS m, -SUM(t.amount_minor) AS s FROM transactions t
         JOIN accounts a ON a.id = t.account_id AND a.household_id = ?1 AND a.type = 'credit_card'
        WHERE t.household_id = ?1 GROUP BY t.account_id, m`,
    ),
    q.stmt("SELECT id, system_key FROM categories WHERE household_id = ?1 AND system_key IN ('transfer', 'card_unsplit')"),
    // the lines linked charges are booked with now, so unchanged charges aren't rewritten on every call
    q.stmt(
      `SELECT s.transaction_id AS t, s.category_id AS c, s.amount_minor AS a, s.date AS d FROM transaction_splits s
         JOIN transactions t ON t.id = s.transaction_id AND t.household_id = ?1
        WHERE s.household_id = ?1 AND t.kind = 'card_lump' AND t.card_account_id IS NOT NULL AND t.card_account_id <> '${NEVER_LINK}'
        ORDER BY s.transaction_id, s.amount_minor, s.category_id`,
    ),
  ]);
  const accounts: CardAccountIn[] = (accs!.results as { id: string; bank_id: string | null; account_mask: string | null }[]).map((a) => ({ id: a.id, bankId: a.bank_id, mask: a.account_mask }));
  const all = lumps!.results as unknown as Lump[];
  if (!accounts.length && !all.some((l) => l.card_account_id)) return;
  const covered = new Map((cov!.results as { a: string; m: string; s: number }[]).map((r) => [`${r.a}|${r.m}`, r.s ?? 0]));
  const coveredIn = (a: string, m: string) => covered.get(`${a}|${m}`) ?? 0;
  const catOf = new Map((cats!.results as { id: string; system_key: string }[]).map((c) => [c.system_key, c.id]));
  const transfer = catOf.get('transfer') ?? null;
  const unsplit = catOf.get('card_unsplit') ?? null;
  const active = new Set(accounts.map((a) => a.id));
  type Line = { cat: string | null; amount: number; date: string | null };
  const lineSig = (lines: Line[]) =>
    [...lines]
      .sort((x, y) => x.amount - y.amount || String(x.cat).localeCompare(String(y.cat)))
      .map((x) => `${x.cat}:${x.amount}:${x.date}`)
      .join(',');
  const curLines = new Map<string, Line[]>();
  for (const r of cur!.results as { t: string; c: string | null; a: number; d: string | null }[]) {
    const list = curLines.get(r.t) ?? [];
    list.push({ cat: r.c, amount: r.a, date: r.d });
    curLines.set(r.t, list);
  }
  // purchases of a card account and month already paid by an earlier charge (charges run in date order),
  // so two charges for the same cycle never book the same purchases as a transfer twice
  const used = new Map<string, number>();

  const book: { id: string; acc: string; lines: Line[] }[] = [];
  const unlink: string[] = [];
  for (const l of all) {
    let acc = l.card_account_id && active.has(l.card_account_id) ? l.card_account_id : null;
    // a link to an archived / deleted card account falls back to the placeholder
    if (!acc && l.card_account_id) {
      unlink.push(l.id);
      continue;
    }
    // only charges from the month before the card account's first purchase on are linked automatically,
    // so years of history don't silently change shape (an older charge can still be linked by hand)
    if (!acc) {
      acc = chooseCardAccount({ descriptionNorm: l.description_norm, amountMinor: l.amount_minor, date: l.date }, accounts, coveredIn);
      if (!acc || !firstMonthOk(acc, l.date, covered)) continue;
    }
    const month = cycleMonth(l.date);
    const cycle = `${acc}|${month}`;
    const usedMinor = used.get(cycle) ?? 0;
    const { paidMinor, unitemizedMinor } = cardPaymentParts(l.amount_minor, (covered.get(cycle) ?? 0) - usedMinor);
    used.set(cycle, usedMinor + paidMinor);
    const lines: Line[] = [
      ...(paidMinor ? [{ cat: transfer, amount: -paidMinor, date: null }] : []),
      ...(unitemizedMinor ? [{ cat: unsplit, amount: -unitemizedMinor, date: monthEnd(month) }] : []),
    ];
    // already booked exactly like this: nothing to write
    if (l.card_account_id === acc && l.has_splits === 1 && l.category_id === transfer && lineSig(curLines.get(l.id) ?? []) === lineSig(lines)) continue;
    book.push({ id: l.id, acc, lines });
  }
  if (!book.length && !unlink.length) return;
  const now = nowIso();
  const ids = JSON.stringify([...book.map((b) => b.id), ...unlink]);
  const splitRows = book.flatMap((b) => b.lines.map((x) => ({ id: newId(), transaction_id: b.id, category_id: x.cat, amount_minor: x.amount, note: null, date: x.date })));
  await q.batch([
    q.stmt('DELETE FROM transaction_splits WHERE household_id = ?1 AND transaction_id IN (SELECT value FROM json_each(?2))', ids),
    ...(splitRows.length ? q.bulkInsertStmts('transaction_splits', Object.keys(splitRows[0]!), splitRows) : []),
    ...(book.length
      ? [
          q.stmt(
            `UPDATE transactions SET card_account_id = j.acc, has_splits = 1, category_id = ?3, category_source = 'rule', updated_at = ?4
               FROM (SELECT json_extract(value, '$.id') AS id, json_extract(value, '$.acc') AS acc FROM json_each(?2)) AS j
              WHERE transactions.household_id = ?1 AND transactions.id = j.id`,
            JSON.stringify(book.map((b) => ({ id: b.id, acc: b.acc }))),
            transfer,
            now,
          ),
        ]
      : []),
    ...(unlink.length ? [unlinkStmt(q, unlink, unsplit, now)] : []),
  ]);
}

/**
 * A bank expense the user marked as a card bill by hand (a name the app doesn't know) teaches the app: the next
 * expense on the same bank account with the same description, not yet categorized or split by the user, becomes a
 * card charge linked to the same card account.
 */
async function rememberHandMarked(q: TenantDb) {
  const prior = `SELECT p.card_account_id FROM transactions p
     JOIN accounts pa ON pa.id = p.card_account_id AND pa.household_id = ?1 AND pa.type = 'credit_card' AND pa.archived = 0
    WHERE p.household_id = ?1 AND p.kind = 'card_lump' AND p.account_id = transactions.account_id AND p.description_norm = transactions.description_norm
      AND p.id <> transactions.id ORDER BY p.date DESC LIMIT 1`;
  await q.run(
    `UPDATE transactions SET kind = 'card_lump', card_account_id = (${prior}), updated_at = ?2
      WHERE household_id = ?1 AND kind = 'normal' AND amount_minor < 0 AND has_splits = 0 AND category_id IS NULL AND card_account_id IS NULL
        AND account_id IN (SELECT id FROM accounts WHERE household_id = ?1 AND type <> 'credit_card')
        AND EXISTS (${prior})`,
    nowIso(),
  );
}

/** Back to the "card (not split)" placeholder; `never` also stops automatic linking for these charges. */
export function unlinkStmt(q: TenantDb, ids: string[], unsplitCat: string | null, now: string, never = false) {
  return q.stmt(
    `UPDATE transactions SET card_account_id = ?3, has_splits = 0, category_id = ?4, category_source = 'rule', updated_at = ?5
      WHERE household_id = ?1 AND id IN (SELECT value FROM json_each(?2)) AND kind = 'card_lump'`,
    JSON.stringify(ids),
    never ? NEVER_LINK : null,
    unsplitCat,
    now,
  );
}

/** A charge in month M is linked automatically once the card account has purchases in M − 1 or earlier. */
function firstMonthOk(acc: string, chargeDate: string, covered: Map<string, number>) {
  const first = [...covered.keys()].filter((k) => k.startsWith(`${acc}|`)).map((k) => k.slice(acc.length + 1)).sort()[0];
  return !!first && first <= cycleMonth(chargeDate);
}

/**
 * The bill check (D-R36): each card account's latest bank charge of the last BILL_WINDOW_DAYS days, next to
 * the purchases the app knows about in the month it pays. Run after refreshCardPayments (every write does).
 */
export async function cardBills(q: TenantDb, today: string, accountId?: string): Promise<CardBills> {
  const from = addDays(today, -BILL_WINDOW_DAYS);
  const [accs, charges, unl] = await q.batch([
    q.stmt("SELECT id FROM accounts WHERE household_id = ?1 AND type = 'credit_card' AND archived = 0"),
    // linked charges back far enough to see every charge for the cycles of the window's charges
    q.stmt(
      `SELECT t.id, t.date, t.amount_minor AS a, t.card_account_id AS acc,
              COALESCE((SELECT -SUM(s.amount_minor) FROM transaction_splits s JOIN categories c ON c.id = s.category_id AND c.household_id = ?1
                         WHERE s.household_id = ?1 AND s.transaction_id = t.id AND c.system_key = 'card_unsplit'), 0) AS u
         FROM transactions t
        WHERE t.household_id = ?1 AND t.kind = 'card_lump' AND t.amount_minor < 0 AND t.card_account_id IS NOT NULL AND t.card_account_id <> '${NEVER_LINK}'
          AND t.date >= ?2 AND t.date <= ?3
        ORDER BY t.date, t.id`,
      addDays(from, -62),
      today,
    ),
    q.stmt(
      `SELECT t.id, t.date, t.amount_minor AS a, t.description FROM transactions t
        WHERE t.household_id = ?1 AND t.kind = 'card_lump' AND t.amount_minor < 0 AND t.card_account_id IS NULL AND t.has_splits = 0
          AND (t.category_id IS NULL OR t.category_id IN (SELECT id FROM categories WHERE household_id = ?1 AND system_key = 'card_unsplit'))
          AND t.date >= ?2 AND t.date <= ?3
        ORDER BY t.date DESC`,
      from,
      today,
    ),
  ]);
  const active = new Set((accs!.results as { id: string }[]).map((a) => a.id));
  if (!active.size) return { bills: [], unlinked: [] };
  type Charge = { id: string; date: string; a: number; acc: string; u: number };
  const all = (charges!.results as unknown as Charge[]).filter((c) => active.has(c.acc));
  // the latest charge of each card account in the window
  const latest = new Map<string, Charge>();
  for (const c of all) if (c.date >= from && (!accountId || c.acc === accountId)) latest.set(c.acc, c);
  const bills: CardBill[] = [];
  for (const c of latest.values()) {
    const cycle = cycleMonth(c.date);
    const rows = await q.all<{ id: string; date: string; a: number; description: string; source: string; import_id: string | null; merged_import_id: string | null }>(
      `SELECT id, date, amount_minor AS a, description, source, import_id, merged_import_id FROM transactions
        WHERE household_id = ?1 AND account_id = ?2 AND date >= ?3 AND date <= ?4`,
      c.acc,
      `${cycle}-01`,
      monthEnd(cycle),
    );
    const knownMinor = -rows.reduce((x, r) => x + r.a, 0);
    // every charge of this card for that month (an early payment, a second charge) makes up its bill
    const cycleCharges = all.filter((x) => x.acc === c.acc && cycleMonth(x.date) === cycle);
    const billsMinor = -cycleCharges.reduce((x, r) => x + r.a, 0);
    const overMinor = Math.max(0, knownMinor - billsMinor);
    const fromFile = (r: (typeof rows)[number]) => !!r.import_id || !!r.merged_import_id || r.source === 'import';
    bills.push({
      chargeId: c.id,
      accountId: c.acc,
      date: c.date,
      cycle,
      billMinor: billsMinor,
      knownMinor,
      purchases: rows.filter((r) => r.a < 0).length,
      unitemizedMinor: cycleCharges.reduce((x, r) => x + r.u, 0),
      overMinor,
      doubles: overMinor > 0 ? possibleDoubles(rows.map((r) => ({ id: r.id, date: r.date, amountMinor: r.a, description: r.description, byHand: !fromFile(r) }))) : [],
      noFile: !rows.some(fromFile),
    });
  }
  bills.sort((x, y) => y.date.localeCompare(x.date) || x.accountId.localeCompare(y.accountId));
  const unlinked = accountId ? [] : (unl!.results as { id: string; date: string; a: number; description: string }[]).map((r) => ({ id: r.id, date: r.date, amountMinor: r.a, description: r.description }));
  return { bills, unlinked };
}
