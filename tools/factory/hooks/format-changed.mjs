#!/usr/bin/env node
// Claude Code PostToolUse hook: run Biome on the file the writer just edited.
// Formatting is the machine's job, not something the writer has to remember.
// It never blocks: a formatter failure is reported and the gate catches the rest.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

const FORMATTABLE = /\.(ts|tsx|js|mjs|cjs|json|md|css|ya?ml)$/i;

const event = JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
const file = event.tool_input && event.tool_input.file_path;
if (file && FORMATTABLE.test(file) && fs.existsSync(file)) {
  const args = ['exec', 'biome', 'format', '--write', '--no-errors-on-unmatched', '--colors=off'];
  const r = spawnSync('pnpm', [...args, file], {
    cwd: event.cwd || process.cwd(),
    encoding: 'utf8',
    shell: process.platform === 'win32',
    windowsHide: true,
  });
  if (r.status !== 0) process.stderr.write(`biome format failed on ${file}\n`);
}
