// One contender in a real multi-process race.
// argv[2]: JSON { mode: 'claim' | 'run', startAt, slotRoot, ...runSpec }
// Waits until startAt so every contender starts together, then either claims
// the writer slot directly or runs a whole work item, and prints one JSON line.
import fs from 'node:fs';
import { claim } from '../state.mjs';
import { runItem, WRITER_SLOT } from '../runner.mjs';

const spec = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
while (Date.now() < spec.startAt) {
  // Busy-wait for a tight start; the window is a few hundred milliseconds.
}
if (spec.mode === 'claim') {
  const r = claim(spec.slotRoot, WRITER_SLOT, { runId: `contender-${process.pid}` });
  process.stdout.write(JSON.stringify({ pid: process.pid, ok: r.ok }) + '\n');
  // Hold the slot long enough that every other contender sees it held.
  setTimeout(() => {}, 1500);
} else {
  const result = await runItem({
    ...spec.run,
    slotRoot: spec.slotRoot,
    workdir: spec.run.repoRoot,
  });
  process.stdout.write(JSON.stringify({ pid: process.pid, status: result.status }) + '\n');
}
