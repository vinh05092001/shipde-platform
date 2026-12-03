'use strict';

/**
 * Worker-side verification runs only checks that need no external services.
 * Scripts that need PostgreSQL, Redis or object storage are listed in
 * sources.json (dispatch.verification.infraDependentScripts) and are deferred
 * to GitHub CI, which is the final verification for the exact head SHA.
 * Nothing here weakens a gate: a deferred script still has to be green in CI
 * before the item is complete (see ci-gate.js).
 */

const fs = require('fs');
const path = require('path');

function verificationConfig(dispatch) {
  const d = dispatch || require('./sources.json').dispatch || {};
  const v = d.verification || {};
  const list = (x) => (Array.isArray(x) ? x.map(String) : []);
  return {
    infraDependentScripts: list(v.infraDependentScripts),
    infraFreeSupplements: list(v.infraFreeSupplements),
  };
}

function packageScripts(cwd) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8'));
    return pkg && pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
  } catch (_) {
    return {};
  }
}

// `bun run <script>` is the repository runner; `pnpm <script>` stays readable
// for work items written before the Bun migration. A bare `bun <name>` is not
// a script call (`bun test` is Bun's own test runner), so it never matches.
const SEGMENT = /^\s*(?:bun\s+run|pnpm(?:\s+run)?)\s+([A-Za-z0-9:_.-]+)\s*$/;

const PNPM_FILTER_FLAGS = new Set(['--filter', '-F']);
const PNPM_DIR_FLAGS = new Set(['-C', '--dir']);

// One `pnpm ...` call in its Bun form; any other segment is returned unchanged.
function pnpmSegmentToBun(segment) {
  const m = /^(\s*)pnpm(\s+.*)?$/.exec(segment);
  if (!m) return segment;
  const tokens = String(m[2] || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const runFlags = [];
  while (tokens.length > 0 && tokens[0].startsWith('-')) {
    const flag = tokens.shift();
    if (PNPM_FILTER_FLAGS.has(flag) && tokens.length > 0) {
      runFlags.push('--filter', tokens.shift());
    } else if (/^--filter=/.test(flag)) {
      runFlags.push(flag);
    } else if (flag === '-r' || flag === '--recursive') {
      runFlags.push('--filter', "'*'");
    } else if (PNPM_DIR_FLAGS.has(flag) && tokens.length > 0) {
      runFlags.push('--cwd', tokens.shift());
    } else {
      runFlags.push(flag);
    }
  }
  const sub = tokens[0];
  let out;
  if (sub === 'install' || sub === 'i') out = ['bun', 'install', ...tokens.slice(1)];
  else if (sub === 'add' || sub === 'remove') out = ['bun', sub, ...tokens.slice(1)];
  else if (sub === 'rm' || sub === 'uninstall') out = ['bun', 'remove', ...tokens.slice(1)];
  else if (sub === 'dlx') out = ['bunx', ...tokens.slice(1)];
  else {
    // `pnpm run x`, `pnpm exec x` and `pnpm x` all resolve a script, then a local bin,
    // which is exactly what `bun run x` does (`pnpm test` is the script, not `bun test`).
    const rest = sub === 'run' || sub === 'exec' ? tokens.slice(1) : tokens;
    out = ['bun', 'run', ...runFlags, ...rest];
  }
  return m[1] + out.join(' ');
}

/**
 * TASK-AI-270: the repository and its workers are Bun-only, so a verification
 * command written with pnpm (work items authored before the migration) runs as
 * its Bun equivalent instead of failing on a missing pnpm binary.
 */
function toBunCommand(command) {
  return String(command || '')
    .split(/(\s*(?:&&|\|\||;|\|)\s*)/)
    .map((part, i) => (i % 2 === 1 ? part : pnpmSegmentToBun(part)))
    .join('');
}

/**
 * @returns { command, deferred: string[], added: string[] }
 */
function deriveInfraFreeCommand(command, options) {
  const o = options || {};
  const cfg = o.config || verificationConfig(o.dispatch);
  const scripts = o.scripts || packageScripts(o.cwd || process.cwd());
  const deferredSet = new Set(cfg.infraDependentScripts);
  const kept = [];
  const deferred = [];
  const present = new Set();
  for (const segment of String(command || '').split('&&')) {
    const m = SEGMENT.exec(segment);
    if (m && deferredSet.has(m[1])) {
      deferred.push(m[1]);
      continue;
    }
    if (m) present.add(m[1]);
    if (segment.trim()) kept.push(toBunCommand(segment.trim()));
  }
  const added = [];
  if (deferred.length > 0) {
    for (const name of cfg.infraFreeSupplements) {
      if (scripts[name] && !present.has(name) && !deferredSet.has(name)) {
        kept.push('bun run ' + name);
        added.push(name);
      }
    }
  }
  return { command: kept.join(' && '), deferred, added };
}

module.exports = { verificationConfig, deriveInfraFreeCommand, toBunCommand };
