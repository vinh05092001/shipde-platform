import argparse
import hashlib
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch
import zipfile

import backup_restore

TOOL = Path(__file__).with_name("backup_restore.py")


class PostgresDrillTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not shutil.which("initdb"):
            raise RuntimeError("Add native PostgreSQL server binaries to PATH")
        work = backup_restore.staging(Path(tempfile.gettempdir()))
        cls.work = work.__enter__()
        cls.addClassCleanup(work.__exit__, None, None, None)
        data = cls.work / "pgdata"
        cls.env = {key: value for key, value in os.environ.items() if not key.upper().startswith("PG")}
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            port = str(probe.getsockname()[1])
        cls.connection = ["--host", "127.0.0.1", "--port", port, "--user", "drill_test"]
        password = secrets.token_urlsafe(32)
        passfile = cls.work / "pgpass"
        passfile.touch(mode=0o600)
        passfile.write_text(f"127.0.0.1:{port}:*:drill_test:{password}\n", encoding="ascii")
        cls.env["PGPASSFILE"] = str(passfile)
        init_password = cls.work / "init-password"
        init_password.touch(mode=0o600)
        init_password.write_text(password + "\n", encoding="ascii")
        init = subprocess.run(
            ["initdb", "-D", data, "-U", "drill_test", "--auth=scram-sha-256",
             f"--pwfile={init_password}", "--no-locale"],
            env=cls.env, capture_output=True, text=True, timeout=60,
        )
        init_password.unlink()
        if init.returncode:
            raise RuntimeError(init.stderr)
        log = (cls.work / "server.log").open("wb")
        cls.addClassCleanup(log.close)
        server = subprocess.Popen(
            ["postgres", "-D", data, "-h", "127.0.0.1", "-p", port, "-k", ""],
            env=cls.env, stdout=log, stderr=log,
        )
        cls.addClassCleanup(cls.stop_server, server, data)
        pidfile = data / "postmaster.pid"
        for _ in range(200):
            if server.poll() is not None:
                raise RuntimeError((cls.work / "server.log").read_text())
            if pidfile.exists() and pidfile.read_text().rstrip().endswith("\nready"):
                break
            time.sleep(0.1)
        else:
            raise RuntimeError("Fixture PostgreSQL did not start")
        cls.sql("postgres", "CREATE DATABASE fixture_source")
        cls.sql("fixture_source", """
            CREATE ROLE parcel_owner NOLOGIN;
            CREATE ROLE parcel_reader NOLOGIN;
            CREATE TABLE parcel (id integer PRIMARY KEY, label text NOT NULL);
            INSERT INTO parcel VALUES (1, 'parcel-a'), (2, 'parcel-b');
            CREATE VIEW parcel_count AS SELECT count(*) AS total FROM parcel;
            ALTER TABLE parcel OWNER TO parcel_owner;
            GRANT SELECT ON parcel TO parcel_reader;
        """)

    @classmethod
    def stop_server(cls, server, data):
        if server.poll() is None:
            stop = subprocess.run(
                ["pg_ctl", "-D", data, "-m", "fast", "-w", "stop"],
                env=cls.env, capture_output=True, timeout=30,
            )
            if stop.returncode and server.poll() is None:
                # This process belongs to the disposable test cluster.
                server.terminate()
            server.wait(timeout=10)

    @classmethod
    def sql(cls, db, query):
        return subprocess.run(
            ["psql", "-XAt", "-v", "ON_ERROR_STOP=1", "-h", cls.connection[1],
             "-p", cls.connection[3], "-U", cls.connection[5], "-d", db, "-c", query],
            env=cls.env, check=True, capture_output=True, text=True, timeout=20,
        ).stdout.strip()

    def tool(self, command, db, bundle):
        return subprocess.run(
            [sys.executable, TOOL, command, *self.connection, "--db", db, "--bundle", bundle],
            env={**self.env, "PGHOSTADDR": "127.0.0.2", "PGUSER": "ambient_wrong"},
            capture_output=True, text=True, timeout=30,
        )

    def test_roundtrip_and_refusals(self):
        bundle = self.work / "fixture.zip"
        result = self.tool("pg-backup", "fixture_source", bundle)
        self.assertEqual(result.returncode, 0, result.stderr)
        original = bundle.read_bytes()
        with zipfile.ZipFile(bundle) as archive:
            self.assertEqual(json.loads(archive.read("manifest.json")), {
                "source_db": "fixture_source",
                "sha256": hashlib.sha256(archive.read("database.dump")).hexdigest(),
            })
        self.assertNotEqual(self.tool("pg-backup", "fixture_source", bundle).returncode, 0)
        self.assertEqual(bundle.read_bytes(), original)
        self.assertIn("distinct", self.tool("pg-drill", "fixture_source", bundle).stderr)
        self.assertEqual(self.sql("postgres",
            "SELECT count(*) FROM pg_database WHERE datname='fixture_scratch'"), "0")
        result = self.tool("pg-drill", "fixture_scratch", bundle)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.sql("fixture_scratch", "TABLE parcel_count"), "2")
        self.assertEqual(self.sql("fixture_scratch", "SELECT label FROM parcel ORDER BY id"),
                         "parcel-a\nparcel-b")
        self.assertEqual(self.sql("fixture_scratch",
            "SELECT tableowner FROM pg_tables WHERE tablename='parcel'"), "parcel_owner")
        self.assertEqual(self.sql("fixture_scratch", """
            SELECT has_table_privilege('parcel_reader', 'parcel', 'SELECT'),
                   has_table_privilege('parcel_reader', 'parcel', 'UPDATE')
        """), "t|f")
        rows = self.sql("fixture_scratch", "SET ROLE parcel_reader; SELECT count(*) FROM parcel")
        self.assertEqual(rows.splitlines()[-1], "2")
        self.sql("fixture_scratch", "ALTER TABLE parcel ADD COLUMN sentinel integer")
        self.assertIn("createdb", self.tool("pg-drill", "fixture_scratch", bundle).stderr)
        self.assertEqual(self.sql("fixture_scratch", "SELECT count(sentinel) FROM parcel"), "0")

        corrupt = self.work / "corrupt.zip"
        with zipfile.ZipFile(bundle) as source, zipfile.ZipFile(corrupt, "w") as target:
            target.writestr("manifest.json", source.read("manifest.json"))
            target.writestr("database.dump", b"wrong bytes with a valid ZIP CRC")
        self.assertIn("SHA-256", self.tool("pg-drill", "corrupt_scratch", corrupt).stderr)
        query = "SELECT count(*) FROM pg_database WHERE datname = 'corrupt_scratch'"
        self.assertEqual(self.sql("postgres", query), "0")
        missing = self.work / "failed.zip"
        self.assertIn("pg_dump", self.tool("pg-backup", "missing_source", missing).stderr)
        self.assertFalse(missing.exists())

    def test_malformed_manifest_refused_before_create(self):
        bundle = self.work / "valid.zip"
        result = self.tool("pg-backup", "fixture_source", bundle)
        self.assertEqual(result.returncode, 0, result.stderr)
        with zipfile.ZipFile(bundle) as source:
            manifest = source.read("manifest.json")
            dump = source.read("database.dump")
        malformed = self.work / "malformed.zip"
        with zipfile.ZipFile(malformed, "w") as target:
            target.writestr("manifest.json", manifest.ljust(4096) + b"trailing garbage")
            target.writestr("database.dump", dump)
        self.assertNotEqual(self.tool("pg-drill", "manifest_scratch", malformed).returncode, 0)
        self.assertEqual(self.sql("postgres",
            "SELECT count(*) FROM pg_database WHERE datname='manifest_scratch'"), "0")


