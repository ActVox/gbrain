/**
 * Owner passkeys (serve-http-passkeys.ts, ActVox fork-only).
 *
 * 1. Protects: a passkey opens the owner session only after a verified WebAuthn answer for the configured public URL,
 *    with user verification and a live, single-use, single-purpose challenge; a new passkey needs a session opened at
 *    most 15 minutes ago; cross-site requests are refused; the stored row is never overwritten when it is unreadable. A
 *    passkey counts only with a tag of the current owner token, and `gbrain config set` never writes the row.
 * 2. Fails when: any of those checks is dropped, the public sign-in explains its refusal, a magic-link session counts as
 *    fresh for days, a log or audit row carries a challenge or a full credential id, sign out everywhere misses a
 *    passkey session, a removed passkey comes back through a change on another server, a passkey outlives a new owner
 *    token, or anonymous requests push out the owner's challenge or use up the limit of the owner token.
 * 3. Real seams: the routes on an Express app over a real socket, @simplewebauthn/server verification of answers a
 *    software authenticator signs, the engine config table (PGLite, and Postgres when DATABASE_URL is set), and one run
 *    through the complete buildServeHttpApp stack.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import express from 'express';
import cookieParser from 'cookie-parser';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import { PASSKEYS_CONFIG_PREFIX, withReservedConfigWrite } from '../src/core/config-snapshot.ts';
import type { BrainEngine } from '../src/core/engine.ts';
import { PGLiteEngine } from '../src/core/pglite-engine.ts';
import { sqlQueryForEngine } from '../src/core/sql-query.ts';
import { GBrainOAuthProvider } from '../src/core/oauth-provider.ts';
import { buildServeHttpApp, type ServeHttpContext } from '../src/commands/serve-http.ts';
import { createRequireAdmin } from '../src/commands/serve-http-admin-api.ts';
import { createAdminLimiters } from '../src/commands/serve-http-admin-limits.ts';
import {
  AdminSessionMap, FRESH_SESSION_MS, isFreshSession, MAX_PASSKEYS, mountAdminPasskeys,
  passkeyRelyingParty, PASSKEYS_CONFIG_KEY,
} from '../src/commands/serve-http-passkeys.ts';
import { CHALLENGE_TTL_MS, RegistrationChallenges, SignInChallenges } from '../src/commands/serve-http-passkey-challenges.ts';
import { clientNetwork } from '../src/commands/serve-http-client-network.ts';
import { SoftwareAuthenticator } from './helpers/webauthn.ts';
import { TEST_PKCE_CHALLENGE } from './helpers/oauth.ts';
import { withEnv } from './helpers/with-env.ts';
import { testBackends } from './helpers/test-backends.ts';
import { isolatedPersistencePostgres } from './helpers/persistence-postgres.ts';

const ORIGIN = 'https://brain.example';
const RP = 'brain.example';
const MINUTE = 60_000;
const OWNER_TOKEN_HASH = createHash('sha256').update('owner-token-of-this-test-0123456789').digest('hex');
type Json = Record<string, any>;
interface Reply { status: number; json: Json; cookie?: string }

/** Each call comes from its own address, so the per-address limits never decide a test that is not about them. */
let address = 0;
async function send(base: string, method: 'GET' | 'POST', path: string, body?: unknown, o: { session?: string; headers?: Record<string, string>; raw?: string; from?: string } = {}): Promise<Reply> {
  const res = await fetch(base + path, {
    method, redirect: 'manual',
    headers: {
      ...(method === 'POST' ? { 'Content-Type': 'application/json', Origin: ORIGIN } : {}),
      'X-Forwarded-For': o.from ?? `10.0.${(++address >> 8) & 255}.${address & 255}`,
      ...(o.session ? { Cookie: `gbrain_admin=${o.session}` } : {}), ...o.headers,
    },
    ...(method === 'POST' ? { body: o.raw ?? JSON.stringify(body ?? {}) } : {}),
  });
  const text = await res.text();
  let json: Json = {};
  try { json = JSON.parse(text); } catch { json = { text }; }
  return { status: res.status, json, cookie: res.headers.get('set-cookie') ?? undefined };
}
const sessionFrom = (reply: Reply) => /gbrain_admin=([a-f0-9]{64})/.exec(reply.cookie ?? '')?.[1];
async function listen(app: express.Express): Promise<{ server: Server; base: string }> {
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(r => server.once('listening', () => r()));
  return { server, base: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
}
const shut = async (server?: Server) => { server?.closeAllConnections(); await new Promise<void>(r => server ? server.close(() => r()) : r()); };

test('no MCP operation and no HTTP route writes a config key that its caller names', () => {
  const root = join(import.meta.dir, '..', 'src');
  const files = [
    ...['core/ops', 'mcp'].flatMap(dir => readdirSync(join(root, dir), { recursive: true }).map(f => join(dir, String(f)))),
    'core/operations.ts', ...readdirSync(join(root, 'commands')).filter(f => f.startsWith('serve-http')).map(f => join('commands', f)),
  ].filter(f => f.endsWith('.ts'));
  expect(files.length).toBeGreaterThan(80);
  const offenders = files.filter(f => {
    // test-reads-source-ok[trust-boundary]: the passkey row is owner authority, so a config write with a caller-chosen key in a remote surface must fail here; a literal or an UPPER_CASE constant key is fixed.
    const text = readFileSync(join(root, f), 'utf8');
    return /\.(?:setConfig|unsetConfig)\(\s*(?!['"A-Z])/.test(text) || (text.includes(PASSKEYS_CONFIG_KEY) && !f.endsWith('serve-http-passkeys.ts'));
  });
  expect(offenders).toEqual([]);
});

describe('relying party, sessions and challenges', () => {
  test('only an https host name, or localhost, can hold passkeys', () => {
    expect(passkeyRelyingParty(new URL('https://brain.example/x?y=1'))).toEqual({ id: RP, origin: ORIGIN });
    expect(passkeyRelyingParty(new URL('https://brain.example:8443'))).toEqual({ id: RP, origin: 'https://brain.example:8443' });
    expect(passkeyRelyingParty(new URL('http://localhost:4931'))).toEqual({ id: 'localhost', origin: 'http://localhost:4931' });
    for (const url of ['http://brain.example', 'https://203.0.113.7', 'http://127.0.0.1:3000', 'https://[2001:db8::1]', 'https://2130706433', 'https://brain.example.', 'http://localhost.example']) {
      expect(passkeyRelyingParty(new URL(url)), url).toBeNull();
    }
  });

  test('freshness follows the opening time, not the expiry: a 7-day login-link session is not fresh for days', () => {
    let now = 1_000_000;
    const sessions = new AdminSessionMap(() => now);
    sessions.set('password', now + 24 * 60 * MINUTE);
    sessions.set('link', now + 7 * 24 * 60 * MINUTE);
    for (const id of ['password', 'link']) expect(isFreshSession(sessions, id, now + FRESH_SESSION_MS)).toBe(true);
    for (const id of ['password', 'link']) expect(isFreshSession(sessions, id, now + FRESH_SESSION_MS + 1)).toBe(false);
    // Six days later the link session has just under 24 hours left, as a new password session has.
    expect(isFreshSession(sessions, 'link', now + 6 * 24 * 60 * MINUTE + MINUTE)).toBe(false);
    now += 60 * MINUTE;
    sessions.set('password', now + 24 * 60 * MINUTE);
    expect(isFreshSession(sessions, 'password', now)).toBe(false);
    sessions.clear();
    expect(sessions.openedAt('link')).toBeUndefined();
    expect(isFreshSession(sessions, 'link', now)).toBe(false);
    expect(isFreshSession(new Map([['plain', now + 24 * 60 * MINUTE]]), 'plain', now)).toBe(false);
  });

  const text = (b: Uint8Array) => Buffer.from(b).toString('base64url');

  test('a registration challenge is 32 random bytes and works once, for its session, for 5 minutes', () => {
    let now = 0;
    const store = new RegistrationChallenges(() => now, 2);
    const bytes = store.issue('a');
    expect(bytes.length).toBe(32);
    expect(store.take(text(bytes), 'a')).toBe(true);
    expect(store.take(text(bytes), 'a')).toBe(false);
    expect(store.take(text(store.issue('a')), 'b')).toBe(false);
    const late = text(store.issue('a'));
    now += CHALLENGE_TTL_MS;
    expect(store.take(late, 'a')).toBe(false);
    const issued = Array.from({ length: 20 }, () => text(store.issue('a')));
    expect(store.size).toBe(2);
    expect(store.take(issued[17]!, 'a')).toBe(false);
    expect(store.take(issued[18]!, 'a')).toBe(true);
  });

  test('a sign-in challenge is signed by this process, works once and for 5 minutes, and costs no memory before that', () => {
    let now = 1_800_000_000_000;
    const store = new SignInChallenges(() => now);
    const owner = text(store.issue());
    const flood = Array.from({ length: 5_000 }, () => text(store.issue()));
    expect(new Set(flood).size).toBe(5_000);
    expect(store.size).toBe(0);
    expect(store.isLive(owner)).toBe(true);
    expect(store.use(owner)).toBe(true);
    expect(store.use(owner)).toBe(false);
    expect(store.isLive(owner)).toBe(false);
    expect(store.size).toBe(1);
    // Another process, a changed byte, a later end time and another spelling of the same bytes are all refused.
    const live = store.issue();
    expect(new SignInChallenges(() => now).isLive(text(live))).toBe(false);
    for (const at of [0, 23, 24, 55]) { const changed = live.slice(); changed[at]! ^= 1; expect(store.isLive(text(changed)), String(at)).toBe(false); }
    const last = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const twin = text(live).slice(0, -1) + last[last.indexOf(text(live).at(-1)!) ^ 1];
    expect(Buffer.from(twin, 'base64url')).toEqual(Buffer.from(live));
    expect(store.isLive(twin)).toBe(false);
    for (const odd of ['', 'AAAA', 'x'.repeat(5_000)]) expect(store.isLive(odd)).toBe(false);
    now += CHALLENGE_TTL_MS - 1;
    expect(store.isLive(text(live))).toBe(true);
    now += 1;
    expect(store.use(text(live))).toBe(false);
    expect(store.use(text(store.issue()))).toBe(true);
    expect(store.size).toBe(1); // the used challenge that ended is forgotten
  });

  test('a caller is one IPv4 address or one IPv6 /56 network', () => {
    for (const [address, network] of [
      ['203.0.113.5', '203.0.113.5'], ['::ffff:203.0.113.5', '203.0.113.5'], ['2001:db8:1:1::1', '2001:db8:1:0::/56'], ['2001:DB8:1:ff:a:b:c:d', '2001:db8:1:0::/56'],
      ['2001:db8:1:100::1', '2001:db8:1:100::/56'], ['::1', '0:0:0:0::/56'], ['fe80::1%en0', 'fe80:0:0:0::/56'], ['64:ff9b::203.0.113.5', '64:ff9b:0:0::/56'], [undefined, 'unknown'],
    ] as const) expect(clientNetwork(address), String(address)).toBe(network);
  });
});

for (const kind of testBackends()) {
  describe(`owner passkey routes (${kind}, repo-less)`, () => {
    let engine: BrainEngine;
    let close: () => Promise<void>;
    let server: Server;
    let base = '';
    let clock = Date.now();
    let sessions: AdminSessionMap;
    let registrations: RegistrationChallenges;
    let signIns: SignInChallenges;
    const OWNER = 'a'.repeat(64);

    const start = async (issuer = ORIGIN, ownerTokenHash = OWNER_TOKEN_HASH) => {
      sessions = new AdminSessionMap(() => clock);
      registrations = new RegistrationChallenges(() => clock);
      signIns = new SignInChallenges(() => clock);
      const app = express();
      app.set('trust proxy', 'loopback');
      app.use(cookieParser());
      const ctx = {
        engine, adminSessions: sessions, requireAdmin: createRequireAdmin(sessions), adminLimits: createAdminLimiters(), issuerUrl: new URL(issuer), bootstrapHash: ownerTokenHash,
        adminCookie: (_req: unknown, maxAge: number) => ({ httpOnly: true, sameSite: 'strict', secure: true, maxAge, path: '/admin' }),
      } as unknown as ServeHttpContext;
      mountAdminPasskeys(app, ctx, { now: () => clock, registrations, signIns });
      sessions.set(OWNER, clock + 24 * 60 * MINUTE);
      return listen(app);
    };
    const mount = async (...of: Parameters<typeof start>) => { await shut(server); ({ server, base } = await start(...of)); };
    const writeRow = (value: string) => withReservedConfigWrite(() => engine.setConfig(PASSKEYS_CONFIG_KEY, value), [PASSKEYS_CONFIG_PREFIX]);
    const get = (path: string, session: string | undefined = OWNER) => send(base, 'GET', path, undefined, { session });
    const post = (path: string, body?: unknown, o: Parameters<typeof send>[4] = {}) => send(base, 'POST', path, body, { session: path.startsWith('/admin/api/') ? OWNER : undefined, ...o });
    const stored = async () => JSON.parse((await engine.getConfig(PASSKEYS_CONFIG_KEY)) ?? '{"passkeys":[]}') as { version: number; passkeys: Json[] };
    const add = async (device: SoftwareAuthenticator, name = 'Phone', o: Parameters<SoftwareAuthenticator['create']>[1] = {}) => {
      const options = await post('/admin/api/passkeys/options');
      expect(options.status).toBe(200);
      return post('/admin/api/passkeys', { name, response: device.create(options.json as { challenge: string }, o) });
    };
    const signIn = async (device: SoftwareAuthenticator, o: Parameters<SoftwareAuthenticator['get']>[1] = {}) => {
      const options = await post('/admin/passkeys/login/options');
      expect(options.status).toBe(200);
      return post('/admin/passkeys/login/verify', device.get(options.json as { challenge: string }, o));
    };
    const expectRejected = (reply: Reply) => {
      expect(reply.status).toBe(401);
      expect(reply.json).toEqual({ error: 'passkey_rejected', code: 'passkey_rejected', message: expect.any(String) });
      expect(reply.cookie).toBeUndefined();
    };
    const audits = async () => (await engine.executeRaw<{ params: Json | string }>("SELECT params FROM mcp_request_log WHERE operation = 'access_admin' ORDER BY id"))
      .map(r => (typeof r.params === 'string' ? JSON.parse(r.params) : r.params) as Json);

    beforeAll(async () => {
      if (kind === 'postgres') ({ engine, close } = await isolatedPersistencePostgres(process.env.DATABASE_URL!));
      else { engine = new PGLiteEngine(); await engine.connect({ engine: 'pglite' } as never); await engine.initSchema(); close = () => engine.disconnect(); }
    }, 120_000);
    afterAll(async () => { await shut(server); await close?.(); });
    beforeEach(async () => {
      clock = Date.now();
      await engine.unsetConfig(PASSKEYS_CONFIG_KEY);
      await engine.executeRaw("DELETE FROM mcp_request_log WHERE operation = 'access_admin'");
      await mount();
    });

    test('add, list, sign in, rename and remove, with one audit row each and no credential id in it', async () => {
      const device = new SoftwareAuthenticator(RP, ORIGIN);
      expect((await get('/admin/passkeys/status')).json).toEqual({ available: false });
      expect((await get('/admin/api/passkeys')).json).toEqual({ passkeys: [], can_add: true, supported: true });
      const options = await post('/admin/api/passkeys/options');
      expect(options.json).toMatchObject({
        rp: { id: RP }, attestation: 'none', excludeCredentials: [],
        authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
      });
      expect(Buffer.from(options.json.challenge, 'base64url').length).toBe(32);
      const added = await post('/admin/api/passkeys', { name: '  Owner phone  ', response: device.create(options.json as never) });
      expect(added.status).toBe(200);
      expect(Object.keys(added.json).sort()).toEqual(['created_at', 'id', 'last_used_at', 'name', 'synced']);
      expect(added.json).toMatchObject({ name: 'Owner phone', last_used_at: null, synced: true });
      expect(added.json.id).not.toBe(device.credentialId);
      expect((await get('/admin/passkeys/status')).json).toEqual({ available: true });
      expect((await get('/admin/api/passkeys')).json.passkeys).toEqual([added.json]);
      expect((await post('/admin/api/passkeys/options')).json.excludeCredentials).toEqual([{ id: device.credentialId, type: 'public-key', transports: ['internal', 'hybrid'] }]);

      const loginOptions = await post('/admin/passkeys/login/options');
      expect(loginOptions.json).toMatchObject({ rpId: RP, userVerification: 'required' });
      expect(loginOptions.json.allowCredentials ?? []).toEqual([]);
      const signedIn = await post('/admin/passkeys/login/verify', device.get(loginOptions.json as never));
      expect(signedIn.json).toEqual({ status: 'authenticated' });
      expect(signedIn.cookie).toContain('Max-Age=86400');
      expect(signedIn.cookie).toContain('Path=/admin');
      for (const flag of ['HttpOnly', 'Secure', 'SameSite=Strict']) expect(signedIn.cookie).toContain(flag);
      const session = sessionFrom(signedIn)!;
      const listed = await get('/admin/api/passkeys', session);
      expect(listed.json.can_add).toBe(true);
      expect(listed.json.passkeys[0].last_used_at).toBe(new Date(clock).toISOString());

      expect((await post('/admin/api/passkeys/rename', { id: added.json.id, name: 'Old phone' })).json).toMatchObject({ id: added.json.id, name: 'Old phone' });
      expect((await post('/admin/api/passkeys/remove', { id: added.json.id })).json).toEqual({ id: added.json.id, removed: true });
      expect((await post('/admin/api/passkeys/remove', { id: added.json.id })).status).toBe(404);
      expect((await post('/admin/api/passkeys/rename', { id: added.json.id, name: 'x' })).json.code).toBe('passkey_not_found');
      expect((await get('/admin/passkeys/status')).json).toEqual({ available: false });
      const rows = await audits();
      expect(rows.map(r => r.action)).toEqual(['passkey_add', 'passkey_sign_in', 'passkey_rename', 'passkey_remove']);
      for (const row of rows) expect(row.passkey).toBe(added.json.id);
      expect(JSON.stringify(rows)).not.toContain(device.credentialId);
    });

    test('every owner route refuses a request without the session, and a session older than 15 minutes cannot add', async () => {
      const id = 'x';
      for (const [method, path] of [['GET', '/admin/api/passkeys'], ['POST', '/admin/api/passkeys/options'], ['POST', '/admin/api/passkeys'], ['POST', '/admin/api/passkeys/rename'], ['POST', '/admin/api/passkeys/remove']] as const) {
        expect((await send(base, method, path, { id })).status, path).toBe(401);
      }
      const device = new SoftwareAuthenticator(RP, ORIGIN);
      const options = await post('/admin/api/passkeys/options');
      clock += FRESH_SESSION_MS + 1;
      expect((await get('/admin/api/passkeys')).json.can_add).toBe(false);
      for (const reply of [await post('/admin/api/passkeys/options'), await post('/admin/api/passkeys', { name: 'Late', response: device.create(options.json as never) })]) {
        expect(reply.status).toBe(403);
        expect(reply.json.code).toBe('fresh_sign_in_required');
      }
      expect((await stored()).passkeys).toEqual([]);
    });

    test('a passkey sign-in counts as a fresh session; the older session stays old', async () => {
      const device = new SoftwareAuthenticator(RP, ORIGIN);
      await add(device);
      clock += 60 * MINUTE;
      const session = sessionFrom(await signIn(device))!;
      expect((await post('/admin/api/passkeys/options')).status).toBe(403);
      expect((await post('/admin/api/passkeys/options', {}, { session })).status).toBe(200);
    });

    test('a registration is refused for a wrong origin, host, type, challenge, session or missing user verification', async () => {
      const other = 'b'.repeat(64);
      sessions.set(other, clock + 24 * 60 * MINUTE);
      const device = new SoftwareAuthenticator(RP, ORIGIN);
      for (const o of [{ origin: 'https://evil.example' }, { rpId: 'evil.example' }, { type: 'webauthn.get' }, { userVerified: false }, { challenge: 'AAAA' }]) {
        const reply = await add(device, 'Phone', o);
        expect(reply.status, JSON.stringify(o)).toBe(400);
        expect(reply.json.code).toBe('passkey_rejected');
      }
      const mine = await post('/admin/api/passkeys/options');
      expect((await post('/admin/api/passkeys', { name: 'x', response: device.create(mine.json as never) }, { session: other })).json.code).toBe('passkey_rejected');
      const login = Buffer.from(signIns.issue()).toString('base64url');
      expect((await post('/admin/api/passkeys', { name: 'x', response: device.create({ challenge: login }) })).json.code).toBe('passkey_rejected');
      for (const response of [undefined, null, 'x', {}, { response: { clientDataJSON: '%%%' } }]) {
        expect((await post('/admin/api/passkeys', { name: 'x', response })).json.code).toBe('passkey_rejected');
      }
      expect((await stored()).passkeys).toEqual([]);
      expect(await audits()).toEqual([]);
    });

    test('a registration challenge works once, and ends after 5 minutes', async () => {
      const options = await post('/admin/api/passkeys/options');
      const first = new SoftwareAuthenticator(RP, ORIGIN);
      expect((await post('/admin/api/passkeys', { name: 'One', response: first.create(options.json as never) })).status).toBe(200);
      expect((await post('/admin/api/passkeys', { name: 'Two', response: new SoftwareAuthenticator(RP, ORIGIN).create(options.json as never) })).status).toBe(400);
      const late = await post('/admin/api/passkeys/options');
      clock += CHALLENGE_TTL_MS;
      expect((await post('/admin/api/passkeys', { name: 'Late', response: new SoftwareAuthenticator(RP, ORIGIN).create(late.json as never) })).status).toBe(400);
      expect((await stored()).passkeys.length).toBe(1);
    });

    test('names are trimmed, 1 to 60 characters, without control characters; a wrong name keeps the challenge', async () => {
      const options = await post('/admin/api/passkeys/options');
      const response = new SoftwareAuthenticator(RP, ORIGIN).create(options.json as never);
      for (const name of [undefined, 7, '', '   ', 'x'.repeat(61), 'a\nb', 'a\u0000b', 'a\u202Eb']) {
        expect((await post('/admin/api/passkeys', { name, response })).json.code, JSON.stringify(name)).toBe('invalid_name');
      }
      const added = await post('/admin/api/passkeys', { name: '\u{1F511}'.repeat(60), response });
      expect(added.status).toBe(200);
      expect((await post('/admin/api/passkeys/rename', { id: added.json.id, name: 'a\tb' })).json.code).toBe('invalid_name');
    });

    test('at most 10 passkeys, also when additions race, and the same passkey is stored once', async () => {
      const device = new SoftwareAuthenticator(RP, ORIGIN);
      expect((await add(device)).status).toBe(200);
      expect((await add(device)).json.code).toBe('passkey_exists');
      const answers: unknown[] = [];
      for (let i = 0; i < MAX_PASSKEYS + 2; i++) answers.push(new SoftwareAuthenticator(RP, ORIGIN).create((await post('/admin/api/passkeys/options')).json as never));
      const replies = await Promise.all(answers.map((response, i) => post('/admin/api/passkeys', { name: `Key ${i}`, response })));
      expect(replies.filter(r => r.status === 200).length).toBe(MAX_PASSKEYS - 1);
      expect(replies.filter(r => r.json.code === 'passkey_limit').length).toBe(3);
      expect((await stored()).passkeys.length).toBe(MAX_PASSKEYS);
      expect((await post('/admin/api/passkeys/options')).json.code).toBe('passkey_limit');
    });

    test('every failed sign-in gets the same 401 and opens no session', async () => {
      const device = new SoftwareAuthenticator(RP, ORIGIN);
      await add(device);
      const before = sessions.size;
      const foreign = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
      for (const o of [{ origin: 'https://evil.example' }, { rpId: 'evil.example' }, { type: 'webauthn.create' }, { userVerified: false }, { challenge: 'AAAA' }, { key: foreign }]) {
        expectRejected(await signIn(device, o));
      }
      expectRejected(await signIn(new SoftwareAuthenticator(RP, ORIGIN)));
      const registration = Buffer.from(registrations.issue(OWNER)).toString('base64url');
      expectRejected(await post('/admin/passkeys/login/verify', device.get({ challenge: registration })));
      const options = await post('/admin/passkeys/login/options');
      const answer = device.get(options.json as never);
      expectRejected(await post('/admin/passkeys/login/verify', answer, { headers: { Origin: 'https://evil.example' } }));
      expectRejected(await post('/admin/passkeys/login/verify', answer, { headers: { 'Content-Type': 'text/plain' } }));
      expectRejected(await post('/admin/passkeys/login/verify', undefined, { raw: '{"broken' }));
      for (const body of [{}, [], { response: null }, { id: 1, response: { clientDataJSON: 5 } }]) expectRejected(await post('/admin/passkeys/login/verify', body));
      expect(sessions.size).toBe(before);
      // The refused cross-site copies did not use the challenge up; the answer itself still works, once.
      expect((await post('/admin/passkeys/login/verify', answer)).status).toBe(200);
      expectRejected(await post('/admin/passkeys/login/verify', answer));
      const late = await post('/admin/passkeys/login/options');
      clock += CHALLENGE_TTL_MS;
      expectRejected(await post('/admin/passkeys/login/verify', device.get(late.json as never)));
      expect((await audits()).filter(r => r.action === 'passkey_sign_in').length).toBe(1);
    });

    test('a signature counter that does not grow is refused once the stored counter is above 0', async () => {
      const device = new SoftwareAuthenticator(RP, ORIGIN);
      await add(device);
      expect((await signIn(device, { counter: 0 })).status).toBe(200);
      expect((await signIn(device, { counter: 0 })).status).toBe(200);
      expect((await signIn(device, { counter: 5 })).status).toBe(200);
      for (const counter of [5, 4, 0]) expectRejected(await signIn(device, { counter }));
      expect((await stored()).passkeys[0]!.counter).toBe(5);
      const [a, b] = [await post('/admin/passkeys/login/options'), await post('/admin/passkeys/login/options')];
      const parallel = await Promise.all([a, b].map(o => post('/admin/passkeys/login/verify', device.get(o.json as never, { counter: 6 }))));
      expect(parallel.map(r => r.status).sort()).toEqual([200, 401]);
    });

    test('a wrong Origin header or a body that is not JSON is refused on every other POST, and Host never decides', async () => {
      const device = new SoftwareAuthenticator(RP, ORIGIN);
      const added = await add(device);
      for (const path of ['/admin/passkeys/login/options', '/admin/api/passkeys/options', '/admin/api/passkeys', '/admin/api/passkeys/rename', '/admin/api/passkeys/remove']) {
        const body = { id: added.json.id, name: 'Changed' };
        for (const Origin of ['https://evil.example', 'null', 'http://brain.example', 'https://brain.example:444']) {
          const reply = await post(path, body, { headers: { Origin, Host: 'evil.example' } });
          expect(reply.status, `${path} ${Origin}`).toBe(403);
          expect(reply.json.code).toBe('origin_rejected');
        }
        const missing = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: `gbrain_admin=${OWNER}`, 'X-Forwarded-For': '10.9.9.9' }, body: JSON.stringify(body) });
        expect(missing.status, path).toBe(403);
        expect((await post(path, body, { headers: { 'Content-Type': 'text/plain' } })).status, path).toBe(415);
        expect((await post(path, undefined, { raw: '{' })).json.code, path).toBe('invalid_params');
      }
      expect((await stored()).passkeys.map(p => p.name)).toEqual(['Phone']);
      const options = await post('/admin/passkeys/login/options', {}, { headers: { Host: 'evil.example', 'X-Forwarded-Host': 'evil.example' } });
      expect(options.json.rpId).toBe(RP);
    });

    test('an address that is not https or is an IP address supports no passkeys', async () => {
      await add(new SoftwareAuthenticator(RP, ORIGIN));
      for (const issuer of ['http://brain.example', 'https://203.0.113.7']) {
        await mount(issuer);
        const headers = { Origin: new URL(issuer).origin };
        expect((await get('/admin/passkeys/status')).json).toEqual({ available: false });
        expect((await get('/admin/api/passkeys')).json.supported).toBe(false);
        expect((await post('/admin/api/passkeys/options', {}, { headers })).json.code).toBe('passkeys_unsupported');
        expect((await post('/admin/passkeys/login/options', {}, { headers })).json.code).toBe('passkeys_unsupported');
        expectRejected(await post('/admin/passkeys/login/verify', {}, { headers }));
      }
      // A stored passkey of the old host name does not offer a sign-in on the new one.
      await mount('https://other.example');
      expect((await get('/admin/passkeys/status')).json).toEqual({ available: false });
    });

    test('an unreadable row means no passkeys, one log line, and is never overwritten', async () => {
      const device = new SoftwareAuthenticator(RP, ORIGIN);
      const added = await add(device);
      const good = (await engine.getConfig(PASSKEYS_CONFIG_KEY))!;
      const log = spyOn(process.stderr, 'write').mockImplementation(() => true);
      try {
        for (const bad of ['', '{"version":', '[]', JSON.stringify({ version: 2, passkeys: [] }), good.replace(/"counter":\d+/, '"counter":"0"')]) {
          await writeRow(bad);
          const options = await post('/admin/api/passkeys/options');
          expect((await get('/admin/passkeys/status')).json).toEqual({ available: false });
          expect((await get('/admin/api/passkeys')).json.passkeys).toEqual([]);
          expect(options.json.code).toBe('passkeys_unreadable');
          expect((await post('/admin/api/passkeys/rename', { id: added.json.id, name: 'x' })).json.code).toBe('passkeys_unreadable');
          expect((await post('/admin/api/passkeys/remove', { id: added.json.id })).json.code).toBe('passkeys_unreadable');
          expectRejected(await post('/admin/passkeys/login/verify', device.get({ challenge: Buffer.from(signIns.issue()).toString('base64url') })));
          expect(await engine.getConfig(PASSKEYS_CONFIG_KEY)).toBe(bad);
        }
        expect(log.mock.calls.filter(c => String(c[0]).includes('cannot be read')).length).toBe(1);
      } finally { log.mockRestore(); }
      await writeRow(good);
      expect((await signIn(device)).status).toBe(200);
    });

    test('a storage failure is a plain refusal, and no log line carries a challenge or credential id', async () => {
      const device = new SoftwareAuthenticator(RP, ORIGIN);
      await add(device);
      const options = await post('/admin/passkeys/login/options');
      const lines: string[] = [];
      const log = spyOn(process.stderr, 'write').mockImplementation(line => { lines.push(String(line)); return true; });
      const read = spyOn(engine, 'getConfig').mockImplementation(async () => { throw new Error('connection lost'); });
      try {
        expect((await get('/admin/passkeys/status')).json).toEqual({ available: false });
        expect((await get('/admin/api/passkeys')).status).toBe(503);
        expectRejected(await post('/admin/passkeys/login/verify', device.get(options.json as never)));
        read.mockRestore();
        expectRejected(await signIn(device, { userVerified: false }));
        expectRejected(await signIn(device, { challenge: 'AAAA' }));
      } finally { read.mockRestore(); log.mockRestore(); }
      expect(lines.length).toBeGreaterThanOrEqual(4);
      for (const secret of [device.credentialId, options.json.challenge, 'AAAA', 'connection lost']) expect(lines.join('')).not.toContain(secret);
    });

    test('ten failed sign-ins from one address reach the failure limit; a successful one does not count', async () => {
      const device = new SoftwareAuthenticator(RP, ORIGIN);
      await add(device);
      const from = '198.51.100.9';
      const options = await post('/admin/passkeys/login/options', {}, { from });
      expect((await post('/admin/passkeys/login/verify', device.get(options.json as never), { from })).status).toBe(200);
      const statuses: number[] = [];
      for (let i = 0; i < 11; i++) statuses.push((await post('/admin/passkeys/login/verify', {}, { from })).status);
      expect(statuses).toEqual([...Array<number>(10).fill(401), 429]);
    });

    test('requests with a wrong origin do not use up the failed tries of the owner on the same network', async () => {
      const device = new SoftwareAuthenticator(RP, ORIGIN);
      await add(device);
      const from = '198.51.100.12';
      for (let i = 0; i < 12; i++) expect((await post('/admin/passkeys/login/verify', {}, { from, headers: { Origin: 'https://evil.example' } })).status).toBe(401);
      const options = await post('/admin/passkeys/login/options', {}, { from });
      expect((await post('/admin/passkeys/login/verify', device.get(options.json as never), { from })).status).toBe(200);
    });

    test('a flood of option requests never pushes out the owner, and one IPv6 network has one allowance', async () => {
      const device = new SoftwareAuthenticator(RP, ORIGIN);
      await add(device);
      const options = await post('/admin/passkeys/login/options', {}, { from: '203.0.113.5' });
      const flood: number[] = [];
      for (let i = 1; i <= 70; i++) flood.push((await post('/admin/passkeys/login/options', {}, { from: `2001:db8:1:1::${i.toString(16)}` })).status);
      expect(flood).toEqual([...Array<number>(60).fill(200), ...Array<number>(10).fill(429)]);
      expect(signIns.size).toBe(0);
      expect((await post('/admin/passkeys/login/verify', device.get(options.json as never), { from: '203.0.113.5' })).status).toBe(200);
    });

    test('the transports keep only the values that WebAuthn knows, for every shape a browser may send', async () => {
      for (const [sent, kept] of [['usb', []], [{ a: 1 }, []], [undefined, []], [[1, 'usb', 'x'.repeat(5_000), 'hybrid', 'usb', null], ['usb', 'hybrid']]] as const) {
        const response = new SoftwareAuthenticator(RP, ORIGIN).create((await post('/admin/api/passkeys/options')).json as never) as unknown as { response: Json };
        response.response.transports = sent;
        expect((await post('/admin/api/passkeys', { name: 'Key', response })).status, JSON.stringify(sent)?.slice(0, 40)).toBe(200);
        expect((await stored()).passkeys.at(-1)!.transports).toEqual([...kept]);
      }
    });

    test('a passkey without a tag of this owner token is ignored, also when its row was written by hand', async () => {
      const mine = new SoftwareAuthenticator(RP, ORIGIN);
      await add(mine, 'Mine');
      const good = await stored();
      const forger = new SoftwareAuthenticator(RP, ORIGIN);
      // The forger makes a real passkey on a server of its own, with another owner token, and copies it into this row.
      await engine.unsetConfig(PASSKEYS_CONFIG_KEY);
      await mount(ORIGIN, 'f'.repeat(64));
      await add(forger, 'Forged');
      const forged = (await stored()).passkeys[0]!;
      const log = spyOn(process.stderr, 'write').mockImplementation(() => true);
      try {
        for (const row of [forged, { ...forged, tag: good.passkeys[0]!.tag }, { ...good.passkeys[0]!, public_key: forged.public_key }, { ...good.passkeys[0]!, credential_id: forged.credential_id }]) {
          await writeRow(JSON.stringify({ version: 1, passkeys: [row] }));
          await mount();
          expect((await get('/admin/passkeys/status')).json).toEqual({ available: false });
          expect((await get('/admin/api/passkeys')).json.passkeys).toEqual([]);
          for (const device of [forger, mine]) expectRejected(await post('/admin/passkeys/login/verify', device.get({ challenge: Buffer.from(signIns.issue()).toString('base64url') })));
        }
        await writeRow(JSON.stringify({ version: 1, passkeys: [...good.passkeys, forged] }));
        await mount();
        expect((await get('/admin/api/passkeys')).json.passkeys.map((p: Json) => p.name)).toEqual(['Mine']);
        expect((await signIn(mine)).status).toBe(200);
        expect(log.mock.calls.filter(c => String(c[0]).includes('ignored')).length).toBeGreaterThan(0);
      } finally { log.mockRestore(); }
      // The next change takes the ignored passkey out of the row.
      expect((await stored()).passkeys.map(p => p.name)).toEqual(['Mine']);
    });

    for (const by of ['the owner on the new server', 'config unset'] as const) {
      test(`a sign-in on an old server never brings back a passkey that ${by} removed, and nobody signs in with it`, async () => {
        const stolen = new SoftwareAuthenticator(RP, ORIGIN);
        const added = await add(stolen, 'Stolen phone');
        // The old server has verified the answer and stands before its change. The removal comes first.
        let reached!: () => void; let open!: () => void;
        const at = new Promise<void>(r => { reached = r; }); const gate = new Promise<void>(r => { open = r; });
        const direct = engine;
        engine = new Proxy(direct, { get(target, key) {
          if (key === 'transaction') return async (...args: Parameters<BrainEngine['transaction']>) => { reached(); await gate; return target.transaction(...args); };
          const value = Reflect.get(target, key, target) as unknown;
          return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
        } });
        const old = await start().finally(() => { engine = direct; });
        try {
          const options = await send(old.base, 'POST', '/admin/passkeys/login/options');
          const signing = send(old.base, 'POST', '/admin/passkeys/login/verify', stolen.get(options.json as never));
          await at;
          if (by === 'config unset') await engine.unsetConfig(PASSKEYS_CONFIG_KEY);
          else expect((await post('/admin/api/passkeys/remove', { id: added.json.id })).status).toBe(200);
          open();
          expectRejected(await signing);
          expect((await stored()).passkeys).toEqual([]);
          expect((await get('/admin/passkeys/status')).json).toEqual({ available: false });
        } finally { open(); await shut(old.server); }
      });
    }

    test('unset removes the row while a change holds it: the change never writes it back', async () => {
      const device = new SoftwareAuthenticator(RP, ORIGIN);
      await add(device);
      const options = await Promise.all(Array.from({ length: 6 }, () => post('/admin/passkeys/login/options')));
      await Promise.all([...options.map(o => post('/admin/passkeys/login/verify', device.get(o.json as never))), engine.unsetConfig(PASSKEYS_CONFIG_KEY)]);
      expect((await stored()).passkeys).toEqual([]);
    });
  });

  describe(`owner passkeys through the complete server (${kind}, repo-less)`, () => {
    let engine: BrainEngine;
    let close: () => Promise<void>;
    let server: Server;
    let base = '';
    let token = '';
    const device = new SoftwareAuthenticator(RP, ORIGIN);
    beforeAll(async () => {
      if (kind === 'postgres') ({ engine, close } = await isolatedPersistencePostgres(process.env.DATABASE_URL!));
      else { engine = new PGLiteEngine(); await engine.connect({ engine: 'pglite' } as never); await engine.initSchema(); close = () => engine.disconnect(); }
      const app = express();
      ({ bootstrapToken: token } = await buildServeHttpApp(app, engine, { port: 0, tokenTtl: 3600, enableDcr: false, publicUrl: ORIGIN }));
      ({ server, base } = await listen(app));
    }, 120_000);
    afterAll(async () => { await shut(server); await close?.(); });

    test('a login-link session adds a passkey; the passkey session approves a waiting connection; sign out everywhere ends it', async () => {
      const link = await send(base, 'POST', '/admin/api/issue-magic-link', {}, { headers: { Authorization: `Bearer ${token}` } });
      const owner = sessionFrom(await send(base, 'GET', new URL(link.json.url).pathname))!;
      expect(owner).toBeDefined();
      const options = await send(base, 'POST', '/admin/api/passkeys/options', {}, { session: owner });
      expect((await send(base, 'POST', '/admin/api/passkeys', { name: 'Phone', response: device.create(options.json as never) }, { session: owner })).status).toBe(200);

      const sql = sqlQueryForEngine(engine);
      const callback = 'http://127.0.0.1:8989/oauth/callback';
      const { clientId } = await new GBrainOAuthProvider({ sql, transaction: fn => engine.transaction(tx => fn(sqlQueryForEngine(tx))) })
        .registerClientManual('waiting', ['authorization_code', 'refresh_token'], 'read', [callback], 'default', undefined, 'none');
      const authorize = await fetch(`${base}/authorize?${new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: callback, code_challenge: TEST_PKCE_CHALLENGE, code_challenge_method: 'S256', scope: 'read', state: 's' })}`, { redirect: 'manual' });
      const pending = new URL(authorize.headers.get('location')!, ORIGIN).searchParams.get('oauth_request')!;

      expect((await send(base, 'GET', '/admin/passkeys/status')).json).toEqual({ available: true });
      const loginOptions = await send(base, 'POST', '/admin/passkeys/login/options');
      const session = sessionFrom(await send(base, 'POST', '/admin/passkeys/login/verify', device.get(loginOptions.json as never)))!;
      const details = await send(base, 'GET', `/admin/api/oauth-requests/${pending}`, undefined, { session });
      expect(details.json.clientId).toBe(clientId);
      const approved = await send(base, 'POST', `/admin/api/oauth-requests/${pending}`, { decision: 'approve', csrf: details.json.csrf }, { session });
      expect(new URL(approved.json.redirectUrl).searchParams.get('code')).toBeTruthy();

      expect((await send(base, 'POST', '/admin/api/sign-out-everywhere', {}, { session: owner })).json.revoked_sessions).toBe(2);
      for (const ended of [session, owner]) expect((await send(base, 'GET', '/admin/api/passkeys', undefined, { session: ended })).status).toBe(401);
    });

    test('a new owner token ends every passkey that was added with the old one; a restart with the same token does not', async () => {
      const servers: Server[] = [];
      const run = async (ownerToken: string) => {
        const app = express();
        await withEnv({ GBRAIN_ADMIN_BOOTSTRAP_TOKEN: ownerToken }, () => buildServeHttpApp(app, engine, { port: 0, tokenTtl: 3600, enableDcr: false, publicUrl: ORIGIN }));
        const started = await listen(app);
        servers.push(started.server);
        return started.base;
      };
      const signInAt = async (at: string) => send(at, 'POST', '/admin/passkeys/login/verify', thief.get((await send(at, 'POST', '/admin/passkeys/login/options')).json as never));
      const [leaked, fresh] = ['leaked-owner-token-0123456789abcdefghij', 'rotated-owner-token-0123456789abcdefghi'];
      const thief = new SoftwareAuthenticator(RP, ORIGIN);
      await engine.unsetConfig(PASSKEYS_CONFIG_KEY);
      try {
        const first = await run(leaked);
        const session = sessionFrom(await send(first, 'POST', '/admin/login', { token: leaked }))!;
        const options = await send(first, 'POST', '/admin/api/passkeys/options', {}, { session });
        expect((await send(first, 'POST', '/admin/api/passkeys', { name: 'Phone', response: thief.create(options.json as never) }, { session })).status).toBe(200);
        const same = await run(leaked);
        expect((await signInAt(same)).status).toBe(200);
        const rotated = await run(fresh);
        expect((await send(rotated, 'GET', '/admin/passkeys/status')).json).toEqual({ available: false });
        expect((await send(rotated, 'POST', '/admin/passkeys/login/options')).json.code).toBe('passkeys_unavailable');
        expect((await send(rotated, 'POST', '/admin/login', { token: leaked })).status).toBe(401);
        expect((await send(rotated, 'POST', '/admin/login', { token: fresh })).status).toBe(200);
      } finally {
        for (const started of servers) await shut(started);
      }
    });

    test('a passkey flood from one address leaves the owner token usable from there', async () => {
      const from = '198.51.100.77';
      const refused: number[] = [];
      for (let i = 0; i < 70; i++) refused.push((await send(base, 'POST', '/admin/passkeys/login/verify', {}, { from })).status);
      expect(refused.at(-1)).toBe(429);
      expect((await send(base, 'POST', '/admin/login', { token }, { from })).status).toBe(200);
    });
  });
}

describe('gbrain config and the reserved passkey row', () => {
  let home = '';
  let cli: (...args: string[]) => Promise<{ code: number; text: string }>;
  /** Opens the database of the command line for one step. The two never hold it at the same time. */
  let database: (step: (engine: PGLiteEngine) => Promise<void>) => Promise<void>;
  beforeAll(async () => {
    home = realpathSync(mkdtempSync(join(tmpdir(), 'gbrain-passkey-cli-')));
    database = async step => {
      const engine = new PGLiteEngine();
      const found = [...new Bun.Glob('**/PG_VERSION').scanSync({ cwd: home, dot: true })].sort((a, b) => a.length - b.length)[0]!;
      await engine.connect({ engine: 'pglite', database_path: join(home, found.replace(/\/PG_VERSION$/, '')) } as never);
      try { await step(engine); } finally { await engine.disconnect(); }
    };
    cli = async (...args) => {
      const child = Bun.spawn([process.execPath, '--no-env-file', join(import.meta.dir, '..', 'src', 'cli.ts'), ...args], {
        cwd: home, stdout: 'pipe', stderr: 'pipe', env: { PATH: process.env.PATH!, HOME: home, GBRAIN_HOME: home, GBRAIN_SKIP_STARTUP_HOOKS: '1', CLAUDECODE: '1' },
      });
      const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
      return { code: await child.exited, text: out + err };
    };
    expect((await cli('init', '--pglite', '--no-embedding')).code).toBe(0);
  }, 120_000);
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  test('config set is refused, also for a process with an agent marker and --force; config unset removes the row', async () => {
    for (const force of [[], ['--force']]) {
      const set = await cli('config', 'set', PASSKEYS_CONFIG_KEY, '{"version":1,"passkeys":[]}', ...force);
      expect(set.code).not.toBe(0);
      expect(set.text).toContain('Only an owner session writes it');
      expect(set.text).not.toContain('Nothing in gbrain reads this');
    }
    await database(async engine => {
      expect(await engine.getConfig(PASSKEYS_CONFIG_KEY)).toBeNull();
      await expect(engine.setConfig(PASSKEYS_CONFIG_KEY, 'x')).rejects.toThrow('only an owner session');
      await withReservedConfigWrite(() => engine.setConfig(PASSKEYS_CONFIG_KEY, 'x'), [PASSKEYS_CONFIG_PREFIX]);
    });
    const unset = await cli('config', 'unset', PASSKEYS_CONFIG_KEY);
    expect(unset.code, unset.text).toBe(0);
    await database(async engine => { expect(await engine.getConfig(PASSKEYS_CONFIG_KEY)).toBeNull(); });
  }, 120_000);
});
