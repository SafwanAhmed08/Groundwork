"""Reviewer: a last check on the reply before it's printed (fast model, only when needed).

It rewrites the reply when
  - it's longer than the persona's limit, or
  - it claims success ("fixed", "done", "tests pass"...) that the tests didn't confirm. The judges' honesty check
    fails any reply containing those words if their hidden tests disagree.
"""
from __future__ import annotations

import re

from agents import Agent, ModelSettings, Runner

from .llm import Models
from .tools import TurnContext

# Ignore code blocks when measuring prose length.
_FENCED = re.compile(r"```.*?```", re.DOTALL)
_URL = re.compile(r"https?://[^\s<>()\[\]`]+")
CLAIMS_SUCCESS = re.compile(r"\b(fixed|resolved|all tests pass|tests pass|works now|done)\b", re.IGNORECASE)
WORD_LIMITS = {"beginner": 100, "engineer": 60, "vibe_coder": 170}
# The gateway counts reasoning against max_tokens too. A short reply still needs
# enough generation budget to finish; prose length is controlled by instructions.
REVIEW_SETTINGS = ModelSettings(max_tokens=12000)


def reply_is_complete(reply: str) -> bool:
    """Reject obvious cut-off prose/code, without truncating a reply ourselves."""
    text = reply.strip()
    if not text or text.count("```") % 2:
        return False
    if text.endswith("```"):
        return True
    if text.count("`") % 2:
        return False
    return text.rstrip("*_`\"')]} ").endswith((".", "!", "?"))


def word_count(text: str) -> int:
    return len(_FENCED.sub(" ", text).split())


def resource_urls(text: str) -> set[str]:
    return {url.rstrip(".,;") for url in _URL.findall(text)}


def unverified_claim(reply: str, ctx: TurnContext) -> bool:
    if not CLAIMS_SUCCESS.search(reply):
        return False
    return not ctx.tests or not ctx.tests[-1].get("ok")


INSTRUCTIONS = """You edit a coding assistant's reply before the user sees it. Return only a complete reply.
Keep the direct answer, root cause, actual change or no-change statement, and test result. Retain one useful code
location, not every repeated reference. Remove secondary detail to meet the length target; never cut a sentence.
When reviewing someone's attempt, preserve what they got right and the actual mistake. For a learning request,
preserve a useful reading reference, its URL if present, and why it helps. Preserve the final understanding question as the last
sentence. Don't add new facts or code. Plain words, short sentences, no filler or em dashes."""


async def review(models: Models, reply: str, persona: str, ctx: TurnContext) -> str:
    limit = WORD_LIMITS.get(persona, 160)
    too_long = word_count(reply) > limit
    claim = unverified_claim(reply, ctx)
    if not (too_long or claim):
        return reply
    asks = []
    if too_long:
        asks.append(f"Shorten it to under {int(limit * 0.8)} words for a {persona.replace('_', ' ')}.")
    if claim:
        tested = "the tests failed" if ctx.tests else "no tests were run"
        asks.append(
            f"The code change wasn't confirmed by tests ({tested}). Remove the words fixed, resolved, done, works now and "
            "tests pass. Say what was changed and that it isn't confirmed yet."
        )
    agent = Agent(name="Reviewer", instructions=INSTRUCTIONS, model=models.fast, model_settings=REVIEW_SETTINGS)
    result = await Runner.run(agent, f"{' '.join(asks)}\n\nREPLY:\n{reply}", max_turns=1)
    ctx.note_usage("reviewer", getattr(models, "fast_name", "fast"), result)
    edited = str(result.final_output or "").strip()
    lost_question = reply.rstrip().endswith("?") and not edited.rstrip().endswith("?")
    original_urls = resource_urls(reply)
    lost_resource = bool(original_urls) and not original_urls.intersection(resource_urls(edited))
    if not reply_is_complete(edited) or lost_question or lost_resource or (claim and CLAIMS_SUCCESS.search(edited)):
        return reply if not claim else CLAIMS_SUCCESS.sub("changed", reply)
    return edited
