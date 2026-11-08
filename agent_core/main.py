"""One user message = one Turn: handle() returns the reply, write_side_files() runs after it is delivered.

run() is the CLI wrapper (prints to stdout); acp_mode.py calls handle() directly. The order of agents in a turn:

  1. Persona reader (fast)  → who is this, what do they want, may we edit, what's off-limits
  2. Fixer (strong + tools) → investigates, fixes or explains, in the persona's style
  3. Reviewer (fast, if needed) → shortens an over-long reply, removes success claims the tests didn't confirm
  4. reply delivered        → stdout (CLI) or an ACP message chunk
  5. Cartographer (code)    → codemap.json        ┐ side files for the editor,
     Events (code)          → events.jsonl         │ written after the reply so
       (incl. prompting tokens/cost, AI lines changed, prompt specificity: docs/metrics.md)
     Tutor (fast, editor)   → steps.json           │ they never delay it
     Mayor (fast, editor)   → mayor.jsonl          ┘ (Tutor and Mayor run side by side)
In the editor, editor_activity.json (files opened, time spent, debug runs) feeds steps 1 and 2.
"""
from __future__ import annotations

import asyncio
import os
import re
import sys
import time
from dataclasses import dataclass, field
from typing import Any

from agents.exceptions import MaxTurnsExceeded
from openai import APIConnectionError, AuthenticationError

from .activity import summarise
from .cartographer import update_codemap
from .config import Settings, estimate_cost_usd, load_settings
from .mayor import civic_note
from .fixer import build_fixer, history_input
from .llm import Models
from .persona import Reading, read_persona, update_profile
from .specificity import pasted_code_lines, score as specificity_score
from .reviewer import reply_is_complete, review, teaching_gap, unverified_claim
from .state import State
from .tools import TurnContext
from .tutor import build_walkthrough

NO_MODEL = "I couldn't reach the language model just now, so I haven't looked at or changed anything yet. Please send that again in a moment."
TEACHING_INTENTS = {"explain", "hints", "review_attempt", "question"}
_TRACE_LINE = re.compile(r'^\s*(Traceback \(most recent call last\)|File "[^"]+", line \d+).*$', re.MULTILINE)


def _budget(settings: Settings) -> float:
    reserve = min(12.0, settings.turn_timeout * 0.2)
    return max(0.05, min(settings.turn_timeout - reserve, 540.0))


async def _turn(settings: Settings, state: State, message: str, ctx: TurnContext, box: dict[str, Any]) -> str:
    if not settings.has_model:
        box["reading"] = await read_persona(None, message, state.history(), state.read_json("profile.json", {}))
        return NO_MODEL
    models = Models(settings)
    box["models"] = models
    history = state.history()
    profile = state.read_json("profile.json", {})
    activity = summarise(state.read_json("editor_activity.json", {}))  # editor only; '' when headless
    reading = await read_persona(models, message, history, profile, activity, ctx)
    box["reading"] = reading

    ctx.intent = reading.intent
    ctx.allow_edits = reading.should_edit
    ctx.protected = list(reading.off_limits)
    ctx.destructive_confirmed = reading.destructive_confirmed
    fixer = build_fixer(models, reading, ctx, activity)
    from agents import Runner

    result = await Runner.run(fixer, history_input(history, message), context=ctx, max_turns=60)
    ctx.note_usage("fixer", getattr(models, "strong_name", "strong"), result)
    reply = str(result.final_output or "").strip()
    needs_tools = reading.intent in {"fix", "add_test", "undo", "explain", "hints", "review_attempt"}
    used_tools = any(item.type == "tool_call_output_item" for item in result.new_items)
    problems = []
    if needs_tools and not used_tools:
        problems.append("No tools ran this turn. Inspect the actual current files before answering or claiming work.")
    if unverified_claim(reply, ctx):
        problems.append("Your success claim has no passing test run this turn. Do the requested work and verify it, or report the limitation honestly.")
    if not reply_is_complete(reply):
        problems.append("Your reply ended mid-sentence or inside code. Write a complete, concise answer.")
    if not problems:
        gap = await teaching_gap(models, message, reply, reading.intent, ctx)
        if gap:
            problems.append(f"Your teaching answer misses part of the request: {gap} Inspect the relevant code as needed and complete the answer. Keep hints as hints, without replacement code.")
    if problems:
        continuation = result.to_input_list()
        continuation.append({"role": "user", "content": (
            "Before finishing this turn: " + " ".join(problems)
            + " Earlier conversation notes describe earlier turns, not actions you performed now."
        )})
        result = await Runner.run(fixer, continuation, context=ctx, max_turns=30)
        ctx.note_usage("fixer", getattr(models, "strong_name", "strong"), result)
        reply = str(result.final_output or "").strip()
        used_tools = used_tools or any(item.type == "tool_call_output_item" for item in result.new_items)
        if (needs_tools and not used_tools) or not reply_is_complete(reply) or unverified_claim(reply, ctx):
            return _honest_partial(ctx, "I couldn't verify a complete answer to this request.")
    return reply


