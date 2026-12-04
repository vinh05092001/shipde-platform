// Run one holdout in a test subprocess. Only trusted reporter events (Node) or the
// trusted recorder (Bun) decide the result; test stdout and stderr are never evidence.
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run } from 'node:test';
import { fileURLToPath } from 'node:url';

const [file, name, assertion] = process.argv.slice(2);
const firstLine = (message) => String(message).split(/\r?\n/u, 1)[0];

function report(verdict) {
  console.log(verdict);
  process.exitCode = { GREEN: 0, RED: 1, UNKNOWN: 2 }[verdict];
}

// Bun: `bun test` with repro-recorder.mjs preloaded, then the same rules as below.
function bunVerdict() {
  const recorder = fileURLToPath(new URL('./repro-recorder.mjs', import.meta.url));
  const record = path.join(os.tmpdir(), `factory-repro-${process.pid}-${Date.now()}.json`);
  const child = spawnSync(
    process.execPath,
    ['test', '--timeout=0', '--preload', recorder, path.resolve(file)],
    { stdio: 'ignore', env: { ...process.env, FACTORY_REPRO_RECORD: record } }
  );
  let cases;
  try {
    cases = JSON.parse(readFileSync(record, 'utf8'));
  } catch {
    return 'UNKNOWN';
  } finally {
    rmSync(record, { force: true });
  }
  if (!Array.isArray(cases) || cases.length !== 1) return 'UNKNOWN';
  const [only] = cases;
  if (only.name !== name || only.skip || only.todo) return 'UNKNOWN';
  if (only.passed === true && child.status === 0) return 'GREEN';
  const error = only.error;
  if (
    only.passed === false &&
    child.status === 1 &&
    error?.code === 'ERR_ASSERTION' &&
    error.generatedMessage === false &&
    firstLine(error.message) === assertion
  )
    return 'RED';
  return 'UNKNOWN';
}

if (process.versions.bun) report(bunVerdict());
else await nodeVerdict();

async function nodeVerdict() {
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
  report(verdict);
}
