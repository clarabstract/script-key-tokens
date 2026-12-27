import { randomUUID } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { link, lstat, open, readdir, realpath, rename, rm, unlink } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import type { ScriptKeyName, ScriptPublicKey } from './api.ts';
import { generateKeyMaterial, parseKeyMaterial, type KeyMaterial } from './key-material.ts';
import type { Machine } from './machine.ts';
import { Refusal, errorCode, isDenied, isMissing, notPrivate } from './refusal.ts';
import { synced } from './synced-folders.ts';

const FOLDER = '.script-key-tokens';
/** More than any key takes. */
const MOST_KEY_BYTES = 1024;
/** The most of a replaced file that is held in memory, to put back if need be. It may be damaged, so not always a key. */
const MOST_OLD_BYTES = 1024 * 1024;
const UNFINISHED = /^unfinished-[0-9a-f-]{36}$/;
/** No run takes this long, so a file this old was left by one that was stopped. */
const STALE_AFTER_MS = 10 * 60 * 1000;

export const isScriptKeyName = (name: unknown): name is ScriptKeyName =>
  typeof name === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(name);

// Never the bare name: to Windows `con`, `nul` and `com1` are devices,
// with or without an extension.
const keyFile = (folder: string, name: ScriptKeyName): string => path.join(folder, `key-${name}.json`);

interface Home {
  readonly home: string;
  readonly folder: string;
}

/** The home folder with its links followed, or nothing when the account has none. */
async function findHome(machine: Machine): Promise<Home | undefined> {
  const recorded = machine.home();
  if (!recorded || !path.isAbsolute(recorded)) return undefined;
  let home: string;
  try {
    home = await realpath(recorded);
    if (!(await lstat(home)).isDirectory()) return undefined;
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw synced(recorded, "where it really is can't be found out");
  }
  return { home, folder: path.join(home, FOLDER) };
}

const look = async (item: string): Promise<BigIntStats | undefined> => {
  try {
    return await lstat(item, { bigint: true });
  } catch (error) {
    if (isMissing(error)) return undefined;
    if (isDenied(error)) throw notPrivate(`This account can't look at ${item}`);
    throw error;
  }
};

const sameFile = (one: BigIntStats, other: BigIntStats): boolean => one.dev === other.dev && one.ino === other.ino;

/** Checks everything about a kept key, then gives it. */
export async function readKeptKey(machine: Machine, name: ScriptKeyName): Promise<KeyMaterial> {
  const place = await findHome(machine);
  if (!place) throw new Refusal('no-key', "This account has no home folder, so it has no key. Run the script as the account that made the key.");
  const { home, folder } = place;
  const file = keyFile(folder, name);

  // A key replaced while it is being checked is checked again.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const folderStats = await look(folder);
    const before = folderStats && (await look(file));
    if (!before) {
      throw new Refusal('no-key', `This account has no key called ${name}. Make one with: make-script-key ${name}`);
    }
    if (folderStats.isSymbolicLink()) throw notPrivate(`${folder} is a link`);
    if (before.isSymbolicLink()) throw notPrivate(`${file} is a link`);
    if (!before.isFile()) throw damaged(name, file);
    const read = await readWhole(file, MOST_KEY_BYTES);
    await machine.check({ home, folder, folderIsThere: true, files: [file] });
    const after = await look(file);
    if (!after || !sameFile(read.stats, after)) continue;
    if (after.nlink !== 1n) throw notPrivate(`${file} has another name as well, a hard link`);
    const material = read.bytes && parseKeyMaterial(read.bytes.toString('utf8'));
    if (!material) throw damaged(name, file);
    return material;
  }
  throw new Error(`The key ${name} kept being replaced while it was opened.`);
}

const damaged = (name: ScriptKeyName, file: string): Refusal =>
  new Refusal('damaged', `What is kept in ${file} isn't a whole key. Make a new one with: make-script-key ${name} --replace`);

/**
 * Reads through one handle, so what is read and what is looked at are
 * one file. Gives no bytes when there are more than `most`.
 */
async function readWhole(file: string, most: number): Promise<{ stats: BigIntStats; bytes: Buffer | undefined }> {
  let handle;
  try {
    // Both flags are missing on Windows, where neither is needed.
    handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    if (isDenied(error) || errorCode(error) === 'ELOOP') throw notPrivate(`This account can't read ${file}`);
    throw error;
  }
  try {
    const stats = await handle.stat({ bigint: true });
    return { stats, bytes: stats.size <= most ? await handle.readFile() : undefined };
  } finally {
    await handle.close();
  }
}

