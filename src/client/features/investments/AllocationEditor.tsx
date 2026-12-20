/**
 * "Set aside for goals" (D-R38). One editor for both directions:
 * - a holding split between goals (rows = goals; shares of this holding add up to 100 % at most);
 * - a goal funded by holdings (rows = holdings; each holding's room is what other goals leave).
 * Each row is off, a share (%) or a fixed amount (₪).
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, cx, Input } from '../../components/ui';
import { AmountInput } from '../../components/AmountInput';
import { Money } from '../../components/Money';
import { minorToInput, parseMoneyInput } from '../../../shared/money';
import { Dot, StackedBar } from './shared';

export type Mode = 'off' | 'pct' | 'amt';
export interface EditorRow {
  id: string;
  label: string;
  sub?: string;
  color: string;
  /** What the holding is worth (holding rows: their own value; goal rows: the holding being split). */
  baseMinor: number;
  /** Share (basis points) other goals already take of this holding — goal-side rows only. */
  takenBp?: number;
  percentBp: number | null;
  amountMinor: number | null;
}
export interface PartOut {
  id: string;
  percentBp?: number;
  amountMinor?: number;
}

const QUICK = [10, 25, 50, 100];
const pctText = (bp: number | null) => (bp === null ? '' : String(Math.round(bp) / 100));
const parsePct = (s: string): number | null => {
  const v = Number(s.replace(',', '.').trim());
  return s.trim() && Number.isFinite(v) && v > 0 && v <= 100 ? Math.round(v * 100) : null;
};

interface State {
  mode: Mode;
  pct: string;
  amt: string;
}

/**
 * `side` "holding": one holding (worth `totalMinor`) split between goals.
 * `side` "goal": one goal funded by several holdings.
 */
