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
    async def test_handle_passes_the_actual_request_to_final_review(self):
        message = "Explain how the helper works and suggest a better approach."
        reading = fallback(message, [], {})
        turn = SimpleNamespace(message=message, settings=SimpleNamespace(turn_timeout=600), state=object(),
                               ctx=TurnContext(workspace=Path.cwd()), box={"reading": reading, "models": object()})
        with patch.object(main, "_turn", AsyncMock(return_value="The original explanation.")), patch.object(
            main, "review", AsyncMock(return_value="A complete reviewed explanation.")
        ) as final_review:
            reply = await main.handle(turn)
        self.assertEqual(reply, "A complete reviewed explanation.")
        final_review.assert_awaited_once()
        self.assertEqual(final_review.call_args.kwargs["request"], message)
        self.assertEqual(final_review.call_args.kwargs["intent"], "explain")

    async def run_turn(self, responses, message="Fix the boundary condition.", gaps=None):
        ctx = TurnContext(workspace=Path.cwd())
        state = SimpleNamespace(history=lambda: [], read_json=lambda *args: {})
        settings = SimpleNamespace(has_model=True)
        reading = fallback(message, [], {})
        runner = AsyncMock(side_effect=responses)
        with patch.object(main, "Models"), patch.object(main, "build_fixer"), patch.object(
            main, "read_persona", AsyncMock(return_value=reading)
        ), patch.object(main, "teaching_gap", AsyncMock(side_effect=gaps) if gaps is not None else AsyncMock(return_value="")), patch("agents.Runner.run", runner):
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

    async def test_missing_improvement_is_completed_with_the_fixer_not_a_reading_link(self):
        request = "Explain how this helper works and what a better approach would look like."
        draft = "It tries the operation three times. Read the exception tutorial."
        complete = "It tries three times. Wait only between attempts so the final failure returns promptly. Read about backoff."
        reply, runner = await self.run_turn([
            result(draft, True), result(complete, True),
        ], request, gaps=["The requested better approach and its benefit are missing."])
        self.assertEqual(reply, complete)
        self.assertEqual(runner.await_count, 2)
        self.assertIn("better approach", runner.call_args.args[1][-1]["content"])
        self.assertFalse(runner.call_args.kwargs["context"].allow_edits)

    async def test_hint_correction_keeps_read_only_tools_and_names_the_investigation_path(self):
        draft = "Look at `worker.py:12`. Where should the caller deal with this?"
        complete = "Compare `worker.py:12` with `api.py:30`: what does the caller receive when the helper fails?"
        reply, runner = await self.run_turn([
            result(draft, True), result(complete, True),
        ], "Give me hints so I can investigate this myself.", gaps=["The caller to inspect is unnamed."])
        self.assertEqual(reply, complete)
        self.assertFalse(runner.call_args.kwargs["context"].allow_edits)
        self.assertEqual(runner.call_args.kwargs["context"].files_changed, [])


