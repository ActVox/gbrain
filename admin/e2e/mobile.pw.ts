import type { Page } from '@playwright/test';
import { createHash, randomBytes } from 'node:crypto';
import { test, expect } from './fixtures';

// ActVox fork. Protects the phone layout of every admin page, sheet and of the
// approval page: no sideways page scroll, no element past the edge, controls of
// 44 px, and fields of 16 px (iOS zooms into a smaller one). The data has the
// longest names, IDs and error texts that production has shown.

const LONG = 'gbrain-team-claude-code-konstantin-macmini-20261113';
const client = (id: number, connection: string, more: Record<string, unknown> = {}) => ({
  id: `gbrain_cl_${'ea891e0eb254d103e0abe6da2885cd499162f7cec9c188be6b79d4b567e7'}${id}`, name: `${connection}-${LONG}`, auth_type: 'oauth',
  grant_types: ['authorization_code', 'refresh_token'], scope: 'read write admin sources_admin users_admin', source_id: 'default', federated_read: ['default'],
  created_at: '2026-12-01T10:00:00Z', last_used_at: null, total_requests: 0, requests_today: 0, token_ttl: null,
  status: connection === 'revoked' ? 'revoked' : 'active', connection, sign_in_ends_at: null, ...more,
});
const clients = [
  client(1, 'connected', { last_used_at: new Date().toISOString(), requests_today: 12000, total_requests: 987654, sign_in_ends_at: new Date(Date.now() + 2 * 86_400_000).toISOString() }),
  client(2, 'never'), client(3, 'signed_out', { last_used_at: '2026-11-01T10:00:00Z', total_requests: 9 }),
  client(4, 'idle', { grant_types: ['client_credentials'], last_used_at: '2026-10-01T10:00:00Z', total_requests: 4 }), client(5, 'revoked'),
];
const longError = 'embedding request failed: HTTP 429 https://api.example.com/v1/models/embed?model=example-1&dimensions=1280&trace=0123456789abcdef0123456789abcdef';
const requests = { rows: [0, 1, 2].map(id => ({ id, token_name: clients[0].id, agent_name: clients[0].name, operation: 'extract_atoms_from_conversation_with_a_long_name', latency_ms: 125_000,
  status: id ? 'error' : 'success_with_warnings', params: { query: 'what did we decide', page: 'wiki/' + 'deep-folder/'.repeat(12) }, error_message: id ? longError : null, created_at: new Date().toISOString() })),
  total: 3, page: 1, pages: 1, retention_days: 90, pruned_before: '2026-09-01T00:00:00Z' };
const jobs = { ts_ms: Date.now(), by_type: [{ name: 'extract_atoms_from_conversation_with_a_long_name', total: 12345, completed: 12000, failed: 300, dead: 45 }], queue_health: { waiting: 12345, active: 12, stalled: 3 },
  lease_pressure_1h: 1234, top_errors: [{ cluster: longError, count: 1234 }], budget_owners: [{ owner_id: 41, remaining_cents: 123456, total_spent_cents: 654321 }] };
const profile = { holder: 'self', source_id: 'default', generated_at: new Date().toISOString(), published: true, total_resolved: 1234, brier: 0.19, accuracy: 0.71, partial_rate: 0.1, grade_completion: 0.8,
  pattern_statements: ['You are right about people more often than about dates, and the longest delays are in plans that depend on another company.'], active_bias_tags: ['over-confident-timing'], voice_gate_passed: true, voice_gate_attempts: 1 };
const passkeys = { passkeys: [{ id: 'a', name: 'The Mac with a long name in the office on the second floor', created_at: '2026-12-01T10:00:00Z', last_used_at: null, synced: true }], can_add: true, supported: true };

async function sampleData(page: Page) {
  const json = (body: unknown) => (route: import('@playwright/test').Route) => route.fulfill({ json: body });
  await page.route('**/admin/api/agents', json(clients));
  await page.route('**/admin/api/requests?*', json(requests));
  await page.route('**/admin/api/jobs/watch', json(jobs));
  await page.route('**/admin/api/calibration/profile', json(profile));
  await page.route('**/admin/api/passkeys', json(passkeys));
  await page.route('**/admin/events', route => route.fulfill({ contentType: 'text/event-stream',
    body: `retry: 60000\ndata: ${JSON.stringify({ agent: clients[0].name, operation: requests.rows[0].operation, scopes: 'read,write', latency_ms: 20, status: 'denied_after_list', timestamp: new Date().toISOString() })}\n\n` }));
}

