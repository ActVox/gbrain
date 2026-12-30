/**
 * Loads the WebAuthn library on first use (ActVox fork-only), so a server without passkeys never pays for the
 * certificate libraries behind it. Their dependency injection needs reflect-metadata first: in the compiled binary the
 * library's own import of it runs too late, and loading then fails.
 */
export async function loadWebAuthn() {
  await import('reflect-metadata');
  const [server, helpers] = await Promise.all([import('@simplewebauthn/server'), import('@simplewebauthn/server/helpers')]);
  return {
    generateRegistrationOptions: server.generateRegistrationOptions,
    verifyRegistrationResponse: server.verifyRegistrationResponse,
    generateAuthenticationOptions: server.generateAuthenticationOptions,
    verifyAuthenticationResponse: server.verifyAuthenticationResponse,
    decodeClientDataJSON: helpers.decodeClientDataJSON,
  };
}
