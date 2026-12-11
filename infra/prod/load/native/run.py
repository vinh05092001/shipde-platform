"""Coordinator-only ShipDe native Windows topology proof."""

import argparse
import base64
import hashlib
import hmac
import http.client
import json
import os
from pathlib import Path, PureWindowsPath
import re
import secrets
import shutil
import signal
import socket
import stat
import sys
from threading import Timer
import time
from urllib.parse import quote
from uuid import uuid4

import windows
import pool


HERE = Path(__file__).resolve().parent
LOOPBACK = "127.0.0.1"
CADDY_COMMIT = "31bfa053ae56b0a8377b17d885acec94b4e64043"
CADDY_BLOB = "d83146aa7ea026c259557c702c09ce3c11233b77"
FIXTURE_MERGE = "c61d3a13a75b4b3fc770e8a3fb9822fcd3289d51"
PORT_NAMES = ("edge", "api_a", "api_b", "web_a", "web_b", "pg", "redis", "s3", "console")
TOOLS = {
    "git": "git.exe", "bun": "bun.exe", "node": "node.exe", "caddy": "caddy.exe",
    "k6": "k6.exe", "initdb": "initdb.exe", "postgres": "postgres.exe", "psql": "psql.exe",
    "redis": "redis-server.exe", "redis_cli": "redis-cli.exe", "minio": "minio.exe", "mc": "mc.exe",
}
ENV_FILES = (
    ".env", ".env.local", ".env.production", ".env.production.local",
    "apps/.env", "apps/api/.env", "apps/api/dist/.env", "prisma/.env",
    "apps/web/.env", "apps/web/.env.local", "apps/web/.env.production",
    "apps/web/.env.production.local",
)
WEB_MARKER = "Khôi Phục Mật Khẩu"
HEALTH_CHECKS = ("database", "redis", "storage", "rbac")
CACHE_OVERRIDES = ("CDN-Cache-Control", "Cloudflare-CDN-Cache-Control", "Surrogate-Control")
UPSTREAM_HEADER = "X-Proof-Upstream"


class Refusal(Exception):
    """Only fixed diagnostic text and explicitly validated identifiers may be reported."""


def demand(condition, message):
    if not condition:
        raise Refusal(message)


def emit(event, **details):
    print(json.dumps({"event": event, **details}, ensure_ascii=True), flush=True)


def unique_keys(pairs):
    result = {}
    for name, value in pairs:
        demand(name not in result, "Duplicate JSON field")
        result[name] = value
    return result


def valid_paths(value, label):
    demand(isinstance(value, str) and len(value) <= 240, f"Invalid {label} path")
    path = PureWindowsPath(value)
    demand(
        re.fullmatch(r"[A-Za-z]:", path.drive) and path.is_absolute()
        and not re.search(r'[\x00-\x1f"<>|?*]', value) and ":" not in value[2:]
        and not any(part == ".." or part.endswith((".", " ")) or PureWindowsPath(part).is_reserved()
                    for part in path.parts[1:]),
        f"{label} must be an absolute local Windows path",
    )
    return Path(value)


def plain_path(path, label, directory=False, missing=False):
    """Reject symlinks, junctions, mount points, and non-fixed drives at the boundary."""
    demand(windows.drive_is_fixed(path.anchor), f"{label} must be on a fixed drive")
    for part in [*reversed(path.parents), path]:
        try:
            info = part.lstat()
        except FileNotFoundError:
            if missing and part == path:
                return path
            raise Refusal(f"{label} path is missing") from None
        demand(not info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT,
               f"{label} path contains a reparse point")
        is_directory = directory or part != path
        demand((stat.S_ISDIR if is_directory else stat.S_ISREG)(info.st_mode),
               f"{label} path has the wrong type")
    return path.resolve(strict=True)


def plain_tree(root):
    for entry in root.iterdir():
        info = entry.lstat()
        demand(not info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT,
               "Scratch tree contains a reparse point")
        if stat.S_ISDIR(info.st_mode):
            plain_tree(entry)
        else:
            demand(stat.S_ISREG(info.st_mode), "Scratch tree contains a non-file entry")


def bounded_file(path, limit):
    with path.open("rb") as stream:
        data = stream.read(limit + 1)
    demand(len(data) <= limit, "Input exceeds its size limit")
    return data


def entry_exists(path):
    try:
        path.lstat()
    except FileNotFoundError:
        return False
    return True


def git_blob(data):
    return hashlib.sha1(f"blob {len(data)}\0".encode() + data).hexdigest()


def produced_path(root, relative, directory=False):
    # Bun workspace dependencies can be links. Inspect each target before traversing it.
    path = root / relative
    for _ in range(40):
        parts = path.relative_to(root).parts
        current = root
        for index, part in enumerate(parts):
            current /= part
            info = current.lstat()
            if info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                raw = os.readlink(current).removeprefix("\\\\?\\")
                target = Path(raw)
                demand(target.is_absolute() or (not target.drive and not target.root),
                       "Built asset has a drive-relative link")
                target = valid_paths(os.path.abspath(current.parent / target), "Built asset link")
                demand(target.is_relative_to(root), "Built asset link leaves its workspace")
                path = target.joinpath(*parts[index + 1:])
                break
        else:
            return plain_path(current, "Built asset", directory=directory)
    raise Refusal("Built asset link chain did not resolve")


def installed_file(root, *locations):
    for location in locations:
        try:
            return produced_path(root, location)
        except FileNotFoundError:
            continue
    raise Refusal("Required installed build dependency is missing")


