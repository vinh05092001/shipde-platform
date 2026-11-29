// Run one holdout in a Node test subprocess. Only trusted reporter events
// decide the result; test stdout and stderr are never forwarded as evidence.
import { run } from 'node:test';

const [file, name, assertion] = process.argv.slice(2);
const events = run({ files: [file], isolation: 'process' });
let verdict = 'UNKNOWN';
let cases = 0;
let summary;

for await (const { type, data } of events) {
  if (type === 'test:summary' && !data.file) summary = data;
  if (!['test:pass', 'test:fail'].includes(type)) continue;
  if (data.details?.type === 'suite') continue;
  cases += 1;
  if (data.name !== name || data.skip || data.todo) continue;
  if (type === 'test:pass') verdict = 'GREEN';
  else {
    const error = data.details?.error;
    if (
      error?.failureType === 'testCodeFailure' &&
      error.cause?.code === 'ERR_ASSERTION' &&
      error.cause.generatedMessage === false &&
      error.cause.message.split(/\r?\n/u, 1)[0] === assertion
    )
      verdict = 'RED';
  }
}

const counts = summary?.counts;
if (
  cases !== 1 ||
  counts?.tests !== 1 ||
  counts.skipped ||
  counts.todo ||
  counts.cancelled ||
  (verdict === 'RED' ? counts.failed !== 1 : counts.passed !== 1)
)
  verdict = 'UNKNOWN';
console.log(verdict);
process.exitCode = { GREEN: 0, RED: 1, UNKNOWN: 2 }[verdict];
