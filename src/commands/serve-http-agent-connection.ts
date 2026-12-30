/**
 * Connection state of each agent on the owner dashboard (ActVox fork-only), for GET /admin/api/agents.
 *
 * A browser client signs in through the owner and lives on its tokens, so its state follows the tokens. A machine
 * client or an API key can call at any time with its stored credential, so its state follows its use.
 */
export type AgentConnection = 'connected' | 'never' | 'signed_out' | 'idle' | 'revoked';

/** A machine client or key that made no request for this long shows as idle. */
const IDLE_AFTER_MS = 30 * 24 * 60 * 60_000;

export interface AgentConnectionInput {
  revoked: boolean;
  /** Null for an API key. */
  grantTypes: unknown;
  /** The latest expiry of an unexpired access or refresh token, in epoch seconds; postgres.js returns a BIGINT as a string. */
  tokenEndsAt: unknown;
  requests: number;
  lastUsedAt: unknown;
}

export function agentConnection(input: AgentConnectionInput, now: number = Date.now()): { connection: AgentConnection; sign_in_ends_at: string | null } {
  const state = (connection: AgentConnection, endsAt: string | null = null) => ({ connection, sign_in_ends_at: endsAt });
  if (input.revoked) return state('revoked');
  const used = input.requests > 0 || input.lastUsedAt != null;
  if (Array.isArray(input.grantTypes) && input.grantTypes.includes('authorization_code')) {
    const endsAt = input.tokenEndsAt == null ? 0 : Number(input.tokenEndsAt) * 1000;
    if (endsAt > now) return state('connected', new Date(endsAt).toISOString());
    return state(used ? 'signed_out' : 'never');
  }
  if (!used) return state('never');
  const lastUsed = input.lastUsedAt == null ? 0 : new Date(input.lastUsedAt as string | Date).getTime();
  return state(now - lastUsed <= IDLE_AFTER_MS ? 'connected' : 'idle');
}
