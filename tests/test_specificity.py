"""Prompt specificity features and the per-turn metric fields, without gateway calls."""
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

from agent_core import specificity as sp
from agent_core.config import estimate_cost_usd
from agent_core.main import prompting_metrics
from agent_core.tools import TurnContext, count_line_changes


class SpecificityFeatureTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        ws = Path(cls.tmp.name)
        (ws / "shop").mkdir()
        (ws / "shop" / "receipt.py").write_text("def render_receipt(order):\n    return f'{order_id}'\n\nclass Cart:\n    pass\n")
        (ws / "node_modules").mkdir()
        (ws / "node_modules" / "x.js").write_text("function hiddenThing() {}\n")
        cls.ws = ws

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def test_real_path(self):
        self.assertTrue(sp.names_real_symbol("There is an issue with shop/receipt.py", self.ws))
        self.assertTrue(sp.names_real_symbol("look at shop/receipt.py:2", self.ws))

    def test_bare_filename_found_by_search(self):
        self.assertTrue(sp.names_real_symbol("receipt.py looks wrong", self.ws))

    def test_function_and_class_found_by_search(self):
        self.assertTrue(sp.names_real_symbol("render_receipt prints the braces", self.ws))
        self.assertTrue(sp.names_real_symbol("is `Cart` empty?", self.ws))
        self.assertTrue(sp.names_real_symbol("why does render_receipt() fail", self.ws))

    def test_made_up_names_do_not_count(self):
        self.assertFalse(sp.names_real_symbol("fix shop/payments.py", self.ws))
        self.assertFalse(sp.names_real_symbol("render_invoice is broken", self.ws))
        self.assertFalse(sp.names_real_symbol("the site is broken, fix it", self.ws))

    def test_skipped_dirs_not_searched(self):
        self.assertFalse(sp.names_real_symbol("hiddenThing() breaks", self.ws))

    def test_has_error(self):
        self.assertTrue(sp.has_error('Traceback (most recent call last):\n  File "a.py", line 3, in <module>'))
        self.assertTrue(sp.has_error("I get a KeyError when I click it"))
        self.assertTrue(sp.has_error("pytest exited: exit code 1"))
        self.assertFalse(sp.has_error("the page looks a bit off"))

    def test_expected_vs_actual(self):
        self.assertTrue(sp.expected_vs_actual("The receipt shows {order_id} instead of the value"))
        self.assertTrue(sp.expected_vs_actual("It should return 10 but it returns 0"))
        self.assertTrue(sp.expected_vs_actual("Expected 3 items, got 2"))
        self.assertFalse(sp.expected_vs_actual("Fix the receipt"))

    def test_has_hypothesis(self):
        self.assertTrue(sp.has_hypothesis("I think the f-string prefix is missing"))
        self.assertTrue(sp.has_hypothesis("maybe it's the rounding"))
        self.assertFalse(sp.has_hypothesis("fix the receipt"))

    def test_has_constraint(self):
        self.assertTrue(sp.has_constraint("Make the smallest fix please"))
        self.assertTrue(sp.has_constraint("don't touch the tests"))
        self.assertTrue(sp.has_constraint("leave payments alone"))
        self.assertTrue(sp.has_constraint("fix it, payments is not to change", off_limits=["payments"]))
        self.assertFalse(sp.has_constraint("fix it right now", off_limits=["payments"]))

    def test_score_counts_features(self):
        msg = ("shop/receipt.py prints {order_id} instead of the value. I think the f prefix is missing. "
               "Smallest fix only. KeyError? no, just wrong text.")
        out = sp.score(msg, self.ws)
        self.assertEqual(set(out) - {"score"}, set(sp.FEATURES))
        self.assertEqual(out["score"], 5)
        self.assertEqual(sp.score("help", self.ws)["score"], 0)

    def test_score_never_raises(self):
        self.assertEqual(sp.score("x", Path("/definitely/not/here"))["score"], 0)

    def test_pasted_code_lines(self):
        self.assertEqual(sp.pasted_code_lines("why?\n```python\na = 1\nb = 2\nprint(a)\n```"), 3)
        self.assertEqual(sp.pasted_code_lines("def f():\n    x = 1\n    return x\nwhat is wrong"), 3)
        self.assertEqual(sp.pasted_code_lines("fix the receipt please"), 0)


class TurnMetricsTests(unittest.TestCase):
    def test_line_counts(self):
        self.assertEqual(count_line_changes("a\nb\nc\n", "a\nB\nc\n"), (1, 1))
        self.assertEqual(count_line_changes("", "x\ny\n"), (2, 0))
        self.assertEqual(count_line_changes("x\ny\n", ""), (0, 2))
        self.assertEqual(count_line_changes("same", "same"), (0, 0))

    def test_note_change_accumulates(self):
        ctx = TurnContext(workspace=Path.cwd())
        ctx.note_change("a.py", "x = 1\n", "x = 2\n")
        ctx.note_change("a.py", "y\n", "y\nz\n")
        self.assertEqual(ctx.lines_changed["a.py"], {"added": 2, "removed": 1})
        self.assertEqual(ctx.files_changed, ["a.py"])

    def test_usage_cost_and_fields(self):
        ctx = TurnContext(workspace=Path.cwd())
        run = lambda i, o: SimpleNamespace(context_wrapper=SimpleNamespace(usage=SimpleNamespace(input_tokens=i, output_tokens=o)))
        ctx.note_usage("persona", "fast", run(1000, 100))
        ctx.note_usage("fixer", "strong", run(20000, 2000))
        ctx.note_usage("fixer", "strong", run(5000, 500))
        ctx.note_usage("broken", "fast", object())  # never raises, records nothing
        ctx.note_change("shop/receipt.py", "a\n", "b\n")
        settings = SimpleNamespace(workspace=Path.cwd())
        out = prompting_metrics("Make the smallest fix", ctx, settings, None)
        self.assertEqual({r: (v["in"], v["out"]) for r, v in out["tokens"].items()}, {"persona": (1000, 100), "fixer": (25000, 2500)})
        self.assertAlmostEqual(out["tokens"]["persona"]["cost_usd_est"], estimate_cost_usd("fast", 1000, 100), places=6)
        self.assertEqual((out["tokens_in"], out["tokens_out"]), (26000, 2600))
        expected = estimate_cost_usd("fast", 1000, 100) + estimate_cost_usd("strong", 25000, 2500)
        self.assertAlmostEqual(out["cost_usd_est"], expected, places=6)
        self.assertEqual(out["ai_lines_changed"], {"shop/receipt.py": {"added": 1, "removed": 1}})
        self.assertTrue(out["specificity"]["has_constraint"])

    def test_unknown_model_uses_default_price(self):
        self.assertGreater(estimate_cost_usd("some-new-model", 1_000_000, 0), 0)


if __name__ == "__main__":
    unittest.main()
