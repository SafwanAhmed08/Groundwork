"""Mayor: gives the city its story. After each turn (editor only) it names the building this turn earned and
writes a one-line headline for the city's news feed, tied to what the user actually learned or fixed.

The points and buildings themselves come from fixed rules in the editor (fair and predictable); the Mayor only
adds the words. Output: one line per turn in mayor.jsonl.
"""
from __future__ import annotations

from agents import Agent, Runner
from pydantic import BaseModel, Field

from .llm import FAST_SETTINGS, Models


class Civic(BaseModel):
    building_name: str = Field(description="2-4 words, playful but tied to the code, e.g. 'Payment Error Watchtower'")
    headline: str = Field(description="One short news-feed sentence about what the user understood or fixed, under 16 words")


INSTRUCTIONS = """You're the mayor of a small city that grows as a developer comes to understand their codebase.
Each building stands for something they understood or fixed. Given what just happened, name the building and write
one headline for the city news.
- Report only what actually happened in this exchange. Never invent actions (nothing was deleted, cleared or fixed
  unless the files-changed list says so).
- If the user guessed wrong, the headline is about what they learned instead, e.g. "Turns out the database was
  innocent: the trouble starts in place_order".
- Use real function and file names, written exactly (shop/orders.py, place_order).
- Warm and a little playful, never sarcastic. Plain words, no emoji, no em dashes."""


async def civic_note(models: Models, persona: str, message: str, reply: str, files: list[str], changed: list[str], check: str = "none") -> dict:
    agent = Agent(name="Mayor", instructions=INSTRUCTIONS, model=models.fast, model_settings=FAST_SETTINGS, output_type=Civic)
    prompt = (
        f"Persona: {persona}\nThey asked: {message[:500]}\nThe assistant answered: {reply[:900]}\n"
        f"Files looked at: {', '.join(files[:8]) or 'none'}\nFiles changed: {', '.join(changed) or 'none'}\n"
        f"Their answer to our previous check question was: {check}"
    )
    result = await Runner.run(agent, prompt, max_turns=1)
    out = result.final_output
    return out.model_dump() if isinstance(out, Civic) else {}
