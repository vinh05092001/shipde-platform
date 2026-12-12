"""Exercise the actual renderer with a disposable service group and a pre-existing runtime key."""
from contextlib import redirect_stderr, redirect_stdout
import io
import json
import os
from pathlib import Path
import secrets
import sys
import tempfile
from unittest.mock import patch

kit = Path(__file__).resolve().parent
sys.path.insert(0, str(kit / "lib"))
import environment as env

with tempfile.TemporaryDirectory() as tmp:
    etc = Path(tmp)
    supplied = secrets.token_hex(32)
    password = secrets.token_urlsafe(32) + '"\\$! '
    config = dict(WEB_HOST="app.example.invalid", API_HOST="api.example.invalid",
                  SMTP_HOST="mail.example.invalid", SMTP_PORT="587", SMTP_SECURE="starttls",
                  SMTP_USER="test", SMTP_PASS=password, SMTP_FROM="test@example.invalid",
                  SMTP_TIMEOUT_MS="10000")
    (etc / "config.env").write_text("".join(f"{k}={v}\n" for k, v in config.items()))
    (etc / "web.env").write_text("AUTH_TOKEN_SECRET=" + supplied + "\n")
    gid = os.getgid() if os.name == "posix" else 0
    output = io.StringIO()
    with redirect_stdout(output), redirect_stderr(output):
        # Windows has no POSIX chown. Only ownership syscalls are substituted on that host.
        from contextlib import ExitStack
        with ExitStack() as stack:
            if os.name != "posix":
                stack.enter_context(patch.object(os, "chown", create=True))
                stack.enter_context(patch.object(os, "getgid", return_value=gid, create=True))
            env.render(etc, gid)
            state = json.loads((etc / "secrets.json").read_text())
            assert state["AUTH_TOKEN_SECRET"] == supplied
            assert len({state[k] for k in env.GENERATED}) == len(env.GENERATED)
            for file in ("common", "web"):
                assert env.read_values(etc / (file + ".env"))["AUTH_TOKEN_SECRET"] == supplied
            assert env.read_values(etc / "common.env")["SMTP_PASS"] == password
            assert env.public_build_url(etc) == "https://api.example.invalid"
            before = {p.name: (p.read_bytes(), p.stat().st_mtime_ns) for p in etc.iterdir()}
            env.render(etc, gid)
            assert before == {p.name: (p.read_bytes(), p.stat().st_mtime_ns) for p in etc.iterdir()}
            if os.name == "posix":
                assert (etc / "common.env").stat().st_mode & 0o777 == 0o640
                assert (etc / "secrets.json").stat().st_mode & 0o777 == 0o600
    assert all(value not in output.getvalue() for value in state.values())
print("PASS: generated secrets, existing keys, unchanged bytes and timestamps, silent rerun.")
