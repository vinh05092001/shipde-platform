#!/usr/bin/env node
// Mini AI Factory runner, v1.
//
// Defaults to one writer at a time on the whole machine. It validates the
// item, checks its spec source exists at the base, claims the item and a
// writer slot, prepares or re-checks an isolated worktree, calls the
// writer adapter with a short brief, runs the local gate with steps from the
// trusted verify catalog, and repairs at most budget.repairRounds times.
// Every round is appended to .factory/telemetry.jsonl.
// v1 never pushes, opens a pull request or merges. An operator-supplied
// reviewer can advance an L1 candidate to a local bare staging ref.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { checkCodexProfile, CODEX_PROFILE_ARGS } from './codex-profiles.mjs';
import { WORK_ITEM_ID, validateWorkItem } from './workitem.mjs';
import { commitWriterChanges, runGate, treeState } from './gate.mjs';
import { runWithTimeout } from './proc.mjs';
import { createSandboxBreaker, SANDBOX_LOOP } from './sandbox-breaker.mjs';
import { makePrivateDir, MAX_LOG_BYTES } from './logs.mjs';
import { parseUsage } from './usage.mjs';
import { fillArgs, materializeArgs } from './model-choice.mjs';
import { resolveRepro, runRepro } from './repro.mjs';
import { reviewAndStage } from './staged-publication.mjs';
import { runAgyJob } from './adapters/agy-launcher.mjs';
import { launcherProblem, runAgyWriter } from './adapters/agy-writer.mjs';
import { claimParallelWriter, WRITER_SLOT } from './writer-slots.mjs';

// Risk levels that need the top model tier (POLICY.md, D6).
const TOP_TIER_RISKS = new Set(['L3', 'L4']);
import {
  appendJsonl,
  claim,
  itemDir,
  readCheckpoint,
  readJson,
  reconcileClaims,
  launchStopProven,
  release,
  stateDir,
  writeCheckpoint,
} from './state.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export { WRITER_SLOT };

/** The writer slot is per machine, not per checkout: one directory in the user profile. */
export function defaultSlotRoot(env = process.env) {
  return env.FACTORY_SLOT_DIR || path.join(os.homedir(), '.shipde-factory');
}

export const Status = Object.freeze({
  RUNNING: 'RUNNING',
  VERIFIED_LOCAL: 'VERIFIED_LOCAL',
  STAGED: 'STAGED',
  BLOCKED_REVIEW: 'BLOCKED_REVIEW',
  BLOCKED_PUBLICATION: 'BLOCKED_PUBLICATION',
  BLOCKED_REPAIR: 'BLOCKED_REPAIR',
  BLOCKED_QUOTA: 'BLOCKED_QUOTA',
  BLOCKED_INVALID: 'BLOCKED_INVALID',
  BLOCKED_DECISION: 'BLOCKED_DECISION',
  BLOCKED_REPRO: 'BLOCKED_REPRO',
  BLOCKED_WORKTREE: 'BLOCKED_WORKTREE',
  BLOCKED_DEADLINE: 'BLOCKED_DEADLINE',
  BLOCKED_ISOLATION: 'BLOCKED_ISOLATION',
  BLOCKED_STOP_UNVERIFIED: 'BLOCKED_STOP_UNVERIFIED',
  CLAIMED_ELSEWHERE: 'CLAIMED_ELSEWHERE',
  WRITER_SLOT_BUSY: 'WRITER_SLOT_BUSY',
  INTERRUPTED: 'INTERRUPTED',
});

// Variables a writer or verify step may inherit. Everything else, including
// tokens and credentials in the runner's own environment, is dropped.
export const ENV_ALLOWLIST = [
  'PATH',
  'Path',
  'PATHEXT',
  'SystemRoot',
  'SYSTEMROOT',
  'windir',
  'ComSpec',
  'TEMP',
  'TMP',
  'HOME',
  'USERPROFILE',
  'CODEX_HOME',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'ProgramData',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
  'OS',
  'LANG',
  'TERM',
  'CI',
];

