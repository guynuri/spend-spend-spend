/** A goal funded by several holdings (D-R38): the goal side of the allocation editor. */
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { put } from '../../api';
import { EmptyState, ErrorState, Spinner } from '../../components/ui';
import { formatMoney } from '../../../shared/money';
import { useApiMutation } from '../../lib/mutate';
import { useCurrency } from '../../lib/session';
import { AllocationEditor } from './AllocationEditor';
import { goalColor, HOLDINGS_DEPENDENT, KIND_EMOJI, useHoldings } from './shared';
import type { Locale } from '../../../shared/money';

export function GoalFunding({ goalId, onDone }: { goalId: string; onDone: () => void }) {
  const { t, i18n } = useTranslation();
  const currency = useCurrency();
  const q = useHoldings();
  const save = useApiMutation((parts: { id: string; percentBp?: number; amountMinor?: number }[]) => put(`/api/goals/${goalId}/allocations`, { parts: parts.map(({ id, ...p }) => ({ holdingId: id, ...p })) }), { invalidate: HOLDINGS_DEPENDENT, onSuccess: onDone, successKey: 'ledger.saved' });
  if (q.isPending) return <Spinner />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const { holdings, accounts, goals } = q.data;
  // every row funds this one goal, so every row wears its colour
  const color = goalColor(goalId, goals);
  if (!holdings.length)
    return (
      <EmptyState
        title={t('invest.goal.noHoldings')}
        action={
          <Link to="/investments" className="text-sm font-medium text-accent">
            {t('invest.title')}
          </Link>
        }
      />
    );
  const money = (m: number) => formatMoney(m, { currency, locale: i18n.language as Locale, decimals: 0 });
  return (
    <AllocationEditor
      side="goal"
      busy={save.isPending}
      onSave={(p) => save.mutate(p)}
      testId="goal-alloc"
      rows={holdings.map((h) => {
        const p = h.parts.find((x) => x.goalId === goalId);
        const acc = accounts.length > 1 ? `${accounts.find((a) => a.id === h.accountId)?.name ?? ''} · ` : '';
        return {
          id: h.id,
          label: `${KIND_EMOJI[h.kind]} ${h.name}`,
          sub: `${acc}${money(h.valueMinor)}`,
          color,
          baseMinor: h.valueMinor,
          takenBp: h.percentBp - (p?.percentBp ?? 0),
          percentBp: p?.percentBp ?? null,
          amountMinor: p?.amountMinor ?? null,
        };
      })}
    />
  );
}
