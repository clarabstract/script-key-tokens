#!/usr/bin/env node
import { runAsProcess } from './command.ts';
import { thisMachine } from './machine.ts';

await runAsProcess(thisMachine);
