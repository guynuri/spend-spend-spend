/**
 * The consumer price index from the Central Bureau of Statistics (D-R40): public data, no key. Series
 * 120010 (general CPI), every month since 2000 in one request.
 */
import type { CbsMonth } from '../../shared/domain/inflation';

const URL = 'https://api.cbs.gov.il/index/data/price?id=120010&format=json&download=false&startPeriod=01-2000&PageSize=1000';

export interface CpiSource {
  id: string;
  months(): Promise<CbsMonth[] | null>;
}

const cbs: CpiSource = {
  id: 'cbs',
  async months() {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10_000);
    try {
      const r = await fetch(URL, { headers: { accept: 'application/json' }, signal: ctrl.signal });
      if (!r.ok) return null;
      const j = (await r.json()) as { month?: { date?: CbsMonth[] }[] };
      const d = j.month?.[0]?.date;
      return Array.isArray(d) && d.length ? d.filter((m) => Number.isInteger(m.year) && Number.isInteger(m.month) && typeof m.currBase?.value === 'number') : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  },
};

/** For tests and local e2e: 0.25 % a month from January 2015, one base. */
const mock: CpiSource = {
  id: 'mock',
  async months() {
    const out: CbsMonth[] = [];
    let v = 100;
    for (let y = 2015; y <= 2030; y++)
      for (let m = 1; m <= 12; m++) {
        out.push({ year: y, month: m, percent: 0.25, currBase: { baseDesc: 'mock', value: Math.round(v * 1e6) / 1e6 } });
        v *= 1.0025;
      }
    return out;
  },
};

/** CPI_PROVIDER: 'cbs' (default), 'mock', or 'off' (no inflation adjustment). */
export function cpiSource(env: { CPI_PROVIDER?: string }): CpiSource | null {
  if (env.CPI_PROVIDER === 'off') return null;
  return env.CPI_PROVIDER === 'mock' ? mock : cbs;
}
