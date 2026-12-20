/**
 * Investments (D-R38): what the investment accounts hold, what it is worth, and which part of each
 * holding is set aside for which goal. Values come from the broker's holdings file, a hand edit, or a
 * market price for holdings that have a symbol.
 */
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import {
  ChartCandlestick,
  ChevronLeft,
  ChevronRight,
  FileUp,
  Plus,
  RefreshCw,
} from "lucide-react";
import { del, patch, post, put } from "../../api";
import {
  Badge,
  Button,
  Card,
  cx,
  EmptyState,
  ErrorState,
  Field,
  Input,
  PageHeader,
  Select,
  Spinner,
} from "../../components/ui";
import { Sheet } from "../../components/Sheet";
import { Money } from "../../components/Money";
import { DateText } from "../../components/DateText";
import { AmountInput } from "../../components/AmountInput";
import { BankBadge } from "../../components/BankBadge";
import { useToast } from "../../components/Toast";
import { useApiMutation } from "../../lib/mutate";
import { useCanWrite } from "../../lib/session";
import { useParamFormatter } from "../../lib/format";
import {
  formatPercent,
  minorToInput,
  parseMoneyInput,
  type Locale,
} from "../../../shared/money";
import {
  HOLDING_KINDS,
  type HoldingKind,
} from "../../../shared/domain/holdings";
import type {
  HoldingView,
  HoldingsResponse,
} from "../../../shared/schemas/holdings";
import { AllocationEditor } from "./AllocationEditor";
import { ImportHoldings } from "./ImportHoldings";
import {
  Dot,
  goalColor,
  HOLDINGS_DEPENDENT,
  KIND_EMOJI,
  StackedBar,
  useHoldings,
} from "./shared";

type Goals = HoldingsResponse["goals"];

/** "30 % Car · ₪10,000 Trip · 50 % free" under a holding. */
function PartsLine({ h, goals }: { h: HoldingView; goals: Goals }) {
  const { t, i18n } = useTranslation();
  const loc = i18n.language as Locale;
  if (!h.parts.length)
    return <p className="text-xs text-muted">{t("invest.notSetAside")}</p>;
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
      {h.parts.map((p) => {
        const g = goals.find((x) => x.id === p.goalId);
        return (
          <span key={p.goalId} className="inline-flex items-center gap-1">
            <Dot color={goalColor(p.goalId, goals)} />
            <bdi>{g?.name}</bdi>
            <span className="text-muted">
              {p.percentBp !== null ? (
                formatPercent(p.percentBp / 10000, loc)
              ) : (
                <Money minor={p.amountMinor} decimals={0} />
              )}
            </span>
            {p.shortMinor > 0 && (
              <span className="text-warn">({t("invest.short")})</span>
            )}
          </span>
        );
      })}
      {h.freeMinor > 0 && (
        <span className="inline-flex items-center gap-1 text-muted">
          <span
            className="inline-block size-2.5 rounded-full border border-border"
            aria-hidden
          />
          {t("invest.free")} <Money minor={h.freeMinor} decimals={0} />
        </span>
      )}
    </p>
  );
}

function Change({
  now,
  prev,
  date,
}: {
  now: number;
  prev: number | null;
  date?: string | null;
}) {
  const { t, i18n } = useTranslation();
  if (prev === null || prev === now) return null;
  const d = now - prev;
  return (
    <span className={cx("text-xs", d > 0 ? "text-good" : "text-bad")}>
      <Money minor={d} decimals={0} signed />
      {prev > 0 && ` (${formatPercent(d / prev, i18n.language as Locale, 1)})`}
      {date && (
        <>
          {" "}
          {t("invest.since")} <DateText date={date} format="dayMonth" />
        </>
      )}
    </span>
  );
}

