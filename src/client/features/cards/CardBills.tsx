import { useState } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { CheckCircle2, CreditCard, X } from 'lucide-react';
import { del, get } from '../../api';
import { Button, Card, CardTitle, cx } from '../../components/ui';
import { Money } from '../../components/Money';
import { useFormatDate } from '../../components/DateText';
import { useApiMutation } from '../../lib/mutate';
import { LEDGER_DEPENDENT, useAccounts } from '../../lib/queries';
import { useCanWrite, useMe } from '../../lib/session';
import { AddTxSheet, type AddPreset } from '../ledger/AddTxSheet';
import { monthEnd } from '../../../shared/dates';
import type { CardBill, CardBills as Data } from '../../../shared/domain/cards';

const LS_LEFT = 'mz_bills_left';
/** "Leave it for now" is per bill and per state: if the numbers change, the bill shows again. */
const leftKey = (b: CardBill) => `${b.chargeId}:${b.unitemizedMinor}:${b.overMinor}`;
const readLeft = (): string[] => {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(LS_LEFT) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};
const writeLeft = (v: string[]) => {
  try {
    localStorage.setItem(LS_LEFT, JSON.stringify(v.slice(-50)));
  } catch {
    /* storage unavailable */
  }
};

export const useCardBills = (accountId?: string) =>
  useQuery({
    queryKey: ['card-bills', accountId ?? 'all'],
    queryFn: () => get<Data>(`/api/accounts/card-bills${accountId ? `?account=${accountId}` : ''}`),
  });

const needsLook = (b: CardBill) => b.unitemizedMinor > 0 || b.overMinor > 0;

/**
 * The bill check (D-R36): each card's latest bank charge next to the purchases the app knows for the month it
 * pays, and what to do about a gap. `home` shows only bills that need a look (until left for now); `import`
 * (after an import) shows every bill, explained ones too.
 */
export function CardBills({ mode, accountId, onImport }: { mode: 'home' | 'import'; accountId?: string; onImport?: (accountId: string) => void }) {
  const { t } = useTranslation();
  const q = useCardBills(accountId);
  const [left, setLeft] = useState(readLeft);
  const [preset, setPreset] = useState<AddPreset | undefined>();
  const [adding, setAdding] = useState(false);
  const data = q.data;
  if (!data) return null;
  const bills = mode === 'home' ? data.bills.filter((b) => needsLook(b) && !left.includes(leftKey(b))) : data.bills;
  const unlinked = mode === 'home' ? data.unlinked.filter((u) => !left.includes(`u:${u.id}`)) : data.unlinked;
  if (!bills.length && !unlinked.length) return null;
  const leave = (key: string) => {
    const v = [...left, key];
    setLeft(v);
    writeLeft(v);
  };
  const open = (p: AddPreset) => {
    setPreset(p);
    setAdding(true);
  };
  const missing = bills.reduce((x, b) => x + b.unitemizedMinor, 0);
  return (
    <Card data-testid="card-bills" data-mode={mode}>
      <CardTitle>{t('cardBills.title')}</CardTitle>
      {mode === 'home' && bills.length > 1 && missing > 0 && (
        <p className="-mt-1 mb-3 text-sm text-muted">
          {t('cardBills.summaryMissing')} <Money minor={missing} decimals={0} className="font-semibold text-warn" />
        </p>
      )}
      <ul className="flex flex-col divide-y divide-border">
        {bills.map((b) => (
          <BillRow key={b.chargeId} b={b} mode={mode} onAdd={open} onLeave={() => leave(leftKey(b))} onImport={onImport} />
        ))}
        {unlinked.map((u) => (
          <li key={u.id} className="flex items-start gap-3 py-3 text-sm" data-testid="card-bill-unlinked">
            <CreditCard className="mt-0.5 size-5 shrink-0 text-warn" aria-hidden />
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <p>
                {t('cardBills.unlinked', { name: u.description })} <Money minor={-u.amountMinor} decimals={0} className="font-semibold" />
              </p>
              <Link to={`/transactions?from=${u.date}&to=${u.date}&kind=card_lump`} className="self-start font-medium text-accent" data-testid="card-bill-pick">
                {t('cardBills.pickCard')}
              </Link>
            </div>
            {mode === 'home' && (
              <button type="button" onClick={() => leave(`u:${u.id}`)} className="-m-2 inline-flex size-11 shrink-0 items-center justify-center rounded-xl text-muted" aria-label={t('common.dismiss')}>
                <X className="size-5" aria-hidden />
              </button>
            )}
          </li>
        ))}
      </ul>
      <AddTxSheet open={adding} onOpenChange={setAdding} preset={preset} />
    </Card>
  );
}

