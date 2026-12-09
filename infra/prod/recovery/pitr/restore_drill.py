"""Monthly pgBackRest restore drill: restore into a scratch data directory and port, then check key tables.

Runs as the `postgres` OS user from `pg-restore-drill.timer`. Steps:

1. Refuse unsafe targets (scratch directory equal to or inside the live PGDATA, the live port).
2. Optionally `pgbackrest verify` the chosen repository.
3. `pgbackrest restore` the latest backup plus all archived WAL into the scratch directory
   with `archive_mode=off`, so the scratch copy never pushes WAL into the real repository.
4. Start a throwaway postmaster on a Unix socket only, wait for promotion.
5. Per key table: row count, an order-independent content checksum and the newest
   `created_at`. Optionally compare against the live database up to the recovered cutoff.
6. Write a JSON report (`latest.json` is read by backup_alert.py), stop and delete the scratch copy.

Exit 0 = PASS, 1 = FAIL. All configuration is environment variables (see drill.env.example).
"""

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

IDENT = re.compile(r"^[a-z_][a-z0-9_]{0,62}$")
MARKER = ".shipde-restore-drill"


def marker(scratch):
    # pgBackRest restores only into an empty directory, so the ownership marker sits beside it.
    return scratch.parent / f".{scratch.name}{MARKER}"
DEFAULT_TABLES = "merchants,orders,shipments,settlement_batches,settlement_lines,cod_findings,audit_logs"


class DrillError(Exception):
    pass


@dataclass
class DrillConfig:
    stanza: str
    repo: int
    pgbackrest: list
    bindir: Path
    live_pgdata: Path
    live_port: int
    scratch: Path
    port: int
    database: str
    schema: str
    tables: list
    immutable: list
    min_rows: dict
    source_dsn: str
    tolerance_pct: float
    cutoff_margin_seconds: int
    max_rto_seconds: int
    start_timeout: int
    verify: bool
    keep: bool
    report_dir: Path
    extra_restore_args: list = field(default_factory=list)


def parse_min_rows(text):
    result = {}
    for item in [part for part in re.split(r"[\s,]+", text or "") if part]:
        name, _, value = item.partition(":")
        if not IDENT.match(name) or not value.isdigit():
            raise DrillError(f"DRILL_MIN_ROWS entry is not table:number: {item}")
        result[name] = int(value)
    return result


def load_config(env):
    def names(key, default):
        items = [item for item in re.split(r"[\s,]+", env.get(key, default)) if item]
        for item in items:
            if not IDENT.match(item):
                raise DrillError(f"{key} contains an invalid identifier: {item}")
        return items

    try:
        config = DrillConfig(
            stanza=env.get("DRILL_STANZA", "shipde"),
            repo=int(env.get("DRILL_REPO", "2")),
            pgbackrest=shlex.split(env.get("DRILL_PGBACKREST_CMD", "/usr/local/sbin/pgbackrest-env")),
            bindir=Path(env.get("DRILL_PG_BINDIR", "/usr/lib/postgresql/16/bin")),
            live_pgdata=Path(env.get("DRILL_LIVE_PGDATA", "/var/lib/postgresql/16/main")),
            live_port=int(env.get("DRILL_LIVE_PORT", "5432")),
            scratch=Path(env.get("DRILL_SCRATCH_DIR", "/var/lib/postgresql/restore-drill")),
            port=int(env.get("DRILL_PORT", "55432")),
            database=env.get("DRILL_DATABASE", "shipde"),
            schema=env.get("DRILL_SCHEMA", "public"),
            tables=names("DRILL_TABLES", DEFAULT_TABLES),
            immutable=names("DRILL_IMMUTABLE_TABLES", "audit_logs"),
            min_rows=parse_min_rows(env.get("DRILL_MIN_ROWS", "merchants:1")),
            source_dsn=env.get("DRILL_SOURCE_DSN", ""),
            tolerance_pct=float(env.get("DRILL_COUNT_TOLERANCE_PCT", "1.0")),
            cutoff_margin_seconds=int(env.get("DRILL_CUTOFF_MARGIN_SECONDS", "300")),
            max_rto_seconds=int(env.get("DRILL_MAX_RTO_SECONDS", str(4 * 3600))),
            start_timeout=int(env.get("DRILL_START_TIMEOUT_SECONDS", str(3 * 3600))),
            verify=env.get("DRILL_VERIFY", "1") == "1",
            keep=env.get("DRILL_KEEP", "0") == "1",
            report_dir=Path(env.get("DRILL_REPORT_DIR", "/var/lib/shipde-backup/drill-reports")),
            extra_restore_args=shlex.split(env.get("DRILL_RESTORE_EXTRA_ARGS", "")),
        )
    except ValueError as error:
        raise DrillError(f"invalid numeric drill setting: {error}") from error
    if not IDENT.match(config.database.lower()) or not IDENT.match(config.schema):
        raise DrillError("DRILL_DATABASE and DRILL_SCHEMA must be plain identifiers")
    if not set(config.immutable) <= set(config.tables):
        raise DrillError("DRILL_IMMUTABLE_TABLES must be a subset of DRILL_TABLES")
    return config


