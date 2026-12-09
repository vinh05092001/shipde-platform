"""Fail loudly when backups, WAL archiving, disk space or the restore drill look unhealthy.

Runs as the `postgres` OS user from `backup-alert.timer` (every 5 minutes) and as the
`OnFailure=` target of every backup unit. Configuration comes from environment variables
(see `backup-alert.env.example`); no secret is read from the repository.

Exit status: 0 when every check is OK or WARN, 1 when any check FAILs, 2 when the
notification itself could not be delivered. A failing run marks the systemd unit failed,
so the journal and `systemctl --failed` show it even when the webhook is down.
"""

import argparse
from dataclasses import dataclass, field
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import socket
import subprocess
import sys
import time
import urllib.request

OK, WARN, FAIL = "OK", "WARN", "FAIL"
SEVERITY = {OK: 0, WARN: 1, FAIL: 2}
WAL_NAME = re.compile(r"^([0-9A-F]{8})([0-9A-F]{8})([0-9A-F]{8})$")


@dataclass
class Check:
    name: str
    status: str
    detail: str


@dataclass
class Config:
    stanza: str = "shipde"
    pgbackrest_cmd: list = field(default_factory=lambda: ["/usr/local/sbin/pgbackrest-env"])
    psql_cmd: list = field(default_factory=lambda: ["psql"])
    repos: list = field(default_factory=lambda: [1, 2])
    max_backup_age_hours: float = 26.0
    max_archive_age_minutes: float = 5.0
    disk_paths: list = field(default_factory=list)
    disk_max_percent: float = 80.0
    systemd_active: list = field(default_factory=list)
    systemd_not_failed: list = field(default_factory=list)
    drill_report: str = ""
    max_drill_age_days: float = 35.0
    state_file: str = "/var/lib/shipde-backup/alert-state.json"
    webhook_url: str = ""
    webhook_extra: dict = field(default_factory=dict)
    repeat_minutes: float = 60.0
    notify_ok: bool = False


def split_list(value):
    return [item for item in re.split(r"[\s,]+", value or "") if item]


def load_config(env):
    def number(name, default):
        raw = env.get(name, "")
        try:
            return float(raw) if raw.strip() else default
        except ValueError:
            raise SystemExit(f"{name} must be a number")

    extra = env.get("ALERT_WEBHOOK_EXTRA_JSON", "").strip()
    try:
        extra_obj = json.loads(extra) if extra else {}
    except json.JSONDecodeError:
        raise SystemExit("ALERT_WEBHOOK_EXTRA_JSON must be a JSON object")
    if not isinstance(extra_obj, dict):
        raise SystemExit("ALERT_WEBHOOK_EXTRA_JSON must be a JSON object")
    repos = [int(item) for item in split_list(env.get("ALERT_PGBACKREST_REPOS", "1,2"))]
    return Config(
        stanza=env.get("ALERT_STANZA", "shipde"),
        pgbackrest_cmd=shlex.split(env.get("ALERT_PGBACKREST_CMD", "/usr/local/sbin/pgbackrest-env")),
        psql_cmd=shlex.split(env.get("ALERT_PSQL_CMD", "psql")),
        repos=repos,
        max_backup_age_hours=number("ALERT_MAX_BACKUP_AGE_HOURS", 26.0),
        max_archive_age_minutes=number("ALERT_MAX_ARCHIVE_AGE_MINUTES", 5.0),
        disk_paths=split_list(env.get("ALERT_DISK_PATHS", "")),
        disk_max_percent=number("ALERT_DISK_MAX_PERCENT", 80.0),
        systemd_active=split_list(env.get("ALERT_SYSTEMD_ACTIVE", "")),
        systemd_not_failed=split_list(env.get("ALERT_SYSTEMD_NOT_FAILED", "")),
        drill_report=env.get("ALERT_DRILL_REPORT", ""),
        max_drill_age_days=number("ALERT_MAX_DRILL_AGE_DAYS", 35.0),
        state_file=env.get("ALERT_STATE_FILE", "/var/lib/shipde-backup/alert-state.json"),
        webhook_url=env.get("ALERT_WEBHOOK_URL", ""),
        webhook_extra=extra_obj,
        repeat_minutes=number("ALERT_REPEAT_MINUTES", 60.0),
        notify_ok=env.get("ALERT_NOTIFY_OK", "0") == "1",
    )


