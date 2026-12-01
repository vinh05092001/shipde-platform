// Redact secrets and bound the size of a log the runner keeps.
// Patterns cover common token shapes and KEY=value lines whose name says it is
// a secret. This is a safety net, not a guarantee: writers and verify steps get
// an allowlisted environment, so secrets should not reach the log at all.
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import path from 'node:path';

// Windows tools are run by absolute path under SystemRoot, so a same-named
// program earlier on PATH (Git Bash ships POSIX ones) cannot answer instead.
// Without SystemRoot there is no trusted path and the proof fails closed.
export function systemTool(parts, env = process.env) {
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'systemroot');
  const root = key ? env[key] : null;
  return root ? path.join(root, 'System32', ...parts) : null;
}
function runSystemTool(parts, args) {
  const exe = systemTool(parts);
  if (!exe) return { status: null, stdout: '' };
  return spawnSync(exe, args, { encoding: 'utf8', windowsHide: true });
}
const POWERSHELL = ['WindowsPowerShell', 'v1.0', 'powershell.exe'];
const BUILTIN_ADMINISTRATORS_SID = 'S-1-5-32-544';

const PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{20,}/g,
  /\bsk-ant-[A-Za-z0-9_-]{20,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /(Bearer\s+)[A-Za-z0-9._~+/-]{16,}=*/gi,
  /\b([A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|API_KEY|PRIVATE_KEY)[A-Z0-9_]*)\s*[=:]\s*\S+/g,
];

export const MAX_LOG_BYTES = 2 * 1024 * 1024;
const HEAD_BYTES = 256 * 1024;

export function redact(text) {
  let out = text;
  for (const re of PATTERNS) {
    // With a capture group the group is a label to keep ("Bearer ", "API_KEY");
    // without one the second argument is a numeric offset.
    out = out.replace(re, (_match, label) =>
      typeof label === 'string'
        ? `${/\s$/.test(label) ? label : `${label}=`}[REDACTED]`
        : '[REDACTED]'
    );
  }
  return out;
}

/** Keep the head and the tail when a log is too large; the middle is dropped. */
export function bound(text, max = MAX_LOG_BYTES) {
  if (Buffer.byteLength(text) <= max) return text;
  const buf = Buffer.from(text);
  const head = buf.subarray(0, HEAD_BYTES).toString();
  const tail = buf.subarray(buf.length - (max - HEAD_BYTES)).toString();
  return `${head}\n... [${buf.length - max} bytes dropped by the runner] ...\n${tail}`;
}

// Room kept inside the cap for the closing "bytes dropped" marker.
const MARKER_RESERVE = 96;
// The last part of stdout kept in memory for structured receipts (usage JSON).
const STDOUT_TAIL_BYTES = 64 * 1024;

/**
 * A log sink that redacts each line and stops writing at maxBytes while the
 * output is still streaming, so raw output never reaches the disk and a run
 * cannot fill it. Each source (stdout, stderr) has its own decoder and line
 * buffer, so lines from the two pipes are never spliced together and a UTF-8
 * character split across chunks is decoded whole. Once part of a line is
 * dropped, the rest of that line is dropped too. The closing marker counts
 * toward the cap.
 *
 * It also keeps a bounded tail of stdout, redacted, for structured receipts;
 * `stdoutTruncated` says whether that tail is incomplete.
 */