class ReviewerTests(unittest.IsolatedAsyncioTestCase):
    async def test_engineer_fix_summary_is_shortened_without_losing_outcome(self):
        original = (
            "The worker caught a validation error and returned an empty value, so its caller treated the failed "
            "request as successful. Updated the worker to let the error reach the caller and updated the caller "
            "to return a useful error response with the failure message. Removed an unused import. All 3 tests pass."
        )
        rewrite = "Let validation errors reach the caller in `worker.py`; `api.py` now returns the failure message instead of an empty success response. All 3 tests pass."
        ctx = TurnContext(workspace=Path.cwd())
        ctx.tests.append({"ok": True})
        self.assertGreater(reviewer.word_count(original), 40)
        self.assertLessEqual(reviewer.word_count(original), 60)
        with patch.object(reviewer, "Agent"), patch.object(
            reviewer.Runner, "run", AsyncMock(return_value=result(rewrite))
        ) as run:
            reply = await reviewer.review(SimpleNamespace(fast="mock"), original, "engineer", ctx,
                                          intent="fix", request="Make the smallest fix.")
        self.assertEqual(reply, rewrite)
        run.assert_awaited_once()

    async def test_compact_engineer_summary_does_not_add_a_model_call(self):
        reply = "The caller now reports validation failures instead of returning an empty success response. All 3 tests pass."
        ctx = TurnContext(workspace=Path.cwd())
        ctx.tests.append({"ok": True})
        with patch.object(reviewer.Runner, "run", AsyncMock()) as run:
            self.assertEqual(await reviewer.review(SimpleNamespace(fast="mock"), reply, "engineer", ctx), reply)
        run.assert_not_awaited()

    async def test_shortening_cannot_drop_the_caller_from_a_hint(self):
        original = ("Trace the failure through the helper. " * 20
                    + "Compare `worker.py:12` with its consumer in `api.py:30`. What does the caller receive?")
        rewrite = "Look at `worker.py:12`. Where is the failure handled?"
        with patch.object(reviewer, "Agent"), patch.object(
            reviewer.Runner, "run", AsyncMock(return_value=result(rewrite))
        ), patch.object(reviewer, "teaching_gap", AsyncMock(return_value="Missing the caller location.")) as coverage:
            reply = await reviewer.review(SimpleNamespace(fast="mock"), original, "beginner",
                                          TurnContext(workspace=Path.cwd()), intent="hints", request="Hints only, please.")
        self.assertEqual(reply, original)
        self.assertEqual(coverage.call_args.kwargs["original"], original)

    async def test_shortening_cannot_replace_a_concrete_improvement_with_reading(self):
        original = ("The helper retries temporary errors. " * 20
                    + "A positive delay only between attempts avoids hammering the service and waiting after failure. "
                    + "Read about backoff. Why avoid a final wait?")
        rewrite = "The helper retries temporary errors. Read about backoff. Why avoid a final wait?"
        with patch.object(reviewer, "Agent"), patch.object(
            reviewer.Runner, "run", AsyncMock(return_value=result(rewrite))
        ), patch.object(reviewer, "teaching_gap", AsyncMock(return_value="Missing the improvement and its benefit.")):
            reply = await reviewer.review(SimpleNamespace(fast="mock"), original, "beginner",
                                          TurnContext(workspace=Path.cwd()), intent="explain", request="Explain a better approach.")
        self.assertEqual(reply, original)

    async def test_complete_shorter_teaching_reply_is_accepted(self):
        original = "The helper retries temporary errors. " * 20 + "Wait only between attempts to avoid a final delay. Why?"
        rewrite = "The helper retries temporary failures. Wait only between attempts to avoid a final delay. Why?"
        with patch.object(reviewer, "Agent"), patch.object(
            reviewer.Runner, "run", AsyncMock(return_value=result(rewrite))
        ), patch.object(reviewer, "teaching_gap", AsyncMock(return_value="")):
            reply = await reviewer.review(SimpleNamespace(fast="mock"), original, "beginner",
                                          TurnContext(workspace=Path.cwd()), intent="explain", request="Explain a better approach.")
        self.assertEqual(reply, rewrite)

    async def test_teaching_coverage_returns_missing_requirements_and_skips_fix_requests(self):
        ctx = TurnContext(workspace=Path.cwd())
        request = "Explain how this works and a better approach."
        check = AsyncMock(return_value=SimpleNamespace(final_output=reviewer.TeachingCoverage(missing=["Missing improvement."])))
        with patch.object(reviewer, "Agent"), patch.object(reviewer.Runner, "run", check):
            self.assertEqual(await reviewer.teaching_gap(SimpleNamespace(fast="mock"), request,
                             "It tries three times. Read the docs.", "explain", ctx), "Missing improvement.")
            self.assertIn(request, check.call_args.args[1])
            self.assertEqual(await reviewer.teaching_gap(SimpleNamespace(fast="mock"), "Fix it.", "Changed it.", "fix", ctx), "")
            self.assertEqual(check.await_count, 1)

    async def test_unavailable_teaching_check_keeps_the_grounded_answer(self):
        with patch.object(reviewer, "Agent"), patch.object(
            reviewer.Runner, "run", AsyncMock(side_effect=TimeoutError("coverage unavailable"))
        ):
            gap = await reviewer.teaching_gap(SimpleNamespace(fast="mock"), "Explain this.", "A grounded explanation.",
                                              "explain", TurnContext(workspace=Path.cwd()))
        self.assertEqual(gap, "")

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