def validate_manifest(filename):
    manifest = plain_path(valid_paths(filename, "Manifest"), "Manifest")
    cfg = json.loads(bounded_file(manifest, 16 * 1024), object_pairs_hook=unique_keys)
    fields = {"run_id", "scratch_parent", "asset_root", "asset_commit", "caddyfile",
              "ports", "tools", "profile", "p95_ms", "borrow_pg", "pool_proof"}
    demand(isinstance(cfg, dict) and fields - {"borrow_pg", "pool_proof"} <= cfg.keys() <= fields,
           "Unexpected or missing manifest fields")
    demand(isinstance(cfg["run_id"], str) and re.fullmatch(r"[a-z][a-z0-9]{7,23}", cfg["run_id"]),
           "Run ID must be 8 to 24 lowercase alphanumeric characters starting with a letter")
    demand(isinstance(cfg["asset_commit"], str) and re.fullmatch("[0-9a-f]{40}", cfg["asset_commit"]),
           "Asset commit must be a full lowercase git SHA")
    demand(cfg["profile"] in ("smoke", "stress"), "Profile must be smoke or stress")
    demand(type(cfg["p95_ms"]) is int and 1 <= cfg["p95_ms"] <= 2000,
           "p95_ms must be an integer from 1 through 2000")

    enabled = cfg.get("pool_proof", False)
    demand(type(enabled) is bool and (not enabled or "borrow_pg" not in cfg),
           "Pool proof requires an owned scratch PostgreSQL cluster")
    ports = cfg["ports"]
    names = set(PORT_NAMES) | ({"worker"} if enabled else set())
    demand(isinstance(ports, dict) and ports.keys() == names
           and all(type(port) is int and 1024 <= port <= 65535 for port in ports.values())
           and len(set(ports.values())) == len(names),
           "Supply distinct named TCP ports from 1024 through 65535")
    borrow = cfg.get("borrow_pg")
    demand((borrow is not None) == (ports["pg"] == 56453) and
           all(port != 56453 for name, port in ports.items() if name != "pg"),
           "Port 56453 is reserved for explicitly borrowed PostgreSQL")
    if borrow is not None:
        demand(isinstance(borrow, dict) and borrow.keys() == {"pid", "data_dir"}
               and type(borrow["pid"]) is int and 1 <= borrow["pid"] <= 0xffffffff,
               "Borrowed PostgreSQL requires its exact PID and data directory")
        borrow["data_dir"] = plain_path(valid_paths(borrow["data_dir"], "Borrowed PG data"),
                                        "Borrowed PG data", directory=True)

    scratch = plain_path(valid_paths(cfg["scratch_parent"], "Scratch parent"),
                         "Scratch parent", directory=True)
    assets = plain_path(valid_paths(cfg["asset_root"], "Asset root"), "Asset root", directory=True)
    worktree = HERE.parents[3]
    demand(scratch != Path(scratch.anchor) and assets != Path(assets.anchor)
           and not scratch.is_relative_to(worktree) and not assets.is_relative_to(worktree)
           and not scratch.is_relative_to(assets),
           "Use a dedicated scratch parent and an existing built workspace outside this worktree")
    run_dir = scratch / f"shipde-lb-{cfg['run_id']}"
    demand(not entry_exists(run_dir) and not assets.is_relative_to(run_dir),
           "Run directory must be new and disjoint from the built workspace")
    cfg.update(scratch_parent=scratch, asset_root=assets, run_dir=run_dir,
               database=f"shipde_lb_{cfg['run_id']}")
    if borrow is not None:
        demand(not borrow["data_dir"].is_relative_to(run_dir), "Borrowed PG overlaps the new run")

    caddyfile = plain_path(valid_paths(cfg["caddyfile"], "Caddyfile"), "Caddyfile")
    cfg["caddy_source"] = bounded_file(caddyfile, 16 * 1024).replace(b"\r\n", b"\n")
    demand(git_blob(cfg["caddy_source"]) == CADDY_BLOB, "Caddyfile differs from the #1224 blob")

    tools = cfg["tools"]
    required = set(TOOLS) - ({"initdb"} if borrow is not None else set())
    demand(isinstance(tools, dict) and required == tools.keys(), "Unexpected or missing tool paths")
    for name in tools:
        path = plain_path(valid_paths(tools[name], TOOLS[name]), TOOLS[name])
        demand(path.name.lower() == TOOLS[name], f"Expected executable {TOOLS[name]}")
        tools[name] = path
    for relative in ("apps/api/dist", "apps/web", "prisma"):
        plain_path(assets / relative, "Build workspace", directory=True)
    for relative in ENV_FILES:
        demand(not entry_exists(assets / relative), "Remove dotenv files from the built workspace")
    cfg["api_entry"] = produced_path(assets, "apps/api/dist/main.js")
    if enabled:
        cfg["worker_entry"] = produced_path(assets, "apps/worker/dist/main.js")
        for app in ("api", "worker"):
            produced_path(assets, f"apps/{app}/dist/prisma/prisma.service.js")
        for relative in ("apps/worker/.env", "apps/worker/dist/.env"):
            demand(not entry_exists(assets / relative), "Remove dotenv files from the built workspace")
    cfg["web_root"] = plain_path(assets / "apps/web", "Web workspace", directory=True)
    next_cli = "node_modules/next/dist/bin/next"
    cfg["next_entry"] = installed_file(assets, f"apps/web/{next_cli}", next_cli)
    cfg["schema"] = produced_path(assets, "prisma/schema.prisma")
    plain_tree(plain_path(assets / "prisma" / "migrations", "Migrations", directory=True))
    cfg["prisma"] = produced_path(assets, "node_modules/prisma/build/index.js")
    engine = "@prisma/engines/schema-engine-windows.exe"
    bun_engines = sorted((assets / "node_modules" / ".bun").glob("@prisma+engines@*"))
    cfg["prisma_engine"] = installed_file(
        assets,
        f"node_modules/{engine}",
        f"node_modules/prisma/node_modules/{engine}",
        *(str(package.relative_to(assets) / "node_modules" / engine) for package in bun_engines),
    )
    build = plain_path(cfg["web_root"] / ".next", "Next build", directory=True)
    plain_tree(build)
    cfg["static"] = plain_path(build / "static", "Next static assets", directory=True)
    cfg["build_id"] = bounded_file(build / "BUILD_ID", 128).decode("ascii").strip()
    demand(re.fullmatch("[A-Za-z0-9_-]{1,100}", cfg["build_id"]), "Unexpected Next BUILD_ID format")
    return cfg


