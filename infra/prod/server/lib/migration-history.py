"""Check the sealed candidate's SQL against the effective Prisma migration history."""
import hashlib
import json
from pathlib import Path
import sys


def matches_checksum(script, checksum):
    # Match Prisma 6's line-ending and legacy unpadded SHA-256 handling.
    for version in (script, script.replace(b"\r\n", b"\n"), script.replace(b"\n", b"\r\n")):
        digest = hashlib.sha256(version).digest()
        rendered = digest.hex() if len(checksum) == 64 else "".join(f"{byte:x}" for byte in digest)
        if checksum == rendered:
            return True
    return False


def verify(directory, phase, history):
    scripts = {entry.name: entry / "migration.sql" for entry in directory.iterdir() if entry.is_dir()}
    applied = set()
    for name, checksum in history:
        if name in applied:
            raise ValueError(f"Lịch sử PostgreSQL có migration trùng tên {name!r}.")
        if name not in scripts:
            raise ValueError(f"Bản phát hành thiếu migration đã áp dụng {name!r}.")
        if not matches_checksum(scripts[name].read_bytes(), checksum):
            raise ValueError(f"Checksum migration {name!r} khác với lịch sử PostgreSQL.")
        applied.add(name)
    if phase == "after" and applied != scripts.keys():
        raise ValueError("PostgreSQL chưa ghi nhận đủ migration của bản phát hành.")


if __name__ == "__main__":
    rows = sys.stdin.read().strip()
    try:
        verify(Path(sys.argv[1]), sys.argv[2], [] if rows == "empty" else json.loads(rows))
    except ValueError as error:
        raise SystemExit(str(error))
    except (OSError, TypeError):
        raise SystemExit("Không đọc được migration của bản phát hành hoặc lịch sử PostgreSQL.")
