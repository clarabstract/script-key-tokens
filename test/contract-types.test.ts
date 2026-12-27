// The type check is the test: the package has the approved contract's types.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type * as contract from '../spec/api.d.ts';
import * as built from '../src/index.ts';

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const same = <_T extends true>() => {};

test('exports what the contract has', () => {
  same<Same<typeof contract.openScriptKey, typeof built.openScriptKey>>();
  same<Same<contract.ScriptKey, built.ScriptKey>>();
  same<Same<contract.MakeScriptKeyCommand, built.MakeScriptKeyCommand>>();
  same<Same<contract.ScriptKeyRefusal, built.ScriptKeyRefusal>>();
  same<Same<contract.ScriptKeyError, built.ScriptKeyError>>();
  assert.deepEqual(Object.keys(built).sort(), ['ScriptKeyError', 'openScriptKey']);
});