# ---------------------------------------------------------------- pure evaluation logic


def evaluate_backups(info, now, repos, max_age_hours, stanza):
    """Latest successful backup per repository from `pgbackrest info --output=json`."""
    checks = []
    stanzas = [item for item in info if item.get("name") == stanza] if isinstance(info, list) else []
    if not stanzas:
        return [Check("backup-age", FAIL, f"stanza {stanza} missing from pgbackrest info")]
    entry = stanzas[0]
    status = entry.get("status", {})
    if status.get("code", 0) not in (0,):
        checks.append(Check("stanza-status", FAIL, f"pgbackrest status {status.get('code')}: {status.get('message', '')}"))
    for repo in repos:
        stops = [
            backup.get("timestamp", {}).get("stop")
            for backup in entry.get("backup", [])
            if backup.get("database", {}).get("repo-key", 1) == repo and not backup.get("error", False)
        ]
        stops = [stop for stop in stops if isinstance(stop, (int, float))]
        name = f"backup-age-repo{repo}"
        if not stops:
            checks.append(Check(name, FAIL, f"repo{repo}: no successful backup found"))
            continue
        age_hours = (now - max(stops)) / 3600
        if age_hours > max_age_hours:
            checks.append(Check(name, FAIL, f"repo{repo}: last good backup {age_hours:.1f}h ago (limit {max_age_hours:g}h)"))
        else:
            checks.append(Check(name, OK, f"repo{repo}: last good backup {age_hours:.1f}h ago"))
    return checks


def wal_segment_number(name, segment_size):
    match = WAL_NAME.match(name or "")
    if not match:
        return None
    per_xlogid = 0x100000000 // segment_size
    return int(match.group(2), 16) * per_xlogid + int(match.group(3), 16)


def evaluate_archiver(row, previous_failed, now, max_age_minutes):
    """pg_stat_archiver health.

    row keys: failed_count, last_archived_time, last_failed_time (epoch seconds or None),
    last_archived_wal, current_wal, segment_size.
    Idle databases do not switch WAL, so an old last_archived_time only fails when
    finished segments are waiting (the current segment is not the one after the last archived).
    """
    checks = []
    failed = int(row.get("failed_count") or 0)
    archived_at = row.get("last_archived_time")
    failed_at = row.get("last_failed_time")
    if previous_failed is not None and failed > previous_failed:
        if failed_at is not None and (archived_at is None or failed_at >= archived_at):
            checks.append(Check("wal-archive-failures", FAIL, f"archive_command failing: failed_count {previous_failed} -> {failed}"))
        else:
            checks.append(Check("wal-archive-failures", WARN, f"archive_command failed {failed - previous_failed}x since last run, then recovered"))
    else:
        checks.append(Check("wal-archive-failures", OK, f"failed_count {failed}"))

    if archived_at is None:
        checks.append(Check("wal-archive-age", FAIL, "no WAL segment has ever been archived"))
        return checks
    age_minutes = (now - archived_at) / 60
    if age_minutes <= max_age_minutes:
        checks.append(Check("wal-archive-age", OK, f"last WAL archived {age_minutes:.1f} min ago"))
        return checks
    size = int(row.get("segment_size") or 16 * 1024 * 1024)
    last = wal_segment_number(row.get("last_archived_wal"), size)
    current = wal_segment_number(row.get("current_wal"), size)
    if last is not None and current is not None and current - last <= 1:
        checks.append(Check("wal-archive-age", OK, f"idle: last WAL archived {age_minutes:.1f} min ago, nothing pending"))
    else:
        pending = "unknown" if last is None or current is None else str(current - last - 1)
        checks.append(Check("wal-archive-age", FAIL, f"last WAL archived {age_minutes:.1f} min ago (limit {max_age_minutes:g}), pending segments {pending}"))
    return checks


