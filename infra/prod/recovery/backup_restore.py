"""Operator-run PostgreSQL backups and restore drills."""

import argparse
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from uuid import uuid4
import zipfile


class BackupError(Exception):
    pass


DB_NAME = r"[A-Za-z_][A-Za-z0-9_.-]{0,62}"
ROLE_NAME = r"[A-Za-z_][A-Za-z0-9_.-]{0,62}"
SHA256 = r"[0-9a-f]{64}"
DUMP = "database.dump"
MANIFEST = "manifest.json"


def postgres(args, program, *options):
    # Explicit flags select the server. A libpq service or host address could redirect it.
    # An explicit role is required because libpq would otherwise use PGUSER or the OS user.
    if not isinstance(args.user, str) or not re.fullmatch(ROLE_NAME, args.user):
        raise BackupError("Invalid PostgreSQL user")
    excluded = {"PGHOSTADDR", "PGSERVICE", "PGSERVICEFILE", "PGPASSWORD", "PGUSER"}
    env = {key: value for key, value in os.environ.items() if key.upper() not in excluded}
    result = subprocess.run(
        [program, "--no-password", f"--host={args.host}", f"--port={args.port}",
         f"--username={args.user}", *options], env=env, stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    if result.returncode:
        raise BackupError(f"{program} failed (exit {result.returncode})")


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


@contextmanager
def staging(parent):
    directory = parent / f".backup-work-{uuid4().hex}"
    # Windows inherits the caller-provisioned parent's ACL.
    directory.mkdir(mode=0o777 if os.name == "nt" else 0o700)
    try:
        yield directory
    finally:
        shutil.rmtree(directory)


def pg_backup(args):
    if args.bundle.exists():
        raise BackupError("Backup bundle already exists")
    with staging(args.bundle.parent) as directory:
        dump = directory / DUMP
        postgres(args, "pg_dump", "--format=custom", f"--dbname={args.db}", f"--file={dump}")
        bundle = directory / "bundle.zip"
        with zipfile.ZipFile(bundle, "x") as archive:
            archive.write(dump, DUMP)
            archive.writestr(MANIFEST, json.dumps({"source_db": args.db, "sha256": digest(dump)}))
        if os.name != "nt":
            bundle.chmod(0o600)
        with bundle.open("r+b") as stream:
            os.fsync(stream.fileno())
        # The complete file becomes visible in one step, with no overwrite even on a race.
        os.link(bundle, args.bundle)
    print("PostgreSQL backup bundle published")


def pg_drill(args):
    with staging(Path(tempfile.gettempdir())) as directory, zipfile.ZipFile(args.bundle) as archive:
        if sorted(archive.namelist()) != sorted((DUMP, MANIFEST)):
            raise BackupError("Invalid PostgreSQL bundle members")
        if archive.getinfo(MANIFEST).file_size > 4096:
            raise BackupError("Invalid PostgreSQL manifest size")
        manifest = json.loads(archive.read(MANIFEST))
        if (not isinstance(manifest, dict) or set(manifest) != {"source_db", "sha256"}
                or not isinstance(manifest["sha256"], str)
                or not re.fullmatch(SHA256, manifest["sha256"])):
            raise BackupError("Invalid PostgreSQL manifest")
        source = manifest["source_db"]
        if not isinstance(source, str) or not re.fullmatch(DB_NAME, source):
            raise BackupError("Invalid PostgreSQL source database in manifest")
        if args.db == source:
            raise BackupError("Scratch database must be distinct from the source database")
        dump = directory / DUMP
        with archive.open(DUMP) as stream, dump.open("xb") as output:
            shutil.copyfileobj(stream, output)
        if digest(dump) != manifest["sha256"]:
            raise BackupError("PostgreSQL dump SHA-256 verification failed")
        postgres(args, "createdb", "--maintenance-db=postgres", "--template=template0", "--", args.db)
        postgres(args, "pg_restore", "--single-transaction", f"--dbname={args.db}", str(dump))
    print("PostgreSQL dump checksum verified and restored into a fresh scratch database")


def matching(pattern, description):
    def validate(value):
        if not re.fullmatch(pattern, value):
            raise argparse.ArgumentTypeError(f"Expected {description}")
        return value
    return validate


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    subcommands = parser.add_subparsers(required=True)
    for name, action in (("pg-backup", pg_backup), ("pg-drill", pg_drill)):
        command = subcommands.add_parser(name)
        command.set_defaults(action=action)
        command.add_argument("--host", required=True, type=matching(r"[A-Za-z0-9_.:-]+", "one TCP host"))
        command.add_argument("--port", required=True, type=int, choices=range(1, 65536), metavar="PORT")
        command.add_argument("--user", required=True, type=matching(ROLE_NAME, "a plain PostgreSQL role name"))
        command.add_argument("--db", required=True, type=matching(DB_NAME, "a plain PostgreSQL database name"))
        command.add_argument("--bundle", required=True, type=lambda value: Path(value).absolute())

    args = parser.parse_args()
    try:
        args.action(args)
    except BackupError as error:
        parser.exit(1, f"{error}\n")
    except (OSError, ValueError, KeyError, TypeError, zipfile.BadZipFile) as error:
        parser.exit(1, f"Backup or drill failed ({type(error).__name__})\n")


if __name__ == "__main__":
    main()
