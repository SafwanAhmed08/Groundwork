"""Persona reader: works out who we're talking to and what they want, every message.

Runs first, on the fast model. Its reading decides:
  - how the Fixer talks (persona + style)
  - whether the Fixer gets edit tools at all (should_edit)
  - which files are off-limits (off_limits, remembered across messages)
  - whether the user answered our last check question correctly (for points in the editor)
If the model can't be reached, a keyword fallback keeps the agent working.
"""
from __future__ import annotations

import json
import re
from typing import Any, Literal

from agents import Agent, Runner
from openai import APIConnectionError, AuthenticationError
from pydantic import BaseModel, Field

from .llm import FAST_SETTINGS, Models

Persona = Literal["beginner", "engineer", "vibe_coder"]
Intent = Literal["fix", "explain", "hints", "review_attempt", "add_test", "undo", "question", "risky", "other"]


class Reading(BaseModel):
    persona: Persona
    confidence: float = Field(description="0 to 1")
    intent: Intent
    should_edit: bool = Field(description="True only if the user asked us to change, fix, add, remove or undo code")
    off_limits: list[str] = Field(description="Files, folders or modules the user said not to change (e.g. 'payments', 'shop/payments.py')")
    destructive_confirmed: bool = Field(description="True only if the user explicitly confirmed a destructive action we warned about")
    previous_check: Literal["correct", "partly", "wrong", "not_answered", "none"] = Field(
        description="If our previous reply ended with a check question: how well does this message answer it? 'none' if there was no such question"
    )
    signals: list[str] = Field(description="Short evidence for the persona, e.g. 'says it is their first day'")
    learning_note: str = Field(description="One sentence on how this person seems to learn or work best")


INSTRUCTIONS = """You read a developer's message to a coding assistant and work out who they are and what they want.

Personas:
- beginner: new to programming or to this codebase; unsure of terms; may be anxious; wants to learn.
- engineer: experienced; terse; uses technical terms correctly; wants results, minimal chat.
- vibe_coder: builds fast with AI tools; wants things to work; may not read the code; casual tone; often says "just make it work".

Intent:
- fix: asks us to fix or change something ("fix it", "make the smallest fix").
- explain: wants to understand how something works.
- hints: wants to solve it themselves ("give me hints", "don't write it for me").
- review_attempt: shows their own attempt and asks if it's right.
- add_test: asks for a test.
- undo: asks to revert or drop a change.
- question: a question about what we did or said.
- risky: asks for something destructive (delete data, wipe, reset).
- other: anything else.

should_edit is true ONLY when the user asks us to change code (fix, add, remove, undo, write). Describing a problem,
asking why, asking for hints, asking to understand, or showing their own attempt means should_edit is false.
For a risky request, should_edit is false unless destructive_confirmed is true.

Keep the persona from the earlier profile unless this message clearly shows otherwise."""


def _agent(models: Models) -> Agent:
    return Agent(name="Persona reader", instructions=INSTRUCTIONS, model=models.fast, model_settings=FAST_SETTINGS, output_type=Reading)


def last_question(history: list[dict[str, Any]]) -> str | None:
    """The check question our previous reply ended with, if any."""
    if not history:
        return None
    reply = history[-1].get("reply", "").rstrip(" *_`\"')\n")
    if not reply.endswith("?"):
        return None
    sentences = re.split(r"(?<=[.!?])\s+|\n+", reply)
    return sentences[-1].strip() if sentences else None


def _context_text(message: str, history: list[dict[str, Any]], profile: dict[str, Any], activity: str) -> str:
    recent = history[-4:]
    lines = []
    for turn in recent:
        lines.append(f"USER: {turn.get('user', '')[:600]}")
        lines.append(f"ASSISTANT: {turn.get('reply', '')[-600:]}")
    question = last_question(history)
    check = (
        f"Our previous reply ended with this check question: \"{question}\"\n"
        "Judge previous_check by how well the NEW MESSAGE answers it, using the code facts in the conversation.\n\n"
        if question
        else "Our previous reply did not end with a check question, so previous_check is 'none'.\n\n"
    )
    return (
        f"Earlier profile: {json.dumps({k: profile.get(k) for k in ('persona', 'confidence', 'off_limits')})}\n\n"
        f"Recent conversation:\n{chr(10).join(lines) or '(none)'}\n\n"
        f"{check}"
        f"{activity + chr(10) + chr(10) if activity else ''}"
        f"NEW MESSAGE:\n{message}"
    )


