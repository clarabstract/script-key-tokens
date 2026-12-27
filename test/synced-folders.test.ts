import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { isInside, refuseSyncedFolder } from '../src/synced-folders.ts';
import { machineWithNewHome } from './support/homes.ts';

const none = { folders: [], dropboxInfoFiles: [], googleDriveDatabases: [] };
const refused = { code: 'synced-or-roaming' };

test('a folder is inside itself and what holds it, and not next to it', () => {
  const at = (...parts: string[]) => path.resolve('/', ...parts);
  assert.ok(isInside(at('a', 'b'), at('a', 'b')));
  assert.ok(isInside(at('a', 'b'), at('a')));
  assert.ok(isInside(at('a', '..b'), at('a')));
  assert.ok(isInside(at('a'), at('/')));
  assert.ok(!isInside(at('a'), at('a', 'b')));
  assert.ok(!isInside(at('ab'), at('a')));
  assert.ok(!isInside(at('a'), 'a'));
  if (process.platform === 'win32') {
    assert.ok(isInside('C:\\Users\\Me\\x', 'c:\\users\\me\\'));
    assert.ok(!isInside('C:\\Users', 'D:\\'));
  }
});

test('refuses a folder the system names as synced, and one Dropbox names', async (t) => {
  const { dir } = machineWithNewHome(t);
  const home = path.join(dir, 'synced', 'home');
  mkdirSync(home, { recursive: true });
  const info = path.join(dir, 'info.json');
  await refuseSyncedFolder(home, { ...none, folders: [path.join(dir, 'other')], dropboxInfoFiles: [info] });
  await assert.rejects(refuseSyncedFolder(home, { ...none, folders: [path.join(dir, 'synced')] }), refused);

  writeFileSync(info, JSON.stringify({ personal: { path: path.join(dir, 'Dropbox'), host: 1 } }));
  await refuseSyncedFolder(home, { ...none, dropboxInfoFiles: [info] });
  writeFileSync(info, JSON.stringify({ personal: { path: path.join(dir, 'Dropbox') }, business: { path: path.join(dir, 'synced') } }));
  await assert.rejects(refuseSyncedFolder(home, { ...none, dropboxInfoFiles: [info] }), refused);
  for (const unreadable of ['{', '{"personal":{}}', 'null']) {
    writeFileSync(info, unreadable);
    await assert.rejects(refuseSyncedFolder(home, { ...none, dropboxInfoFiles: [info] }), refused);
  }
});

test('refuses a folder Google Drive copies, also while its database is open', async (t) => {
  const { dir } = machineWithNewHome(t);
  const file = path.join(dir, 'root_preference_sqlite.db');
  const records = { ...none, googleDriveDatabases: [file] };
  const home = path.join(dir, 'home');
  await refuseSyncedFolder(home, records);

  // The two tables as Drive for desktop has them, with the columns read here.
  const drive = new DatabaseSync(file);
  drive.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE media (media_id TEXT PRIMARY KEY, last_mount_point TEXT NOT NULL);
    CREATE TABLE roots (root_id INTEGER PRIMARY KEY, media_id TEXT NOT NULL, root_path TEXT NOT NULL, last_seen_absolute_path TEXT NOT NULL);`);
  const add = drive.prepare('INSERT INTO roots (media_id, root_path, last_seen_absolute_path) VALUES (?, ?, ?)');
  add.run('m', 'Shows', path.join(dir, 'Shows'));
  await refuseSyncedFolder(home, records);
  add.run('m', 'home', home);
  await assert.rejects(refuseSyncedFolder(home, records), refused);
  const stopped = path.join(dir, 'stopped.db');
  for (const end of ['', '-wal']) copyFileSync(`${file}${end}`, `${stopped}${end}`);
  await assert.rejects(refuseSyncedFolder(path.join(dir, 'x'), { ...none, googleDriveDatabases: [stopped] }), refused);
  assert.ok(!existsSync(`${stopped}-shm`));
  drive.close();
  await assert.rejects(refuseSyncedFolder(home, records), refused);

  writeFileSync(file, 'not a database, or not one this knows');
  await assert.rejects(refuseSyncedFolder(home, records), refused);
});
