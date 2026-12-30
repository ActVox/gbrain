/**
 * Connection state on GET /admin/api/agents (serve-http-agent-connection.ts, ActVox fork-only).
 *
 * 1. Protects: a browser client shows as connected while it holds an unexpired access or refresh token, with the latest
 *    expiry; without one it is signed out, or never used. Machine clients and API keys follow their last use: 30 days.
 * 2. Fails when: an expired token counts, the earlier expiry is shown, a revoked row shows another state, a pruned log
 *    makes a used client look unused, or the raw join column reaches the response.
 * 3. Real seams: buildServeHttpApp over a real socket with rows in the real tables (PGLite, and Postgres when
 *    DATABASE_URL is set).
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import express from 'express';
import type { Server } from 'node:http';
import type { BrainEngine } from '../src/core/engine.ts';
import { PGLiteEngine } from '../src/core/pglite-engine.ts';
import { buildServeHttpApp } from '../src/commands/serve-http.ts';
import { testBackends } from './helpers/test-backends.ts';
import { isolatedPersistencePostgres } from './helpers/persistence-postgres.ts';

const DAY = 24 * 3600;
type Row = Record<string, unknown> & { name: string; connection: string; sign_in_ends_at: string | null };

for (const kind of testBackends()) {
  describe(`agent connection state (${kind}, repo-less)`, () => {
    let engine: BrainEngine;
    let close: () => Promise<void>;
    let server: Server;
    let rows: Row[] = [];
    const now = Math.floor(Date.now() / 1000);

    const client = async (name: string, grants: string, o: { tokens?: Array<[type: 'access' | 'refresh', expiresAt: number]>; usedDaysAgo?: number; revoked?: boolean } = {}) => {
      await engine.executeRaw(`INSERT INTO oauth_clients (client_id, client_name, redirect_uris, grant_types, scope, token_endpoint_auth_method, client_id_issued_at, deleted_at)
        VALUES ($1, $1, '{}', $2::text[], 'read', 'none', $3, CASE WHEN $4::boolean THEN now() END)`, [name, grants, now, o.revoked === true]);
      for (const [i, [type, expiresAt]] of (o.tokens ?? []).entries()) {
        await engine.executeRaw('INSERT INTO oauth_tokens (token_hash, token_type, client_id, scopes, expires_at) VALUES ($1, $2, $3, $4::text[], $5)', [`${name}-${i}`, type, name, '{read}', expiresAt]);
      }
      if (o.usedDaysAgo !== undefined) await use(name, o.usedDaysAgo);
    };
    const use = (name: string, daysAgo: number) => engine.executeRaw(`INSERT INTO mcp_request_log (token_name, agent_name, operation, latency_ms, status, created_at) VALUES ($1, $1, 'search', 1, 'success', now() - ($2 || ' days')::interval)`, [name, String(daysAgo)]);
    const key = (name: string, o: { usedDaysAgo?: number; revoked?: boolean } = {}) => engine.executeRaw(`INSERT INTO access_tokens (name, token_hash, last_used_at, revoked_at)
      VALUES ($1, $1, CASE WHEN $2::text IS NULL THEN NULL ELSE now() - ($2::text || ' days')::interval END, CASE WHEN $3::boolean THEN now() END)`, [name, o.usedDaysAgo === undefined ? null : String(o.usedDaysAgo), o.revoked === true]);

    beforeAll(async () => {
      if (kind === 'postgres') ({ engine, close } = await isolatedPersistencePostgres(process.env.DATABASE_URL!));
      else { engine = new PGLiteEngine(); await engine.connect({ engine: 'pglite' } as never); await engine.initSchema(); close = () => engine.disconnect(); }
      const app = express();
      const { bootstrapToken } = await buildServeHttpApp(app, engine, { port: 0, tokenTtl: 3600, enableDcr: false });
      server = app.listen(0, '127.0.0.1');
      await new Promise<void>(r => server.once('listening', () => r()));
      const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

      const browser = '{authorization_code,refresh_token}';
      await client('web-refresh-only', browser, { tokens: [['access', now - 60], ['refresh', now + 20 * DAY]], usedDaysAgo: 1 });
      await client('web-latest', browser, { tokens: [['refresh', now + 5 * DAY], ['access', now + 9 * DAY], ['refresh', now + 2 * DAY]] });
      await client('web-signed-out', browser, { tokens: [['access', now - 60], ['refresh', now - 30]], usedDaysAgo: 2 });
      await client('web-no-tokens', browser, { usedDaysAgo: 400 });
      await client('web-never', browser);
      await client('web-revoked', browser, { tokens: [['refresh', now + DAY]], usedDaysAgo: 0, revoked: true });
      await client('machine-active', '{client_credentials}', { usedDaysAgo: 29 });
      await client('machine-idle', '{client_credentials}', { tokens: [['access', now + DAY]], usedDaysAgo: 31 });
      await client('machine-never', '{client_credentials}', { tokens: [['access', now + DAY]] });
      await client('machine-pruned', '{client_credentials}');
      await engine.executeRaw(`INSERT INTO mcp_request_log_rollup (token_name, requests, last_used_at, pruned_through) VALUES ('machine-pruned', 7, now() - interval '100 days', now() - interval '100 days')`);
      await key('key-active', { usedDaysAgo: 3 });
      await key('key-idle', { usedDaysAgo: 45 });
      await key('key-never');
      await key('key-revoked', { usedDaysAgo: 1, revoked: true });

      const login = await fetch(`${base}/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: bootstrapToken }) });
      const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
      rows = await (await fetch(`${base}/admin/api/agents`, { headers: { Cookie: cookie } })).json() as Row[];
    }, 120_000);
    afterAll(async () => { server?.closeAllConnections(); await new Promise<void>(r => server ? server.close(() => r()) : r()); await close?.(); });

    const state = (name: string) => { const row = rows.find(r => r.name === name)!; return [row.connection, row.sign_in_ends_at]; };
    const iso = (seconds: number) => new Date(seconds * 1000).toISOString();

    test('a browser client follows its tokens and shows the latest expiry', () => {
      expect(state('web-refresh-only')).toEqual(['connected', iso(now + 20 * DAY)]);
      expect(state('web-latest')).toEqual(['connected', iso(now + 9 * DAY)]);
      expect(state('web-signed-out')).toEqual(['signed_out', null]);
      expect(state('web-no-tokens')).toEqual(['signed_out', null]);
      expect(state('web-never')).toEqual(['never', null]);
    });

    test('a machine client and an API key follow their last use, also after the log was pruned', () => {
      expect(state('machine-active')).toEqual(['connected', null]);
      expect(state('machine-idle')).toEqual(['idle', null]);
      expect(state('machine-never')).toEqual(['never', null]);
      expect(state('machine-pruned')).toEqual(['idle', null]);
      expect(state('key-active')).toEqual(['connected', null]);
      expect(state('key-idle')).toEqual(['idle', null]);
      expect(state('key-never')).toEqual(['never', null]);
    });

    test('revoked wins over everything, each agent has one row, and the join column stays inside', () => {
      expect(state('web-revoked')).toEqual(['revoked', null]);
      expect(state('key-revoked')).toEqual(['revoked', null]);
      expect(rows.length).toBe(14);
      for (const row of rows) expect(row).not.toHaveProperty('token_ends_at');
    });
  });
}
