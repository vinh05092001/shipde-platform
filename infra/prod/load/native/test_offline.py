"""Offline validation and proof predicates. No network clients or servers are launched."""

from copy import deepcopy
from email.message import Message
import json
import os
from pathlib import Path
import unittest
from unittest.mock import Mock, patch

import run
import pool


def adapted(ports):
    def proxy(names):
        return {
            "handler": "reverse_proxy",
            "upstreams": [{"dial": run.address(ports[name])} for name in names],
            "headers": {"response": {"set": {"Cache-Control": ["no-store"]},
                                     "delete": list(run.CACHE_OVERRIDES)}},
        }

    api = proxy(("api_a", "api_b"))
    api["health_checks"] = {"active": {"uri": "/health/ready", "expect_status": 200,
                                      "interval": 2_000_000_000, "timeout": 1_000_000_000}}
    web = proxy(("web_a", "web_b"))
    return {
        "admin": {"disabled": True, "config": {"persist": False}},
        "apps": {"http": {"servers": {"srv0": {
            "listen": [run.address(ports["edge"])],
            "automatic_https": {"disable": True},
            "routes": [api, web, deepcopy(web)],
        }}}},
    }


class Predicates(unittest.TestCase):
    def setUp(self):
        self.ports = dict(zip(run.PORT_NAMES, range(48100, 48100 + len(run.PORT_NAMES))))

    def test_stopped_worker_reports_only_a_fixed_stderr_marker(self):
        for message, marker in ((b"App requested an unapproved listener", "listener_guard"),
                                (b"EADDRINUSE", "address_in_use"),
                                (b"unfamiliar diagnostic", "unclassified")):
            with self.subTest(marker=marker), patch.object(run, "emit") as emit:
                child = Mock(pid=123)
                child.stop.return_value = 1
                child.stdout.count = 0
                child.stderr.prefix = message + b" private-child-text"
                child.stderr.count = len(child.stderr.prefix)
                proof = run.Proof({"ports": self.ports, "run_dir": Path("unused"), "run_id": "offline01"})
                proof.children["worker"] = child
                proof.stop("worker")
                emit.assert_called_once_with("stopped", component="worker", pid=123, exit_code=1,
                                             stdout_bytes=0, stderr_bytes=child.stderr.count,
                                             stderr_marker=marker)

    def test_pool_sample_counts_all_connections_and_same_sample_waiters(self):
        for counts in (b"2|2|1|2|2|0|1|1|0", b"2|2|1|1|2|1|1|1|0"):
            self.assertFalse(pool.snapshot(counts, (2, 2, 1)).saturated)
        self.assertTrue(pool.snapshot(b"2|2|1|2|2|1|1|1|0", (2, 2, 1)).saturated)
        for counts in (b"3|2|1|2|2|1|1|1|0", b"2|2|1|2|2|1|1|1|1"):
            with self.assertRaises(pool.PoolError):
                pool.snapshot(counts, (2, 2, 1))

    def test_pool_overflow_requires_client_code_and_timing(self):
        self.assertTrue(pool.overflow_ok("baseline", "worker", ["P2024", 1000]))
        for receipt in (["ok", 1000], ["P2024", 20], ["P2024", 5000], ["other", 1000]):
            self.assertFalse(pool.overflow_ok("baseline", "worker", receipt))
        self.assertTrue(pool.overflow_ok("long_wait", "api_a", ["ok", 2050]))
        self.assertFalse(pool.overflow_ok("long_wait", "api_a", ["ok", 45]))
        self.assertTrue(pool.overflow_ok("extra_slot", "api_a", ["ok", 45]))

    def test_gate_closes_its_input_and_stops_its_job_on_failure(self):
        proof = Mock(spec=run.Proof, pg_env={}, cfg={"database": "shipde_lb_offline01"})
        experiment = pool.Experiment(proof, Mock())
        with self.assertRaisesRegex(RuntimeError, "interrupted"):
            with experiment.gate():
                source = proof.start.call_args.kwargs["stdin"]
                self.assertIn(b"idle_in_transaction_session_timeout='15s'", source.read1(1024))
                raise RuntimeError("interrupted")
        self.assertTrue(source.closed)
        proof.stop.assert_called_once_with("pool-gate")

    def test_caddy_changes_only_attribution(self):
        original = adapted(self.ports)
        patched = run.patch_caddy(deepcopy(original), self.ports)
        for proxy in patched["apps"]["http"]["servers"]["srv0"]["routes"]:
            self.assertEqual(
                proxy["headers"]["response"]["set"].pop(run.UPSTREAM_HEADER),
                ["{http.reverse_proxy.upstream.hostport}"],
            )
        self.assertEqual(original, patched)

    def test_caddy_rejects_foreign_listener_and_upstream(self):
        for external in ("listen", "upstreams"):
            with self.subTest(external=external):
                config = adapted(self.ports)
                server = config["apps"]["http"]["servers"]["srv0"]
                if external == "listen":
                    server["listen"] = ["0.0.0.0:48100"]
                else:
                    server["routes"][1]["upstreams"][0]["dial"] = "192.0.2.1:48103"
                with self.assertRaises(run.Refusal):
                    run.patch_caddy(config, self.ports)

    def test_readiness_and_order_evidence_fail_closed(self):
        body = {"service": "api", "status": "ok", "checks": dict.fromkeys(run.HEALTH_CHECKS, "up")}
        self.assertTrue(run.readiness(200, json.dumps(body).encode())[0])
        for check in run.HEALTH_CHECKS:
            failing = deepcopy(body)
            failing["checks"][check] = "down"
            self.assertFalse(run.readiness(200, json.dumps(failing).encode())[0])
        self.assertFalse(run.readiness(503, json.dumps(body).encode())[0])
        self.assertFalse(run.readiness(200, b'{"status":"ok"}')[0])
        self.assertTrue(run.orders_match(b'{"data":[{"id":"id","source_order_code":"code"}]}',
                                         "id", "code"))
        self.assertFalse(run.orders_match(b'{"data":[{"id":"different","source_order_code":"code"}]}',
                                          "id", "code"))

    def test_private_cache_rejects_overrides_and_duplicate_headers(self):
        headers = Message()
        headers["Cache-Control"] = "no-store"
        self.assertTrue(run.private(headers))
        headers["Cloudflare-CDN-Cache-Control"] = "public"
        self.assertFalse(run.private(headers))
        del headers["Cloudflare-CDN-Cache-Control"]
        headers["Cache-Control"] = "public"
        self.assertFalse(run.private(headers))

    def test_owner_check_rejects_wildcard_foreign_pid_and_extra_port(self):
        class Child:
            pid = 321

            def poll(self):
                return None

        proof = run.Proof({"run_dir": Path("unused"), "ports": self.ports, "run_id": "offline01"})
        proof.children["api_a"] = Child()
        port = self.ports["api_a"]
        self.assertTrue(proof.owns("api_a", "api_a", rows=[(run.LOOPBACK, port, 321)]))
        self.assertFalse(proof.owns("api_a", "api_a", rows=[]))
        for rows in [[("0.0.0.0", port, 321)], [(run.LOOPBACK, port, 322)],
                     [(run.LOOPBACK, port, 321), (run.LOOPBACK, 51999, 321)]]:
            with self.subTest(rows=rows), self.assertRaises(run.Refusal):
                proof.owns("api_a", "api_a", rows=rows)