def evaluate_disk(usages, max_percent):
    """usages: {path: (total, used)} or {path: None} when the path cannot be read."""
    checks = []
    for path, usage in usages.items():
        if usage is None:
            checks.append(Check(f"disk {path}", FAIL, f"{path}: cannot read disk usage"))
            continue
        total, used = usage
        percent = 100.0 * used / total if total else 100.0
        status = FAIL if percent > max_percent else OK
        checks.append(Check(f"disk {path}", status, f"{path}: {percent:.1f}% used (limit {max_percent:g}%)"))
    return checks


def evaluate_drill(report, now, max_age_days):
    if report is None:
        return [Check("restore-drill", FAIL, "no restore drill report found")]
    finished = report.get("finished_epoch")
    if not isinstance(finished, (int, float)):
        return [Check("restore-drill", FAIL, "restore drill report has no finish time")]
    age_days = (now - finished) / 86400
    if report.get("result") != "PASS":
        return [Check("restore-drill", FAIL, f"last restore drill {report.get('result')} {age_days:.1f} days ago")]
    if age_days > max_age_days:
        return [Check("restore-drill", FAIL, f"last passing restore drill is {age_days:.1f} days old (limit {max_age_days:g})")]
    return [Check("restore-drill", OK, f"last restore drill PASS {age_days:.1f} days ago")]


def overall(checks):
    return max((check.status for check in checks), key=SEVERITY.get, default=OK)


def fingerprint(checks):
    return sorted(f"{check.name}:{check.status}" for check in checks if check.status != OK)


def should_notify(status, checks, state, now, repeat_minutes, notify_ok):
    """Notify on any change of the problem set, a repeat interval while unhealthy, and recovery."""
    previous_status = state.get("status", OK)
    previous_print = state.get("fingerprint", [])
    last_sent = state.get("last_sent", 0)
    if status == OK:
        return previous_status != OK or notify_ok
    if fingerprint(checks) != previous_print or previous_status != status:
        return True
    return now - last_sent >= repeat_minutes * 60


def build_payload(status, checks, host, extra):
    lines = [f"[{status}] ShipDe backup health on {host}"]
    lines += [f"- {check.status} {check.detail}" for check in checks if check.status != OK]
    if status == OK:
        lines.append("All backup checks are OK again.")
    payload = dict(extra)
    payload.update({
        "text": "\n".join(lines),
        "status": status,
        "host": host,
        "checks": [check.__dict__ for check in checks],
    })
    return payload


# ---------------------------------------------------------------- collectors (side effects)


def run(cmd, timeout=120):
    result = subprocess.run(cmd, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=timeout)
    if result.returncode:
        raise RuntimeError(f"{os.path.basename(cmd[0])} exit {result.returncode}: {result.stderr.strip()[:300]}")
    return result.stdout


ARCHIVER_SQL = (
    "select json_build_object("
    "'failed_count', failed_count,"
    "'last_archived_time', extract(epoch from last_archived_time),"
    "'last_failed_time', extract(epoch from last_failed_time),"
    "'last_archived_wal', last_archived_wal,"
    "'current_wal', case when pg_is_in_recovery() then null else pg_walfile_name(pg_current_wal_lsn()) end,"
    "'segment_size', (select setting::bigint from pg_settings where name = 'wal_segment_size'),"
    "'now', extract(epoch from now())) from pg_stat_archiver"
)


