import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { linkSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';
import { decodeProtectedHeader, importJWK, jwtVerify } from 'jose';
import { runMakeScriptKey } from '../src/command.ts';
import { ScriptKeyError, openScriptKey } from '../src/index.ts';
import { openKeyOn } from '../src/open-key.ts';
import { letEveryone, machineWithNewHome, onWindows, run } from './support/homes.ts';

const refusedWith = (code: string) => (error: unknown) => error instanceof ScriptKeyError && error.code === code;
const privateHalf = (file: string): string => JSON.parse(readFileSync(file, 'utf8')).d;
const keyFile = (folder: string, name: string) => path.join(folder, `key-${name}.json`);

test('makes a key, prints its public half only, and opens it to sign tokens that check out', async (t) => {
  const machine = machineWithNewHome(t);
  const made = await run(machine, 'nightly-import');
  assert.equal(made.stderr, '');
  assert.equal(made.exitCode, 0);
  assert.match(made.stdout, /^\{[^\n]*\}\n$/);
  const printed = JSON.parse(made.stdout);
  assert.deepEqual(Object.keys(printed), ['name', 'publicKey']);
  assert.deepEqual(Object.keys(printed.publicKey), ['kty', 'crv', 'x', 'y']);
  assert.deepEqual(readdirSync(machine.folder), ['key-nightly-import.json']);
  const d = privateHalf(keyFile(machine.folder, 'nightly-import'));

  const key = await openKeyOn(machine, 'nightly-import');
  assert.equal(key.name, 'nightly-import');
  assert.deepEqual(key.publicKey, printed.publicKey);
  assert.ok(!`${inspect(key, { showHidden: true, depth: 9 })}${JSON.stringify(key)}${made.stdout}`.includes(d));

  const before = Math.floor(Date.now() / 1000);
  const token = await key.signToken({ issuer: 'urn:nightly', audience: 'https://service.test/' });
  const { payload } = await jwtVerify(token, await importJWK(printed.publicKey, 'ES256'), { audience: 'https://service.test/' });
  assert.deepEqual(decodeProtectedHeader(token), { alg: 'ES256', typ: 'JWT' });
  assert.deepEqual(Object.keys(payload).sort(), ['aud', 'exp', 'iat', 'iss']);
  assert.equal(payload.iss, 'urn:nightly');
  assert.equal(payload.aud, 'https://service.test/');
  assert.ok(payload.iat! >= before && payload.iat! <= before + 5);
  assert.equal(payload.exp! - payload.iat!, 60);

  const longest = await jwtVerify(
    await key.signToken({ issuer: 'i', audience: 'a', lifetimeSeconds: 300 }),
    await importJWK(printed.publicKey, 'ES256'),
  );
  assert.equal(longest.payload.exp! - longest.payload.iat!, 300);

  for (const wrong of [
    { issuer: '', audience: 'a' },
    { issuer: 'i', audience: '' },
    { issuer: 'i', audience: ['a'] },
    { audience: 'a' },
    { issuer: 'i', audience: 'a', lifetimeSeconds: 0 },
    { issuer: 'i', audience: 'a', lifetimeSeconds: 301 },
    { issuer: 'i', audience: 'a', lifetimeSeconds: 1.5 },
    { issuer: 'i', audience: 'a', lifetimeSeconds: '60' },
    undefined,
  ]) {
    await assert.rejects(key.signToken(wrong as never), TypeError);
  }
});

test('keeps names that Windows takes for devices', async (t) => {
  const machine = machineWithNewHome(t);
  for (const name of ['con', 'nul', 'com1', 'a'.repeat(64)]) {
    const made = await run(machine, name);
    assert.equal(made.exitCode, 0, made.stderr);
    assert.deepEqual((await openKeyOn(machine, name)).publicKey, JSON.parse(made.stdout).publicKey);
  }
  assert.equal(readdirSync(machine.folder).length, 4);
});

test('replaces a key only when told to', async (t) => {
  const machine = machineWithNewHome(t);
  const first = await run(machine, 'job');
  const again = await run(machine, 'job');
  assert.equal(again.exitCode, 1);
  assert.equal(again.stdout, '');
  assert.match(again.stderr, /^key-exists: [^\n]+\n$/);
  const opened = await openKeyOn(machine, 'job');
  assert.deepEqual(opened.publicKey, JSON.parse(first.stdout).publicKey);

  const replaced = await run(machine, '--replace', 'job');
  assert.equal(replaced.exitCode, 0, replaced.stderr);
  assert.notEqual(replaced.stdout, first.stdout);
  assert.deepEqual((await openKeyOn(machine, 'job')).publicKey, JSON.parse(replaced.stdout).publicKey);
  // One opened before goes on with the old key.
  await jwtVerify(
    await opened.signToken({ issuer: 'i', audience: 'a' }),
    await importJWK(JSON.parse(first.stdout).publicKey, 'ES256'),
  );
  assert.equal((await run(machine, 'other', '--replace')).exitCode, 0);
});

test('two runs at once for one new name make one key', async (t) => {
  const machine = machineWithNewHome(t);
  const runs = await Promise.all([run(machine, 'job'), run(machine, 'job'), run(machine, 'job')]);
  assert.deepEqual(runs.map((one) => one.exitCode).sort(), [0, 1, 1], JSON.stringify(runs));
  for (const lost of runs.filter((one) => one.exitCode === 1)) assert.match(lost.stderr, /^key-exists: /);
  const won = runs.find((one) => one.exitCode === 0)!;
  assert.deepEqual((await openKeyOn(machine, 'job')).publicKey, JSON.parse(won.stdout).publicKey);
  assert.deepEqual(readdirSync(machine.folder), ['key-job.json']);
});

test('takes a key back when its public half could not be printed', async (t) => {
  const machine = machineWithNewHome(t);
  const failing = {
    stdout: () => Promise.reject(new Error('the disk is full')),
    stderr: async () => {},
  };
  assert.equal(await runMakeScriptKey(machine, ['job'], failing), 3);
  assert.deepEqual(readdirSync(machine.folder), []);
  await run(machine, 'job');
  const kept = readFileSync(keyFile(machine.folder, 'job'), 'utf8');
  assert.equal(await runMakeScriptKey(machine, ['job', '--replace'], failing), 3);
  assert.equal(readFileSync(keyFile(machine.folder, 'job'), 'utf8'), kept);
  assert.deepEqual(readdirSync(machine.folder), ['key-job.json']);
});

test('clears what a stopped run left, but not what a run still going has', async (t) => {
  const machine = machineWithNewHome(t);
  await run(machine, 'job');
  const stale = 'unfinished-00000000-0000-4000-8000-000000000001';
  const going = 'unfinished-00000000-0000-4000-8000-000000000002';
  for (const name of [stale, going]) writeFileSync(path.join(machine.folder, name), 'x');
  const long = new Date(Date.now() - 60 * 60 * 1000);
  utimesSync(path.join(machine.folder, stale), long, long);
  await run(machine, 'other');
  assert.deepEqual(readdirSync(machine.folder).sort(), ['key-job.json', 'key-other.json', going]);
});

test('refuses wrong arguments with exit code 2, before it looks at the machine', async (t) => {
  const machine = { ...machineWithNewHome(t), home: () => assert.fail('looked') };
  for (const args of [
    [], ['Job'], ['1job'], ['-job'], ['job_a'], ['a'.repeat(65)], ['job\n'], ['../job'], ['job', 'other'],
    ['job', '--force'], ['job', '--replace=yes'], ['--help'],
  ]) {
    const refused = await run(machine, ...args);
    assert.equal(refused.exitCode, 2, args.join(' '));
    assert.equal(refused.stdout, '');
    assert.notEqual(refused.stderr, '');
  }
});

test('says when there is no key, no home folder or a wrong name', async (t) => {
  const machine = machineWithNewHome(t);
  await assert.rejects(openKeyOn(machine, 'job'), refusedWith('no-key'));
  assert.deepEqual(readdirSync(machine.dir), []);
  await run(machine, 'other');
  await assert.rejects(openKeyOn(machine, 'job'), refusedWith('no-key'));
  for (const home of [undefined, '', path.join(machine.dir, 'gone')]) {
    const homeless = { ...machine, home: () => home };
    await assert.rejects(openKeyOn(homeless, 'job'), refusedWith('no-key'));
    assert.match((await run(homeless, 'job')).stderr, /^no-home: /);
  }
  for (const name of ['Job', '', '../job', 7, undefined]) await assert.rejects(openScriptKey(name as string), TypeError);
});

test('calls a key that is not whole damaged, and repeats nothing from it', async (t) => {
  const machine = machineWithNewHome(t);
  await run(machine, 'job');
  await run(machine, 'other');
  const file = keyFile(machine.folder, 'job');
  const whole = readFileSync(file, 'utf8');
  const other = readFileSync(keyFile(machine.folder, 'other'), 'utf8');
  const d = JSON.parse(whole).d as string;
  for (const text of [
    '', whole.slice(0, -10), whole.trimEnd(), `${whole} `, 'null', '{}', d,
    whole.replace(d, JSON.parse(other).d),
    whole.replace(d, `${d}=`),
    whole.replace(d, 'A'.repeat(43)),
    whole.replace(d, '_'.repeat(43)),
    'x'.repeat(5000),
  ]) {
    writeFileSync(file, text);
    await assert.rejects(openKeyOn(machine, 'job'), (error: unknown) => {
      assert.ok(refusedWith('damaged')(error), String(error));
      assert.ok(!inspect(error).includes(d));
      return true;
    });
  }
  assert.equal((await run(machine, 'job', '--replace')).exitCode, 0);
  await openKeyOn(machine, 'job');
});

test('refuses a key, folder or home folder that others have rights to', async (t) => {
  const machine = machineWithNewHome(t);
  await run(machine, 'job');
  await run(machine, 'other');
  letEveryone(machine.dir, 'read');
  await openKeyOn(machine, 'job');

  letEveryone(keyFile(machine.folder, 'job'), 'read');
  await assert.rejects(openKeyOn(machine, 'job'), refusedWith('not-private'));
  await openKeyOn(machine, 'other');
  const kept = readFileSync(keyFile(machine.folder, 'job'), 'utf8');
  assert.match((await run(machine, 'job', '--replace')).stderr, /^not-private: /);
  assert.equal(readFileSync(keyFile(machine.folder, 'job'), 'utf8'), kept);

  letEveryone(machine.folder, 'read');
  await assert.rejects(openKeyOn(machine, 'other'), refusedWith('not-private'));
  assert.match((await run(machine, 'new')).stderr, /^not-private: /);
  assert.deepEqual(readdirSync(machine.folder).sort(), ['key-job.json', 'key-other.json']);

  const exposed = machineWithNewHome(t);
  await run(exposed, 'job');
  letEveryone(exposed.dir, 'write');
  await assert.rejects(openKeyOn(exposed, 'job'), refusedWith('not-private'));
  assert.match((await run(exposed, 'new')).stderr, /^not-private: /);
});

test('takes a folder made by hand when nobody else has a right to it, and leaves it alone when someone has', async (t) => {
  const machine = machineWithNewHome(t);
  mkdirSync(machine.folder, { mode: 0o700 });
  assert.equal((await run(machine, 'job')).exitCode, 0);
  await openKeyOn(machine, 'job');

  const open = machineWithNewHome(t);
  mkdirSync(open.folder);
  letEveryone(open.folder, 'read');
  assert.match((await run(open, 'job')).stderr, /^not-private: /);
  assert.deepEqual(readdirSync(open.folder), []);
});

test('writes the private half only once the file for it has been checked', async (t) => {
  const machine = machineWithNewHome(t);
  const sizes: number[] = [];
  const watched: typeof machine = {
    ...machine,
    async check(paths) {
      for (const file of paths.files) sizes.push(statSync(file).size);
      if (paths.files.length > 0) throw new Error('refused here');
      await machine.check(paths);
    },
  };
  assert.equal((await run(watched, 'job')).exitCode, 3);
  assert.deepEqual(sizes, [0]);
  assert.deepEqual(readdirSync(machine.folder), []);
});

test('mends a run that was stopped just after its key was in place', async (t) => {
  const machine = machineWithNewHome(t);
  await run(machine, 'job');
  const left = path.join(machine.folder, 'unfinished-00000000-0000-4000-8000-000000000001');
  linkSync(keyFile(machine.folder, 'job'), left);
  await assert.rejects(openKeyOn(machine, 'job'), refusedWith('not-private'));
  const replaced = await run(machine, 'job', '--replace');
  assert.equal(replaced.exitCode, 0, replaced.stderr);
  assert.deepEqual(readdirSync(machine.folder), ['key-job.json']);
  await openKeyOn(machine, 'job');
});

test('as a process: prints on standard output alone, and takes the key back when that is closed', async (t) => {
  const machine = machineWithNewHome(t);
  const script = fileURLToPath(new URL('support/make-in-home.ts', import.meta.url));
  const made = spawnSync(process.execPath, [script, 'job'], { encoding: 'utf8', env: { ...process.env, TEST_HOME: machine.dir } });
  assert.equal(made.status, 0, made.stderr);
  assert.equal(made.stderr, '');
  assert.deepEqual((await openKeyOn(machine, 'job')).publicKey, JSON.parse(made.stdout).publicKey);

  const child = spawn(process.execPath, [script, 'other'], { env: { ...process.env, TEST_HOME: machine.dir } });
  child.stdout.destroy();
  const [status] = await once(child, 'exit');
  assert.equal(status, 3);
  assert.deepEqual(readdirSync(machine.folder), ['key-job.json']);
});

test('refuses links', async (t) => {
  const machine = machineWithNewHome(t);
  await run(machine, 'job');
  const file = keyFile(machine.folder, 'job');
  linkSync(file, path.join(machine.dir, 'second-name'));
  await assert.rejects(openKeyOn(machine, 'job'), refusedWith('not-private'));
  assert.match((await run(machine, 'job', '--replace')).stderr, /^not-private: /);

  const linked = machineWithNewHome(t);
  await run(linked, 'job');
  const elsewhere = path.join(linked.dir, 'elsewhere');
  renameSync(linked.folder, elsewhere);
  if (onWindows) execFileSync('cmd', ['/c', 'mklink', '/J', linked.folder, elsewhere]);
  else symlinkSync(elsewhere, linked.folder);
  await assert.rejects(openKeyOn(linked, 'job'), refusedWith('not-private'));
  assert.match((await run(linked, 'new')).stderr, /^not-private: /);
});

test('refuses a home folder that a sync program has marked as its own', async (t) => {
  const machine = machineWithNewHome(t);
  await run(machine, 'job');
  mkdirSync(path.join(machine.dir, '.dropbox.cache'));
  await assert.rejects(openKeyOn(machine, 'job'), refusedWith('synced-or-roaming'));
  assert.match((await run(machine, 'new')).stderr, /^synced-or-roaming: [^\n]+\n$/);
  assert.deepEqual(readdirSync(machine.folder), ['key-job.json']);
});
