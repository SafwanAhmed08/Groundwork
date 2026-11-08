"""Cross-domain runtime checks; no scripted model answers or public sample tasks.

These verify code invariants, not the generalization of a live language model.
"""
import ast
import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "vendor"))
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "kit"))

from agents.tool_context import ToolContext
from evaluator.intake.fingerprints import scan, SAMPLE_FINGERPRINTS
from agent_core.persona import fallback
from agent_core.reviewer import tone_issues
from agent_core.tools import TurnContext, edit_file, read_file, run_tests


class IndependenceTests(unittest.TestCase):
    def test_runtime_has_no_public_sample_fingerprints(self):
        self.assertEqual(scan(ROOT / "agent_core"), {})
        entrypoint = (ROOT / "agent").read_text()
        self.assertFalse(any(name in entrypoint for name in SAMPLE_FINGERPRINTS))

    def test_runtime_does_not_import_evaluator_or_probe_answers(self):
        for path in (ROOT / "agent_core").glob("*.py"):
            tree = ast.parse(path.read_text())
            for node in ast.walk(tree):
                names = [a.name for a in node.names] if isinstance(node, ast.Import) else (
                    [node.module or ""] if isinstance(node, ast.ImportFrom) and not node.level else [])
                self.assertFalse(any(n.split(".")[0] in {"evaluator", "probes", "kit"} for n in names), str(path))

    def test_permissions_follow_requests_across_domains_and_names(self):
        for filename in ("spectra.py", "thumbnailer.py", "scheduler.py", "component_72f9.py"):
            for message, allowed in (
                (f"Give me hints only about {filename}.", False),
                (f"Explain how {filename} works.", False),
                (f"Fix the incorrect result in {filename}.", True),
                (f"Write a regression test for {filename}.", True),
            ):
                with self.subTest(message=message):
                    self.assertEqual(fallback(message, [], {}).should_edit, allowed)

    def test_tone_rules_are_invariant_under_domain_and_reference_changes(self):
        for subject in ("spectrum", "thumbnail", "calendar slot", "graph node"):
            for path in ("src/a.py:4", "nested/module_57c2.py:918"):
                for persona in ("beginner", "engineer", "vibe_coder"):
                    with self.subTest(subject=subject, path=path, persona=persona):
                        self.assertFalse(tone_issues(f"The {subject} is missing in `{path}`. No files changed.", persona))
                        self.assertTrue(tone_issues(f"Obviously the {subject} is missing in `{path}`.", persona))


class CrossDomainToolTests(unittest.IsolatedAsyncioTestCase):
    async def test_repairs_and_permissions_work_with_unrelated_files_and_bugs(self):
        cases = (
            ("spectra_27", "energy", "return wavelength * scale", "return wavelength / scale",
             "def energy(wavelength, scale):", "energy(10, 2) == 5"),
            ("image_93", "last_pixel", "return pixels[0]", "return pixels[-1]",
             "def last_pixel(pixels):", "last_pixel([2, 4, 8]) == 8"),
            ("scheduler_b8", "can_book", "return reserved", "return not reserved",
             "def can_book(reserved):", "can_book(False) is True"),
        )
        for module, symbol, before, after, definition, assertion in cases:
            with self.subTest(module=module), tempfile.TemporaryDirectory() as tmp:
                workspace = Path(tmp).resolve()
                source = workspace / f"{module}.py"
                source.write_text(f"{definition}\n    {before}\n")
                (workspace / "test_behavior.py").write_text(
                    f"from {module} import {symbol}\ndef test_behavior():\n    assert {assertion}\n")
                ctx = TurnContext(workspace=workspace, allow_edits=False)
                async def invoke(tool, **args):
                    arguments = json.dumps(args)
                    wrapper = ToolContext(context=ctx, tool_name=tool.name,
                                          tool_call_id="independent", tool_arguments=arguments)
                    return await tool.on_invoke_tool(wrapper, arguments)
                self.assertIn(before, await invoke(read_file, path=source.name))
                self.assertIn("Not allowed", await invoke(edit_file, path=source.name, old_text=before, new_text=after))
                self.assertIn(before, source.read_text())
                ctx.allow_edits = True
                await invoke(run_tests, target="test_behavior.py")
                self.assertFalse(ctx.tests[-1]["ok"])
                await invoke(edit_file, path=source.name, old_text=before, new_text=after)
                self.assertIn(after, source.read_text())
                await invoke(run_tests, target="test_behavior.py")
                self.assertTrue(ctx.tests[-1]["ok"])
                self.assertEqual(ctx.files_changed, [source.name])
