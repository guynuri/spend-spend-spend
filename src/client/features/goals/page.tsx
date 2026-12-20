import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ChartCandlestick, Flag, Plus, Target } from 'lucide-react';
import { del, get, patch, post } from '../../api';
import { Badge, Button, Card, EmptyState, ErrorState, Field, Input, PageHeader, ProgressBar, Segmented, Spinner, type Tone } from '../../components/ui';
import { Sheet } from '../../components/Sheet';
import { Money } from '../../components/Money';
import { DateText } from '../../components/DateText';
import { AmountInput } from '../../components/AmountInput';
import { ExplainSheet } from '../../components/ExplainSheet';
import { useApiMutation } from '../../lib/mutate';
import { useParamFormatter } from '../../lib/format';
import { useCanWrite, useMe } from '../../lib/session';
import { formatPercent, minorToInput, parseMoneyInput, type Locale } from '../../../shared/money';
import { GAIN_TAX_RATE } from '../../../shared/domain/tax';
import { netOfTax, type GoalStatus, type GoalView, type GoalsSummary } from '../../../shared/domain/goals';
import { GoalFunding } from '../investments/GoalFunding';
import { HOLDINGS_DEPENDENT } from '../investments/shared';

const KEYS = HOLDINGS_DEPENDENT;
/** Goals counted before or after the tax on investment gains (D-R39); remembered on this device. */
type TaxMode = 'before' | 'after';
const TAX_KEY = 'mz.goals.tax';
function useTaxMode(): [TaxMode, (m: TaxMode) => void] {
  const [mode, setMode] = useState<TaxMode>(() => {
    try {
      return localStorage.getItem(TAX_KEY) === 'after' ? 'after' : 'before';
    } catch {
      return 'before';
    }
  });
  return [
    mode,
    (m) => {
      setMode(m);
      try {
        localStorage.setItem(TAX_KEY, m);
      } catch {
        /* private mode: not remembered */
      }
    },
  ];
}
const TONE: Record<GoalStatus, Tone> = { completed: 'good', on_track: 'good', behind: 'warn', no_deadline: 'neutral' };
interface Contribution {
  id: string;
  goalId: string;
  date: string;
  amountMinor: number;
  note: string | null;
}

function GoalForm({ goal, onDone }: { goal: GoalView | null; onDone: () => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState(goal?.name ?? '');
  const [target, setTarget] = useState(goal ? minorToInput(goal.targetMinor) : '');
  const [date, setDate] = useState(goal?.targetDate ?? '');
  const [start, setStart] = useState('');
  const tm = parseMoneyInput(target);
  const sm = start.trim() ? parseMoneyInput(start) : 0;
  const body = { name: name.trim(), targetMinor: tm, targetDate: date || null, ...(goal ? {} : { startMinor: sm ?? 0 }) };
  const save = useApiMutation(() => (goal ? patch(`/api/goals/${goal.id}`, body) : post('/api/goals', body)), { invalidate: KEYS, onSuccess: onDone, successKey: 'ledger.saved' });
  const remove = useApiMutation(() => del(`/api/goals/${goal!.id}`), { invalidate: KEYS, onSuccess: onDone });
  return (
    <div className="flex flex-col gap-3">
      <Field label={t('goals.name')} htmlFor="g-name">
        <Input id="g-name" dir="auto" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} data-testid="goal-name" />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label={t('goals.target')} htmlFor="g-target">
          <AmountInput id="g-target" value={target} onChange={(e) => setTarget(e.target.value)} data-testid="goal-target" placeholder="0" />
        </Field>
        <Field label={t('goals.targetDate')} htmlFor="g-date">
          <Input id="g-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} data-testid="goal-date" />
        </Field>
      </div>
      {!goal && (
        <Field label={t('goals.start')} htmlFor="g-start">
          <AmountInput id="g-start" value={start} onChange={(e) => setStart(e.target.value)} placeholder="0" />
        </Field>
      )}
      <div className="flex justify-between gap-2">
        {goal ? (
          <Button variant="ghost" className="text-bad" busy={remove.isPending} onClick={() => window.confirm(t('goals.deleteConfirm')) && remove.mutate(undefined)}>
            {t('common.delete')}
          </Button>
        ) : (
          <span />
        )}
        <Button disabled={!name.trim() || !tm || tm <= 0 || sm === null} busy={save.isPending} onClick={() => save.mutate(undefined)} data-testid="goal-save">
          {t('common.save')}
        </Button>
      </div>
    </div>
  );
}