def address(port):
    return f"{LOOPBACK}:{port}"


def patch_caddy(config, ports):
    demand(set(config.get("apps", {})) == {"http"} and config.get("admin") == {
        "disabled": True, "config": {"persist": False},
    }, "Caddy app or admin configuration differs")
    servers = config["apps"]["http"]["servers"]
    demand(len(servers) == 1, "Expected one Caddy server")
    server = next(iter(servers.values()))
    demand(server.get("listen") == [address(ports["edge"])] and
           server.get("automatic_https", {}).get("disable") is True,
           "Caddy must have one loopback listener with automatic HTTPS disabled")
    api = [address(ports[key]) for key in ("api_a", "api_b")]
    web = [address(ports[key]) for key in ("web_a", "web_b")]
    observed = []

    def visit(node):
        if isinstance(node, list):
            for element in node:
                visit(element)
        elif isinstance(node, dict):
            if node.get("handler") == "reverse_proxy":
                targets = [upstream.get("dial") for upstream in node["upstreams"]]
                demand(targets in (api, web) and "transport" not in node
                       and "dynamic_upstreams" not in node, "Unexpected Caddy upstream")
                response = node["headers"]["response"]
                demand(response["set"] == {"Cache-Control": ["no-store"]}
                       and {name.lower() for name in response["delete"]}
                       == {name.lower() for name in CACHE_OVERRIDES},
                       "Caddy private cache policy differs")
                active = node.get("health_checks", {}).get("active")
                if targets == api:
                    demand(active is not None and active.get("uri") == "/health/ready"
                           and active.get("expect_status") == 200
                           and active.get("interval") == 2_000_000_000
                           and active.get("timeout") == 1_000_000_000, "API health policy differs")
                    observed.append("api")
                else:
                    demand(active is None, "Unexpected web health checker")
                    observed.append("web")
                response["set"][UPSTREAM_HEADER] = ["{http.reverse_proxy.upstream.hostport}"]
            for child in node.values():
                visit(child)

    visit(server)
    demand(sorted(observed) == ["api", "web", "web"], "Expected API, web and admin bridge proxies")
    return config


def get(port, path, host=None, token=None):
    connection = http.client.HTTPConnection(LOOPBACK, port, timeout=1)
    headers = {"Accept-Encoding": "identity", "Connection": "close"}
    if host:
        headers["Host"] = host
    if token:
        headers["Authorization"] = f"Bearer {token}"
    started = time.monotonic()
    watchdog = None
    try:
        connection.connect()
        peer = connection.sock

        def interrupt():
            try:
                peer.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass

        watchdog = Timer(max(0, 1 - (time.monotonic() - started)), interrupt)
        watchdog.daemon = True
        watchdog.start()
        connection.request("GET", path, headers=headers)
        response = connection.getresponse()
        body = response.read(1024 * 1024 + 1)
        demand(len(body) <= 1024 * 1024, "Response exceeds the proof limit")
        duration = (time.monotonic() - started) * 1000
        if duration >= 1000:
            return 0, {}, b"", duration
        return response.status, response.headers, body, duration
    except (OSError, http.client.HTTPException):
        return 0, {}, b"", (time.monotonic() - started) * 1000
    finally:
        if watchdog:
            watchdog.cancel()
        connection.close()


def object_body(body):
    try:
        value = json.loads(body)
    except (ValueError, UnicodeError):
        return {}
    return value if isinstance(value, dict) else {}


def readiness(status, body, service="api"):
    payload = object_body(body)
    checks = payload.get("checks")
    checks = checks if isinstance(checks, dict) else {}
    dependencies = {
        name: checks[name] if checks.get(name) in ("up", "down") else "unknown"
        for name in (HEALTH_CHECKS if service == "api" else ("database", "redis", "storage"))
    }
    healthy = status == 200 and payload.get("service") == service and payload.get("status") == "ok"
    return healthy and all(value == "up" for value in dependencies.values()), dependencies


def private(headers):
    cache = headers.get_all("Cache-Control", []) if hasattr(headers, "get_all") else []
    return cache == ["no-store"] and not any(name in headers for name in CACHE_OVERRIDES)


def orders_match(body, order_id, code):
    rows = object_body(body).get("data")
    return (isinstance(rows, list) and len(rows) == 1 and isinstance(rows[0], dict)
            and rows[0].get("id") == order_id and rows[0].get("source_order_code") == code)


def web_matches(body):
    return WEB_MARKER.encode() in body and b"/_next/static/" in body


def authored_token(key, merchant, user, session, now):
    def b64(data):
        return base64.urlsafe_b64encode(data).rstrip(b"=")

    claims = {"mid": merchant, "sub": user, "sid": session, "role": "OWNER", "st": "ACTIVE",
              "iat": now, "exp": now + 1800, "jti": str(uuid4())}
    unsigned = b"v1." + b64(json.dumps(claims, separators=(",", ":")).encode())
    return (unsigned + b"." + b64(hmac.digest(key.encode(), unsigned, "sha256"))).decode("ascii")


def wait_until(check, seconds, interval=0.25):
    deadline = time.monotonic() + seconds
    while True:
        if check():
            return True
        if time.monotonic() >= deadline:
            return False
        time.sleep(interval)


