import { createECDH, generateKeyPairSync, webcrypto } from 'node:crypto';
import type { ScriptPublicKey } from './api.ts';

/** A private half as it is kept, and the public half worked out from it. */
export interface KeyMaterial {
  readonly text: string;
  readonly publicKey: ScriptPublicKey;
  /** A handle that signs and that nothing can read the private half out of. */
  signingKey(): Promise<webcrypto.CryptoKey>;
}

export function generateKeyMaterial(): KeyMaterial {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return fromPrivateHalf(privateKey.export({ format: 'jwk' }).d!);
}

/**
 * Reads what `generateKeyMaterial` made. Gives nothing for any other
 * text, and never says what was wrong, since the text holds a secret.
 */
export function parseKeyMaterial(text: string): KeyMaterial | undefined {
  try {
    const material = fromPrivateHalf(JSON.parse(text).d);
    // The public half in the text is only there to show damage: a
    // private half that lost a character or a bit no longer matches it.
    return material.text === text ? material : undefined;
  } catch {
    return undefined;
  }
}

function fromPrivateHalf(encoded: string): KeyMaterial {
  // Written the one way only, whatever way it was written before.
  const d = Buffer.from(encoded, 'base64url').toString('base64url');
  // Working the point out from the private half, never reading it, is
  // what makes the public half the one that this really signs for.
  const curve = createECDH('prime256v1');
  curve.setPrivateKey(d, 'base64url');
  const point = curve.getPublicKey();
  const publicKey: ScriptPublicKey = Object.freeze({
    kty: 'EC',
    crv: 'P-256',
    x: point.subarray(1, 33).toString('base64url'),
    y: point.subarray(33).toString('base64url'),
  });
  return {
    text: `${JSON.stringify({ ...publicKey, d })}\n`,
    publicKey,
    signingKey: () =>
      webcrypto.subtle.importKey(
        'jwk',
        { ...publicKey, d },
        { name: 'ECDSA', namedCurve: 'P-256' },
        false,
        ['sign'],
      ),
  };
}
