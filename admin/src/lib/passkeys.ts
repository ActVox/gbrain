// ActVox fork: passkeys for the owner sign-in.
//
// The page changes base64url to bytes and back by itself, on every browser. It does
// not use PublicKeyCredential.parseCreationOptionsFromJSON and toJSON: iOS Safari has
// them only in its newest versions, and some password managers return a credential
// with no toJSON. One code path that works everywhere is safer than two, and it needs
// no new dependency.
import { ApiError, apiFetch } from '../api';

export interface Passkey { id: string; name: string; created_at: string; last_used_at: string | null; synced: boolean }
export interface PasskeyList { passkeys: Passkey[]; can_add: boolean; supported: boolean }

interface CredentialJson { id: string; type: 'public-key'; transports?: AuthenticatorTransport[] }
type CreationJson = Omit<PublicKeyCredentialCreationOptions, 'challenge' | 'user' | 'excludeCredentials'> & {
  challenge: string; user: { id: string; name: string; displayName: string }; excludeCredentials?: CredentialJson[];
};
type RequestJson = Omit<PublicKeyCredentialRequestOptions, 'challenge' | 'allowCredentials'> & { challenge: string; allowCredentials?: CredentialJson[] };

const post = (path: string, body: unknown) => apiFetch(path, { method: 'POST', body: JSON.stringify(body) });

export const passkeyApi = {
  status: (): Promise<{ available: boolean }> => apiFetch('/admin/passkeys/status'),
  list: (): Promise<PasskeyList> => apiFetch('/admin/api/passkeys'),
  rename: (id: string, name: string) => post('/admin/api/passkeys/rename', { id, name }),
  remove: (id: string) => post('/admin/api/passkeys/remove', { id }),
};

export function browserHasPasskeys(): boolean {
  return window.isSecureContext && typeof window.PublicKeyCredential === 'function' && typeof navigator.credentials?.get === 'function';
}

function toBytes(value: string): ArrayBuffer {
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '='));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}
function toText(value: ArrayBuffer): string {
  let binary = '';
  for (const byte of new Uint8Array(value)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const descriptor = ({ id, type, transports }: CredentialJson): PublicKeyCredentialDescriptor => ({ id: toBytes(id), type, ...(transports ? { transports } : {}) });
const common = (credential: PublicKeyCredential) => ({
  id: credential.id, rawId: toText(credential.rawId), type: credential.type,
  ...(credential.authenticatorAttachment ? { authenticatorAttachment: credential.authenticatorAttachment } : {}),
  clientExtensionResults: credential.getClientExtensionResults(),
});

export async function signInWithPasskey(): Promise<void> {
  const options = await post('/admin/passkeys/login/options', {}) as RequestJson;
  const credential = await navigator.credentials.get({ publicKey: {
    ...options, challenge: toBytes(options.challenge), allowCredentials: options.allowCredentials?.map(descriptor),
  } }) as PublicKeyCredential | null;
  if (!credential) throw new DOMException('No passkey was chosen.', 'NotAllowedError');
  const response = credential.response as AuthenticatorAssertionResponse;
  await post('/admin/passkeys/login/verify', { ...common(credential), response: {
    clientDataJSON: toText(response.clientDataJSON), authenticatorData: toText(response.authenticatorData), signature: toText(response.signature),
    ...(response.userHandle ? { userHandle: toText(response.userHandle) } : {}),
  } });
}

export async function addPasskey(name: string): Promise<Passkey> {
  const options = await post('/admin/api/passkeys/options', {}) as CreationJson;
  const credential = await navigator.credentials.create({ publicKey: {
    ...options, challenge: toBytes(options.challenge), user: { ...options.user, id: toBytes(options.user.id) },
    excludeCredentials: options.excludeCredentials?.map(descriptor),
  } }) as PublicKeyCredential | null;
  if (!credential) throw new DOMException('No passkey was made.', 'NotAllowedError');
  const response = credential.response as AuthenticatorAttestationResponse;
  return await post('/admin/api/passkeys', { name, response: { ...common(credential), response: {
    clientDataJSON: toText(response.clientDataJSON), attestationObject: toText(response.attestationObject),
    transports: response.getTransports?.() ?? [],
  } } }) as Passkey;
}

/** One plain sentence for each way a passkey step can end without a result. */
export function passkeyProblem(cause: unknown, step: 'sign-in' | 'add'): string {
  const name = cause instanceof Error ? cause.name : '';
  if (name === 'NotAllowedError' || name === 'AbortError') {
    return step === 'sign-in' ? 'The sign-in was cancelled or took too long. Try again.' : 'No passkey was added. The step was cancelled or took too long.';
  }
  if (name === 'InvalidStateError') return 'This device already has a passkey for this brain.';
  if (name === 'SecurityError') return 'This address cannot use passkeys. Open the brain at its public address.';
  if (name === 'NotSupportedError') return 'This device cannot make a passkey.';
  if (cause instanceof ApiError) {
    if (cause.status === 401 && step === 'sign-in') return 'This passkey was not accepted. Use another way to sign in.';
    if (cause.code === 'fresh_sign_in_required') return 'A new passkey needs a fresh sign-in. Sign in again, then add it.';
    return cause.message;
  }
  return 'The server did not answer. Check the connection and try again.';
}

/** The name that the "Add passkey" field starts with. A person can change it. */
export function deviceName(agent = navigator.userAgent, touchPoints = navigator.maxTouchPoints): string {
  if (/iPhone/.test(agent)) return 'iPhone';
  if (/iPad/.test(agent) || (/Macintosh/.test(agent) && touchPoints > 1)) return 'iPad';
  if (/Android/.test(agent)) return 'Android phone';
  if (/Macintosh/.test(agent)) return 'Mac';
  if (/Windows/.test(agent)) return 'Windows computer';
  return 'This device';
}

// After "Sign in again" the owner comes back to the page that asked for it.
const RETURN = 'gbrain.after-sign-in';
export function returnToSignInPage(): void { try { sessionStorage.setItem(RETURN, 'sign-in'); } catch { /* Then the Dashboard opens. */ } }
export function takeReturnPage(): 'sign-in' | undefined {
  try { const page = sessionStorage.getItem(RETURN); sessionStorage.removeItem(RETURN); return page === 'sign-in' ? page : undefined; } catch { return undefined; }
}
