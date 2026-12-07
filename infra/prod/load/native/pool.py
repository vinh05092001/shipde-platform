"""Fixed three-process scratch experiment. The coordinator owns the DB and all children."""

from contextlib import contextmanager
from dataclasses import dataclass
import json
import os
import re
import time


ROLES = ("api_a", "api_b", "worker")
HOLDERS = (2, 2, 1)
# Each control changes exactly one DSN setting relative to the baseline.
CASES = {"long_wait": (HOLDERS, 4), "extra_slot": ((3, 2, 1), 1), "baseline": (HOLDERS, 1)}
LABELS = tuple("lb_" + role for role in ROLES)

# One fresh observer statement, counting every client backend in this database except itself.
# Match the two-int advisory key and lock mode, including the coordinator's granted lock.
ACTIVITY = """
WITH sessions AS (
  SELECT a.application_name AS label, l.granted, l.mode
  FROM pg_stat_activity a
  LEFT JOIN pg_locks l ON l.pid = a.pid AND l.locktype = 'advisory'
    AND l.database = a.datid AND l.classid = 1243 AND l.objid = 4 AND l.objsubid = 2
  WHERE a.datname = current_database() AND a.backend_type = 'client backend'
    AND a.pid <> pg_backend_pid()
)
SELECT """ + ", ".join(
    [f"count(*) FILTER (WHERE label = '{label}')" for label in LABELS]
    + [f"count(*) FILTER (WHERE label = '{label}' AND NOT granted AND mode = 'ShareLock')"
       for label in LABELS]
    + ["count(*) FILTER (WHERE label = 'lb_gate')",
       "count(*) FILTER (WHERE label = 'lb_gate' AND granted AND mode = 'ExclusiveLock')",
       "count(*) FILTER (WHERE coalesce(label, '') NOT IN ('lb_api_a','lb_api_b','lb_worker','lb_gate'))"]
) + " FROM sessions"


class PoolError(Exception):
    """Fixed diagnostics only."""


def require(condition, message):
    if not condition:
        raise PoolError(message)


@dataclass(frozen=True)
class Sample:
    opened: tuple
    waiters: tuple
    gate: int
    granted: int

    @property
    def saturated(self):
        return self.waiters == HOLDERS and self.gate == self.granted == 1


def snapshot(raw, caps):
    require(re.fullmatch(rb"\d{1,6}(\|\d{1,6}){8}", raw), "Invalid pool observer counts")
    a, b, w, wa, wb, ww, gate, granted, unknown = map(int, raw.split(b"|"))
    require(not unknown and granted <= gate <= 1, "Unattributed scratch connection")
    opened, waiters = (a, b, w), (wa, wb, ww)
    require(all(wait <= total <= cap for wait, total, cap in zip(waiters, opened, caps)),
            "Pool connection count exceeded the configured cap")
    return Sample(opened, waiters, gate, granted)


def overflow_ok(case, role, result):
    if not isinstance(result, list) or len(result) != 2 or type(result[1]) is not int:
        return False
    code, ms = result
    if case == "long_wait":
        return code == "ok" and 1500 <= ms < 4000
    if case == "extra_slot" and role == "api_a":
        return code == "ok" and 0 <= ms < 1000
    return code == "P2024" and 800 <= ms <= 2500


def receipts(directory, name):
    paths = [directory / f"{role}-{name}" for role in ROLES]
    if not all(path.is_file() for path in paths):
        return None
    values = []
    for path in paths:
        with path.open("rb") as stream:
            raw = stream.read(65)
        require(len(raw) <= 64, "Pool receipt exceeded size limit")
        values.append(json.loads(raw))
    return values


