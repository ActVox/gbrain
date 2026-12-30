/**
 * Owner passkeys for `gbrain serve --http` (ActVox fork-only): a second way to open the owner session, next to the
 * bootstrap credential and the login link. It adds no new authority: a passkey opens the same cookie session.
 *
 * WebAuthn is verified by @simplewebauthn/server. The relying party id and the expected origin come only from the
 * configured public URL, never from a request header. User verification is required to add a passkey and to sign in.
 *
 * Passkeys live in one versioned config row (PASSKEYS_CONFIG_KEY). Only this module reads or writes it. The row holds
 * public keys and no secret, but it decides who the owner is. Three things protect it:
 * - The key is reserved (RESERVED_CONFIG_PREFIXES): `gbrain config set` refuses it, and `config unset` removes it.
 * - Each passkey carries a tag made with the owner token of this server. A passkey that somebody writes into the row
 *   without the owner token is ignored, and a new owner token ends every passkey.
 * - Each change reads and writes the row in one transaction under a lock, because a deploy runs two servers at a time.
 */
import express, { type Express, type Request, type RequestHandler, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { z } from 'zod';
import type { AuthenticationResponseJSON, AuthenticatorTransport, RegistrationResponseJSON } from '@simplewebauthn/server';
import { PASSKEYS_CONFIG_PREFIX, withReservedConfigWrite } from '../core/config-snapshot.ts';
import type { BrainEngine } from '../core/engine.ts';
import { audit } from './serve-http-access.ts';
import { clientNetwork } from './serve-http-client-network.ts';
import { CHALLENGE_TTL_MS, RegistrationChallenges, SignInChallenges } from './serve-http-passkey-challenges.ts';
import { loadWebAuthn } from './serve-http-webauthn.ts';
import type { ServeHttpContext } from './serve-http.ts';

export const PASSKEYS_CONFIG_KEY = 'admin.passkeys.v1';
export const MAX_PASSKEYS = 10;
export const FRESH_SESSION_MS = 15 * 60_000;
const SESSION_MS = 24 * 60 * 60_000;
const MAX_NAME_LENGTH = 60;
/** ES256 and RS256: every current phone, computer and security key supports one of them. */
const ALGORITHMS = [-7, -257];
const TRANSPORTS = new Set<string>(['usb', 'nfc', 'ble', 'smart-card', 'hybrid', 'internal', 'cable']);
/** Control characters, line separators and text-direction overrides, which can hide or reorder a name on the page. */
const UNSAFE_NAME = /[\p{Cc}\u2028\u2029\u202A-\u202E\u2066-\u2069]/u;

/**
 * The owner sessions (session id -> expiry), which also remember when each session was opened. The expiry alone cannot
 * tell the age: a password session lasts 24 hours and a login-link session lasts 7 days.
 */
export class AdminSessionMap extends Map<string, number> {
  private readonly opened = new Map<string, number>();
  constructor(private readonly now: () => number = Date.now) { super(); }
  override set(id: string, expiresAt: number): this {
    if (!this.has(id)) this.opened.set(id, this.now());
    return super.set(id, expiresAt);
  }
  override delete(id: string): boolean {
    this.opened.delete(id);
    return super.delete(id);
  }
  override clear(): void {
    this.opened.clear();
    super.clear();
  }
  openedAt(id: string): number | undefined { return this.opened.get(id); }
}

/** A session is fresh for 15 minutes after it was opened. A map that does not know the opening time is never fresh. */
export function isFreshSession(sessions: Map<string, number>, id: string, now: number): boolean {
  const openedAt = sessions instanceof AdminSessionMap && sessions.has(id) ? sessions.openedAt(id) : undefined;
  return openedAt !== undefined && now - openedAt <= FRESH_SESSION_MS;
}

/** The relying party of the configured public URL, or null when browsers cannot hold a passkey for it. */
export function passkeyRelyingParty(publicUrl: URL): { id: string; origin: string } | null {
  const host = publicUrl.hostname;
  if (isIP(host.replace(/^\[|\]$/g, '')) || host.endsWith('.')) return null;
  if (publicUrl.protocol !== 'https:' && !(publicUrl.protocol === 'http:' && host === 'localhost')) return null;
  return { id: host, origin: publicUrl.origin };
}

const passkeyDocument = z.object({
  version: z.literal(1),
  passkeys: z.array(z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    rp_id: z.string().min(1),
    credential_id: z.string().regex(/^[A-Za-z0-9_-]+$/),
    public_key: z.string().regex(/^[A-Za-z0-9_-]+$/),
    counter: z.number().int().nonnegative(),
    transports: z.array(z.string()),
    synced: z.boolean(),
    created_at: z.string(),
    last_used_at: z.string().nullable(),
    tag: z.string(),
  })),
});
type StoredPasskey = z.infer<typeof passkeyDocument>['passkeys'][number];