export function createLogSink(
  file,
  { maxBytes = MAX_LOG_BYTES, stdoutMaxBytes = STDOUT_TAIL_BYTES } = {}
) {
  const fd = fs.openSync(file, 'wx');
  const budget = Math.max(0, maxBytes - MARKER_RESERVE);
  const sources = new Map();
  let written = 0;
  let dropped = 0;
  let stdoutTail = '';
  let stdoutBytes = 0;
  let stdoutTruncated = false;
  let closed = false;

  const source = (name) => {
    if (!sources.has(name))
      sources.set(name, { decoder: new StringDecoder('utf8'), pending: '', dropping: false });
    return sources.get(name);
  };
  const keepStdout = (text, bytes) => {
    stdoutTail += text;
    stdoutBytes += bytes;
    if (stdoutBytes <= stdoutMaxBytes) return;
    stdoutTail = Buffer.from(stdoutTail).subarray(-STDOUT_TAIL_BYTES).toString('utf8');
    stdoutBytes = Buffer.byteLength(stdoutTail);
    while (stdoutBytes > STDOUT_TAIL_BYTES) {
      stdoutTail = stdoutTail.slice(1);
      stdoutBytes = Buffer.byteLength(stdoutTail);
    }
    stdoutTruncated = true;
    stdoutMaxBytes = STDOUT_TAIL_BYTES;
  };
  const emit = (name, line) => {
    const text = redact(line) + '\n';
    const bytes = Buffer.byteLength(text);
    if (name === 'stdout') keepStdout(text, bytes);
    if (written + bytes > budget) {
      dropped += bytes;
      return;
    }
    fs.writeSync(fd, text);
    written += bytes;
  };
  const feed = (name, text) => {
    const s = source(name);
    s.pending += text;
    const lines = s.pending.split('\n');
    s.pending = lines.pop();
    for (const line of lines) {
      if (s.dropping) {
        // The tail of a line whose start was dropped: drop it and resume.
        dropped += Buffer.byteLength(line) + 1;
        s.dropping = false;
        continue;
      }
      if (Buffer.byteLength(line) > budget) {
        dropped += Buffer.byteLength(line) + 1;
        if (name === 'stdout') stdoutTruncated = true;
        continue;
      }
      emit(name, line);
    }
    // A single line longer than the budget is cut, not held in memory.
    if (Buffer.byteLength(s.pending) > budget) {
      dropped += Buffer.byteLength(s.pending);
      if (name === 'stdout') stdoutTruncated = true;
      s.pending = '';
      s.dropping = true;
    }
  };
  return {
    write(name, chunk) {
      if (closed) return;
      feed(name, source(name).decoder.write(chunk));
    },
    end() {
      if (closed) return { written, dropped, stdoutTail, stdoutTruncated };
      closed = true;
      for (const [name, s] of sources) {
        const rest = s.pending + s.decoder.end();
        s.pending = '';
        if (rest && !s.dropping) emit(name, rest);
        else if (rest) dropped += Buffer.byteLength(rest);
      }
      if (dropped) {
        const marker = `... [${dropped} bytes dropped by the runner at write time]\n`;
        if (written + Buffer.byteLength(marker) <= maxBytes) {
          fs.writeSync(fd, marker);
          written += Buffer.byteLength(marker);
        }
      }
      fs.closeSync(fd);
      return { written, dropped, stdoutTail, stdoutTruncated };
    },
  };
}

/**
 * Read a directory's owner and access rules as SIDs. Rules are requested in
 * SID form directly, so no account-name translation can fail. On failure it
 * returns { error } with the exit code and PowerShell error category only,
 * never paths, arguments or output text.
 */
