"""Exercise the renderer and the three systemd identities without root."""
from contextlib import ExitStack, redirect_stderr, redirect_stdout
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
    (etc / "common.env").write_text("AUTH_TOKEN_SECRET=" + supplied + "\n")
    output = io.StringIO()
    with redirect_stdout(output), redirect_stderr(output):
        with ExitStack() as stack:
            if os.name != "posix":
                stack.enter_context(patch.object(os, "chown", create=True))
                stack.enter_context(patch.object(os, "getgid", return_value=0, create=True))
            publish = stack.enter_context(patch.object(env, "publish", wraps=env.publish))
            env.render(etc)
            state = json.loads((etc / "secrets.json").read_text())
            assert state["AUTH_TOKEN_SECRET"] == supplied
            assert len({state[k] for k in env.GENERATED}) == len(env.GENERATED)
            files = {name: env.read_values(etc / f"{name}.env") for name in ("api", "worker", "web", "migrate")}
            for name in ("api", "worker", "web"):
                assert files[name]["AUTH_TOKEN_SECRET"] == supplied
            for name in ("api", "worker"):
                assert files[name]["SMTP_PASS"] == password
                assert f"shipde_{name}:" in files[name]["DATABASE_URL"]
            assert set(files["web"]) == {"AUTH_TOKEN_SECRET", "NEXT_PUBLIC_API_URL", "API_BASE_URL"}
            assert set(files["migrate"]) == {"DATABASE_URL"} and "shipde_migrate:" in files["migrate"]["DATABASE_URL"]
            assert len({files[name]["DATABASE_URL"] for name in ("api", "worker", "migrate")}) == 3
            assert all(state["DB_MIGRATE_PASSWORD"] not in (etc / f"{name}.env").read_text() for name in ("api", "worker", "web"))
            assert not (etc / "common.env").exists()
            assert env.public_build_url(etc) == "https://api.example.invalid"
            env.check_signing_keys(etc)
            assert all(call.args[3] == 0o600 for call in publish.call_args_list)
            before = {p.name: (p.read_bytes(), p.stat().st_mtime_ns) for p in etc.iterdir()}
            env.render(etc)
            assert before == {p.name: (p.read_bytes(), p.stat().st_mtime_ns) for p in etc.iterdir()}
            if os.name == "posix":
                for path in [*(etc.glob("*.env")), etc / "secrets.json"]:
                    if path.name != "config.env":
                        assert path.stat().st_mode & 0o777 == 0o600
    assert all(value not in output.getvalue() for value in state.values())

systemd = kit.parent / "hardening" / "systemd"
for name in ("api", "worker", "web"):
    unit = (systemd / f"shipde-{name}.service").read_text().splitlines()
    assert f"User=shipde-{name}" in unit and f"Group=shipde-{name}" in unit
    assert [line for line in unit if line.startswith("EnvironmentFile=")] == [f"EnvironmentFile=/etc/shipde/{name}.env"]
    assert any(line.startswith("Requires=") and "shipde-release-recover.service" in line for line in unit)
    assert any(line.startswith("After=") and "shipde-release-recover.service" in line for line in unit)
    assert "ConditionPathIsDirectory=/opt/shipde/current" in unit
sandbox = (systemd / "shipde-sandbox.conf").read_text().splitlines()
assert not any(line.startswith(("User=", "Group=")) for line in sandbox)
print("PASS: private per-service files, distinct UIDs, preserved credentials and a silent, idempotent rerun.")