/** A refusal the owner may read. A refused sign-in never shows its code or message to the caller. */
class PasskeyRefusal extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

class PasskeyStore {
  private warned = '';
  private readonly tagKey: Buffer;
  /** `ownerTokenHash` never leaves the memory of the server, so only this server can make a tag. */
  constructor(private readonly engine: BrainEngine, ownerTokenHash: string) {
    this.tagKey = createHmac('sha256', Buffer.from(ownerTokenHash, 'hex')).update('gbrain-owner-passkey-tag-v1').digest();
  }

  /** Binds what a sign-in trusts (host, credential and public key) to the current owner token. */
  tag(passkey: Pick<StoredPasskey, 'rp_id' | 'credential_id' | 'public_key'>): string {
    return createHmac('sha256', this.tagKey).update(JSON.stringify([passkey.rp_id, passkey.credential_id, passkey.public_key])).digest('base64url');
  }

  private hasOwnTag(passkey: StoredPasskey): boolean {
    const [stored, expected] = [Buffer.from(passkey.tag), Buffer.from(this.tag(passkey))];
    return stored.length === expected.length && timingSafeEqual(stored, expected);
  }

  private warnOnce(text: string): void {
    if (text && text !== this.warned) process.stderr.write(`[passkeys] ${text}\n`);
    this.warned = text;
  }

  /** The passkeys of a stored row that carry a tag of the current owner token, or null when the row cannot be read. */
  private parse(raw: string | null): StoredPasskey[] | null {
    if (raw === null) return [];
    let value: unknown;
    try { value = JSON.parse(raw); } catch { value = undefined; }
    const parsed = passkeyDocument.safeParse(value);
    if (!parsed.success) {
      this.warnOnce(`the config row ${PASSKEYS_CONFIG_KEY} cannot be read, so no passkey is accepted. The row was not changed.`);
      return null;
    }
    const own = parsed.data.passkeys.filter(passkey => this.hasOwnTag(passkey));
    const ignored = parsed.data.passkeys.length - own.length;
    this.warnOnce(ignored ? `${ignored} stored passkey(s) were not added with the current owner token, so they are ignored. Add them again.` : '');
    return own;
  }

  async list(): Promise<StoredPasskey[]> { return this.parse(await this.engine.getConfig(PASSKEYS_CONFIG_KEY)) ?? []; }

  /**
   * Runs one change at a time, over all processes. `change` edits the list in place and throws to change nothing. The
   * advisory lock also covers a row that does not exist yet. The row lock makes `gbrain config unset` wait or win, so a
   * change never writes a removed row back. An unreadable row is refused, never replaced. Ignored passkeys leave the row.
   */
  update<T>(change: (passkeys: StoredPasskey[]) => T): Promise<T> {
    return this.engine.transaction(async tx => {
      await tx.executeRaw("SELECT pg_advisory_xact_lock(hashtextextended('gbrain:owner-passkeys', 0))");
      const [row] = await tx.executeRaw<{ value: string }>('SELECT value FROM config WHERE key = $1 FOR UPDATE', [PASSKEYS_CONFIG_KEY]);
      const passkeys = this.readable(this.parse(row?.value ?? null));
      const result = change(passkeys);
      await withReservedConfigWrite(() => tx.setConfig(PASSKEYS_CONFIG_KEY, JSON.stringify({ version: 1, passkeys })), [PASSKEYS_CONFIG_PREFIX]);
      return result;
    });
  }

  async listForChange(): Promise<StoredPasskey[]> { return this.readable(this.parse(await this.engine.getConfig(PASSKEYS_CONFIG_KEY))); }

  private readable(passkeys: StoredPasskey[] | null): StoredPasskey[] {
    if (passkeys === null) {
      throw new PasskeyRefusal(409, 'passkeys_unreadable', `The stored passkeys cannot be read, so nothing was changed. On the brain host, run gbrain config unset ${PASSKEYS_CONFIG_KEY}. Then add a passkey again.`);
    }
    return passkeys;
  }
}

function assertRoom(passkeys: StoredPasskey[]): void {
  if (passkeys.length >= MAX_PASSKEYS) throw new PasskeyRefusal(409, 'passkey_limit', `This brain already has ${MAX_PASSKEYS} passkeys. Remove one first.`);
}