function BillRow({ b, mode, onAdd, onLeave, onImport }: { b: CardBill; mode: 'home' | 'import'; onAdd: (p: AddPreset) => void; onLeave: () => void; onImport?: (accountId: string) => void }) {
  const { t } = useTranslation();
  const fmt = useFormatDate();
  const canWrite = useCanWrite();
  const accounts = useAccounts().data?.accounts ?? [];
  const name = accounts.find((a) => a.id === b.accountId)?.name ?? '';
  const month = fmt(b.cycle, 'month');
  const remove = useApiMutation((id: string) => del(`/api/transactions/${id}`), { invalidate: [...LEDGER_DEPENDENT], successKey: 'cardBills.removed' });
  const knownPct = b.billMinor ? Math.min(100, (Math.max(0, b.billMinor - b.unitemizedMinor) / b.billMinor) * 100) : 100;
  const explained = !needsLook(b);
  return (
    <li className="flex flex-col gap-2 py-3" data-testid="card-bill" data-account={b.accountId} data-unitemized={b.unitemizedMinor} data-over={b.overMinor}>
      <div className="flex items-baseline justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate font-semibold" dir="auto">
            {name}
          </p>
          <p className="text-xs text-muted">{t('cardBills.pays', { month, date: fmt(b.date, 'dayMonth') })}</p>
        </div>
        <Money minor={b.billMinor} decimals={0} className="shrink-0 font-semibold" />
      </div>
      <div className="flex h-2 overflow-hidden rounded-full bg-warn/20" aria-hidden>
        <div className={cx('h-full', explained ? 'bg-good' : 'bg-accent')} style={{ width: `${knownPct}%` }} />
      </div>
      <p className="text-sm text-muted">
        {t('cardBills.known', { count: b.purchases })} <Money minor={b.knownMinor} decimals={0} />
      </p>
      {explained && (
        <p className="flex items-center gap-1.5 text-sm text-good" data-testid="card-bill-ok">
          <CheckCircle2 className="size-4" aria-hidden />
          {t('cardBills.explained')}
        </p>
      )}
      {b.unitemizedMinor > 0 && (
        <p className="text-sm text-warn" data-testid="card-bill-missing">
          {t('cardBills.missing', { month })} <Money minor={b.unitemizedMinor} decimals={0} className="font-semibold" />
          <span className="block text-xs text-muted">{t('cardBills.missingHint', { month })}</span>
        </p>
      )}
      {b.overMinor > 0 && (
        <div className="flex flex-col gap-2 rounded-xl bg-bad/5 p-3 text-sm" data-testid="card-bill-over">
          <p className="text-bad">
            {t('cardBills.over')} <Money minor={b.overMinor} decimals={0} className="font-semibold" />
          </p>
          {b.doubles.length ? (
            <ul className="flex flex-col gap-2">
              {b.doubles.map((d) => (
                <li key={d.handId} className="flex flex-col gap-1.5" data-testid="card-bill-double">
                  <p>
                    {t('cardBills.doubleHand')} <bdi className="font-medium">{d.hand.description}</bdi> · <Money minor={-d.hand.amountMinor} /> · {fmt(d.hand.date, 'dayMonth')}
                    <br />
                    {t('cardBills.doubleFile')} <bdi className="font-medium">{d.file.description}</bdi> · <Money minor={-d.file.amountMinor} /> · {fmt(d.file.date, 'dayMonth')}
                  </p>
                  {canWrite && (
                    <Button
                      size="sm"
                      variant="secondary"
                      className="self-start"
                      busy={remove.isPending && remove.variables === d.handId}
                      onClick={() => remove.mutate(d.handId)}
                      data-testid="card-bill-remove-double"
                    >
                      {t('cardBills.removeHand')}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted">{t('cardBills.overHint')}</p>
          )}
        </div>
      )}
      {((b.unitemizedMinor > 0 && canWrite) || mode === 'home') && (
        <div className="flex flex-wrap gap-2">
          {b.unitemizedMinor > 0 && canWrite && (
            <BillActions accountId={b.accountId} cycle={b.cycle} unitemizedMinor={b.unitemizedMinor} primaryImport={b.noFile || mode === 'home'} onAdd={onAdd} onImport={onImport} />
          )}
          {/* every bill on Home can be left for now (kept on this device, so viewers can too) */}
          {mode === 'home' && (
            <Button size="sm" variant="ghost" onClick={onLeave} data-testid="card-bill-leave">
              {t('cardBills.leave')}
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

/**
 * What to do about the part of a card bill no purchase explains: import the card's file, add a purchase by hand, or
 * book it as a fee. Purchases added here go on the card account, dated in the month the bill pays.
 */
/** Outlined, so the buttons stand out on a tinted box (the transaction sheet's) as well as on a card. */
const SECONDARY = 'min-h-11 border border-border bg-surface';

export function BillActions({
  accountId,
  cycle,
  unitemizedMinor,
  primaryImport,
  onAdd,
  onImport,
}: {
  accountId: string;
  cycle: string;
  unitemizedMinor: number;
  primaryImport: boolean;
  onAdd: (p: AddPreset) => void;
  onImport?: (accountId: string) => void;
}) {
  const { t } = useTranslation();
  const today = useMe()?.active?.today ?? '';
  // the last day of the month the bill pays, or today if that is earlier
  const end = monthEnd(cycle);
  const date = today && today < end ? today : end;
  return (
    <>
      <Link
        to={`/import?account=${accountId}`}
        // already on the import page: start over there with this card picked
        onClick={(e) => {
          if (!onImport) return;
          e.preventDefault();
          onImport(accountId);
        }}
        className={cx('inline-flex min-h-11 items-center rounded-xl px-4 text-sm font-medium', primaryImport ? 'bg-accent text-accent-fg' : 'border border-border bg-surface text-accent')}
        data-testid="card-bill-import"
      >
        {t('cardBills.importFile')}
      </Link>
      <Button size="sm" variant="secondary" className={SECONDARY} onClick={() => onAdd({ accountId, date })} data-testid="card-bill-add">
        {t('cardBills.addByHand')}
      </Button>
      <Button size="sm" variant="secondary" className={SECONDARY} onClick={() => onAdd({ accountId, date, amountMinor: unitemizedMinor, description: t('cardBills.feeName') })} data-testid="card-bill-fee">
        {t('cardBills.fee')}
      </Button>
    </>
  );
}
