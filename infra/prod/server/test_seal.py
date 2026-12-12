"""Test release path containment and preservation of tracked entry points without root."""
import io
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parent / "lib"))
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
        file = tarfile.TarInfo("package.json")
        file.size = len(contents)
        tar.addfile(file, io.BytesIO(contents))
    stream.seek(0)
    return stream


with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp).resolve() / "release"
    for name in ("apps/api/dist/main.js", "apps/worker/dist/main.js", "apps/web/.next/BUILD_ID",
                 "apps/web/.next/static/asset.js", "apps/web/.next/cache/item"):
        artifact = root / name
        artifact.parent.mkdir(parents=True, exist_ok=True)
        artifact.write_bytes(b"built output")
    package = root / "package.json"
    tracked = b'{"scripts":{"db:migrate":"trusted"}}'
    package.write_bytes(tracked)
    check_tree(root)
    check_sources(root, archive(tracked))
    package.write_bytes(b'{"scripts":{"db:migrate":"changed"}}')
    rejects(check_sources, root, archive(tracked))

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

print("PASS: tracked entry points, sealed build paths, hardlinks and reserved metadata.")
