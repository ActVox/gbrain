/** The challenges of the owner passkeys (serve-http-passkeys.ts, ActVox fork-only): short-lived, single use, in memory. */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const CHALLENGE_TTL_MS = 5 * 60_000;
const RANDOM_BYTES = 18;
const EXPIRY_BYTES = 6;
const SIGNED_BYTES = RANDOM_BYTES + EXPIRY_BYTES;

/**
 * Challenges to add a passkey: 32 random bytes, bound to one owner session. Only a signed-in owner can ask for one. A
 * full store drops its oldest entry.
 */
export class RegistrationChallenges {
  private readonly live = new Map<string, { expiresAt: number; session: string }>();
  constructor(private readonly now: () => number = Date.now, private readonly cap = 100) {}

  issue(session: string): Uint8Array<ArrayBuffer> {
    // Every entry lives equally long, so insertion order is expiry order.
    for (const [key, entry] of this.live) {
      if (entry.expiresAt > this.now() && this.live.size < this.cap) break;
      this.live.delete(key);
    }
    const bytes = new Uint8Array(randomBytes(32));
    this.live.set(Buffer.from(bytes).toString('base64url'), { expiresAt: this.now() + CHALLENGE_TTL_MS, session });
    return bytes;
  }

  /** Removes the challenge in every case; true only for a live challenge of this session. */
  take(challenge: string, session: string): boolean {
    const entry = this.live.get(challenge);
    this.live.delete(challenge);
    return entry !== undefined && entry.expiresAt > this.now() && entry.session === session;
  }

  get size(): number { return this.live.size; }
}

/**
 * Challenges to sign in. Anybody can ask for one, so the server stores nothing when it gives one out: a challenge is
 * random bytes and its end time, signed with a key of this process. A flood of requests therefore cannot push out the
 * challenge of the owner. Only a challenge that a verified sign-in used is remembered, until it ends.
 */
export class SignInChallenges {
  private readonly key = randomBytes(32);
  private readonly used = new Map<string, number>();
  constructor(private readonly now: () => number = Date.now) {}

  private sign(payload: Buffer): Buffer { return createHmac('sha256', this.key).update(payload).digest(); }

  issue(): Uint8Array<ArrayBuffer> {
    const payload = Buffer.alloc(SIGNED_BYTES);
    randomBytes(RANDOM_BYTES).copy(payload);
    payload.writeUIntBE(this.now() + CHALLENGE_TTL_MS, RANDOM_BYTES, EXPIRY_BYTES);
    return new Uint8Array(Buffer.concat([payload, this.sign(payload)]));
  }

  /** The end time of a challenge of this process that is live and not used, else null. */
  private endOf(challenge: string): number | null {
    const bytes = Buffer.from(challenge, 'base64url');
    // One text form only: the last character of base64url has spare bits, and another form would be a second use.
    if (bytes.length !== SIGNED_BYTES + 32 || bytes.toString('base64url') !== challenge) return null;
    const payload = bytes.subarray(0, SIGNED_BYTES);
    if (!timingSafeEqual(bytes.subarray(SIGNED_BYTES), this.sign(payload))) return null;
    const end = payload.readUIntBE(RANDOM_BYTES, EXPIRY_BYTES);
    return end > this.now() && !this.used.has(challenge) ? end : null;
  }

  isLive(challenge: string): boolean { return this.endOf(challenge) !== null; }

  /** Uses the challenge up. True only once for each live challenge. Call it after the answer is verified. */
  use(challenge: string): boolean {
    const end = this.endOf(challenge);
    if (end === null) return false;
    for (const [key, expiresAt] of this.used) if (expiresAt <= this.now()) this.used.delete(key);
    this.used.set(challenge, end);
    return true;
  }

  get size(): number { return this.used.size; }
}
