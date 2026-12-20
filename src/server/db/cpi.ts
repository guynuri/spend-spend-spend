/**
 * The price index table (global, public data; D-R40). Read with every goal view, refreshed by the daily
 * cron and, when it is a day old, by a holdings import or price refresh.
 */
import { chainCpi } from '../../shared/domain/inflation';
import type { MonthStr } from '../../shared/dates';
import { DAY_MS } from '../lib/crypto';
import { cpiSource } from '../lib/cpi';

export async function readCpi(db: D1Database): Promise<Map<MonthStr, number>> {
  const { results } = await db.prepare('SELECT month, idx FROM cpi_months').all<{ month: string; idx: number }>();
  return new Map(results.map((r) => [r.month, r.idx]));
}

/** Loads the index when the table is empty or `force`, or when it was last fetched over a day ago. */
export async function refreshCpi(db: D1Database, env: { CPI_PROVIDER?: string }, force = false): Promise<number> {
  const src = cpiSource(env);
  if (!src) return 0;
  if (!force) {
    const last = await db.prepare('SELECT MAX(fetched_at) AS t FROM cpi_months').first<{ t: string | null }>();
    if (last?.t && Date.now() - Date.parse(last.t) < DAY_MS) return 0;
  }
  const months = await src.months();
  if (!months) return 0;
  const rows = [...chainCpi(months)].map(([m, v]) => [m, v]);
  if (!rows.length) return 0;
  await db
    .prepare(
      `INSERT INTO cpi_months (month, idx, fetched_at)
         SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), ?2 FROM json_each(?1) WHERE true
       ON CONFLICT(month) DO UPDATE SET idx = excluded.idx, fetched_at = excluded.fetched_at`,
    )
    .bind(JSON.stringify(rows), new Date().toISOString())
    .run();
  return rows.length;
}
