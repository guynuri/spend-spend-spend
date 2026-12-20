import { expect, test, type Page } from '@playwright/test';
import { ensureAdmin, setUiLocale, signIn } from './auth';
import { expectNoHorizontalOverflow } from './helpers';

test.describe.configure({ mode: 'serial' });
test.beforeAll(async ({ browser }) => ensureAdmin(browser));

const api = (page: Page, method: string, path: string, body?: unknown) =>
  page.evaluate(
    async ([m, p, b]) => {
      const r = await fetch(p as string, { method: m as string, headers: { 'Content-Type': 'application/json', 'X-MZ': '1', Accept: 'application/json' }, body: m === 'GET' ? undefined : JSON.stringify(b ?? {}) });
      return (await r.json()) as Record<string, unknown>;
    },
    [method, path, body] as const,
  );

test('investments: holdings file → split Nasdaq between goals → a goal funded by two holdings', async ({ page }) => {
  await signIn(page, 'admin');
  await api(page, 'POST', '/api/accounts', { name: 'IBI Trade', type: 'investment' });
  await api(page, 'POST', '/api/goals', { name: 'New car', targetMinor: 120_000_00, targetDate: '2028-06-01' });
  await api(page, 'POST', '/api/goals', { name: 'Japan trip', targetMinor: 25_000_00, targetDate: '2027-09-01' });

  // the broker's holdings file, read in the browser
  await page.goto('/investments');
  const account = page.getByTestId('invest-account').filter({ hasText: 'IBI Trade' });
  await account.getByTestId('holdings-import').click();
  await page.getByTestId('holdings-file').setInputFiles('fixtures/broker/holdings.csv');
  await expect(page.getByTestId('holdings-preview')).toContainText('3');
  await page.screenshot({ path: 'e2e/screenshots/invest-import.png' });
  await page.getByTestId('holdings-confirm').click();
  await expect(page.getByTestId('holdings-import-sheet')).toBeHidden();
  await expect(account.getByTestId('holding-row')).toHaveCount(3);
  await expect(page.getByText(/^Saved:/)).toBeHidden({ timeout: 15_000 });

  // 30 % of the Nasdaq fund to the car, 20 % to the trip
  await account.getByTestId('holding-row').filter({ hasText: 'נאסד' }).click();
  const sheet = page.getByTestId('holding-sheet');
  const row = (name: string) => sheet.getByTestId('alloc-row').filter({ hasText: name });
  await row('New car').getByTestId('alloc-mode-pct').click();
  await row('New car').getByTestId('alloc-pct').fill('30');
  await row('Japan trip').getByTestId('alloc-mode-pct').click();
  await row('Japan trip').getByTestId('alloc-quick-25').click();
  await row('Japan trip').getByTestId('alloc-pct').fill('20');
  await expect(sheet.getByTestId('alloc-free')).toContainText('39,970');
  await page.screenshot({ path: 'e2e/screenshots/invest-split.png' });
  await sheet.getByTestId('alloc-save').click();
  await expect(sheet).toBeHidden();

  // the car also takes ₪5,000 of the money-market fund, from the goal's side
  await page.goto('/goals');
  const car = page.getByTestId('goal-card').filter({ hasText: 'New car' });
  await car.getByTestId('goal-fund').click();
  const fund = page.getByTestId('goal-fund-sheet');
  const mm = fund.getByTestId('alloc-row').filter({ hasText: 'כספית' });
  await mm.getByTestId('alloc-mode-amt').click();
  await mm.getByTestId('alloc-amt').fill('5000');
  await expect(fund.getByTestId('alloc-goal-total')).toContainText('28,982');
  await page.screenshot({ path: 'e2e/screenshots/invest-goal-fund.png' });
  await fund.getByTestId('alloc-save').click();
  await expect(fund).toBeHidden();
  await expect(car.getByTestId('goal-invested')).toContainText('28,982');

  // reached before tax, not after: S&P (₪11,787.60, cost ₪9,400 → tax ₪596.90) funds a ₪11,500 goal
  const laptop = (await api(page, 'POST', '/api/goals', { name: 'Laptop', targetMinor: 11_500_00 })) as { id: string };
  const holdings = (await api(page, 'GET', '/api/holdings')) as { holdings: { id: string; name: string }[] };
  const spx = holdings.holdings.find((h) => h.name.includes('S&P'))!;
  await api(page, 'PUT', `/api/holdings/${spx.id}/allocations`, { parts: [{ goalId: laptop.id, percentBp: 10000 }] });
  await page.reload();
  const lap = page.getByTestId('goal-card').filter({ hasText: 'Laptop' });
  await expect(lap).toHaveAttribute('data-status', 'completed');
  await expect(lap.getByTestId('goal-tax-marker')).toContainText(/Done before tax.*309.*short after tax/);
  await expect(lap.getByTestId('goal-contribute')).toBeVisible();

  // after tax: 25 % of each holding's gain, in the goal's share (Nasdaq 30 % → ₪1,405.53, fund ₪5,000 → ₪19.37)
  await page.getByTestId('goals-tax-mode').getByRole('radio', { name: 'After tax' }).click();
  await expect(car.getByTestId('goal-tax')).toContainText('1,425');
  await expect(car.getByTestId('goal-invested')).toContainText('27,557');
  await expect(lap).toHaveAttribute('data-status', 'no_deadline'); // not done after tax
  await expect(lap.getByTestId('goal-tax-marker')).toHaveAttribute('data-short', 'true');
  await page.getByTestId('explain-goals-open').click();
  await expect(page.getByTestId('explain-tax')).toContainText('25%');
  await page.getByTestId('explain-goals').getByRole('button', { name: 'Close' }).click();
  await expect(page.getByTestId('explain-goals')).toBeHidden();
  await expect(page.getByText('Saved', { exact: true })).toBeHidden({ timeout: 15_000 });
  await car.scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'e2e/screenshots/invest-goals-after-tax.png', fullPage: true });
  await page.reload();
  await expect(car.getByTestId('goal-tax')).toBeVisible(); // remembered on this device
  // the account's first file: purchase dates unknown, so inflation is not taken off yet
  await expect(car.getByTestId('goal-tax-nodate')).toBeVisible();
  // set when the Nasdaq fund was bought: the inflation since then is not taxed (D-R40)
  await page.goto('/investments');
  await page.getByTestId('holding-row').filter({ hasText: 'נאסד' }).click();
  await page.getByTestId('holding-tab-details').click();
  const purchases = page.getByTestId('holding-purchases');
  await expect(purchases.getByTestId('holding-tax')).toContainText('4,685');
  const twoYearsAgo = new Date(Date.now() - 730 * 86_400_000).toISOString().slice(0, 10);
  await purchases.getByTestId('holding-lot-date').fill(twoYearsAgo);
  await purchases.getByTestId('holding-lot-date').blur();
  await expect(purchases.getByTestId('holding-tax')).toContainText('Inflation since buying');
  await expect(purchases.getByTestId('holding-tax')).not.toContainText('4,685');
  await page.screenshot({ path: 'e2e/screenshots/invest-purchases.png' });
  await page.goto('/goals');
  await expect(car.getByTestId('goal-inflation')).toBeVisible();
  await expect(car.getByTestId('goal-tax')).not.toContainText('1,425');
  await page.getByTestId('goals-tax-mode').getByRole('radio', { name: 'Before tax' }).click();
  await expect(car.getByTestId('goal-tax')).toBeHidden();
  await expect(page.getByText('Saved', { exact: true })).toBeHidden({ timeout: 15_000 });
  await car.scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'e2e/screenshots/invest-goals.png', fullPage: true });

  await page.goto('/investments');
  await expect(page.getByTestId('invest-legend')).toContainText('New car');
  await expectNoHorizontalOverflow(page);
  await page.screenshot({ path: 'e2e/screenshots/invest-page.png', fullPage: true });

  await page.goto('/');
  const w = page.getByTestId('home-investments');
  await expect(w).toBeVisible();
  await w.scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'e2e/screenshots/invest-home.png' });

  await setUiLocale(page, 'he');
  await page.goto('/investments');
  await expect(page.getByTestId('invest-legend')).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await page.screenshot({ path: 'e2e/screenshots/invest-page-he.png', fullPage: true });
  await setUiLocale(page, 'en');
});
