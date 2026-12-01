#!/usr/bin/env node
// Read-only check of the AGY pilot directories the operator provisioned under
// %ProgramData%\ShipDeFactoryPilot, one per worker in AGY_USERS. AGY signs in per
// Windows user, so each directory belongs to one agyNN user. The rule is exact: the
// directory is owned by the current user, does not inherit, and grants only
// SYSTEM, Administrators and the current user full control and its own agyNN
// user Modify. Anything else, or an unreadable ACL, fails closed.
//
// This is not a writer adapter: launching AGY as an agyNN user is not built
// (see docs/ai-factory/FREEZE.md), and POLICY D4 requires checking that AGY is
// used through a route Google supports for scripted use before any pilot.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { systemTool } from '../logs.mjs';

// The AGY workers. agy08 is the coordinator and never takes a job. The patterns
// in agy-worker.ps1 and deploy-agy-pool.ps1 must name the same users.
export const AGY_USERS = ['01', '02', '03', '04', '05', '06', '07', '09', '10'].map(
  (n) => 'agy' + n
);
const SYSTEM_SID = 'S-1-5-18';
const ADMINISTRATORS_SID = 'S-1-5-32-544';
const POWERSHELL = ['WindowsPowerShell', 'v1.0', 'powershell.exe'];

export function pilotRoot(env = process.env) {
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'programdata');
  return key ? path.join(env[key], 'ShipDeFactoryPilot') : null;
}

function runPowerShell(script) {
  const exe = systemTool(POWERSHELL);
  if (!exe) return { status: null, stdout: '' };
  return spawnSync(exe, ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
  });
}

const quote = (s) => "'" + String(s).replace(/'/g, "''") + "'";

/**
 * The ACL of one directory in SID form, with rights, plus the SIDs of the
 * current user and the named agy user. Only SIDs and rights names leave
 * PowerShell; a failure reports its category, never paths.
 */
export function readPilotAcl(dir, user, { run = runPowerShell } = {}) {
  const script =
    "$ErrorActionPreference = 'Stop'; try { " +
    "foreach ($m in @('Microsoft.PowerShell.Security', 'Microsoft.PowerShell.Utility')) { " +
    'Import-Module "$PSHOME\\Modules\\$m\\$m.psd1" }; ' +
    '$sid = [Security.Principal.SecurityIdentifier]; ' +
    `$a = Microsoft.PowerShell.Security\\Get-Acl -LiteralPath ${quote(dir)}; ` +
    (user === null
      ? '$agy = $null; '
      : `$agy = ([Security.Principal.NTAccount]${quote(user)}).Translate($sid).Value; `) +
    '[pscustomobject]@{ me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value; agy = $agy; ' +
    'owner = $a.GetOwner($sid).Value; protected = $a.AreAccessRulesProtected; ' +
    'entries = @($a.GetAccessRules($true, $true, $sid) | ForEach-Object { [pscustomobject]@{ ' +
    'sid = $_.IdentityReference.Value; type = [string]$_.AccessControlType; ' +
    'rights = [string]$_.FileSystemRights; inherited = $_.IsInherited } }) } | ' +
    'Microsoft.PowerShell.Utility\\ConvertTo-Json -Depth 4 -Compress ' +
    '} catch { [Console]::Error.WriteLine("ACL_ERROR " + $_.CategoryInfo.Category + " " + ' +
    '$_.Exception.GetType().Name); exit 3 }';
  const r = run(script);
  if (r.status !== 0) {
    const diag = /ACL_ERROR (\S+) (\S+)/.exec(r.stderr ?? '');
    return { error: `exit ${r.status}` + (diag ? `, ${diag[1]} ${diag[2]}` : '') };
  }
  try {
    const acl = JSON.parse(r.stdout);
    return { ...acl, entries: [acl.entries ?? []].flat() };
  } catch {
    return { error: 'output is not JSON' };
  }
}

const rightsSet = (s) =>
  new Set(
    String(s)
      .split(',')
      .map((x) => x.trim())
      .filter((x) => x && x !== 'Synchronize')
  );
const sameRights = (s, want) => {
  const got = rightsSet(s);
  return got.size === want.length && want.every((w) => got.has(w));
};

/**
 * Decide whether a directory's ACL matches the rule exactly. The root has no
 * agy user; each agyNN directory adds its own user at Modify.
 */
export function judgePilotAcl(acl, { root = false } = {}) {
  if (acl.error) return { ok: false, reason: 'cannot read the ACL (' + acl.error + ')' };
  if (!acl.me || (!root && !acl.agy)) return { ok: false, reason: 'cannot resolve the user SIDs' };
  if (acl.owner !== acl.me) return { ok: false, reason: 'unexpected owner' };
  if (acl.protected !== true) return { ok: false, reason: 'ACL inherits from the parent' };
  const want = new Map([
    [SYSTEM_SID, ['FullControl']],
    [ADMINISTRATORS_SID, ['FullControl']],
    [acl.me, ['FullControl']],
    ...(root ? [] : [[acl.agy, ['Modify']]]),
  ]);
  const seen = new Set();
  for (const e of acl.entries) {
    const rights = want.get(e.sid);
    if (!rights || e.type !== 'Allow' || e.inherited || !sameRights(e.rights, rights))
      return { ok: false, reason: 'unexpected entry ' + e.sid };
    seen.add(e.sid);
  }
  for (const sid of want.keys())
    if (!seen.has(sid)) return { ok: false, reason: 'missing entry ' + sid };
  return {
    ok: true,
    reason: root
      ? 'ACL only: SYSTEM, Administrators and the operator full control'
      : 'ACL only: SYSTEM, Administrators and the operator full control; own agy user Modify',
  };
}

/** A real directory, not a link or junction that could point somewhere else. */
export function isRealDirectory(dir, lstat = fs.lstatSync) {
  try {
    const st = lstat(dir);
    return st.isDirectory() && !st.isSymbolicLink();
  } catch {
    return false;
  }
}

export function checkPilotDirs({
  root = pilotRoot(),
  read = readPilotAcl,
  realDir = isRealDirectory,
} = {}) {
  const all = (reason) => AGY_USERS.map((user) => ({ user, ok: false, reason }));
  if (!root) return all('ProgramData is not set');
  if (!realDir(root)) return all('pilot root is not a real directory');
  // Each agyNN directory is only as private as the root above it.
  const top = judgePilotAcl(read(root, null), { root: true });
  if (!top.ok) return all('pilot root: ' + top.reason);
  return AGY_USERS.map((user) => {
    const dir = path.join(root, user);
    if (!realDir(dir)) return { user, ok: false, reason: 'not a real directory' };
    return { user, ...judgePilotAcl(read(dir, user)) };
  });
}

function main() {
  if (process.platform !== 'win32') {
    console.error('The AGY pilot directories exist only on Windows.');
    return 2;
  }
  const results = checkPilotDirs();
  for (const r of results)
    console.log(r.user + ' ' + (r.ok ? 'READY' : 'BLOCKED_ISOLATION') + ' ' + r.reason);
  return results.every((r) => r.ok) ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]))
  process.exitCode = main();
