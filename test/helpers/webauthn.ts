/**
 * A software authenticator for the owner-passkey tests: it holds one P-256 key and answers the server's options the way
 * a browser does. Each override breaks one property of an otherwise valid answer.
 */
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { isoCBOR } from '@simplewebauthn/server/helpers';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');
const sha256 = (data: Uint8Array | string) => createHash('sha256').update(data).digest();

export interface AnswerOverrides {
  challenge?: string;
  origin?: string;
  rpId?: string;
  type?: string;
  userVerified?: boolean;
  counter?: number;
  /** Sign with this key instead of the authenticator's own key. */
  key?: KeyObject;
}

export class SoftwareAuthenticator {
  readonly credentialId = b64(randomBytes(32));
  private readonly keys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  constructor(private readonly rpId: string, private readonly origin: string, private readonly synced = true) {}

  private clientData(type: string, challenge: string, o: AnswerOverrides): Buffer {
    return Buffer.from(JSON.stringify({ type: o.type ?? type, challenge: o.challenge ?? challenge, origin: o.origin ?? this.origin, crossOrigin: false }));
  }

  private authData(o: AnswerOverrides, attested?: Uint8Array): Buffer {
    const flags = 0x01 | (o.userVerified === false ? 0 : 0x04) | (this.synced ? 0x18 : 0) | (attested ? 0x40 : 0);
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(o.counter ?? 0);
    return Buffer.concat([sha256(o.rpId ?? this.rpId), Buffer.from([flags]), counter, attested ?? new Uint8Array()]);
  }

  create(options: { challenge: string }, o: AnswerOverrides = {}): RegistrationResponseJSON {
    const jwk = this.keys.publicKey.export({ format: 'jwk' });
    const cose = new Map<number, number | Uint8Array>([[1, 2], [3, -7], [-1, 1], [-2, new Uint8Array(Buffer.from(jwk.x!, 'base64url'))], [-3, new Uint8Array(Buffer.from(jwk.y!, 'base64url'))]]);
    const id = Buffer.from(this.credentialId, 'base64url');
    const length = Buffer.alloc(2);
    length.writeUInt16BE(id.length);
    const authData = this.authData(o, Buffer.concat([Buffer.alloc(16), length, id, isoCBOR.encode(cose as never)]));
    const attestation = isoCBOR.encode(new Map<string, unknown>([['fmt', 'none'], ['attStmt', new Map()], ['authData', new Uint8Array(authData)]]) as never);
    return {
      id: this.credentialId, rawId: this.credentialId, type: 'public-key', clientExtensionResults: {}, authenticatorAttachment: 'platform',
      response: { clientDataJSON: b64(this.clientData('webauthn.create', options.challenge, o)), attestationObject: b64(attestation), transports: ['internal', 'hybrid'] },
    } as RegistrationResponseJSON;
  }

  get(options: { challenge: string }, o: AnswerOverrides = {}): AuthenticationResponseJSON {
    const clientData = this.clientData('webauthn.get', options.challenge, o);
    const authData = this.authData(o);
    return {
      id: this.credentialId, rawId: this.credentialId, type: 'public-key', clientExtensionResults: {}, authenticatorAttachment: 'platform',
      response: { clientDataJSON: b64(clientData), authenticatorData: b64(authData), signature: b64(sign('sha256', Buffer.concat([authData, sha256(clientData)]), o.key ?? this.keys.privateKey)) },
    } as AuthenticationResponseJSON;
  }
}