export interface KeptKey {
  readonly publicKey: ScriptPublicKey;
  /** Puts back what was there before: the key that was replaced, or none. */
  undo(): Promise<void>;
}

/** Makes a key and keeps it. When it throws, what was kept before is as it was. */
export async function keepNewKey(machine: Machine, name: ScriptKeyName, replace: boolean): Promise<KeptKey> {
  const place = await findHome(machine);
  if (!place) throw new Refusal('no-home', 'This account has no home folder to keep a key in.');
  const { home, folder } = place;
  const file = keyFile(folder, name);

  const folderIsThere = !!(await look(folder));
  await machine.check({ home, folder, folderIsThere, files: [] });
  if (!folderIsThere) await machine.makeFolder(folder);

  await clearLeftovers(folder);
  let old: Buffer | undefined;
  const oldStats = await look(file);
  if (oldStats) {
    if (!replace) throw keyExists(name);
    if (oldStats.isSymbolicLink()) throw notPrivate(`${file} is a link`);
    if (!oldStats.isFile()) throw new Error(`${file} isn't a file, so it can't be replaced.`);
    if (oldStats.nlink !== 1n) throw notPrivate(`${file} has another name as well, a hard link`);
    old = (await readWhole(file, MOST_OLD_BYTES)).bytes;
    if (!old) throw new Error(`${file} is too large to be a key. Delete it by hand first.`);
  }

  const files = oldStats ? [file] : [];
  const fresh = generateKeyMaterial();
  await putInPlace(machine, { home, folder }, name, Buffer.from(fresh.text), { files, replace });
  return {
    publicKey: fresh.publicKey,
    async undo() {
      if (old === undefined) await unlink(file);
      else await putInPlace(machine, { home, folder }, name, old, { files: [], replace: true });
    },
  };
}

const keyExists = (name: ScriptKeyName): Refusal =>
  new Refusal('key-exists', `This account has a key called ${name} already. Choose another name, or replace that key with: make-script-key ${name} --replace`);

/**
 * Writes a key next to where it goes, checks it there, and moves it
 * into place whole.
 */
async function putInPlace(
  machine: Machine,
  { home, folder }: Home,
  name: ScriptKeyName,
  bytes: Buffer,
  { files, replace }: { files: readonly string[]; replace: boolean },
): Promise<void> {
  const file = keyFile(folder, name);
  const unfinished = path.join(folder, `unfinished-${randomUUID()}`);
  try {
    // An empty file first: the private half goes in only once the file
    // is known to be this account's alone.
    const handle = await open(unfinished, 'wx', 0o600);
    try {
      await machine.check({ home, folder, folderIsThere: true, files: [...files, unfinished] });
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    const back = await readWhole(unfinished, bytes.length);
    if (!back.bytes?.equals(bytes)) throw new Error(`What was written to ${folder} couldn't be read back.`);

    if (replace) {
      await whileBusy(() => rename(unfinished, file));
      return;
    }
    // Unlike a rename, a link never lands on a key that another run has
    // just made.
    try {
      await link(unfinished, file);
    } catch (error) {
      if (errorCode(error) === 'EEXIST') throw keyExists(name);
      throw error;
    }
    try {
      // Another run may have cleared it already.
      await whileBusy(() => rm(unfinished, { force: true }));
    } catch (error) {
      await unlink(file);
      throw error;
    }
  } catch (error) {
    await whileBusy(() => rm(unfinished, { force: true }));
    throw error;
  }
}

/** On Windows a virus scanner or an indexer can hold a new file open for a moment. */
async function whileBusy(act: () => Promise<void>): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await act();
    } catch (error) {
      const busy = process.platform === 'win32' && ['EPERM', 'EACCES', 'EBUSY'].includes(errorCode(error) ?? '');
      if (!busy || attempt === 10) throw error;
      await wait(attempt * 50);
    }
  }
}

/**
 * Removes the private halves that runs stopped half way left behind.
 * One with a second name is in place as a key already, so only the
 * name is left over, however new it is.
 */
async function clearLeftovers(folder: string): Promise<void> {
  for (const entry of await readdir(folder)) {
    if (!UNFINISHED.test(entry)) continue;
    const file = path.join(folder, entry);
    const stats = await look(file);
    if (!stats?.isFile()) continue;
    if (stats.nlink > 1n || Date.now() - Number(stats.mtimeMs) > STALE_AFTER_MS) await rm(file, { force: true });
  }
}
