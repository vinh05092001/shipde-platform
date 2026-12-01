#!/usr/bin/env node
// Lists every tracked file outside the old harness that still refers to it
// (tools/ai-brain, scripts/ai/control.ps1, and the dashboard and controller-eval
// tools retired with it), split into three groups:
//   runtime      code, config, workflows and package scripts
//   instructions documents agents follow (AGENTS.md, CLAUDE.md, active runbooks)
//   archive      other docs (history, evidence, research)
// --check exits 1 while any runtime or instructions reference remains. A file
// scan cannot see the host, so --check without --host says so; the deletion
// needs a clean --check --host on the machine that runs the factory.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The harness plus the tools retired with it (D7), which call it directly.
const OLD_ROOTS = [
  'tools/ai-brain/',
  'scripts/ai/control.ps1',
  'tools/ai-dashboard/',
  'tools/controller-eval/',
];
// Any spelling of the old folders (any case, any ./ or ../ prefix, either
// slash), plus the package scripts that run them, since CI jobs often name
// only the script. POSIX ERE for git grep, matched case-insensitively.
export const PATTERN =
  'ai-brain|control[.]ps1|ai-dashboard|controller-eval|test:brain|test:prompts';
const DOC_EXT = new Set(['.md', '.mdx', '.txt', '.csv']);
// Documents agents act on; a stale reference here sends an agent to a missing file.
const INSTRUCTION_DOCS = [
  /(^|\/)agents\.md$/i,
  /(^|\/)claude\.md$/i,
  /^docs\/product-spec\/docs\/10-ai-collaboration\//i,
  /(^|\/)readme\.md$/i,
];
// This scanner and its test name the old paths on purpose.
const SELF = new Set([
  'tools/factory/old-harness-callers.mjs',
  'tools/factory/old-harness-callers.test.mjs',
]);

const inOldRoot = (f) =>
  OLD_ROOTS.some((r) => (r.endsWith('/') ? f.toLowerCase().startsWith(r) : f.toLowerCase() === r));

export function classify(file) {
  if (!DOC_EXT.has(path.extname(file).toLowerCase())) return 'runtime';
  // Data files such as the delivery register keep history rows; they are archive.
  const prose = /\.mdx?$/i.test(file);
  return prose && INSTRUCTION_DOCS.some((re) => re.test(file)) ? 'instructions' : 'archive';
}

export function scan(cwd = process.cwd()) {
  // Always scan the whole repository: git grep from a subdirectory only sees
  // that subdirectory, which would report a false zero.
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], {
    cwd,
    encoding: 'utf8',
  }).trim();
  let out = '';
  try {
    // -z separates path, line number and text with NUL, so no path is quoted
    // or split; -I skips binary files.
    out = execFileSync('git', ['grep', '-z', '-I', '-n', '-i', '-E', PATTERN], {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 1 << 28,
    });
  } catch (e) {
    if (e.status !== 1) throw e; // 1 = no match
  }
  const hits = new Map();
  for (const record of out.split('\n')) {
    const [file, line] = record.split('\0');
    if (!file || line === undefined || inOldRoot(file) || SELF.has(file)) continue;
    if (!hits.has(file)) hits.set(file, []);
    hits.get(file).push(Number(line));
  }
  const result = { runtime: [], instructions: [], archive: [] };
  for (const [file, lines] of [...hits].sort()) result[classify(file)].push({ file, lines });
  return result;
}

/**
 * PowerShell that lists scheduled tasks whose action runs the old harness.
 * The match happens inside PowerShell and only the task path, name and state
 * leave it: action arguments can hold credentials and are never printed.
 * Any query error is terminating, so a failed query is not read as "none".
 */
export function scheduledTaskScript(pattern = PATTERN) {
  const re = pattern.replace(/'/g, "''");
  return [
    "$ErrorActionPreference = 'Stop'",
    `$re = '${re}'`,
    '$found = @(Get-ScheduledTask | Where-Object {',
    '  $hit = $false',
    '  foreach ($a in @($_.Actions)) { if ((([string]$a.Execute) + " " + ([string]$a.Arguments)) -match $re) { $hit = $true } }',
    '  $hit',
    '} | ForEach-Object { [pscustomobject]@{ task = ([string]$_.TaskPath + [string]$_.TaskName); state = [string]$_.State } })',
    'ConvertTo-Json -InputObject $found -Compress',
  ].join('\n');
}

// An explicit host scan that cannot run is a failure, not a clean result.
export function scanScheduledTasks({ platform = process.platform, env = process.env } = {}) {
  if (platform !== 'win32') throw new Error('scheduled task scan needs Windows');
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'systemroot');
  if (!key) throw new Error('SystemRoot is not set');
  // By absolute path, so a same-named program earlier on PATH cannot answer.
  const exe = path.join(env[key], 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const out = execFileSync(
    exe,
    ['-NoProfile', '-NonInteractive', '-Command', scheduledTaskScript()],
    {
      encoding: 'utf8',
      maxBuffer: 1 << 24,
      windowsHide: true,
    }
  );
  return [].concat(JSON.parse(out.trim() || '[]'));
}

export function main(
  argv,
  { cwd = process.cwd(), log = console.log, hostScan = scanScheduledTasks } = {}
) {
  const r = scan(cwd);
  const host = argv.includes('--host');
  if (host) {
    try {
      r.scheduledTasks = hostScan();
    } catch (err) {
      r.scheduledTasks = null;
      r.hostError = `scheduled task scan failed: ${err.message.split('\n')[0]}`;
    }
  }
  if (argv.includes('--json')) log(JSON.stringify(r, null, 2));
  else {
    for (const group of ['runtime', 'instructions']) {
      log(`${group}: ${r[group].length} files`);
      for (const h of r[group])
        log(`  ${h.file}:${h.lines.slice(0, 6).join(',')}${h.lines.length > 6 ? ',…' : ''}`);
    }
    log(`archive docs: ${r.archive.length} files`);
    if (host) log(r.hostError ? r.hostError : `scheduled tasks: ${r.scheduledTasks.length}`);
    for (const t of r.scheduledTasks ?? []) log(`  ${t.task} (${t.state})`);
    if (!host) log('host not scanned: run with --host on the factory machine before deleting');
  }
  if (!argv.includes('--check')) return 0;
  const blocking =
    r.runtime.length +
    r.instructions.length +
    (r.scheduledTasks?.length ?? 0) +
    (r.hostError ? 1 : 0);
  return blocking ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
