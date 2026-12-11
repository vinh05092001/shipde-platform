// Decide whether a set of changed paths touches a protected path.
// Pure functions plus a small CLI so the local gate and CI share one rule.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** Convert a glob with `**`, `*` and `?` into an anchored RegExp. */
export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i];
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        // `**/` matches zero or more directories; a trailing `**` matches anything.
        if (glob[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else {
        re += '[^/]*';
      }
    } else if (ch === '?') {
      re += '[^/]';
    } else {
      re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${re}$`);
}

/** Normalise a git path: forward slashes, no leading ./ */
export function normalisePath(p) {
  return String(p).replace(/\\/g, '/').replace(/^\.\//, '');
}

/**
 * @param {string[]} changed paths reported by git (both sides of a rename included)
 * @param {string[]} patterns protected globs
 * @returns {{ path: string, pattern: string }[]} every changed path that is protected
 */
export function findProtected(changed, patterns) {
  const compiled = patterns.map((pattern) => ({ pattern, re: globToRegExp(pattern) }));
  const hits = [];
  for (const raw of changed) {
    const path = normalisePath(raw);
    if (!path) continue;
    const match = compiled.find(({ re }) => re.test(path));
    if (match) hits.push({ path, pattern: match.pattern });
  }
  return hits;
}

/**
 * Paths changed between two commits, with rename and copy sources included
 * so moving a protected file out of its folder is still caught.
 */
export function changedPaths(base, head, cwd = process.cwd()) {
  const out = execFileSync(
    'git',
    ['diff', '--name-status', '-z', '--find-renames', '--find-copies', `${base}...${head}`],
    { cwd, encoding: 'utf8' }
  );
  const fields = out.split('\0').filter((f) => f !== '');
  const paths = [];
  for (let i = 0; i < fields.length; ) {
    const status = fields[i];
    if (/^[RC]/.test(status)) {
      paths.push(fields[i + 1], fields[i + 2]);
      i += 3;
    } else {
      paths.push(fields[i + 1]);
      i += 2;
    }
  }
  return paths;
}

function main(argv) {
  const args = Object.fromEntries(
    argv.reduce((acc, a, i, all) => {
      if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1]]);
      return acc;
    }, [])
  );
  if (!args.base || !args.head || !args.policy) {
    console.error(
      'usage: protected-paths.mjs --base <sha> --head <sha> --policy <protected-paths.json>'
    );
    return 2;
  }
  const policy = JSON.parse(readFileSync(args.policy, 'utf8'));
  const hits = findProtected(changedPaths(args.base, args.head), policy.protected);
  if (hits.length === 0) {
    console.log('PROTECTED_PATHS_CLEAN');
    return 0;
  }
  for (const h of hits) console.log(`PROTECTED_PATH_CHANGED ${h.path} (matches ${h.pattern})`);
  return 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main(process.argv.slice(2));
}
