// The command as a process of its own, with TEST_HOME for a home folder.
import { runAsProcess } from '../../src/command.ts';
import { thisMachine } from '../../src/machine.ts';

await runAsProcess({ ...thisMachine, home: () => process.env['TEST_HOME'] });