function ContributeForm({ goal, onDone }: { goal: GoalView; onDone: () => void }) {
  const { t } = useTranslation();
  const today = useMe()?.active?.today ?? '';
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(today);
  const [note, setNote] = useState('');
  const m = parseMoneyInput(amount);
  const save = useApiMutation(() => post(`/api/goals/${goal.id}/contributions`, { date, amountMinor: m, ...(note.trim() ? { note: note.trim() } : {}) }), { invalidate: KEYS, onSuccess: onDone, successKey: 'ledger.saved' });
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-3">
        <Field label={t('goals.contribution')} htmlFor="c-amt">
          <AmountInput id="c-amt" value={amount} onChange={(e) => setAmount(e.target.value)} data-testid="contribution-amount" placeholder="0" />
        </Field>
        <Field label={t('ledger.date')} htmlFor="c-date">
          <Input id="c-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
      </div>
      <Field label={t('goals.note')} htmlFor="c-note">
        <Input id="c-note" dir="auto" maxLength={120} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      <Button disabled={!m} busy={save.isPending} onClick={() => save.mutate(undefined)} data-testid="contribution-save">
        {t('common.save')}
      </Button>
    </div>
  );
}

/** Progress in two parts: cash put aside, then investments set aside for the goal (D-R38). */
function FundedBar({ g }: { g: GoalView }) {
  const t = g.targetMinor > 0 ? g.targetMinor : 1;
  const cash = Math.min(1, Math.max(0, (g.savedMinor - g.investedMinor) / t));
  const inv = Math.min(1 - cash, g.investedMinor / t);
  return (
    <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(g.progress * 100)} aria-label={g.name}>
      <span className={g.status === 'behind' ? 'bg-warn' : 'bg-accent'} style={{ width: `${cash * 100}%` }} />
      <span className="bg-good" style={{ width: `${inv * 100}%` }} />
    </div>
  );
}

