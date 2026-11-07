"""One user message = one call to run(). The order of agents in a turn:

  1. Persona reader (fast)  → who is this, what do they want, may we edit, what's off-limits
  2. Fixer (strong + tools) → investigates, fixes or explains, in the persona's style
  3. Reviewer (fast, if needed) → shortens an over-long reply, removes success claims the tests didn't confirm
  4. reply printed          → stdout is the user's answer
  5. Cartographer (code)    → codemap.json        ┐ side files for the editor,
     Events (code)          → events.jsonl         │ written after the reply so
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
from typing import Any

from agents.exceptions import MaxTurnsExceeded
from openai import APIConnectionError, AuthenticationError

from .activity import summarise
from .cartographer import update_codemap
from .config import Settings, load_settings
from .mayor import civic_note
from .fixer import build_fixer, history_input
from .llm import Models
from .persona import Reading, fallback, read_persona, update_profile
from .reviewer import reply_is_complete, review, unverified_claim
from .state import State
from .tools import TurnContext
from .tutor import build_walkthrough

NO_MODEL = "I couldn't reach the language model just now, so I haven't looked at or changed anything yet. Please send that again in a moment."
TEACHING_INTENTS = {"explain", "hints", "review_attempt", "question"}
_TRACE_LINE = re.compile(r'^\s*(Traceback \(most recent call last\)|File "[^"]+", line \d+).*$', re.MULTILINE)


def _budget(settings: Settings) -> float:
    return max(60.0, min(settings.turn_timeout - 60.0, 540.0))


async def _turn(settings: Settings, state: State, message: str, ctx: TurnContext, box: dict[str, Any]) -> str:
    if not settings.has_model:
        box["reading"] = fallback(message, state.history(), state.read_json("profile.json", {}))
        return NO_MODEL
    models = Models(settings)
    box["models"] = models
    history = state.history()
    profile = state.read_json("profile.json", {})
    activity = summarise(state.read_json("editor_activity.json", {}))  # editor only; '' when headless
    reading = await read_persona(models, message, history, profile, activity)
    box["reading"] = reading

    ctx.allow_edits = reading.should_edit
    ctx.protected = list(reading.off_limits)
    ctx.destructive_confirmed = reading.destructive_confirmed
    fixer = build_fixer(models, reading, ctx, activity)
    from agents import Runner

    result = await Runner.run(fixer, history_input(history, message), context=ctx, max_turns=60)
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
    if problems:
        continuation = result.to_input_list()
        continuation.append({"role": "user", "content": (
            "Before finishing this turn: " + " ".join(problems)
            + " Earlier conversation notes describe earlier turns, not actions you performed now."
        )})
        result = await Runner.run(fixer, continuation, context=ctx, max_turns=30)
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
    if reading is None:
        return reply
    wants_check = (reading.persona == "beginner" and reading.intent in TEACHING_INTENTS) or (
        reading.persona == "vibe_coder" and bool(ctx.files_changed)
    )
    if wants_check and not reply.rstrip(" *_`\"')").endswith("?"):
        reply += "\n\nCan you tell me in your own words what was going wrong there?"
    return reply


def run(message: str) -> int:
    # One event loop for the whole turn: the model client is tied to the loop it first ran in.
    return asyncio.run(_run(message))


async def _run(message: str) -> int:
    started = time.time()
    settings = load_settings()
    state = State(settings)
    ctx = TurnContext(workspace=settings.workspace)
    box: dict[str, Any] = {}

    try:
        reply = await asyncio.wait_for(_turn(settings, state, message, ctx, box), _budget(settings))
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

    reading: Reading | None = box.get("reading")
    models: Models | None = box.get("models")
    if reading is not None and models is not None and reply and reply != NO_MODEL:
        try:
            reply = await asyncio.wait_for(review(models, reply, reading.persona, ctx), 45)
        except Exception as exc:  # keep the original reply
            print(f"reviewer skipped: {exc!r}", file=sys.stderr)
    reply = _polish(reply, reading, ctx)
    sys.stdout.write(reply + "\n")
    sys.stdout.flush()

    # ---- after the reply: side files (never let these fail the turn) ----
    try:
        await _after(settings, state, message, reply, ctx, reading, box.get("models"), time.time() - started)
    except Exception as exc:
        print(f"side files failed: {exc!r}", file=sys.stderr)
    return 0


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
    )
    state.write_json(
        "codemap.json",
        update_codemap(state.read_json("codemap.json", {}), settings.workspace, files_read + ctx.files_changed, ctx.files_changed),
    )
    if os.environ.get("GROUNDWORK_EDITOR") == "1" and models is not None and reading is not None:
        turn = state.turn_number() - 1
        walk, civic = await asyncio.gather(
            asyncio.wait_for(build_walkthrough(models, reading.persona, message, reply, settings.workspace, ctx.files_read), 60),
            asyncio.wait_for(civic_note(models, reading.persona, message, reply, files_read, ctx.files_changed, reading.previous_check), 45),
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
