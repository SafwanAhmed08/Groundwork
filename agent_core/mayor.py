"""Mayor: the observer that builds the user's town. Editor only, after each reply, never touching judged output.

It reads one exchange (what the user asked or answered, what the assistant said, how their answer to the last
question went) and decides WHAT to build: a building kind that fits the topic, a name that's personal to this
person's code, and a one-line headline. How big the building is, and the points, come from fixed rules in the
editor, so they stay fair. Output: one line per turn in mayor.jsonl: {turn, kind, building_name, headline}.
"""
from __future__ import annotations

import json
from typing import Literal

from agents import Agent, Runner
from pydantic import BaseModel, Field

from .config import load_settings
from .llm import FAST_SETTINGS, Models
from .state import State

# Keep in sync with KINDS in editor/src/shared/types.ts (the editor draws each one).
KINDS = ["cottage", "bakery", "tower", "lighthouse", "windmill", "clocktower",
         "library", "fountain", "park", "observatory", "castle", "greenhouse"]
Kind = Literal["cottage", "bakery", "tower", "lighthouse", "windmill", "clocktower",
               "library", "fountain", "park", "observatory", "castle", "greenhouse"]


class Civic(BaseModel):
    kind: Kind = Field(description="The building that best fits what this exchange was about")
    building_name: str = Field(description="2-4 words, specific to this person's code, e.g. 'Payment Error Lighthouse'")
    headline: str = Field(description="One short news sentence about what the user understood or fixed, under 16 words")


INSTRUCTIONS = """You're the mayor of a small town that grows as one developer comes to understand their codebase.
After each exchange you decide what gets built. Read what they asked or answered and what they learned, then pick the
building whose meaning fits the topic:
- lighthouse: errors, warnings, logging, things that were hidden and are now visible
- library: data, storage, files, databases, reading and understanding
- windmill: web requests, handlers, anything that turns input into output
- castle: security, auth, permissions, validation, secrets
- bakery: payments, orders, carts, business logic, anything customer-facing
- greenhouse: tests, growing something carefully, small experiments
- observatory: debugging, investigating, tracing how something works
- clocktower: time, retries, expiry, scheduling, ordering
- tower: infrastructure, networking, APIs, big structural changes, fixes that changed several files
- cottage: small tweaks, config, simple edits, a first small step
- fountain: calm wins, a clean explanation, the user got it right easily
- park: a mixed or open-ended exchange, chit-chat, or when nothing else fits
Vary the town: if a kind was built recently, choose a different fitting one unless the topic clearly demands it.

Name and headline:
- Report only what actually happened in this exchange. Never invent actions (nothing was deleted, cleared or fixed
  unless the files-changed list says so).
- If the user guessed wrong, the headline is about what they learned, e.g. "Turns out the database was innocent".
- Use real function and file names, written exactly as they appear in the code (for example api/users.py, load_user). Make it personal to this person
  and their code, not generic.
- Warm and a little playful, never sarcastic. Plain words, no emoji, no em dashes."""


def _recent_kinds(limit: int = 6) -> list[str]:
    """Kinds built in earlier turns of this session, oldest first."""
    try:
        path = State(load_settings()).path("mayor.jsonl")
        rows = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]
    except (OSError, ValueError):
        return []
    return [r["kind"] for r in rows if isinstance(r, dict) and r.get("kind") in KINDS][-limit:]


def _avoid_repeat(kind: str, recent: list[str]) -> str:
    """Safety net for variety: never the same kind as the last two buildings."""
    if kind not in recent[-2:]:
        return kind
    pool = [k for k in KINDS if k not in recent[-4:]] or [k for k in KINDS if k not in recent[-2:]]
    return pool[len(recent) * 5 % len(pool)]


async def civic_note(models: Models, persona: str, message: str, reply: str, files: list[str], changed: list[str], check: str = "none") -> dict:
    recent = _recent_kinds()
    agent = Agent(name="Mayor", instructions=INSTRUCTIONS, model=models.fast, model_settings=FAST_SETTINGS, output_type=Civic)
    prompt = (
        f"Persona: {persona}\nThey wrote: {message[:500]}\nThe assistant answered: {reply[:900]}\n"
        f"Files looked at: {', '.join(files[:8]) or 'none'}\nFiles changed: {', '.join(changed) or 'none'}\n"
        f"Their answer to our previous check question was: {check}\n"
        f"Recently built kinds (oldest first): {', '.join(recent) or 'none yet'}"
    )
    result = await Runner.run(agent, prompt, max_turns=1)
    out = result.final_output
    if not isinstance(out, Civic):
        return {}
    note = out.model_dump()
    note["kind"] = _avoid_repeat(note["kind"], recent)
    return note
