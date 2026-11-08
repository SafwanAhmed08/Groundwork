"""Regression tests for constructive, grounded reviews of a learner's own attempt."""
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "vendor"))
sys.path.insert(0, str(ROOT))

from agent_core import main, reviewer
from agent_core.persona import fallback
from agent_core.tools import TurnContext


def result(text, tools=False):
    return SimpleNamespace(final_output=text,
        new_items=[SimpleNamespace(type="tool_call_output_item")] if tools else [],
        to_input_list=lambda: [{"role": "assistant", "content": text}])


class AttemptFeedbackTests(unittest.IsolatedAsyncioTestCase):
    async def test_attempt_review_is_checked_for_grounded_acknowledgement(self):
        ctx = TurnContext(workspace=ROOT)
        check = AsyncMock(return_value=result(reviewer.TeachingCoverage(
            missing=["Acknowledge that the learner correctly isolated the failing branch."])))
        with patch.object(reviewer, "Agent"), patch.object(reviewer.Runner, "run", check):
            gap = await reviewer.teaching_gap(SimpleNamespace(fast="mock"),
                "I isolated the failing branch and changed its return. Is that right?",
                "The return value is still wrong.", "review_attempt", ctx)
        self.assertIn("correctly isolated", gap)
        self.assertIn("I isolated the failing branch", check.call_args.args[1])

    async def test_fixer_completes_constructive_feedback_without_editing(self):
        message = "I'm new. I tried changing the return in the failing branch. Is it right?"
        draft = "That return still breaks the caller. What does the caller need?"
        complete = ("Good catch locating the failing branch. The new return still breaks the caller, "
                    "because it expects a record. What does it receive instead?")
        ctx = TurnContext(workspace=ROOT)
        runner = AsyncMock(side_effect=[result(draft, True), result(complete, True)])
        state = SimpleNamespace(history=lambda: [], read_json=lambda *args: {})
        with patch.object(main, "Models"), patch.object(main, "build_fixer"), patch.object(
            main, "read_persona", AsyncMock(return_value=fallback(message, [], {}))
        ), patch.object(main, "teaching_gap", AsyncMock(return_value="The correct debugging step is unacknowledged.")), patch("agents.Runner.run", runner):
            reply = await main._turn(SimpleNamespace(has_model=True), state, message, ctx, {})
        self.assertEqual(reply, complete)
        self.assertEqual(runner.await_count, 2)
        self.assertFalse(ctx.allow_edits)
        self.assertEqual(ctx.files_changed, [])

    async def test_shortening_cannot_drop_specific_encouragement(self):
        original = ("Good catch tracing the failure to the input check. " + "The caller needs a record. " * 30
                    + "An empty string still lacks its fields. What should the caller receive?")
        rewrite = "An empty string lacks the required fields. What should the caller receive?"
        run = AsyncMock(side_effect=[result(rewrite), result(reviewer.TeachingCoverage(
            missing=["The useful investigation step from the original was dropped."]))])
        with patch.object(reviewer, "Agent"), patch.object(reviewer.Runner, "run", run):
            reply = await reviewer.review(SimpleNamespace(fast="mock"), original, "beginner",
                TurnContext(workspace=ROOT), intent="review_attempt", request="Is my attempted fix correct?")
        self.assertEqual(reply, original)
        self.assertEqual(run.await_count, 2)

    async def test_honest_negative_verdict_is_kept_when_no_credit_is_supported(self):
        check = AsyncMock(return_value=result(reviewer.TeachingCoverage(missing=[])))
        with patch.object(reviewer, "Agent"), patch.object(reviewer.Runner, "run", check):
            gap = await reviewer.teaching_gap(SimpleNamespace(fast="mock"), "I guessed a random return value. Is it right?",
                "That value does not match the caller's input. Trace the expected value first. What does it use?",
                "review_attempt", TurnContext(workspace=ROOT))
        self.assertEqual(gap, "")


if __name__ == "__main__":
    unittest.main()
