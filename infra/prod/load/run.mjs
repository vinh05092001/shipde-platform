import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { startFixture } from './fixture.mjs';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    invalid: { type: 'boolean' },
    save: { type: 'boolean' },
    'p95-ms': { type: 'string', default: '200' },
  },
});
const [profile = 'smoke'] = positionals;
const budget = values['p95-ms'];
if (positionals.length > 1 || !['smoke', 'stress'].includes(profile)) {
  throw new Error('Choose smoke or stress. This runner owns its fixture and load settings.');
}
if (!/^\d+(\.\d+)?$/.test(budget) || !(Number(budget) > 0 && Number(budget) <= 2000)) {
  throw new Error('--p95-ms must be a positive decimal up to 2000');
}
if (process.env.SHIPDE_K6_BASE_URL !== undefined || process.env.SHIPDE_K6_PORT !== undefined) {
  throw new Error('Remove the health-smoke target override before starting a Phase 4 fixture');
}

// Whitelist the native process environment. Proxy, k6 config/output/cloud,
// VU and threshold overrides from the shell cannot reach this invocation.
const env = {};
for (const key of ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR']) {
  if (process.env[key]) env[key] = process.env[key];
}
const fixture = await startFixture(values.invalid);
let directory;
try {
  directory = await mkdtemp(join(tmpdir(), 'shipde-phase4-'));
  await writeFile(join(directory, 'config.json'), '{}');
  const versionFile = Bun.file(join(directory, 'version.txt'));
  const version = Bun.spawnSync(['k6', 'version'], {
    env,
    cwd: directory,
    stdio: ['ignore', versionFile, 'inherit'],
    windowsHide: true,
  });
  const k6Version = /\bv(\d+\.\d+\.\d+)\b/.exec(await versionFile.text())?.[1];
  if (version.exitCode !== 0 || !k6Version) throw new Error('Cannot determine native k6 version');
  const args = [
    'run',
    '--quiet',
    '--no-color',
    '--no-usage-report',
    '--config',
    'config.json',
    '--include-system-env-vars=false',
    '-e',
    `PROFILE=${profile}`,
    '-e',
    `P95_MS=${budget}`,
    '-e',
    `FIXTURE_ID=${fixture.id}`,
    '-e',
    `READY_PORT=${fixture.readyPort}`,
    '-e',
    `EDGE_PORT=${fixture.edgePort}`,
    fileURLToPath(new URL('./workload.js', import.meta.url)),
  ];
  const child = Bun.spawn(['k6', ...args], {
    cwd: directory,
    env,
    stdio: ['ignore', 'ignore', 'inherit'],
    windowsHide: true,
  });
  const deadline = setTimeout(() => child.kill(), 45000);
  let exitCode;
  try {
    exitCode = await child.exited;
  } finally {
    clearTimeout(deadline);
  }
  if (exitCode !== 0 && exitCode !== 99)
    throw new Error(`Native k6 did not complete (exit ${exitCode})`);
  const summary = JSON.parse(await readFile(join(directory, 'summary.json'), 'utf8'));
  const report =
    JSON.stringify(
      {
        target: 'disposable loopback fixture',
        fixture: values.invalid ? 'invalid' : 'healthy',
        profile,
        k6: k6Version,
        k6ExitCode: exitCode,
        redirectSinkRequests: fixture.redirectHits(),
        ...summary,
      },
      null,
      2
    ) + '\n';
  process.stdout.write(report);
  if (values.save) {
    const reports = await mkdtemp(join(tmpdir(), 'shipde-load-report-'));
    const file = join(reports, `${profile}-${values.invalid ? 'invalid' : 'healthy'}.json`);
    await writeFile(file, report);
    console.error(`Report saved to ${file}`);
  }
  if (fixture.redirectHits()) throw new Error('Fixture observed a followed redirect');
  process.exitCode = exitCode;
} finally {
  fixture.close();
  if (directory) await rm(directory, { recursive: true, force: true });
}