/** Every way that a screen can break on a phone, measured in the page. An empty object means that it is clean. */
async function problems(page: Page) {
  await page.waitForTimeout(300); // The sheets slide in for 200 ms.
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const seen = (element: Element) => {
      const box = element.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && getComputedStyle(element).visibility !== 'hidden' && !element.closest('.sr-only, .skip-link, .page-title');
    };
    const name = (element: Element) => `${element.tagName.toLowerCase()} "${(element.getAttribute('aria-label') ?? element.textContent ?? '').trim().slice(0, 40)}"`;
    const all = [...document.querySelectorAll('body *')].filter(seen);
    const pastEdge = all.filter(element => { const box = element.getBoundingClientRect(); return box.right > width + 1 || box.left < -1; }).map(name);
    const scrollsSideways = all.filter(element => /auto|scroll/.test(getComputedStyle(element).overflowX) && element.scrollWidth > element.clientWidth + 1).map(name);
    // A checkbox counts with its label, and a link in a sentence has the height of its line.
    const small = all.filter(element => element.matches('button, summary, .btn, .tab-item, .menu-row, .checkbox-label, input:not([type="checkbox"]), textarea'))
      .filter(element => { const box = element.getBoundingClientRect(); return box.height < 43.5 || box.width < 43.5; }).map(name);
    const zooms = all.filter(element => element.matches('input:not([type="checkbox"]), textarea') && parseFloat(getComputedStyle(element).fontSize) < 16).map(name);
    const page = document.documentElement.scrollWidth - width;
    return Object.fromEntries(Object.entries({ page: page > 0 ? [`${page}px`] : [], pastEdge, scrollsSideways, small, zooms }).filter(([, list]) => list.length));
  });
}

