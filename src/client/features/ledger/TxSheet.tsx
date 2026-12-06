import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Scissors, Trash2 } from 'lucide-react';
import { del, patch, post } from '../../api';
import { Sheet } from '../../components/Sheet';
import { Badge, Button, Field, Select, Textarea } from '../../components/ui';
import { CategorySelect } from '../../components/CategorySelect';
import { Money } from '../../components/Money';
import { DateText } from '../../components/DateText';
import { ConfirmSheet } from '../../components/Confirm';
import { useToast } from '../../components/Toast';
import { useApiMutation } from '../../lib/mutate';
import { LEDGER_DEPENDENT, useAccounts, useCategoryMap } from '../../lib/queries';
import { useCanWrite } from '../../lib/session';
import type { Tx } from '../../../shared/schemas/ledger';
import { SplitEditor } from './SplitEditor';
import { OwedBox } from './OwedBox';
import { TxTitle } from '../../components/TxTitle';
import { AddTxSheet, type AddPreset } from './AddTxSheet';
import { BillActions } from '../cards/CardBills';
import { cycleMonth } from '../../../shared/domain/cards';

/** The learned rule as it was before "always for this merchant" (restored on undo). */
type Previous = { categoryId: string; source: 'user' | 'learned' | 'ai' | 'seed' } | null;

