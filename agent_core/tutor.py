"""Tutor: turns what happened this turn into a short step-by-step walkthrough with exact line ranges.

Writes steps.json for the editor (highlights + step panel). Runs after the reply is printed, and only when the
editor asked for it (GROUNDWORK_EDITOR=1), so headless judging isn't slowed down.
"""
from __future__ import annotations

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
    steps: list[Step]
    check_question: str = Field(description="One question that checks the user understood")
    minutes: int = Field(description="Rough minutes to go through it")


INSTRUCTIONS = """You turn a coding assistant's answer into a short guided walkthrough of the code, for the editor.
2-5 steps, in the order the code runs. Each step points at real lines from the code excerpts you are given (use those
exact paths and line numbers). Match the persona: plain words for a beginner, terse for an engineer."""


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


async def build_walkthrough(models: Models, persona: str, message: str, reply: str, workspace: Path, files_read: dict[str, list[tuple[int, int]]]) -> dict[str, Any] | None:
    if not files_read:
        print("tutor: skipped, no code was read this turn", file=sys.stderr)
        return None
    agent = Agent(name="Tutor", instructions=INSTRUCTIONS, model=models.fast, model_settings=FAST_SETTINGS, output_type=Walkthrough)
    prompt = f"Persona: {persona}\n\nUser asked:\n{message}\n\nAssistant answered:\n{reply}\n\nCode excerpts:\n{_excerpts(workspace, files_read)}"
    result = await Runner.run(agent, prompt, max_turns=1)
    w = result.final_output
    if not isinstance(w, Walkthrough):
        print(f"tutor: no walkthrough returned ({type(w).__name__})", file=sys.stderr)
        return None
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
    if not steps:
        print(f"tutor: none of {len(w.steps)} steps pointed at a real file: {[s.file for s in w.steps]}", file=sys.stderr)
        return None
    # One question at a time: if the reply already ends with a question, the lesson doesn't add another.
    reply_asks = reply.rstrip(" *_`\"')\n").endswith("?")
    return {"steps": steps, "check_question": "" if reply_asks else w.check_question, "minutes": max(1, w.minutes)}
