import { userInfo } from 'node:os';
import { posixMachine } from './posix-machine.ts';
import { windowsMachine } from './windows-machine.ts';

/** The paths a check covers. The home folder has its links followed already. */
export interface CheckedPaths {
  readonly home: string;
  readonly folder: string;
  /** Whether the folder has been made yet. Its rights are checked only then. */
  readonly folderIsThere: boolean;
  /** Files in the folder. */
  readonly files: readonly string[];
}

/** What differs between systems. Every check refuses when it can't tell. */
export interface Machine {
  /** The account's home folder as the system records it, if it has one. */
  home(): string | undefined;
  /**
   * Throws a `Refusal` when the folder is somewhere synced, roaming or
   * not local, or when anyone else has a right to it or to the files,
   * or can change what is in the home folder.
   */
  check(paths: CheckedPaths): Promise<void>;
  /** Makes the folder, for this account alone from the start. One that is there is left as it is. */
  makeFolder(folder: string): Promise<void>;
}

export const thisMachine: Machine = {
  home() {
    // Not os.homedir(), which believes HOME and USERPROFILE.
    try {
      return userInfo().homedir || undefined;
    } catch {
      return undefined;
    }
  },
  ...(process.platform === 'win32' ? windowsMachine : posixMachine),
};
