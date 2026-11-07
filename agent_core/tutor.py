"""Tutor: shapes each reply for the editor. Editor only (GROUNDWORK_EDITOR=1), after the reply is printed, so the
judged stdout is never affected.

Writes steps.json with:
  summary   1-2 sentences: the answer in short (shown first in the panel)
  question  the one question for the user: the reply's own closing question if it has one, else a check question
  steps     a short lesson with exact line ranges, or [] when a lesson isn't worth it (trivial edits, chit-chat)
"""
from __future__ import annotations

import re
import sys
from pathlib import Path
from typing import Any

from agents import Agent, Runner
from pydantic import BaseModel, Field

from .llm import FAST_SETTINGS, Models


class Step(BaseModel):
    title: str = Field(description="Short title, e.g. 'The order code swallows the error'")
    text: str = Field(description="One or two plain sentences explaining these lines")
    file: str = Field(description="File path exactly as given")
    start_line: int
    end_line: int


class Walkthrough(BaseModel):
    summary: str = Field(description="The answer in 1-2 short plain sentences, as if to someone skimming")
    worth_a_lesson: bool = Field(
        description="True only if there is real logic worth walking through. False for trivial edits (adding a "
        "comment, renaming), chit-chat, or a reply that is already a one-liner"
    )
    steps: list[Step] = Field(description="2-5 steps if worth_a_lesson, otherwise empty")
    check_question: str = Field(description="One question that checks the user understood, or empty if not worth asking")
    minutes: int = Field(description="Rough minutes to go through the lesson")


INSTRUCTIONS = """You shape a coding assistant's answer for an editor panel.
- summary: the answer in 1-2 short sentences. Lead with the conclusion. Plain words.
- worth_a_lesson: be strict. Small edits, confirmations and chit-chat don't get a lesson.
- steps: if worth_a_lesson, 2-5 steps in the order the code runs. Each step points at real lines from the code
  excerpts (use those exact paths and line numbers) and adds something the summary doesn't say. Don't repeat the
  summary as a step.
- Match the persona: plain words for a beginner, terse for an engineer."""

_SENTENCE_BREAK = re.compile(r"(?<=[.!?])\s+|\n+")  # a dot inside `FakeGateway.submit` is not a sentence break
_LABEL = re.compile(r"^(quick check|check|question|over to you)\s*:\s*", re.IGNORECASE)


def reply_question(reply: str) -> str:
    """The reply's closing question (its whole last sentence), if it ends with one."""
    text = reply.strip().rstrip(" *_`\"')")
    if not text.endswith("?"):
        return ""
    last = _SENTENCE_BREAK.split(text)[-1].strip(" *_")
    return _LABEL.sub("", last)


def _excerpts(workspace: Path, files_read: dict[str, list[tuple[int, int]]]) -> str:
    blocks = []
    for rel, ranges in list(files_read.items())[:8]:
        try:
            lines = (workspace / rel).read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            continue
        start = max(1, min(r[0] for r in ranges) - 3)
        end = min(len(lines), max(r[1] for r in ranges) + 3, start + 160)
        body = "\n".join(f"{i}| {lines[i - 1]}" for i in range(start, end + 1))
        blocks.append(f"=== {rel} ===\n{body}")
    return "\n\n".join(blocks)


def _steps(w: Walkthrough, workspace: Path, files_read: dict[str, list[tuple[int, int]]]) -> list[dict[str, Any]]:
    known = {p.replace("\\", "/") for p in files_read}
    steps = []
    for s in w.steps:
        rel = s.file.replace("\\", "/").strip()
        while rel.startswith("./"):
            rel = rel[2:]
        if rel not in known:  # the model sometimes drops a folder: match on the file name
            rel = next((k for k in known if k.endswith("/" + rel) or k == rel), rel)
        path = workspace / rel
        if not path.is_file():
            continue
        n = len(path.read_text(encoding="utf-8", errors="replace").splitlines())
        start = max(1, min(s.start_line, n))
        end = max(start, min(s.end_line, n))
        steps.append({"title": s.title, "text": s.text, "anchor": {"file": rel, "start": start, "end": end}})
    return steps


async def build_walkthrough(models: Models, persona: str, message: str, reply: str, workspace: Path, files_read: dict[str, list[tuple[int, int]]]) -> dict[str, Any] | None:
    agent = Agent(name="Tutor", instructions=INSTRUCTIONS, model=models.fast, model_settings=FAST_SETTINGS, output_type=Walkthrough)
    excerpts = _excerpts(workspace, files_read) if files_read else "(no code was read this turn)"
    prompt = f"Persona: {persona}\n\nUser asked:\n{message}\n\nAssistant answered:\n{reply}\n\nCode excerpts:\n{excerpts}"
    result = await Runner.run(agent, prompt, max_turns=1)
    w = result.final_output
    if not isinstance(w, Walkthrough):
        print(f"tutor: nothing returned ({type(w).__name__})", file=sys.stderr)
        return None
    steps = _steps(w, workspace, files_read) if (w.worth_a_lesson and files_read) else []
    if w.worth_a_lesson and files_read and not steps:
        print(f"tutor: none of {len(w.steps)} steps pointed at a real file: {[s.file for s in w.steps]}", file=sys.stderr)
    if len(steps) < 2:
        steps = []  # a one-step "lesson" isn't one
    # One question at a time: the reply's own closing question wins over a separate check question.
    own = reply_question(reply)
    return {
        "summary": w.summary.strip(),
        "question": own or (w.check_question.strip() if steps else ""),
        "steps": steps,
        "check_question": "" if own else w.check_question,  # kept for older editor builds
        "minutes": max(1, w.minutes),
    }
