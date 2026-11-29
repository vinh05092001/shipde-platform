#!/usr/bin/env node
// Mini AI Factory runner, v1.
//
// One writer at a time. For a work item it: validates the item, claims it,
// prepares an isolated worktree at the item's base, calls the writer adapter
// with a short brief, runs the local gate, and repairs at most
// budget.repairRounds times. Every round is appended to telemetry.jsonl.
// v1 never pushes, opens a pull request or merges: publication is out of scope
// and the final state is VERIFIED_LOCAL at best.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { validateWorkItem } from './workitem.mjs';
import { runGate } from './gate.mjs';
import { runWithTimeout } from './proc.mjs';
import {
  appendJsonl,
  claim,
  itemDir,
  readCheckpoint,
  readJson,
  reconcileClaims,
  release,
  stateDir,
  writeCheckpoint,
} from './state.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const Status = Object.freeze({
  RUNNING: 'RUNNING',
  VERIFIED_LOCAL: 'VERIFIED_LOCAL',
  BLOCKED_REPAIR: 'BLOCKED_REPAIR',
  BLOCKED_QUOTA: 'BLOCKED_QUOTA',
  BLOCKED_INVALID: 'BLOCKED_INVALID',
  BLOCKED_STOP_UNVERIFIED: 'BLOCKED_STOP_UNVERIFIED',
  INTERRUPTED: 'INTERRUPTED',
});

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
}

/** Replace {name} placeholders in adapter arguments. */
export function fillArgs(args, values) {
  return args.map((a) => a.replace(/\{(\w+)\}/g, (_, k) => (k in values ? values[k] : `{${k}}`)));
}

export function buildBrief(item, previousFailures) {
  const lines = [
    `Work item ${item.id} (${item.risk}). Base commit ${item.baseSha}.`,
    `Goal: ${item.goal}`,
    '',
    'Acceptance criteria:',
    ...item.acceptanceCriteria.map((ac) => `- ${ac.id}: ${ac.text}`),
    '',
    `Change only these paths: ${item.allowedPaths.join(', ')}`,
    'Verification the runner will run after you stop:',
    ...item.verify.map((v) => `- ${v.name}: ${[v.command, ...v.args].join(' ')}`),
    '',
    'Rules: finish with your changes committed in this worktree and a clean git status.',
    'Do not push, open a pull request, change tests under tests/holdout, or edit lint, CI or hook configuration.',
    'If something outside the allowed paths is required, stop and explain why in your last message.',
  ];
  if (previousFailures && previousFailures.length) {
    lines.push(
      '',
      'The previous round failed these checks; fix them:',
      ...previousFailures.map((f) => `- ${f}`)
    );
  }
  return lines.join('\n') + '\n';
}

function ensureWorktree(repoRoot, item) {
  const slug = item.id.toLowerCase();
  const workdir = path.join(repoRoot, '.worktrees', `factory-${slug}`);
  if (!fs.existsSync(workdir)) {
    git(repoRoot, ['worktree', 'add', '-b', `factory/${slug}`, workdir, item.baseSha]);
  }
  return workdir;
}

/**
 * Run one work item to a terminal status.
 * @param {object} o
 * @param {string} o.repoRoot   repository the runner and its rules live in
 * @param {object} o.item       validated work item
 * @param {object} o.adapters   adapter name -> { command, args, quotaPattern? }
 * @param {string[]} o.protectedPatterns
 * @param {string} [o.workdir]  override (tests); otherwise a worktree is created
 */