function passkeyName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || [...name].length > MAX_NAME_LENGTH || UNSAFE_NAME.test(name) || !name.isWellFormed()) {
    throw new PasskeyRefusal(400, 'invalid_name', `Enter a name of 1 to ${MAX_NAME_LENGTH} characters, without control characters.`);
  }
  return name;
}

function findPasskey(passkeys: StoredPasskey[], id: unknown): StoredPasskey {
  const found = passkeys.find(p => p.id === id);
  if (!found) throw new PasskeyRefusal(404, 'passkey_not_found', 'This passkey does not exist. Reload the list.');
  return found;
}

const publicView = ({ id, name, created_at, last_used_at, synced }: StoredPasskey) => ({ id, name, created_at, last_used_at, synced });

/** The browser sends the transports as it likes. Only the values that WebAuthn knows are stored. */
function knownTransports(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((t): t is string => TRANSPORTS.has(t)))] : [];
}

/** The challenge that the browser signed, read before the answer is verified. */
async function signedChallenge(response: unknown): Promise<string> {
  const encoded = (response as { response?: { clientDataJSON?: unknown } } | null | undefined)?.response?.clientDataJSON;
  if (typeof encoded !== 'string') return '';
  const { decodeClientDataJSON } = await loadWebAuthn();
  try {
    const { challenge } = decodeClientDataJSON(encoded);
    return typeof challenge === 'string' ? challenge : '';
  } catch { return ''; }
}

/**
 * The CSRF gate and body parser of every passkey POST: the browser's Origin must be the public origin and the body must
 * be JSON. `refuse` writes the answer, so the public sign-in can give its one answer for every failure.
 */
function passkeyBody(origin: string, refuse: (res: Response, refusal: PasskeyRefusal) => void): RequestHandler {
  const parse = express.json();
  return function passkeyBody(req, res, next) {
    if (req.headers.origin !== origin) return refuse(res, new PasskeyRefusal(403, 'origin_rejected', 'Open the dashboard at its public address and try again.'));
    if (!req.is('application/json')) return refuse(res, new PasskeyRefusal(415, 'json_required', 'Send the request as application/json.'));
    parse(req, res, error => {
      if (error || !req.body || typeof req.body !== 'object') return refuse(res, new PasskeyRefusal(400, 'invalid_params', 'The request body is not a JSON object.'));
      next();
    });
  };
}

function sendRefusal(res: Response, { status, code, message }: PasskeyRefusal): void {
  res.status(status).json({ error: code, code, message });
}

function rejectSignIn(res: Response): void {
  res.status(401).json({ error: 'passkey_rejected', code: 'passkey_rejected', message: 'This passkey was not accepted. Try again, or sign in another way.' });
}

async function respond(res: Response, run: () => Promise<unknown>): Promise<void> {
  try {
    res.json(await run());
  } catch (error) {
    if (error instanceof PasskeyRefusal) return sendRefusal(res, error);
    // The cause stays out of the log: a library or driver message can quote request data.
    process.stderr.write('[passkeys] a passkey request failed: storage or server error\n');
    res.status(503).json({ error: 'administration_unavailable', code: 'administration_unavailable', message: 'Passkeys are temporarily unavailable. Reload the list before you try again.' });
  }
}

/**
 * The public passkey routes have their own allowance: 60 requests and 10 refused sign-ins per minute for one caller. If
 * somebody uses it up, the owner token and the login link still work.
 */
function createPasskeyLimiters() {
  const common = { windowMs: 60_000, standardHeaders: true, legacyHeaders: false, keyGenerator: (req: Request) => clientNetwork(req.ip),
    message: { error: 'rate_limited', code: 'rate_limited', message: 'Too many passkey requests. Wait, then try again, or sign in another way.' } };
  return {
    total: rateLimit({ ...common, max: 60 }),
    failures: rateLimit({ ...common, max: 10, skipSuccessfulRequests: true, requestWasSuccessful: (_req, res) => res.locals.ownerAuthenticated === true }),
  };
}

