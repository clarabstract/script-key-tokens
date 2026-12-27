// The parts of the Linux and macOS checks that read what the system
// says, on text and numbers written from its documentation and source.
// They run everywhere; the whole checks run in make-and-open.test.ts,
// on the system the tests are run on.
import assert from 'node:assert/strict';
import { userInfo } from 'node:os';
import { test } from 'node:test';
import {
  isMacVolumeLocal,
  linuxFileSystemType,
  refuseHomeMode,
  refuseItemMode,
  refuseMacHomeList,
  refuseMacItemList,
} from '../src/posix-machine.ts';

const notPrivate = { code: 'not-private' };
const rights = (mode: number, uid = 1000, link = false) => ({ mode, uid, isSymbolicLink: () => link });

test('modes and owners', () => {
  for (const mode of [0o40700, 0o40755, 0o40711]) refuseHomeMode('/home/me', rights(mode), 1000);
  refuseHomeMode('/home/me', rights(0o40755, 0), 1000);
  for (const wrong of [rights(0o40775), rights(0o40757), rights(0o41777), rights(0o40700, 1001)]) {
    assert.throws(() => refuseHomeMode('/home/me', wrong, 1000), notPrivate);
  }
  refuseItemMode('/k', rights(0o100600), 1000);
  for (const wrong of [
    rights(0o100640), rights(0o100604), rights(0o100601), rights(0o100600, 0), rights(0o100600, 1001), rights(0o120600, 1000, true),
  ]) {
    assert.throws(() => refuseItemMode('/k', wrong, 1000), notPrivate);
  }
});

test('the file system a Linux path is on', () => {
  const mountinfo = [
    '22 1 8:1 / / rw,relatime shared:1 - ext4 /dev/sda1 rw',
    '30 22 0:40 / /home rw - nfs4 server:/home rw',
    '31 30 8:2 / /home/me rw shared:2 master:1 - xfs /dev/sdb1 rw',
    '32 22 0:41 / /mnt/with\\040space rw - fuse.sshfs host: rw',
    '33 22 0:42 / /over rw - ext4 /dev/sdc1 rw',
    '34 33 0:43 / /over rw - cifs //server/share rw',
    '',
  ].join('\n');
  assert.equal(linuxFileSystemType(mountinfo, '/root/.script-key-tokens'), 'ext4');
  assert.equal(linuxFileSystemType(mountinfo, '/home/you/.script-key-tokens'), 'nfs4');
  assert.equal(linuxFileSystemType(mountinfo, '/home/me/.script-key-tokens'), 'xfs');
  assert.equal(linuxFileSystemType(mountinfo, '/home/me2'), 'nfs4');
  assert.equal(linuxFileSystemType(mountinfo, '/mnt/with space/x'), 'fuse.sshfs');
  assert.equal(linuxFileSystemType(mountinfo, '/over/x'), 'cifs');
  assert.equal(linuxFileSystemType('', '/'), undefined);
});

test('whether a macOS volume is local', () => {
  const df = (from: string, on: string) =>
    `Filesystem 512-blocks Used Available Capacity  Mounted on\n${from} 1942700360 900000000 1000000000    48%    ${on}\n`;
  const mount = [
    '/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)',
    '/dev/disk3s5 on /System/Volumes/Data (apfs, local, journaled, nobrowse)',
    '//me@server/home on /Volumes/home (smbfs, nodev, nosuid, mounted by me)',
    'thing@macfuse0 on /Volumes/fuse (macfuse, local, synchronous)',
    '/dev/disk5s1 on /Volumes/My Disk (apfs, local)',
    '',
  ].join('\n');
  assert.ok(isMacVolumeLocal(df('/dev/disk3s5', '/System/Volumes/Data'), mount));
  assert.ok(isMacVolumeLocal(df('/dev/disk5s1', '/Volumes/My Disk'), mount));
  assert.ok(!isMacVolumeLocal(df('//me@server/home', '/Volumes/home'), mount));
  assert.ok(!isMacVolumeLocal(df('thing@macfuse0', '/Volumes/fuse'), mount));
  assert.ok(!isMacVolumeLocal(df('/dev/disk9', '/gone'), mount));
  assert.ok(!isMacVolumeLocal('', mount));
});

test('macOS access lists', () => {
  const listing = (...lines: string[]) => ['drwx------+ 5 me  staff  160 Dec 27 09:00 .', ...lines, ''].join('\n');
  const me = `user:${userInfo().username}`;
  for (const fine of [listing(), listing(' 0: group:everyone deny delete'), listing(` 0: ${me} inherited allow read,write`)]) {
    refuseMacHomeList('/Users/me', fine);
    refuseMacItemList('/k', fine);
  }
  const reads = listing(' 0: group:everyone deny delete', ' 1: user:other allow list,search,readattr,file_inherit');
  refuseMacHomeList('/Users/me', reads);
  assert.throws(() => refuseMacItemList('/k', reads), notPrivate);
  for (const wrong of [
    listing(' 0: user:other inherited allow list,add_file'),
    listing(' 0: 01234567-89AB-CDEF-0123-456789ABCDEF allow delete_child'),
    listing('something else'),
  ]) {
    assert.throws(() => refuseMacHomeList('/Users/me', wrong), notPrivate);
    assert.throws(() => refuseMacItemList('/k', wrong), notPrivate);
  }
});
