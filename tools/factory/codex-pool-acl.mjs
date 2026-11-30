// The Codex pool root (~/.codex-pool) may carry exactly one entry beyond the
// operator and SYSTEM: Codex's own sandbox group with ReadAndExecute and no
// inheritance flags, so the elevated Windows sandbox can reach the pool while
// every codex-N profile below it stays private (operator decision 2026-11-30
// 15:05). Anything else, including that group with inheritance or more
// rights, fails closed. Each profile directory keeps the strict
// operator-and-SYSTEM rule of makePrivateDir.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { systemTool } from './logs.mjs';

const SYSTEM_SID = 'S-1-5-18';
const POWERSHELL = ['WindowsPowerShell', 'v1.0', 'powershell.exe'];
export const CODEX_SANDBOX_GROUP = 'CodexSandboxUsers';

function runPowerShell(script) {
  const exe = systemTool(POWERSHELL);
  if (!exe) return { status: null, stdout: '' };
  return spawnSync(exe, ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
  });
}

const quote = (s) => "'" + String(s).replace(/'/g, "''") + "'";

/** The root's ACL in SID form with rights and inheritance flags; errors carry no paths. */
export function readPoolRootAcl(dir, { run = runPowerShell } = {}) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    'try {',
    "  foreach ($m in @('Microsoft.PowerShell.Security', 'Microsoft.PowerShell.Utility')) { Import-Module \"$PSHOME\\Modules\\$m\\$m.psd1\" }",
    '  $sid = [Security.Principal.SecurityIdentifier]',
    '  $a = Microsoft.PowerShell.Security\\Get-Acl -LiteralPath ' + quote(dir),
    '  $group = $null',
    '  try { $group = ([Security.Principal.NTAccount]"$env:COMPUTERNAME\\' +
      CODEX_SANDBOX_GROUP +
      '").Translate($sid).Value } catch { }',
    '  [pscustomobject]@{',
    '    me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value; group = $group',
    '    owner = $a.GetOwner($sid).Value; protected = $a.AreAccessRulesProtected',
    '    entries = @($a.GetAccessRules($true, $true, $sid) | ForEach-Object { [pscustomobject]@{',
    '      sid = $_.IdentityReference.Value; type = [string]$_.AccessControlType',
    '      rights = [string]$_.FileSystemRights; inherited = $_.IsInherited; flags = [string]$_.InheritanceFlags } })',
    '  } | Microsoft.PowerShell.Utility\\ConvertTo-Json -Depth 4 -Compress',
    '} catch { [Console]::Error.WriteLine("ACL_ERROR " + $_.CategoryInfo.Category); exit 3 }',
  ].join('\n');
  const r = run(script);
  if (r.status !== 0) {
    const diag = /ACL_ERROR (\S+)/.exec(r.stderr ?? '');
    return { error: 'exit ' + r.status + (diag ? ', ' + diag[1] : '') };
  }
  try {
    const acl = JSON.parse(r.stdout);
    return { ...acl, entries: [acl.entries ?? []].flat() };
  } catch {
    return { error: 'output is not JSON' };
  }
}

const rightsOf = (s) =>
  new Set(
    String(s)
      .split(',')
      .map((x) => x.trim())
      .filter((x) => x && x !== 'Synchronize')
  );

/** Whether the pool root's ACL is exactly what the rule allows. */
export function judgePoolRootAcl(acl) {
  if (acl.error) return { ok: false, reason: 'cannot read the pool root ACL (' + acl.error + ')' };
  if (!acl.me) return { ok: false, reason: 'cannot resolve the current user SID' };
  if (acl.owner !== acl.me) return { ok: false, reason: 'unexpected pool root owner' };
  if (acl.protected !== true) return { ok: false, reason: 'pool root inherits from its parent' };
  const seen = new Set();
  for (const e of acl.entries) {
    if (e.type !== 'Allow' || e.inherited)
      return { ok: false, reason: 'unexpected pool root entry ' + e.sid };
    const rights = rightsOf(e.rights);
    if (e.sid === acl.me || e.sid === SYSTEM_SID) {
      if (rights.size !== 1 || !rights.has('FullControl'))
        return { ok: false, reason: 'unexpected pool root entry ' + e.sid };
    } else if (acl.group && e.sid === acl.group) {
      // The sandbox group may read the root itself, never what lies below it.
      if (rights.size !== 1 || !rights.has('ReadAndExecute') || e.flags !== 'None')
        return {
          ok: false,
          reason: 'the sandbox group may only read the pool root, without inheritance',
        };
    } else return { ok: false, reason: 'unexpected pool root entry ' + e.sid };
    seen.add(e.sid);
  }
  for (const sid of [acl.me, SYSTEM_SID])
    if (!seen.has(sid)) return { ok: false, reason: 'missing pool root entry ' + sid };
  return { ok: true, reason: 'operator and SYSTEM, plus at most a non-inheriting sandbox read' };
}

/** Get-Acl reads a junction's own ACL, not its target's, so only a real directory is judged. */
export function checkPoolRoot(dir, { read = readPoolRootAcl } = {}) {
  try {
    if (!fs.lstatSync(dir).isDirectory()) return { ok: false, reason: 'not a real directory' };
  } catch (err) {
    return { ok: false, reason: err.code ?? 'cannot check the pool root' };
  }
  return judgePoolRootAcl(read(dir));
}