class Experiment:
    def __init__(self, proof, emit):
        self.proof = proof
        self.emit = emit
        self.database = proof.cfg["database"]

    def observe(self, caps):
        raw = self.proof.sql("pool-observer", self.database, ACTIVITY, timeout=2)
        return snapshot(raw, caps)

    def drained(self):
        deadline = time.monotonic() + 5
        while True:
            sample = self.observe((3, 2, 1))
            if sum(sample.opened) == sample.gate == 0:
                self.emit("pool_drained", app_backends=0, gate_backends=0)
                return
            require(time.monotonic() < deadline, "Scratch backends remained after process stop")
            time.sleep(0.05)

    def run(self):
        for case, (caps, timeout) in CASES.items():
            self.emit("pool_round", scenario=case, caps=caps, pool_timeout_s=timeout)
            directory = self.proof.root / case
            directory.mkdir()
            for role, cap in zip(ROLES, caps):
                url = (self.proof.database_url + f"&connection_limit={cap}&pool_timeout={timeout}"
                       + f"&application_name=lb_{role}")
                self.proof.ready_app(role, {"DATABASE_URL": url, "SHIPDE_LB_POOL_ROLE": role,
                                            "SHIPDE_LB_POOL_CASE": case})
            before = self.observe(caps)
            require(all(before.opened) and not before.gate and not any(before.waiters),
                    "Missing or unexpected pool activity before contention")
            self.round(case, caps, directory)
            for role in ROLES:
                self.proof.check_app(role, time.monotonic())
            self.emit("pool_recovery", scenario=case, healthy_processes=3)
            if case != "baseline":
                for role in ROLES:
                    self.proof.stop(role)
                self.drained()

    @contextmanager
    def gate(self):
        proof = self.proof
        proof.assert_app_owners(ROLES)
        require(proof.owns("postgres", "pg"), "Pool gate requires the owned PostgreSQL listener")
        gate_env = {**proof.pg_env, "PGDATABASE": self.database, "PGAPPNAME": "lb_gate"}
        reader, writer = os.pipe()
        with os.fdopen(reader, "rb") as source, os.fdopen(writer, "wb", buffering=0) as commands:
            gate = proof.start("pool-gate", "psql", ["-XwqAt", "-v", "ON_ERROR_STOP=1", "-f", "-"],
                               gate_env, stdin=source)
            try:
                # EOF releases the transaction on normal return, exception or coordinator death.
                # PostgreSQL also expires the idle transaction if the coordinator stalls.
                commands.write(b"BEGIN;\nSET LOCAL statement_timeout='2s';\n"
                               b"SET LOCAL idle_in_transaction_session_timeout='15s';\n"
                               b"SELECT pg_advisory_xact_lock(1243, 4);\n")
                yield gate
                commands.close()
                require(gate.wait(2) == 0, "Pool gate failed to release cleanly")
            finally:
                commands.close()
                proof.stop("pool-gate")

    def round(self, case, caps, directory):
        deadline = time.monotonic() + 12

        def check_time():
            require(time.monotonic() < deadline, "Pool experiment exceeded its deadline")
            require(all(self.proof.children[r].poll() is None and
                        not (directory / f"{r}-failed").exists() for r in ROLES),
                    "Pool probe exited early")

        def wait_for(name):
            while True:
                check_time()
                values = receipts(directory, name)
                if values is not None:
                    return values
                time.sleep(0.03)

        with self.gate() as gate:
            def sample_locked():
                check_time()
                sample = self.observe(caps)
                require(gate.poll() is None and sample.granted == 1, "Pool gate released early")
                check_time()
                return sample

            while not self.observe(caps).granted:
                check_time()
                require(gate.poll() is None, "Pool gate failed to acquire")
                time.sleep(0.03)
            (directory / "hold").touch(exist_ok=False)
            while not sample_locked().saturated:
                time.sleep(0.03)
            (directory / "overflow").touch(exist_ok=False)
            release_after = None
            samples = 0
            while True:
                sample = sample_locked()
                samples += 1
                require(sample.saturated, "Five simultaneous lock waiters were lost")
                if case == "long_wait":
                    require(not any((directory / f"{r}-overflow").exists() for r in ROLES),
                            "Queued query finished before controlled release")
                    if release_after is None and receipts(directory, "started") == [1, 1, 1]:
                        release_after = time.monotonic() + 2
                    if release_after is not None and time.monotonic() >= release_after:
                        break
                elif sample.opened == caps and receipts(directory, "overflow") is not None:
                    break
                time.sleep(0.05)
            check_time()

        require(wait_for("holders") == list(HOLDERS), "A held query failed after release")
        results = wait_for("overflow")
        require(all(overflow_ok(case, r, value) for r, value in zip(ROLES, results)),
                "Overflow query outcome or acquisition time differed")
        (directory / "recover").touch(exist_ok=False)
        require(wait_for("recovered") == [1, 1, 1], "A fresh pool query failed")
        after = self.observe(caps)
        check_time()
        require(not after.gate and not any(after.waiters), "Pool gate or waiters remained")
        self.emit("pool_sample", scenario=case, caps=caps, pool_timeout_s=CASES[case][1],
                  max_probe_queries=8, open=sample.opened, waiting=sample.waiters,
                  overflow_samples=samples, overflow=results, holders_completed=5,
                  fresh_queries=3)
