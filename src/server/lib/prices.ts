/**
 * Market prices for holdings (D-R38). Only public quote data is fetched, by symbol; no broker, account or
 * credential is involved. Values are converted to shekels: TASE quotes come in agorot (ILA), other
 * currencies go through the <CUR>ILS exchange rate.
 */
import type { AppEnv } from '../env';

export interface Quote {
  symbol: string;
  /** Price of one unit in shekels. */
  priceIls: number;
  /** Price and currency as quoted (display). */
  price: number;
  currency: string;
}

export interface PriceProvider {
  id: string;
  quotes(symbols: string[]): Promise<Map<string, Quote>>;
}

const clean = (s: string) => s.trim().toUpperCase();
export const validSymbol = (s: string) => /^[A-Z0-9^][A-Z0-9.\-=^]{0,19}$/.test(clean(s));

/** Deterministic prices for tests and local e2e: 100 + a number from the symbol, in shekels. */
const mock: PriceProvider = {
  id: 'mock',
  async quotes(symbols) {
    const out = new Map<string, Quote>();
    for (const s of symbols.map(clean)) {
      if (s.startsWith('FAIL')) continue;
      const n = [...s].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) % 9000, 7);
      const p = 100 + n / 100;
      out.set(s, { symbol: s, priceIls: p, price: p, currency: 'ILS' });
    }
    return out;
  },
};

interface ChartMeta {
  currency?: string;
  regularMarketPrice?: number;
}

async function chartMeta(symbol: string): Promise<ChartMeta | null> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1d&interval=1d`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const r = await fetch(url, { headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0' }, signal: ctrl.signal });
    if (!r.ok) return null;
    const j = (await r.json()) as { chart?: { result?: { meta?: ChartMeta }[] } };
    const m = j.chart?.result?.[0]?.meta;
    return m && typeof m.regularMarketPrice === 'number' && Number.isFinite(m.regularMarketPrice) ? m : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const yahoo: PriceProvider = {
  id: 'yahoo',
  async quotes(symbols) {
    const out = new Map<string, Quote>();
    const metas = new Map<string, ChartMeta>();
    await Promise.all(
      [...new Set(symbols.map(clean))].slice(0, 40).map(async (s) => {
        const m = await chartMeta(s);
        if (m) metas.set(s, m);
      }),
    );
    const fx = new Map<string, number>([['ILS', 1]]);
    const need = [...new Set([...metas.values()].map((m) => (m.currency ?? 'ILS').toUpperCase()).filter((c) => c !== 'ILS' && c !== 'ILA'))];
    await Promise.all(
      need.map(async (c) => {
        const m = await chartMeta(`${c}ILS=X`);
        if (m?.regularMarketPrice) fx.set(c, m.regularMarketPrice);
      }),
    );
    for (const [s, m] of metas) {
      const cur = (m.currency ?? 'ILS').toUpperCase();
      const price = m.regularMarketPrice!;
      const priceIls = cur === 'ILA' ? price / 100 : fx.has(cur) ? price * fx.get(cur)! : null;
      if (priceIls === null) continue;
      out.set(s, { symbol: s, priceIls, price, currency: cur === 'ILA' ? 'ILA' : cur });
    }
    return out;
  },
};

/** null when prices are turned off. */
export function priceProvider(env: Pick<AppEnv, 'PRICE_PROVIDER'>): PriceProvider | null {
  const id = (env.PRICE_PROVIDER || 'yahoo').toLowerCase();
  if (id === 'off') return null;
  return id === 'mock' ? mock : yahoo;
}
