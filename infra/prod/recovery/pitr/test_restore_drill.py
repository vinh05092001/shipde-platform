import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import restore_drill as drill  # noqa: E402


def stats(count, checksum="10", cutoff_count=None, cutoff_checksum=None):
    return {"count": count, "checksum": checksum, "max_created": 1.0,
            "cutoff_count": count if cutoff_count is None else cutoff_count,
            "cutoff_checksum": checksum if cutoff_checksum is None else cutoff_checksum}


class ConfigTest(unittest.TestCase):
    def test_defaults_cover_key_tables(self):
        config = drill.load_config({})
        for table in ("merchants", "shipments", "settlement_lines", "cod_findings", "audit_logs"):
            self.assertIn(table, config.tables)
        self.assertEqual(config.repo, 2)
        self.assertEqual(config.max_rto_seconds, 4 * 3600)

    def test_rejects_injection_in_table_names(self):
        with self.assertRaises(drill.DrillError):
            drill.load_config({"DRILL_TABLES": "merchants,orders;drop table x"})
        with self.assertRaises(drill.DrillError):
            drill.load_config({"DRILL_MIN_ROWS": "merchants:abc"})

    def test_immutable_tables_must_be_checked_tables(self):
        with self.assertRaises(drill.DrillError):
            drill.load_config({"DRILL_TABLES": "merchants", "DRILL_IMMUTABLE_TABLES": "audit_logs"})

    def test_checksum_sql_is_order_independent_and_quoted(self):
        sql = drill.table_sql("public", "audit_logs", 1700000000)
        self.assertIn('"public"."audit_logs"', sql)
        self.assertIn("sum((", sql)
        self.assertNotIn("string_agg", sql)
        self.assertIn("to_timestamp(1700000000)", sql)


class SafetyTest(unittest.TestCase):
    def config(self, root, **overrides):
        env = {"DRILL_LIVE_PGDATA": str(root / "16" / "main"), "DRILL_SCRATCH_DIR": str(root / "drill")}
        env.update(overrides)
        return drill.load_config(env)

    def test_refuses_live_pgdata_and_live_port(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with self.assertRaisesRegex(drill.DrillError, "overlaps"):
                drill.check_safety(self.config(root, DRILL_SCRATCH_DIR=str(root / "16" / "main")))
            with self.assertRaisesRegex(drill.DrillError, "overlaps"):
                drill.check_safety(self.config(root, DRILL_SCRATCH_DIR=str(root / "16" / "main" / "x")))
            with self.assertRaisesRegex(drill.DrillError, "port"):
                drill.check_safety(self.config(root, DRILL_PORT="5432"))

    def test_refuses_foreign_non_empty_directory(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "drill").mkdir()
            (root / "drill" / "precious").write_text("x")
            config = self.config(root)
            with self.assertRaisesRegex(drill.DrillError, "not created by the drill"):
                drill.check_safety(config)
            drill.marker(config.scratch).write_text("mine")
            drill.check_safety(config)


class EvaluateTest(unittest.TestCase):
    def setUp(self):
        self.config = drill.load_config({
            "DRILL_TABLES": "merchants,shipments,audit_logs", "DRILL_MIN_ROWS": "merchants:2",
        })

    def test_pass_without_live_comparison(self):
        restored = {"merchants": stats(3), "shipments": stats(10), "audit_logs": stats(50)}
        self.assertEqual(drill.evaluate(self.config, restored, None), ("PASS", []))

    def test_missing_table_and_too_few_rows_fail(self):
        result, problems = drill.evaluate(self.config, {"merchants": stats(1), "audit_logs": stats(5)}, None)
        self.assertEqual(result, "FAIL")
        self.assertEqual(len(problems), 2)

    def test_append_only_checksum_mismatch_fails(self):
        restored = {"merchants": stats(3), "shipments": stats(10), "audit_logs": stats(50, "111")}
        live = {"merchants": {"count": 3, "checksum": "x"}, "shipments": {"count": 10, "checksum": "y"},
                "audit_logs": {"count": 50, "checksum": "222"}}
        result, problems = drill.evaluate(self.config, restored, live)
        self.assertEqual(result, "FAIL")
        self.assertIn("audit_logs", problems[0])

    def test_mutable_tables_allow_small_drift(self):
        restored = {"merchants": stats(100), "shipments": stats(1000), "audit_logs": stats(50, "1")}
        live = {"merchants": {"count": 100, "checksum": "a"}, "shipments": {"count": 1005, "checksum": "b"},
                "audit_logs": {"count": 50, "checksum": "1"}}
        self.assertEqual(drill.evaluate(self.config, restored, live)[0], "PASS")
        live["shipments"]["count"] = 1100
        self.assertEqual(drill.evaluate(self.config, restored, live)[0], "FAIL")


class ReportTest(unittest.TestCase):
    def test_failed_restore_still_writes_latest_report_and_cleans_up(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            env = {"DRILL_LIVE_PGDATA": str(root / "live"), "DRILL_SCRATCH_DIR": str(root / "drill"),
                   "DRILL_REPORT_DIR": str(root / "reports"), "DRILL_VERIFY": "0"}

            def fake_run(cmd, timeout=None, check=True):
                if "restore" in cmd:
                    raise drill.DrillError("pgbackrest exit 56: repo unreachable")
                return ""

            with patch.object(drill, "run", side_effect=fake_run), \
                    patch("sys.stdout", new=io.StringIO()), patch("sys.stderr", new=io.StringIO()):
                self.assertEqual(drill.main(env), 1)
            report = json.loads((root / "reports" / "latest.json").read_text())
            self.assertEqual(report["result"], "FAIL")
            self.assertIn("repo unreachable", report["problems"][0])
            self.assertFalse((root / "drill").exists())


if __name__ == "__main__":
    unittest.main()
