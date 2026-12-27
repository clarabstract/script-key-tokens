import { lstat, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Refusal, isMissing } from './refusal.ts';

/** Where the sync programs on this machine write down what they sync. */
export interface SyncRecords {
  /** Folders the system or a program's settings name outright. */
  readonly folders: readonly string[];
  /** Dropbox's `info.json`, wherever it may be. */
  readonly dropboxInfoFiles: readonly string[];
  /** Google Drive's `root_preference_sqlite.db`, wherever it may be. */
  readonly googleDriveDatabases: readonly string[];
}

/** Refuses a folder inside one that OneDrive, Dropbox, Google Drive or iCloud Drive syncs. */
export async function refuseSyncedFolder(folder: string, records: SyncRecords): Promise<void> {
  const roots = [...records.folders];
  for (const file of records.dropboxInfoFiles) {
    roots.push(...(await readRecord('Dropbox', file, dropboxFolders)));
  }
  for (const file of records.googleDriveDatabases) {
    roots.push(...(await readRecord('Google Drive', file, googleDriveFolders)));
  }
  for (const root of roots) {
    if (isInside(folder, root) || isInside(folder, await followLinks(root))) {
      throw synced(folder, `it is inside ${root}, which a sync program copies to other places`);
    }
  }
  for (const ancestor of withAncestors(folder)) {
    const marker = await syncMarker(ancestor);
    if (marker) throw synced(folder, `it is inside ${ancestor}, which ${marker} syncs`);
  }
}

export const synced = (folder: string, why: string): Refusal =>
  new Refusal('synced-or-roaming', `A key can't be kept in ${folder}: ${why}. Use an account whose home folder is only on this machine.`);

async function readRecord(
  program: string,
  file: string,
  read: (file: string) => Promise<string[]>,
): Promise<string[]> {
  try {
    await stat(file);
  } catch (error) {
    if (isMissing(error)) return [];
  }
  try {
    return await read(file);
  } catch {
    throw new Refusal(
      'synced-or-roaming',
      `Can't tell which folders ${program} syncs, because ${file} can't be read. Start ${program} and try again or, if it is no longer used here, delete that file.`,
    );
  }
}

async function dropboxFolders(file: string): Promise<string[]> {
  const accounts = Object.values(JSON.parse(await readFile(file, 'utf8')) as object);
  return accounts.flatMap((account: { path: unknown; root_path?: unknown }) => {
    if (typeof account.path !== 'string') throw new TypeError('no path');
    return typeof account.root_path === 'string' ? [account.path, account.root_path] : [account.path];
  });
}

async function googleDriveFolders(file: string): Promise<string[]> {
  // Loaded only here: Node 22 prints a warning when it loads.
  const { DatabaseSync } = await import('node:sqlite');
  // While Drive runs, its newest changes can be in the -wal file, which
  // only an ordinary open reads. With none, "immutable" keeps SQLite
  // from making files of its own next to the database. It would make a
  // -shm file if Drive was stopped short and left a -wal without one,
  // so then this can't tell.
  const url = pathToFileURL(file);
  const wal = await stat(`${file}-wal`).catch(() => undefined);
  if (wal?.size) await stat(`${file}-shm`);
  else url.searchParams.set('immutable', '1');
  const database = new DatabaseSync(url, { readOnly: true });
  try {
    const rows = database
      .prepare('SELECT root_path, last_seen_absolute_path, last_mount_point FROM roots LEFT JOIN media USING (media_id)')
      .all() as Record<string, string | null>[];
    return rows.flatMap((row) => {
      const folders = [row['last_seen_absolute_path']];
      if (row['last_mount_point']) folders.push(path.join(row['last_mount_point'], row['root_path'] ?? ''));
      return folders.filter((folder): folder is string => !!folder && path.isAbsolute(folder));
    });
  } finally {
    database.close();
  }
}

const followLinks = (folder: string): Promise<string> => realpath(folder).catch(() => folder);

/** Whether `folder` is `root` or somewhere in it. */
export function isInside(folder: string, root: string): boolean {
  if (!path.isAbsolute(root)) return false;
  // Windows and macOS take names that differ only in case, and macOS
  // in how an accent is written, for the same.
  const fold = (name: string) => (process.platform === 'linux' ? name : name.normalize('NFC').toLowerCase());
  const way = path.relative(fold(root), fold(folder));
  return way === '' || (way !== '..' && !way.startsWith(`..${path.sep}`) && !path.isAbsolute(way));
}

function withAncestors(folder: string): string[] {
  const parent = path.dirname(folder);
  return parent === folder ? [folder] : [folder, ...withAncestors(parent)];
}

/** The program that has marked a folder as the top of what it syncs. */
async function syncMarker(folder: string): Promise<string | undefined> {
  // macOS keeps these two under every account's Library folder.
  if (process.platform === 'darwin') {
    if (/\/Library\/Mobile Documents$/i.test(folder)) return 'iCloud Drive';
    if (/\/Library\/CloudStorage$/i.test(folder)) return 'a cloud storage program';
  }
  if (await exists(path.join(folder, '.849C9593-D756-4E56-8D6E-42412F2A707B'))) return 'OneDrive';
  if (await exists(path.join(folder, '.dropbox.cache'))) return 'Dropbox';
  return undefined;
}

const exists = (file: string): Promise<boolean> =>
  lstat(file).then(
    () => true,
    () => false,
  );