export function aclEntries(dir, { run = runSystemTool } = {}) {
  const script =
    "$ErrorActionPreference = 'Stop'; " +
    'try { ' +
    // The child can inherit a module path for a different PowerShell installation.
    "foreach ($module in @('Microsoft.PowerShell.Security', 'Microsoft.PowerShell.Utility')) { " +
    'Import-Module "$PSHOME\\Modules\\$module\\$module.psd1" }; ' +
    `$a = Microsoft.PowerShell.Security\\Get-Acl -LiteralPath '${dir.replace(/'/g, "''")}'; ` +
    '$sid = [Security.Principal.SecurityIdentifier]; ' +
    '[pscustomobject]@{ owner = $a.GetOwner($sid).Value; protected = $a.AreAccessRulesProtected; ' +
    'entries = @($a.GetAccessRules($true, $true, $sid) | ForEach-Object { ' +
    '[pscustomobject]@{ sid = $_.IdentityReference.Value; type = [string]$_.AccessControlType; ' +
    'inherited = $_.IsInherited } }) } | Microsoft.PowerShell.Utility\\ConvertTo-Json -Depth 4 -Compress ' +
    '} catch { [Console]::Error.WriteLine("ACL_ERROR " + $_.CategoryInfo.Category + " " + ' +
    '$_.Exception.GetType().Name); exit 3 }';
  const r = run(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', script]);
  if (r.status !== 0) {
    const m = /ACL_ERROR (\w+) (\w+)/.exec(r.stderr ?? '');
    return {
      error: `exit ${r.status ?? 'none'}${m ? `, ${m[1]} ${m[2]}` : r.error ? `, ${r.error.code ?? 'spawn error'}` : ''}`,
    };
  }
  try {
    const parsed = JSON.parse(r.stdout);
    return {
      owner: parsed.owner,
      protected: parsed.protected,
      entries: [].concat(parsed.entries ?? []),
    };
  } catch {
    return { error: 'output is not JSON' };
  }
}

// The SID comes from the Windows identity API, not from `whoami`: in Git Bash
// a POSIX whoami without /user comes first on PATH.
function currentUserSid(run) {
  const r = run(POWERSHELL, [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    '[Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
  ]);
  const m = r.status === 0 ? r.stdout.match(/S-1-[0-9-]+/) : null;
  return m ? m[0] : null;
}

/**
 * Restrict a directory to the current user and SYSTEM and prove it (Windows).
 * Inheritance is removed, every other explicit entry is removed, and the
 * resulting ACL is read back: it must be protected and every entry must be an
 * allow entry for one of those two SIDs. Returns { ok, reason }.
 * This separates this user's files from other users; it does not separate a
 * writer from the runner when both run as the same user.
 * With readOnly, verify an already provisioned directory without modifying it.
 */
export function makePrivateDir(dir, { readOnly = false, run = runSystemTool } = {}) {
  try {
    if (!readOnly) fs.mkdirSync(dir, { recursive: true });
    if (!fs.lstatSync(dir).isDirectory()) return { ok: false, reason: 'not a real directory' };
  } catch (err) {
    return { ok: false, reason: err.code ?? 'cannot prepare directory' };
  }
  if (process.platform !== 'win32') {
    try {
      if (!readOnly) fs.chmodSync(dir, 0o700);
      const st = fs.lstatSync(dir);
      return {
        ok: st.uid === process.getuid() && (st.mode & 0o777) === 0o700,
        reason: 'posix owner and mode 0700',
      };
    } catch (err) {
      return { ok: false, reason: err.code ?? 'cannot set private directory permissions' };
    }
  }
  const userSid = currentUserSid(run);
  if (!userSid) return { ok: false, reason: 'cannot read the current user SID' };
  const allowed = new Set([userSid, 'S-1-5-18']);
  if (!readOnly) {
    const icacls = (...args) => run(['icacls.exe'], [dir, ...args]).status === 0;
    if (
      !icacls(
        '/inheritance:r',
        '/grant:r',
        `*${userSid}:(OI)(CI)F`,
        '/grant:r',
        '*S-1-5-18:(OI)(CI)F'
      )
    )
      return { ok: false, reason: 'icacls could not set the ACL' };
    const before = aclEntries(dir, { run });
    if (before.error) return { ok: false, reason: `cannot read the ACL back (${before.error})` };
    // An elevated Windows process can create directories with its group as owner.
    // Provision to the individual user and require the regular owner proof below.
    if (before.owner === BUILTIN_ADMINISTRATORS_SID && !icacls('/setowner', '*' + userSid))
      return { ok: false, reason: 'icacls could not set the ACL owner' };
    for (const e of before.entries)
      if (!allowed.has(e.sid)) icacls('/remove:g', `*${e.sid}`, '/remove:d', `*${e.sid}`);
  }
  const after = aclEntries(dir, { run });
  if (after.error) return { ok: false, reason: `cannot read the ACL back (${after.error})` };
  if (!allowed.has(after.owner)) return { ok: false, reason: 'unexpected ACL owner' };
  if ([...allowed].some((sid) => !after.entries.some((e) => e.sid === sid)))
    return { ok: false, reason: 'required ACL entries are missing' };
  if (!after.protected) return { ok: false, reason: 'ACL still inherits from the parent' };
  const bad = after.entries.filter((e) => !allowed.has(e.sid) || e.type !== 'Allow' || e.inherited);
  if (bad.length)
    return {
      ok: false,
      reason: `foreign or inherited entries remain: ${bad.map((e) => e.sid).join(', ')}`,
    };
  return { ok: true, reason: 'only the current user and SYSTEM' };
}

/** Rewrite a log file in place, redacted and bounded. Returns the new text. */
export function sanitiseLogFile(file) {
  const text = bound(redact(fs.readFileSync(file, 'utf8')));
  fs.writeFileSync(file, text, 'utf8');
  return text;
}
