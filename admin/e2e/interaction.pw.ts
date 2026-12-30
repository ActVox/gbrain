import type { Locator, Page } from '@playwright/test';
import { test, expect } from './fixtures';

// ActVox fork. Protects what a person does with the dialogs, the lists and the
// texts: Escape and Tab, the place of the focus, the scroll position, a question
// that must be in view, the meaning of a result, and texts that are never cut.
// The review of 2026-12-30 found each of these faults in the page.

const row = (id: number, more: Record<string, unknown> = {}) => ({ id, token_name: `client-${id % 3}`, agent_name: id % 3 ? 'claude-ai-konstantin-20261214' : 'gbrain-team-claude-code-konstantin-macmini-20261113',
  operation: 'search', latency_ms: 20, status: 'success', params: { query: 'what did we decide about the Instagram pins in December 2026 and about the captions' }, error_message: null, created_at: new Date(Date.now() - id * 60_000).toISOString(), ...more });
const client = (id: number, name: string, more: Record<string, unknown> = {}) => ({ id: `c${id}`, name, auth_type: 'oauth', grant_types: ['authorization_code'], scope: 'read write', source_id: 'default', federated_read: ['default'],
  created_at: '2026-12-30T10:00:00Z', last_used_at: null, total_requests: 0, requests_today: 0, token_ttl: null, status: 'active', connection: 'never', sign_in_ends_at: null, ...more });
const phone = { width: 390, height: 844 };
const inDialog = (page: Page) => page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'));
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** Safari gives a button the focus only from the keyboard, not from a click. */
async function press(control: Locator) { await control.focus(); await control.press('Enter'); }
async function open(page: Page, url: string, target: string) { await page.goto(`${url}/admin/#${target}`); await page.reload(); }
async function requestLog(page: Page, rows: unknown[] = Array.from({ length: 50 }, (_, id) => row(id))) {
  await page.route('**/admin/api/requests?*', route => route.fulfill({ json: { rows, total: 150, page: Number(new URL(route.request().url()).searchParams.get('page')), pages: 3 } }));
}

