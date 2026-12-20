/**
 * Broker holdings file (יתרות / תיק ניירות ערך) → holdings (D-R38). Read in the browser like a bank file;
 * nothing leaves the device but the rows the user confirms.
 *
 * Israeli brokers and bank trading sites export a table with one row per security: name, security
 * number, quantity, price, value (usually also in shekels), sometimes cost and gain. Column names vary,
 * so the header row is found by synonyms (Hebrew and English) rather than by one bank's layout.
 */
import { norm } from '../normalize';
import { guessKind, type HoldingKind } from '../domain/holdings';
import { cellText, isEmptyRow, parseAmount } from './values';
import type { Cell, Grid } from './types';

export interface HoldingRow {
  /** Stable key per account: the security number / ticker, else the normalized name. */
  securityKey: string;
  securityId: string | null;
  name: string;
  kind: HoldingKind;
  quantity: number;
  price: number | null;
  currency: string;
  valueMinor: number;
  costMinor: number | null;
  /** The value was computed as quantity × price (the file had no value column). */
  computed: boolean;
}

export interface HoldingsParse {
  rows: HoldingRow[];
  headerRow: number;
  skipped: number;
}

type Col = 'skip' | 'gain' | 'costPrice' | 'cost' | 'value' | 'price' | 'quantity' | 'id' | 'name' | 'currency';

/** First match wins, so the more specific names come first ("שער עלות" is not a price, "מספר נייר" is not a name). */
const RULES: [Col, RegExp][] = [
  ['skip', /%|אחוז|שינוי|change|weight|משקל|תאריך|date|account|חשבון/],
  ['gain', /רווח|הפסד|gain|p&l|p\/l|unrealized/],
  ['costPrice', /שער עלות|מחיר עלות|שער ממוצע|שער קניה|average|avg|cost price|unit cost/],
  ['cost', /עלות|cost/],
  ['value', /שווי|value|market val|amount|סכום/],
  ['price', /שער|מחיר|price|^last|quote/],
  ['quantity', /כמות|יחידות|quantity|qty|shares|units|position|נקוב/],
  ['id', /מספר|מס'|מס\.|מס |ני"ע מס|סימול|symbol|ticker|isin|security id|^code$|קוד/],
  ['name', /שם|נייר|security|name|description|instrument|holding/],
  ['currency', /מטבע|currency|ccy/],
];

const classify = (h: string): Col | null => {
  const n = norm(h);
  if (!n) return null;
  for (const [col, re] of RULES) if (re.test(n)) return col;
  return null;
};
const SHEKEL = /ש"ח|₪|ils|nis|שקל/;
// JS \b only knows ASCII letters, so a Hebrew word's end is a space, ':' or the end of the text
const TOTAL = /^(סה"כ|סך הכל|סך הכול|total|totals|grand total)(?=[\s:]|$)|סה"כ/;

/** "דולר", "$", "usd" → USD; unknown text → null (the server then keeps shekels). */
export function currencyOf(text: string): string | null {
  const n = norm(text);
  if (!n || SHEKEL.test(n) || n === 'ש"ח') return 'ILS';
  if (/דולר|\$|usd/.test(n)) return 'USD';
  if (/אירו|יורו|€|eur/.test(n)) return 'EUR';
  if (/ליש"ט|לירה שטרלינג|£|gbp/.test(n)) return 'GBP';
  return /^[a-z]{3}$/.test(n) ? n.toUpperCase() : null;
}

function header(grid: Grid) {
  for (let i = 0; i < Math.min(40, grid.length); i++) {
    const cols: Partial<Record<Col, number>> = {};
    const values: number[] = [];
    (grid[i] ?? []).forEach((c, j) => {
      if (typeof c !== 'string') return;
      const k = classify(c);
      if (!k || k === 'skip') return;
      if (k === 'value') values.push(j);
      else if (cols[k] === undefined) cols[k] = j;
    });
    // several value columns (in the security's currency and in shekels): prefer shekels
    if (values.length) cols.value = values.find((j) => SHEKEL.test(norm(String(grid[i]![j])))) ?? values[values.length - 1]!;
    const named = cols.name !== undefined || cols.id !== undefined;
    // a Hebrew price column ("שער") is in agorot for shekel securities, as on the Tel Aviv exchange
    const agorot = cols.price !== undefined && /שער/.test(norm(String(grid[i]![cols.price])));
    if (named && (cols.value !== undefined || (cols.quantity !== undefined && cols.price !== undefined))) return { row: i, cols, agorot };
  }
  return null;
}

const num = (c: Cell): number | null => {
  const m = parseAmount(c);
  return m === null ? null : m / 100;
};

/** null when the file has no holdings table. */
export function parseHoldings(grid: Grid): HoldingsParse | null {
  const h = header(grid);
  if (!h) return null;
  const { cols } = h;
  const at = (r: Cell[], k: Col) => (cols[k] === undefined ? null : (r[cols[k]!] ?? null));
  const rows: HoldingRow[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (let i = h.row + 1; i < grid.length; i++) {
    const r = grid[i] ?? [];
    if (isEmptyRow(r)) continue;
    const name = cellText(at(r, 'name'));
    const idText = cellText(at(r, 'id'));
    const label = name || idText;
    if (!label || TOTAL.test(norm(label)) || TOTAL.test(norm(cellText(r.find((c) => typeof c === 'string') ?? null)))) {
      skipped++;
      continue;
    }
    const quantity = num(at(r, 'quantity')) ?? 0;
    const price = num(at(r, 'price'));
    const currencyText = cellText(at(r, 'currency'));
    const currency = currencyText ? currencyOf(currencyText) : 'ILS';
    let value = parseAmount(at(r, 'value'));
    let computed = false;
    if (value === null && price !== null && quantity) {
      // without a value column: units × price, the price in agorot when the file says so
      value = Math.round(quantity * price * (h.agorot && (currency ?? 'ILS') === 'ILS' ? 1 : 100));
      computed = true;
    }
    // a negative line (overdrawn cash, a short position) is not a holding to set aside; it is skipped, not fatal
    if (value === null || value < 0 || quantity < 0) {
      skipped++;
      continue;
    }
    // only a total cost column counts; a unit cost ("שער עלות") is often in agorot, so it is not multiplied out
    const rawCost = parseAmount(at(r, 'cost'));
    const cost = rawCost !== null && rawCost >= 0 ? rawCost : null;
    const securityId = idText && idText !== name ? idText.replace(/\s+/g, '') : null;
    // the same key on every path (file, by hand): upper case
    let key = (securityId ?? norm(name)).toUpperCase();
    while (seen.has(key)) key += '+';
    seen.add(key);
    rows.push({
      securityKey: key.slice(0, 60),
      securityId: securityId?.slice(0, 30) ?? null,
      name: (name || idText).slice(0, 80),
      kind: guessKind(name),
      quantity,
      price,
      currency: currency ?? 'ILS',
      valueMinor: value,
      costMinor: cost,
      computed,
    });
  }
  return { rows, headerRow: h.row, skipped };
}
