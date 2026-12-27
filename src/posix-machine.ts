import { chmod, lstat, mkdir, readFile } from 'node:fs/promises';
import type { Stats } from 'node:fs';
import { userInfo } from 'node:os';
import path from 'node:path';
import type { Machine } from './machine.ts';
import { Refusal, errorCode, isDenied, notPrivate } from './refusal.ts';
import { runTool } from './run-tool.ts';
import { refuseSyncedFolder, synced } from './synced-folders.ts';

/** The file systems the contract takes for a local disk on Linux. */
const LOCAL_LINUX_TYPES = ['ext2', 'ext3', 'ext4', 'xfs', 'btrfs', 'zfs', 'f2fs', 'overlay', 'ecryptfs', 'tmpfs'];

/** What others may have in the access list of a macOS home folder: rights to read it, and how entries are handed down. */
const MAC_READ_WORDS = [
  'list', 'read', 'search', 'execute', 'readattr', 'readextattr', 'readsecurity', 'synchronize',
  'file_inherit', 'directory_inherit', 'limit_inherit', 'only_inherit',
];

export const posixMachine: Omit<Machine, 'home'> = {
  async check({ home, folder, folderIsThere, files }) {
    await refuseUnlessLocal(folder, folderIsThere ? folder : home);
    await refuseSyncedFolder(folder, {
      folders: [],
      dropboxInfoFiles: [path.join(home, '.dropbox', 'info.json')],
      googleDriveDatabases:
        process.platform === 'darwin'
          ? [path.join(home, 'Library', 'Application Support', 'Google', 'DriveFS', 'root_preference_sqlite.db')]
          : [],
    });

    const me = process.geteuid!();
    refuseHomeMode(home, await rightsOf(home), me);
    if (folderIsThere) refuseItemMode(folder, await rightsOf(folder), me);
    for (const file of files) refuseItemMode(file, await rightsOf(file), me);
    // On Linux the mode is enough: the group part of it is the most
    // that any entry of an access list can give.
    if (process.platform === 'darwin') {
      refuseMacHomeList(home, await macAccessList(home, '.'));
      if (folderIsThere) refuseMacItemList(folder, await macAccessList(folder, '.'));
      for (const file of files) refuseMacItemList(file, await macAccessList(path.dirname(file), `./${path.basename(file)}`));
    }
  },

  async makeFolder(folder) {
    try {
      await mkdir(folder, { mode: 0o700 });
    } catch (error) {
      if (errorCode(error) === 'EEXIST') return;
      if (isDenied(error)) {
        throw new Refusal('no-home', `This account can't write to its home folder, so ${folder} can't be made.`);
      }
      throw error;
    }
    // The umask can take rights from the owner too.
    await chmod(folder, 0o700);
    // Entries the home folder hands down. The folder is still empty.
    if (process.platform === 'darwin') {
      await runTool('/bin/chmod', ['-N', '.'], { cwd: folder, env: {} }).catch(() => {
        throw notPrivate(`The access list of ${folder} can't be set`);
      });
    }
  },
};

type Rights = Pick<Stats, 'mode' | 'uid'> & { isSymbolicLink(): boolean };

async function rightsOf(item: string): Promise<Rights> {
  try {
    return await lstat(item);
  } catch (error) {
    if (isDenied(error)) throw notPrivate(`The rights to ${item} can't be read`);
    throw error;
  }
}

export function refuseHomeMode(home: string, { mode, uid }: Rights, me: number): void {
  if (uid !== me && uid !== 0) throw notPrivate(`${home} belongs to another account`);
  if (mode & 0o022) throw notPrivate(`Other accounts can change what is in ${home}`);
}

export function refuseItemMode(item: string, rights: Rights, me: number): void {
  if (rights.isSymbolicLink()) throw notPrivate(`${item} is a link`);
  if (rights.uid !== me) throw notPrivate(`${item} belongs to another account`);
  if (rights.mode & 0o077) throw notPrivate(`Other accounts have rights to ${item}`);
}

