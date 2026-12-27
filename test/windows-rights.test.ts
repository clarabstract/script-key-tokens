import assert from 'node:assert/strict';
import { test } from 'node:test';
import { refuseWindowsReport, type WindowsReport, type WindowsRights } from '../src/windows-machine.ts';

const ME = 'S-1-5-21-1-2-3-1001';
const EVERYONE = 'S-1-1-0';
const FULL = 0x1f01ff;
const READ = 0x1200a9;

const allow = (sid: string, mask: number) => ({ kind: 'AccessAllowed', sid, mask });
const item = (changes: Partial<WindowsRights> = {}): WindowsRights => ({
  path: 'C:\\x',
  link: false,
  owner: ME,
  entries: [allow(ME, FULL), allow('S-1-5-18', FULL), allow('S-1-5-32-544', FULL)],
  ...changes,
});
const report = (changes: Partial<WindowsReport> = {}): WindowsReport => ({
  me: ME,
  driveType: 'Fixed',
  fileSystem: 'NTFS',
  mountedOnFolder: false,
  profileRoams: false,
  syncedFolders: [],
  appData: [],
  home: item(),
  folder: item(),
  files: [item()],
  ...changes,
});
const check = (changes: Partial<WindowsReport>) => () => refuseWindowsReport(report(changes), 'C:\\x');
const entries = (...more: NonNullable<WindowsRights['entries']>) => [allow(ME, FULL), ...more];

test('takes what is this account’s alone', () => {
  check({})();
  check({ folder: null, files: [] })();
  check({ home: item({ owner: 'S-1-5-32-544' }), folder: item({ owner: 'S-1-5-18' }) })();
  check({ home: item({ entries: entries(allow(EVERYONE, READ), allow(EVERYONE, 0x80000000 | 0), allow('S-1-3-0', 0x10000000)) }) })();
  check({ folder: item({ entries: entries({ kind: 'AccessDenied', sid: EVERYONE, mask: FULL }) }) })();
});

test('refuses drives that are not fixed, and profiles that roam or may', () => {
  for (const driveType of ['Network', 'Removable', 'Unknown', 'NoRootDirectory']) {
    assert.throws(check({ driveType }), { code: 'synced-or-roaming' });
  }
  assert.throws(check({ fileSystem: 'FUSE-sshfs' }), { code: 'synced-or-roaming' });
  assert.throws(check({ mountedOnFolder: true }), { code: 'synced-or-roaming' });
  assert.throws(check({ profileRoams: true }), { code: 'synced-or-roaming' });
  assert.throws(check({ profileRoams: null }), { code: 'synced-or-roaming' });
});

test('refuses a home folder that others can change', () => {
  for (const mask of [0x2, 0x4, 0x10, 0x40, 0x100, 0x10000, 0x40000, 0x80000, 0x10000000, 0x40000000, READ | 0x2]) {
    assert.throws(check({ home: item({ entries: entries(allow(EVERYONE, mask)) }) }), { code: 'not-private' }, String(mask));
  }
  for (const home of [
    { owner: EVERYONE }, { owner: null }, { entries: null }, { link: true },
    { entries: entries({ kind: 'unknown', sid: null, mask: 0 }) },
  ]) {
    assert.throws(check({ home: item(home) }), { code: 'not-private' });
  }
});

test('refuses a folder or key that others have any right to', () => {
  for (const changes of [
    { owner: 'S-1-5-21-1-2-3-1002' }, { owner: null }, { entries: null }, { link: true },
    { entries: entries(allow(EVERYONE, 0x80)) },
    { entries: entries(allow('S-1-5-32-545', READ)) },
    { entries: entries({ kind: 'unknown', sid: null, mask: 0 }) },
  ]) {
    assert.throws(check({ folder: item(changes) }), { code: 'not-private' });
    assert.throws(check({ files: [item(), item(changes)] }), { code: 'not-private' });
  }
});
