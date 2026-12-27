import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ScriptKeyError, openScriptKey } from '../src/index.ts';
import { thisMachine } from '../src/machine.ts';

// Nothing here makes a key in the real home folder. The tests of
// keeping one use the command's insides with a home folder of their own.

const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const command = fileURLToPath(new URL(`../${packageJson.bin['make-script-key']}`, import.meta.url));

test('the built command refuses wrong arguments', () => {
  assert.match(readFileSync(command, 'utf8'), /^#!\/usr\/bin\/env node\n/);
  const refused = spawnSync(process.execPath, [command, 'Not A Name'], { encoding: 'utf8' });
  assert.equal(refused.status, 2);
  assert.equal(refused.stdout, '');
  assert.match(refused.stderr, /^The name must be [^\n]+\n$/);
});

test('HOME and USERPROFILE do not move the home folder', (t) => {
  const before = { HOME: process.env['HOME'], USERPROFILE: process.env['USERPROFILE'] };
  t.after(() => {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const recorded = userInfo().homedir;
  process.env['HOME'] = process.env['USERPROFILE'] = path.resolve('elsewhere');
  assert.equal(thisMachine.home(), recorded);
});

test('openScriptKey looks for the key of the account that runs it', async () => {
  await assert.rejects(
    openScriptKey(`t${randomUUID()}`),
    (error) => error instanceof ScriptKeyError && error.name === 'ScriptKeyError' && error.code === 'no-key',
  );
});
