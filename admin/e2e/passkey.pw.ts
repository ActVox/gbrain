import type { Page } from '@playwright/test';
import { createHash, randomBytes } from 'node:crypto';
import { test, expect } from './fixtures';

// ActVox fork. The whole life of an owner passkey, against the real server, with
// the virtual authenticator of Chromium. Browsers refuse a passkey for an IP
// address, so this file runs the brain at http://localhost.
test.use({ brainHost: 'localhost' });

async function authenticator(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: {
    protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  return { verified: (isUserVerified: boolean) => cdp.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified }),
    credentials: async () => (await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials.length };
}

async function pendingApproval(url: string) {
  const callback = `${url}/browser-test-callback`;
  const registered = await fetch(`${url}/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_name: 'passkey-example', redirect_uris: [callback], grant_types: ['authorization_code'], response_types: ['code'], scope: 'read', token_endpoint_auth_method: 'none' }) });
  const query = new URLSearchParams({ client_id: (await registered.json() as { client_id: string }).client_id, redirect_uri: callback, response_type: 'code', scope: 'read', state: 'passkey',
    code_challenge: createHash('sha256').update(randomBytes(32).toString('base64url')).digest('base64url'), code_challenge_method: 'S256' });
  const response = await fetch(`${url}/authorize?${query}`, { redirect: 'manual' });
  return new URL(response.headers.get('location')!, url).searchParams.get('oauth_request')!;
}

test('add a passkey, sign out, sign in with it, finish a waiting approval, rename and remove it', async ({ page, brain }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const device = await authenticator(page);

  // No passkey yet: the login link comes first, and there is no passkey button.
  await page.goto(`${brain.url}/admin/#login`);
  await expect(page.getByLabel('Owner sign-in command', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in with passkey', exact: true })).toHaveCount(0);

  await page.goto(await brain.loginLink());
  await page.getByRole('link', { name: 'Add a passkey', exact: true }).click();
  await expect(page.getByText('No passkey yet.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add passkey', exact: true }).click();
  const name = page.getByLabel('Name', { exact: true });
  await expect(name).not.toHaveValue('');
  await name.fill('');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveText('Enter a name.');
  await expect(name).toBeFocused();
  await name.fill('Test phone');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  const list = page.getByRole('list', { name: 'Passkeys', exact: true });
  await expect(list).toContainText('Test phone');
  await expect(list).toContainText('Not used yet');
  expect(await device.credentials()).toBe(1);

  // The same device cannot hold a second one, and the page says so.
  await page.getByRole('button', { name: 'Add passkey', exact: true }).click();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveText('This device already has a passkey for this brain.');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();

  await page.getByRole('button', { name: 'Sign out everywhere', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Sign out everywhere', exact: true }).click();
  const passkeyButton = page.getByRole('button', { name: 'Sign in with passkey', exact: true });
  await expect(passkeyButton).toBeVisible();
  await expect(page.getByLabel('Owner sign-in command', { exact: true })).toHaveCount(0);

  // The owner does not confirm on the device. The page stays and offers another try.
  await device.verified(false);
  await passkeyButton.click();
  await expect(page.getByRole('alert')).toHaveText('The sign-in was cancelled or took too long. Try again.', { timeout: 40_000 });
  await device.verified(true);

  // The server refuses the passkey: one plain sentence, and nothing about the cause.
  await page.route('**/admin/passkeys/login/verify', route => route.fulfill({ status: 401, json: { error: 'passkey_rejected', code: 'passkey_rejected', message: 'x' } }), { times: 1 });
  await passkeyButton.click();
  await expect(page.getByRole('alert')).toHaveText('This passkey was not accepted. Use another way to sign in.');
  await passkeyButton.click();
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeAttached();
  await expect(page.getByRole('link', { name: 'Add a passkey', exact: true })).toHaveCount(0);

  // A client waits: after the passkey, the approval page opens by itself.
  await page.context().clearCookies();
  await page.goto(`${brain.url}/admin/?oauth_request=${await pendingApproval(brain.url)}`);
  await expect(page.getByRole('status').filter({ hasText: 'waits for your approval' })).toBeVisible();
  await passkeyButton.click();
  await expect(page.getByText('passkey-example', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Approve access', exact: true }).click();
  await page.waitForURL(url => url.pathname === '/browser-test-callback' && url.searchParams.has('code'));

  await page.goto(`${brain.url}/admin/#sign-in`);
  await expect(list).toContainText('Used just now');
  await page.getByRole('button', { name: 'Rename Test phone', exact: true }).click();
  await name.fill('Owner phone');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(list).toContainText('Owner phone');
  await page.getByRole('button', { name: 'Remove Owner phone', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('It is your last passkey');
  await page.getByRole('button', { name: 'Remove passkey', exact: true }).click();
  await expect(page.getByText('No passkey yet.', { exact: true })).toBeVisible();

  // The removed passkey is still on the device. The server refuses it.
  await page.context().clearCookies();
  await page.goto('about:blank');
  await page.route('**/admin/passkeys/status', route => route.fulfill({ json: { available: true } }));
  await page.goto(`${brain.url}/admin/#login`);
  await passkeyButton.click();
  await expect(page.getByRole('alert')).toHaveText('No passkey is stored. Sign in another way.');
  await page.getByRole('button', { name: 'Other ways to sign in', exact: true }).click();
  await expect(page.getByLabel('Owner sign-in command', { exact: true })).toBeVisible();
});

test('an old session must sign in again before it can add a passkey, and comes back to the page', async ({ page, brain }) => {
  await page.goto(await brain.loginLink());
  await page.route('**/admin/api/passkeys', route => route.fulfill({ json: { passkeys: [], can_add: false, supported: true } }));
  await page.goto(`${brain.url}/admin/#sign-in`);
  await expect(page.getByText('A new passkey needs a sign-in from the last 15 minutes.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add passkey', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Sign in again', exact: true }).click();
  await page.getByText('Owner credential', { exact: true }).click();
  await page.getByLabel('Owner bootstrap credential', { exact: true }).fill(brain.ownerToken);
  await page.getByRole('button', { name: 'Sign in as owner', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Sign-in', exact: true })).toBeVisible();
});

test('the line about a passkey on the Dashboard stays away after the owner hides it', async ({ page, brain }) => {
  await page.goto(await brain.loginLink());
  await page.goto(`${brain.url}/admin/#dashboard`);
  await page.getByRole('button', { name: 'Hide this line', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Add a passkey', exact: true })).toHaveCount(0);
  const answered = page.waitForResponse('**/admin/api/stats');
  await page.reload();
  await answered;
  await expect(page.getByRole('link', { name: 'Add a passkey', exact: true })).toHaveCount(0);
});
