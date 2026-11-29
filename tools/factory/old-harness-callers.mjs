#!/usr/bin/env node
// Lists every tracked file outside the old harness that still refers to it
// (tools/ai-brain, scripts/ai/control.ps1, and the dashboard and controller-eval
// tools retired with it), split into runtime callers (code,
// config, workflows, package scripts) and docs. With --check it exits 1 while
// any runtime caller remains, so it can guard the final deletion; --host adds
// Windows scheduled tasks, which live outside the repo.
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
// Plain path references, relative requires such as '../ai-brain/jev', and the
// package scripts that run them (CI jobs often name only the script).
// POSIX ERE, because git grep -E runs it.
const PATTERN =
  'tools[/\\\\]ai-brain|([.][.][/\\\\])+ai-brain|control[.]ps1|ai-dashboard|controller-eval|test:brain|test:prompts';
const DOC_EXT = new Set(['.md', '.mdx', '.txt', '.csv']);
// This scanner and its test name the old paths on purpose.
const SELF = new Set([
  'tools/factory/old-harness-callers.mjs',
  'tools/factory/old-harness-callers.test.mjs',
]);

export function classify(file) {
  if (DOC_EXT.has(path.extname(file).toLowerCase())) return 'docs';
  return 'runtime';
}

export function scan(cwd = process.cwd()) {
  const files = execFileSync('git', ['ls-files', '-z'], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  })
    .split('\0')
    .filter(Boolean)
    .filter((f) => !OLD_ROOTS.some((r) => (r.endsWith('/') ? f.startsWith(r) : f === r)))
    .filter((f) => !SELF.has(f));
  let out = '';
  try {
    // -I skips binary files; -n gives line numbers.
    out = execFileSync(
      'git',
      ['grep', '-I', '-n', '-E', PATTERN, '--', ...(files.length ? ['.'] : [])],
      {
        cwd,
        encoding: 'utf8',
        maxBuffer: 1 << 28,
      }
    );
  } catch (e) {
    if (e.status !== 1) throw e; // 1 = no match
  }
  const keep = new Set(files);
  const hits = new Map();
  for (const line of out.split('\n')) {
    const m = /^([^:]+):(\d+):/.exec(line);
    if (!m || !keep.has(m[1])) continue;
    if (!hits.has(m[1])) hits.set(m[1], []);
    hits.get(m[1]).push(Number(m[2]));
  }
  const result = { runtime: [], docs: [] };
  for (const [file, lines] of [...hits].sort()) result[classify(file)].push({ file, lines });
  return result;
}

/**
 * Windows scheduled tasks whose actions still run the old harness. They live
 * outside the repo, so the file scan cannot see them.
 */
export function scanScheduledTasks() {
  if (process.platform !== 'win32') return [];
  const script =
    'Get-ScheduledTask | ForEach-Object { $t = $_; $t.Actions | ForEach-Object { ' +
    '[pscustomobject]@{ task = $t.TaskPath + $t.TaskName; state = [string]$t.State; ' +
    "action = ($_.Execute + ' ' + $_.Arguments) } } } | ConvertTo-Json -Compress";
  const out = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    {
      encoding: 'utf8',
      maxBuffer: 1 << 26,
      windowsHide: true,
    }
  );
  const re = new RegExp(PATTERN.replace(/\\/g, '\\'), 'i');
  return [].concat(out.trim() ? JSON.parse(out) : []).filter((a) => re.test(a.action ?? ''));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const r = scan();
  if (process.argv.includes('--host')) r.scheduledTasks = scanScheduledTasks();
  const check = process.argv.includes('--check');
  if (process.argv.includes('--json')) console.log(JSON.stringify(r, null, 2));
  else {
    console.log(`runtime callers: ${r.runtime.length} files`);
    for (const h of r.runtime)
      console.log(`  ${h.file}:${h.lines.slice(0, 6).join(',')}${h.lines.length > 6 ? ',…' : ''}`);
    console.log(`docs references: ${r.docs.length} files`);
    if (r.scheduledTasks) {
      console.log(`scheduled tasks: ${r.scheduledTasks.length}`);
      for (const t of r.scheduledTasks) console.log(`  ${t.task} (${t.state})`);
    }
  }
  if (check && (r.runtime.length || r.scheduledTasks?.length)) process.exitCode = 1;
}