// The last one is a phone in landscape: wider than the phone breakpoint, but low and with a touch screen.
for (const [width, height] of [[320, 844], [390, 844], [768, 1024], [844, 390]] as const) {
  test.describe(`${width} x ${height} px`, () => {
    test.use({ viewport: { width, height }, hasTouch: true });

    test('every page is clean and its content starts near the top', async ({ page, brain }) => {
      await page.goto(await brain.loginLink());
      await sampleData(page);
      for (const target of ['dashboard', 'agents', 'log', 'jobs', 'calibration', 'sign-in']) {
        await page.goto(`${brain.url}/admin/#${target}`);
        await page.reload();
        await expect(page.locator('.main .rows li').first(), target).toBeVisible();
        expect(await problems(page), target).toEqual({});
        const top = await page.locator('.main').evaluate(main => Math.min(...[...main.querySelectorAll(':scope > *, :scope .page-head ~ *')]
          .filter(element => !element.matches('.page-head') && element.getClientRects().length > 0).map(element => element.getBoundingClientRect().top)));
        expect(top, `${target} starts at`).toBeLessThanOrEqual(80);
      }
    });

    test('every sheet is clean, and its last control can be reached', async ({ page, brain }) => {
      await page.goto(await brain.loginLink());
      await sampleData(page);
      const open = async (target: string) => { await page.goto(`${brain.url}/admin/#${target}`); await page.reload(); };
      const check = async (label: string) => {
        const dialog = page.getByRole('dialog');
        await expect(dialog, label).toBeVisible();
        expect(await problems(page), label).toEqual({});
        await dialog.locator('.dialog-body').evaluate(body => body.scrollTo(0, body.scrollHeight));
        const last = dialog.locator('button:visible, summary:visible').last();
        await expect(last, label).toBeInViewport({ ratio: 1 });
        expect(await problems(page), `${label}, end`).toEqual({});
      };
      await open('dashboard');
      await page.getByRole('button', { name: 'More', exact: true }).click(); await check('More');
      await page.getByRole('button', { name: 'Sign out everywhere', exact: true }).click(); await check('Sign out');
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
      await page.getByRole('button', { name: /^extract_atoms/ }).click(); await check('Live request');
      await open('log'); await page.getByRole('button', { name: /Error/ }).first().click(); await check('Request');
      await open('agents');
      await page.getByRole('button', { name: 'Add a client', exact: true }).click(); await check('Add a client');
      await page.getByRole('button', { name: /^OAuth client/ }).click();
      await expect(page.getByLabel('Permission profile', { exact: true })).toBeVisible(); await check('Register');
      await page.getByText('Advanced permissions', { exact: true }).click(); await check('Register, advanced');
      const name = `phone-${width}-${LONG}`; // One server holds the clients of all three widths.
      // A mistake is named under its field and brought into view, although the button is always in view.
      await page.getByRole('button', { name: 'Preview permissions', exact: true }).click();
      await expect(page.getByText('Enter a client name.', { exact: true })).toBeInViewport({ ratio: 1 });
      await expect(page.getByLabel('Client name', { exact: true })).toBeFocused();
      await page.getByLabel('Client name', { exact: true }).fill(name);
      await page.getByRole('button', { name: 'Preview permissions', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Review connection', exact: true })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Review permissions', exact: true })).toBeInViewport({ ratio: 1 }); await check('Register, review');
      await page.getByRole('button', { name: 'Register with reviewed permissions', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Download credentials', exact: true })).toBeVisible(); await check('Client registered');
      await page.unroute('**/admin/api/agents'); // The real client that this test just registered.
      await open('agents');
      await page.getByRole('button', { name: new RegExp(`^${name}`) }).first().click();
      await expect(page.getByRole('button', { name: 'Delete client', exact: true })).toBeVisible(); await check('Client');
      await page.getByText('Edit permissions', { exact: true }).click();
      await expect(page.getByLabel('Permission profile', { exact: true })).toBeVisible(); await check('Client, permissions');
      await open('agents');
      await page.getByRole('button', { name: 'Add a client', exact: true }).click();
      await page.getByRole('button', { name: /^API key/ }).click(); await check('API key');
      await page.getByLabel('Key name', { exact: true }).fill(`phone-${randomBytes(4).toString('hex')}`);
      await page.getByRole('button', { name: 'Create key', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Copy token', exact: true })).toBeVisible(); await check('API key created');
      await open('sign-in');
      await page.getByRole('button', { name: /^Rename/ }).click(); await check('Rename passkey');
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
      await page.getByRole('button', { name: /^Remove/ }).click(); await check('Remove passkey');
    });

    if (height > 500) test('the approval page shows who, where and what, with both answers in view', async ({ page, brain }) => {
      const callback = 'https://client.example.com/api/mcp/auth_callback/with/a/long/path';
      const registered = await fetch(`${brain.url}/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_name: 'Claude on the phone of the owner', redirect_uris: [callback], grant_types: ['authorization_code'], response_types: ['code'], scope: 'read write', token_endpoint_auth_method: 'none' }) });
      const clientId = (await registered.json() as { client_id: string }).client_id;
      const query = new URLSearchParams({ client_id: clientId, redirect_uri: callback, response_type: 'code', scope: 'read', state: 'phone',
        code_challenge: createHash('sha256').update(randomBytes(32).toString('base64url')).digest('base64url'), code_challenge_method: 'S256' });
      const response = await fetch(`${brain.url}/authorize?${query}`, { redirect: 'manual' });
      const pending = new URL(response.headers.get('location')!, brain.url).searchParams.get('oauth_request')!;
      await page.goto(await brain.loginLink(pending));
      const details = page.locator('dl');
      for (const part of [details.getByText('Claude on the phone of the owner', { exact: true }), details.getByText(callback, { exact: true }), details.getByText('read', { exact: true }),
        page.getByRole('button', { name: 'Approve access', exact: true }), page.getByRole('button', { name: 'Deny', exact: true })]) await expect(part).toBeInViewport({ ratio: 1 });
      expect(await problems(page)).toEqual({});
      await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
      const expires = (await page.getByText('Request expires', { exact: true }).boundingBox())!;
      const actions = (await page.locator('.consent-actions').boundingBox())!;
      expect(expires.y + expires.height, 'the last fact ends above the answers').toBeLessThan(actions.y);
      await expect(page.getByRole('button', { name: 'Approve access', exact: true })).toBeInViewport({ ratio: 1 });
    });

    test('the sign-in page is clean with and without a passkey', async ({ page, brain }) => {
      let available = false;
      await page.route('**/admin/passkeys/status', route => route.fulfill({ json: { available } }));
      await page.goto(`${brain.url}/admin/#login`);
      await expect(page.getByLabel('Owner sign-in command', { exact: true })).toBeVisible();
      for (const fold of ['Someone else runs the brain host', 'Owner credential']) await page.getByText(fold, { exact: true }).click();
      expect(await problems(page), 'sign-in link').toEqual({});
      available = true;
      // Passkeys need a secure address, and the fixture of this file is http://127.0.0.1, which browsers count as one.
      await page.reload();
      await expect(page.getByRole('button', { name: 'Sign in with passkey', exact: true })).toBeVisible();
      await expect(page.getByLabel('Owner sign-in command', { exact: true })).toHaveCount(0);
      expect(await problems(page), 'passkey').toEqual({});
    });
  });
}

test('the clients that need a person are counted, and revoked ones wait behind a button', async ({ page, brain }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(await brain.loginLink());
  await sampleData(page);
  await page.goto(`${brain.url}/admin/#agents`);
  const rows = page.getByRole('list', { name: 'Clients', exact: true }).getByRole('listitem');
  await expect(page.getByText('1 never connected · 1 signed out · 1 ends soon', { exact: true })).toBeVisible();
  await expect(rows).toHaveCount(4);
  await expect(rows.first()).toContainText('Sign-in ends');
  await page.getByRole('button', { name: 'Show 1 revoked', exact: true }).click();
  await expect(rows).toHaveCount(5);
  await page.getByLabel('Filter by state', { exact: true }).click();
  await page.getByRole('option', { name: 'Signed out (1)', exact: true }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Signed out');
});

test('a server without the connection field still shows Active and Revoked', async ({ page, brain }) => {
  await page.goto(await brain.loginLink());
  await sampleData(page);
  await page.route('**/admin/api/agents', route => route.fulfill({ json: clients.map(({ connection: _connection, sign_in_ends_at: _ends, ...row }) => row) }));
  await page.goto(`${brain.url}/admin/#agents`);
  await expect(page.getByRole('cell', { name: 'Active', exact: true })).toHaveCount(4);
  await page.getByRole('button', { name: 'Show 1 revoked', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'Revoked', exact: true })).toHaveCount(1);
});

test.describe('a tablet with the desktop layout', () => {
  test.use({ viewport: { width: 820, height: 1180 }, hasTouch: true });
  test('controls keep the size for a finger, and fields keep 16 px', async ({ page, brain }) => {
    await page.goto(await brain.loginLink());
    await sampleData(page);
    for (const target of ['dashboard', 'agents', 'log', 'jobs', 'calibration', 'sign-in']) {
      await page.goto(`${brain.url}/admin/#${target}`);
      await page.reload();
      await expect(page.getByRole('navigation', { name: 'Team brain', exact: true })).toBeVisible();
      await expect(page.locator('.main .rows li').first(), target).toBeVisible();
      expect(await problems(page), target).toEqual({});
    }
    await page.goto(`${brain.url}/admin/#agents`);
    await page.getByRole('button', { name: '+ OAuth Client', exact: true }).click();
    await expect(page.getByLabel('Permission profile', { exact: true })).toBeVisible();
    expect(await problems(page), 'Register').toEqual({});
  });
});

test('a phone in landscape keeps text and controls out of the camera area', async ({ browser, brain }) => {
  const context = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await (await context.newCDPSession(page)).send('Emulation.setSafeAreaInsetsOverride' as never, { insets: { left: 59, leftMax: 59, right: 59, rightMax: 59, bottom: 21, bottomMax: 21 } } as never);
  await page.goto(await brain.loginLink());
  await sampleData(page);
  // A quiet button has no visible box: its empty edge may stand there, and its text stands in line with the list.
  const inside = async (label: string) => {
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => [...document.querySelectorAll('button, a, h2, p, li, input, dt, dd')].filter(element => {
      const box = element.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && !element.closest('.sr-only, .skip-link, .page-title, .btn-quiet') && (box.left < 59 || box.right > innerWidth - 59);
    }).map(element => `${element.tagName} ${(element.textContent ?? '').slice(0, 30)}`)), label).toEqual([]);
  };
  for (const target of ['agents', 'log', 'sign-in']) {
    await page.goto(`${brain.url}/admin/#${target}`);
    await expect(page.locator('.main .rows li').first(), target).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Pages', exact: true }), target).toBeVisible();
    await inside(target);
  }
  await page.goto(`${brain.url}/admin/#agents`);
  await page.getByRole('button', { name: /^connected-/ }).click();
  await inside('Client');
  await context.close();
});