export function AllocationEditor({ side, rows, totalMinor, busy, onSave, testId }: { side: 'holding' | 'goal'; rows: EditorRow[]; totalMinor?: number; busy?: boolean; onSave: (parts: PartOut[]) => void; testId?: string }) {
  const { t } = useTranslation();
  const [st, setSt] = useState<Record<string, State>>(() =>
    Object.fromEntries(rows.map((r) => [r.id, { mode: r.percentBp !== null ? 'pct' : r.amountMinor !== null ? 'amt' : 'off', pct: pctText(r.percentBp), amt: r.amountMinor !== null ? minorToInput(r.amountMinor) : '' } satisfies State])),
  );
  const set = (id: string, p: Partial<State>) => setSt((s) => ({ ...s, [id]: { ...s[id]!, ...p } }));
  const valueOf = (r: EditorRow) => {
    const s = st[r.id]!;
    if (s.mode === 'pct') return Math.round((r.baseMinor * (parsePct(s.pct) ?? 0)) / 10000);
    if (s.mode === 'amt') return parseMoneyInput(s.amt) ?? 0;
    return 0;
  };
  // problems: a bad number, or more than 100 % of a holding
  const bad = (r: EditorRow) => {
    const s = st[r.id]!;
    if (s.mode === 'pct') return parsePct(s.pct) === null || (side === 'goal' && (r.takenBp ?? 0) + parsePct(s.pct)! > 10000);
    if (s.mode === 'amt') return !(parseMoneyInput(s.amt)! > 0);
    return false;
  };
  const sumBp = rows.reduce((a, r) => a + (st[r.id]!.mode === 'pct' ? (parsePct(st[r.id]!.pct) ?? 0) : 0), 0);
  const overPct = side === 'holding' && sumBp > 10000;
  const allocated = rows.reduce((a, r) => a + valueOf(r), 0);
  const total = side === 'holding' ? (totalMinor ?? 0) : allocated;
  const free = (totalMinor ?? 0) - allocated;
  const invalid = overPct || rows.some(bad);
  const save = () =>
    onSave(
      rows
        .filter((r) => st[r.id]!.mode !== 'off')
        .map((r) => (st[r.id]!.mode === 'pct' ? { id: r.id, percentBp: parsePct(st[r.id]!.pct)! } : { id: r.id, amountMinor: parseMoneyInput(st[r.id]!.amt)! })),
    );

  return (
    <div className="flex flex-col gap-3" data-testid={testId}>
      {side === 'holding' && (
        <div className="flex flex-col gap-1.5">
          <StackedBar segments={rows.map((r) => ({ key: r.id, value: valueOf(r), color: r.color, label: r.label }))} total={total} label={t('invest.alloc.preview')} className="h-3" />
          <p className={cx('text-xs', free < 0 || overPct ? 'text-bad' : 'text-muted')} data-testid="alloc-free">
            {overPct ? t('invest.alloc.over100') : free < 0 ? t('invest.alloc.overValue') : <>{t('invest.alloc.free')}: <Money minor={free} decimals={0} /></>}
          </p>
        </div>
      )}
      <ul className="flex flex-col gap-2">
        {rows.map((r) => {
          const s = st[r.id]!;
          const room = side === 'goal' ? Math.max(0, 10000 - (r.takenBp ?? 0)) : 10000;
          return (
            <li key={r.id} className={cx('rounded-2xl border p-3', s.mode === 'off' ? 'border-border' : 'border-accent/40 bg-accent/5')} data-testid="alloc-row">
              <div className="flex items-center gap-2">
                <Dot color={r.color} />
                <div className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">
                    <bdi>{r.label}</bdi>
                  </span>
                  {r.sub && <span className="block truncate text-xs text-muted">{r.sub}</span>}
                </div>
                <div role="radiogroup" aria-label={r.label} className="inline-flex shrink-0 rounded-xl border border-border bg-surface-2 p-0.5">
                  {(['off', 'pct', 'amt'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      role="radio"
                      aria-checked={s.mode === m}
                      onClick={() => set(r.id, { mode: m })}
                      className={cx('min-h-9 min-w-10 rounded-lg px-2 text-sm font-medium', s.mode === m ? 'bg-surface text-text shadow-sm' : 'text-muted')}
                      data-testid={`alloc-mode-${m}`}
                    >
                      {m === 'off' ? t('invest.alloc.none') : m === 'pct' ? '%' : '₪'}
                    </button>
                  ))}
                </div>
              </div>
              {s.mode !== 'off' && (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {s.mode === 'pct' ? (
                    <>
                      <div className="relative w-24" dir="ltr">
                        <Input inputMode="decimal" dir="ltr" value={s.pct} onChange={(e) => set(r.id, { pct: e.target.value })} aria-label={t('invest.alloc.percent')} className="pe-7" data-testid="alloc-pct" />
                        <span className="pointer-events-none absolute inset-y-0 end-2 flex items-center text-sm text-muted">%</span>
                      </div>
                      {QUICK.filter((q) => q * 100 <= room).map((q) => (
                        <button key={q} type="button" onClick={() => set(r.id, { pct: String(q) })} className="min-h-9 rounded-xl border border-border px-2 text-xs" data-testid={`alloc-quick-${q}`}>
                          {q}%
                        </button>
                      ))}
                    </>
                  ) : (
                    <div className="w-36">
                      <AmountInput value={s.amt} onChange={(e) => setSt((x) => ({ ...x, [r.id]: { ...x[r.id]!, amt: e.target.value } }))} aria-label={t('invest.alloc.amount')} placeholder="0" data-testid="alloc-amt" />
                    </div>
                  )}
                  <span className="ms-auto text-sm font-semibold">
                    = <Money minor={valueOf(r)} decimals={0} />
                  </span>
                </div>
              )}
              {s.mode === 'pct' && side === 'goal' && (r.takenBp ?? 0) > 0 && (
                <p className={cx('mt-1 text-xs', bad(r) ? 'text-bad' : 'text-muted')}>{t('invest.alloc.room', { pct: pctText(room) })}</p>
              )}
            </li>
          );
        })}
      </ul>
      {side === 'goal' && allocated > 0 && (
        <p className="text-sm" data-testid="alloc-goal-total">
          {t('invest.alloc.goalTotal')}: <Money minor={allocated} decimals={0} className="font-semibold" />
        </p>
      )}
      <p className="text-xs text-muted">{t(side === 'holding' ? 'invest.alloc.helpHolding' : 'invest.alloc.helpGoal')}</p>
      <Button disabled={invalid} busy={busy} onClick={save} data-testid="alloc-save">
        {t('common.save')}
      </Button>
    </div>
  );
}
