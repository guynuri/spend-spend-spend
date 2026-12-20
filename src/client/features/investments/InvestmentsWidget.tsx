/** Home: investments at a glance — total, change, and how much is set aside for goals (D-R38). */
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Card, CardTitle, Spinner } from '../../components/ui';
import { Money } from '../../components/Money';
import { Dot, goalColor, StackedBar, useHoldings } from './shared';

export function InvestmentsWidget() {
  const { t } = useTranslation();
  const q = useHoldings();
  if (q.isPending) return <Card><Spinner /></Card>;
  // nothing to show until there is something invested
  if (q.error || !q.data.holdings.length) return null;
  const { holdings, goals, totals } = q.data;
  const byGoal = goals.map((g) => ({ g, v: holdings.reduce((s, h) => s + h.parts.filter((p) => p.goalId === g.id).reduce((a, p) => a + p.valueMinor, 0), 0) })).filter((x) => x.v > 0);
  const change = totals.prevValueMinor !== null ? totals.valueMinor - totals.prevValueMinor : 0;
  return (
    <Card data-testid="home-investments">
      <CardTitle
        action={
          <Link to="/investments" className="text-sm text-accent">
            {t('dashboard.seeAll')}
          </Link>
        }
      >
        {t('home.widgets.investments.title')}
      </CardTitle>
      <div className="flex flex-wrap items-baseline gap-x-2">
        <Money minor={totals.valueMinor} decimals={0} className="text-2xl font-bold tracking-tight" />
        {change !== 0 && <Money minor={change} decimals={0} signed tone className="text-sm" />}
      </div>
      <div className="mt-2">
        <StackedBar segments={byGoal.map(({ g, v }) => ({ key: g.id, value: v, color: goalColor(g.id, goals), label: g.name }))} total={totals.valueMinor} label={t('invest.setAside')} />
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {byGoal.slice(0, 4).map(({ g, v }) => (
          <li key={g.id} className="inline-flex items-center gap-1">
            <Dot color={goalColor(g.id, goals)} />
            <bdi>{g.name}</bdi> <Money minor={v} decimals={0} />
          </li>
        ))}
        <li className="inline-flex items-center gap-1 text-muted">
          {t('invest.free')} <Money minor={totals.freeMinor} decimals={0} />
        </li>
      </ul>
    </Card>
  );
}
