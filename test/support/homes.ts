import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { runMakeScriptKey } from '../../src/command.ts';
import { thisMachine, type Machine } from '../../src/machine.ts';

export const onWindows = process.platform === 'win32';

/** This machine with every real check, but a new, empty folder for the home folder. */
export function machineWithNewHome(t: TestContext): Machine & { readonly dir: string; readonly folder: string } {
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'script-key-home-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { ...thisMachine, home: () => dir, dir, folder: path.join(dir, '.script-key-tokens') };
}

/** Gives everyone a right to a file or folder. */
export function letEveryone(item: string, right: 'read' | 'write'): void {
  if (onWindows) {
    execFileSync('icacls', [item, '/grant', `*S-1-1-0:(${right === 'read' ? 'RX' : 'M'})`]);
  } else {
    chmodSync(item, right === 'read' ? 0o755 : 0o777);
  }
}

export interface Run {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export async function run(machine: Machine, ...args: string[]): Promise<Run> {
  let stdout = '';
  let stderr = '';
  const exitCode = await runMakeScriptKey(machine, args, {
    stdout: async (text) => void (stdout += text),
    stderr: async (text) => void (stderr += text),
  });
  return { exitCode, stdout, stderr };
}