@unittest.skipUnless(os.name == "nt", "Windows path inputs")
class Manifest(unittest.TestCase):
    def setUp(self):
        self.filename = run.HERE / "manifest.example.json"
        self.example = json.loads(self.filename.read_text(encoding="utf-8"))

    def validate(self, data):
        with patch.object(run, "bounded_file", return_value=json.dumps(data).encode()):
            return run.validate_manifest(str(self.filename))

    def test_invalid_ports_refused_before_path_lookup(self):
        for key, port in (("pg", 56453), ("api_b", 48101), ("edge", True), ("s3", 65536)):
            with self.subTest(key=key), self.assertRaisesRegex(run.Refusal, "ports|Port"):
                data = deepcopy(self.example)
                data["ports"][key] = port
                self.validate(data)

    def test_pool_requires_its_own_database_and_dedicated_worker_port(self):
        data = {**self.example, "pool_proof": True}
        with self.assertRaisesRegex(run.Refusal, "ports"):
            self.validate(data)
        data["ports"]["worker"] = data["ports"]["api_a"]
        with self.assertRaisesRegex(run.Refusal, "ports"):
            self.validate(data)
        data["ports"]["worker"] = 48103
        data["borrow_pg"] = {"pid": 1, "data_dir": "unused"}
        with self.assertRaisesRegex(run.Refusal, "owned scratch"):
            self.validate(data)

    def test_reject_unsafe_path_syntax(self):
        for value in (r"\\host\share\dir", r"C:\scratch\..\drop", r"C:\scratch\f:stream",
                      r"C:\scratch\NUL", r"C:relative"):
            with self.subTest(value=value), self.assertRaises(run.Refusal):
                run.valid_paths(value, "Scratch")

    def test_dry_run_never_calls_execution_or_opens_sockets(self):
        cfg = {**self.example, "build_id": "offline-test", "run_dir": Path("unused")}
        with (patch.object(run, "validate_manifest", return_value=cfg),
              patch.object(run.Proof, "execute", side_effect=AssertionError),
              patch.object(run.socket, "socket", side_effect=AssertionError),
              patch.object(run.sys, "argv", ["run.py", "--manifest", str(self.filename)]),
              patch.object(run, "emit") as emit):
            self.assertEqual(run.main(), 0)
        self.assertEqual(emit.call_args.kwargs["mode"], "dry-run")
        self.assertEqual(emit.call_count, 1)


if __name__ == "__main__":
    unittest.main()
