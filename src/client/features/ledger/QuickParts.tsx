import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { LayoutGrid, Plus } from 'lucide-react';
import { cx } from '../../components/ui';
import { AddCategorySheet } from '../../components/AddCategorySheet';
import { CategoryIcon } from '../../components/CategoryIcon';
import { useCategories } from '../../lib/queries';
import { useCanWrite, useCurrency } from '../../lib/session';
import { formatMoney, type Locale } from '../../../shared/money';

/**
 * The parts of quick add (D-R25) that other "add" sheets share, so adding a transaction and planning a one-off
 * item look and work the same: the amount big and first, then one tap on a category.
 */

const LS_RECENT = 'mz_quick_recent';
export const recentIds = (): string[] => {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(LS_RECENT) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 12) : [];
  } catch {
    return [];
  }
};
/** The category just used comes first in the grid next time, on this device. */
export const rememberCategory = (id: string) => {
  try {
    localStorage.setItem(LS_RECENT, JSON.stringify([id, ...recentIds().filter((x) => x !== id)].slice(0, 12)));
  } catch {
    /* storage unavailable */
  }
};

/** How many categories the quick grid shows before "More". */
const GRID = 7;

/** The amount, big and first (inline size: the global 16px input rule would otherwise win). */
export function BigAmount({
  value,
  onChange,
  income,
  testId,
  id,
  autoFocus = true,
}: {
  value: string;
  onChange: (v: string) => void;
  income?: boolean;
  testId: string;
  id: string;
  autoFocus?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const currency = useCurrency();
  const symbol = formatMoney(0, { currency, locale: i18n.language as Locale, decimals: 0 }).replace(/[\d.,\s‎‏⁦-⁩-]/g, '');
  return (
    <label className={cx('flex items-baseline justify-center gap-1', income ? 'text-good' : 'text-text')} dir="ltr">
      <span className="sr-only">{t('ledger.amount')}</span>
      <span className="text-3xl font-semibold text-muted" aria-hidden>
        {symbol}
      </span>
      <input
        id={id}
        data-testid={testId}
        inputMode="decimal"
        autoComplete="off"
        autoFocus={autoFocus}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="0"
        size={Math.max(1, value.length)}
        style={{ fontSize: '3rem', lineHeight: 1.1 }}
        className="min-w-[1ch] max-w-full bg-transparent text-start font-bold tracking-tight tabular outline-none placeholder:text-border"
      />
    </label>
  );
}

/**
 * One tap on a category. Recently used first (D-R29): this device's own picks, then the household's last use of
 * each category, then the usual order. Collapsed it shows GRID of them; "All" opens every one (and transfers) in
 * place. `opens` changes each time the sheet opens, so the grid re-reads this device's recent picks.
 */
export function QuickCategoryGrid({
  kind,
  value,
  onChange,
  opens,
  withTransfers = true,
}: {
  kind: 'expense' | 'income';
  value: string | null;
  onChange: (id: string | null) => void;
  opens: number;
  withTransfers?: boolean;
}) {
  const { t } = useTranslation();
  const canWrite = useCanWrite();
  const catData = useCategories().data;
  const cats = useMemo(() => catData?.categories ?? [], [catData]);
  const [all, setAll] = useState(false);
  const [adding, setAdding] = useState(false);
  const ordered = useMemo(() => {
    // system categories stay out, except the ones people record by hand: "Owed to me" and internal transfers
    const usable = cats.filter(
      (c) => (c.kind === kind || (withTransfers && c.kind === 'transfer')) && !c.archived && (!c.systemKey || c.systemKey === 'owed' || (withTransfers && c.systemKey === 'transfer')),
    );
    const mine = recentIds();
    const rank = (c: (typeof usable)[number]) => {
      const k = mine.indexOf(c.id);
      return k >= 0 ? k : mine.length;
    };
    return [...usable].sort(
      (x, y) =>
        Number(x.kind === 'transfer') - Number(y.kind === 'transfer') ||
        rank(x) - rank(y) ||
        (y.lastUsed ?? '').localeCompare(x.lastUsed ?? '') ||
        Number(!!x.parentId) - Number(!!y.parentId) ||
        x.sort - y.sort,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `opens` re-reads localStorage on each open
  }, [cats, kind, opens, withTransfers]);
  // a repayment (income side) is usually "Owed to me": it stays in the short grid too
  const grid = all ? ordered : ordered.filter((c) => c.kind === kind || (kind === 'income' && c.systemKey === 'owed')).slice(0, GRID);
  const picked = value ? cats.find((c) => c.id === value) : null;
  return (
    <div>
      <p className="mb-2 text-sm font-medium text-muted">{t('ledger.category')}</p>
      <div className="grid grid-cols-4 gap-2" role="radiogroup" aria-label={t('ledger.category')} data-testid="quick-cats">
        {(picked && !grid.includes(picked) ? [picked, ...grid.slice(0, -1)] : grid).map((c) => (
          <button
            key={c.id}
            type="button"
            role="radio"
            aria-checked={value === c.id}
            onClick={() => onChange(value === c.id ? null : c.id)}
            className={cx('flex min-h-20 flex-col items-center justify-center gap-1 rounded-2xl p-1 text-center transition', value === c.id ? 'bg-accent/12 ring-2 ring-accent' : 'hover:bg-surface-2')}
            data-testid="quick-cat"
          >
            <CategoryIcon cat={c} />
            <span className="line-clamp-2 text-[11px] leading-tight">{c.name}</span>
            {c.parentId && <span className="line-clamp-1 text-[10px] leading-tight text-muted">{cats.find((p) => p.id === c.parentId)?.name}</span>}
          </button>
        ))}
        <button
          type="button"
          onClick={() => setAll((v) => !v)}
          className={cx('flex min-h-20 flex-col items-center justify-center gap-1 rounded-2xl p-1 text-center hover:bg-surface-2', all && 'bg-surface-2')}
          data-testid="quick-cat-more"
          aria-expanded={all}
        >
          <span className="flex size-9 items-center justify-center rounded-full bg-surface-2">
            <LayoutGrid className="size-4 text-muted" aria-hidden />
          </span>
          <span className="text-[11px] leading-tight">{t(all ? 'quick.fewer' : 'quick.allCategories')}</span>
        </button>
        {all && canWrite && (
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="flex min-h-20 flex-col items-center justify-center gap-1 rounded-2xl border border-dashed border-border p-1 text-center hover:bg-surface-2"
            data-testid="quick-cat-new"
          >
            <span className="flex size-9 items-center justify-center rounded-full bg-surface-2">
              <Plus className="size-4 text-accent" aria-hidden />
            </span>
            <span className="text-[11px] leading-tight">{t('quick.newCategory')}</span>
          </button>
        )}
      </div>
      {adding && <AddCategorySheet open onOpenChange={setAdding} kinds={[kind]} onAdded={(id) => onChange(id)} />}
    </div>
  );
}
