/**
 * Owner passkeys inside a real `bun build --compile` binary, the form production runs (ActVox fork-only).
 *
 * 1. Protects: serve-http-webauthn.ts loads the WebAuthn library in the compiled binary and verifies there.
 * 2. Fails when: the library is imported without reflect-metadata first ("tsyringe requires a reflect polyfill"). Under
 *    plain Bun that import order works, so every other test stays green while passkeys fail in production.
 * 3. Real seams: the release build flags of package.json `build`; the binary runs with no network.
 */
import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('the compiled binary loads the WebAuthn library, adds a passkey and verifies a sign-in', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gbrain-passkey-build-'));
  const out = join(dir, 'harness');
  try {
    execFileSync('bun', ['build', '--compile', '--bytecode', '--format=esm', '--no-compile-autoload-bunfig', `--outfile=${out}`, join(import.meta.dir, 'helpers', 'webauthn-compiled-harness.ts')], { encoding: 'utf-8', timeout: 180_000 });
    expect(execFileSync(out, [], { encoding: 'utf-8', timeout: 30_000, cwd: dir }).trim()).toBe('PASSKEY_OK');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
