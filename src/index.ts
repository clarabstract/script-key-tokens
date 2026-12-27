import { openKeyOn } from './open-key.ts';
import { thisMachine } from './machine.ts';
import type { ScriptKey, ScriptKeyName } from './api.ts';

export * from './api.ts';

/**
 * Opens a key this account made with `make-script-key`, on this
 * machine, after checking that it is still this account's alone. What
 * it gives keeps signing with the key as it was when opened.
 *
 * @throws {ScriptKeyError} When there is no key it may use.
 * @throws {TypeError} When `name` isn't a `ScriptKeyName`.
 */
export async function openScriptKey(name: ScriptKeyName): Promise<ScriptKey> {
  return openKeyOn(thisMachine, name);
}
