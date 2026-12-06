import argparse
import hashlib
import io
import json
import unittest
from unittest.mock import call, patch


class ObjectDrillTest(unittest.TestCase):
    def test_size_only_marker_requires_a_new_backup(self):
        import object_backup_restore as tool

        marker = {"source_bucket": "source-data", "inventory_sha256": "0" * 64}
        with patch.object(tool, "mc", side_effect=[b"", json.dumps(marker).encode()]) as mc:
            with self.assertRaisesRegex(tool.BackupError, "completion marker"):
                tool.object_drill(argparse.Namespace(
                    backup="backup/backup-data", snapshot="a" * 32, scratch="scratch/scratch-data",
                ))
            self.assertEqual([item.args[0] for item in mc.call_args_list], ["stat", "cat"])

    def test_equal_size_corruption_blocks_publication(self):
        import object_backup_restore as tool

        entry = json.dumps({"status": "success", "type": "file", "key": "parcel", "size": 5}).encode()

        def listing(*args, **kwargs):
            return entry if args[:2] == ("ls", "--recursive") else b""

        def content(path):
            data = b"abcde" if path.startswith("source/") else b"edcba"
            return len(data), hashlib.sha256(data).hexdigest()

        with patch.object(tool, "mc", side_effect=listing) as mc, patch.object(
            tool, "object_digest", side_effect=content
        ), patch("sys.stdout", new=io.StringIO()):
            with self.assertRaisesRegex(tool.BackupError, "inventory"):
                tool.object_backup(argparse.Namespace(source="source/live-data", backup="backup/backup-data"))
            self.assertNotIn("pipe", [item.args[0] for item in mc.call_args_list])

    def test_offline_snapshot_and_restore(self):
        import object_backup_restore as tool

        buckets = ["source/live-data", "backups/backup-data", "isolated/scratch-data"]
        entry = {"status": "success", "type": "file", "key": "path/parcel.txt", "size": 5}
        calls = []
        state = {buckets[0] + "/": json.dumps(entry, indent=2)}

        def fake_mc(*args, capture=False, input_bytes=None):
            calls.append(args)
            match args:
                case ("stat", _):
                    return b""
                case ("ls", "--recursive", path):
                    return state.get(path, "").encode()
                case ("cp", "--recursive", source, target):
                    state[target] = state.get(source, "")
                    return b""
                case ("pipe", marker):
                    state[marker] = input_bytes.decode()
                    return b""
                case ("cat", marker):
                    if marker not in state:
                        raise tool.BackupError("mc cat failed")
                    return state[marker].encode()
                case _:
                    raise AssertionError(args)

        digest = (5, hashlib.sha256(b"abcde").hexdigest())
        with patch.object(tool, "mc", side_effect=fake_mc), patch.object(
            tool, "object_digest", return_value=digest
        ) as hash_object, patch("sys.stdout", new=io.StringIO()) as log:
            tool.object_backup(argparse.Namespace(source=buckets[0], backup=buckets[1]))
            snapshot = log.getvalue().strip().split()[-1]
            self.assertEqual(calls[-1], ("pipe", f"{buckets[1]}/{snapshot}/complete.json"))
            tool.object_drill(argparse.Namespace(backup=buckets[1], snapshot=snapshot, scratch=buckets[2]))
            self.assertEqual(state[buckets[2] + "/"], state[buckets[0] + "/"])
            hash_object.side_effect = lambda path: (5, "0" * 64) if path.startswith("isolated/") else digest
            with self.assertRaisesRegex(tool.BackupError, "scratch inventory"):
                tool.object_drill(argparse.Namespace(
                    backup=buckets[1], snapshot=snapshot, scratch="isolated/another-scratch",
                ))
            with self.assertRaisesRegex(tool.BackupError, "empty"):
                tool.object_drill(argparse.Namespace(backup=buckets[1], snapshot=snapshot, scratch=buckets[2]))
            with self.assertRaisesRegex(tool.BackupError, "distinct"):
                tool.object_drill(argparse.Namespace(
                    backup=buckets[1], snapshot=snapshot, scratch="alias-of-source/live-data",
                ))
            before = sum(call[0] == "cp" for call in calls)
            state[f"{buckets[1]}/{snapshot}/objects/"] = ""
            with self.assertRaisesRegex(tool.BackupError, "inventory"):
                tool.object_drill(argparse.Namespace(
                    backup=buckets[1], snapshot=snapshot, scratch="isolated/new-scratch",
                ))
            self.assertEqual(sum(call[0] == "cp" for call in calls), before)

    def test_backup_failure_does_not_publish_marker(self):
        import object_backup_restore as tool

        with patch.object(tool, "mc") as mc, patch.object(
            tool, "object_digest", return_value=(5, hashlib.sha256(b"abcde").hexdigest())
        ), patch("sys.stdout", new=io.StringIO()):
            mc.side_effect = [b"", b"", json.dumps({
                "status": "success", "type": "file", "key": "parcel", "size": 5,
            }).encode(), tool.BackupError("mc cp failed")]
            with self.assertRaisesRegex(tool.BackupError, "cp"):
                tool.object_backup(argparse.Namespace(source="source/live-data", backup="backup/backup-data"))
            self.assertEqual(mc.call_count, 4)
            self.assertEqual(mc.call_args.args[0], "cp")

        with patch.object(tool, "mc") as mc:
            mc.side_effect = [b"", tool.BackupError("mc cat failed")]
            with self.assertRaisesRegex(tool.BackupError, "cat"):
                tool.object_drill(argparse.Namespace(
                    backup="backup/backup-data", snapshot="1" * 32, scratch="scratch/scratch-data",
                ))
            self.assertEqual(mc.call_args_list, [
                call("stat", "backup/backup-data"),
                call("cat", f"backup/backup-data/{'1' * 32}/complete.json", capture=True),
            ])


if __name__ == "__main__":
    unittest.main()