export function TxSheet({ tx, onClose }: { tx: Tx | null; onClose: () => void }) {
  const { t } = useTranslation();
  const toast = useToast();
  const canWrite = useCanWrite();
  const cats = useCategoryMap();
  const accounts = useAccounts().data?.accounts ?? [];
  const [notes, setNotes] = useState('');
  const [splitting, setSplitting] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const [current, setCurrent] = useState<Tx | null>(tx);
  useEffect(() => {
    setCurrent(tx);
    setNotes(tx?.notes ?? '');
    setSplitting(false);
    setSimilar(null);
  }, [tx]);
  const [similar, setSimilar] = useState<{ count: number; txIds: string[]; categoryId: string } | null>(null);
  const undo = useApiMutation((v: { ruleId: string; txIds: string[]; previous: Previous }) => post('/api/transactions/undo-learn', v), { invalidate: [...LEDGER_DEPENDENT] });
  type PatchRes = { tx: Tx; learned: { ruleId: string; count: number; txIds: string[]; previous: Previous } | null; similar: { count: number; txIds: string[] } | null };
  // Changes only this transaction; similar uncategorized ones are offered below, never changed silently.
  const setCat = useApiMutation((v: { categoryId: string | null; learn?: boolean }) => patch<PatchRes>(`/api/transactions/${current!.id}`, v), {
    invalidate: [...LEDGER_DEPENDENT],
    onSuccess: (r) => {
      setCurrent(r.tx);
      setSimilar(r.similar && r.tx.categoryId ? { ...r.similar, categoryId: r.tx.categoryId } : null);
      const l = r.learned;
      if (l)
        toast({
          title: t('ledger.learned', { count: l.count }),
          action: { label: t('common.undo'), onClick: () => undo.mutate({ ruleId: l.ruleId, txIds: l.txIds, previous: l.previous }) },
          duration: 10000,
        });
      else toast({ title: t('ledger.saved') });
    },
  });
  const applySimilar = useApiMutation((v: { ids: string[]; categoryId: string }) => post<{ updated: number }>('/api/transactions/bulk', v), {
    invalidate: [...LEDGER_DEPENDENT],
    onSuccess: (r) => {
      setSimilar(null);
      toast({ title: t('ledger.bulkDone', { count: r.updated }), tone: 'good' });
    },
  });
  const saveNotes = useApiMutation((n: string) => patch<{ tx: Tx }>(`/api/transactions/${current!.id}`, { notes: n || null }), {
    invalidate: [['transactions']],
    successKey: 'ledger.saved',
    onSuccess: (r) => setCurrent(r.tx),
  });
  const remove = useApiMutation(() => del(`/api/transactions/${current!.id}`), { invalidate: [...LEDGER_DEPENDENT], onSuccess: onClose });
  // a bank card charge paid to a credit-card account: the account's purchases are the spending (D-R20)
  // a bank expense the app didn't recognize as a card bill (an issuer name it doesn't know) is marked by hand
  const [addPreset, setAddPreset] = useState<AddPreset | undefined>();
  const [adding, setAdding] = useState(false);
  const link = useApiMutation(
    (cardAccountId: string | null) => patch<PatchRes>(`/api/transactions/${current!.id}`, { cardAccountId, ...(current!.kind !== 'card_lump' ? { kind: 'card_lump' } : {}) }),
    {
      invalidate: [...LEDGER_DEPENDENT, ['accounts']],
      successKey: 'ledger.saved',
      onSuccess: (r) => setCurrent(r.tx),
    },
  );
  const cardAccounts = accounts.filter((a) => a.type === 'credit_card' && !a.archived);
  const tx0 = current;
  const linkedTo = tx0?.cardAccountId ? accounts.find((a) => a.id === tx0.cardAccountId) : null;
  const unitemized = tx0?.cardAccountId ? -tx0.splits.filter((x) => x.categoryId && cats.get(x.categoryId)?.systemKey === 'card_unsplit').reduce((a, x) => a + x.amountMinor, 0) : 0;
  const account = accounts.find((a) => a.id === tx0?.accountId);
  const canMarkBill = !!tx0 && tx0.kind !== 'card_lump' && tx0.amountMinor < 0 && account?.type !== 'credit_card' && cardAccounts.length > 0 && canWrite;
  const sourceKey = tx0?.categorySource === 'rule' ? 'ledger.byRule' : tx0?.categorySource === 'ai' ? 'ledger.byAi' : tx0?.categorySource === 'user' ? 'ledger.byYou' : null;
  return (
    <>
      <Sheet open={!!tx} onOpenChange={(o) => !o && onClose()} title={splitting ? t('split.title') : t('ledger.details')} testId="tx-sheet">
        {tx0 && !splitting && (
          <div className="flex flex-col gap-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="break-words text-lg font-semibold">
                  <TxTitle tx={tx0} />
                </p>
                <p className="text-sm text-muted">
                  <DateText date={tx0.date} format="long" /> · <span dir="auto">{account?.name}</span>
                </p>
                <div className="mt-1 flex flex-wrap gap-1">
                  {tx0.kind === 'card_lump' && <Badge tone="accent">{t('ledger.cardLump')}</Badge>}
                  {tx0.source === 'manual' && <Badge>{t('ledger.manual')}</Badge>}
                  {tx0.hasSplits && !tx0.cardAccountId && <Badge tone="accent">{t('ledger.splitBadge')}</Badge>}
                  {tx0.captured && <Badge>{t('ledger.captured')}</Badge>}
                </div>
              </div>
              <Money minor={tx0.amountMinor} className="text-xl font-bold" tone signed />
            </div>
            {tx0.kind === 'card_lump' && (cardAccounts.length > 0 || linkedTo) && (
              <div className="flex flex-col gap-2 rounded-xl bg-surface-2 p-3 text-sm" data-testid="tx-card-link">
                <Field label={t('ledger.cardBill.label')} htmlFor="tx-card-acc" hint={t(tx0.cardAccountId ? 'ledger.cardBill.linkedHint' : 'ledger.cardBill.unlinkedHint')}>
                  <Select id="tx-card-acc" value={tx0.cardAccountId ?? ''} disabled={!canWrite || link.isPending} onChange={(e) => link.mutate(e.target.value || null)} data-testid="tx-card-account">
                    <option value="">{t('ledger.cardBill.none')}</option>
                    {cardAccounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                {tx0.cardAccountId && unitemized > 0 && (
                  <p className="text-warn" data-testid="tx-unitemized">
                    {t('ledger.cardBill.unitemized')} <Money minor={unitemized} decimals={0} />
                  </p>
                )}
                {tx0.cardAccountId && unitemized === 0 && <p className="text-good">{t('ledger.cardBill.covered', { account: linkedTo?.name ?? '' })}</p>}
                {/* the bill's quick actions, right here (D-R36) */}
                {linkedTo && unitemized > 0 && canWrite && (
                  <div className="flex flex-wrap gap-2" data-testid="tx-bill-actions">
                    <BillActions
                      accountId={linkedTo.id}
                      cycle={cycleMonth(tx0.date)}
                      unitemizedMinor={unitemized}
                      primaryImport
                      onAdd={(p) => {
                        setAddPreset(p);
                        onClose();
                        setAdding(true);
                      }}
                    />
                  </div>
                )}
              </div>
            )}
            {canMarkBill && (
              <Field label={t('ledger.cardBill.markLabel')} htmlFor="tx-mark-bill" hint={t('ledger.cardBill.markHint')}>
                <Select id="tx-mark-bill" value="" disabled={link.isPending} onChange={(e) => e.target.value && link.mutate(e.target.value)} data-testid="tx-mark-bill">
                  <option value="">{t('ledger.cardBill.markNone')}</option>
                  {cardAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            {!tx0.hasSplits && (
              <Field label={t('ledger.category')} htmlFor="tx-cat" hint={sourceKey ? t(sourceKey) : undefined}>
                <CategorySelect id="tx-cat" data-testid="tx-category" value={tx0.categoryId} disabled={!canWrite || setCat.isPending} onChange={(v) => setCat.mutate({ categoryId: v })} />
              </Field>
            )}
            {similar && !tx0.hasSplits && (
              <div className="flex flex-col gap-2 rounded-xl bg-accent/5 p-3 text-sm" data-testid="tx-similar">
                <p>{t('ledger.similarPrompt', { count: similar.count })}</p>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" busy={applySimilar.isPending} onClick={() => applySimilar.mutate({ ids: similar.txIds, categoryId: similar.categoryId })} data-testid="tx-similar-apply">
                    {t('ledger.similarApply', { count: similar.count })}
                  </Button>
                  <Button size="sm" variant="secondary" busy={setCat.isPending} onClick={() => setCat.mutate({ categoryId: similar.categoryId, learn: true })} data-testid="tx-similar-always">
                    {t('ledger.similarAlways')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setSimilar(null)}>
                    {t('ledger.similarNo')}
                  </Button>
                </div>
              </div>
            )}
            {tx0.hasSplits && !tx0.cardAccountId && (
              <ul className="divide-y divide-border rounded-xl border border-border" data-testid="tx-split-lines">
                {tx0.splits.map((s, i) => (
                  <li key={s.id ?? i} className="flex justify-between gap-2 px-3 py-2 text-sm">
                    <span className="min-w-0 truncate">
                      {s.categoryId ? cats.get(s.categoryId)?.name : t('ledger.uncategorized')}
                      {s.note && <bdi className="text-muted"> · {s.note}</bdi>}
                    </span>
                    <Money minor={s.amountMinor} tone />
                  </li>
                ))}
              </ul>
            )}
            {canWrite && !tx0.cardAccountId && <OwedBox key={tx0.id} tx={tx0} onSaved={setCurrent} />}
            {canWrite && !tx0.cardAccountId && (
              <Button variant="secondary" onClick={() => setSplitting(true)} data-testid="tx-split">
                <Scissors className="size-4" aria-hidden />
                {t('ledger.split')}
              </Button>
            )}
            <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-sm">
              {tx0.reference && (
                <>
                  <dt className="text-muted">{t('ledger.reference')}</dt>
                  <dd dir="ltr" className="text-end">
                    {tx0.reference}
                  </dd>
                </>
              )}
              {tx0.operationType && (
                <>
                  <dt className="text-muted">{t('ledger.operationType')}</dt>
                  <dd dir="auto" className="text-end">
                    {tx0.operationType}
                  </dd>
                </>
              )}
              {tx0.valueDate && tx0.valueDate !== tx0.date && (
                <>
                  <dt className="text-muted">{t('ledger.valueDate')}</dt>
                  <dd className="text-end">
                    <DateText date={tx0.valueDate} />
                  </dd>
                </>
              )}
              {tx0.balanceAfterMinor !== null && (
                <>
                  <dt className="text-muted">{t('ledger.balanceAfter')}</dt>
                  <dd className="text-end">
                    <Money minor={tx0.balanceAfterMinor} />
                  </dd>
                </>
              )}
            </dl>
            <Field label={t('ledger.notes')} htmlFor="tx-notes">
              <Textarea id="tx-notes" dir="auto" maxLength={500} value={notes} disabled={!canWrite} onChange={(e) => setNotes(e.target.value)} />
            </Field>
            {canWrite && (
              <div className="flex flex-wrap justify-between gap-2">
                <Button variant="ghost" className="text-bad" onClick={() => setConfirmDel(true)}>
                  <Trash2 className="size-4" aria-hidden />
                  {t('common.delete')}
                </Button>
                <Button variant="secondary" disabled={notes === (tx0.notes ?? '')} busy={saveNotes.isPending} onClick={() => saveNotes.mutate(notes)}>
                  {t('ledger.notesSave')}
                </Button>
              </div>
            )}
          </div>
        )}
        {tx0 && splitting && (
          <SplitEditor
            tx={tx0}
            onDone={() => {
              setSplitting(false);
              onClose();
            }}
          />
        )}
        <ConfirmSheet
          open={confirmDel}
          onOpenChange={setConfirmDel}
          title={t('ledger.deleteConfirm')}
          confirmLabel={t('common.delete')}
          onConfirm={() => remove.mutateAsync(undefined).then(() => undefined)}
        />
      </Sheet>
      {/* opened from a card bill's actions after this sheet closes */}
      <AddTxSheet open={adding} onOpenChange={setAdding} preset={addPreset} />
    </>
  );
}
