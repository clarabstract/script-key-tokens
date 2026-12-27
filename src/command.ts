import { parseArgs } from 'node:util';
import type { MadeScriptKey, ScriptKeyName } from './api.ts';
import { isScriptKeyName, keepNewKey } from './kept-key.ts';
import type { Machine } from './machine.ts';
import { Refusal } from './refusal.ts';

const USAGE = 'Usage: make-script-key <name> [--replace]';

/** Where the command writes. Each promise is rejected when the text didn't get out. */
export interface CommandOutput {
  stdout(text: string): Promise<void>;
  stderr(text: string): Promise<void>;
}

/** Runs `make-script-key` and gives its exit code. */
export async function runMakeScriptKey(
  machine: Machine,
  args: readonly string[],
  output: CommandOutput,
): Promise<0 | 1 | 2 | 3> {
  // Not being able to explain changes nothing about the exit code.
  const explain = (text: string) => output.stderr(`${text.replace(/\s*[\r\n]+\s*/g, ' ')}\n`).catch(() => {});

  const wanted = readArguments(args);
  if (typeof wanted === 'string') {
    await explain(`${wanted} ${USAGE}`);
    return 2;
  }
  try {
    const kept = await keepNewKey(machine, wanted.name, wanted.replace);
    const made: MadeScriptKey = { name: wanted.name, publicKey: kept.publicKey };
    try {
      await output.stdout(`${JSON.stringify(made)}\n`);
    } catch (error) {
      // Nobody has the public half, so the key is no use to anyone.
      await kept.undo().catch(() => {
        throw new Error(
          `the new key was kept but its public half couldn't be printed, and the key couldn't be taken back. Run again with: make-script-key ${wanted.name} --replace`,
        );
      });
      throw error;
    }
    return 0;
  } catch (error) {
    if (error instanceof Refusal) {
      await explain(`${error.code}: ${error.message}`);
      return 1;
    }
    await explain(`Something went wrong: ${error instanceof Error ? error.message : String(error)}`);
    return 3;
  }
}

/** The arguments, or what is wrong with them. */
function readArguments(args: readonly string[]): { name: ScriptKeyName; replace: boolean } | string {
  let parsed;
  try {
    parsed = parseArgs({ args: [...args], allowPositionals: true, options: { replace: { type: 'boolean' } } });
  } catch (error) {
    return (error as Error).message;
  }
  const [name, ...rest] = parsed.positionals;
  if (name === undefined) return 'Give the key a name.';
  if (rest.length > 0) return 'Give one name only.';
  if (!isScriptKeyName(name)) {
    return 'The name must be 1 to 64 lowercase letters, digits and hyphens, the first of them a letter.';
  }
  return { name, replace: parsed.values.replace ?? false };
}

const writeTo = (stream: NodeJS.WriteStream) => {
  // Without a listener, an error here would end the process before the
  // key could be taken back.
  stream.on('error', () => {});
  return (text: string) =>
    new Promise<void>((resolve, reject) => {
      stream.write(text, (error) => (error ? reject(error) : resolve()));
    });
};

/** Runs the command with this process's arguments, output and exit code. */
export async function runAsProcess(machine: Machine): Promise<void> {
  // Node 22 warns on standard error when it loads its SQLite, and the
  // command promises to print nothing there when it has made a key.
  process.removeAllListeners('warning');
  process.exitCode = await runMakeScriptKey(machine, process.argv.slice(2), {
    stdout: writeTo(process.stdout),
    stderr: writeTo(process.stderr),
  });
}