export function mountAdminPasskeys(app: Express, ctx: ServeHttpContext, options: { now?: () => number; registrations?: RegistrationChallenges; signIns?: SignInChallenges } = {}): void {
  const { engine, requireAdmin, adminSessions, adminCookie, issuerUrl, bootstrapHash } = ctx;
  const now = options.now ?? Date.now;
  const registrations = options.registrations ?? new RegistrationChallenges(now);
  const signIns = options.signIns ?? new SignInChallenges(now);
  const store = new PasskeyStore(engine, bootstrapHash);
  const passkeyLimits = createPasskeyLimiters();
  const party = passkeyRelyingParty(issuerUrl);
  const passkeyJson = passkeyBody(issuerUrl.origin, sendRefusal);
  const signInJson = passkeyBody(issuerUrl.origin, rejectSignIn);

  const usable = async () => party === null ? [] : (await store.list()).filter(p => p.rp_id === party.id);
  const sessionOf = (req: Request) => String(req.cookies?.gbrain_admin ?? '');
  const relyingParty = () => {
    if (!party) throw new PasskeyRefusal(409, 'passkeys_unsupported', 'Passkeys need a public https address with a host name.');
    return party;
  };
  const assertFresh = (req: Request) => {
    if (!isFreshSession(adminSessions, sessionOf(req), now())) {
      throw new PasskeyRefusal(403, 'fresh_sign_in_required', 'Sign in again, then add the passkey within 15 minutes.');
    }
  };

  /** Checks one sign-in and records its use. Throws on every failure; the caller gives one answer for all of them. */
  async function verifySignIn(response: AuthenticationResponseJSON): Promise<StoredPasskey> {
    const rp = relyingParty();
    const challenge = await signedChallenge(response);
    if (!signIns.isLive(challenge)) throw new PasskeyRefusal(401, 'challenge', '');
    const isThis = (p: StoredPasskey) => p.credential_id === response.id && p.rp_id === rp.id;
    const known = (await store.list()).find(isThis);
    if (!known) throw new PasskeyRefusal(401, 'unknown_passkey', '');
    const { verifyAuthenticationResponse } = await loadWebAuthn();
    const result = await verifyAuthenticationResponse({
      response, expectedChallenge: challenge, expectedOrigin: rp.origin, expectedRPID: rp.id, requireUserVerification: true,
      credential: { id: known.credential_id, publicKey: new Uint8Array(Buffer.from(known.public_key, 'base64url')), counter: known.counter },
    }).catch(() => null);
    if (!result?.verified) throw new PasskeyRefusal(401, 'verification', '');
    // Between the check above and this line another request may have used the same answer.
    if (!signIns.use(challenge)) throw new PasskeyRefusal(401, 'challenge', '');
    const { newCounter, credentialBackedUp } = result.authenticationInfo;
    return store.update(passkeys => {
      // The passkey may be gone since it was read: the owner removed it, or another server did. Then nobody signs in.
      const passkey = passkeys.find(p => isThis(p) && p.public_key === known.public_key);
      if (!passkey) throw new PasskeyRefusal(401, 'unknown_passkey', '');
      // A parallel sign-in may have moved the counter since the library checked it.
      if ((newCounter > 0 || passkey.counter > 0) && newCounter <= passkey.counter) throw new PasskeyRefusal(401, 'counter', '');
      return Object.assign(passkey, { counter: newCounter, synced: credentialBackedUp, last_used_at: new Date(now()).toISOString() });
    });
  }

  app.get('/admin/passkeys/status', passkeyLimits.total, async (_req, res) => {
    // A storage failure reads as "no passkey sign-in": the page then offers the other ways to sign in.
    res.json({ available: (await usable().catch(() => [])).length > 0 });
  });

  app.post('/admin/passkeys/login/options', passkeyLimits.total, passkeyJson, async (_req, res) => {
    await respond(res, async () => {
      const rp = relyingParty();
      if ((await usable()).length === 0) throw new PasskeyRefusal(409, 'passkeys_unavailable', 'No passkey is stored. Sign in another way.');
      const { generateAuthenticationOptions } = await loadWebAuthn();
      return generateAuthenticationOptions({ rpID: rp.id, challenge: signIns.issue(), timeout: CHALLENGE_TTL_MS, userVerification: 'required' });
    });
  });

  // A request with a wrong origin or body stops before the failure count, so it cannot use up the tries of the owner.
  app.post('/admin/passkeys/login/verify', passkeyLimits.total, signInJson, passkeyLimits.failures, async (req, res) => {
    let passkey: StoredPasskey;
    try {
      passkey = await verifySignIn(req.body as AuthenticationResponseJSON);
    } catch (error) {
      process.stderr.write(`[passkeys] sign-in refused: ${error instanceof PasskeyRefusal ? error.code : 'storage or server error'}\n`);
      rejectSignIn(res);
      return;
    }
    res.locals.ownerAuthenticated = true;
    const sessionId = randomBytes(32).toString('hex');
    adminSessions.set(sessionId, now() + SESSION_MS);
    await audit(engine, 'passkey_sign_in', { passkey: passkey.id, name: passkey.name });
    res.cookie('gbrain_admin', sessionId, adminCookie(req, SESSION_MS));
    res.json({ status: 'authenticated' });
  });

  app.get('/admin/api/passkeys', requireAdmin, async (req, res) => {
    await respond(res, async () => ({
      passkeys: (await store.list()).map(publicView),
      can_add: isFreshSession(adminSessions, sessionOf(req), now()),
      supported: party !== null,
    }));
  });

  app.post('/admin/api/passkeys/options', requireAdmin, passkeyJson, async (req, res) => {
    await respond(res, async () => {
      const rp = relyingParty();
      assertFresh(req);
      const passkeys = await store.listForChange();
      assertRoom(passkeys);
      const { generateRegistrationOptions } = await loadWebAuthn();
      return generateRegistrationOptions({
        rpName: 'GBrain', rpID: rp.id, userName: 'GBrain owner', userDisplayName: 'GBrain owner',
        // One owner per host: a fixed handle makes a device replace its old passkey instead of listing two.
        userID: new Uint8Array(createHash('sha256').update('gbrain-owner\0').update(rp.id).digest()),
        challenge: registrations.issue(sessionOf(req)), timeout: CHALLENGE_TTL_MS, attestationType: 'none',
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' }, supportedAlgorithmIDs: ALGORITHMS,
        excludeCredentials: passkeys.filter(p => p.rp_id === rp.id).map(p => ({ id: p.credential_id, transports: p.transports as AuthenticatorTransport[] })),
      });
    });
  });

  app.post('/admin/api/passkeys', requireAdmin, passkeyJson, async (req, res) => {
    await respond(res, async () => {
      const rp = relyingParty();
      assertFresh(req);
      // The name is checked before the challenge is used up, so the owner can correct it and send the same passkey.
      const name = passkeyName(req.body.name);
      const response = req.body.response as RegistrationResponseJSON;
      const challenge = await signedChallenge(response);
      const rejected = () => new PasskeyRefusal(400, 'passkey_rejected', 'The passkey could not be verified. Start again.');
      if (!registrations.take(challenge, sessionOf(req))) throw rejected();
      const { verifyRegistrationResponse } = await loadWebAuthn();
      const result = await verifyRegistrationResponse({
        response, expectedChallenge: challenge, expectedOrigin: rp.origin, expectedRPID: rp.id, requireUserVerification: true, supportedAlgorithmIDs: ALGORITHMS,
      }).catch(() => null);
      if (!result?.verified) throw rejected();
      const { credential, credentialBackedUp } = result.registrationInfo;
      const added = await store.update(passkeys => {
        assertFresh(req); // "sign out everywhere" may have ended the session meanwhile
        assertRoom(passkeys);
        if (passkeys.some(p => p.credential_id === credential.id)) throw new PasskeyRefusal(409, 'passkey_exists', 'This passkey is already stored.');
        const key = { rp_id: rp.id, credential_id: credential.id, public_key: Buffer.from(credential.publicKey).toString('base64url') };
        const passkey: StoredPasskey = {
          id: randomUUID(), name, ...key, counter: credential.counter, transports: knownTransports(credential.transports), synced: credentialBackedUp,
          created_at: new Date(now()).toISOString(), last_used_at: null, tag: store.tag(key),
        };
        passkeys.push(passkey);
        return passkey;
      });
      await audit(engine, 'passkey_add', { passkey: added.id, name: added.name, synced: added.synced });
      return publicView(added);
    });
  });

  app.post('/admin/api/passkeys/rename', requireAdmin, passkeyJson, async (req, res) => {
    await respond(res, async () => {
      const name = passkeyName(req.body.name);
      const renamed = await store.update(passkeys => Object.assign(findPasskey(passkeys, req.body.id), { name }));
      await audit(engine, 'passkey_rename', { passkey: renamed.id, name });
      return publicView(renamed);
    });
  });

  app.post('/admin/api/passkeys/remove', requireAdmin, passkeyJson, async (req, res) => {
    await respond(res, async () => {
      const removed = await store.update(passkeys => {
        const passkey = findPasskey(passkeys, req.body.id);
        passkeys.splice(passkeys.indexOf(passkey), 1);
        return passkey;
      });
      await audit(engine, 'passkey_remove', { passkey: removed.id, name: removed.name });
      return { id: removed.id, removed: true };
    });
  });
}