class ConnectionTest(unittest.TestCase):
    def test_password_stays_out_of_command_and_error(self):
        args = argparse.Namespace(host="127.0.0.1", port=1, user="drill_test")
        secret = secrets.token_urlsafe(32)
        with patch.dict(os.environ, PGPASSWORD=secret, PGPASSFILE="private-passfile"), \
                patch("subprocess.run") as native:
            native.return_value.returncode = 1
            with self.assertRaisesRegex(backup_restore.BackupError, "^pg_dump failed") as failure:
                backup_restore.postgres(args, "pg_dump", "--dbname=fixture_source")
        argv = native.call_args.args[0]
        self.assertIn("--no-password", argv)
        self.assertFalse(any(secret in argument for argument in argv))
        self.assertFalse(secret in str(failure.exception))
        self.assertNotIn("PGPASSWORD", native.call_args.kwargs["env"])
        self.assertEqual(native.call_args.kwargs["env"]["PGPASSFILE"], "private-passfile")

    def test_invalid_user_never_reaches_native_program(self):
        invalid = ["", " ", "-drill", "drill test", "drill\n", "drill;rm", "dril\u00e9", "1drill",
                   "drill=x", "d" * 64, None]
        for user in invalid:
            with self.subTest(user=user), patch("subprocess.run") as native:
                args = argparse.Namespace(host="127.0.0.1", port=1, user=user)
                with self.assertRaisesRegex(backup_restore.BackupError, "^Invalid PostgreSQL user$"):
                    backup_restore.postgres(args, "pg_dump", "--dbname=fixture_source")
                native.assert_not_called()

    def test_cli_rejects_empty_and_unsafe_user_before_any_work(self):
        bundle = Path(tempfile.gettempdir()) / f"never-created-{secrets.token_hex(8)}.zip"
        for command in ("pg-backup", "pg-drill"):
            for user in ("", "-bad", "bad user"):
                with self.subTest(command=command, user=user):
                    result = subprocess.run(
                        [sys.executable, TOOL, command, "--host", "127.0.0.1", "--port", "1",
                         f"--user={user}", "--db", "fixture_source", "--bundle", bundle],
                        capture_output=True, text=True, timeout=30,
                    )
                    self.assertEqual(result.returncode, 2)
                    self.assertIn("plain PostgreSQL role name", result.stderr)
                    self.assertFalse(bundle.exists())

    def test_inherited_pguser_is_removed_and_explicit_role_wins(self):
        args = argparse.Namespace(host="127.0.0.1", port=1, user="drill_test")
        ambient = "ambient_" + secrets.token_hex(4)
        # Windows environments are case-insensitive; POSIX ones keep both spellings.
        with patch.dict(os.environ, {"PGUSER": ambient, "pguser": ambient}), \
                patch("subprocess.run") as native:
            native.return_value.returncode = 0
            for program in ("pg_dump", "createdb", "pg_restore"):
                backup_restore.postgres(args, program, "--no-owner")
                argv, env = native.call_args.args[0], native.call_args.kwargs["env"]
                self.assertEqual([item for item in argv if item.startswith("--username")],
                                 ["--username=drill_test"])
                self.assertFalse(any(ambient in item for item in argv))
                self.assertFalse([key for key in env if key.upper() == "PGUSER"])
                self.assertNotIn(ambient, env.values())
        self.assertEqual(native.call_count, 3)


if __name__ == "__main__":
    unittest.main()
