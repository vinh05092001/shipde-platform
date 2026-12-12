"""Render systemd EnvironmentFiles as data. The root-only state is published first for retries."""
import json
import os
from pathlib import Path
import re
import secrets
import sys
import tempfile
from urllib.parse import quote, unquote, urlsplit

APP_KEYS = "AUTH_TOKEN_SECRET MFA_ENCRYPTION_KEY AUDIT_IDENTIFIER_HMAC_KEY CARRIER_VAULT_KEY".split()
DB = {"api": "DB_API_PASSWORD", "worker": "DB_WORKER_PASSWORD", "migrate": "DB_MIGRATE_PASSWORD"}
GENERATED = APP_KEYS + list(DB.values()) + [
    "MINIO_ROOT_USER", "MINIO_ROOT_PASSWORD", "S3_ACCESS_KEY", "S3_SECRET_KEY", "REDIS_PASSWORD"
]
CARRIER = "JT_API_ACCOUNT JT_PRIVATE_KEY GHTK_CLIENT_SOURCE GHN_API_BASE_URL JT_API_BASE_URL GHTK_API_BASE_URL VTP_API_BASE_URL".split()
CARRIER += ["GHN_OTP_LINKING", "GHN_PARTNER_TOKEN_PRODUCTION", "GHN_PARTNER_SHOP_ID_PRODUCTION"]
SMTP = "SMTP_HOST SMTP_PORT SMTP_SECURE SMTP_USER SMTP_PASS SMTP_FROM SMTP_TIMEOUT_MS".split()


def fail(message):
    raise SystemExit(message)


def read_values(path, literal=False):
    result = {}
    if path.is_symlink():
        fail(f"Từ chối liên kết: {path.name}")
    if path.exists():
        for line in path.read_text().splitlines():
            if not line.strip() or line.lstrip().startswith("#"):
                continue
            key, sep, value = line.partition("=")
            if not sep or not re.fullmatch(r"[A-Z][A-Z0-9_]*", key) or key in result:
                fail(f"Dòng cấu hình không hợp lệ trong {path.name}")
            if not literal and len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
                if value[0] == '"':
                    value = re.sub(r'\\([\\$"\x60])', r'\1', value[1:-1])
                else:
                    value = value[1:-1]
            if any(ord(c) < 32 for c in value):
                fail(f"Ký tự điều khiển trong {key}")
            result[key] = value
    return result


def encoded(value):
    return '"' + re.sub(r'([\\$"\x60])', r'\\\1', value) + '"'


def publish(path, data, gid, mode):
    if path.is_symlink() or (os.name == "posix" and path.exists() and path.stat().st_uid != os.geteuid()):
        fail(f"Kiểm tra chủ sở hữu của {path.name}.")
    if path.exists() and path.read_text() == data:
        if os.stat(path).st_mode & 0o777 != mode:
            os.chmod(path, mode)
        if path.stat().st_gid != gid:
            os.chown(path, -1, gid)
        return
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as out:
        try:
            out.write(data)
            out.flush()
            os.fsync(out.fileno())
            os.chown(out.name, -1, gid)
            os.chmod(out.name, mode)
        except BaseException:
            os.unlink(out.name)
            raise
    os.replace(out.name, path)


