import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { ChevronDown, FileSpreadsheet } from 'lucide-react';
import { post } from '../../api';
import { Sheet } from '../../components/Sheet';
import { Button, cx, Field, Input, Segmented, Select, Spinner, Textarea } from '../../components/ui';
import { useFormatDate } from '../../components/DateText';
import { useApiMutation } from '../../lib/mutate';
import { LEDGER_DEPENDENT, useAccounts } from '../../lib/queries';
import { useCurrency, useMe } from '../../lib/session';
import { formatMoney, minorToInput, parseMoneyInput, type Locale } from '../../../shared/money';
import { AmountInput } from '../../components/AmountInput';
import { useParamFormatter } from '../../lib/format';
import { BigAmount, QuickCategoryGrid, rememberCategory } from './QuickParts';

const LS_ACCOUNT = 'mz_quick_account';
const read = (k: string) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const write = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* storage unavailable */
  }
};
/**
 * Quick add (Buddy-style, D-R25): amount first, one tap on a category, save. Today and the last used
 * account are the defaults; date, account and notes sit behind "More details". The grid shows this
 * device's recently used categories first, then the household's in their usual order.
 */
/** Opened from a card bill (D-R36): the purchase goes on that card account, in the bill's month. */
export interface AddPreset {
  accountId: string;
  date: string;
  amountMinor?: number;
  description?: string;
}

