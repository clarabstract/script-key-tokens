import { SignJWT } from 'jose';
import { ScriptKeyError, type ScriptKey, type ScriptKeyName, type ScriptTokenOptions } from './api.ts';
import type { KeyMaterial } from './key-material.ts';
import { isScriptKeyName, readKeptKey } from './kept-key.ts';
import type { Machine } from './machine.ts';
import { Refusal } from './refusal.ts';

const DEFAULT_LIFETIME_SECONDS = 60;
const MOST_LIFETIME_SECONDS = 300;

/** `openScriptKey`, on a machine that tests can stand in for. */
export async function openKeyOn(machine: Machine, name: ScriptKeyName): Promise<ScriptKey> {
  if (!isScriptKeyName(name)) {
    throw new TypeError('A key name is 1 to 64 lowercase letters, digits and hyphens, the first of them a letter.');
  }
  let material: KeyMaterial;
  try {
    material = await readKeptKey(machine, name);
  } catch (error) {
    if (error instanceof Refusal) throw new ScriptKeyError(error.code as ScriptKeyError['code'], error.message);
    throw error;
  }
  // The only thing kept of the private half is this handle, in a
  // closure: no property leads to it, and it can't be exported.
  const signingKey = await material.signingKey();
  return Object.freeze({
    name,
    publicKey: material.publicKey,
    async signToken(options: ScriptTokenOptions): Promise<string> {
      const { issuer, audience, lifetimeSeconds = DEFAULT_LIFETIME_SECONDS } = options;
      requireText('issuer', issuer);
      requireText('audience', audience);
      if (!Number.isInteger(lifetimeSeconds) || lifetimeSeconds < 1 || lifetimeSeconds > MOST_LIFETIME_SECONDS) {
        throw new TypeError(`lifetimeSeconds must be a whole number from 1 to ${MOST_LIFETIME_SECONDS}.`);
      }
      const issuedAt = Math.floor(Date.now() / 1000);
      return new SignJWT()
        .setProtectedHeader({ alg: 'ES256', typ: 'JWT' })
        .setIssuer(issuer)
        .setAudience(audience)
        .setIssuedAt(issuedAt)
        .setExpirationTime(issuedAt + lifetimeSeconds)
        .sign(signingKey);
    },
  });
}

function requireText(what: string, value: unknown): void {
  if (typeof value !== 'string' || value === '') throw new TypeError(`${what} must be a non-empty string.`);
}
