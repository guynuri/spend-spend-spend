import { expect, test, type Page } from '@playwright/test';
import { ensureAdmin, signIn } from './auth';

test.describe.configure({ mode: 'serial' });
test.beforeAll(async ({ browser }) => ensureAdmin(browser));

const eom = async (page: Page) => Number(await page.getByTestId('forecast-eom').getAttribute('data-minor'));

test('planned expense of ₪1,234 lowers the month-end figure by exactly ₪1,234', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/forecast');
  await expect(page.getByTestId('forecast-card')).toBeVisible();
  const before = await eom(page);
  const today = await page.evaluate(() => fetch('/api/me').then((r) => r.json()).then((m) => m.active.today as string));
  await page.getByTestId('planned-add').click();
  await page.getByTestId('planned-name').fill('Birthday gift');
  await page.getByTestId('planned-amount').fill('1234');
  await page.getByTestId('planned-date').fill(today);
  await page.getByTestId('planned-from').selectOption({ label: 'Main checking' });
  await page.getByTestId('planned-save').click();
  await expect(page.getByTestId('planned-list')).toContainText('Birthday gift');
  await expect.poll(() => eom(page)).toBe(before - 123400);
});

test('recurring payments are managed in one place: links between upcoming, recurring and forecast', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/upcoming');
  await page.getByTestId('upcoming-recurring').click();
  await expect(page).toHaveURL(/\/recurring$/);
  await page.getByTestId('recurring-upcoming').click();
  await expect(page).toHaveURL(/\/upcoming$/);
  await page.goto('/forecast');
  await expect(page.getByTestId('forecast-recurring')).toBeVisible();
  await page.getByTestId('forecast-manage-recurring').click();
  await expect(page).toHaveURL(/\/recurring$/);
});

test('card charge override changes the forecast; explain rows add up to the figure', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/recurring');
  await page.getByTestId('recurring-add').click();
  await page.getByTestId('recurring-name').fill('Isracard E2E');
  await page.locator('#rc-kind').selectOption('card_charge');
  await page.getByTestId('recurring-amount').fill('7000');
  await page.locator('#rc-anchor').fill('2026-01-10');
  await page.getByTestId('recurring-day').fill('28');
  await page.locator('#rc-acc').selectOption({ label: 'Main checking' });
  await page.getByTestId('recurring-save').click();
  await expect(page.getByTestId('recurring-row').filter({ hasText: 'Isracard E2E' })).toBeVisible();

  // Which occurrence comes next depends on today's date and on payments the earlier tests added
  // (one can already settle this month's charge), so compare the balance right after the edited
  // charge, not the month-end figure, which that charge may fall after.
  const next = () =>
    page.evaluate(() =>
      fetch('/api/upcoming')
        .then((r) => r.json())
        .then((u: { items: { label: string; amountMinor: number; balanceAfter: number; overridden?: boolean }[] }) => u.items.find((i) => i.label === 'Isracard E2E')!),
    );
  const before = await next();
  await page.goto('/upcoming');
  const card = page.getByTestId('upcoming-item').filter({ hasText: 'Isracard E2E' }).first();
  await card.click();
  // in agorot, so a charge with agorot compares exactly
  const newMinor = Math.abs(before.amountMinor) + 123400;
  await page.getByTestId('occurrence-amount').fill((newMinor / 100).toFixed(2));
  await page.getByTestId('occurrence-save').click();
  await expect(page.getByTestId('occurrence-sheet')).toBeHidden();
  await expect(page.getByTestId('upcoming-item').filter({ hasText: 'Isracard E2E' }).first()).toContainText(/Your amount/);
  const edited = await next();
  expect(edited.overridden).toBe(true);
  expect(edited.amountMinor).toBe(-newMinor);
  expect(edited.balanceAfter).toBe(before.balanceAfter - 123400);
  await page.goto('/forecast');
  const after = await eom(page);

  await page.getByTestId('explain-forecast-open').click();
  const sheet = page.getByTestId('explain-forecast');
  let total = 0;
  for (const id of ['row-start', 'row-income', 'row-recurring', 'row-card', 'row-planned', 'row-actuals', 'row-variable']) total += Number(await sheet.getByTestId(id).locator('[data-minor]').getAttribute('data-minor'));
  expect(total).toBe(Number(await sheet.getByTestId('row-eom').locator('[data-minor]').getAttribute('data-minor')));
  expect(total).toBe(after);
});