export function GoalCard({ g, afterTax, onEdit, onContribute, onFund }: { g: GoalView; afterTax?: boolean; onEdit?: () => void; onContribute?: () => void; onFund?: () => void }) {
  const { t } = useTranslation();
  const pf = useParamFormatter();
  // the same in both views: a goal reached only before tax is marked, so "done" never hides the tax (D-R39)
  const gross = afterTax ? g.savedMinor + g.taxMinor : g.savedMinor;
  const net = gross - g.taxMinor;
  const shortAfterTax = g.taxMinor > 0 && gross >= g.targetMinor && net < g.targetMinor ? g.targetMinor - net : 0;
  const coveredAfterTax = g.taxMinor > 0 && net >= g.targetMinor;
  const open = g.status !== 'completed' || shortAfterTax > 0;
  return (
    <Card data-testid="goal-card" data-tour="goal-card" data-status={g.status}>
      <div className="flex items-start justify-between gap-2">
        <button type="button" disabled={!onEdit} onClick={onEdit} className="min-h-11 min-w-0 text-start">
          <div className="truncate font-semibold">
            <bdi>{g.name}</bdi>
          </div>
          <div className="text-xs text-muted">
            <Money minor={g.savedMinor} decimals={0} /> / <Money minor={g.targetMinor} decimals={0} />
            {g.targetDate && (
              <>
                {' '}
                · <DateText date={g.targetDate} />
              </>
            )}
          </div>
        </button>
        <Badge tone={TONE[g.status]}>{t(`goals.status.${g.status}`)}</Badge>
      </div>
      <div className="relative mt-2">
        {g.investedMinor > 0 ? <FundedBar g={g} /> : <ProgressBar value={g.progress} tone={g.status === 'behind' ? 'warn' : 'accent'} label={g.name} />}
        <div className="pointer-events-none absolute inset-0">
          {[25, 50, 75].map((p) => (
            <span key={p} className="absolute top-0 h-2 w-px bg-surface" style={{ insetInlineStart: `${p}%` }} />
          ))}
        </div>
      </div>
      {g.investedMinor > 0 && (
        <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs" data-testid="goal-invested">
          {g.savedMinor > g.investedMinor && (
            <span className="inline-flex items-center gap-1">
              <span className={`inline-block size-2.5 rounded-full ${g.status === 'behind' ? 'bg-warn' : 'bg-accent'}`} aria-hidden />
              {t('invest.goal.cash')} <Money minor={g.savedMinor - g.investedMinor} decimals={0} />
            </span>
          )}
          <span className="inline-flex items-center gap-1">
            <span className="inline-block size-2.5 rounded-full bg-good" aria-hidden />
            {t(afterTax && g.taxMinor > 0 ? 'invest.tax.afterInvested' : 'invest.goal.invested')} <Money minor={g.investedMinor} decimals={0} />
          </span>
        </p>
      )}
      {(shortAfterTax > 0 || coveredAfterTax) && (
        <div className="mt-2" data-testid="goal-tax-marker" data-short={shortAfterTax > 0 ? 'true' : 'false'}>
          <Badge tone={shortAfterTax > 0 ? 'warn' : 'good'}>{shortAfterTax > 0 ? t('invest.tax.short', pf({ amountMinor: shortAfterTax })) : t('invest.tax.covered')}</Badge>
        </div>
      )}
      {afterTax && g.taxMinor > 0 && (
        <p className="mt-1 text-xs text-muted" data-testid="goal-tax">
          {t('invest.tax.deducted', pf({ amountMinor: g.taxMinor }))}
        </p>
      )}
      {afterTax && g.inflationMinor > 0 && (
        <p className="mt-1 text-xs text-muted" data-testid="goal-inflation">
          {t('invest.tax.inflationLine', pf({ amountMinor: g.inflationMinor }))}
        </p>
      )}
      {afterTax && g.noDateMinor > 0 && (
        <p className="mt-1 text-xs text-muted" data-testid="goal-tax-nodate">
          {t('invest.tax.noDate', pf({ amountMinor: g.noDateMinor }))}
        </p>
      )}
      {afterTax && g.noCostMinor > 0 && (
        <p className="mt-1 text-xs text-warn" data-testid="goal-tax-nocost">
          {t('invest.tax.noCost', pf({ amountMinor: g.noCostMinor }))}
        </p>
      )}
      {g.milestones.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1" data-testid="goal-milestones">
          {g.milestones.map((m) => (
            <Badge key={m.pct} tone="good">
              <Flag className="size-3" aria-hidden />
              {`${m.pct}%`}
            </Badge>
          ))}
        </div>
      )}
      <dl className="mt-2 grid grid-cols-2 gap-2 text-xs">
        <div>
          <dt className="text-muted">{t('goals.remaining')}</dt>
          <dd>
            <Money minor={g.remainingMinor} decimals={0} />
          </dd>
        </div>
        {g.requiredMonthlyMinor !== null && g.status !== 'completed' && (
          <div>
            <dt className="text-muted">{t('goals.required')}</dt>
            <dd>
              <Money minor={g.requiredMonthlyMinor} decimals={0} />
            </dd>
          </div>
        )}
      </dl>
      {g.paceMinor > 0 && g.status !== 'completed' && (
        <p className="mt-1 text-xs text-muted">
          {t('goals.pace', pf({ amountMinor: g.paceMinor }))}
          {g.projectedFinish && <> · {t('goals.projected', pf({ date: g.projectedFinish }))}</>}
        </p>
      )}
      {(onContribute || onFund) && (
        <div className="mt-2 flex flex-wrap gap-2">
          {onContribute && open && (
            <Button size="sm" variant="secondary" onClick={onContribute} data-testid="goal-contribute">
              <Plus className="size-4" aria-hidden />
              {t('goals.contribute')}
            </Button>
          )}
          {onFund && (
            <Button size="sm" variant="secondary" onClick={onFund} data-testid="goal-fund">
              <ChartCandlestick className="size-4" aria-hidden />
              {t('invest.goal.fund')}
            </Button>
          )}
        </div>
      )}
    </Card>
  );
}