class Proof:
    def __init__(self, cfg):
        self.cfg = cfg
        self.root = cfg["run_dir"]
        self.p = cfg["ports"]
        self.children = {}
        self.stage = "preflight"
        self.order_id = str(uuid4())
        self.order_code = f"LB-{cfg['run_id']}"
        self.created = False
        self.pool = None
        self.marker = secrets.token_hex(24)

    def environment(self, exe, additions):
        system = Path(os.environ["SystemRoot"])
        return {
            "SystemRoot": str(system), "WINDIR": str(system),
            "PATH": os.pathsep.join(map(str, [exe.parent, system / "System32", system])),
            "TEMP": str(self.root), "TMP": str(self.root),
            "HOME": str(self.root), "USERPROFILE": str(self.root),
            "APPDATA": str(self.root), "LOCALAPPDATA": str(self.root),
            "NO_PROXY": "*", **additions,
        }

    def start(self, name, tool, args, env=None, cwd=None, stdin=None):
        self.stage = name
        exe = self.cfg["tools"][tool]
        demand(name not in self.children, "Process label is already owned")
        child = windows.Child(exe, args, cwd or self.root, self.environment(exe, env or {}), stdin)
        self.children[name] = child
        emit("spawned", component=name, pid=child.pid)
        return child

    def stop(self, name):
        child = self.children.pop(name)
        code = child.stop()
        diagnostic = {}
        if name == "worker" and child.stderr.count:
            markers = (
                (b"App requested an unapproved listener", "listener_guard"),
                (b"EADDRINUSE", "address_in_use"),
                (b"Pool probe requires the owned synthetic fixture", "pool_guard"),
                (b"Cannot find module", "missing_module"),
                (b"Cannot find package", "missing_package"),
                (b"Fatal configuration error on startup", "invalid_config"),
                (b"Unhandled exception during Worker bootstrap", "worker_bootstrap"),
            )
            diagnostic["stderr_marker"] = next(
                (label for marker, label in markers if marker in child.stderr.prefix), "unclassified")
        emit("stopped", component=name, pid=child.pid, exit_code=code,
             stdout_bytes=child.stdout.count, stderr_bytes=child.stderr.count, **diagnostic)

    def command(self, name, tool, args, env=None, cwd=None, timeout=30, allowed=(0,)):
        child = self.start(name, tool, args, env, cwd)
        try:
            code = child.wait(timeout)
            stdout = bytes(child.stdout.prefix)
        finally:
            self.stop(name)
        demand(code in allowed, f"{name} exited unsuccessfully")
        demand(len(stdout) == child.stdout.count, f"{name} output exceeded the capture limit")
        return stdout, code

    def owns(self, name, *port_names, rows=None):
        child = self.children[name]
        demand(child.poll() is None, f"{name} exited before its listener check")
        rows = windows.listeners() if rows is None else rows
        ports = {self.p[key] for key in port_names}
        relevant = [row for row in rows if row[1] in ports or row[2] == child.pid]
        required = {(LOOPBACK, port, child.pid) for port in ports}
        allowed = required
        if name == "minio":
            # Native MinIO also opens IPv6 loopback on its configured service port.
            allowed = required | {("::1", self.p["s3"], child.pid)}
        if not relevant:
            return False
        if set(relevant).issubset(allowed):
            return required.issubset(relevant)
        emit("listener_mismatch", component=name,
             owned_addrs=[(addr, port) for addr, port, pid in relevant if pid == child.pid],
             foreign_expected_port=any(pid != child.pid for _, _, pid in relevant))
        raise Refusal(f"{name} has an unexpected listener address, port or owner")

    def listener(self, name, *ports):
        demand(wait_until(lambda: self.owns(name, *ports), 30), f"{name} listener did not appear")

    def absent(self, *keys):
        return not any(port in {self.p[key] for key in keys} for _, port, _ in windows.listeners())

    def borrowed_pg(self):
        borrow = self.cfg["borrow_pg"]
        rows = [(host, port, pid) for host, port, pid in windows.listeners() if port == 56453]
        demand(rows == [(LOOPBACK, 56453, borrow["pid"])], "Borrowed PG listener does not match")
        exe = Path(windows.image_name(borrow["pid"]))
        demand(exe == self.cfg["tools"]["postgres"], "Borrowed PG image does not match")
        pidfile = plain_path(borrow["data_dir"] / "postmaster.pid", "Borrowed PG postmaster file")
        lines = bounded_file(pidfile, 8 * 1024).decode("utf-8").splitlines()
        demand(len(lines) >= 6 and lines[0] == str(borrow["pid"])
               and valid_paths(lines[1], "Borrowed PG metadata") == borrow["data_dir"] and lines[3] == "56453"
               and lines[5] == LOOPBACK, "Borrowed PG postmaster file does not match")

    def preflight(self):
        borrowed = self.cfg.get("borrow_pg") is not None
        keys = [name for name in self.p if name != "pg" or not borrowed]
        demand(self.absent(*keys), "At least one owned port already has a listener")
        for key in keys:
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
                probe.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
                probe.bind((LOOPBACK, self.p[key]))
        if borrowed:
            self.borrowed_pg()
            emit("borrowed_pg", pid=self.cfg["borrow_pg"]["pid"], listener=address(56453))

    def write(self, name, data):
        with (self.root / name).open("xb") as stream:
            stream.write(data.encode() if isinstance(data, str) else data)
        return self.root / name

    def git_preflight(self):
        env = {"GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull,
               "GIT_OPTIONAL_LOCKS": "0", "GIT_TERMINAL_PROMPT": "0", "GIT_NO_LAZY_FETCH": "1"}
        cwd = self.cfg["asset_root"]
        stdout, _ = self.command("asset-head", "git", ["rev-parse", "--verify", "HEAD"], env, cwd)
        demand(stdout.strip() == self.cfg["asset_commit"].encode(), "Selected asset SHA differs")
        stdout, _ = self.command("asset-root", "git", ["rev-parse", "--show-toplevel"], env, cwd)
        demand(valid_paths(stdout.decode("utf-8").strip(), "Git root") == cwd,
               "Selected asset root must be a checkout root")
        self.command("asset-clean", "git", [
            "-c", "core.fsmonitor=false", "diff", "--exit-code", "--quiet",
            "--no-ext-diff", "--no-textconv", "HEAD", "--",
        ], env, cwd)
        with self.cfg["api_entry"].open("rb") as stream:
            emit("asset_verified", asset_commit=self.cfg["asset_commit"], build_id=self.cfg["build_id"],
                 api_entry_sha256=hashlib.file_digest(stream, "sha256").hexdigest())
        if self.cfg.get("pool_proof"):
            with self.cfg["worker_entry"].open("rb") as stream:
                emit("worker_asset", sha256=hashlib.file_digest(stream, "sha256").hexdigest())

    def sql(self, name, database, statement=None, file=None, timeout=30):
        if self.cfg.get("borrow_pg"):
            self.borrowed_pg()
        else:
            demand(self.owns("postgres", "pg"), "PostgreSQL ownership check failed")
        args = ["-X", "-w", "-A", "-t", "-q", "-v", "ON_ERROR_STOP=1"]
        args.extend(["-f", file] if file else ["-c", statement])
        return self.command(name, "psql", args, {**self.pg_env, "PGDATABASE": database},
                            timeout=timeout)[0].strip()

    def prepare_pg(self):
        self.stage = "postgres-preparation"
        db = self.cfg["database"]
        borrowed = self.cfg.get("borrow_pg") is not None
        if borrowed:
            user = os.environ.get("SHIPDE_LB_PG_USER", "")
            password = os.environ.get("SHIPDE_LB_PG_PASSWORD", "")
            demand(re.fullmatch(r"shipde_lb_[a-z0-9_]{1,48}", user) and 1 <= len(password) <= 1024,
                   "Borrowed PG requires a dedicated role and password in the coordinator environment")
        else:
            user, password = "shipde_lb", secrets.token_hex(32)
            password_file = self.write("pg-init-password", password + "\n")
            try:
                self.command("initdb", "initdb", [
                    "-D", self.root / "pgdata", "--encoding=UTF8", "--locale=C",
                    "--auth=scram-sha-256", "--username=shipde_lb", "--pwfile", password_file,
                ], timeout=120)
            finally:
                password_file.unlink()
            self.start("postgres", "postgres", [
                "-D", self.root / "pgdata", "-h", LOOPBACK, "-p", self.p["pg"],
            ])
            self.listener("postgres", "pg")
        self.pg_env = {"PGHOST": LOOPBACK, "PGPORT": str(self.p["pg"]), "PGUSER": user,
                       "PGPASSWORD": password, "PGSSLMODE": "disable", "PGCONNECT_TIMEOUT": "2",
                       "PGCLIENTENCODING": "UTF8"}
        self.database_url = (f"postgresql://{quote(user, safe='')}:{quote(password, safe='')}"
                             f"@{address(self.p['pg'])}/{db}?schema=public&sslmode=disable")
        if not borrowed:
            def accepts_sql():
                demand(self.owns("postgres", "pg"), "PostgreSQL listener disappeared during startup")
                out, code = self.command(
                    "postgres-ready", "psql", ["-X", "-w", "-A", "-t", "-q", "-c", "SELECT 1"],
                    {**self.pg_env, "PGDATABASE": "postgres"}, timeout=3, allowed=(0, 2),
                )
                return code == 0 and out.strip() == b"1"

            demand(wait_until(accepts_sql, 15), "PostgreSQL did not accept authenticated SQL")
            self.sql("create-database", "postgres", f'CREATE DATABASE "{db}" TEMPLATE template0')
        identity = self.sql("verify-empty-database", db, """
            SELECT current_database() || '|' || current_user || '|' ||
              host(inet_server_addr()) || '|' || inet_server_port() || '|' ||
              (SELECT count(*) FROM pg_namespace
                WHERE nspname NOT IN ('public','information_schema','pg_catalog')
                AND nspname NOT LIKE 'pg_%') || '|' ||
              (SELECT count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace)
              || '|' || (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace)
              || '|' || (pg_is_in_recovery()::int)
              || '|' || (SELECT (db.datdba = r.oid)::int
                          FROM pg_database db CROSS JOIN pg_roles r
                          WHERE db.datname = current_database() AND r.rolname = current_user)
              || '|' || (SELECT rolsuper::int FROM pg_roles WHERE rolname = current_user);
        """)
        expected = f"{db}|{user}|{LOOPBACK}|{self.p['pg']}|0|0|0|0|1|{int(not borrowed)}"
        demand(identity == expected.encode(),
               "Expected the named empty synthetic database on the selected loopback instance")
        if borrowed:
            self.borrowed_pg()
        migration, _ = self.command("migrate", "bun", self.bun() + [
            self.cfg["prisma"], "migrate", "deploy", "--schema", self.cfg["schema"],
        ], {"DATABASE_URL": self.database_url, "CHECKPOINT_DISABLE": "1",
            "PRISMA_HIDE_UPDATE_MESSAGE": "1", "PRISMA_SCHEMA_ENGINE_BINARY": str(self.cfg["prisma_engine"])},
            self.cfg["asset_root"], timeout=180)
        applied = self.sql("verify-migrations", db, """
            SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NOT NULL
              AND rolled_back_at IS NULL;
        """)
        demand(applied.isdigit() and int(applied) > 0 and bool(migration.strip()),
               "No completed PostgreSQL migrations were confirmed")
        emit("migrations_verified", count=int(applied))

    def seed(self, key):
        merchant, user, session = [str(uuid4()) for _ in range(3)]
        self.token = authored_token(key, merchant, user, session, int(time.time()))
        token_digest = hashlib.sha256(self.token.encode()).hexdigest()
        seed = self.write("seed.sql", f"""
            BEGIN;
            INSERT INTO merchants (id, name, code, updated_at)
              VALUES ('{merchant}', 'Loopback proof', '{merchant}', now());
            INSERT INTO users (id, merchant_id, full_name, password_hash, role, status, updated_at)
              VALUES ('{user}', '{merchant}', 'Synthetic reader', 'NO-LOGIN', 'OWNER', 'active', now());
            INSERT INTO device_sessions (id, user_id, merchant_id, device_id, session_token_hash, expires_at)
              VALUES ('{session}', '{user}', '{merchant}', '{session}', '{token_digest}', now() + interval '30 minutes');
            INSERT INTO orders (id, merchant_id, source_type, order_code, created_at, recipient_name,
                                recipient_phone, recipient_province, recipient_address, fee_payer)
              VALUES ('{self.order_id}', '{merchant}', 'manual', '{self.order_code}', now(),
                      'Synthetic recipient', '0000000000', 'Synthetic', 'Synthetic', 'SHOP');
            COMMIT;
        """)
        try:
            self.sql("seed-synthetic-db", self.cfg["database"], file=seed)
        finally:
            seed.unlink()

    def bun(self):
        return ["--no-env-file"]

    def dependencies(self):
        redis_password = secrets.token_hex(32)
        self.write("redis.conf", f"""
bind {LOOPBACK}
protected-mode yes
port {self.p['redis']}
requirepass {redis_password}
save ""
appendonly no
""")
        self.start("redis", "redis", ["redis.conf"], cwd=self.root)
        self.listener("redis", "redis")
        pong, _ = self.command("redis-ping", "redis_cli",
                               ["-h", LOOPBACK, "-p", self.p["redis"], "--raw", "PING"],
                               {"REDISCLI_AUTH": redis_password})
        demand(pong.strip() == b"PONG", "Native Redis PING failed")
        emit("ready", component="redis", pong=True)

        s3_user, s3_password = "shipde" + secrets.token_hex(8), secrets.token_hex(32)
        s3_dir = self.root / "minio-data"
        s3_dir.mkdir()
        self.start("minio", "minio", ["server", s3_dir, "--address", address(self.p["s3"]),
                                      "--console-address", address(self.p["console"])],
                   {"MINIO_ROOT_USER": s3_user, "MINIO_ROOT_PASSWORD": s3_password,
                    "MINIO_UPDATE": "off", "MINIO_CALLHOME_ENABLE": "off"})
        self.listener("minio", "s3", "console")
        demand(wait_until(lambda: self.owns("minio", "s3", "console")
                          and get(self.p["s3"], "/minio/health/ready")[0] == 200, 30),
               "MinIO readiness failed")
        endpoint = f"http://{address(self.p['s3'])}"
        bucket = f"shipde-lb-{self.cfg['run_id']}"
        self.command("minio-bucket", "mc",
                     ["--config-dir", self.root / "mc", "--no-color", "mb", f"proof/{bucket}"],
                     {"MC_HOST_proof": f"http://{s3_user}:{s3_password}@{address(self.p['s3'])}",
                      "MC_DISABLE_PAGER": "1", "MC_UPDATE": "off"})
        emit("ready", component="minio", bucket_created=True)
        return {
            "REDIS_HOST": LOOPBACK, "REDIS_PORT": str(self.p["redis"]), "REDIS_PASSWORD": redis_password,
            "S3_ENDPOINT": endpoint, "S3_REGION": "us-east-1", "S3_ACCESS_KEY": s3_user,
            "S3_SECRET_KEY": s3_password, "S3_BUCKET": bucket, "S3_FORCE_PATH_STYLE": "true",
            "AWS_EC2_METADATA_DISABLED": "true",
        }

    def ready_app(self, name, pool_env=None):
        started = time.monotonic()
        service = "worker" if name == "worker" else "api"
        entry = self.cfg[f"{service}_entry"]
        port_key = "WORKER_HEALTH_PORT" if service == "worker" else "PORT"
        # The API production admission gate requires SMTP settings. This loopback-only fixture
        # starts no relay and exercises no verification sends. The worker keeps email disabled.
        verification = {
            "VERIFICATION_DELIVERY_PROVIDER": "smtp", "NOTIFICATION_EMAIL_PROVIDER_MODE": "smtp",
            "SMTP_HOST": LOOPBACK, "SMTP_PORT": "1", "SMTP_SECURE": "starttls",
            "SMTP_USER": "loopback-fixture", "SMTP_PASS": secrets.token_hex(16),
            "SMTP_FROM": "ShipDe Fixture <sender@example.invalid>", "SMTP_TIMEOUT_MS": "1000",
        } if service == "api" else {}
        self.start(name, "bun", self.bun() + ["--preload", self.api_wrapper, entry],
                   {**self.api_env, **verification, **(pool_env or {}), port_key: str(self.p[name]),
                    "SHIPDE_LB_PORT": str(self.p[name]), "SHIPDE_LB_APP_ENTRY": str(entry)},
                   self.cfg["asset_root"] / "apps" / service)
        self.listener(name, name)
        self.check_app(name, started)

    def check_app(self, name, started):
        service = "worker" if name == "worker" else "api"
        status, checks = 0, {}

        def probe():
            nonlocal status, checks
            demand(self.owns(name, name), f"{name} listener disappeared during readiness")
            status, _, body, _ = get(self.p[name], "/health/ready")
            ready, checks = readiness(status, body, service)
            return ready

        ready = wait_until(probe, 45)
        self.report_startup(name, status, started, checks=checks)
        demand(ready, f"{name} did not pass dependency readiness")
        demand(probe() and self.owns(name, name), f"{name} readiness or ownership changed")

    def ready_web(self, name, api, key):
        started = time.monotonic()
        port = self.p[name]
        self.start(name, "node", ["--require", self.preload, self.cfg["next_entry"],
                                  "start", "-H", LOOPBACK, "-p", port],
                   {"NODE_ENV": "production", "API_BASE_URL": f"http://{address(self.p[api])}",
                    "AUTH_TOKEN_SECRET": key, "NEXT_TELEMETRY_DISABLED": "1",
                    "SHIPDE_LB_PORT": str(port)}, self.cfg["web_root"])
        self.listener(name, name)
        status = 0

        def probe():
            nonlocal status
            demand(self.owns(name, name), "Web listener disappeared during readiness")
            status, _, body, _ = get(port, "/forgot-password")
            return status == 200 and web_matches(body)

        ready = wait_until(probe, 30)
        self.report_startup(name, status, started)
        demand(ready, f"{name} did not serve the expected Next page")

    def report_startup(self, name, status, started, **details):
        child = self.children[name]
        markers = {"api_a": b"API service started successfully", "api_b": b"API service started successfully",
                   "web_a": b"Ready in", "web_b": b"Ready in"}
        emit("startup", component=name, pid=child.pid, listener=address(self.p[name]),
             http_status=status, elapsed_ms=round((time.monotonic() - started) * 1000),
             stdout_bytes=child.stdout.count, stderr_bytes=child.stderr.count,
             stdout_startup_marker=markers[name] in child.stdout.prefix if name in markers else None,
             exit_code=child.poll(), **details)

    def edge(self):
        source = self.write("Caddyfile", self.cfg["caddy_source"])
        static_root = self.root / "static"
        shutil.copytree(self.cfg["static"], static_root / "next-static")
        caddy_env = {
            "EDGE_PORT": str(self.p["edge"]), "API_HOST": "api.test", "WEB_HOST": "console.test",
            "API_UPSTREAM": " ".join(address(self.p[name]) for name in ("api_a", "api_b")),
            "WEB_UPSTREAM": " ".join(address(self.p[name]) for name in ("web_a", "web_b")),
            "STATIC_ROOT": static_root.as_posix(), "CADDY_TELEMETRY": "off",
        }
        stdout, _ = self.command("caddy-adapt", "caddy",
                                 ["adapt", "--adapter", "caddyfile", "--config", source], caddy_env)
        adapted = patch_caddy(json.loads(stdout, object_pairs_hook=unique_keys), self.p)
        config = self.write("caddy.json", json.dumps(adapted))
        self.assert_app_owners(("api_a", "api_b", "web_a", "web_b"))
        started = time.monotonic()
        self.start("edge", "caddy", ["run", "--config", config], caddy_env)
        self.listener("edge", "edge")
        status, headers, _, _ = get(self.p["edge"], "/health/ready", "api.test")
        self.report_startup("edge", status, started)
        demand(status == 404 and private(headers) and UPSTREAM_HEADER not in headers,
               "Private readiness was not blocked by the edge")

    def assert_app_owners(self, names):
        rows = windows.listeners()
        for name in names:
            demand(self.owns(name, name, rows=rows), f"{name} failed listener ownership verification")

    @property
    def orders_path(self):
        return f"/api/v1/orders?page_size=1&source_order_code={self.order_code}"

    def distribution(self, phase, apis, webs=()):
        self.stage = phase
        self.assert_app_owners(("edge", *apis, *webs))
        counts = {name: 0 for name in (*apis, *webs)}
        routes = [(apis, "api.test", self.orders_path, self.token, 8 if len(apis) == 1 else 32)]
        if webs:
            routes.append((webs, "console.test", "/forgot-password", None, 32))
        errors = 0
        rejected = {}
        timings = []
        started = time.monotonic()
        for names, host, path, token, total in routes:
            upstreams = {address(self.p[name]): name for name in names}
            for _ in range(total):
                status, headers, body, elapsed = get(self.p["edge"], path, host, token)
                timings.append(elapsed)
                origins = headers.get_all(UPSTREAM_HEADER, []) if hasattr(headers, "get_all") else []
                body_ok = orders_match(body, self.order_id, self.order_code) if token else web_matches(body)
                if (status == 200 and private(headers) and body_ok
                        and len(origins) == 1 and origins[0] in upstreams):
                    counts[upstreams[origins[0]]] += 1
                else:
                    errors += 1
                    reason = (status, private(headers), body_ok,
                              any(origin in upstreams for origin in origins), len(origins))
                    rejected[reason] = rejected.get(reason, 0) + 1
        self.assert_app_owners(("edge", *apis, *webs))
        emit("distribution", phase=phase, counts=counts, total=len(timings), errors=errors,
             rejected=[{"status": status, "private": cached_safely, "body_ok": body_ok,
                        "known_origin": known_origin, "origin_headers": header_count, "count": count}
                       for (status, cached_safely, body_ok, known_origin, header_count), count in rejected.items()],
             p95_ms=round(sorted(timings)[(95 * len(timings) - 1) // 100], 2),
             requests_per_second=round(len(timings) / (time.monotonic() - started), 2))
        demand(errors == 0 and all(counts.values()), f"{phase} failed real replica distribution")

    def k6(self):
        self.stage = "native-k6"
        owners = ("edge", "api_a", "api_b", "web_a", "web_b")
        if self.pool:
            owners += ("worker",)
        self.assert_app_owners(owners)
        empty = self.write("k6.json", "{}")
        env = {
            "PROOF_PORT": str(self.p["edge"]), "PROFILE": self.cfg["profile"],
            "P95_MS": str(self.cfg["p95_ms"]), "ORDER_ID": self.order_id,
            "ORDER_CODE": self.order_code, "PROOF_BEARER": self.token,
            "API_PORTS": f"{self.p['api_a']},{self.p['api_b']}",
            "WEB_PORTS": f"{self.p['web_a']},{self.p['web_b']}",
        }
        _, code = self.command("native-k6", "k6", [
            "run", "--quiet", "--no-color", "--no-usage-report", "--config", empty,
            "--include-system-env-vars=true", HERE / "workload.js",
        ], env, timeout=45, allowed=(0, 99))
        path = plain_path(self.root / "k6-summary.json", "k6 summary")
        result = json.loads(bounded_file(path, 8 * 1024))
        keys = {"requests", "iterations", "p95_ms", "requests_per_second",
                "http_error_rate", "check_pass_rate"}
        demand(isinstance(result, dict) and result.keys() == keys
               and all(type(value) in (int, float) and 0 <= value < 1e9 for value in result.values()),
               "k6 returned an invalid metrics summary")
        counts = {"smoke": (4, 2), "stress": (64, 32)}[self.cfg["profile"]]
        emit("load", profile=self.cfg["profile"], exit_code=code, **result)
        demand(code == 0 and (result["requests"], result["iterations"]) == counts
               and result["http_error_rate"] == 0 and result["check_pass_rate"] == 1
               and result["p95_ms"] < self.cfg["p95_ms"], "Bounded native k6 load failed")
        self.assert_app_owners(owners)

    def execute(self):
        self.preflight()
        plain_path(self.root.parent, "Scratch parent", directory=True)
        self.root.mkdir()
        self.created = True
        self.write(".owner", self.marker)
        self.git_preflight()
        self.preload = self.write("loopback.cjs", bounded_file(HERE / "loopback.cjs", 16 * 1024))
        self.api_wrapper = self.write("api-entry.cjs", bounded_file(HERE / "api-entry.cjs", 16 * 1024))
        self.prepare_pg()
        signing_key = secrets.token_hex(32)
        self.seed(signing_key)
        self.api_env = {
            **self.dependencies(),
            "NODE_ENV": "production", "DATABASE_URL": self.database_url, "CARRIER_MODE": "disabled",
            "FRONTEND_URL": "http://console.test", "TRUST_PROXY_HOPS": "1",
            "AUTH_TOKEN_SECRET": signing_key, "MFA_ENCRYPTION_KEY": secrets.token_hex(32),
            "AUDIT_IDENTIFIER_HMAC_KEY": secrets.token_hex(32), "CARRIER_VAULT_KEY": secrets.token_hex(32),
            "LOG_LEVEL": "warn",
        }
        if self.cfg.get("pool_proof"):
            self.write("pool-probe.cjs", bounded_file(HERE / "pool-probe.cjs", 16 * 1024))
            self.pool = pool.Experiment(self, emit)
            self.pool.run()
        else:
            self.ready_app("api_a")
            self.ready_app("api_b")
        self.ready_web("web_a", "api_a", signing_key)
        self.ready_web("web_b", "api_b", signing_key)
        self.edge()
        if self.pool:
            self.k6()
            return
        self.distribution("all-replicas", ("api_a", "api_b"), ("web_a", "web_b"))
        self.stage = "api-a-failover"
        started = time.monotonic()
        self.stop("api_a")
        demand(wait_until(lambda: self.absent("api_a"), 8), "API A listener did not close")
        # The pinned Caddy probes every 2 s with a 1 s timeout.
        time.sleep(3.25)
        self.distribution("api-a-stopped", ("api_b",))
        emit("failover", elapsed_ms=round((time.monotonic() - started) * 1000))
        started = time.monotonic()
        self.ready_app("api_a")
        time.sleep(3.25)
        self.distribution("api-a-recovered", ("api_a", "api_b"))
        emit("recovery", elapsed_ms=round((time.monotonic() - started) * 1000))
        self.k6()

    def cleanup(self):
        failed = False
        # Caddy before apps, then MinIO, Redis and owned PG. A restarted API joins the app group.
        order = ["edge", "web_b", "web_a", "worker", "api_b", "api_a", "minio", "redis", "postgres"]
        transient = [name for name in reversed(self.children) if name not in order]
        for name in transient + [name for name in order if name in self.children]:
            if name == "postgres" and self.pool:
                try:
                    self.pool.drained()
                except Exception:
                    emit("cleanup_error", component="pool_backends")
                    failed = True
            try:
                self.stop(name)
            except Exception:
                emit("cleanup_error", component=name)
                failed = True
        if self.created:
            try:
                own_ports = [name for name in self.p if name != "pg" or not self.cfg.get("borrow_pg")]
                demand(wait_until(lambda: self.absent(*own_ports), 8), "Owned ports have not cleared")
                if self.cfg.get("borrow_pg"):
                    self.borrowed_pg()
                if not failed:
                    plain_path(self.root, "Owned run", directory=True)
                    demand(self.root.parent == self.cfg["scratch_parent"], "Run directory moved")
                    plain_tree(self.root)
                    demand(bounded_file(self.root / ".owner", 64) == self.marker.encode(),
                           "Scratch ownership marker differs")
                    shutil.rmtree(self.root)
                emit("cleanup", owned_ports_clear=True, removed=not failed,
                     borrowed_pg_preserved=bool(self.cfg.get("borrow_pg")))
            except Exception:
                emit("cleanup_error", component="scratch", removed=False)
                failed = True
        return not failed


class SafeArgumentParser(argparse.ArgumentParser):
    def error(self, _message):
        self.exit(2, "Invalid arguments. Use --help for the coordinator command.\n")


def main():
    parser = SafeArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--manifest", required=True)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="Validate local inputs only (default)")
    mode.add_argument("--execute", action="store_true", help="Coordinator starts isolated native services")
    args = parser.parse_args()
    proof = None
    passed = False
    try:
        demand(sys.platform == "win32" and sys.version_info >= (3, 12), "Use Windows Python 3.12+")
        cfg = validate_manifest(args.manifest)
        emit("plan", mode="execute" if args.execute else "dry-run", run_id=cfg["run_id"],
             scope="unverified local loopback topology", asset_commit=cfg["asset_commit"],
             build_id=cfg["build_id"], caddy_pr=1224, caddy_commit=CADDY_COMMIT, caddy_blob=CADDY_BLOB,
             fixture_pr=1229, fixture_merge=FIXTURE_MERGE, profile=cfg["profile"], ports=cfg["ports"],
             borrowed_pg=bool(cfg.get("borrow_pg")), pool_proof=cfg.get("pool_proof", False))
        if not args.execute:
            return 0
        proof = Proof(cfg)
        proof.execute()
        passed = True
    except (Refusal, pool.PoolError) as error:
        emit("failed", stage=proof.stage if proof else "manifest", reason=str(error))
    except KeyboardInterrupt:
        emit("failed", stage=proof.stage if proof else "manifest", reason="Interrupted")
    except Exception as error:
        # Parser/OS errors can contain paths, environment values or raw child output.
        emit("failed", stage=proof.stage if proof else "manifest", reason=type(error).__name__)
    finally:
        if proof:
            old_handler = signal.signal(signal.SIGINT, signal.SIG_IGN)
            try:
                passed = proof.cleanup() and passed
            finally:
                signal.signal(signal.SIGINT, old_handler)
    if proof:
        emit("result", run_id=proof.cfg["run_id"], passed=passed,
             evidence="actual-app loopback only" if passed else "actual-app loopback incomplete",
             **({} if proof.cfg.get("pool_proof") else {"seeded_order_id": proof.order_id}))
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
