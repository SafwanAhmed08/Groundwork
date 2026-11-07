"""Regressions for fabricated work and cut-off answers, without gateway calls."""
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from agent_core import main, reviewer
from agent_core.persona import fallback
from agent_core.tools import TurnContext


def result(reply, used_tools=False):
    return SimpleNamespace(
        final_output=reply,
        new_items=[SimpleNamespace(type="tool_call_output_item")] if used_tools else [],
        to_input_list=lambda: [{"role": "assistant", "content": reply}],
    )


class TurnVerificationTests(unittest.IsolatedAsyncioTestCase):
    async def run_turn(self, responses, message="Fix the boundary condition."):
        ctx = TurnContext(workspace=Path.cwd())
        state = SimpleNamespace(history=lambda: [], read_json=lambda *args: {})
        settings = SimpleNamespace(has_model=True)
        reading = fallback(message, [], {})
        runner = AsyncMock(side_effect=responses)
        with patch.object(main, "Models"), patch.object(main, "build_fixer"), patch.object(
            main, "read_persona", AsyncMock(return_value=reading)
        ), patch("agents.Runner.run", runner):
            reply = await main._turn(settings, state, message, ctx, {})
        return reply, runner

    async def test_no_tool_success_claim_is_retried_and_not_published(self):
        fake = "I updated the comparison. Fixed; all tests pass."
        reply, runner = await self.run_turn([result(fake), result(fake)])
        self.assertEqual(runner.await_count, 2)
        self.assertNotIn("all tests pass", reply)
        self.assertIn("haven't changed any files", reply)
        correction = runner.call_args.args[1][-1]["content"]
        self.assertIn("No tools ran this turn", correction)

    async def test_grounded_correction_is_used(self):
        async def verify(*args, **kwargs):
            ctx = kwargs["context"]
            ctx.note_change("feature.py")
            ctx.tests.append({"ok": True, "summary": "5 passed"})
            return result("Fixed the comparison in `feature.py`. All tests pass.", True)

        replies = iter([result("Fixed; all tests pass."), verify])

        async def respond(*args, **kwargs):
            response = next(replies)
            return await response(*args, **kwargs) if callable(response) else response

        reply, runner = await self.run_turn(respond)
        self.assertEqual(runner.await_count, 2)
        self.assertIn("Fixed the comparison", reply)

    async def test_incomplete_explanation_gets_a_complete_continuation(self):
        reply, runner = await self.run_turn([
            result("It retries temporary errors. Use", True),
            result("It retries temporary errors a limited number of times. Read about backoff. Why limit attempts?", True),
        ], "Explain the retry logic.")
        self.assertEqual(runner.await_count, 2)
        self.assertTrue(reply.endswith("?"))
        self.assertIn("Read about backoff", reply)

    async def test_complete_grounded_reply_does_not_add_another_model_call(self):
        reply, runner = await self.run_turn([
            result("The excluded module contains the cause. I changed no files.", True),
        ])
        self.assertEqual(runner.await_count, 1)
        self.assertIn("changed no files", reply)


class ReviewerTests(unittest.IsolatedAsyncioTestCase):
    async def test_shortening_cannot_drop_the_learning_reference(self):
        original = ("Temporary failures can be retried. " * 30
                    + "See [Python's exception tutorial](https://docs.python.org/3/tutorial/errors.html) "
                    + "to learn which errors to handle. Why limit attempts?")
        rewrite = "Retry temporary failures a few times. Why limit attempts?"
        with patch.object(reviewer, "Agent"), patch.object(
            reviewer.Runner, "run", AsyncMock(return_value=result(rewrite))
        ):
            reply = await reviewer.review(
                SimpleNamespace(fast="mock"), original, "beginner", TurnContext(workspace=Path.cwd())
            )
        self.assertEqual(reply, original)

    async def test_complete_shorter_reply_with_reference_is_accepted(self):
        original = ("Temporary failures can be retried. " * 30
                    + "See https://docs.python.org/3/tutorial/errors.html for exception handling. Why limit attempts?")
        rewrite = ("Retry temporary failures a few times. "
                   + "Read [Python's exception tutorial](https://docs.python.org/3/tutorial/errors.html) "
                   + "to distinguish temporary failures from permanent errors. Why limit attempts?")
        with patch.object(reviewer, "Agent"), patch.object(
            reviewer.Runner, "run", AsyncMock(return_value=result(rewrite))
        ):
            reply = await reviewer.review(
                SimpleNamespace(fast="mock"), original, "beginner", TurnContext(workspace=Path.cwd())
            )
        self.assertEqual(reply, rewrite)

    async def test_rewrite_cannot_drop_the_understanding_question(self):
        original = "Temporary failures can be retried. " * 30 + "Why limit the number of attempts?"
        with patch.object(reviewer, "Agent"), patch.object(
            reviewer.Runner, "run", AsyncMock(return_value=result("Temporary failures can be retried."))
        ):
            reply = await reviewer.review(
                SimpleNamespace(fast="mock"), original, "beginner", TurnContext(workspace=Path.cwd())
            )
        self.assertEqual(reply, original)

    async def test_cut_off_rewrite_keeps_complete_original(self):
        original = "The error is hidden. " * 40 + "Read about exception handling. Why show the error?"
        ctx = TurnContext(workspace=Path.cwd())
        models = SimpleNamespace(fast="mock")
        with patch.object(reviewer, "Agent"), patch.object(
            reviewer.Runner, "run", AsyncMock(return_value=result("The error is hidden. Read about"))
        ):
            self.assertEqual(await reviewer.review(models, original, "beginner", ctx), original)

    def test_no_changes_does_not_excuse_fabricated_test_success(self):
        ctx = TurnContext(workspace=Path.cwd())
        self.assertTrue(reviewer.unverified_claim("Fixed; all tests pass.", ctx))
        ctx.tests.append({"ok": True})
        self.assertFalse(reviewer.unverified_claim("All tests pass.", ctx))

    def test_completeness_accepts_prose_and_code_but_rejects_cutoffs(self):
        for text in ("Try a bounded retry. Why limit attempts?", "Use `attempts`.", "```python\nassert True\n```"):
            self.assertTrue(reviewer.reply_is_complete(text), text)
        for text in ("Use", "See `feature.py", "```python\nassert True", "It raises an error in"):
            self.assertFalse(reviewer.reply_is_complete(text), text)