function HoldingRowCard({
  h,
  goals,
  onOpen,
}: {
  h: HoldingView;
  goals: Goals;
  onOpen: () => void;
}) {
  const { t, i18n } = useTranslation();
  const Chevron = i18n.dir() === "rtl" ? ChevronLeft : ChevronRight;
  const gain = h.costMinor !== null ? h.valueMinor - h.costMinor : null;
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="flex w-full flex-col gap-2 rounded-2xl p-3 text-start hover:bg-surface-2"
        data-testid="holding-row"
      >
        <div className="flex w-full items-start gap-3">
          <span
            className="flex size-9 shrink-0 items-center justify-center rounded-full bg-surface-2 text-lg"
            aria-hidden
          >
            {KIND_EMOJI[h.kind]}
          </span>
          <div className="min-w-0 flex-1">
            <span className="block truncate font-medium">
              <bdi>{h.name}</bdi>
            </span>
            <span className="text-xs text-muted">
              {t(`invest.kinds.${h.kind}`)}
              {h.marketSymbol && (
                <>
                  {" "}
                  · <span dir="ltr">{h.marketSymbol}</span>
                </>
              )}
            </span>
          </div>
          <div className="flex flex-col items-end">
            <Money
              minor={h.valueMinor}
              decimals={0}
              className="font-semibold"
            />
            {gain !== null && (
              <Money
                minor={gain}
                decimals={0}
                signed
                tone
                className="text-xs"
              />
            )}
          </div>
          <Chevron className="mt-2 size-4 shrink-0 text-muted" aria-hidden />
        </div>
        <StackedBar
          segments={h.parts.map((p) => ({
            key: p.goalId,
            value: p.valueMinor,
            color: goalColor(p.goalId, goals),
            label: goals.find((g) => g.id === p.goalId)?.name ?? "",
          }))}
          total={h.valueMinor}
          label={t("invest.setAside")}
          className="h-1.5"
        />
        <PartsLine h={h} goals={goals} />
      </button>
    </li>
  );
}