test('Escape in an open list closes only the list, and Tab leaves the list at its button', async ({ page, brain }) => {
  await page.goto(await brain.loginLink());
  await open(page, brain.url, 'agents');
  await page.getByRole('button', { name: '+ OAuth Client', exact: true }).click();
  const dialog = page.getByRole('dialog'); const name = dialog.getByLabel('Client name', { exact: true });
  await name.fill('typed-name');
  const profile = dialog.getByLabel('Permission profile', { exact: true });
  await profile.click();
  await expect(page.getByRole('listbox')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await expect(name).toHaveValue('typed-name');
  await expect(profile).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('listbox')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  expect(await inDialog(page)).toBe(true);
  await expect(name).not.toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('the focus stays in a dialog after a request, and goes back to the control that opened it', async ({ page, brain }) => {
  await page.setViewportSize(phone);
  await page.goto(await brain.loginLink());
  await open(page, brain.url, 'agents');
  const add = page.getByRole('button', { name: 'Add a client', exact: true });
  await press(add);
  await press(page.getByRole('button', { name: /^OAuth client/ }));
  await page.getByLabel('Client name', { exact: true }).fill('focus-example');
  const preview = page.getByRole('button', { name: 'Preview permissions', exact: true });
  await expect(preview).toBeEnabled();
  await press(preview);
  await expect(page.getByRole('button', { name: 'Register with reviewed permissions', exact: true })).toBeFocused();
  for (let i = 0; i < 40; i++) { await page.keyboard.press('Tab'); expect(await inDialog(page)).toBe(true); }
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(add, 'the first sheet is gone, so its own opener gets the focus').toBeFocused();

  await press(page.getByRole('button', { name: 'More', exact: true }));
  await press(page.getByRole('button', { name: 'Sign out everywhere', exact: true }));
  await press(page.getByRole('button', { name: 'Cancel', exact: true }));
  await expect(page.getByRole('button', { name: 'More', exact: true })).toBeFocused();
});

test('a passkey step that ends without a result: focus, texts and the mark of the field', async ({ page, brain }) => {
  await page.setViewportSize(phone);
  await page.goto(await brain.loginLink());
  const passkeys = [{ id: 'a', name: 'Mac', created_at: '2026-12-01T10:00:00Z', last_used_at: null, synced: true }];
  await page.route('**/admin/api/passkeys', route => route.fulfill({ json: { passkeys, can_add: true, supported: true } }));
  await page.route('**/admin/api/passkeys/options', route => route.fulfill({ status: 403, json: { error: 'origin_rejected', code: 'origin_rejected', message: 'Open the dashboard at its public address and try again.' } }));
  await page.route('**/admin/api/passkeys/rename', async route => { await new Promise(resolve => setTimeout(resolve, 600)); await route.fulfill({ json: { ...passkeys[0], name: 'Desk' } }); });
  await page.route('**/admin/api/passkeys/remove', route => { passkeys.length = 0; return route.fulfill({ json: { id: 'a', removed: true } }); });
  await open(page, brain.url, 'sign-in');
  const add = page.getByRole('button', { name: 'Add passkey', exact: true });
  await press(add);
  const name = page.getByLabel('Name', { exact: true });
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveText('Open the dashboard at its public address and try again.');
  await expect(name, 'the name is correct').toHaveAttribute('aria-invalid', 'false');
  expect(await inDialog(page)).toBe(true);
  await name.fill(' ');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(name).toHaveAttribute('aria-invalid', 'true');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(add).toBeFocused();

  await page.getByRole('button', { name: 'Rename Mac', exact: true }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Saving…', exact: true })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await press(page.getByRole('button', { name: 'Remove Mac', exact: true }));
  await press(page.getByRole('button', { name: 'Remove passkey', exact: true }));
  await expect(page.getByText('No passkey yet.', { exact: true })).toBeVisible();
  await expect(page.locator('#main-content'), 'the row is gone, so the page takes the focus').toBeFocused();
});

for (const width of [320, 390]) test(`the question before a client is deleted is in view at ${width} px`, async ({ page, brain }) => {
  await page.setViewportSize({ width, height: 844 });
  await page.goto(await brain.loginLink());
  await page.request.post(`${brain.url}/admin/api/register-client`, { data: { name: `question-${width}`, profile: 'memory-reader', sourceId: 'default', federatedRead: ['default'], grantTypes: ['client_credentials'], tokenEndpointAuthMethod: 'client_secret_post', redirectUris: [] } });
  await open(page, brain.url, 'agents');
  await page.getByRole('button', { name: new RegExp(`^question-${width}`) }).click();
  const remove = page.getByRole('button', { name: 'Delete client', exact: true });
  await expect(remove).toBeVisible();
  await page.locator('.dialog-body').evaluate(body => body.scrollTo(0, body.scrollHeight));
  await remove.click();
  const question = page.getByRole('group', { name: `Delete client: question-${width}`, exact: true });
  await expect(question).toBeInViewport({ ratio: 1 });
  await expect(question).toBeFocused();
  await expect(page.getByRole('button', { name: 'Confirm delete client', exact: true })).toBeInViewport({ ratio: 1 });
  await question.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(remove).toBeVisible();
  expect(await inDialog(page)).toBe(true);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('Next and a change of page start at the top', async ({ page, brain }) => {
  await page.setViewportSize(phone);
  await page.goto(await brain.loginLink());
  await requestLog(page);
  await open(page, brain.url, 'log');
  const next = page.getByRole('button', { name: 'Next', exact: true });
  await next.click();
  await expect(page.getByText(/^Page 2 of 3/)).toBeAttached();
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
  await expect(page.getByRole('group', { name: 'Requests, page 2', exact: true })).toBeFocused();
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  await page.getByRole('link', { name: 'Agents', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Agents', exact: true })).toBeAttached();
  expect(await page.evaluate(() => scrollY)).toBe(0);
});

test('on a phone the tab bar leaves while a person types, nothing changes its size, and no row shows above the capsule', async ({ browser, brain }) => {
  const context = await browser.newContext({ viewport: phone, hasTouch: true, isMobile: browser.browserType().name() !== 'firefox' });
  const page = await context.newPage();
  await page.goto(await brain.loginLink());
  await open(page, brain.url, 'dashboard');
  const field = page.getByPlaceholder('Agent or operation'); const bar = page.getByRole('navigation', { name: 'Pages' });
  const size = () => field.evaluate(e => { const r = e.getBoundingClientRect(); return [r.left, r.width, r.height, visualViewport!.scale, document.documentElement.scrollWidth]; });
  await expect(bar).toBeVisible(); const before = await size();
  await field.tap(); await field.pressSequentially('search');
  await expect(bar).toBeHidden(); expect(await size()).toEqual(before);
  await field.blur();
  await expect(bar).toBeVisible(); expect(await size()).toEqual(before);
  const strip = await page.locator('.app').evaluate(e => { const s = getComputedStyle(e, '::before'); const head = document.querySelector('.phone-head')!.getBoundingClientRect(); return { end: parseFloat(s.top) + parseFloat(s.height), top: head.top, bottom: head.bottom }; });
  expect(strip.end).toBeGreaterThan(strip.top); expect(strip.end).toBeLessThan(strip.bottom);
  await context.close();
});

test('a write that waits is not an error, and the log can find waiting and denied requests', async ({ page, brain }) => {
  await page.goto(await brain.loginLink());
  await requestLog(page, [row(1, { operation: 'put_page', status: 'accepted_pending' }), row(2, { status: 'denied_after_list' })]);
  await page.route('**/admin/events', route => route.fulfill({ contentType: 'text/event-stream', body: 'retry: 60000\n' + ['accepted_pending', 'denied_after_list'].map((status, index) => `data: ${JSON.stringify({ agent: 'a', operation: `event-${index}`, scopes: 'read', latency_ms: 1, status, timestamp: new Date().toISOString() })}\n\n`).join('') }));
  await open(page, brain.url, 'log');
  await expect(page.locator('.state-waiting')).toHaveText('Waiting');
  await expect(page.locator('.state-error')).toHaveText('Denied');
  await page.getByRole('button', { name: 'put_page', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('The server accepted this write.');
  await expect(page.getByRole('dialog')).not.toContainText('does not identify the cause');
  await page.keyboard.press('Escape');
  for (const [label, status] of [['Waiting', 'accepted_pending'], ['Denied', 'denied_after_list']]) {
    const request = page.waitForRequest(sent => sent.url().includes(`status=${status}`));
    await page.getByLabel('Filter by result', { exact: true }).click();
    await page.getByRole('option', { name: label, exact: true }).click();
    await request;
  }
  await open(page, brain.url, 'dashboard');
  await expect(page.getByRole('cell', { name: 'event-0', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Errors', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'event-1', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'event-0', exact: true })).toHaveCount(0);
});

test('a chosen value and a request text are never cut in a word', async ({ page, brain }) => {
  await page.setViewportSize(phone);
  await page.goto(await brain.loginLink());
  await requestLog(page);
  await open(page, brain.url, 'log');
  const cut = () => page.locator('.gb-select-value').evaluateAll(values => values.filter(value => value.scrollWidth > value.clientWidth + 1 || getComputedStyle(value).textOverflow === 'ellipsis').length);
  await page.getByLabel('Filter by agent', { exact: true }).click();
  await page.getByRole('option', { name: /^gbrain-team/ }).click();
  await page.getByLabel('Filter by result', { exact: true }).click();
  await page.getByRole('option', { name: 'Success with warnings', exact: true }).click();
  expect(await cut()).toBe(0);
  expect(await sideways(page)).toBe(0);
  await page.setViewportSize({ width: 1440, height: 900 });
  const text = (await page.locator('.request-text').first().innerText()).replace(/\s…$/, '');
  expect(`"${row(0).params.query}" `.startsWith(`${text} `), text).toBe(true);
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await open(page, brain.url, 'agents');
    await page.getByRole('button', { name: 'Add a client', exact: true }).click();
    await page.getByRole('button', { name: /^OAuth client/ }).click();
    await page.getByLabel('Connection type', { exact: true }).click();
    await page.locator('[data-value="confidential-pkce"]').click();
    expect(await cut(), `register at ${width}`).toBe(0);
  }
});

test('a client name of one long word wraps, and a client that never connected shows its date', async ({ page, brain }) => {
  await page.goto(await brain.loginLink());
  await page.route('**/admin/api/agents', route => route.fulfill({ json: [client(1, 'Claude'), client(2, 'Claude', { created_at: '2026-11-02T10:00:00Z' }), client(3, 'W'.repeat(82))] }));
  await requestLog(page, [row(1, { agent_name: 'W'.repeat(82) })]);
  for (const width of [390, 1001, 1024, 1440]) for (const target of ['agents', 'log']) {
    await page.setViewportSize({ width, height: 900 });
    await open(page, brain.url, target);
    await expect(page.getByText('W'.repeat(82), { exact: true })).toBeVisible();
    expect(await sideways(page), `${target} at ${width}`).toBe(0);
  }
  await open(page, brain.url, 'agents');
  await expect(page.getByRole('row').nth(1)).toContainText('Registered 30 December');
  await page.setViewportSize(phone);
  await expect(page.getByRole('listitem').filter({ hasText: 'Registered 2 November' })).toContainText('Never connected');
});

test('the sign-in command is shown whole while a client waits', async ({ page, brain }) => {
  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`${brain.url}/admin/?oauth_request=${'a'.repeat(64)}`);
    await page.getByText('Someone else runs the brain host', { exact: true }).click();
    for (const label of ['Owner sign-in command', 'Prompt for the host administrator']) {
      const text = page.getByLabel(label, { exact: true }).locator('pre');
      await expect(text).toBeVisible();
      expect(await text.evaluate(element => [element.scrollHeight - element.clientHeight, element.scrollWidth - element.clientWidth]), `${label} at ${width}`).toEqual([0, 0]);
    }
  }
});

test('the border of a field and of an empty checkbox has a contrast of 3 to 1 or more', async ({ page, brain }) => {
  await page.goto(await brain.loginLink());
  for (const theme of ['light', 'dark']) {
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    const ratios = await page.evaluate(() => {
      const light = (color: string) => { const [r, g, b] = color.match(/[\d.]+/g)!.slice(0, 3).map(part => { const c = Number(part) / 255; return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4; }); return .2126 * r + .7152 * g + .0722 * b; };
      return ['checkbox', 'text'].map(type => {
        const field = document.createElement('input'); field.type = type; document.getElementById('main-content')!.append(field);
        const [a, b] = [getComputedStyle(field).borderTopColor, getComputedStyle(document.body).backgroundColor].map(light); field.remove();
        return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
      });
    });
    for (const ratio of ratios) expect(ratio, theme).toBeGreaterThanOrEqual(3);
  }
});

test('Calibration can load again after an error', async ({ page, brain }) => {
  await page.goto(await brain.loginLink());
  let failing = true;
  await page.route('**/admin/api/calibration/profile*', route => failing ? route.fulfill({ status: 503, json: { error: 'service_unavailable' } }) : route.fulfill({ json: null }));
  await open(page, brain.url, 'calibration');
  await expect(page.getByRole('alert')).toContainText('Could not load the calibration profile.');
  failing = false;
  await page.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(page.getByText(/^No calibration profile yet/)).toBeVisible();
});