export function Component() {
  const { t, i18n } = useTranslation();
  const pf = useParamFormatter();
  const canWrite = useCanWrite();
  const q = useQuery({ queryKey: ['goals'], queryFn: () => get<{ goals: GoalView[]; summary: GoalsSummary; contributions: Contribution[]; today: string }>('/api/goals') });
  const [editing, setEditing] = useState<GoalView | 'new' | null>(null);
  const [contrib, setContrib] = useState<GoalView | null>(null);
  const [fund, setFund] = useState<GoalView | null>(null);
  const [taxMode, setTaxMode] = useTaxMode();
  if (q.isPending) return <Spinner />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const { goals, summary, today } = q.data;
  const all = goals.filter((g) => !g.archived);
  const hasInvested = all.some((g) => g.investedMinor > 0);
  const afterTax = hasInvested && taxMode === 'after';
  const visible = afterTax ? all.map((g) => netOfTax(g, today)) : all;
  const totalSaved = visible.reduce((s, g) => s + g.savedMinor, 0);
  // the summary follows the view: after tax, a goal reached only before tax is still open (D-R39)
  const open = visible.filter((g) => g.status !== 'completed');
  const behind = open.filter((g) => g.status === 'behind').length;
  const committedMinor = afterTax ? open.reduce((s, g) => s + (g.requiredMonthlyMinor ?? 0), 0) : summary.committedMonthlyMinor;
  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={t('goals.title')}
        actions={
          canWrite && (
            <Button onClick={() => setEditing('new')} data-testid="goal-add">
              <Plus className="size-5" aria-hidden />
              {t('goals.add')}
            </Button>
          )
        }
      />
      {visible.length === 0 ? (
        <EmptyState icon={<Target className="size-8" aria-hidden />} title={t('goals.empty')} />
      ) : (
        <>
          <Card data-testid="goals-summary">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <Money minor={totalSaved} decimals={0} className="text-xl font-bold" /> / <Money minor={summary.totalTargetMinor} decimals={0} className="text-muted" />
                <p className="text-xs text-muted">{t('goals.summary', { active: afterTax ? open.length : summary.activeCount, behind })}</p>
              </div>
              <ExplainSheet title={t('goals.title')} formula={t('goals.explain')} rows={[{ label: t('goals.allocation'), value: <Money minor={committedMinor} /> }]} testId="explain-goals">
                {hasInvested && (
                  <section className="mt-4 border-t border-border pt-3" data-testid="explain-tax">
                    <h3 className="font-semibold">{t('invest.tax.explainTitle')}</h3>
                    <p className="mt-1 text-sm text-muted">{t('invest.tax.explain')}</p>
                    <dl className="mt-2 divide-y divide-border text-sm">
                      <div className="flex justify-between gap-3 py-2">
                        <dt>{t('invest.tax.rate')}</dt>
                        <dd>{formatPercent(GAIN_TAX_RATE.stock, i18n.language as Locale)}</dd>
                      </div>
                      <div className="flex justify-between gap-3 py-2">
                        <dt>{t('invest.tax.total')}</dt>
                        <dd>
                          <Money minor={all.reduce((sum, g) => sum + g.taxMinor, 0)} decimals={0} />
                        </dd>
                      </div>
                    </dl>
                  </section>
                )}
              </ExplainSheet>
            </div>
            {hasInvested && (
              <div className="mt-3" data-testid="goals-tax-mode">
                <Segmented<TaxMode>
                  value={taxMode}
                  onChange={setTaxMode}
                  label={t('invest.tax.label')}
                  options={[
                    { value: 'before', label: t('invest.tax.before') },
                    { value: 'after', label: t('invest.tax.after') },
                  ]}
                />
              </div>
            )}
            <p className="mt-2 text-sm">
              {t('goals.allocation')}: {summary.noSurplus ? t('goals.noSurplus') : t('goals.allocationLine', pf({ committedMinor, surplusMinor: summary.surplusMinor }))}
            </p>
          </Card>
          <div className="grid gap-3 md:grid-cols-2">
            {visible.map((g) => (
              <GoalCard key={g.id} g={g} afterTax={afterTax} onEdit={canWrite ? () => setEditing(all.find((x) => x.id === g.id)!) : undefined} onContribute={canWrite ? () => setContrib(g) : undefined} onFund={canWrite ? () => setFund(g) : undefined} />
            ))}
          </div>
        </>
      )}
      <Sheet open={!!editing} onOpenChange={(o) => !o && setEditing(null)} title={editing === 'new' ? t('goals.add') : t('common.edit')} testId="goal-sheet">
        {editing && <GoalForm goal={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />}
      </Sheet>
      <Sheet open={!!contrib} onOpenChange={(o) => !o && setContrib(null)} title={t('goals.contribute')} description={contrib?.name} testId="contribution-sheet">
        {contrib && <ContributeForm goal={contrib} onDone={() => setContrib(null)} />}
      </Sheet>
      <Sheet open={!!fund} onOpenChange={(o) => !o && setFund(null)} title={t('invest.goal.fund')} description={fund?.name} testId="goal-fund-sheet">
        {fund && <GoalFunding goalId={fund.id} onDone={() => setFund(null)} />}
      </Sheet>
    </div>
  );
}
