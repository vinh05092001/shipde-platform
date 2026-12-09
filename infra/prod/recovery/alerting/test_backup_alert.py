import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import backup_alert as alert  # noqa: E402

NOW = 1_800_000_000.0
HOUR = 3600


def info(*backups, code=0):
    return [{
        "name": "shipde",
        "status": {"code": code, "message": "ok" if code == 0 else "error"},
        "backup": [
            {"timestamp": {"start": stop - 600, "stop": stop}, "database": {"repo-key": repo}, "error": error}
            for repo, stop, error in backups
        ],
    }]


class BackupAgeTest(unittest.TestCase):
    def statuses(self, checks):
        return {check.name: check.status for check in checks}

    def test_fresh_backups_in_both_repos_pass(self):
        checks = alert.evaluate_backups(info((1, NOW - 2 * HOUR, False), (2, NOW - 3 * HOUR, False)), NOW, [1, 2], 26, "shipde")
        self.assertEqual(self.statuses(checks), {"backup-age-repo1": "OK", "backup-age-repo2": "OK"})

    def test_backup_older_than_26_hours_fails(self):
        checks = alert.evaluate_backups(info((1, NOW - 2 * HOUR, False), (2, NOW - 27 * HOUR, False)), NOW, [1, 2], 26, "shipde")
        self.assertEqual(self.statuses(checks)["backup-age-repo2"], "FAIL")

    def test_exact_threshold_is_still_ok(self):
        checks = alert.evaluate_backups(info((1, NOW - 26 * HOUR, False)), NOW, [1], 26, "shipde")
        self.assertEqual(checks[0].status, "OK")

    def test_errored_backup_does_not_count_as_success(self):
        checks = alert.evaluate_backups(info((1, NOW - 1 * HOUR, True), (1, NOW - 30 * HOUR, False)), NOW, [1], 26, "shipde")
        self.assertEqual(checks[0].status, "FAIL")

    def test_repo_without_backups_fails(self):
        checks = alert.evaluate_backups(info((1, NOW - HOUR, False)), NOW, [1, 2], 26, "shipde")
        self.assertEqual(self.statuses(checks)["backup-age-repo2"], "FAIL")

    def test_missing_stanza_and_bad_status_fail(self):
        self.assertEqual(alert.evaluate_backups([], NOW, [1], 26, "shipde")[0].status, "FAIL")
        checks = alert.evaluate_backups(info((1, NOW - HOUR, False), code=2), NOW, [1], 26, "shipde")
        self.assertIn("FAIL", [check.status for check in checks])


def archiver(**overrides):
    row = {
        "failed_count": 3,
        "last_archived_time": NOW - 60,
        "last_failed_time": NOW - 10 * HOUR,
        "last_archived_wal": "000000010000000A000000FE",
        "current_wal": "000000010000000A000000FF",
        "segment_size": 16 * 1024 * 1024,
    }
    row.update(overrides)
    return row


class ArchiverTest(unittest.TestCase):
    def statuses(self, checks):
        return {check.name: check.status for check in checks}

    def test_healthy_archiver(self):
        checks = alert.evaluate_archiver(archiver(), 3, NOW, 5)
        self.assertEqual(self.statuses(checks), {"wal-archive-failures": "OK", "wal-archive-age": "OK"})

    def test_rising_failed_count_with_latest_failure_fails(self):
        checks = alert.evaluate_archiver(archiver(failed_count=5, last_failed_time=NOW - 5), 3, NOW, 5)
        self.assertEqual(self.statuses(checks)["wal-archive-failures"], "FAIL")

    def test_rising_failed_count_then_success_warns(self):
        checks = alert.evaluate_archiver(archiver(failed_count=4, last_failed_time=NOW - 120), 3, NOW, 5)
        self.assertEqual(self.statuses(checks)["wal-archive-failures"], "WARN")

    def test_first_run_without_state_does_not_flag_history(self):
        checks = alert.evaluate_archiver(archiver(failed_count=99), None, NOW, 5)
        self.assertEqual(self.statuses(checks)["wal-archive-failures"], "OK")

    def test_stale_archive_with_pending_segments_fails(self):
        row = archiver(last_archived_time=NOW - 6 * 60, current_wal="000000010000000B00000002")
        self.assertEqual(self.statuses(alert.evaluate_archiver(row, 3, NOW, 5))["wal-archive-age"], "FAIL")

    def test_stale_archive_on_idle_database_is_ok(self):
        # FE archived, FF is the open segment: nothing finished is waiting.
        row = archiver(last_archived_time=NOW - 3 * HOUR)
        self.assertEqual(self.statuses(alert.evaluate_archiver(row, 3, NOW, 5))["wal-archive-age"], "OK")

    def test_segment_rollover_across_xlogid_is_contiguous(self):
        size = 16 * 1024 * 1024
        self.assertEqual(
            alert.wal_segment_number("000000010000000B00000000", size)
            - alert.wal_segment_number("000000010000000A000000FF", size), 1)

    def test_unparseable_wal_name_and_stale_fails(self):
        row = archiver(last_archived_time=NOW - 10 * 60, last_archived_wal="00000002.history")
        self.assertEqual(self.statuses(alert.evaluate_archiver(row, 3, NOW, 5))["wal-archive-age"], "FAIL")

    def test_never_archived_fails(self):
        row = archiver(last_archived_time=None)
        self.assertEqual(self.statuses(alert.evaluate_archiver(row, 3, NOW, 5))["wal-archive-age"], "FAIL")