function HoldingForm({
  h,
  accountId,
  onDone,
}: {
  h: HoldingView | null;
  accountId: string;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(h?.name ?? "");
  const [kind, setKind] = useState<HoldingKind>(h?.kind ?? "etf");
  const [qty, setQty] = useState(h ? String(h.quantity) : "");
  const [value, setValue] = useState(h ? minorToInput(h.valueMinor) : "");
  const [cost, setCost] = useState(
    h?.costMinor !== null && h?.costMinor !== undefined
      ? minorToInput(h.costMinor)
      : "",
  );
  const [symbol, setSymbol] = useState(h?.marketSymbol ?? "");
  const [secId, setSecId] = useState("");
  const [boughtOn, setBoughtOn] = useState("");
  const vm = parseMoneyInput(value);
  const cm = cost.trim() ? parseMoneyInput(cost) : null;
  const q = qty.trim() ? Number(qty.replace(/,/g, "")) : 0;
  const ok =
    name.trim() &&
    vm !== null &&
    vm >= 0 &&
    (cost.trim() === "" || (cm !== null && cm >= 0)) &&
    Number.isFinite(q) &&
    q >= 0 &&
    (!symbol.trim() || /^[A-Za-z0-9^][A-Za-z0-9.\-=^]*$/.test(symbol.trim()));
  const body = {
    name: name.trim(),
    kind,
    quantity: q,
    ...(h && vm === h.valueMinor ? {} : { valueMinor: vm }),
    costMinor: cm,
    marketSymbol: symbol.trim() || null,
  };
  const save = useApiMutation(
    () =>
      h
        ? patch(`/api/holdings/${h.id}`, body)
        : post("/api/holdings", {
            ...body,
            accountId,
            valueMinor: vm,
            ...(secId.trim() ? { securityId: secId.trim() } : {}),
            ...(boughtOn && cm ? { boughtOn } : {}),
          }),
    {
      invalidate: HOLDINGS_DEPENDENT,
      onSuccess: onDone,
      successKey: "ledger.saved",
    },
  );
  const remove = useApiMutation(() => del(`/api/holdings/${h!.id}`), {
    invalidate: HOLDINGS_DEPENDENT,
    onSuccess: onDone,
  });
  return (
    <div className="flex flex-col gap-3">
      <Field label={t("invest.form.name")} htmlFor="h-name">
        <Input
          id="h-name"
          dir="auto"
          maxLength={80}
          value={name}
          onChange={(e) => setName(e.target.value)}
          data-testid="holding-name"
        />
      </Field>
      {!h && (
        <Field
          label={t("invest.form.securityId")}
          htmlFor="h-secid"
          hint={t("invest.form.securityIdHint")}
        >
          <Input
            id="h-secid"
            dir="ltr"
            maxLength={30}
            value={secId}
            onChange={(e) => setSecId(e.target.value)}
            data-testid="holding-secid"
          />
        </Field>
      )}
      <Field label={t("invest.form.kind")} htmlFor="h-kind">
        <Select
          id="h-kind"
          value={kind}
          onChange={(e) => setKind(e.target.value as HoldingKind)}
        >
          {HOLDING_KINDS.map((k) => (
            <option key={k} value={k}>
              {KIND_EMOJI[k]} {t(`invest.kinds.${k}`)}
            </option>
          ))}
        </Select>
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label={t("invest.form.value")} htmlFor="h-value">
          <AmountInput
            id="h-value"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="0"
            data-testid="holding-value"
          />
        </Field>
        <Field label={t("invest.form.cost")} htmlFor="h-cost">
          <AmountInput
            id="h-cost"
            value={cost}
            onChange={(e) => setCost(e.target.value)}
            placeholder="—"
          />
        </Field>
        <Field label={t("invest.form.quantity")} htmlFor="h-qty">
          <Input
            id="h-qty"
            inputMode="decimal"
            dir="ltr"
            value={qty}
            onChange={(e) => setQty(e.target.value)}
            placeholder="0"
            data-testid="holding-qty"
          />
        </Field>
        <Field label={t("invest.form.symbol")} htmlFor="h-sym">
          <Input
            id="h-sym"
            dir="ltr"
            maxLength={20}
            value={symbol}
            onChange={(e) => setSymbol(e.target.value.toUpperCase())}
            data-testid="holding-symbol"
          />
        </Field>
      </div>
      <p className="text-xs text-muted">{t("invest.form.symbolHint")}</p>
      {!h && cm !== null && cm > 0 && (
        <Field
          label={t("invest.form.boughtOn")}
          htmlFor="h-bought"
          hint={t("invest.form.boughtOnHint")}
        >
          <Input
            id="h-bought"
            type="date"
            dir="ltr"
            value={boughtOn}
            max={new Date().toISOString().slice(0, 10)}
            onChange={(e) => setBoughtOn(e.target.value)}
            data-testid="holding-bought"
          />
        </Field>
      )}
      <div className="flex justify-between gap-2">
        {h ? (
          <Button
            variant="ghost"
            className="text-bad"
            busy={remove.isPending}
            onClick={() =>
              window.confirm(t("invest.form.deleteConfirm")) &&
              remove.mutate(undefined)
            }
          >
            {t("common.delete")}
          </Button>
        ) : (
          <span />
        )}
        <Button
          disabled={!ok}
          busy={save.isPending}
          onClick={() => save.mutate(undefined)}
          data-testid="holding-save"
        >
          {t("common.save")}
        </Button>
      </div>
    </div>
  );
}

/**
 * The holding's purchases and the tax if it were sold today (D-R40). Each purchase's date can be set: the
 * inflation since then is not taxed.
 */
function Purchases({ h, canWrite }: { h: HoldingView; canWrite: boolean }) {
  const { t } = useTranslation();
  const pf = useParamFormatter();
  const setDate = useApiMutation(
    (v: { lotId: string; date: string | null }) =>
      patch(`/api/holdings/${h.id}/lots/${v.lotId}`, { date: v.date }),
    { invalidate: HOLDINGS_DEPENDENT, successKey: "ledger.saved" },
  );
  const today = new Date().toISOString().slice(0, 10);
  return (
    <section
      className="flex flex-col gap-2 rounded-xl border border-border p-3"
      data-testid="holding-purchases"
    >
      <h3 className="text-sm font-semibold">{t("invest.lots.title")}</h3>
      {h.tax ? (
        <div className="text-sm" data-testid="holding-tax">
          <p className="font-medium">
            {t("invest.lots.taxNow", pf({ amountMinor: h.tax.taxMinor }))}
          </p>
          {h.tax.inflationMinor > 0 && (
            <p className="text-xs text-muted">
              {t(
                "invest.lots.inflation",
                pf({ amountMinor: h.tax.inflationMinor }),
              )}
            </p>
          )}
          {!h.tax.shekel && (
            <p className="text-xs text-muted">{t("invest.lots.foreign")}</p>
          )}
          {h.tax.shekel && h.tax.undatedMinor > 0 && h.tax.taxMinor > 0 && (
            <p className="text-xs text-warn">
              {t(
                "invest.lots.undated",
                pf({ amountMinor: h.tax.undatedMinor }),
              )}
            </p>
          )}
        </div>
      ) : (
        <p className="text-xs text-muted">{t("invest.lots.noCost")}</p>
      )}
      {h.lots.length === 0 ? (
        h.tax && <p className="text-xs text-muted">{t("invest.lots.none")}</p>
      ) : (
        <>
          {canWrite && h.tax?.shekel && (
            <p className="text-xs text-muted">{t("invest.lots.hint")}</p>
          )}
          <ul className="divide-y divide-border">
            {h.lots.map((l) => (
              <li
                key={l.id}
                className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
                data-testid="holding-lot"
              >
                <div className="min-w-0">
                  <Money
                    minor={l.costMinor}
                    decimals={0}
                    className="font-medium"
                  />
                  {l.quantity !== null && l.quantity > 0 && (
                    <span className="text-xs text-muted">
                      {" "}
                      ·{" "}
                      {t("invest.units", {
                        count: l.quantity,
                        qty: (
                          Math.round(l.quantity * 100) / 100
                        ).toLocaleString(),
                      })}
                    </span>
                  )}
                </div>
                {canWrite ? (
                  <label className="flex items-center gap-2 text-xs text-muted">
                    {l.date ? (
                      t("invest.lots.boughtOn")
                    ) : (
                      <span className="text-warn">
                        {t("invest.lots.unknown")}
                      </span>
                    )}
                    <Input
                      type="date"
                      dir="ltr"
                      className={cx("w-auto", !l.date && "border-warn")}
                      max={today}
                      defaultValue={l.date ?? ""}
                      onBlur={(e) => {
                        const v = e.target.value || null;
                        if (v !== l.date && (!v || v <= today))
                          setDate.mutate({ lotId: l.id, date: v });
                      }}
                      data-testid="holding-lot-date"
                    />
                  </label>
                ) : l.date ? (
                  <DateText date={l.date} />
                ) : (
                  <span className="text-xs text-warn">
                    {t("invest.lots.unknown")}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

const SOURCE_KEY: Record<HoldingView["source"], string> = {
  file: "invest.source.file",
  manual: "invest.source.manual",
  market: "invest.source.market",
};

function HoldingSheetBody({
  h,
  goals,
  canWrite,
  onDone,
}: {
  h: HoldingView;
  goals: Goals;
  canWrite: boolean;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<"goals" | "details">("goals");
  const save = useApiMutation(
    (parts: { id: string; percentBp?: number; amountMinor?: number }[]) =>
      put(`/api/holdings/${h.id}/allocations`, {
        parts: parts.map(({ id, ...p }) => ({ goalId: id, ...p })),
      }),
    {
      invalidate: HOLDINGS_DEPENDENT,
      onSuccess: onDone,
      successKey: "ledger.saved",
    },
  );
  return (
    <div className="flex flex-col gap-4">
      <div>
        <Money
          minor={h.valueMinor}
          decimals={0}
          className="text-2xl font-bold"
        />
        <p className="text-xs text-muted">
          {t(SOURCE_KEY[h.source])} · <DateText date={h.asOf} />
          {h.quantity > 0 && (
            <>
              {" "}
              ·{" "}
              {t("invest.units", {
                count: h.quantity,
                qty: h.quantity.toLocaleString(),
              })}
            </>
          )}
        </p>
      </div>
      {canWrite && (
        <div
          role="tablist"
          className="inline-flex self-start rounded-xl border border-border bg-surface-2 p-1"
        >
          {(["goals", "details"] as const).map((x) => (
            <button
              key={x}
              type="button"
              role="tab"
              aria-selected={tab === x}
              onClick={() => setTab(x)}
              className={cx(
                "min-h-9 rounded-xl px-3 text-sm font-medium",
                tab === x ? "bg-surface shadow-sm" : "text-muted",
              )}
              data-testid={`holding-tab-${x}`}
            >
              {t(x === "goals" ? "invest.setAside" : "invest.details")}
            </button>
          ))}
        </div>
      )}
      {!canWrite ? (
        <>
          <PartsLine h={h} goals={goals} />
          <Purchases h={h} canWrite={false} />
        </>
      ) : tab === "details" ? (
        <>
          <Purchases h={h} canWrite={canWrite} />
          <HoldingForm h={h} accountId={h.accountId} onDone={onDone} />
        </>
      ) : goals.length === 0 ? (
        <EmptyState
          title={t("invest.noGoals")}
          action={
            <Link to="/goals" className="text-sm font-medium text-accent">
              {t("goals.add")}
            </Link>
          }
        />
      ) : (
        <AllocationEditor
          side="holding"
          totalMinor={h.valueMinor}
          busy={save.isPending}
          onSave={(p) => save.mutate(p)}
          testId="holding-alloc"
          rows={goals.map((g) => {
            const p = h.parts.find((x) => x.goalId === g.id);
            return {
              id: g.id,
              label: g.name,
              color: goalColor(g.id, goals),
              baseMinor: h.valueMinor,
              percentBp: p?.percentBp ?? null,
              amountMinor: p?.amountMinor ?? null,
            };
          })}
        />
      )}
    </div>
  );
}

export function Component() {
  const { t } = useTranslation();
  const toast = useToast();
  const canWrite = useCanWrite();
  const q = useHoldings();
  const [open, setOpen] = useState<string | null>(null);
  const [importFor, setImportFor] = useState<string | null>(null);
  const [addFor, setAddFor] = useState<string | null>(null);
  const refresh = useApiMutation(
    () => post<{ updated: number; failed: string[] }>("/api/holdings/refresh"),
    {
      invalidate: HOLDINGS_DEPENDENT,
      onSuccess: (r) =>
        toast({
          title: r.failed.length
            ? t("invest.refreshPartial", {
                updated: r.updated,
                failed: r.failed.join(", "),
              })
            : t("invest.refreshDone", { count: r.updated }),
        }),
    },
  );
  const data = q.data;
  const priced =
    data?.pricesEnabled && data.holdings.some((h) => h.marketSymbol);
  // prices once a day: when the page opens and a priced holding is older than today
  const auto = useRef(false);
  useEffect(() => {
    if (
      !auto.current &&
      canWrite &&
      priced &&
      data.holdings.some((h) => h.marketSymbol && h.asOf < data.today)
    ) {
      auto.current = true;
      refresh.mutate(undefined);
    }
  }, [canWrite, priced, data, refresh]);
  if (q.isPending) return <Spinner />;
  if (q.error)
    return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const { accounts, holdings, goals, totals } = q.data;
  const opened = holdings.find((h) => h.id === open) ?? null;
  const byGoal = goals
    .map((g) => ({
      g,
      v: holdings.reduce(
        (s, h) =>
          s +
          h.parts
            .filter((p) => p.goalId === g.id)
            .reduce((a, p) => a + p.valueMinor, 0),
        0,
      ),
    }))
    .filter((x) => x.v > 0);
  const newestDate = holdings.reduce<string | null>(
    (m, h) => (m === null || h.asOf > m ? h.asOf : m),
    null,
  );
  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={t("invest.title")}
        actions={
          canWrite &&
          priced && (
            <Button
              variant="secondary"
              busy={refresh.isPending}
              onClick={() => refresh.mutate(undefined)}
              data-testid="holdings-refresh"
            >
              <RefreshCw className="size-4" aria-hidden />
              {t("invest.refresh")}
            </Button>
          )
        }
      />
      {accounts.length === 0 ? (
        <EmptyState
          icon={<ChartCandlestick className="size-8" aria-hidden />}
          title={t("invest.noAccount")}
          body={t("invest.noAccountBody")}
          action={
            <Link
              to="/accounts"
              className="text-sm font-medium text-accent"
              data-testid="invest-add-account"
            >
              {t("accounts.add")}
            </Link>
          }
        />
      ) : (
        <>
          {holdings.length > 0 && (
            <Card data-testid="invest-total">
              <p className="text-sm text-muted">{t("invest.total")}</p>
              <div className="flex flex-wrap items-baseline gap-x-3">
                <Money
                  minor={totals.valueMinor}
                  decimals={0}
                  className="text-3xl font-bold tracking-tight"
                />
                <Change now={totals.valueMinor} prev={totals.prevValueMinor} />
              </div>
              <p className="text-xs text-muted">
                {newestDate && (
                  <>
                    {t("invest.updated")} <DateText date={newestDate} />
                  </>
                )}
                {totals.gainMinor !== null && (
                  <>
                    {" "}
                    · {t("invest.gain")}{" "}
                    <Money minor={totals.gainMinor} decimals={0} signed tone />
                  </>
                )}
              </p>
              <div className="mt-3">
                <StackedBar
                  segments={byGoal.map(({ g, v }) => ({
                    key: g.id,
                    value: v,
                    color: goalColor(g.id, goals),
                    label: g.name,
                  }))}
                  total={totals.valueMinor}
                  label={t("invest.setAside")}
                  className="h-3"
                />
              </div>
              <ul
                className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm"
                data-testid="invest-legend"
              >
                {byGoal.map(({ g, v }) => (
                  <li key={g.id} className="inline-flex items-center gap-1.5">
                    <Dot color={goalColor(g.id, goals)} />
                    <bdi>{g.name}</bdi>
                    <Money minor={v} decimals={0} className="font-semibold" />
                  </li>
                ))}
                <li className="inline-flex items-center gap-1.5 text-muted">
                  <span
                    className="inline-block size-2.5 rounded-full border border-border"
                    aria-hidden
                  />
                  {t("invest.free")}{" "}
                  <Money minor={totals.freeMinor} decimals={0} />
                </li>
              </ul>
              {byGoal.length === 0 && (
                <p className="mt-2 text-xs text-muted">
                  {t("invest.tapToSetAside")}
                </p>
              )}
            </Card>
          )}
          {accounts.map((a) => {
            const hs = holdings.filter((h) => h.accountId === a.id);
            return (
              <Card key={a.id} data-testid="invest-account">
                <div className="flex items-center gap-3">
                  <BankBadge
                    bankId={a.bankId}
                    institution={a.institution}
                    size="md"
                  />
                  <bdi className="min-w-0 flex-1 truncate font-semibold">
                    {a.name}
                  </bdi>
                  <Money
                    minor={a.valueMinor}
                    decimals={0}
                    className="font-semibold"
                  />
                </div>
                {hs.length === 0 ? (
                  <p className="mt-3 text-sm text-muted">
                    {t("invest.emptyAccount")}
                  </p>
                ) : (
                  <ul className="-mx-3 mt-2 flex flex-col">
                    {hs.map((h) => (
                      <HoldingRowCard
                        key={h.id}
                        h={h}
                        goals={goals}
                        onOpen={() => setOpen(h.id)}
                      />
                    ))}
                  </ul>
                )}
                {canWrite && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      onClick={() => setImportFor(a.id)}
                      data-testid="holdings-import"
                    >
                      <FileUp className="size-4" aria-hidden />
                      {t("invest.updateFromFile")}
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => setAddFor(a.id)}
                      data-testid="holding-add"
                    >
                      <Plus className="size-4" aria-hidden />
                      {t("invest.addByHand")}
                    </Button>
                  </div>
                )}
              </Card>
            );
          })}
          <p className="text-xs text-muted">
            {t("invest.footnote")} <Badge>{t("invest.noLogin")}</Badge>
          </p>
        </>
      )}
      <Sheet
        open={!!opened}
        onOpenChange={(o) => !o && setOpen(null)}
        title={opened?.name ?? ""}
        testId="holding-sheet"
      >
        {opened && (
          <HoldingSheetBody
            key={opened.id}
            h={opened}
            goals={goals}
            canWrite={canWrite}
            onDone={() => setOpen(null)}
          />
        )}
      </Sheet>
      <Sheet
        open={!!importFor}
        onOpenChange={(o) => !o && setImportFor(null)}
        title={t("invest.updateFromFile")}
        description={accounts.find((a) => a.id === importFor)?.name}
        testId="holdings-import-sheet"
      >
        {importFor && (
          <ImportHoldings
            accountId={importFor}
            existing={holdings}
            onDone={() => setImportFor(null)}
          />
        )}
      </Sheet>
      <Sheet
        open={!!addFor}
        onOpenChange={(o) => !o && setAddFor(null)}
        title={t("invest.addByHand")}
        testId="holding-add-sheet"
      >
        {addFor && (
          <HoldingForm
            h={null}
            accountId={addFor}
            onDone={() => setAddFor(null)}
          />
        )}
      </Sheet>
    </div>
  );
}