def check_safety(config):
    scratch = config.scratch.resolve()
    live = config.live_pgdata.resolve()
    if scratch == live or live in scratch.parents or scratch in live.parents:
        raise DrillError("scratch directory overlaps the live PGDATA")
    if config.port == config.live_port:
        raise DrillError("scratch port equals the live port")
    if scratch.exists() and any(scratch.iterdir()) and not marker(scratch).exists():
        raise DrillError(f"{scratch} is not empty and was not created by the drill; refusing to delete it")


def evaluate(config, restored, source):
    """restored/source: {table: {"count", "checksum", "max_created"}} plus source counts at the cutoff.

    Returns (result, problems). source may be None when no live comparison is configured.
    """
    problems = []
    for table in config.tables:
        got = restored.get(table)
        if got is None:
            problems.append(f"{table}: missing in restored copy")
            continue
        minimum = config.min_rows.get(table, 0)
        if got["count"] < minimum:
            problems.append(f"{table}: {got['count']} rows, expected at least {minimum}")
        if source is None:
            continue
        live = source.get(table)
        if live is None:
            problems.append(f"{table}: missing in live database")
            continue
        if table in config.immutable:
            if (live["count"], live["checksum"]) != (got["cutoff_count"], got["cutoff_checksum"]):
                problems.append(
                    f"{table}: append-only rows differ up to cutoff "
                    f"(restored {got['cutoff_count']}, live {live['count']})")
        else:
            base = max(live["count"], 1)
            drift = 100.0 * abs(live["count"] - got["cutoff_count"]) / base
            if drift > config.tolerance_pct:
                problems.append(
                    f"{table}: row count drift {drift:.2f}% up to cutoff "
                    f"(restored {got['cutoff_count']}, live {live['count']}, limit {config.tolerance_pct:g}%)")
    return ("PASS" if not problems else "FAIL"), problems


# ---------------------------------------------------------------- side effects


def run(cmd, timeout=None, check=True):
    result = subprocess.run(cmd, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=timeout)
    if check and result.returncode:
        raise DrillError(f"{Path(cmd[0]).name} exit {result.returncode}: {result.stderr.strip()[-500:]}")
    return result.stdout


def table_sql(schema, table, cutoff=None):
    where = f"where created_at <= to_timestamp({cutoff})" if cutoff is not None else ""
    # Sum of 64-bit row hashes: order independent and constant memory for large tables.
    return (
        f'select json_build_object(\'count\', count(*), '
        f"'checksum', coalesce(sum(('x' || substr(md5(t::text), 1, 16))::bit(64)::bigint::numeric), 0)::text, "
        f"'max_created', extract(epoch from max(created_at))) "
        f'from "{schema}"."{table}" t {where}'
    )


