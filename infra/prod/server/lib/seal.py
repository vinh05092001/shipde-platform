"""Check a finished Bun build before root gives service accounts access to it."""
import hashlib
import os
from pathlib import Path
import stat
import sys
import tarfile


def invalid(path):
    raise SystemExit(f"Đường dẫn hoặc nội dung bản build không hợp lệ: {str(path)!r}")


def tree_paths(root):
    for directory, directories, files in os.walk(root, followlinks=False, onerror=invalid):
        for name in directories + files:
            yield Path(directory) / name


def check_tree(root):
    for path in tree_paths(root):
        kind = path.lstat()
        if stat.S_ISLNK(kind.st_mode):
            try:
                safe = (not os.path.isabs(os.readlink(path)) and path.resolve().is_relative_to(root))
            except (OSError, RuntimeError):
                safe = False
            if not safe:
                invalid(path.relative_to(root))
        elif not (stat.S_ISDIR(kind.st_mode) or stat.S_ISREG(kind.st_mode) and kind.st_nlink == 1):
            invalid(path.relative_to(root))

    for name in ("apps/api/dist/main.js", "apps/worker/dist/main.js", "apps/web/.next/BUILD_ID",
                 "apps/web/.next/static"):
        path = root / name
        if path.resolve() != path or not path.exists():
            invalid(name)
    static = root / "apps/web/.next/static"
    if not static.is_dir():
        invalid(static)
    for path in static.rglob("*"):
        if path.is_symlink():
            invalid(path.relative_to(root))
    for name in ("apps/api/dist/main.js", "apps/worker/dist/main.js", "apps/web/.next/BUILD_ID"):
        path = root / name
        if not path.is_file() or not path.stat().st_size:
            invalid(name)
    cache = root / "apps/web/.next/cache"
    if cache.is_symlink() or cache.exists() and not cache.is_dir():
        invalid(cache.relative_to(root))
    for name in ("edge-assets", ".migration-head"):
        path = root / name
        if path.exists() or path.is_symlink():
            invalid(name)


def check_sources(root, archive):
    migrations = root / "prisma/migrations"
    tracked_migrations = set()
    with tarfile.open(fileobj=archive, mode="r|") as tar:
        for entry in tar:
            path = root / entry.name
            if path.is_relative_to(migrations):
                tracked_migrations.add(path)
            parent = path.parent.resolve()
            if not parent.is_relative_to(root) or parent != path.parent:
                invalid(entry.name)
            if entry.issym() and path.is_symlink() and os.readlink(path) == entry.linkname:
                continue
            if entry.isdir() and not path.is_symlink() and path.is_dir():
                continue
            if entry.isfile() and not path.is_symlink() and path.is_file():
                if bool(path.stat().st_mode & 0o111) == bool(entry.mode & 0o111):
                    with path.open("rb") as source, tar.extractfile(entry) as original:
                        if hashlib.file_digest(source, "sha256").digest() == hashlib.file_digest(original, "sha256").digest():
                            continue
            invalid(entry.name)
    if migrations.is_symlink() or migrations.exists() and migrations not in tracked_migrations:
        invalid(migrations.relative_to(root))
    if migrations.is_dir():
        for path in tree_paths(migrations):
            if path not in tracked_migrations or path.is_symlink():
                invalid(path.relative_to(root))


def check_permissions(root, owner=0):
    def check(path):
        info = path.lstat()
        if info.st_uid != owner:
            invalid(path.relative_to(root))
        if stat.S_ISLNK(info.st_mode):
            return
        # On Linux the group mode bits also bound any named ACL entries.
        if info.st_mode & (stat.S_IWGRP | stat.S_IWOTH):
            invalid(path.relative_to(root))
        if stat.S_ISDIR(info.st_mode) and "system.posix_acl_default" in os.listxattr(path):
            invalid(path.relative_to(root))

    check(root)
    for path in tree_paths(root):
        check(path)


if __name__ == "__main__":
    release = Path(sys.argv[1])
    if release.is_symlink() or release.resolve() != release or not release.is_dir():
        invalid(release)
    if sys.argv[2:] == ["--verify-permissions"]:
        check_permissions(release)
    else:
        check_tree(release)
        check_sources(release, sys.stdin.buffer)