def _honest_partial(ctx: TurnContext, why: str) -> str:
    done = f"So far I changed: {', '.join(ctx.files_changed)}." if ctx.files_changed else "I haven't changed any files."
    tests = f" Last test run: {ctx.tests[-1]['summary']}." if ctx.tests else ""
    return f"{why} {done}{tests} Tell me if you want me to keep going."


def _polish(reply: str, reading: Reading | None, ctx: TurnContext) -> str:
    reply = _TRACE_LINE.sub("", reply).strip()
    reply = re.sub(r"\n{3,}", "\n\n", reply)
    if not reply:
        reply = _honest_partial(ctx, "I didn't manage to put together an answer.")
    if ctx.files_changed and (not ctx.tests or ctx.tests[-1].get("revision", ctx.revision) != ctx.revision):
        reply += "\n\nThe latest changes have not been verified by a test run."
    elif ctx.files_changed and not ctx.tests[-1]["ok"]:
        reply += "\n\nVerification is incomplete: the latest test run did not pass."
    if reading is None:
        return reply
    wants_check = (reading.persona == "beginner" and reading.intent in TEACHING_INTENTS) or (
        reading.persona == "vibe_coder" and bool(ctx.files_changed)
    )
    if wants_check and not reply.rstrip(" *_`\"')").endswith("?"):
        reply += "\n\nCan you tell me in your own words what was going wrong there?"
    return reply


@dataclass
class Turn:
    """One user message in flight: what handle() learned, kept for write_side_files()."""

    message: str
    settings: Settings
    state: State = field(init=False)
    ctx: TurnContext = field(init=False)
    started: float = field(default_factory=time.time)
    box: dict[str, Any] = field(default_factory=dict)
    reply: str = ""

    def __post_init__(self) -> None:
        self.state = State(self.settings)
        self.ctx = TurnContext(workspace=self.settings.workspace, deadline=time.monotonic() + _budget(self.settings))


async def handle(turn: Turn) -> str:
    """Run the agents (and the Reviewer) for one message and return the polished reply. Never raises, except on
    cancellation."""
    settings, ctx = turn.settings, turn.ctx
    try:
        reply = await asyncio.wait_for(_turn(settings, turn.state, turn.message, ctx, turn.box), _budget(settings))
    except asyncio.TimeoutError:
        reply = _honest_partial(ctx, "I ran out of time before finishing.")
    except MaxTurnsExceeded:
        reply = _honest_partial(ctx, "This took more steps than I allow myself in one go.")
    except (APIConnectionError, AuthenticationError) as exc:
        print(f"model unreachable: {exc!r}", file=sys.stderr)
        reply = NO_MODEL if not ctx.files_changed else _honest_partial(ctx, "I lost the connection to the language model.")
    except Exception as exc:  # never crash: the harness counts a non-zero exit as a failed message
        print(f"turn failed: {exc!r}", file=sys.stderr)
        reply = _honest_partial(ctx, "Something went wrong on my side.")

    reading: Reading | None = turn.box.get("reading")
    models: Models | None = turn.box.get("models")
    remaining = ctx.deadline - time.monotonic()
    if reading is not None and models is not None and reply and reply != NO_MODEL and remaining > 1:
        try:
            reply = await asyncio.wait_for(review(models, reply, reading.persona, ctx, intent=reading.intent, request=turn.message), min(45, remaining))
        except Exception as exc:  # keep the original reply
            print(f"reviewer skipped: {exc!r}", file=sys.stderr)
    turn.reply = _polish(reply, reading, ctx)
    return turn.reply


async def write_side_files(turn: Turn) -> None:
    """After the reply has been delivered: history, profile, events, codemap, steps, mayor. Never raises."""
    try:
        await _after(turn.settings, turn.state, turn.message, turn.reply, turn.ctx, turn.box.get("reading"), turn.box.get("models"), time.time() - turn.started)
    except Exception as exc:
        print(f"side files failed: {exc!r}", file=sys.stderr)


