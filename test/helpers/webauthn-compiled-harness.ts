/** Compiled by test/actvox-passkeys-compiled.serial.test.ts: adds a passkey and signs in with it, inside the binary. */
import { loadWebAuthn } from '../../src/commands/serve-http-webauthn.ts';
import { randomBytes } from 'node:crypto';

const rp = { id: 'brain.example', origin: 'https://brain.example' };
const { generateRegistrationOptions, verifyRegistrationResponse, generateAuthenticationOptions, verifyAuthenticationResponse, decodeClientDataJSON } = await loadWebAuthn();
// After the loader: the helper imports the library itself, and the loader's order is what this binary proves.
const { SoftwareAuthenticator } = await import('./webauthn.ts');
const device = new SoftwareAuthenticator(rp.id, rp.origin);
const challenge = () => new Uint8Array(randomBytes(32));
const expected = { expectedOrigin: rp.origin, expectedRPID: rp.id, requireUserVerification: true };

const creation = await generateRegistrationOptions({ rpName: 'GBrain', rpID: rp.id, userName: 'owner', challenge: challenge() });
const created = device.create(creation);
const registration = await verifyRegistrationResponse({ response: created, expectedChallenge: creation.challenge, ...expected });
const request = await generateAuthenticationOptions({ rpID: rp.id, challenge: challenge() });
const answer = device.get(request, { counter: 1 });
const signIn = await verifyAuthenticationResponse({ response: answer, expectedChallenge: request.challenge, ...expected, credential: registration.registrationInfo!.credential });
console.log(registration.verified && signIn.verified && decodeClientDataJSON(answer.response.clientDataJSON).challenge === request.challenge ? 'PASSKEY_OK' : 'PASSKEY_FAIL');
