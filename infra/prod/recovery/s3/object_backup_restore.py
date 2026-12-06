"""Back up current S3 object bytes and verify a restore into an empty bucket."""

import argparse
import hashlib
import json
import os
import re
import subprocess
from uuid import uuid4


class BackupError(Exception):
    pass


BUCKET_NAME = r"[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]"
SHA256 = r"[0-9a-f]{64}"


def run(*args, env=None, capture=False, input_bytes=None):
    result = subprocess.run(
        args, env=env, input=input_bytes,
        stdin=subprocess.DEVNULL if input_bytes is None else None,
        stdout=subprocess.PIPE if capture else subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    if result.returncode:
        command = " ".join(args[:3]) if args[0] == "mc" else args[0]
        raise BackupError(f"{command} failed (exit {result.returncode})")
    return result.stdout


def mc(*args, capture=False, input_bytes=None):
    return run("mc", "--json", *args, capture=capture, input_bytes=input_bytes)


def require_bucket(path):
    # mc also accepts filesystem paths. An existing local alias directory makes
    # the argument ambiguous. Stat the bucket without listing alias credentials.
    if os.path.lexists(path.split("/")[0]):
        raise BackupError("Bucket alias conflicts with a local path")
    mc("stat", path)


def object_digest(path):
    digest = hashlib.sha256()
    size = 0
    with subprocess.Popen(
        ["mc", "cat", path], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
    ) as process:
        for chunk in iter(lambda: process.stdout.read(1024 * 1024), b""):
            size += len(chunk)
            digest.update(chunk)
        if process.wait():
            raise BackupError("mc cat failed while hashing object bytes")
    return size, digest.hexdigest()


def inventory(path):
    # mc may emit multiple pretty-printed JSON records in one response.
    records = mc("ls", "--recursive", path, capture=True).decode("utf-8")
    decoder = json.JSONDecoder()
    whitespace = re.compile(r"\s*")
    entries = {}
    offset = whitespace.match(records).end()
    while offset < len(records):
        item, end = decoder.raw_decode(records, offset)
        if not isinstance(item, dict):
            raise BackupError("Unexpected object storage inventory entry")
        key, size = item.get("key"), item.get("size")
        if (item.get("status") != "success" or item.get("type") != "file"
                or not isinstance(key, str) or not key or key in entries
                or type(size) is not int or size < 0):
            raise BackupError("Unexpected object storage inventory entry")
        if "\\" in key or any(part in ("", ".", "..") for part in key.split("/")):
            raise BackupError("Unsupported object key in inventory")
        content = object_digest(path + key)
        if size != content[0]:
            raise BackupError("Object length does not match the listing")
        entries[key] = content
        offset = whitespace.match(records, end).end()
    return entries


def inventory_digest(entries):
    return hashlib.sha256(json.dumps(entries, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def object_backup(args):
    _, source_bucket = args.source.split("/")
    _, backup_bucket = args.backup.split("/")
    if source_bucket == backup_bucket:
        raise BackupError("Backup bucket must be distinct from the source bucket")
    require_bucket(args.source)
    require_bucket(args.backup)
    source = args.source + "/"
    entries = inventory(source)
    if not entries:
        raise BackupError("Source bucket has no objects to back up")
    snapshot = uuid4().hex
    prefix = f"{args.backup}/{snapshot}/"
    objects = prefix + "objects/"
    print(f"Object snapshot started {snapshot}", flush=True)
    mc("cp", "--recursive", source, objects)
    if inventory(objects) != entries or inventory(source) != entries:
        raise BackupError("Object backup inventory does not match the source")
    marker = {"source_bucket": source_bucket, "content_inventory_sha256": inventory_digest(entries)}
    mc("pipe", prefix + "complete.json", input_bytes=json.dumps(marker).encode())
    print(f"Object snapshot completed {snapshot}")


def object_drill(args):
    _, backup_bucket = args.backup.split("/")
    _, scratch_bucket = args.scratch.split("/")
    if scratch_bucket == backup_bucket:
        raise BackupError("Scratch bucket must be distinct from the backup bucket")
    require_bucket(args.backup)
    prefix = f"{args.backup}/{args.snapshot}/"
    marker = json.loads(mc("cat", prefix + "complete.json", capture=True))
    source = marker["source_bucket"]
    checksum = marker.get("content_inventory_sha256")
    if (not isinstance(source, str) or not re.fullmatch(BUCKET_NAME, source)
            or not isinstance(checksum, str) or not re.fullmatch(SHA256, checksum)):
        raise BackupError("Invalid object snapshot completion marker")
    if scratch_bucket == source:
        raise BackupError("Scratch bucket must be distinct from the source bucket")
    objects = prefix + "objects/"
    entries = inventory(objects)
    if not entries or inventory_digest(entries) != checksum:
        raise BackupError("Object backup inventory checksum verification failed")
    require_bucket(args.scratch)
    scratch = args.scratch + "/"
    if mc("ls", "--recursive", scratch, capture=True).strip():
        raise BackupError("Scratch bucket must be empty")
    mc("cp", "--recursive", objects, scratch)
    if inventory(scratch) != entries:
        raise BackupError("Object scratch inventory does not match the backup")
    print("Object snapshot restored and scratch keys, sizes and SHA-256 verified")


def matching(pattern, description):
    def validate(value):
        if not re.fullmatch(pattern, value):
            raise argparse.ArgumentTypeError(f"Expected {description}")
        return value
    return validate


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    subcommands = parser.add_subparsers(required=True)
    bucket = matching(rf"[A-Za-z][A-Za-z0-9_-]*/{BUCKET_NAME}", "a configured mc alias/bucket")
    command = subcommands.add_parser("object-backup")
    command.set_defaults(action=object_backup)
    command.add_argument("--source", required=True, type=bucket)
    command.add_argument("--backup", required=True, type=bucket)
    command = subcommands.add_parser("object-drill")
    command.set_defaults(action=object_drill)
    command.add_argument("--backup", required=True, type=bucket)
    command.add_argument("--scratch", required=True, type=bucket)
    command.add_argument("--snapshot", required=True, type=matching(r"[0-9a-f]{32}", "a snapshot ID"))
    args = parser.parse_args()
    try:
        args.action(args)
    except BackupError as error:
        parser.exit(1, f"{error}\n")
    except (OSError, ValueError, KeyError, TypeError) as error:
        parser.exit(1, f"Backup or drill failed ({type(error).__name__})\n")


if __name__ == "__main__":
    main()