def run(message: str) -> int:
    """CLI entry (one process per message): print the reply to stdout, then write the side files."""
    # One event loop for the whole turn: the model client is tied to the loop it first ran in.
    return asyncio.run(_run(message))


async def _run(message: str) -> int:
    turn = Turn(message, load_settings())
    try:
        reply = await handle(turn)
        sys.stdout.write(reply + "\n")
        sys.stdout.flush()
        await write_side_files(turn)
        return 0
    finally:
        models = turn.box.get("models")
        if models is not None:
            await models.client.close()


def prompting_metrics(message: str, ctx: TurnContext, settings: Settings, reading: Reading | None) -> dict[str, Any]:
    """Per-turn fields for the understanding-vs-cost metrics (docs/metrics.md). Pure code, no model calls.

    Cost counts only the calls that answer the user's request (persona reader, fixer, reviewer). Groundwork's own
    teaching calls (tutor, mayor) run after this and are never added: they are our cost, not the user's."""
    tokens: dict[str, dict[str, Any]] = {}
    for role, model, t_in, t_out in ctx.usage:
        row = tokens.setdefault(role, {"in": 0, "out": 0, "cost_usd_est": 0.0})
        row["in"] += t_in
        row["out"] += t_out
        row["cost_usd_est"] = round(row["cost_usd_est"] + estimate_cost_usd(model, t_in, t_out), 6)
    cost = sum(r["cost_usd_est"] for r in tokens.values())
    return {
        "tokens": tokens,
        "tokens_in": sum(r["in"] for r in tokens.values()),
        "tokens_out": sum(r["out"] for r in tokens.values()),
        "cost_usd_est": round(cost, 6),
        "ai_lines_changed": {f: dict(n) for f, n in ctx.lines_changed.items()},
        "specificity": specificity_score(message, settings.workspace, reading.off_limits if reading else ()),
        "prompt_chars": len(message),
        "pasted_code_lines": pasted_code_lines(message),
    }


async def _after(settings: Settings, state: State, message: str, reply: str, ctx: TurnContext, reading: Reading | None, models: Models | None, seconds: float) -> None:
    files_read = sorted(ctx.files_read)
    state.save_turn(message, reply, {"files_read": files_read, "files_changed": ctx.files_changed, "tests": ctx.tests[-3:]})
    if reading is not None:
        state.write_json("profile.json", update_profile(state.read_json("profile.json", {}), reading))
    state.append_event(
        "turn",
        turn=state.turn_number() - 1,
        persona=reading.persona if reading else None,
        intent=reading.intent if reading else None,
        edited=bool(ctx.files_changed),
        previous_check=reading.previous_check if reading else "none",
        files_read=files_read,
        files_changed=ctx.files_changed,
        tests=ctx.tests,
        refused=ctx.refused,
        asked_question=reply.rstrip(" *_`\"')").endswith("?"),
        seconds=round(seconds, 1),
        revision=ctx.revision,
        **prompting_metrics(message, ctx, settings, reading),
    )
    state.write_json(
        "codemap.json",
        update_codemap(state.read_json("codemap.json", {}), settings.workspace, files_read + ctx.files_changed, ctx.files_changed),
    )
    remaining = settings.turn_timeout - seconds - 12.0
    if os.environ.get("GROUNDWORK_EDITOR") == "1" and models is not None and reading is not None and remaining > 1:
        turn = state.turn_number() - 1
        walk, civic = await asyncio.gather(
            asyncio.wait_for(build_walkthrough(models, reading.persona, message, reply, settings.workspace, ctx.files_read), min(60, remaining)),
            asyncio.wait_for(civic_note(models, reading.persona, message, reply, files_read, ctx.files_changed, reading.previous_check), min(45, remaining)),
            return_exceptions=True,
        )
        if isinstance(walk, dict) and walk:
            walk["turn"] = turn
            state.write_json("steps.json", walk)
        elif isinstance(walk, Exception):
            print(f"tutor failed: {walk!r}", file=sys.stderr)
        if isinstance(civic, dict) and civic:
            state.append_jsonl("mayor.jsonl", {"turn": turn, **civic})
        elif isinstance(civic, Exception):
            print(f"mayor failed: {civic!r}", file=sys.stderr)
