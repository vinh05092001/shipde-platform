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

// Executables that exist only on a Node.js toolchain. A Bun-only worker has none of
// them, so a verification command that still names one is either translated to its
// Bun form (tsx, node, npx) or refused with NODE_ONLY_COMMAND, never passed through
// to fail later as "command not found" (TASK-AI-270 review mq2).
const NODE_ONLY_BINS = new Set([
  'node',
  'nodejs',
  'tsx',
  'npx',
  'pnpx',
  'ts-node',
  'ts-node-esm',
  'ts-node-dev',
  'nodemon',
  'npm',
  'yarn',
]);

function nodeOnlyError(segment, reason) {
  const err = new Error(
    'NODE_ONLY_COMMAND: `' +
      String(segment).trim() +
      '` needs a Node.js-only executable (' +
      reason +
      '); workers are Bun-only (TASK-AI-270). Write the command with bun, e.g. `bun test ./<spec>`.'
  );
  err.code = 'NODE_ONLY_COMMAND';
  return err;
}

function workspacePackageDir(name, root) {
  let globs = [];
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    const ws = pkg && pkg.workspaces;
    globs = Array.isArray(ws) ? ws : ws && Array.isArray(ws.packages) ? ws.packages : [];
  } catch (_) {
    return null;
  }
  for (const glob of globs) {
    const m = /^([^*]+)\/\*$/.exec(String(glob));
    const candidates = m ? [] : [String(glob)];
    if (m) {
      try {
        for (const entry of fs.readdirSync(path.join(root, m[1])))
          candidates.push(m[1] + '/' + entry);
      } catch (_) {
        continue;
      }
    }
    for (const dir of candidates) {
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(root, dir, 'package.json'), 'utf8'));
        if (pkg && pkg.name === name) return dir;
      } catch (_) {
        // not a workspace package
      }
    }
  }
  return null;
}