def collect(config, state, now):
    checks = []
    try:
        info = json.loads(run([*config.pgbackrest_cmd, f"--stanza={config.stanza}", "--output=json", "info"], timeout=300))
        checks += evaluate_backups(info, now, config.repos, config.max_backup_age_hours, config.stanza)
    except Exception as error:  # noqa: BLE001 - any collector error must alert, not crash
        checks.append(Check("backup-age", FAIL, f"pgbackrest info failed: {error}"))

    try:
        row = json.loads(run([*config.psql_cmd, "-X", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-c", ARCHIVER_SQL]).strip())
        checks += evaluate_archiver(row, state.get("failed_count"), now, config.max_archive_age_minutes)
        state["failed_count"] = int(row.get("failed_count") or 0)
    except Exception as error:  # noqa: BLE001
        checks.append(Check("wal-archive", FAIL, f"cannot read pg_stat_archiver: {error}"))

    usages = {}
    for path in config.disk_paths:
        try:
            usage = shutil.disk_usage(path)
            usages[path] = (usage.total, usage.total - usage.free)
        except OSError:
            usages[path] = None
    checks += evaluate_disk(usages, config.disk_max_percent)

    for unit in config.systemd_active:
        state_text = subprocess.run(["systemctl", "is-active", unit], capture_output=True, text=True).stdout.strip()
        checks.append(Check(f"unit {unit}", OK if state_text == "active" else FAIL, f"{unit} is {state_text or 'unknown'}"))
    for unit in config.systemd_not_failed:
        state_text = subprocess.run(["systemctl", "is-failed", unit], capture_output=True, text=True).stdout.strip()
        checks.append(Check(f"unit {unit}", FAIL if state_text == "failed" else OK, f"{unit} is {state_text or 'unknown'}"))

    if config.drill_report:
        try:
            report = json.loads(Path(config.drill_report).read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            report = None
        checks += evaluate_drill(report, now, config.max_drill_age_days)
    return checks


def post_webhook(url, payload, timeout=15):
    request = urllib.request.Request(
        url, data=json.dumps(payload).encode("utf-8"), method="POST",
        headers={"Content-Type": "application/json", "User-Agent": "shipde-backup-alert"},
    )
    with urllib.request.urlopen(request, timeout=timeout) as response:  # noqa: S310 - operator-supplied URL
        if response.status >= 300:
            raise RuntimeError(f"webhook HTTP {response.status}")


def load_state(path):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}


def save_state(path, state):
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    temp = target.with_suffix(".tmp")
    temp.write_text(json.dumps(state), encoding="utf-8")
    os.replace(temp, target)


def main(argv=None, env=None, now=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--dry-run", action="store_true", help="print the payload, never post or save state")
    args = parser.parse_args(argv)
    config = load_config(os.environ if env is None else env)
    now = time.time() if now is None else now
    state = load_state(config.state_file)

    checks = collect(config, state, now)
    status = overall(checks)
    payload = build_payload(status, checks, socket.gethostname(), config.webhook_extra)
    for check in checks:
        print(f"{check.status:4} {check.name}: {check.detail}", file=sys.stderr if check.status != OK else sys.stdout)

    code = 1 if status == FAIL else 0
    if args.dry_run:
        print(json.dumps(payload, indent=2))
        return code
    delivered = True
    if should_notify(status, checks, state, now, config.repeat_minutes, config.notify_ok):
        if not config.webhook_url:
            print("ALERT_WEBHOOK_URL is not set; notification only in the journal", file=sys.stderr)
            if status != OK:
                code = 2
        else:
            try:
                post_webhook(config.webhook_url, payload)
                state["last_sent"] = now
            except Exception as error:  # noqa: BLE001
                print(f"webhook delivery failed: {error}", file=sys.stderr)
                delivered = False
                code = 2
    if delivered:
        # An undelivered alert keeps the previous state so the next run retries it.
        state["status"] = status
        state["fingerprint"] = fingerprint(checks)
    save_state(config.state_file, state)
    return code


if __name__ == "__main__":
    sys.exit(main())
