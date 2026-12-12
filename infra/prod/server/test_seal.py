"""Test release path containment and preservation of tracked entry points without root."""
import io
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent / "lib"))
import seal
from seal import check_sources, check_tree


def rejects(check, *args):
    try:
        check(*args)
    except SystemExit:
        return
    raise AssertionError("Invalid build accepted")


def archive(contents):
    stream = io.BytesIO()
    with tarfile.open(fileobj=stream, mode="w") as tar:
        for name, data in contents.items():
            entry = tarfile.TarInfo(name)
            if data is None:
                entry.type = tarfile.DIRTYPE
                tar.addfile(entry)
            else:
                entry.size = len(data)
                tar.addfile(entry, io.BytesIO(data))
    stream.seek(0)
    return stream


def test_permissions(root):
    check = seal.check_permissions
    engine = root / "node_modules/prisma/engine"
    config = root / "packages/config/dist/index.js"
    for artifact in (engine, config):
        artifact.parent.mkdir(parents=True)
        artifact.write_bytes(b"built output")

    if hasattr(os, "listxattr") and os.name == "posix":
        owner = os.getuid()
        check(root, owner)
        rejects(check, root, owner + 1)
        for artifact in (engine, config):
            artifact.chmod(0o664)
            rejects(check, root, owner)
            artifact.chmod(0o644)
        engine.parent.chmod(0o777)
        rejects(check, root, owner)
        engine.parent.chmod(0o755)
        check(root, owner)
    else:
        # Windows cannot set Linux modes or ACLs. Exercise the walk with POSIX metadata.
        lstat = Path.lstat

        def permissions(path):
            mode = lstat(path).st_mode & ~0o022
            return SimpleNamespace(st_uid=1000 if path == writable_owner else 0,
                                   st_mode=mode | (0o020 if path == writable_group else 0))

        writable_owner = writable_group = None
        with patch.object(Path, "lstat", permissions), patch.object(os, "listxattr", return_value=[], create=True):
            check(root)
            for writable_owner in (engine, config):
                rejects(check, root)
            writable_owner = None
            for writable_group in (engine, config, engine.parent):
                rejects(check, root)


with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp).resolve() / "release"
    for name in ("apps/api/dist/main.js", "apps/worker/dist/main.js", "apps/web/.next/BUILD_ID",
                 "apps/web/.next/static/asset.js", "apps/web/.next/cache/item"):
        artifact = root / name
        artifact.parent.mkdir(parents=True, exist_ok=True)
        artifact.write_bytes(b"built output")
    package = root / "package.json"
    tracked = {"package.json": b'{"scripts":{"db:migrate":"trusted"}}'}
    package.write_bytes(tracked["package.json"])
    check_tree(root)
    check_sources(root, archive(tracked))
    package.write_bytes(b'{"scripts":{"db:migrate":"changed"}}')
    rejects(check_sources, root, archive(tracked))
    package.write_bytes(tracked["package.json"])
    migrations = root / "prisma/migrations"
    migration = migrations / "001_init/migration.sql"
    migration.parent.mkdir(parents=True)
    migration.write_bytes(b"SELECT 1;")
    tracked.update({"prisma/migrations": None, "prisma/migrations/001_init": None,
                    "prisma/migrations/001_init/migration.sql": b"SELECT 1;"})
    check_sources(root, archive(tracked))
    extra = migrations / "002_injected"
    extra.mkdir()
    (extra / "migration.sql").write_bytes(b"SELECT 2;")
    rejects(check_sources, root, archive(tracked))
    test_permissions(root)

    external = root.parent / "other"
    external.mkdir()
    shared = external / "shared"
    shared.write_bytes(b"outside release")
    link = root / "unexpected"
    os.link(shared, link)
    rejects(check_tree, root)
    link.unlink()

    reserved = root / ".migration-head"
    reserved.write_text("untrusted")
    rejects(check_tree, root)
    reserved.unlink()

    cache = root / "apps/web/.next/cache"
    cache.rename(external / "cache")
    try:
        cache.symlink_to(external / "cache", target_is_directory=True)
    except OSError as error:
        if os.name != "nt" or error.winerror != 1314:
            raise
        web = root / "apps/web"
        web.rename(external / "web")
        (external / "cache").rename(external / "web/.next/cache")
        subprocess.run(["cmd.exe", "/d", "/c", "mklink", "/J", str(web), str(external / "web")],
                       check=True, capture_output=True)
        rejects(check_tree, root)
        assert (external / "web/.next/cache/item").is_file()
        web.rmdir()
        print("PASS: Windows junction used for the redirected parent test.")
    else:
        rejects(check_tree, root)
        assert (external / "cache/item").is_file()
        cache.unlink()
        web = root / "apps/web"
        web.rename(external / "web")
        web.symlink_to(external / "web", target_is_directory=True)
        rejects(check_tree, root)
        web.unlink()
        (external / "web").rename(web)
        relative = root / "workspace-link"
        relative.symlink_to("apps/web", target_is_directory=True)
        check_tree(root)
        static = root / "apps/web/.next/static"
        (static / "workspace-link").symlink_to("../../../api/dist/main.js")
        rejects(check_tree, root)

print("PASS: tracked sources and migration inventory, sealed artifact permissions, hardlinks and reserved metadata.")