def query(psql_args, sql):
    out = run([*psql_args, "-X", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-c", sql], timeout=6 * 3600)
    return json.loads(out.strip())


def measure(psql_args, schema, tables):
    stats = {}
    for table in tables:
        exists = run([*psql_args, "-X", "-A", "-t", "-c", f"select to_regclass('\"{schema}\".\"{table}\"') is not null"]).strip()
        if exists != "t":
            continue
        stats[table] = query(psql_args, table_sql(schema, table))
    return stats


def restore(config):
    if config.scratch.exists():
        shutil.rmtree(config.scratch)
    config.scratch.parent.mkdir(parents=True, exist_ok=True)
    marker(config.scratch).write_text("created by restore_drill.py\n", encoding="utf-8")
    config.scratch.mkdir(mode=0o700)
    restore_command = (
        f"{shlex.join(config.pgbackrest)} --stanza={config.stanza} --repo={config.repo} archive-get %f \"%p\""
    )
    run([
        *config.pgbackrest, f"--stanza={config.stanza}", f"--repo={config.repo}",
        f"--pg1-path={config.scratch}", "--archive-mode=off", "--type=default",
        f"--recovery-option=restore_command={restore_command}", *config.extra_restore_args, "restore",
    ], timeout=config.start_timeout)
    # Debian keeps postgresql.conf/pg_hba.conf in /etc, so the restored directory may lack them.
    if not (config.scratch / "postgresql.conf").exists():
        (config.scratch / "postgresql.conf").write_text("# restore drill\n", encoding="utf-8")
    (config.scratch / "pg_hba.conf").write_text("local all all peer\n", encoding="utf-8")
    (config.scratch / "pg_ident.conf").write_text("", encoding="utf-8")
    (config.scratch / "socket").mkdir(mode=0o700, exist_ok=True)


def start(config, log):
    options = " ".join([
        f"-c port={config.port}", "-c listen_addresses=''",
        f"-c unix_socket_directories='{config.scratch / 'socket'}'", "-c archive_mode=off",
        f"-c hba_file='{config.scratch / 'pg_hba.conf'}'", f"-c ident_file='{config.scratch / 'pg_ident.conf'}'",
        "-c shared_buffers=256MB", "-c max_connections=20", "-c shared_preload_libraries=''",
    ])
    run([str(config.bindir / "pg_ctl"), "start", "-w", "-t", str(config.start_timeout),
         "-D", str(config.scratch), "-l", str(log), "-o", options], timeout=config.start_timeout + 60)


def wait_promoted(psql_args, deadline):
    while time.time() < deadline:
        state = run([*psql_args, "-X", "-A", "-t", "-c", "select pg_is_in_recovery()"], check=False).strip()
        if state == "f":
            return
        time.sleep(10)
    raise DrillError("scratch instance did not finish recovery before the timeout")


def stop(config):
    if (config.scratch / "postmaster.pid").exists():
        run([str(config.bindir / "pg_ctl"), "stop", "-m", "fast", "-D", str(config.scratch)], check=False, timeout=600)


def drill(config):
    check_safety(config)
    report = {"host": socket.gethostname(), "stanza": config.stanza, "repo": config.repo,
              "started_epoch": time.time(), "steps": []}
    scratch_psql = [str(config.bindir / "psql"), "-h", str(config.scratch / "socket"),
                    "-p", str(config.port), "-d", config.database]
    log = config.scratch.parent / "restore-drill.log"
    try:
        if config.verify:
            run([*config.pgbackrest, f"--stanza={config.stanza}", f"--repo={config.repo}", "verify"], timeout=6 * 3600)
            report["steps"].append("verify")
        restore(config)
        report["steps"].append("restore")
        start(config, log)
        wait_promoted(scratch_psql, report["started_epoch"] + config.start_timeout)
        report["ready_seconds"] = round(time.time() - report["started_epoch"])
        report["steps"].append("promoted")

        restored = measure(scratch_psql, config.schema, config.tables)
        cutoffs = [stats["max_created"] for stats in restored.values() if stats.get("max_created")]
        source = None
        if cutoffs:
            cutoff = int(max(cutoffs)) - config.cutoff_margin_seconds
            report["cutoff_epoch"] = cutoff
            report["recovery_point_lag_seconds"] = round(report["started_epoch"] - max(cutoffs))
            for table, stats in restored.items():
                cut = query(scratch_psql, table_sql(config.schema, table, cutoff))
                stats["cutoff_count"], stats["cutoff_checksum"] = cut["count"], cut["checksum"]
            if config.source_dsn:
                source_psql = [str(config.bindir / "psql"), config.source_dsn]
                source = {}
                for table in restored:
                    exists = run([*source_psql, "-X", "-A", "-t", "-c",
                                  f"select to_regclass('\"{config.schema}\".\"{table}\"') is not null"]).strip()
                    if exists == "t":
                        source[table] = query(source_psql, table_sql(config.schema, table, cutoff))
                report["steps"].append("compared-live")
        else:
            for stats in restored.values():
                stats["cutoff_count"], stats["cutoff_checksum"] = stats["count"], stats["checksum"]
        report["tables"] = restored
        result, problems = evaluate(config, restored, source)
        if report["ready_seconds"] > config.max_rto_seconds:
            problems.append(f"restore took {report['ready_seconds']}s, above RTO {config.max_rto_seconds}s")
            result = "FAIL"
    except (DrillError, OSError, subprocess.TimeoutExpired, json.JSONDecodeError) as error:
        result, problems = "FAIL", [f"drill aborted: {error}"]
    finally:
        stop(config)
        if not config.keep and config.scratch.exists() and marker(config.scratch).exists():
            shutil.rmtree(config.scratch, ignore_errors=True)
    report.update(result=result, problems=problems, finished_epoch=time.time())
    return report


def write_report(config, report):
    config.report_dir.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y%m%dT%H%M%SZ", time.gmtime(report["finished_epoch"]))
    body = json.dumps(report, indent=2, default=str)
    (config.report_dir / f"drill-{stamp}.json").write_text(body, encoding="utf-8")
    temp = config.report_dir / "latest.json.tmp"
    temp.write_text(body, encoding="utf-8")
    os.replace(temp, config.report_dir / "latest.json")


def main(env=None):
    try:
        config = load_config(os.environ if env is None else env)
    except DrillError as error:
        print(f"FAIL configuration: {error}", file=sys.stderr)
        return 1
    report = drill(config)
    write_report(config, report)
    print(f"{report['result']} restore drill repo{config.repo}: ready in {report.get('ready_seconds', '?')}s")
    for table, stats in report.get("tables", {}).items():
        print(f"  {table}: {stats['count']} rows, checksum {stats['checksum']}")
    for problem in report["problems"]:
        print(f"  problem: {problem}", file=sys.stderr)
    return 0 if report["result"] == "PASS" else 1


if __name__ == "__main__":
    sys.exit(main())
