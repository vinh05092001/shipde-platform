"""Exercise the recovery CLI against one disposable native Windows MinIO process."""

import argparse
import hashlib
import json
from pathlib import Path
import re
import secrets
import shutil
import socket
import subprocess
import sys
import time
from uuid import uuid4


HERE = Path(__file__).resolve().parent
HOST = "127.0.0.1"
API, CONSOLE = 48310, 48311
SOURCE, BACKUP, RESTORE, REJECT = (
    f"drill/{bucket}" for bucket in ("source-data", "backup-data", "restored-data", "rejected-data")
)


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def listening(port):
    with socket.socket() as sock:
        sock.settimeout(1)
        return sock.connect_ex((HOST, port)) == 0


def exercise(scratch, client_env, tools):
    def invoke(args, data=None, expected_error=None):
        result = subprocess.run(
            args, cwd=scratch, env=client_env, input=data,
            stdin=subprocess.DEVNULL if data is None else None,
            capture_output=True, timeout=60,
        )
        if expected_error:
            check(result.returncode == 1 and result.stderr.strip() == expected_error.encode(),
                  f"Expected recovery CLI refusal: {expected_error}")
        elif result.returncode:
            # The recovery CLI emits only its own errors. Raw MinIO output can
            # contain credentials, so never include client/server logs here.
            reason = result.stderr.decode().strip() if args[0] == sys.executable else ""
            raise RuntimeError(f"{Path(args[0]).name} {args[1:2]} exit {result.returncode} {reason}")
        return result.stdout

    def mc(*args, data=None):
        return invoke([tools / "mc.exe", *args], data)

    def recovery(*args, expected_error=None):
        return invoke([sys.executable, "-I", "-B", HERE / "object_backup_restore.py", *args],
                      expected_error=expected_error)

    for bucket in (SOURCE, BACKUP, RESTORE, REJECT):
        mc("mb", bucket)
    objects = {"label.txt": b"synthetic label v1\n", "nested/parcel.bin": bytes(range(256))}
    for key, data in objects.items():
        mc("pipe", f"{SOURCE}/{key}", data=data)
    receipt = recovery("object-backup", "--source", SOURCE, "--backup", BACKUP)
    match = re.search(rb"Object snapshot completed ([0-9a-f]{32})\s*\Z", receipt)
    check(match, "Backup did not report a completed snapshot")
    snapshot = match[1].decode()
    stored = f"{BACKUP}/{snapshot}/objects"

    def verify(bucket):
        for key, original in objects.items():
            actual = hashlib.sha256(mc("cat", f"{bucket}/{key}")).hexdigest()
            check(actual == hashlib.sha256(original).hexdigest(), f"Independent SHA-256 mismatch for {key}")
            print(f"{bucket.split('/')[-1]} {key} {actual}", flush=True)

    verify(stored)
    changed = b"synthetic label v2\n"
    mc("pipe", SOURCE + "/label.txt", data=changed)
    mc("rm", SOURCE + "/nested/parcel.bin")
    check(mc("cat", SOURCE + "/label.txt") == changed, "Source mutation did not persist")
    listing = json.loads(mc("--json", "ls", "--recursive", SOURCE + "/"))
    check(listing["key"] == "label.txt", "Source deletion did not persist")

    def restore(bucket, error=None):
        recovery("object-drill", "--backup", BACKUP, "--snapshot", snapshot, "--scratch", bucket,
                 expected_error=error)

    restore(RESTORE)
    verify(RESTORE)
    restore(RESTORE, "Scratch bucket must be empty")
    mc("pipe", stored + "/label.txt", data=changed)
    check(mc("cat", stored + "/label.txt") == changed, "Backup mutation did not persist")
    failure = "Object backup inventory checksum verification failed"
    restore(REJECT, failure)
    check(not mc("--json", "ls", "--recursive", REJECT + "/").strip(), "Corrupt snapshot wrote objects")
    mc("pipe", stored + "/label.txt", data=objects["label.txt"])
    mc("rm", stored + "/nested/parcel.bin")
    restore(REJECT, failure)
    check(not mc("--json", "ls", "--recursive", REJECT + "/").strip(), "Incomplete snapshot wrote objects")
    print(f"Snapshot {snapshot}: modified/deleted source restored; nonempty target, "
          "same-size corruption and missing backup object rejected.", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tools", type=Path, required=True, help="Directory containing native MinIO and mc")
    tools = parser.parse_args().tools.resolve()
    if not all((tools / tool).is_file() for tool in ("minio.exe", "mc.exe")):
        parser.error("--tools must contain minio.exe and mc.exe")

    # Probe bindability without connecting to or stopping an existing service.
    for port in (API, CONSOLE):
        with socket.socket() as sock:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            sock.bind((HOST, port))

    scratch = HERE / (".loopback-" + uuid4().hex)
    scratch.mkdir()
    try:
        base_env = {
            "SystemRoot": r"C:\Windows", "PATH": str(tools) + r";C:\Windows\System32",
            "USERPROFILE": str(scratch), "APPDATA": str(scratch), "LOCALAPPDATA": str(scratch),
            "TMP": str(scratch), "TEMP": str(scratch),
        }
        user, password = secrets.token_hex(10), secrets.token_hex(24)
        server_env = dict(base_env, MINIO_ROOT_USER=user, MINIO_ROOT_PASSWORD=password,
                          MINIO_UPDATE="off", MINIO_CALLHOME_ENABLE="off")
        client_env = dict(base_env, MC_CONFIG_DIR=str(scratch / "mc"),
                          MC_HOST_drill=f"http://{user}:{password}@{HOST}:{API}")
        for exe in ("minio.exe", "mc.exe"):
            result = subprocess.run([tools / exe, "--version"], cwd=scratch, env=base_env,
                                    capture_output=True, timeout=10, check=True)
            version = re.search(rb"RELEASE\.[\w:-]+", result.stdout)
            check(version, f"No version reported by {exe}")
            print(exe, version[0].decode(), flush=True)
        server = subprocess.Popen(
            [tools / "minio.exe", "server", "--address", f"{HOST}:{API}", "--console-address",
             f"{HOST}:{CONSOLE}", "--certs-dir", scratch / "certs", scratch / "data"],
            cwd=scratch, env=server_env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL, creationflags=subprocess.CREATE_NO_WINDOW,
        )
        try:
            deadline = time.monotonic() + 30
            while time.monotonic() < deadline:
                check(server.poll() is None, f"MinIO exited during startup (exit {server.returncode})")
                if listening(API) and listening(CONSOLE):
                    break
                time.sleep(0.2)
            else:
                raise RuntimeError("MinIO did not open both loopback ports in 30 seconds")
            exercise(scratch, client_env, tools)
        finally:
            if server.poll() is None:
                server.terminate()
            server.wait(timeout=15)
            print(f"Owned MinIO PID {server.pid} exited", flush=True)
        check(not listening(API) and not listening(CONSOLE), "A loopback port is still listening")
    finally:
        check(scratch.resolve() == scratch and scratch.parent == HERE, "Unexpected cleanup path")
        shutil.rmtree(scratch)
    print("Dedicated scratch removed and both loopback ports closed.", flush=True)


if __name__ == "__main__":
    main()
