/** Card accounts (D-R20): a card file goes into a credit-card account; live card tracking key in Settings. */
import { expect, test, type Page } from '@playwright/test';
import * as XLSX from 'xlsx';
import { ensureAdmin, signIn } from './auth';
import { ensureAccountNamed, expectNoHorizontalOverflow } from './helpers';

test.describe.configure({ mode: 'serial' });
test.beforeAll(async ({ browser }) => ensureAdmin(browser));

function maxFile(rows: (string | number | null)[][] = [
  ['04-10-2026', 'רמי לוי', 'מזון', '1111', 'רגילה', 245.9, '₪', 245.9, '₪', '10-11-2026', null],
  ['12-10-2026', 'ZARA ONLINE', 'אופנה', '1111', 'רגילה', 180, '₪', 180, '₪', '10-11-2026', null],
]) {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.aoa_to_sheet([
      ['כל המשתמשים (1)'],
      ['תאריך עסקה', 'שם בית העסק', 'קטגוריה', '4 ספרות אחרונות של כרטיס האשראי', 'סוג עסקה', 'סכום חיוב', 'מטבע חיוב', 'סכום עסקה מקורי', 'מטבע עסקה מקורי', 'תאריך חיוב', 'הערות'],
      ...rows,
    ]),
    'Sheet1',
  );
  return Buffer.from(XLSX.write(wb, { bookType: 'xlsx', type: 'buffer' }));
}

test('a Max file creates and fills a credit-card account', async ({ page }) => {
  await signIn(page, 'admin');
  await ensureAccountNamed(page, 'Checking');
  await page.goto('/import');
  await page.getByTestId('import-file').setInputFiles({ name: 'max.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: maxFile() });
  // no card account yet: only "create" fits (bank accounts aren't offered for a card file)
  await expect(page.getByTestId('import-ask-account')).toBeVisible();
  await expect(page.getByTestId('import-ask-select').locator('option')).toHaveCount(1);
  await page.getByTestId('import-new-name').fill('Max');
  await page.getByTestId('import-new-create').click();
  await expect(page.getByTestId('import-preview')).toBeVisible();
  await page.getByTestId('import-commit').click();
  await expect(page.getByTestId('import-done-summary')).toHaveAttribute('data-inserted', '2');
  await page.goto('/accounts');
  await expect(page.getByTestId('account-card').filter({ hasText: 'Max' })).toHaveCount(1);
});

test('live card tracking: create a key (shown once), see the setup steps, revoke it', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/settings');
  const card = page.getByTestId('live-capture');
  await expect(card).toBeVisible();
  // the address is folded under "How to set it up" until asked for
  await expect(card.getByTestId('live-url-purchase')).toBeHidden();
  await card.getByTestId('live-howto-purchase').locator('summary').click();
  await expect(card.getByTestId('live-url-purchase')).toBeVisible();
  await expect(card.getByTestId('live-url-purchase')).toContainText('/api/hook/purchase');
  await card.getByTestId('live-create').click();
  await expect(card.getByTestId('live-token')).toContainText('mz_');
  // the steps carry the new key
  await expect(card).toContainText(`Bearer ${(await card.getByTestId('live-token').textContent())!.trim()}`);
  // the key's line says what its last request came to: never used, a hand-run test, then an unreadable purchase
  const token = (await card.getByTestId('live-token').textContent())!.trim();
  await expect(card.getByTestId('live-keys')).toContainText('Not used yet');
  const send = (body: string) => page.request.post('/api/hook/purchase', { headers: { authorization: `Bearer ${token}` }, data: body });
  const test = await send('');
  expect((await test.json()).message).toContain('Connected');
  await page.reload();
  await expect(card.getByTestId('live-key-status')).toHaveAttribute('data-result', 'test');
  await expect(card.getByTestId('live-key-status')).toContainText('test run');
  expect((await send('nothing useful')).status()).toBe(400);
  await page.reload();
  await expect(card.getByTestId('live-key-status')).toHaveAttribute('data-result', 'no_amount');
  await expect(card.getByTestId('live-key-status')).toContainText('no amount');
  await expect(card.getByTestId('live-key-status')).toContainText('Received:');
  // the hand-run test before it is one tap away, not lost
  const earlier = card.getByTestId('live-key-earlier');
  await expect(earlier.locator('summary')).toHaveText('1 earlier attempt');
  await earlier.locator('summary').click();
  await expect(earlier.getByTestId('live-key-attempt')).toHaveAttribute('data-result', 'test');
  await expectNoHorizontalOverflow(page);
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'e2e/screenshots/en/state-live-capture.png' });
  await card.getByTestId('live-revoke').first().click();
  await expect(card.getByTestId('live-keys')).toBeHidden();
});

