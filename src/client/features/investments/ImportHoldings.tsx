/** "Update from file": the broker's holdings export, read in the browser (D-R38). */
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FileUp } from 'lucide-react';
import { post } from '../../api';
import { Badge, Button, Checkbox, Field, Input } from '../../components/ui';
import { Money } from '../../components/Money';
import { useToast } from '../../components/Toast';
import { useApiMutation } from '../../lib/mutate';
import { useMe } from '../../lib/session';
import { sniffFile } from '../../../shared/import/sniff';
import type { HoldingRow } from '../../../shared/import/holdings';
import type { HoldingView } from '../../../shared/schemas/holdings';
import { HOLDINGS_DEPENDENT, KIND_EMOJI } from './shared';

async function readHoldings(file: File): Promise<HoldingRow[]> {
  const head = new Uint8Array(await file.slice(0, 4096).arrayBuffer());
  const s = sniffFile(file.name, file.size, head);
  if (!s.ok) throw new Error(s.error);
  const [{ toGrid }, { parseHoldings }] = await Promise.all([import('../../../shared/import/grid'), import('../../../shared/import/holdings')]);
  const p = parseHoldings(toGrid(s.kind, new Uint8Array(await file.arrayBuffer())));
  if (!p || !p.rows.length) throw new Error('no_holdings');
  return p.rows;
}

export function ImportHoldings({ accountId, existing, onDone }: { accountId: string; existing: HoldingView[]; onDone: () => void }) {
  const { t } = useTranslation();
  const toast = useToast();
  const today = useMe()?.active?.today ?? '';
  const input = useRef<HTMLInputElement>(null);
  const [rows, setRows] = useState<HoldingRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [asOf, setAsOf] = useState(today);
  const [removeMissing, setRemoveMissing] = useState(true);
  const mine = existing.filter((h) => h.accountId === accountId);
  const keys = new Set(rows?.map((r) => r.securityKey.toUpperCase()));
  const missing = rows ? mine.filter((h) => !keys.has(h.securityKey)) : [];
  const save = useApiMutation(() => post<{ added: number; updated: number; sold: number }>('/api/holdings/import', { accountId, asOf, removeMissing, rows: rows!.map(({ computed: _c, ...r }) => r) }), {
    invalidate: HOLDINGS_DEPENDENT,
    onSuccess: (r) => {
      toast({ title: t('invest.import.done', r) });
      onDone();
    },
  });
  const pick = async (f: File | undefined) => {
    if (!f) return;
    setError(null);
    setReading(true);
    try {
      setRows(await readHoldings(f));
    } catch (e) {
      setRows(null);
      setError((e as Error).message === 'no_holdings' ? t('invest.import.notFound') : t(`errors.${(e as Error).message}`, { defaultValue: t('errors.unrecognized_file') }));
    } finally {
      setReading(false);
    }
  };
  if (!rows)
    return (
      <div className="flex flex-col gap-3">
        <ol className="list-decimal space-y-1 ps-5 text-sm text-muted">
          <li>{t('invest.import.step1')}</li>
          <li>{t('invest.import.step2')}</li>
        </ol>
        <input ref={input} type="file" accept=".xlsx,.xls,.csv,.html,.htm,text/csv" className="hidden" onChange={(e) => void pick(e.target.files?.[0])} data-testid="holdings-file" />
        <Button busy={reading} onClick={() => input.current?.click()} data-testid="holdings-choose">
          <FileUp className="size-5" aria-hidden />
          {t('invest.import.choose')}
        </Button>
        {error && (
          <p role="alert" className="rounded-2xl bg-bad/10 p-3 text-sm text-bad" data-testid="holdings-error">
            {error}
          </p>
        )}
        <p className="text-xs text-muted">{t('invest.import.private')}</p>
      </div>
    );
  const total = rows.reduce((s, r) => s + r.valueMinor, 0);
  return (
    <div className="flex flex-col gap-3" data-testid="holdings-preview">
      <p className="text-sm">
        {t('invest.import.found', { count: rows.length })} · <Money minor={total} decimals={0} className="font-semibold" />
      </p>
      <ul className="flex max-h-72 flex-col gap-1 overflow-y-auto rounded-2xl border border-border p-2">
        {rows.map((r) => (
          <li key={r.securityKey} className="flex min-h-11 items-center gap-2 text-sm">
            <span aria-hidden>{KIND_EMOJI[r.kind]}</span>
            <bdi className="min-w-0 flex-1 truncate">{r.name}</bdi>
            {!mine.some((h) => h.securityKey === r.securityKey.toUpperCase()) && <Badge tone="accent">{t('invest.import.new')}</Badge>}
            <Money minor={r.valueMinor} decimals={0} />
          </li>
        ))}
      </ul>
      {rows.some((r) => r.computed) && <p className="text-xs text-warn">{t('invest.import.computed')}</p>}
      <Field label={t('invest.import.asOf')} htmlFor="h-asof">
        <Input id="h-asof" type="date" max={today} value={asOf} onChange={(e) => setAsOf(e.target.value)} />
      </Field>
      {missing.length > 0 && (
        <div className="rounded-2xl bg-surface-2 p-3 text-sm">
          <p className="mb-2">{t('invest.import.missing', { count: missing.length, names: missing.map((h) => h.name).join(', ') })}</p>
          <Checkbox label={t('invest.import.removeMissing')} checked={removeMissing} onChange={setRemoveMissing} testId="holdings-remove-missing" />
        </div>
      )}
      <div className="flex justify-between gap-2">
        <Button variant="ghost" onClick={() => setRows(null)}>
          {t('invest.import.other')}
        </Button>
        <Button disabled={!asOf} busy={save.isPending} onClick={() => save.mutate(undefined)} data-testid="holdings-confirm">
          {t('invest.import.confirm')}
        </Button>
      </div>
    </div>
  );
}