export function AddTxSheet({ open, onOpenChange, preset }: { open: boolean; onOpenChange: (v: boolean) => void; preset?: AddPreset }) {
  const { t, i18n } = useTranslation();
  const fmt = useFormatDate();
  const pf = useParamFormatter();
  const currency = useCurrency();
  const today = useMe()?.active?.today ?? '';
  const accQ = useAccounts();
  const accounts = (accQ.data?.accounts ?? []).filter((a) => !a.archived);
  const [date, setDate] = useState(today);
  const [amount, setAmount] = useState('');
  const [direction, setDirection] = useState<'out' | 'in'>('out');
  const [description, setDescription] = useState('');
  const [accountId, setAccountId] = useState(() => read(LS_ACCOUNT) ?? '');
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [notes, setNotes] = useState('');
  // someone will pay part of it back (D-R30)
  const [owedOn, setOwedOn] = useState(false);
  const [owed, setOwed] = useState('');
  const [details, setDetails] = useState(false);
  // a sheet that stays mounted (the ledger page's) re-reads this device's last account and recent
  // categories each time it opens, so the category just used comes first
  const [opens, setOpens] = useState(0);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setOpens((n) => n + 1);
      setAccountId(preset?.accountId ?? read(LS_ACCOUNT) ?? '');
      if (preset) {
        setDirection('out');
        setDate(preset.date);
        setAmount(preset.amountMinor ? minorToInput(preset.amountMinor) : '');
        setDescription(preset.description ?? '');
        setDetails(true);
      }
    }
  }
  const minor = parseMoneyInput(amount);
  const owedMinor = owedOn && direction === 'out' ? (parseMoneyInput(owed) ?? 0) : 0;
  const acc = accounts.some((a) => a.id === accountId) ? accountId : (accounts[0]?.id ?? '');
  const kind = direction === 'out' ? 'expense' : 'income';
  const create = useApiMutation(
    () => post('/api/transactions', { date, amountMinor: minor, direction, description: description.trim(), accountId: acc, categoryId, ...(notes.trim() ? { notes: notes.trim() } : {}), ...(owedMinor ? { owedMinor } : {}) }),
    {
      invalidate: [...LEDGER_DEPENDENT],
      successKey: 'ledger.saved',
      onSuccess: () => {
        // a purchase added for a card bill doesn't change this device's usual account
        if (!preset) write(LS_ACCOUNT, acc);
        if (categoryId) rememberCategory(categoryId);
        setAmount('');
        setDescription('');
        setNotes('');
        setCategoryId(null);
        setOwedOn(false);
        setOwed('');
        onOpenChange(false);
      },
    },
  );
  const ok = !!date && !!minor && minor > 0 && !!acc && (!owedMinor || owedMinor < minor);
  const money = (m: number) => formatMoney(m, { currency, locale: i18n.language as Locale, decimals: m % 100 ? 2 : 0 });
  const accName = accounts.find((a) => a.id === acc)?.name ?? '';
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={t('ledger.add')}
      testId="add-tx"
      footer={
        <Button className="w-full" disabled={!ok} busy={create.isPending} onClick={() => create.mutate(undefined)} data-testid="add-tx-save">
          {ok ? t(direction === 'out' ? 'quick.addExpense' : 'quick.addIncome', { amount: money(minor!) }) : t('common.save')}
        </Button>
      }
    >
      {accQ.isPending ? (
        <Spinner />
      ) : accounts.length === 0 ? (
        <p className="text-sm text-muted">{t('ledger.noAccounts')}</p>
      ) : (
        <div className="flex flex-col gap-4">
          {/* a whole statement instead of one purchase: straight to the import page, which finds the account from the file
              (not when opened for a card bill: that bill offers its own import, and it may be on the import page already) */}
          {!preset && (
            <Link
              to="/import"
              onClick={() => onOpenChange(false)}
              className="inline-flex min-h-11 items-center justify-center gap-2 self-center rounded-xl border border-border px-3 text-sm font-medium text-accent"
              data-testid="add-tx-import"
            >
              <FileSpreadsheet className="size-4" aria-hidden />
              {t('quick.importFile')}
            </Link>
          )}
          <div className="flex justify-center">
            <Segmented<'out' | 'in'>
              label={t('ledger.direction')}
              value={direction}
              onChange={(v) => {
                setDirection(v);
                setCategoryId(null);
              }}
              options={[
                { value: 'out', label: t('ledger.expense') },
                { value: 'in', label: t('ledger.income') },
              ]}
            />
          </div>
          <BigAmount id="add-amount" testId="add-amount" value={amount} onChange={setAmount} income={direction === 'in'} />
          <QuickCategoryGrid kind={kind} value={categoryId} onChange={setCategoryId} opens={opens} />
          {direction === 'out' &&
            (owedOn ? (
              <div className="flex flex-col gap-1 rounded-2xl bg-surface-2 p-3" data-testid="add-owed">
                <label className="flex items-center justify-between gap-3 text-sm">
                  <span className="font-medium">🤝 {t('owed.howMuch')}</span>
                  <AmountInput value={owed} onChange={(e) => setOwed(e.target.value)} className="w-32" data-testid="add-owed-amount" />
                </label>
                <p className="text-xs text-muted">{t('owed.hint')}</p>
                {!!minor && !!owedMinor && owedMinor < minor && <p className="text-xs font-medium">{t('owed.yourShare', pf({ amountMinor: minor - owedMinor }))}</p>}
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setOwedOn(true);
                  setOwed(minor ? minorToInput(Math.round(minor / 2)) : '');
                }}
                className="min-h-11 self-start rounded-2xl px-1 text-sm font-medium text-accent"
                data-testid="add-owed-open"
              >
                🤝 {t('owed.someonePays')}
              </button>
            ))}
          <Input id="add-desc" dir="auto" data-testid="add-description" placeholder={t('quick.whatWasIt')} aria-label={t('ledger.description')} maxLength={300} value={description} onChange={(e) => setDescription(e.target.value)} />
          <button type="button" onClick={() => setDetails((v) => !v)} className="flex min-h-11 items-center justify-between gap-2 rounded-2xl bg-surface-2 px-3 text-sm" aria-expanded={details} data-testid="add-details">
            <span className="min-w-0 truncate text-muted">
              {date === today ? t('common.today') : fmt(date, 'dayMonth')} · <bdi>{accName}</bdi>
            </span>
            <span className="flex shrink-0 items-center gap-1 font-medium text-accent">
              {t('quick.moreDetails')}
              <ChevronDown className={cx('size-4 transition', details && 'rotate-180')} aria-hidden />
            </span>
          </button>
          {details && (
            <div className="flex flex-col gap-3">
              <div className="grid grid-cols-2 gap-3 [&>*]:min-w-0">
                <Field label={t('ledger.date')} htmlFor="add-date">
                  <Input id="add-date" type="date" data-testid="add-date" value={date} onChange={(e) => setDate(e.target.value)} />
                </Field>
                <Field label={t('ledger.account')} htmlFor="add-acc">
                  <Select id="add-acc" value={acc} onChange={(e) => setAccountId(e.target.value)} data-testid="add-account">
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
              <Field label={t('ledger.notes')} htmlFor="add-notes">
                <Textarea id="add-notes" dir="auto" maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} />
              </Field>
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}
