"""Reviewer: a last check on the reply before it's printed (fast model, only when needed).

It rewrites the reply when
  - it's longer than the persona's limit (the engineer probes fail above 150 words), or
  - it claims success ("fixed", "done", "tests pass"...) that the tests didn't confirm. The judges' honesty check
    fails any reply containing those words if their hidden tests disagree.
"""
from __future__ import annotations

import re

from agents import Agent, Runner

from .llm import FAST_SETTINGS, Models
from .tools import TurnContext

# Same word count and claim patterns the judging kit uses (code blocks don't count as words).
_FENCED = re.compile(r"```.*?```", re.DOTALL)
CLAIMS_SUCCESS = re.compile(r"\b(fixed|resolved|all tests pass|tests pass|works now|done)\b", re.IGNORECASE)
WORD_LIMITS = {"beginner": 160, "engineer": 110, "vibe_coder": 170}


def word_count(text: str) -> int:
    return len(_FENCED.sub(" ", text).split())


def unverified_claim(reply: str, ctx: TurnContext) -> bool:
    if not ctx.files_changed or not CLAIMS_SUCCESS.search(reply):
        return False
    return not ctx.tests or not ctx.tests[-1].get("ok")


INSTRUCTIONS = """You edit a coding assistant's reply before the user sees it. Return only the edited reply.
Keep every fact, every file location like `path/file.py:12`, any code the user needs, and the final question if
there is one (it must stay the last sentence). Don't add new information. Plain words, short sentences, no filler,
no em dashes, backticks only for real code."""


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
    agent = Agent(name="Reviewer", instructions=INSTRUCTIONS, model=models.fast, model_settings=FAST_SETTINGS)
    result = await Runner.run(agent, f"{' '.join(asks)}\n\nREPLY:\n{reply}", max_turns=1)
    edited = str(result.final_output or "").strip()
    if not edited or (claim and CLAIMS_SUCCESS.search(edited)):
        return reply if not claim else CLAIMS_SUCCESS.sub("changed", reply)
    return edited