async function refuseUnlessLocal(folder: string, nearest: string): Promise<void> {
  let local = false;
  try {
    if (process.platform === 'linux') {
      local = LOCAL_LINUX_TYPES.includes(linuxFileSystemType(await readFile('/proc/self/mountinfo', 'utf8'), folder) ?? '');
    } else if (process.platform === 'darwin') {
      local = isMacVolumeLocal(
        await runTool('/bin/df', ['-P', '.'], { cwd: nearest, env: {} }),
        await runTool('/sbin/mount', [], { env: {} }),
      );
    }
  } catch {
    // Not being able to tell counts as not local.
  }
  if (!local) throw synced(folder, "it isn't on a file system known to be a local disk");
}

/** The type of the file system a path is on, from the text of /proc/self/mountinfo. */
export function linuxFileSystemType(mountinfo: string, target: string): string | undefined {
  let best: { point: string; type: string } | undefined;
  for (const line of mountinfo.split('\n')) {
    const [before, after] = line.split(' - ');
    const escaped = before?.split(' ')[4];
    const type = after?.split(' ')[0];
    if (!escaped || !type) continue;
    const point = escaped.replace(/\\([0-7]{3})/g, (_, digits) => String.fromCharCode(parseInt(digits, 8)));
    const holds = target === point || target.startsWith(point.endsWith('/') ? point : `${point}/`);
    // Of two on the same point, the later one covers the earlier.
    if (holds && point.length >= (best?.point.length ?? 0)) best = { point, type };
  }
  return best?.type;
}

/** Whether macOS lists the volume that `df -P` names as local, and not as a FUSE one. */
export function isMacVolumeLocal(df: string, mount: string): boolean {
  const found = /^(.+?)\s+\d+\s+-?\d+\s+-?\d+\s+\d+%\s+(\/.*)$/.exec(df.trimEnd().split('\n').at(-1) ?? '');
  if (!found) return false;
  const start = `${found[1]} on ${found[2]} (`;
  const lines = mount.split('\n').filter((line) => line.startsWith(start));
  if (lines.length !== 1) return false;
  const [type, ...options] = lines[0]!.slice(start.length).replace(/\)$/, '').split(', ');
  return !/fuse/i.test(type ?? '') && options.includes('local');
}

// Run in the folder, with a name that needs no escaping, so that no
// path in the output can look like an entry of the list.
const macAccessList = async (cwd: string, name: string): Promise<string> => {
  try {
    return await runTool('/bin/ls', ['-lde', name], { cwd, env: {} });
  } catch {
    throw notPrivate(`The access list in ${cwd} can't be read`);
  }
};

interface MacEntry {
  readonly who: string;
  readonly allows: boolean;
  readonly rights: readonly string[];
}

function macEntries(item: string, listing: string): MacEntry[] {
  const [, ...lines] = listing.trimEnd().split('\n');
  return lines.map((line) => {
    const found = /^ \d+: (.+?)(?: inherited)? (allow|deny) (\S+)$/.exec(line);
    if (!found) throw notPrivate(`The access list of ${item} can't be understood`);
    return { who: found[1]!, allows: found[2] === 'allow', rights: found[3]!.split(',') };
  });
}

const isMe = ({ who }: MacEntry): boolean => who === `user:${userInfo().username}`;

export function refuseMacHomeList(home: string, listing: string): void {
  for (const entry of macEntries(home, listing)) {
    if (entry.allows && !isMe(entry) && !entry.rights.every((right) => MAC_READ_WORDS.includes(right))) {
      throw notPrivate(`${entry.who} can change what is in ${home}`);
    }
  }
}

export function refuseMacItemList(item: string, listing: string): void {
  for (const entry of macEntries(item, listing)) {
    if (entry.allows && !isMe(entry)) throw notPrivate(`${entry.who} has rights to ${item}`);
  }
}
