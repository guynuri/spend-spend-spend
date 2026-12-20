import { useQuery } from '@tanstack/react-query';
import { get } from '../../api';
import { COLOR_SLOTS, slotVar } from '../../../shared/categoryLook';
import type { HoldingKind } from '../../../shared/domain/holdings';
import type { HoldingsResponse } from '../../../shared/schemas/holdings';

export const HOLDINGS_KEY = ['holdings'] as const;
/** Everything a holding or an earmark change can move. */
export const HOLDINGS_DEPENDENT = [['holdings'], ['goals'], ['dashboard'], ['health'], ['accounts'], ['review']];

export const useHoldings = () => useQuery({ queryKey: HOLDINGS_KEY, queryFn: () => get<HoldingsResponse>('/api/holdings') });

export const KIND_EMOJI: Record<HoldingKind, string> = { stock: '📈', etf: '🌐', fund: '🏦', money_market: '💧', bond: '📜', cash: '💵', other: '💼' };

/** A goal's colour: by its place in the goals list, so it is the same on every screen. */
export const goalColor = (goalId: string, goals: { id: string }[]) => {
  const i = goals.findIndex((g) => g.id === goalId);
  return slotVar(COLOR_SLOTS[(i < 0 ? 0 : i) % COLOR_SLOTS.length]!);
};

export interface Segment {
  key: string;
  value: number;
  color: string;
  label: string;
}

/** A bar split into coloured parts; the rest of `total` stays empty ("free"). */
export function StackedBar({ segments, total, label, className = 'h-2.5' }: { segments: Segment[]; total: number; label: string; className?: string }) {
  const t = total > 0 ? total : 1;
  return (
    <div className={`flex w-full overflow-hidden rounded-full bg-surface-2 ${className}`} role="img" aria-label={label}>
      {segments
        .filter((s) => s.value > 0)
        .map((s) => (
          <span key={s.key} className="h-full first:rounded-s-full" style={{ width: `${Math.min(100, (s.value / t) * 100)}%`, background: s.color }} title={s.label} />
        ))}
    </div>
  );
}

export const Dot = ({ color }: { color: string }) => <span className="inline-block size-2.5 shrink-0 rounded-full" style={{ background: color }} aria-hidden />;