test('owner publishes the shared shortcut: one-tap install first, the manual steps behind "Didn\'t work?"', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/settings');
  const setup = page.getByTestId('live-setup-purchase');
  // no link yet: the manual steps are shown, and the owner can publish a link
  await expect(page.getByTestId('live-install-purchase')).toHaveCount(0);
  await setup.getByTestId('live-publish-purchase').locator('summary').click();
  await setup.getByTestId('live-link-input-purchase').fill('https://example.com/not-a-shortcut');
  await expect(setup.getByTestId('live-link-save-purchase')).toBeDisabled();
  const link = 'https://www.icloud.com/shortcuts/0123456789abcdef0123456789abcdef';
  await setup.getByTestId('live-link-input-purchase').fill(link);
  await setup.getByTestId('live-link-save-purchase').click();
  // now: the install button up front; the automation steps and the full manual steps are folded
  await expect(page.getByTestId('live-install-purchase')).toHaveAttribute('href', link);
  const manual = page.getByTestId('live-manual-purchase');
  await expect(manual.getByText('Get Contents of URL').first()).toBeHidden();
  await manual.locator('summary').click();
  await expect(manual.getByText('Get Contents of URL').first()).toBeVisible();
  await manual.locator('summary').click();
  await expectNoHorizontalOverflow(page);
  // the steps stay folded until asked for
  await expect(page.getByTestId('live-howto-purchase').getByText('Run Shortcut').first()).toBeHidden();
  await page.getByTestId('live-howto-purchase').locator('summary').click();
  const howTo = page.getByTestId('live-howto-purchase');
  await expect(howTo.getByText('Run Shortcut').first()).toBeVisible();
  // run it by hand once first, so iOS asks for its permissions (an automation can't); and what to do if it fails
  await expect(howTo.getByText('Always Allow').first()).toBeVisible();
  await expect(howTo.getByTestId('live-trouble')).toBeVisible();
  await expect(howTo.getByTestId('live-trouble')).toContainText('There was a problem with the automation');
  await page.getByTestId('live-quick-purchase').scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'e2e/screenshots/en/state-live-quick.png' });
  // remove it again (other specs see the default state)
  const publish = setup.getByTestId('live-publish-purchase');
  if (!(await publish.evaluate((d) => (d as HTMLDetailsElement).open))) await publish.locator('summary').click();
  await setup.getByTestId('live-link-remove-purchase').click();
  await expect(page.getByTestId('live-install-purchase')).toHaveCount(0);
});

test('the super-admin sets the shared shortcuts once; a household without its own gets the Install button', async ({ page }) => {
  await signIn(page, 'admin');
  // app-wide state: removed even if an assertion fails, so other specs never see a shared link
  const H = { 'X-MZ': '1', Origin: new URL(page.url()).origin };
  try {
    await sharedLinkFlow(page);
  } finally {
    await page.request.patch('/api/admin/settings', { headers: H, data: { shortcutPurchaseLink: null, shortcutFileLink: null } });
  }
});

async function sharedLinkFlow(page: Page) {
  await page.goto('/admin');
  const card = page.getByTestId('admin-shortcuts');
  await expect(card).toBeVisible();
  const link = 'https://www.icloud.com/shortcuts/abcdefabcdefabcdefabcdefabcdefab';
  await card.getByTestId('admin-shortcut-input-purchase').fill('https://example.com/nope');
  await expect(card.getByTestId('admin-shortcut-save-purchase')).toBeDisabled();
  await card.getByTestId('admin-shortcut-input-purchase').fill(link);
  await card.getByTestId('admin-shortcut-save-purchase').click();
  await expect(card.getByTestId('admin-shortcut-current-purchase')).toHaveText(link);
  await expectNoHorizontalOverflow(page);
  // the admin's own household has none of its own: it offers the app's, and the owner may still use their own
  await page.goto('/settings');
  await expect(page.getByTestId('live-install-purchase')).toHaveAttribute('href', link);
  await expect(page.getByTestId('live-publish-purchase').locator('summary')).toContainText('your own');
  // removing it from the Admin page
  await page.goto('/admin');
  await card.getByTestId('admin-shortcut-remove-purchase').click();
  await expect(card.getByTestId('admin-shortcut-current-purchase')).toHaveCount(0);
}

