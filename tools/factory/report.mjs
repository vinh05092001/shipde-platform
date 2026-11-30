import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { readJson, stateDir } from './state.mjs';

const ITEM = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+$/;
const SHA = /^[a-f0-9]{40}$/;
const PR_URL = /^https:\/\/github\.com\/[a-z0-9_.-]+\/[a-z0-9_.-]+\/pull\/\d+$/i;
const known = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const number = (value) => (known(value) ? String(value) : 'UNKNOWN');
const normalStatus = (value) => (/^[A-Z_]{1,40}$/.test(value ?? '') ? value : 'NO_CHECKPOINT');

function publishedGroup(checkpoint) {
  if (
    checkpoint.published === false &&
    SHA.test(checkpoint.headSha ?? '') &&
    ['VERIFIED_LOCAL', 'STAGED'].includes(checkpoint.status)
  )
    return 'VERIFIED_LOCAL';
  const proof = checkpoint.publication;
  if (
    checkpoint.published !== true ||
    !SHA.test(checkpoint.headSha ?? '') ||
    proof?.headSha !== checkpoint.headSha ||
    !PR_URL.test(proof.url ?? '')
  )
    return 'BLOCKED';
  if (checkpoint.status === 'MERGED' && SHA.test(proof.mergeSha ?? '')) return 'MERGED';
  if (checkpoint.status === 'VERIFIED_PR') return 'VERIFIED_PR';
  return 'BLOCKED';
}

function reportRow(checkpoint, group, rounds) {
  const row = [...rounds].reverse().find((entry) => entry.sha === checkpoint.headSha);
  const checks = Array.isArray(row?.verify) ? row.verify : [];
  const counts = checks.flatMap((step) => {
    const c = step?.counts;
    if (known(c?.pass) && known(c?.tests)) return [c.pass + '/' + c.tests];
    if (['expected', 'unexpected', 'flaky', 'skipped'].every((key) => known(c?.[key])))
      return [c.expected + '/' + (c.expected + c.unexpected + c.flaky + c.skipped)];
    return [];
  });
  const peaks = rounds.flatMap((entry) =>
    [
      entry.writerPeakJobMemoryMb,
      ...(Array.isArray(entry.verify) ? entry.verify.map((step) => step?.peakJobMemoryMb) : []),
    ].filter(known)
  );
  const peak = peaks.length ? Math.max(...peaks) : null;
  const wall = known(checkpoint.itemWallMs)
    ? (checkpoint.itemWallMs / 1000).toFixed(2) + ' s'
    : 'UNKNOWN';
  const sha = SHA.test(checkpoint.headSha ?? '') ? checkpoint.headSha : 'UNKNOWN';
  const url = ['MERGED', 'VERIFIED_PR'].includes(group)
    ? ' · [PR](' + checkpoint.publication.url + ')'
    : '';
  const merge = group === 'MERGED' ? ' · merge `' + checkpoint.publication.mergeSha + '`' : '';
  const sum = (field) => {
    const values = rounds.map((round) => round.tokens?.[field]);
    return values.length && values.every(known) ? values.reduce((a, b) => a + b, 0) : null;
  };
  const input = sum('input');
  const cached = sum('cachedInput');
  return (
    '- ' +
    checkpoint.id +
    ' · ' +
    normalStatus(checkpoint.status) +
    ' · head `' +
    sha +
    '`' +
    merge +
    ' · tests ' +
    (counts.join(', ') || 'UNKNOWN') +
    ' · tokens in/out ' +
    number(input) +
    '/' +
    number(sum('output')) +
    ' · cache ' +
    number(
      input > 0 && cached !== null && cached <= input
        ? Number(((cached / input) * 100).toFixed(4))
        : null
    ) +
    '%' +
    ' · peak Job RAM ' +
    number(peak) +
    ' MiB · wall ' +
    wall +
    ' · founderMinutes ' +
    number(checkpoint.founderMinutes ?? row?.founderMinutes) +
    url
  );
}

export async function buildMorningReport(repoRoot) {
  const state = stateDir(repoRoot);
  const groups = { MERGED: [], VERIFIED_PR: [], VERIFIED_LOCAL: [], BLOCKED: [] };
  const items = path.join(state, 'items');
  const checkpoints = new Map();
  let skippedRows = 0;
  if (fs.lstatSync(items, { throwIfNoEntry: false })?.isDirectory()) {
    for (const entry of fs.readdirSync(items, { withFileTypes: true })) {
      if (!entry.isDirectory() || !ITEM.test(entry.name)) continue;
      const file = path.join(items, entry.name, 'checkpoint.json');
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      try {
        const record = stat?.isFile() ? readJson(file) : null;
        checkpoints.set(entry.name, record?.id === entry.name ? record : { id: entry.name });
      } catch {
        checkpoints.set(entry.name, { id: entry.name });
      }
    }
  }

  const roundsByItem = new Map();
  const log = path.join(state, 'telemetry.jsonl');
  if (fs.lstatSync(log, { throwIfNoEntry: false })?.isFile()) {
    const reader = createInterface({
      input: fs.createReadStream(log, { encoding: 'utf8' }),
      crlfDelay: Infinity,
    });
    for await (const line of reader) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line);
        const cp = checkpoints.get(row?.id);
        if (!cp?.runId || row.runId !== cp.runId || row.attempt !== cp.attempt || !known(row.round))
          continue;
        if (!roundsByItem.has(row.id)) roundsByItem.set(row.id, new Map());
        roundsByItem.get(row.id).set(row.round, row);
      } catch {
        skippedRows += 1;
      }
    }
  }

  for (const id of [...checkpoints.keys()].sort()) {
    const checkpoint = checkpoints.get(id);
    const group = publishedGroup(checkpoint);
    const rounds = [...(roundsByItem.get(id)?.values() ?? [])].sort((a, b) => a.round - b.round);
    groups[group].push(reportRow(checkpoint, group, rounds));
  }
  return [
    '# Factory morning report',
    '',
    'Token totals and peak RAM cover all rounds of the checkpoint attempt. Test counts match the head SHA.',
    ...(skippedRows ? ['Unreadable telemetry rows: ' + skippedRows + '.'] : []),
    ...Object.entries(groups).flatMap(([group, rows]) => [
      '',
      '## ' + group,
      '',
      ...(rows.length ? rows : ['- None']),
    ]),
    '',
  ].join('\n');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  buildMorningReport(path.resolve(process.argv[2] ?? process.cwd())).then(
    (report) => process.stdout.write(report),
    () => {
      console.error('Factory report could not read trusted state.');
      process.exitCode = 1;
    }
  );
}