export function buildEnv(source, extra = {}, codexHome) {
  const env = {};
  for (const key of ENV_ALLOWLIST) {
    if (key === 'CODEX_HOME') {
      if (codexHome) env[key] = codexHome;
    } else if (source[key] !== undefined) env[key] = source[key];
  }
  // CODEX_HOME is managed by the runner, including case-insensitive Windows keys.
  for (const [key, value] of Object.entries(extra)) {
    if (key.toUpperCase() !== 'CODEX_HOME') env[key] = value;
  }
  return env;
}

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
}

function gitOk(cwd, args) {
  try {
    execFileSync('git', args, { cwd, stdio: 'ignore', windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

export { fillArgs };

export function buildBrief(item, steps, previousFailures, commitByRunner = false) {
  const lines = [
    `Work item ${item.id} (${item.risk}). Base commit ${item.baseSha}. Spec: ${item.source}`,
    `Goal: ${item.goal}`,
    '',
    ...(item.targetHints?.length
      ? [
          'Target hints (navigation only; start with these files and symbols):',
          ...item.targetHints.map(
            ({ path, symbol, note }) => '- ' + path + ' :: ' + symbol + ' — ' + note
          ),
          '',
        ]
      : []),
    'Acceptance criteria:',
    ...item.acceptanceCriteria.map((ac) => `- ${ac.id}: ${ac.text}`),
    '',
    `Change only these paths: ${item.allowedPaths.join(', ')}`,
    'Verification the runner will run after you stop:',
    'Do not run the full test suite yourself. Use focused checks if needed; the runner will verify after you stop.',
    ...steps.map((s) => `- ${s.name}: ${[s.command, ...s.args].join(' ')}`),
    '',
    commitByRunner
      ? 'Rules: leave edits unstaged in this worktree. The runner validates and commits; do not stage or commit.'
      : 'Rules: finish with your changes committed in this worktree and a clean git status.',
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

/** Steps from the trusted catalog; unknown names make the item invalid. */
export function resolveSteps(item, catalog) {
  const missing = item.verify.filter((name) => !catalog.steps?.[name]);
  if (missing.length) return { error: `verify steps not in the catalog: ${missing.join(', ')}` };
  return { steps: item.verify.map((name) => ({ name, ...catalog.steps[name] })) };
}

/**
 * Create the item's worktree, or check an existing one is the same item at a
 * descendant of the base with no uncommitted work, so it is never reused blind.
 */
function prepareWorktree(repoRoot, item, workdirOverride) {
  const slug = item.id.toLowerCase();
  const workdir = workdirOverride ?? path.join(repoRoot, '.worktrees', `factory-${slug}`);
  if (!workdirOverride && !fs.existsSync(workdir)) {
    git(repoRoot, ['worktree', 'add', '-b', `factory/${slug}`, workdir, item.baseSha]);
    return { workdir };
  }
  if (!workdirOverride) {
    const branch = git(workdir, ['rev-parse', '--abbrev-ref', 'HEAD']);
    if (branch !== `factory/${slug}`)
      return { error: `worktree ${workdir} is on ${branch}, expected factory/${slug}` };
  }
  if (!gitOk(workdir, ['merge-base', '--is-ancestor', item.baseSha, 'HEAD']))
    return { error: `worktree HEAD does not descend from base ${item.baseSha}` };
  const { status } = treeState(workdir);
  if (status.trim())
    return { error: 'worktree has uncommitted work; it is kept and not reused automatically' };
  return { workdir };
}

function admitItem(repoRoot, item, adapters, catalog, modelTiers) {
  const invalid = validateWorkItem(item);
  if (invalid.length) return { status: Status.BLOCKED_INVALID, reasons: invalid };
  if (!gitOk(repoRoot, ['cat-file', '-e', `${item.baseSha}:${item.source}`]))
    return {
      status: Status.BLOCKED_INVALID,
      reasons: [`source ${item.source} does not exist at ${item.baseSha}`],
    };
  if (item.pendingDecision)
    return { status: Status.BLOCKED_DECISION, decisionId: item.pendingDecision };
  const adapter = adapters[item.writer.adapter];
  if (!adapter)
    return { status: Status.BLOCKED_INVALID, reasons: [`unknown adapter ${item.writer.adapter}`] };
  if (adapter.verified !== true)
    return {
      status: Status.BLOCKED_INVALID,
      reasons: [`adapter ${item.writer.adapter} has not been verified by a pilot run`],
    };
  if (TOP_TIER_RISKS.has(item.risk) && adapter.tier !== 'top')
    return {
      status: Status.BLOCKED_INVALID,
      reasons: [
        `risk ${item.risk} needs a top-tier writer; ${item.writer.adapter} is ${adapter.tier ?? 'untiered'}`,
      ],
    };
  if (item.writer.adapter === 'codex' && !item.writerProfile)
    return {
      status: Status.BLOCKED_INVALID,
      reasons: ['Codex requires an explicit writerProfile (codex-1 through codex-5)'],
    };
  const problem = adapter.launcher ? launcherProblem(adapter, item) : null;
  if (problem) return { status: Status.BLOCKED_INVALID, reasons: [problem] };
  // A launcher builds its own command line, so there is no argv to plan.
  const planned = adapter.launcher
    ? { choice: null }
    : materializeArgs(item.writer.adapter, adapter, { tiers: modelTiers, risk: item.risk });
  if (planned.error) return { status: Status.BLOCKED_INVALID, reasons: [planned.error] };
  const resolved = resolveSteps(item, catalog);
  if (resolved.error) return { status: Status.BLOCKED_INVALID, reasons: [resolved.error] };
  const rule = catalog.requiredByRisk?.[item.risk];
  const required = Array.isArray(rule) ? rule : (rule?.steps ?? []);
  const missingRequired = required.filter((name) => !item.verify.includes(name));
  if (missingRequired.length)
    return {
      status: Status.BLOCKED_INVALID,
      reasons: [`risk ${item.risk} requires verify steps: ${missingRequired.join(', ')}`],
    };
  if (
    (rule?.productTest || TOP_TIER_RISKS.has(item.risk)) &&
    !resolved.steps.some(
      (step) => step.productTest === true && ['node-test', 'playwright-json'].includes(step.kind)
    )
  )
    return {
      status: Status.BLOCKED_INVALID,
      reasons: [`risk ${item.risk} requires a catalogued product behavior test`],
    };
  const reproCheck = resolveRepro(item, catalog);
  if (reproCheck?.error) return { status: Status.BLOCKED_INVALID, reasons: [reproCheck.error] };
  return { adapter, steps: resolved.steps, step: planned.choice, reproCheck };
}

function sampleFreeMemory() {
  const samples = [os.freemem()];
  const timer = setInterval(() => samples.push(os.freemem()), 1000);
  return () => {
    clearInterval(timer);
    samples.push(os.freemem());
    return { minFreeMemMb: Math.round(Math.min(...samples) / 1048576), samples: samples.length };
  };
}

/**
 * Run one work item to a terminal status.
 * @param {object} o
 * @param {string} o.repoRoot          repository the runner and its rules live in
 * @param {object} o.item              work item
 * @param {object} o.adapters          adapter name -> { verified, command, args, env?, quotaPattern?, briefOnStdin? }
 * @param {object} o.catalog           trusted verify catalog
 * @param {string[]} o.protectedPatterns
 * @param {string} [o.workdir]         override (tests); otherwise a worktree is created
 * @param {object} [o.modelTiers]      parsed model-tiers.json, for adapters whose args use {model}/{effort}
 * @param {object} [o.staging]         trusted repository, modelFamilies and reviewer transports
 * @param {boolean} [o.parallelSlots]  trusted controller opt-in after the legacy slot is fenced
 */
export async function runItem({
  repoRoot,
  item,
  adapters,
  catalog,
  protectedPatterns,
  workdir,
  env = process.env,
  now = Date.now,
  slotRoot = defaultSlotRoot(env),
  parallelSlots = false,
  runProcess = runWithTimeout,
  runAgy = runAgyJob,
  isolate = makePrivateDir,
  reconcile = false,
  profileRoot,
  modelTiers = {},
  staging,
}) {
  const itemStarted = Date.now();
  const deadline = itemStarted + item?.budget?.wallMinutes * 60_000;
  const remainingMs = () => deadline - Date.now();
  const admission = admitItem(repoRoot, item, adapters, catalog, modelTiers);
  if (admission.status) return admission;
  const { adapter, steps, step, reproCheck } = admission;

  const writerProfile = item.writerProfile ?? null;
  const profile = writerProfile ? checkCodexProfile(writerProfile, profileRoot) : null;
  if (profile && !profile.ok)
    return { status: Status.BLOCKED_ISOLATION, reasons: ['Codex profile: ' + profile.reason] };

  // One pinned profile per item (POLICY.md, D4): a Codex home or an agy user.
  const pinnedProfile = adapter.launcher ? item.writer.profile : writerProfile;

  const runId = randomUUID();
  const isolationFailure = checkIsolation(repoRoot, slotRoot, isolate);
  if (isolationFailure) return isolationFailure;
  if (reconcile) reconcileRoots(repoRoot, slotRoot);
  const held = claim(repoRoot, item.id, { runId });
  if (!held.ok) return { status: Status.CLAIMED_ELSEWHERE, holder: held.holder };
  const previous = readCheckpoint(repoRoot, item.id);
  if (previous?.writerProfile && previous.writerProfile !== pinnedProfile) {
    release(repoRoot, item.id, runId);
    return {
      status: Status.BLOCKED_INVALID,
      reasons: ['Work Item is already pinned to a different profile'],
    };
  }
  // The slot records which repository and item own it, so a reconcile from any
  // checkout reads the right checkpoint before freeing it.
  const slot =
    parallelSlots === true
      ? claimParallelWriter(slotRoot, {
          adapter: item.writer.adapter,
          profile: pinnedProfile,
          itemId: item.id,
          repoRoot: path.resolve(repoRoot),
          runId,
        })
      : claim(slotRoot, WRITER_SLOT, {
          runId,
          meta: { repoRoot: path.resolve(repoRoot), itemId: item.id },
        });
  if (!slot.ok) {
    release(repoRoot, item.id, runId);
    if (slot.reason === 'ITEM_BUSY')
      return { status: Status.CLAIMED_ELSEWHERE, holder: slot.holder };
    if (slot.reason === 'PARALLEL_FENCE_REQUIRED' || slot.reason === 'INVALID_RESERVATION')
      return { status: Status.BLOCKED_ISOLATION, reasons: [slot.reason] };
    return { status: Status.WRITER_SLOT_BUSY, holder: slot.holder };
  }

  const dir = itemDir(repoRoot, item.id);
  const telemetryFile = path.join(stateDir(repoRoot), 'telemetry.jsonl');
  const attempt = (previous?.attempt ?? 0) + 1;
  let result = { status: Status.BLOCKED_REPAIR, failures: [] };
  const repro = reproCheck ? { base: null, head: null } : null;
  let keepClaims = false;
  // The most recent launch (writer or verify step) and its proof files. Claims
  // are released only when this launch is proven stopped.
  let lastLaunch = null;
  // Runs a launch and records a supervisor-confirmed "nothing started" result,
  // so it does not hold the claims. A thrown launch is not such a result.
  const supervise = async (pending) => {
    const r = await pending;
    if (r && r.launched === false && lastLaunch) lastLaunch = { ...lastLaunch, notLaunched: true };
    return r;
  };
  const supervised = async (...args) => supervise(runProcess(...args));
  let wd = null;
  // The same builder the adapter contract check uses, so no placeholder is ever sent.
  const writerArgs = (values) => {
    const built = materializeArgs(item.writer.adapter, adapter, {
      tiers: modelTiers,
      risk: item.risk,
      values,
      prefix: writerProfile ? CODEX_PROFILE_ARGS : [],
    });
    if (built.error) throw new Error(built.error);
    return built.args;
  };
  try {
    const prepared = prepareWorktree(repoRoot, item, workdir);
    if (prepared.error) {
      result = { status: Status.BLOCKED_WORKTREE, failures: [prepared.error] };
      return result;
    }
    wd = prepared.workdir;
    const childEnv = buildEnv(env);
    let failures = [];
    for (let round = 0; round <= item.budget.repairRounds; round += 1) {
      if (round > 0 && writerProfile && !checkCodexProfile(writerProfile, profileRoot).ok) {
        result = {
          status: Status.BLOCKED_ISOLATION,
          failures: ['Codex profile ACL no longer verified'],
        };
        break;
      }
      const roundStarted = Date.now();
      const start = treeState(wd);
      const running = {
        id: item.id,
        runId,
        owner: { pid: process.pid, host: os.hostname() },
        slotRoot,
        attempt,
        round,
        workdir: wd,
        baseSha: item.baseSha,
        headSha: start.head,
        writerProfile: pinnedProfile,
        status: Status.RUNNING,
        lastFailures: failures,
        ...(repro ? { repro } : {}),
      };
      writeCheckpoint(repoRoot, item.id, running);
      // Every launch (writer or verify step) is recorded before it starts, with
      // the host pid right after spawn and the started proof when it appears,
      // so a crash at any point leaves evidence for reconcile.
      let current = running;
      const persist = (patch) => {
        current = { ...current, ...patch };
        writeCheckpoint(repoRoot, item.id, current);
      };
      const launchHooks = (phase) => ({
        onLaunch: (launch) => {
          persist({ phase, launch });
          lastLaunch = { ...launch, phase };
        },
        onSpawn: ({ hostPid }) => {
          lastLaunch = { ...lastLaunch, hostPid };
          persist({ launch: { ...current.launch, hostPid } });
        },
        onStarted: (started) => persist({ host: started, launch: { ...current.launch, started } }),
      });
      const roundDir = path.join(dir, `attempt-${attempt}`, `round-${round}`);
      fs.mkdirSync(roundDir, { recursive: true });
      const prove = (sha, phase) =>
        runRepro({
          workdir: wd,
          baseSha: item.baseSha,
          sha,
          check: reproCheck,
          env: childEnv,
          logFile: path.join(roundDir, `repro-${phase}.log`),
          remainingMs,
          runProcess: supervised,
          launchHooks: launchHooks(`REPRO:${phase}`),
        });
      if (repro && round === 0) {
        repro.base = await prove(item.baseSha, 'base');
        persist({ repro });
        if (repro.base.verdict !== 'RED') {
          if (repro.base.stopUnverified) keepClaims = true;
          result = {
            status: repro.base.stopUnverified
              ? Status.BLOCKED_STOP_UNVERIFIED
              : Status.BLOCKED_REPRO,
            repro,
          };
          break;
        }
      }
      const writerTimeout = remainingMs();
      if (writerTimeout <= 0) {
        result = { status: Status.BLOCKED_DEADLINE, failures: ['ITEM_DEADLINE: budget spent'] };
        break;
      }
      const briefFile = path.join(roundDir, 'brief.md');
      fs.writeFileSync(
        briefFile,
        buildBrief(item, steps, failures, adapter.commitByRunner === true),
        'utf8'
      );
      const writerLog = path.join(roundDir, 'writer.log');

      const stopSampling = sampleFreeMemory();
      let writerMemory;
      let w;
      try {
        w = adapter.launcher
          ? await supervise(
              runAgyWriter({
                runAgy,
                user: pinnedProfile,
                prompt: fs.readFileSync(briefFile, 'utf8'),
                cwd: wd,
                attempt,
                deadlineAt: deadline,
                onLaunch: launchHooks('WRITER').onLaunch,
              })
            )
          : await supervised(
              adapter.command,
              writerArgs({
                briefFile,
                workdir: wd,
                profile: writerProfile ?? item.writer.profile ?? '',
              }),
              {
                cwd: wd,
                env: buildEnv(
                  env,
                  {
                    ...(adapter.env ?? {}),
                    FACTORY_ITEM_ID: item.id,
                    FACTORY_ALLOWED_PATHS: JSON.stringify(item.allowedPaths),
                  },
                  profile?.directory
                ),
                timeoutMs: writerTimeout,
                logFile: writerLog,
                stdoutMaxBytes: adapter.usageParser === 'codex-jsonl' ? MAX_LOG_BYTES : undefined,
                circuitBreaker:
                  process.platform === 'win32' &&
                  item.writer.adapter === 'codex' &&
                  adapter.usageParser === 'codex-jsonl'
                    ? createSandboxBreaker()
                    : undefined,
                // Persist the job host's identity as soon as it exists, so a restart
                // can see a host that is still alive and keep the claim.
                ...launchHooks('WRITER'),
                stdinText: adapter.briefOnStdin ? fs.readFileSync(briefFile, 'utf8') : undefined,
              }
            );
      } finally {
        // Stop sampling even when the launch throws, or the timer keeps the process alive.
        writerMemory = stopSampling();
      }
      const usage = parseUsage(w.stdoutTail ?? '', adapter.usageParser, {
        truncated:
          w.streamDrained !== true ||
          w.stdoutTruncated !== false ||
          (adapter.usageParser === 'codex-jsonl' && w.logDroppedBytes > 0),
      });
      const record = {
        at: new Date(now()).toISOString(),
        id: item.id,
        runId,
        attempt,
        round,
        adapter: item.writer.adapter,
        profile: writerProfile ?? item.writer.profile ?? null,
        writerExitCode: w.exitCode,
        writerTimedOut: w.timedOut,
        writerStopVerified: w.stoppedVerified,
        writerError: w.error ?? null,
        writerWallMs: w.wallTimeMs,
        writerPeakJobMemoryMb: w.peakJobMemoryMb,
        minFreeMemMb: writerMemory.minFreeMemMb,
        freeMemSamples: writerMemory.samples,
        tokens: usage.tokens,
        requestedModel: step?.model ?? null,
        requestedEffort: step?.effort ?? null,
        upstreamModel: usage.upstreamModel,
        adapterTier: adapter.tier ?? null,
        founderMinutes: 'UNKNOWN',
      };

      if (!w.stoppedVerified) {
        // A writer that may still be running owns the worktree; keep the claims.
        keepClaims = true;
        result = {
          status: Status.BLOCKED_STOP_UNVERIFIED,
          failures: [`writer stop not proven (${w.error ?? 'processes remain'})`],
        };
        appendJsonl(telemetryFile, {
          ...record,
          roundWallMs: Date.now() - roundStarted,
          status: result.status,
        });
        break;
      }
      if (adapter.launcher && !w.launched) {
        // The launcher refused before the start. A repair round cannot fix that.
        const status = w.deadlinePassed ? Status.BLOCKED_DEADLINE : Status.BLOCKED_ISOLATION;
        result = { status, failures: ['AGY launcher: ' + w.error] };
        appendJsonl(telemetryFile, {
          ...record,
          roundWallMs: Date.now() - roundStarted,
          status: result.status,
        });
        break;
      }
      if (adapter.launcher && w.claimKept) {
        keepClaims = true;
        result = {
          status: Status.BLOCKED_ISOLATION,
          failures: ['AGY stopped but its mailbox claim could not be released'],
        };
        appendJsonl(telemetryFile, {
          ...record,
          roundWallMs: Date.now() - roundStarted,
          status: result.status,
        });
        break;
      }
      if (w.circuitBreakerTripped) {
        result = { status: Status.BLOCKED_ISOLATION, failures: [w.error ?? SANDBOX_LOOP] };
        appendJsonl(telemetryFile, {
          ...record,
          roundWallMs: Date.now() - roundStarted,
          status: result.status,
        });
        break;
      }
      if (hasQuotaError(w)) {
        result = {
          status: Status.BLOCKED_QUOTA,
          retryAt: 'UNKNOWN',
          failures: ['structured writer quota error'],
        };
        appendJsonl(telemetryFile, {
          ...record,
          roundWallMs: Date.now() - roundStarted,
          status: result.status,
        });
        break;
      }

      // The writer's own outcome decides first: a failed or timed-out writer
      // never reaches VERIFIED_LOCAL, whatever the files look like.
      const writerFailures = [];
      if (w.error) writerFailures.push(`WRITER_ERROR: ${w.error}`);
      if (w.timedOut) writerFailures.push('WRITER_TIMEOUT: killed at the wall-time budget');
      else if (w.exitCode !== 0) writerFailures.push(`WRITER_EXIT: ${w.exitCode}`);

      if (writerFailures.length === 0 && adapter.commitByRunner === true)
        writerFailures.push(...commitWriterChanges(wd, start.head, item, protectedPatterns));

      const sha = treeState(wd).head;
      const gate =
        writerFailures.length === 0
          ? await runGate({
              workdir: wd,
              item,
              steps,
              env: childEnv,
              protectedPatterns,
              logDir: path.join(roundDir, 'gate'),
              remainingMs,
              runProcess: supervised,
              launchHooks,
            })
          : { ok: false, failures: [], verify: [], verifyWallMs: 0, stopUnverified: false };
      if (gate.stopUnverified) {
        keepClaims = true;
        result = { status: Status.BLOCKED_STOP_UNVERIFIED, failures: gate.failures, sha };
        appendJsonl(telemetryFile, {
          ...record,
          sha,
          gateFailures: gate.failures,
          roundWallMs: Date.now() - roundStarted,
          status: result.status,
        });
        break;
      }
      const roundFailures = [...writerFailures, ...gate.failures];
      if (repro) {
        repro.head = gate.ok ? await prove(sha, 'head') : null;
        persist({ repro });
        if (repro.head && repro.head.verdict !== 'GREEN')
          roundFailures.push(`REPRO_HEAD_${repro.head.verdict}: ${reproCheck.id}`);
      }
      const endHead = treeState(wd).head;
      if (endHead !== sha) roundFailures.push('HEAD_MOVED: the commit changed during the gate');
      const ok = roundFailures.length === 0 && gate.ok;
      appendJsonl(telemetryFile, {
        ...record,
        sha,
        gateOk: gate.ok && (!repro || repro.head?.verdict === 'GREEN'),
        gateFailures: roundFailures,
        ...(repro ? { repro } : {}),
        verify: gate.verify.map(({ name, exitCode, counts, wallTimeMs, peakJobMemoryMb }) => ({
          name,
          exitCode,
          counts,
          wallTimeMs,
          peakJobMemoryMb,
        })),
        verifyWallMs: gate.verifyWallMs,
        roundWallMs: Date.now() - roundStarted,
        firstPass: ok && round === 0,
        repairRounds: round,
        status: ok ? Status.VERIFIED_LOCAL : 'ROUND_FAILED',
      });
      if (ok) {
        result = { status: Status.VERIFIED_LOCAL, sha, repairRounds: round };
        if (staging && item.reviewer) {
          const staged = await reviewAndStage({
            staging,
            item,
            adapter,
            usage,
            gate,
            repro,
            sha,
            wd,
            roundDir,
            protectedPatterns,
            remainingMs,
            persist,
          });
          if (staged.status === Status.BLOCKED_STOP_UNVERIFIED) keepClaims = true;
          result = { ...result, ...staged };
        }
        break;
      }
      if (repro?.head?.verdict === 'UNKNOWN') {
        if (repro.head.stopUnverified) keepClaims = true;
        result = {
          status: repro.head.stopUnverified ? Status.BLOCKED_STOP_UNVERIFIED : Status.BLOCKED_REPRO,
          failures: roundFailures,
          sha,
          repro,
        };
        break;
      }
      failures = roundFailures;
      result = { status: Status.BLOCKED_REPAIR, failures, sha };
    }
    return result;
  } finally {
    // Whatever happened above, including a thrown error, a launch that is not
    // proven stopped keeps both claims and stays on the checkpoint.
    if (!launchStopProven(lastLaunch)) keepClaims = true;
    writeCheckpoint(repoRoot, item.id, {
      id: item.id,
      runId,
      owner: { pid: process.pid, host: os.hostname() },
      attempt,
      workdir: wd,
      baseSha: item.baseSha,
      headSha: wd ? treeState(wd).head : null,
      writerProfile: pinnedProfile,
      itemWallMs: Date.now() - itemStarted,
      ...result,
      ...(repro ? { repro } : {}),
      launch: lastLaunch,
      claimsKept: keepClaims,
      published: false,
    });
    if (!keepClaims) {
      if (parallelSlots === true) slot.release();
      else release(slotRoot, WRITER_SLOT, runId);
      release(repoRoot, item.id, runId);
    }
  }
}

function hasQuotaError(writer) {
  if (
    !Number.isInteger(writer.exitCode) ||
    writer.exitCode === 0 ||
    writer.timedOut ||
    writer.error ||
    writer.streamDrained !== true
  )
    return false;

  for (const line of (writer.stdoutTail ?? '').split(/\r?\n/)) {
    try {
      const event = JSON.parse(line);
      const error =
        event?.type === 'error' ? event : event?.type === 'turn.failed' ? event.error : null;
      if (!error) continue;
      if (['usage_limit_reached', 'rate_limit_exceeded', 'insufficient_quota'].includes(error.code))
        return true;
      if (
        /^(?:You(?:'ve| have) hit your usage limit|Rate limit (?:reached|exceeded))\b/i.test(
          error.message ?? ''
        )
      )
        return true;
    } catch {
      // Plain diagnostic text is not a provider error event.
    }
  }
  return false;
}

function checkIsolation(repoRoot, slotRoot, isolate = makePrivateDir) {
  for (const [label, dir] of [
    ['state', stateDir(repoRoot)],
    ['slot', stateDir(slotRoot)],
  ]) {
    const acl = isolate(dir);
    if (!acl.ok)
      return { status: Status.BLOCKED_ISOLATION, reasons: [label + ' directory: ' + acl.reason] };
  }
  return null;
}

function reconcileRoots(repoRoot, slotRoot) {
  return [...reconcileClaims(repoRoot), ...reconcileClaims(slotRoot, { checkpointRoot: repoRoot })];
}

function loadJson(name) {
  return readJson(path.join(HERE, name), {});
}

async function main(argv) {
  const [cmd, arg] = argv;
  const repoRoot = git(process.cwd(), ['rev-parse', '--show-toplevel']);
  if (cmd === 'reconcile') {
    const slotRoot = defaultSlotRoot();
    const failure = checkIsolation(repoRoot, slotRoot);
    console.log(JSON.stringify(failure ?? reconcileRoots(repoRoot, slotRoot), null, 2));
    return failure ? 1 : 0;
  }
  if (cmd === 'status' && arg) {
    if (!WORK_ITEM_ID.test(arg)) {
      console.error('Invalid Factory Work Item ID');
      return 2;
    }
    const checkpoint = readCheckpoint(repoRoot, arg);
    console.log(JSON.stringify(checkpoint, null, 2));
    return checkpoint ? 0 : 1;
  }
  if ((cmd === 'run' || cmd === 'validate') && arg) {
    const item = readJson(path.resolve(arg));
    const adapters = loadJson('adapters.json');
    const catalog = loadJson('verify-catalog.json');
    const modelTiers = loadJson('model-tiers.json');
    if (cmd === 'validate') {
      const admission = admitItem(repoRoot, item, adapters, catalog, modelTiers);
      const result = admission.status ? admission : { status: 'VALID_ITEM', id: item.id };
      console.log(JSON.stringify(result, null, 2));
      return admission.status ? 1 : 0;
    }
    const result = await runItem({
      repoRoot,
      item,
      reconcile: true,
      adapters,
      catalog,
      modelTiers,
      protectedPatterns: loadJson('protected-paths.json').protected,
    });
    console.log(JSON.stringify(result, null, 2));
    return result.status === Status.VERIFIED_LOCAL ? 0 : 1;
  }
  console.error('usage: runner.mjs run|validate <work-item.json> | status <ID> | reconcile');
  return 2;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