export async function runItem({
  repoRoot,
  item,
  adapters,
  protectedPatterns,
  workdir,
  now = Date.now,
}) {
  const invalid = validateWorkItem(item);
  if (invalid.length) return { status: Status.BLOCKED_INVALID, reasons: invalid };
  const adapter = adapters[item.writer.adapter];
  if (!adapter)
    return { status: Status.BLOCKED_INVALID, reasons: [`unknown adapter ${item.writer.adapter}`] };
  if (adapter.verified !== true)
    return {
      status: Status.BLOCKED_INVALID,
      reasons: [`adapter ${item.writer.adapter} has not been verified by a pilot run`],
    };

  const runId = randomUUID();
  const held = claim(repoRoot, item.id, { runId });
  if (!held.ok) return { status: 'CLAIMED_ELSEWHERE', holder: held.holder };

  const dir = itemDir(repoRoot, item.id);
  const telemetryFile = path.join(stateDir(repoRoot), 'telemetry.jsonl');
  const previous = readCheckpoint(repoRoot, item.id);
  const attempt = (previous?.attempt ?? 0) + 1;
  let result = { status: Status.BLOCKED_REPAIR, failures: [] };
  try {
    const wd = workdir ?? ensureWorktree(repoRoot, item);
    let failures = [];
    for (let round = 0; round <= item.budget.repairRounds; round += 1) {
      writeCheckpoint(repoRoot, item.id, {
        id: item.id,
        runId,
        pid: process.pid,
        attempt,
        round,
        workdir: wd,
        baseSha: item.baseSha,
        status: Status.RUNNING,
        lastFailures: failures,
      });
      const roundDir = path.join(dir, `attempt-${attempt}`, `round-${round}`);
      fs.mkdirSync(roundDir, { recursive: true });
      const briefFile = path.join(roundDir, 'brief.md');
      fs.writeFileSync(briefFile, buildBrief(item, failures), 'utf8');
      const writerLog = path.join(roundDir, 'writer.log');
      const minFreeStart = os.freemem();

      const w = await runWithTimeout(
        adapter.command,
        fillArgs(adapter.args, { briefFile, workdir: wd, profile: item.writer.profile ?? '' }),
        {
          cwd: wd,
          env: {
            ...process.env,
            ...(adapter.env ?? {}),
            FACTORY_ITEM_ID: item.id,
            FACTORY_ALLOWED_PATHS: JSON.stringify(item.allowedPaths),
          },
          timeoutMs: item.budget.wallMinutes * 60_000,
          logFile: writerLog,
          stdinText: adapter.briefOnStdin ? fs.readFileSync(briefFile, 'utf8') : undefined,
        }
      );
      const writerText = fs.readFileSync(writerLog, 'utf8');
      const record = {
        at: new Date(now()).toISOString(),
        id: item.id,
        runId,
        attempt,
        round,
        adapter: item.writer.adapter,
        profile: item.writer.profile ?? null,
        writerExitCode: w.exitCode,
        writerTimedOut: w.timedOut,
        writerStopVerified: w.stoppedVerified,
        wallTimeMs: w.wallTimeMs,
        minFreeMemMb: Math.round(Math.min(minFreeStart, os.freemem()) / 1048576),
        tokens: 'UNKNOWN',
        founderMinutes: 0,
      };

      if (!w.stoppedVerified) {
        result = {
          status: Status.BLOCKED_STOP_UNVERIFIED,
          failures: [`writer pid ${w.pid} still alive`],
        };
        appendJsonl(telemetryFile, { ...record, status: result.status });
        break;
      }
      if (adapter.quotaPattern && new RegExp(adapter.quotaPattern, 'i').test(writerText)) {
        result = {
          status: Status.BLOCKED_QUOTA,
          retryAt: 'UNKNOWN',
          failures: ['quota pattern matched'],
        };
        appendJsonl(telemetryFile, { ...record, status: result.status });
        break;
      }

      const gate = await runGate({
        workdir: wd,
        item,
        protectedPatterns,
        logDir: path.join(roundDir, 'gate'),
        timeoutMs: item.budget.wallMinutes * 60_000,
      });
      const sha = git(wd, ['rev-parse', 'HEAD']);
      appendJsonl(telemetryFile, {
        ...record,
        sha,
        gateOk: gate.ok,
        gateFailures: gate.failures,
        verify: gate.verify.map(({ name, exitCode, counts }) => ({ name, exitCode, counts })),
        firstPass: gate.ok && round === 0,
        repairRounds: round,
        status: gate.ok ? Status.VERIFIED_LOCAL : 'GATE_FAILED',
      });
      if (gate.ok) {
        result = { status: Status.VERIFIED_LOCAL, sha, repairRounds: round };
        break;
      }
      failures = gate.failures;
      result = { status: Status.BLOCKED_REPAIR, failures, sha };
    }
    writeCheckpoint(repoRoot, item.id, {
      id: item.id,
      runId,
      attempt,
      workdir: wd,
      baseSha: item.baseSha,
      ...result,
      published: false,
    });
    return result;
  } finally {
    release(repoRoot, item.id, runId);
  }
}

function loadAdapters(repoRoot) {
  return readJson(path.join(repoRoot, 'tools', 'factory', 'adapters.json'), {});
}

async function main(argv) {
  const [cmd, arg] = argv;
  const repoRoot = git(process.cwd(), ['rev-parse', '--show-toplevel']);
  const policy = readJson(path.join(HERE, 'protected-paths.json'));
  if (cmd === 'reconcile') {
    console.log(JSON.stringify(reconcileClaims(repoRoot), null, 2));
    return 0;
  }
  if (cmd === 'status') {
    console.log(JSON.stringify(readCheckpoint(repoRoot, arg), null, 2));
    return 0;
  }
  if (cmd === 'run') {
    const item = readJson(path.resolve(arg));
    reconcileClaims(repoRoot);
    const result = await runItem({
      repoRoot,
      item,
      adapters: loadAdapters(repoRoot),
      protectedPatterns: policy.protected,
    });
    console.log(JSON.stringify(result, null, 2));
    return result.status === Status.VERIFIED_LOCAL ? 0 : 1;
  }
  console.error('usage: runner.mjs run <work-item.json> | status <ID> | reconcile');
  return 2;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