class DiskAndDrillTest(unittest.TestCase):
    def test_disk_threshold(self):
        checks = alert.evaluate_disk({"/a": (100, 80), "/b": (100, 81), "/c": None}, 80)
        self.assertEqual([check.status for check in checks], ["OK", "FAIL", "FAIL"])

    def test_drill_report(self):
        day = 86400
        self.assertEqual(alert.evaluate_drill({"result": "PASS", "finished_epoch": NOW - 3 * day}, NOW, 35)[0].status, "OK")
        self.assertEqual(alert.evaluate_drill({"result": "PASS", "finished_epoch": NOW - 40 * day}, NOW, 35)[0].status, "FAIL")
        self.assertEqual(alert.evaluate_drill({"result": "FAIL", "finished_epoch": NOW - day}, NOW, 35)[0].status, "FAIL")
        self.assertEqual(alert.evaluate_drill(None, NOW, 35)[0].status, "FAIL")


class NotifyTest(unittest.TestCase):
    failing = [alert.Check("backup-age-repo2", "FAIL", "old")]

    def test_new_problem_notifies_and_repeat_waits(self):
        self.assertTrue(alert.should_notify("FAIL", self.failing, {}, NOW, 60, False))
        state = {"status": "FAIL", "fingerprint": alert.fingerprint(self.failing), "last_sent": NOW - 30 * 60}
        self.assertFalse(alert.should_notify("FAIL", self.failing, state, NOW, 60, False))
        state["last_sent"] = NOW - 61 * 60
        self.assertTrue(alert.should_notify("FAIL", self.failing, state, NOW, 60, False))

    def test_recovery_notifies_once(self):
        self.assertTrue(alert.should_notify("OK", [], {"status": "FAIL"}, NOW, 60, False))
        self.assertFalse(alert.should_notify("OK", [], {"status": "OK"}, NOW, 60, False))

    def test_payload_is_generic_and_merges_extra_fields(self):
        payload = alert.build_payload("FAIL", self.failing, "db1", {"chat_id": "123"})
        self.assertEqual(payload["chat_id"], "123")
        self.assertIn("[FAIL]", payload["text"])
        self.assertIn("old", payload["text"])

    def test_config_rejects_non_object_extra(self):
        with self.assertRaises(SystemExit):
            alert.load_config({"ALERT_WEBHOOK_EXTRA_JSON": "[1]"})


class MainTest(unittest.TestCase):
    def test_failing_run_posts_once_and_exits_nonzero(self):
        with tempfile.TemporaryDirectory() as directory:
            env = {"ALERT_STATE_FILE": str(Path(directory) / "state.json"), "ALERT_WEBHOOK_URL": "https://hooks.invalid/x"}
            checks = [alert.Check("wal-archive-age", "FAIL", "stale")]
            with patch.object(alert, "collect", return_value=checks), patch.object(alert, "post_webhook") as post, \
                    patch("sys.stdout", new=io.StringIO()), patch("sys.stderr", new=io.StringIO()):
                self.assertEqual(alert.main([], env=env, now=NOW), 1)
                self.assertEqual(alert.main([], env=env, now=NOW + 60), 1)
            self.assertEqual(post.call_count, 1)
            self.assertEqual(json.loads(Path(env["ALERT_STATE_FILE"]).read_text())["status"], "FAIL")

    def test_failed_delivery_retries_next_run(self):
        with tempfile.TemporaryDirectory() as directory:
            env = {"ALERT_STATE_FILE": str(Path(directory) / "state.json"), "ALERT_WEBHOOK_URL": "https://hooks.invalid/x"}
            checks = [alert.Check("wal-archive-age", "FAIL", "stale")]
            with patch.object(alert, "collect", return_value=checks), \
                    patch.object(alert, "post_webhook", side_effect=[OSError("down"), None]) as post, \
                    patch("sys.stdout", new=io.StringIO()), patch("sys.stderr", new=io.StringIO()):
                self.assertEqual(alert.main([], env=env, now=NOW), 2)
                self.assertEqual(alert.main([], env=env, now=NOW + 60), 1)
            self.assertEqual(post.call_count, 2)

    def test_missing_webhook_is_loud(self):
        with tempfile.TemporaryDirectory() as directory:
            env = {"ALERT_STATE_FILE": str(Path(directory) / "state.json")}
            checks = [alert.Check("disk /", "FAIL", "full")]
            with patch.object(alert, "collect", return_value=checks), \
                    patch("sys.stdout", new=io.StringIO()), patch("sys.stderr", new=io.StringIO()):
                self.assertEqual(alert.main([], env=env, now=NOW), 2)


if __name__ == "__main__":
    unittest.main()
