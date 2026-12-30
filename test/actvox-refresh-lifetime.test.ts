/**
 * Refresh tokens outlive access tokens (refreshLifetimeSeconds in oauth-grants.ts, ActVox fork patch).
 *
 * 1. Protects: a client that renews only after its access token ended can still renew, also with --token-ttl 2592000
 *    (30 days, the production value) and with a per-client token_ttl, and each renewal moves both ends forward.
 * 2. Fails when: the access and refresh token of one pair end together (production clients were signed out exactly 30
 *    days after sign-in), the refresh lifetime has no upper bound, or a renewal widens the scopes.
 * 3. Real seams: OAuthGrants with a fake clock over the real tables (PGLite, and Postgres when DATABASE_URL is set).
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { BrainEngine } from '../src/core/engine.ts';
import { PGLiteEngine } from '../src/core/pglite-engine.ts';
import { GBrainOAuthProvider } from '../src/core/oauth-provider.ts';
import { OAuthGrants, refreshLifetimeSeconds } from '../src/core/oauth-grants.ts';
import { TOKEN_TTL_MAX_SECONDS } from '../src/core/grants/model.ts';
import { sqlQueryForEngine } from '../src/core/sql-query.ts';
import { hashToken } from '../src/core/utils.ts';
import { TEST_PKCE_CHALLENGE, TEST_PKCE_VERIFIER } from './helpers/oauth.ts';
import { testBackends } from './helpers/test-backends.ts';
import { isolatedPersistencePostgres } from './helpers/persistence-postgres.ts';

const DAY = 24 * 3600;
const CALLBACK = 'http://127.0.0.1:8989/oauth/callback';

test('the refresh lifetime is at least 30 days and twice the access lifetime, and at most 180 days', () => {
  const configured = 30 * DAY;
  expect(refreshLifetimeSeconds(3600, configured)).toBe(30 * DAY);
  expect(refreshLifetimeSeconds(20 * DAY, configured)).toBe(40 * DAY);
  expect(refreshLifetimeSeconds(30 * DAY, configured)).toBe(60 * DAY);
  expect(refreshLifetimeSeconds(TOKEN_TTL_MAX_SECONDS, configured)).toBe(180 * DAY);
  expect(refreshLifetimeSeconds(3600, 10_000 * DAY)).toBe(180 * DAY);
});

for (const kind of testBackends()) {
  describe(`refresh lifetime (${kind}, repo-less)`, () => {
    let engine: BrainEngine;
    let close: () => Promise<void>;
    let clock = 0;
    const transaction = <T>(fn: (sql: ReturnType<typeof sqlQueryForEngine>) => Promise<T>) => engine.transaction(tx => fn(sqlQueryForEngine(tx)));
    // The provider's own default refresh lifetime (30 days), with the clock under test.
    const grants = (tokenTtl: number) => new OAuthGrants({ sql: sqlQueryForEngine(engine), transaction, tokenTtl, refreshTtl: 30 * DAY, now: () => clock });
    const expiry = async (token: string) => Number((await engine.executeRaw<{ expires_at: string | number }>('SELECT expires_at FROM oauth_tokens WHERE token_hash = $1', [hashToken(token)]))[0]!.expires_at);

    beforeAll(async () => {
      if (kind === 'postgres') ({ engine, close } = await isolatedPersistencePostgres(process.env.DATABASE_URL!));
      else { engine = new PGLiteEngine(); await engine.connect({ engine: 'pglite' } as never); await engine.initSchema(); close = () => engine.disconnect(); }
    }, 60_000);
    afterAll(async () => { await close?.(); }, 30_000);

    async function signIn(name: string, g: OAuthGrants, clientTtl?: number) {
      const provider = new GBrainOAuthProvider({ sql: sqlQueryForEngine(engine), transaction });
      const { clientId } = await provider.registerClientManual(name, ['authorization_code', 'refresh_token'], 'read write', [CALLBACK], 'default', undefined, 'none');
      if (clientTtl !== undefined) await engine.executeRaw('UPDATE oauth_clients SET token_ttl = $2 WHERE client_id = $1', [clientId, clientTtl]);
      const id = await g.begin(clientId, { codeChallenge: TEST_PKCE_CHALLENGE, redirectUri: CALLBACK, scopes: ['read'] });
      const code = new URL(await g.decide(id, true)).searchParams.get('code')!;
      return { clientId, tokens: await g.exchangeCode(clientId, code, TEST_PKCE_VERIFIER, CALLBACK) };
    }

    for (const { label, serverTtl, clientTtl, access } of [
      { label: 'server access lifetime of 30 days', serverTtl: 30 * DAY, clientTtl: undefined, access: 30 * DAY },
      { label: 'per-client access lifetime of 60 days', serverTtl: 3600, clientTtl: 60 * DAY, access: 60 * DAY },
      { label: 'per-client access lifetime above the cap', serverTtl: 3600, clientTtl: 400 * DAY, access: 90 * DAY },
    ]) {
      test(`${label}: a client renews after the access token ended, again and again`, async () => {
        clock = Date.now();
        const g = grants(serverTtl);
        let { clientId, tokens } = await signIn(label.replace(/\W+/g, '-'), g, clientTtl);
        expect(tokens.expires_in).toBe(access);
        for (let round = 0; round < 3; round++) {
          const accessEnds = await expiry(tokens.access_token);
          expect(await expiry(tokens.refresh_token!) - accessEnds).toBeGreaterThanOrEqual(access);
          clock = (accessEnds + 2 * DAY) * 1000; // the access token ended two days ago
          const renewed = await g.refresh(clientId, tokens.refresh_token!);
          expect(renewed.scope).toBe('read');
          expect(await expiry(renewed.access_token)).toBe(Math.floor(clock / 1000) + access);
          expect(await expiry(renewed.refresh_token!)).toBe(Math.floor(clock / 1000) + 2 * access);
          tokens = renewed;
        }
        await expect(g.refresh(clientId, tokens.refresh_token!, ['read', 'write'])).rejects.toThrow('exceeds refresh token grant');
        clock = (await expiry(tokens.refresh_token!)) * 1000;
        await expect(g.refresh(clientId, tokens.refresh_token!)).rejects.toThrow('Refresh token expired');
      });
    }

    test('a short access lifetime keeps the 30-day refresh lifetime', async () => {
      clock = Date.now();
      const { tokens } = await signIn('short-access', grants(3600));
      expect(tokens.expires_in).toBe(3600);
      expect(await expiry(tokens.refresh_token!)).toBe(Math.floor(clock / 1000) + 30 * DAY);
    });
  });
}
