#!/usr/bin/env node
// Claude Code PreToolUse hook for factory writers.
// Early feedback only: it stops the obvious mistakes before they happen. The
// runner's local gate and the protected-path check are what actually decide.
//
// Exit 2 blocks the tool call and shows the message to the model.
// Allowed paths come from FACTORY_ALLOWED_PATHS (JSON array), set by the runner.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { globToRegExp, normalisePath } from '../protected-paths.mjs';

const WRITE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

// Commands with effects the runner never wants from a writer.
const DESTRUCTIVE = [
  /\brm\s+-[a-z]*r[a-z]*f?\b/i,
  /\bRemove-Item\b[^\n]*-Recurse/i,
  /\bgit\s+push\b/i,
  /\bgit\s+reset\s+--hard\b/i,
  /\bgit\s+clean\s+-[a-z]*f/i,
  /\bgit\s+(checkout|restore)\s+(--\s+)?\.(\s|$)/i,
  /--no-verify\b/i,
  /\bdocker\s+(system|volume|image)\s+prune\b/i,
  /\bdocker\s+volume\s+rm\b/i,
  /\bdrop\s+(table|database|schema)\b/i,
  /\bgh\s+pr\s+(merge|create)\b/i,
];
const SECRET_FILE = /(^|[\\/\s'"])\.env(\.[\w-]+)?($|[\s'"])/i;

function realRelative(cwd, filePath) {
  const abs = path.resolve(cwd, filePath);
  let real = abs;
  try {
    real = fs.realpathSync(abs);
  } catch {
    // A new file has no real path yet; resolve its parent instead.
    try {
      real = path.join(fs.realpathSync(path.dirname(abs)), path.basename(abs));
    } catch {
      real = abs;
    }
  }
  const root = fs.realpathSync(cwd);
  return normalisePath(path.relative(root, real));
}

/** @returns {string|null} a reason to block, or null to allow */
export function decide(event, { cwd, allowedPaths }) {
  const tool = event.tool_name;
  const input = event.tool_input || {};
  if (WRITE_TOOLS.has(tool)) {
    const target = input.file_path || input.notebook_path;
    if (!target) return null;
    const rel = realRelative(cwd, target);
    if (rel.startsWith('..') || path.isAbsolute(rel))
      return `blocked: ${target} is outside the worktree`;
    const ok = allowedPaths.some((p) => globToRegExp(normalisePath(p)).test(rel));
    if (!ok) return `blocked: ${rel} is not in this work item's allowed paths`;
    return null;
  }
  if (tool === 'Read' && input.file_path && SECRET_FILE.test(` ${input.file_path} `)) {
    return 'blocked: .env files are not readable by factory writers';
  }
  if (tool === 'Bash') {
    const cmd = String(input.command || '');
    const hit = DESTRUCTIVE.find((re) => re.test(cmd));
    if (hit) return `blocked: command matches a forbidden pattern (${hit.source})`;
    if (SECRET_FILE.test(` ${cmd} `)) return 'blocked: commands may not touch .env files';
  }
  return null;
}

function main() {
  let allowedPaths;
  try {
    allowedPaths = JSON.parse(process.env.FACTORY_ALLOWED_PATHS || '');
  } catch {
    process.stderr.write('blocked: FACTORY_ALLOWED_PATHS is missing; the runner must set it\n');
    return 2;
  }
  const event = JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
  const reason = decide(event, { cwd: event.cwd || process.cwd(), allowedPaths });
  if (reason) {
    process.stderr.write(reason + '\n');
    return 2;
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