test('card bills: Home shows a bill the app can\'t fully explain; "It\'s a fee" settles it; the import page shows it after a file (D-R36)', async ({ page }) => {
  await signIn(page, 'admin');
  await ensureAccountNamed(page, 'Checking');
  const H = { 'X-MZ': '1', Origin: new URL(page.url()).origin };
  const accounts = (await (await page.request.get('/api/accounts')).json()).accounts as { id: string; name: string; type: string }[];
  const max = accounts.find((a) => a.type === 'credit_card' && a.name === 'Max')!;
  // ensureAccountNamed matches by text, so "Main checking" may be the bank account here
  const bank = accounts.find((a) => a.type === 'checking')!;
  const today = new Date().toISOString().slice(0, 10);
  const cur = today.slice(0, 7);
  const d = new Date(`${cur}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - 1);
  const prev = d.toISOString().slice(0, 7);
  const made: string[] = [];
  const add = async (accountId: string, date: string, amountMinor: number, description: string) => {
    const r = await page.request.post('/api/transactions', { headers: H, data: { date, amountMinor, direction: 'out', description, accountId } });
    expect(r.status()).toBe(201);
    made.push(((await r.json()) as { id: string }).id);
  };
  try {
    await add(max.id, `${prev}-10`, 20000, 'Cafe bill check');
    await add(bank.id, `${cur}-01`, 100000, 'מקס איט פיננסים');
    await page.goto('/');
    const bill = page.getByTestId('card-bills').getByTestId('card-bill').filter({ hasText: 'Max' });
    await expect(bill).toHaveAttribute('data-unitemized', '80000');
    await expectNoHorizontalOverflow(page);
    await page.getByTestId('card-bills').scrollIntoViewIfNeeded();
    await page.screenshot({ path: 'e2e/screenshots/en/state-card-bills.png' });
    // "It's a fee": the add sheet on the card, the missing amount filled in
    await bill.getByTestId('card-bill-fee').click();
    await expect(page.getByTestId('add-amount')).toHaveValue('800.00');
    await page.getByTestId('add-tx-save').click();
    // other specs' card charges may still be listed; this bill is settled
    await expect(bill).toBeHidden();
    const fee = ((await (await page.request.get(`/api/transactions?from=${prev}-01&to=${today}&account=${max.id}&q=${encodeURIComponent('Card fee')}`)).json()).items as { id: string }[])[0];
    expect(fee).toBeTruthy();
    made.push(fee!.id);
    // after a card file, the import page shows that card's bill
    await page.goto('/import');
    await page.getByTestId('import-file').setInputFiles({ name: 'max.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: maxFile([[`10-${prev.slice(5)}-${prev.slice(0, 4)}`, 'Cafe bill check', 'מזון', '1111', 'רגילה', 200, '₪', 200, '₪', null, null]]) });
    // the hand-added purchase is in the file: it merges, so the bill stays explained
    await page.getByTestId('import-commit').click();
    await expect(page.getByTestId('import-done')).toBeVisible();
    await expect(page.getByTestId('card-bills').getByTestId('card-bill-ok')).toBeVisible();
  } finally {
    for (const id of made) await page.request.delete(`/api/transactions/${id}`, { headers: H });
  }
});

test('a card statement PDF imports into a card account; a bank expense is marked a card bill by hand, with the bill actions right there (D-R36)', async ({ page }) => {
  await signIn(page, 'admin');
  const H = { 'X-MZ': '1', Origin: new URL(page.url()).origin };
  const accounts = (await (await page.request.get('/api/accounts')).json()).accounts as { id: string; name: string; type: string }[];
  const bank = accounts.find((a) => a.type === 'checking')!;
  const card = ((await (await page.request.post('/api/accounts', { headers: H, data: { name: 'Isracard PDF e2e', type: 'credit_card', bankId: 'isracard' } })).json()) as { id: string }).id;
  let tx: string | null = null;
  try {
    await page.goto(`/import?account=${card}`);
    await page.getByTestId('import-file').setInputFiles('fixtures/isracard/synthetic/statement.pdf');
    await expect(page.getByTestId('import-preview')).toBeVisible();
    await page.getByTestId('import-commit').click();
    await expect(page.getByTestId('import-done')).toBeVisible();
    expect(Number(await page.getByTestId('import-done-summary').getAttribute('data-inserted'))).toBeGreaterThan(0);

    // a bank expense under a name the app doesn't know
    const today = new Date().toISOString().slice(0, 10);
    const r = await page.request.post('/api/transactions', { headers: H, data: { date: `${today.slice(0, 7)}-01`, amountMinor: 999900, direction: 'out', description: 'Mystery Card Co e2e', accountId: bank.id } });
    tx = ((await r.json()) as { id: string }).id;
    await page.goto('/transactions?q=Mystery+Card+Co+e2e');
    await page.getByTestId('tx-row').filter({ hasText: 'Mystery Card Co e2e' }).click();
    await page.getByTestId('tx-mark-bill').selectOption(card);
    await expect(page.getByTestId('tx-card-account')).toHaveValue(card);
    // the bill's actions are right here; adding by hand goes on the card
    await expect(page.getByTestId('tx-bill-actions')).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await page.screenshot({ path: 'e2e/screenshots/en/state-tx-bill-actions.png' });
    await page.getByTestId('tx-bill-actions').getByTestId('card-bill-add').click();
    await expect(page.getByTestId('tx-sheet')).toBeHidden();
    await expect(page.getByTestId('add-tx')).toBeVisible();
    await expect(page.getByTestId('add-tx-import')).toHaveCount(0);
  } finally {
    if (tx) await page.request.delete(`/api/transactions/${tx}`, { headers: H });
    const imports = ((await (await page.request.get('/api/imports')).json()).imports ?? []) as { id: string; accountId: string }[];
    for (const i of imports.filter((x) => x.accountId === card)) await page.request.delete(`/api/imports/${i.id}`, { headers: H });
    await page.request.patch(`/api/accounts/${card}`, { headers: H, data: { archived: true } });
  }
});
