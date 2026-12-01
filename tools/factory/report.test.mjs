import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildMorningReport } from './report.mjs';
import { itemDir, stateDir, writeJsonAtomic } from './state.mjs';

const head = 'a'.repeat(40);
const other = 'b'.repeat(40);

test('report separates proven publication from local work and projects matching telemetry only', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-report-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const common = { headSha: head, runId: 'current', attempt: 2, itemWallMs: 3250 };
  const publication = { headSha: head, url: 'https://github.com/example/repo/pull/17' };
  for (const [id, status, proof] of [
    ['FEAT-X-01', 'MERGED', { ...publication, mergeSha: other }],
    ['FEAT-X-02', 'VERIFIED_PR', publication],
    ['FEAT-X-03', 'VERIFIED_LOCAL', null],
    ['FEAT-X-04', 'VERIFIED_PR', { ...publication, headSha: other }],
    ['FEAT-X-05', 'STAGED', null],
  ]) {
    writeJsonAtomic(path.join(itemDir(root, id), 'checkpoint.json'), {
      ...common,
      id,
      status,
      published: Boolean(proof),
      publication: proof,
    });
  }
  const row = {
    id: 'FEAT-X-01',
    sha: head,
    runId: 'current',
    attempt: 2,
    round: 0,
    tokens: { input: 500, cachedInput: 400, output: 32 },
    writerPeakJobMemoryMb: 904,
    founderMinutes: 0,
    verify: [
      { counts: { expected: 17, unexpected: 0, flaky: 0, skipped: 0 }, peakJobMemoryMb: 1200 },
    ],
  };
  fs.writeFileSync(
    path.join(stateDir(root), 'telemetry.jsonl'),
    [
      JSON.stringify(row),
      JSON.stringify({
        ...row,
        round: 1,
        sha: other,
        tokens: { input: 100, cachedInput: 50, output: 8 },
        verify: [],
      }),
      JSON.stringify({ ...row, round: 2, attempt: 1, tokens: { input: 99998 } }),
      JSON.stringify({ ...row, round: 2, runId: 'stale', tokens: { input: 99999 } }),
      JSON.stringify({ ...row, id: 'FEAT-X-05' }),
      JSON.stringify({ ...row, id: 'FEAT-X-05', round: 1, sha: other, tokens: 'UNKNOWN' }),
      '{partial',
    ].join('\n')
  );
  const out = await buildMorningReport(root);
  const [, merged, verified, local, blocked] = out.split(/^## \w+$/m);
  assert.match(
    merged,
    /FEAT-X-01 .*tests 17\/17 .*600\/40 .*cache 75% .*1200 MiB .*3\.25 s .*founderMinutes 0/
  );
  assert.match(merged, /github\.com\/example\/repo\/pull\/17/);
  assert.match(verified, /FEAT-X-02/);
  assert.match(local, /FEAT-X-03/);
  assert.match(local, /FEAT-X-05 .*STAGED .*tokens in\/out UNKNOWN\/UNKNOWN/);
  assert.doesNotMatch(blocked, /FEAT-X-03/);
  assert.match(blocked, /FEAT-X-04/);
  assert.doesNotMatch(blocked, /github\.com/);
  assert.doesNotMatch(out, /99998|99999/);
  assert.match(out, /Unreadable telemetry rows: 1/);
});

test('empty state renders the report sections', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-report-empty-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.deepEqual((await buildMorningReport(root)).match(/^## .*$/gm), [
    '## MERGED',
    '## VERIFIED_PR',
    '## VERIFIED_LOCAL',
    '## BLOCKED',
  ]);
});
