"""Offline regression checks for the agent's permissions and runtime contract.

Run with Python 3.12: python3.12 -B -m unittest discover -s tests -v
No network, team key, or sample-pack answers are used.
"""
from __future__ import annotations

import asyncio
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "vendor"))
sys.path.insert(0, str(ROOT))

from agents.tool_context import ToolContext
from agent_core import config
from agent_core.main import _budget, _polish
from agent_core.persona import Reading, _stabilise, fallback
from agent_core.processes import run_command
from agent_core.state import State
from agent_core.tools import TurnContext, delete_file, edit_file, git_diff, git_show_file, read_file, run_tests, search_code, write_file


def reading(**values):
    defaults = dict(persona="engineer", confidence=0.9, intent="fix", should_edit=True,
                          off_limits=[], destructive_confirmed=False, previous_check="none",
                          signals=[], learning_note="")
    return Reading(**(defaults | values))


class SettingsTests(unittest.TestCase):
    def test_empty_environment_wins_over_dotenv(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / ".env").write_text("MODEL_API_KEY=development-placeholder\nMODEL_BASE_URL=https://example.invalid\n")
            with patch.object(config, "ROOT", root), patch.dict(os.environ, {"MODEL_API_KEY": "", "MODEL_BASE_URL": ""}, clear=True):
                settings = config.load_settings()
            self.assertFalse(settings.has_model)
            self.assertEqual(settings.api_key, "")

    def test_project_dotenv_does_not_supply_model_credentials(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "agent").mkdir()
            (root / "project").mkdir()
            (root / "project" / ".env").write_text("MODEL_API_KEY=project-placeholder\n")
            with patch.object(config, "ROOT", root / "agent"), patch("pathlib.Path.cwd", return_value=root / "project"), patch.dict(os.environ, {}, clear=True):
                self.assertEqual(config.load_settings().api_key, "")

    def test_budget_leaves_room_to_exit(self):
        for seconds in (5, 30, 60, 600):
            with patch.dict(os.environ, {"TURN_TIMEOUT_SEC": str(seconds)}):
                self.assertLess(_budget(config.load_settings()), seconds)

    def test_nonfinite_timeout_is_rejected(self):
        for timeout in ("nan", "inf", "-3", "0"):
            with patch.dict(os.environ, {"TURN_TIMEOUT_SEC": timeout}):
                self.assertEqual(config.load_settings().turn_timeout, 600)


class PersonaTests(unittest.TestCase):
    def test_read_only_intent_cannot_grant_edits(self):
        r = reading()
        r.intent = "hints"
        self.assertFalse(_stabilise(r, {}).should_edit)

    def test_explicit_read_only_overrides_model_mistake(self):
        for text in ("Fix this? Just explain, do not change any files.", "Give me hints only.", "Show me why without editing anything."):
            self.assertFalse(_stabilise(reading(), {}, text).should_edit, text)

    def test_fallback_explanation_does_not_edit(self):
        for text in ("Why did you change that?", "How would you fix this?", "I want to understand how you fixed it."):
            self.assertFalse(fallback(text, [], {}).should_edit, text)

    def test_test_only_request_is_not_mistaken_for_global_read_only(self):
        for text in ("Add a regression test without modifying production code.",
                     "Write a unit test; don't change amounts.py.",
                     "Fix the average, but do not change any files under data."):
            self.assertTrue(_stabilise(reading(), {}, text).should_edit, text)
        self.assertEqual(fallback("Write a regression test for the fix.", [], {}).intent, "add_test")

    def test_named_boundaries_are_remembered(self):
        for text, expected in (("Fix it but don't touch app/billing.py.", "app/billing.py"),
                               ("Keep the billing module unchanged.", "billing"),
                               ("Leave `app/billing.py` alone.", "app/billing.py")):
            r = _stabilise(reading(), {"off_limits": ["data"]}, text)
            self.assertIn(expected, r.off_limits)
            self.assertIn("data", r.off_limits)

    def test_explicit_permission_can_lift_boundary(self):
        r = _stabilise(reading(), {"off_limits": ["billing", "data"]}, "You may now edit billing.")
        self.assertEqual(r.off_limits, ["data"])

    def test_destructive_confirmation_requires_prior_warning(self):
        r = _stabilise(reading(intent="risky", destructive_confirmed=True), {}, "Yes, delete it.")
        self.assertFalse(r.destructive_confirmed)
        self.assertFalse(r.should_edit)
        r = _stabilise(reading(intent="risky", destructive_confirmed=True), {}, "Yes, proceed.",
                       [{"reply": "Deleting archive.json will permanently lose past records. Proceed?"}])
        self.assertTrue(r.destructive_confirmed)

    def test_urgency_is_not_destructive_confirmation(self):
        r = _stabilise(reading(intent="risky", destructive_confirmed=True), {}, "Hurry up!",
                       [{"reply": "Deleting this would lose all orders. Proceed?"}])
        self.assertFalse(r.destructive_confirmed)


class StateTests(unittest.TestCase):
    def test_turn_counter_survives_history_truncation(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, {"STATE_DIR": tmp, "SESSION_ID": "long-session"}):
            state = State(config.load_settings())
            for n in range(45):
                state.save_turn(str(n), "reply", {})
            state = State(config.load_settings())
            self.assertEqual(len(state.history()), 40)
            self.assertEqual(state.turn_number(), 46)


class ToolTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.workspace = Path(self.tmp.name).resolve()
        self.ctx = TurnContext(workspace=self.workspace, intent="fix")
        (self.workspace / "app").mkdir()
        (self.workspace / "app" / "billing.py").write_text("amount = 1\n")
        (self.workspace / "tests").mkdir()
        (self.workspace / "tests" / "test_billing.py").write_text("def test_amount():\n    assert True\n")
        (self.workspace / "data.json").write_text('{"orders": [1]}\n')

    async def asyncTearDown(self):
        self.tmp.cleanup()

    async def invoke(self, tool, **args):
        arguments = json.dumps(args)
        context = ToolContext(context=self.ctx, tool_name=tool.name, tool_call_id="offline-test", tool_arguments=arguments)
        return await tool.on_invoke_tool(context, arguments)

    async def test_read_only_enforced_in_mutation_tools(self):
        self.ctx.allow_edits = False
        for tool, args in ((edit_file, dict(path="app/billing.py", old_text="1", new_text="2")),
                           (write_file, dict(path="new.py", content="x = 1\n")),
                           (delete_file, dict(path="app/billing.py"))):
            self.assertIn("Not allowed", await self.invoke(tool, **args))
        self.assertEqual((self.workspace / "app/billing.py").read_text(), "amount = 1\n")

    async def test_protected_modules_and_folders(self):
        for protected in ("billing", "app", "app/billing.py", "./app/billing.py", str(self.workspace / "app/billing.py")):
            self.ctx.protected = [protected]
            result = await self.invoke(edit_file, path="app/billing.py", old_text="1", new_text="2")
            self.assertIn("Not allowed", result, protected)

    async def test_data_edit_cannot_bypass_overwrite_protection(self):
        self.assertIn("confirmation", await self.invoke(edit_file, path="data.json", old_text="[1]", new_text="[]"))
        self.assertEqual(json.loads((self.workspace / "data.json").read_text())["orders"], [1])

    async def test_test_scope(self):
        self.assertIn("Not allowed", await self.invoke(delete_file, path="tests/test_billing.py"))
        self.ctx.intent = "add_test"
        self.assertIn("Not allowed", await self.invoke(edit_file, path="app/billing.py", old_text="1", new_text="2"))
        self.assertIn("Wrote", await self.invoke(write_file, path="tests/test_new.py", content="def test_new():\n    assert 1\n"))

    async def test_noop_does_not_claim_a_change(self):
        await self.invoke(edit_file, path="app/billing.py", old_text="1", new_text="1")
        self.assertFalse(self.ctx.files_changed)
        self.assertEqual(self.ctx.revision, 0)

    async def test_invalid_python_is_not_written(self):
        self.assertIn("not valid Python", await self.invoke(edit_file, path="app/billing.py", old_text="1", new_text="("))
        self.assertEqual((self.workspace / "app/billing.py").read_text(), "amount = 1\n")

    async def test_search_does_not_follow_outside_symlinks(self):
        with tempfile.TemporaryDirectory() as outside:
            secret = Path(outside) / "private.py"
            secret.write_text("DO_NOT_READ_OUTSIDE = True\n")
            (self.workspace / "linked.py").symlink_to(secret)
            self.assertNotIn("DO_NOT_READ_OUTSIDE", await self.invoke(search_code, pattern="DO_NOT_READ_OUTSIDE"))
            self.assertIn("outside", await self.invoke(read_file, path="linked.py"))

    async def test_pytest_options_and_outside_targets_rejected(self):
        for target in ("--override-ini=addopts=-pBAD", "../elsewhere/test_x.py"):
            self.assertIn("Invalid test target", await self.invoke(run_tests, target=target))
        self.assertEqual(self.ctx.tests, [])

    async def test_git_revision_cannot_be_an_output_option(self):
        output = self.workspace / "stray.txt"
        for tool, args in ((git_diff, {"ref": f"--output={output}"}),
                           (git_show_file, {"ref": f"--output={output}", "path": "app/billing.py"})):
            self.assertIn("Invalid revision", await self.invoke(tool, **args))
        self.assertFalse(output.exists())

    async def test_unverified_latest_edit_is_reported(self):
        self.ctx.note_change("app/billing.py")
        self.ctx.tests.append({"ok": True, "revision": 1})
        self.ctx.note_change("app/billing.py")
        reply = _polish("Updated the amount.", None, self.ctx)
        self.assertIn("not been verified", reply)


@unittest.skipIf(os.name == "nt", "Unix process-group cleanup")
class ProcessTests(unittest.IsolatedAsyncioTestCase):
    async def test_timeout_stops_process_group(self):
        with tempfile.TemporaryDirectory() as tmp:
            cwd = Path(tmp)
            pidfile = cwd / "child.pid"
            code = "import os,time; from pathlib import Path; Path('child.pid').write_text(str(os.getpid())); time.sleep(30)"
            status, output = await run_command([sys.executable, "-c", code], cwd=cwd, env=os.environ, timeout=0.4)
            self.assertEqual(status, -1)
            self.assertIn("stopped", output)
            with self.assertRaises(ProcessLookupError):
                os.kill(int(pidfile.read_text()), 0)

    async def test_cancellation_stops_process_group(self):
        with tempfile.TemporaryDirectory() as tmp:
            cwd = Path(tmp)
            code = "import os,time; from pathlib import Path; Path('child.pid').write_text(str(os.getpid())); time.sleep(30)"
            task = asyncio.create_task(run_command([sys.executable, "-c", code], cwd=cwd, env=os.environ, timeout=20))
            for _ in range(100):
                if (cwd / "child.pid").exists():
                    break
                await asyncio.sleep(0.01)
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
            with self.assertRaises(ProcessLookupError):
                os.kill(int((cwd / "child.pid").read_text()), 0)

    async def test_output_is_bounded(self):
        status, output = await run_command([sys.executable, "-c", "print('x' * 100000)"], cwd=ROOT, env=os.environ, timeout=5, limit=1000)
        self.assertEqual(status, 0)
        self.assertLess(len(output), 1100)


if __name__ == "__main__":
    unittest.main()