// Where a pnpm-scoped node-only call has to run: the package directory named by
// --filter/-C, resolved against the workspaces of the repository at `root`.
function scopeDir(runFlags, segment, root) {
  if (runFlags.length === 0) return null;
  if (runFlags.length === 2 && runFlags[0] === '--cwd') return runFlags[1];
  let name = null;
  if (runFlags.length === 2 && runFlags[0] === '--filter') name = runFlags[1];
  else if (runFlags.length === 1 && /^--filter=/.test(runFlags[0])) name = runFlags[0].slice(9);
  if (!name || /[*'"]/.test(name)) {
    throw nodeOnlyError(segment, 'scope ' + runFlags.join(' ') + ' is not one package');
  }
  const dir = workspacePackageDir(name, root);
  if (!dir) throw nodeOnlyError(segment, 'workspace package ' + name + ' not found');
  return dir;
}

// `bun test` reads a bare word as a name filter; a spec path needs a ./ prefix.
function asTestPath(file) {
  return /^(?:\.{1,2}\/|\/|[A-Za-z]:)/.test(file) ? file : './' + file;
}

/** Splits on blanks outside quotes; quotes are kept, so the word is passed back to the shell as written. */
function shellWords(text) {
  return String(text).match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || [];
}

/**
 * `tsx ...`, `node ...` or `npx ...` (tokens[0]) in the form the rest of the
 * migration uses (see apps/worker and packages/testkit package.json):
 * `tsx|node --test a b` -> `bun test ./a ./b`, `tsx file` -> `bun file`.
 * Anything without a Bun equivalent throws NODE_ONLY_COMMAND.
 */
function nodeBinToBun(tokens, dir, segment, root) {
  const bin = tokens[0];
  if (bin === 'npx' || bin === 'pnpx') {
    const rest = tokens.slice(1);
    while (rest[0] === '--yes' || rest[0] === '-y') rest.shift();
    if (rest.length === 0) throw nodeOnlyError(segment, bin + ' without a command');
    if (NODE_ONLY_BINS.has(rest[0])) return nodeBinToBun(rest, dir, segment, root);
    return (dir ? 'bun --cwd=' + dir + ' x ' : 'bunx ') + rest.join(' ');
  }
  if (bin === 'npm' || bin === 'yarn') {
    // `npm test`, `npm run x`, `npm exec x`, `yarn x` resolve a script or bin like `bun run x`.
    const sub = tokens[1];
    if (sub === 'install' || sub === 'ci' || (bin === 'yarn' && tokens.length === 1)) {
      return ['bun', 'install', ...tokens.slice(2)].join(' ');
    }
    const rest =
      sub === 'run' || sub === 'exec' || sub === 'run-script' ? tokens.slice(2) : tokens.slice(1);
    if (rest.length === 0 || rest[0].startsWith('-'))
      throw nodeOnlyError(segment, bin + ' ' + (sub || ''));
    if (NODE_ONLY_BINS.has(rest[0])) return nodeBinToBun(rest, dir, segment, root);
    return ['bun', 'run', ...(dir ? ['--cwd', dir] : []), ...rest].join(' ');
  }
  if (bin !== 'tsx' && bin !== 'node' && bin !== 'nodejs') throw nodeOnlyError(segment, bin);
  const runtimeFlags = [];
  const testFlags = [];
  let testMode = false;
  let i = 1;
  for (; i < tokens.length && tokens[i].startsWith('-'); i++) {
    const t = tokens[i];
    const eq = t.indexOf('=');
    const flag = eq === -1 ? t : t.slice(0, eq);
    const inline = eq === -1 ? null : t.slice(eq + 1);
    const value = () => (inline !== null ? inline : tokens[++i]);
    if (
      (flag === '-e' || flag === '--eval' || flag === '-p' || flag === '--print') &&
      inline === null
    ) {
      // Bun evaluates `-e`/`-p` the same way; the script and its argv pass through as-is.
      if (testMode) throw nodeOnlyError(segment, bin + ' --test ' + flag);
      return ['bun', ...(dir ? ['--cwd=' + dir] : []), ...runtimeFlags, ...tokens.slice(i)].join(
        ' '
      );
    } else if (flag === '--test') testMode = true;
    else if (flag === '--test-name-pattern') testFlags.push('--test-name-pattern=' + value());
    else if (flag === '--test-concurrency') value();
    else if (flag === '--tsconfig') {
      const v = String(value());
      if (v !== 'tsconfig.json' && v !== './tsconfig.json')
        runtimeFlags.push('--tsconfig-override=' + v);
    } else if (flag === '--env-file' || flag === '--env-file-if-exists') {
      runtimeFlags.push('--env-file=' + value());
    } else if (flag === '--import' || flag === '--require' || flag === '-r') {
      // `node --import tsx` is the tsx loader; Bun runs TypeScript itself.
      const v = String(value());
      if (v !== 'tsx' && v !== 'tsx/esm' && v !== 'tsx/cjs') {
        throw nodeOnlyError(segment, bin + ' ' + flag + ' ' + v);
      }
    } else {
      throw nodeOnlyError(segment, bin + ' ' + t + ' has no Bun mapping');
    }
  }
  const args = tokens.slice(i);
  if (bin === 'tsx' && (args[0] === 'watch' || args[0] === 'test')) {
    throw nodeOnlyError(segment, 'tsx ' + args[0]);
  }
  const cwdFlag = dir ? ['--cwd=' + dir] : [];
  if (testMode) {
    if (args.length === 0) throw nodeOnlyError(segment, bin + ' --test without a spec path');
    return ['bun', ...cwdFlag, ...runtimeFlags, 'test', ...testFlags, ...args.map(asTestPath)].join(
      ' '
    );
  }
  if (args.length === 0) throw nodeOnlyError(segment, bin + ' without a script');
  return ['bun', ...cwdFlag, ...runtimeFlags, ...args].join(' ');
}

// One `pnpm ...` or node-only call in its Bun form; any other segment is returned unchanged.
function pnpmSegmentToBun(segment, root) {
  const bare = /^(\s*)(\S+)(\s+.*)?$/.exec(segment);
  if (bare && NODE_ONLY_BINS.has(bare[2])) {
    const tokens = shellWords(bare[2] + String(bare[3] || ''));
    return bare[1] + nodeBinToBun(tokens, null, segment, root);
  }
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
  else {
    // `pnpm run x`, `pnpm exec x` and `pnpm x` all resolve a script, then a local bin,
    // which is exactly what `bun run x` does (`pnpm test` is the script, not `bun test`).
    // A node-only bin (`pnpm exec tsx --test spec`, `pnpm dlx tsx x.ts`) is not installed
    // on a Bun-only worker, so it is translated in the package directory or refused.
    const rest = sub === 'run' || sub === 'exec' || sub === 'dlx' ? tokens.slice(1) : tokens;
    if (rest.length > 0 && NODE_ONLY_BINS.has(rest[0])) {
      return m[1] + nodeBinToBun(rest, scopeDir(runFlags, segment, root), segment, root);
    }
    out = sub === 'dlx' ? ['bunx', ...rest] : ['bun', 'run', ...runFlags, ...rest];
  }
  return m[1] + out.join(' ');
}

/**
 * TASK-AI-270: the repository and its workers are Bun-only, so a verification
 * command written with pnpm, tsx or node (work items authored before the
 * migration) runs as its Bun equivalent instead of failing on a missing binary.
 * A node-only executable with no Bun equivalent throws NODE_ONLY_COMMAND.
 * options.cwd is the repository root that resolves `--filter <package>`.
 */
function toBunCommand(command, options) {
  const root = (options && options.cwd) || process.cwd();
  return splitOnOperators(String(command || ''))
    .map((part, i) => (i % 2 === 1 ? part : pnpmSegmentToBun(part, root)))
    .join('');
}

const OPERATOR = /^\s*(?:&&|\|\||;|\|)\s*$/;

/**
 * Splits a command on &&, ||, ; and | outside quotes, keeping each operator
 * (with its spaces) at the odd indexes, like String#split with a capture group.
 */
function splitOnOperators(text) {
  const parts = [''];
  for (const piece of text.match(/"[^"]*"|'[^']*'|\s*(?:&&|\|\||;|\|)\s*|\s+|[^\s"'&|;]+|./g) ||
    []) {
    if (OPERATOR.test(piece)) parts.push(piece, '');
    else parts[parts.length - 1] += piece;
  }
  return parts;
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
    if (segment.trim()) kept.push(toBunCommand(segment.trim(), { cwd: o.cwd }));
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