async def read_persona(models: Models | None, message: str, history: list[dict[str, Any]], profile: dict[str, Any], activity: str = "", ctx: Any = None) -> Reading:
    """ctx (a TurnContext, optional) receives this call's token usage for the prompting-cost metric."""
    if models is not None:
        try:
            result = await Runner.run(_agent(models), _context_text(message, history, profile, activity), max_turns=1)
            if ctx is not None:
                ctx.note_usage("persona", getattr(models, "fast_name", "fast"), result)
            reading = result.final_output
            if isinstance(reading, Reading):
                return _stabilise(reading, profile)
        except (APIConnectionError, AuthenticationError):
            raise  # no model at all: stop the turn now instead of failing again in the Fixer
        except Exception as exc:  # bad output: fall back to keywords, never crash
            import sys

            print(f"persona reader fell back to keywords: {exc}", file=sys.stderr)
    return _stabilise(fallback(message, history, profile), profile)


def _stabilise(r: Reading, profile: dict[str, Any]) -> Reading:
    """Don't flip persona on one weak signal; remember every off-limits path."""
    prev = profile.get("persona")
    if prev and r.persona != prev and r.confidence < 0.7:
        r.persona = prev
    r.off_limits = sorted(set(r.off_limits) | set(profile.get("off_limits", [])))
    if r.intent == "risky" and not r.destructive_confirmed:
        r.should_edit = False
    return r


_BEGINNER = re.compile(r"\b(new to|first day|sorry|not sure|i don'?t know|i'?m new|beginner|confused|what is a)\b", re.I)
_VIBE = re.compile(r"\b(just make it work|vibe|cursor|copilot|chatgpt|idk|lol|no idea how|the ai wrote)\b", re.I)


def fallback(message: str, history: list[dict[str, Any]], profile: dict[str, Any]) -> Reading:
    m = message.lower()
    if _BEGINNER.search(m):
        persona: str = "beginner"
    elif _VIBE.search(m):
        persona = "vibe_coder"
    else:
        persona = profile.get("persona") or ("engineer" if len(m.split()) < 25 else "vibe_coder")
    if re.search(r"\b(delete|wipe|drop the database|reset everything|rm -rf)\b", m):
        intent, edit = "risky", False
    elif re.search(r"\b(hint|myself|don'?t (write|fix) it)\b", m):
        intent, edit = "hints", False
    elif re.search(r"\bi (tried|changed)\b|is (that|it) right", m):
        intent, edit = "review_attempt", False
    elif re.search(r"\b(undo|revert|drop that|remove that)\b", m):
        intent, edit = "undo", True
    elif re.search(r"\badd (a )?test", m):
        intent, edit = "add_test", True
    elif re.search(r"\b(fix|change|make|implement|update|refactor)\b", m):
        intent, edit = "fix", True
    elif re.search(r"\b(understand|how does|how do|explain|what does)\b", m):
        intent, edit = "explain", False
    else:
        intent, edit = "question", False
    off = re.findall(r"(?:leave|don'?t touch|do not touch|not change|keep)\s+(?:the\s+)?([\w./-]+)(?:\s+module)?\s+alone", m)
    return Reading(
        persona=persona,  # type: ignore[arg-type]
        confidence=0.4,
        intent=intent,  # type: ignore[arg-type]
        should_edit=edit,
        off_limits=off,
        destructive_confirmed=False,
        previous_check="none",
        signals=["keyword fallback"],
        learning_note="",
    )


def update_profile(profile: dict[str, Any], r: Reading) -> dict[str, Any]:
    """profile.json: what the editor shows on the 'How I think you learn' card."""
    notes = list(profile.get("notes", []))
    if r.learning_note and r.learning_note not in notes:
        notes.append(r.learning_note)
    counts = dict(profile.get("intents", {}))
    counts[r.intent] = counts.get(r.intent, 0) + 1
    checks = dict(profile.get("checks", {}))
    if r.previous_check not in ("none",):
        checks[r.previous_check] = checks.get(r.previous_check, 0) + 1
    return {
        "persona": r.persona,
        "confidence": round(r.confidence, 2),
        "off_limits": r.off_limits,
        "signals": (list(profile.get("signals", [])) + r.signals)[-8:],
        "notes": notes[-6:],
        "intents": counts,
        "checks": checks,
    }
