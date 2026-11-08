"""Persona writing rules across varied drafts, with no model or sample-pack calls."""
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'vendor'))
sys.path.insert(0, str(ROOT))

from agent_core import reviewer
from agent_core.fixer import PERSONAS
from agent_core.tools import TurnContext


def result(text):
    return SimpleNamespace(final_output=text)


class ToneTests(unittest.TestCase):
    def test_explained_terms_do_not_require_a_magic_phrase(self):
        for text in (
            'Serialization turns a Python object into text so another program can read it. What would you send?',
            'Memoization: save a result and reuse it when the same input comes back. Why keep it?',
            'Idempotent operations have the same effect when repeated. Why would a retry need that?',
            'A semaphore limits how many workers run at once. Why limit them?',
        ):
            with self.subTest(text=text):
                self.assertFalse(reviewer.tone_issues(text, 'beginner'))

    def test_required_references_do_not_make_a_compact_reply_verbose(self):
        for reference in (
            'https://docs.example.invalid/' + 'configuration/' * 28,
            '`' + 'package_name/' * 25 + 'parser.py:12`',
        ):
            text = 'See ' + reference + '. No files changed.'
            self.assertLess(reviewer.word_count(text), 40)
            self.assertFalse(reviewer.tone_issues(text, 'engineer'))

    def test_filler_and_patronising_tone_are_checked_for_every_persona(self):
        for persona in PERSONAS:
            for text in ('Great question! The input is empty.', 'Sure, the input is empty.',
                         'Obviously the input is empty.', 'This is trivial: check the input.'):
                with self.subTest(persona=persona, text=text):
                    self.assertTrue(reviewer.tone_issues(text, persona))
            self.assertFalse(reviewer.tone_issues('The input is empty.', persona))


class ToneReviewTests(unittest.IsolatedAsyncioTestCase):
    async def test_short_off_tone_drafts_are_reviewed_with_the_reader_style(self):
        for persona, original, corrected in (
            ('beginner', 'Obviously the error reaches the caller. What receives it?',
             'The error reaches the caller. What receives it?'),
            ('engineer', 'Sure, the caller now receives the error.', 'The caller now receives the error.'),
            ('vibe_coder', 'Obviously the caller receives an error. What changed?',
             'The caller receives an error. What changed?'),
        ):
            with self.subTest(persona=persona), patch.object(reviewer, 'Agent') as agent, patch.object(
                reviewer.Runner, 'run', AsyncMock(return_value=result(corrected))
            ) as run:
                reply = await reviewer.review(SimpleNamespace(fast='mock'), original, persona,
                                              TurnContext(workspace=ROOT))
                self.assertEqual(reply, corrected)
                self.assertIn(PERSONAS[persona], agent.call_args.kwargs['instructions'])
                run.assert_awaited_once()

    async def test_rewrite_is_rechecked_and_repaired_once(self):
        original = 'Great question! The input is empty.'
        bad = 'Sure, the input is empty.'
        good = 'The input is empty.'
        with patch.object(reviewer, 'Agent'), patch.object(reviewer.Runner, 'run',
                AsyncMock(side_effect=[result(bad), result(good)])) as run:
            reply = await reviewer.review(SimpleNamespace(fast='mock'), original, 'beginner',
                                          TurnContext(workspace=ROOT))
        self.assertEqual(reply, good)
        self.assertEqual(run.await_count, 2)
        self.assertIn('STYLE STILL NEEDS CORRECTION', run.call_args.args[1])

    async def test_repeated_failed_rewrites_are_bounded_and_do_not_truncate(self):
        original = 'Great question! The input is empty. Why is that?'
        bad = 'Sure, the input is empty. Why is that?'
        with patch.object(reviewer, 'Agent'), patch.object(reviewer.Runner, 'run',
                AsyncMock(return_value=result(bad))) as run:
            reply = await reviewer.review(SimpleNamespace(fast='mock'), original, 'beginner',
                                          TurnContext(workspace=ROOT))
        self.assertEqual(reply, original)
        self.assertEqual(run.await_count, 2)

    async def test_repair_still_cannot_drop_a_learning_resource_or_question(self):
        original = 'Great question! Read https://example.invalid/help to see error handling. What reaches the caller?'
        for bad in ('Read the error guide. What reaches the caller?',
                    'Read https://example.invalid/help to see error handling.'):
            with self.subTest(bad=bad), patch.object(reviewer, 'Agent'), patch.object(reviewer.Runner, 'run',
                    AsyncMock(side_effect=[result('Sure, ' + original), result(bad)])):
                reply = await reviewer.review(SimpleNamespace(fast='mock'), original, 'beginner',
                                              TurnContext(workspace=ROOT))
            self.assertEqual(reply, original)
