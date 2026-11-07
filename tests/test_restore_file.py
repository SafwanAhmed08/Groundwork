"""Exercise undo against real Git history, without model calls or sample-specific paths."""
import asyncio
import json
import subprocess
import tempfile
import unittest
from pathlib import Path

from agents.tool_context import ToolContext

from agent_core.tools import TurnContext, build_tools, restore_file


class RestoreFileTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        self.ctx = TurnContext(workspace=self.root)
        self.git("init", "-q")
        self.original = b"# original test\r\nassert True\r\n\r\n"
        (self.root / "test_feature.py").write_bytes(self.original)
        (self.root / "feature.py").write_bytes(b"broken\n")
        (self.root / "records.json").write_bytes(b'{"important": true}\n')
        self.commit("baseline")
        (self.root / "feature.py").write_bytes(b"fixed\n")
        self.commit("fix")
        self.before_test = self.git("rev-parse", "HEAD").strip()
        (self.root / "test_feature.py").write_bytes(self.original + b"# added test\n")
        self.commit("test")

    def git(self, *args):
        return subprocess.run(
            ["git", *args], cwd=self.root, capture_output=True, check=True,
        ).stdout.decode()

    def commit(self, message):
        self.git("add", "-A")
        self.git("-c", "user.name=Test", "-c", "user.email=test@local", "commit", "-qm", message)

    def restore(self, path="test_feature.py", ref="HEAD~1"):
        arguments = json.dumps({"path": path, "ref": ref})
        return asyncio.run(restore_file.on_invoke_tool(
            ToolContext(context=self.ctx, tool_name="restore_file", tool_call_id="test", tool_arguments=arguments),
            arguments,
        ))

    def test_exact_undo_keeps_fix_unrelated_work_and_index(self):
        (self.root / "feature.py").write_bytes(b"fixed\n# unrelated user edit\n")
        self.git("add", "feature.py")
        index_before = self.git("diff", "--cached")
        result = self.restore()
        self.assertIn("byte-for-byte", result)
        self.assertEqual((self.root / "test_feature.py").read_bytes(), self.original)
        self.assertEqual((self.root / "feature.py").read_bytes(), b"fixed\n# unrelated user edit\n")
        self.assertEqual(self.git("diff", "--cached"), index_before)
        self.assertEqual(self.git("diff", self.before_test, "--", "test_feature.py"), "")
        self.assertEqual(self.ctx.files_changed, ["test_feature.py"])

    def test_protected_and_read_only_paths_cannot_be_restored(self):
        before = (self.root / "test_feature.py").read_bytes()
        self.ctx.protected = ["test_feature.py"]
        self.assertIn("Not allowed", self.restore())
        self.ctx.protected = []
        self.ctx.allow_edits = False
        self.assertIn("Not allowed", self.restore())
        self.assertEqual((self.root / "test_feature.py").read_bytes(), before)
        self.assertNotIn(restore_file, build_tools(False))
        self.assertEqual(self.ctx.files_changed, [])

    def test_invalid_ref_or_missing_historical_file_never_writes(self):
        before = (self.root / "test_feature.py").read_bytes()
        self.assertIn("Cannot restore", self.restore(ref="missing-commit"))
        self.assertIn("Cannot restore", self.restore(path="new_test.py"))
        self.assertFalse((self.root / "new_test.py").exists())
        self.assertEqual((self.root / "test_feature.py").read_bytes(), before)
        self.assertEqual(self.ctx.files_changed, [])

    def test_data_and_outside_workspace_are_guarded(self):
        before = (self.root / "records.json").read_bytes()
        self.assertIn("holds data", self.restore(path="records.json"))
        self.assertEqual((self.root / "records.json").read_bytes(), before)
        self.assertIn("outside", self.restore(path="../outside.py"))
        self.assertEqual(self.ctx.files_changed, [])

    def test_preserves_missing_final_newline_and_executable_mode(self):
        script = self.root / "task.sh"
        script.write_bytes(b"#!/bin/sh\nprintf hello")
        script.chmod(0o755)
        self.commit("script")
        script.write_bytes(b"changed\n\n")
        script.chmod(0o644)
        self.assertIn("byte-for-byte", self.restore(path="task.sh", ref="HEAD"))
        self.assertEqual(script.read_bytes(), b"#!/bin/sh\nprintf hello")
        self.assertEqual(script.stat().st_mode & 0o777, 0o755)


if __name__ == "__main__":
    unittest.main()