def render(etc):
    gid = 0 if os.name == "posix" and os.geteuid() == 0 else os.getgid()
    config = read_values(etc / "config.env", literal=True)
    domains = [config.get(k, "") for k in ("WEB_HOST", "API_HOST")]
    dns = r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?"
    if domains[0] == domains[1] or not all(re.fullmatch(dns, d) and len(d) <= 253 for d in domains):
        fail("Điền hai tên miền khác nhau cho WEB_HOST và API_HOST.")
    old = {name: read_values(etc / (name + ".env"))
           for name in ("common", "api", "worker", "web", "migrate", "minio", "edge", "host")}
    legacy = etc / "common.env"
    if legacy.exists():
        publish(legacy, legacy.read_text(), gid, 0o600)
    state_path = etc / "secrets.json"
    state = json.loads(state_path.read_text()) if state_path.exists() else {}
    for name, key in DB.items():
        if url := old[name].get("DATABASE_URL"):
            parsed = urlsplit(url)
            if parsed.username != f"shipde_{name}" or not parsed.password:
                fail(f"Kiểm tra DATABASE_URL hiện có trong {name}.env trước khi chuyển máy.")
            old[name][key] = unquote(parsed.password)
    for key in GENERATED + ["SMTP_PASS", "JT_PRIVATE_KEY", "JT_API_ACCOUNT", "GHN_PARTNER_TOKEN_PRODUCTION", "ALERT_WEBHOOK_URL"]:
        values = {d[key] for d in [state, *old.values()] if d.get(key)}
        if len(values) > 1:
            fail(f"Các bản sao của {key} khác nhau. Kiểm tra bản sao lưu.")
        value = next(iter(values), None) or config.get(key)
        if not value and key in GENERATED:
            value = secrets.token_hex(10 if key in ("MINIO_ROOT_USER", "S3_ACCESS_KEY") else 32)
        if value:
            state[key] = value
            config[key] = value
    if any(len(config[k]) < 32 for k in APP_KEYS) or not re.fullmatch("[a-fA-F0-9]{64}", config["CARRIER_VAULT_KEY"]):
        fail("Kiểm tra độ dài khóa ứng dụng trong config.env.")
    if config["MINIO_ROOT_USER"] == config["S3_ACCESS_KEY"]:
        fail("MinIO cần hai tài khoản riêng cho quản trị và ứng dụng.")
    for k in SMTP:
        if not config.get(k):
            fail(f"Thiếu {k} để gửi email xác thực.")
    if config.get("CARRIER_MODE", "disabled") not in ("disabled", "live"):
        fail("CARRIER_MODE phải là disabled hoặc live.")

    def emit(name, settings):
        data = "".join(f"{k}={encoded(v)}\n" for k, v in settings.items())
        publish(etc / (name + ".env"), data, gid, 0o600)

    # Persist all generated values before publishing any dependent file.
    publish(state_path, json.dumps(state, sort_keys=True) + "\n", gid, 0o600)
    public = f"https://{domains[1]}"
    shared = {
        **{k: config[k] for k in APP_KEYS + SMTP + CARRIER if config.get(k)},
        **{k: config[k] for k in ("REDIS_PASSWORD", "S3_ACCESS_KEY", "S3_SECRET_KEY")},
        "NODE_ENV": "production", "LISTEN_HOST": "127.0.0.1",
        "REDIS_HOST": "127.0.0.1", "REDIS_PORT": "6379", "S3_ENDPOINT": "http://127.0.0.1:9000",
        "S3_REGION": "us-east-1", "S3_BUCKET": "shipde", "S3_FORCE_PATH_STYLE": "true",
        "CARRIER_MODE": config.get("CARRIER_MODE") or "disabled", "DB_STATEMENT_TIMEOUT_MS": "0",
        "DB_IDLE_IN_TRANSACTION_TIMEOUT_MS": "0", "NOTIFICATION_EMAIL_PROVIDER_MODE": "smtp",
    }
    for name, key in DB.items():
        direct = name == "migrate"
        suffix = "5432/shipde" if direct else "6432/shipde?pgbouncer=true&connection_limit=10&pool_timeout=10"
        env = {} if direct else {
            **old["common"], **old[name], **shared,
        }
        for installer_key in DB.values():
            env.pop(installer_key, None)
        env["DATABASE_URL"] = f"postgresql://shipde_{name}:{quote(state[key], safe='')}@127.0.0.1:{suffix}"
        if name == "api":
            env.update(FRONTEND_URL=f"https://{domains[0]}", TRUST_PROXY_HOPS="1", VERIFICATION_DELIVERY_PROVIDER="smtp")
        emit(name, env)
    emit("web", {"NEXT_PUBLIC_API_URL": public, "API_BASE_URL": "http://127.0.0.1:3001",
                 "AUTH_TOKEN_SECRET": state["AUTH_TOKEN_SECRET"]})
    emit("edge", {"WEB_HOST": domains[0], "API_HOST": domains[1], "EDGE_PORT": "8080",
                  "API_UPSTREAM": "127.0.0.1:3001", "WEB_UPSTREAM": "127.0.0.1:3000",
                  "STATIC_ROOT": "/opt/shipde/current/edge-assets"})
    emit("minio", {k: state[k] for k in ("MINIO_ROOT_USER", "MINIO_ROOT_PASSWORD")})
    emit("host", {k: config.get(k, "") for k in (
        "ADMIN_IFACE", "ORIGIN_CERT_PATH", "ORIGIN_KEY_PATH", "AOP_CA_PATH",
        "ALERT_WEBHOOK_URL", "GIT_REMOTE")})
    legacy.unlink(missing_ok=True)


def public_build_url(etc):
    url = "https://" + read_values(etc / "edge.env").get("API_HOST", "")
    if not re.fullmatch(r"https://[a-z0-9.-]+", url):
        fail("Kiểm tra địa chỉ API trong edge.env.")
    return url


def check_signing_keys(etc):
    keys = {read_values(etc / f"{name}.env").get("AUTH_TOKEN_SECRET", "")
            for name in ("web", "api", "worker")}
    if len(keys) != 1 or len(next(iter(keys))) < 32:
        fail("Kiểm tra khóa ký dùng chung của API, worker và web.")


if __name__ == "__main__":
    etc_dir = Path(sys.argv[1])
    if sys.argv[2:] == ["--public-build-url"]:
        print(public_build_url(etc_dir))
    elif sys.argv[2:] == ["--check-signing-keys"]:
        check_signing_keys(etc_dir)
    else:
        render(etc_dir)
