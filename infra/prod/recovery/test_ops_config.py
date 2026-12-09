"""Offline structural checks for the PITR, offsite and alerting configuration.

`systemd-analyze verify` is not available on the authoring host, so this test parses the
unit files itself and checks the contract the runbooks depend on.
"""

from pathlib import Path
import re
import unittest

HERE = Path(__file__).resolve().parent
UNITS = HERE / "systemd"
CALENDAR = re.compile(r"^((Mon|Tue|Wed|Thu|Fri|Sat|Sun)(\.\.(Mon|Tue|Wed|Thu|Fri|Sat|Sun))? )?"
                      r"(\*|\d{4})-(\*|\d{2})-(\*|\d{2}) (\*|\d{2}):(\*|\d{2}|0/\d+):\d{2}$|^\*:0/\d+$")


def parse_unit(path):
    sections, current = {}, None
    for number, raw in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("[") and line.endswith("]"):
            current = sections.setdefault(line[1:-1], {})
            continue
        if current is None or "=" not in line:
            raise AssertionError(f"{path.name}:{number}: not a key=value line inside a section")
        key, value = line.split("=", 1)
        current.setdefault(key.strip(), []).append(value.strip())
    return sections


def parse_env(path):
    values = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.strip() and not line.lstrip().startswith("#"):
            key, _, value = line.partition("=")
            assert re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", key), f"{path.name}: bad key {key!r}"
            values[key] = value.strip("'")
    return values


class SystemdUnitTest(unittest.TestCase):
    def test_every_unit_parses_and_services_have_exec(self):
        units = sorted(UNITS.glob("*.service")) + sorted(UNITS.glob("*.timer"))
        self.assertEqual(len(units), 13)
        for path in units:
            sections = parse_unit(path)
            self.assertIn("Description", sections.get("Unit", {}), path.name)
            if path.suffix == ".service":
                service = sections["Service"]
                self.assertTrue(service.get("ExecStart"), path.name)
                for command in service["ExecStart"]:
                    self.assertTrue(command.split()[0].startswith("/"), f"{path.name}: ExecStart needs an absolute path")

    def test_timers_have_matching_persistent_service(self):
        timers = sorted(UNITS.glob("*.timer"))
        self.assertEqual({t.stem for t in timers}, {
            "pgbackrest-full", "pgbackrest-diff", "pgbackrest-check", "pg-restore-drill",
            "backup-alert", "minio-offsite-verify"})
        for timer in timers:
            sections = parse_unit(timer)
            self.assertTrue((UNITS / f"{timer.stem}.service").exists(), timer.name)
            self.assertEqual(sections["Timer"]["Persistent"], ["true"], timer.name)
            self.assertEqual(sections["Install"]["WantedBy"], ["timers.target"], timer.name)
            for value in sections["Timer"]["OnCalendar"]:
                self.assertRegex(value, CALENDAR, timer.name)

    def test_schedule_matches_retention_plan(self):
        calendar = lambda name: parse_unit(UNITS / f"{name}.timer")["Timer"]["OnCalendar"][0]  # noqa: E731
        self.assertTrue(calendar("pgbackrest-full").startswith("Sun "))
        self.assertTrue(calendar("pgbackrest-diff").startswith("Mon..Sat "))
        self.assertEqual(calendar("pgbackrest-check"), "*-*-* *:15:00")
        self.assertEqual(calendar("pg-restore-drill"), "*-*-01 03:30:00")
        full = parse_unit(UNITS / "pgbackrest-full.service")["Service"]["ExecStart"][0]
        diff = parse_unit(UNITS / "pgbackrest-diff.service")["Service"]["ExecStart"][0]
        self.assertIn("--type=full", full)
        self.assertIn("--type=diff", diff)
        for command in (full, diff):
            # systemd expands $var itself; shell variables must be written $$var.
            self.assertIn("--repo=$$repo", command)
            self.assertIn("exit $$rc", command)
            self.assertIn("for repo in 1 2", command)

    def test_failures_trigger_the_alert(self):
        for path in UNITS.glob("*.service"):
            if path.stem == "backup-alert":
                self.assertNotIn("OnFailure", parse_unit(path)["Unit"])
                continue
            self.assertEqual(parse_unit(path)["Unit"].get("OnFailure"), ["backup-alert.service"], path.name)

    def test_environment_files_have_templates(self):
        templates = {
            "/etc/shipde-backup/drill.env": HERE / "pitr" / "drill.env.example",
            "/etc/shipde-backup/alert.env": HERE / "alerting" / "backup-alert.env.example",
            "/etc/shipde-backup/minio-offsite.env": HERE / "offsite" / "minio-offsite.env.example",
        }
        for path in UNITS.glob("*.service"):
            for env_file in parse_unit(path)["Service"].get("EnvironmentFile", []):
                self.assertIn(env_file, templates, path.name)
                self.assertTrue(templates[env_file].exists(), env_file)


class ConfigTemplateTest(unittest.TestCase):
    def test_postgresql_snippet(self):
        text = (HERE / "pitr" / "postgresql.pitr.conf").read_text(encoding="utf-8")
        for setting in ("wal_level = replica", "archive_mode = on", "archive_timeout = 60",
                        "log_min_duration_statement = 500", "shared_preload_libraries = 'pg_stat_statements'"):
            self.assertIn(setting, text)
        self.assertIn("archive_command = '/usr/local/sbin/pgbackrest-env --stanza=shipde archive-push %p'", text)

    def test_pgbackrest_two_repos_retention_and_no_secrets(self):
        text = (HERE / "pitr" / "pgbackrest.conf").read_text(encoding="utf-8")
        options = dict(line.split("=", 1) for line in text.splitlines() if "=" in line and not line.startswith("#"))
        self.assertEqual(options["repo1-retention-full"], "2")
        self.assertEqual(options["repo1-retention-diff"], "7")
        self.assertEqual(options["repo2-retention-full"], "2")
        self.assertEqual(options["repo2-retention-diff"], "7")
        self.assertEqual(options["repo2-type"], "s3")
        self.assertEqual(options["repo2-cipher-type"], "aes-256-cbc")
        for secret in ("repo2-cipher-pass", "repo2-s3-key", "repo2-s3-key-secret"):
            self.assertNotIn(secret, options)

    def test_env_templates_hold_placeholders_only(self):
        for path in HERE.rglob("*.example"):
            for key, value in parse_env(path).items():
                if re.search(r"PASS|SECRET|KEY$|MC_HOST_|WEBHOOK_URL", key):
                    self.assertTrue(value == "" or "CHANGE_ME" in value, f"{path.name}: {key} must be a placeholder")

    def test_lifecycle_keeps_noncurrent_versions(self):
        import json

        rule = json.loads((HERE / "offsite" / "lifecycle.json").read_text(encoding="utf-8"))["Rules"][0]
        self.assertEqual(rule["Status"], "Enabled")
        self.assertEqual(rule["NoncurrentVersionExpiration"]["NoncurrentDays"], 30)


if __name__ == "__main__":
    unittest.main()
