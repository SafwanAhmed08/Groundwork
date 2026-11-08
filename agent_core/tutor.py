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
from typing import Any, Literal

from agents import Agent, Runner
from pydantic import BaseModel, Field

from .config import load_settings
from .llm import FAST_SETTINGS, Models
from .state import State


class Step(BaseModel):
    title: str = Field(description="Short title, e.g. 'The order code swallows the error'")
    text: str = Field(description="One or two plain sentences explaining these lines")
    file: str = Field(description="File path exactly as given")
    start_line: int
    end_line: int


class Place(BaseModel):
    label: str = Field(description="2-5 words naming this place, e.g. 'load_user' or 'retries the request'")
    file: str = Field(description="File path exactly as given")
    start_line: int
    end_line: int


class Walkthrough(BaseModel):
    show: Literal["flow", "links", "where", "none"] = Field(
        description="flow: they ask how something runs, what happens when, or the sequence. links: how things are "
        "connected, who calls or uses or imports what. where: where one thing lives. none: anything else"
    )
    trail: list[Place] = Field(
        description="When show is not none: the places to light up in the code, at most 8. flow: in the order the code "
        "runs, entry point first. links: the definition first, then each place that calls or uses it. where: just that "
        "one place. Empty when show is none"
    )
    summary: str = Field(description="The answer in 1-2 short plain sentences, as if to someone skimming")
    worth_a_lesson: bool = Field(
        description="True only if there is real logic worth walking through. False for trivial edits (adding a "
        "comment, renaming), chit-chat, or a reply that is already a one-liner"
    )
    steps: list[Step] = Field(description="2-6 steps if worth_a_lesson, otherwise empty")
    check_question: str = Field(description="One question that checks the user understood, or empty if not worth asking")
    minutes: int = Field(description="Rough minutes to go through the lesson")


INSTRUCTIONS = """You shape a coding assistant's answer for an editor panel. The assistant's reply may be short; your
lesson is where the person actually learns how the code works.
- summary: the answer in 1-2 short sentences. Lead with the conclusion. Plain words.
- worth_a_lesson: TRUE whenever the person asks to understand the code: explain, walk me through, how does this work,
  show me the flow, why is it built this way, "can you explain further". This holds even if the reply is one line.
  FALSE only for small edits, thanks and chit-chat, or a plain fact lookup ("is it a 404?").
- steps: the lesson itself, in the order the code runs, built from the code excerpts (not just from the reply). Each
  step points at real lines (use those exact paths and line numbers) and teaches something the summary doesn't say:
  what this part does, what it hands to the next part, and why it is built that way. For a "flow" question, follow the
  call path from the entry point to the end. Don't repeat the summary as a step.
- Depth follows the persona:
  beginner: 4-6 small steps, everyday words, explain any term in a few words.
  engineer: 3-4 tight steps. Name the calls and the design trade-off. No hand-holding.
  vibe_coder: 3 steps: what it does, where it lives, what could break if they change it.
- show and trail: independent of the lesson. If the person wants to SEE how things run or connect, fill trail even when
  worth_a_lesson is false, so the editor can light up those places. Use only real lines from the code excerpts. Give each
  place a short label. Use the known calls list to get links and order right. A fix, a thank-you or a concept question
  with no specific code gets show = none and an empty trail.
- check_question: one question that tests understanding, pitched to the persona (beginner: "in your own words…";
  engineer: a trade-off question; vibe_coder: spot the risk). Empty if there is no lesson."""

# Words that mean "teach me", so a lesson is expected whatever the persona or reply length.
_TEACH = re.compile(
    r"\b(explain|walk me through|walkthrough|tutorial|teach|how does|how do|how it works|how the code|flow|"
    r"show me how|understand|further|in detail|step by step|why is|why does)\b",
    re.IGNORECASE,
)
# Words that mean "show me how things run or connect", so the Tutor gets code to point at even if none was read.
_SHOW = re.compile(
    r"\b(flow|connected|connect|connection|depends?|dependenc\w+|calls?|called|uses?|used|imports?|where is|where are|"
    r"related|relationship|architecture|what happens when|trace|sequence|path)\b",
    re.IGNORECASE,
)
_PY_PATH = re.compile(r"[\w./\\-]+\.(?:py|ts|js|go|rs|java)\b")

_SENTENCE_BREAK = re.compile(r"(?<=[.!?])\s+|\n+")  # a dot inside `Client.send` is not a sentence break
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
        path = (workspace / rel).resolve()
        try:
            rel = path.relative_to(workspace.resolve()).as_posix()
        except ValueError:
            continue
        if rel not in known or not path.is_file():
            continue
        n = len(path.read_text(encoding="utf-8", errors="replace").splitlines())
        start = max(1, min(s.start_line, n))
        end = max(start, min(s.end_line, n))
        steps.append({"title": s.title, "text": s.text, "anchor": {"file": rel, "start": start, "end": end}})
    return steps


def _fallback_sources(workspace: Path, message: str, reply: str) -> dict[str, list[tuple[int, int]]]:
    """Code to teach from when the agent read nothing this turn (it answered from memory of earlier turns):
    files named in the message or reply, then the files this session has visited most (the code map)."""
    wanted: list[str] = []
    for text in (message, reply):
        for m in _PY_PATH.findall(text):
            rel = m.replace("\\", "/").lstrip("./")
            if rel not in wanted and (workspace / rel).is_file():
                wanted.append(rel)
    try:
        files = State(load_settings()).read_json("codemap.json", {}).get("files", {})
    except Exception:  # the map is a nice-to-have
        files = {}
    for rel, entry in sorted(files.items(), key=lambda kv: -int(kv[1].get("visits", 0))):
        if rel not in wanted and (workspace / rel).is_file():
            wanted.append(rel)
    out: dict[str, list[tuple[int, int]]] = {}
    for rel in wanted[:6]:
        try:
            n = len((workspace / rel).read_text(encoding="utf-8", errors="replace").splitlines())
        except OSError:
            continue
        out[rel] = [(1, max(1, n))]
    return out


def _known_calls(sources: dict[str, list[tuple[int, int]]]) -> str:
    """Calls between functions in the files in play, from the code map (free, exact). Helps order a flow."""
    try:
        edges = State(load_settings()).read_json("codemap.json", {}).get("edges", [])
    except Exception:
        return ""
    files = set(sources)
    rows = [f"{e['from']} -> {e['to']}" for e in edges if e.get("from", "").split(":")[0] in files and e.get("to", "").split(":")[0] in files]
    return "\n".join(rows[:40])


def _trail(w: "Walkthrough", workspace: Path, sources: dict[str, list[tuple[int, int]]]) -> list[dict[str, Any]]:
    """The places to light up, resolved to real files and clamped to real lines. Drops anything that doesn't exist."""
    if w.show == "none":
        return []
    known = {p.replace("\\", "/") for p in sources}
    out: list[dict[str, Any]] = []
    for pl in w.trail[:8]:
        rel = pl.file.replace("\\", "/").strip()
        while rel.startswith("./"):
            rel = rel[2:]
        if rel not in known:
            rel = next((k for k in known if k.endswith("/" + rel) or k == rel), rel)
        path = (workspace / rel).resolve()
        try:
            rel = path.relative_to(workspace.resolve()).as_posix()
        except ValueError:
            continue
        if rel not in known or not path.is_file():
            continue
        n = len(path.read_text(encoding="utf-8", errors="replace").splitlines())
        start = max(1, min(pl.start_line, n))
        end = max(start, min(pl.end_line, n))
        item = {"label": pl.label.strip()[:60], "anchor": {"file": rel, "start": start, "end": end}}
        if item["anchor"] not in [o["anchor"] for o in out]:
            out.append(item)
    # one place is enough to answer "where is X"; a flow or a set of links needs at least two
    return out if len(out) >= (1 if w.show == "where" else 2) else []


async def build_walkthrough(models: Models, persona: str, message: str, reply: str, workspace: Path, files_read: dict[str, list[tuple[int, int]]]) -> dict[str, Any] | None:
    agent = Agent(name="Tutor", instructions=INSTRUCTIONS, model=models.fast, model_settings=FAST_SETTINGS, output_type=Walkthrough)
    wants_teaching = bool(_TEACH.search(message))
    wants_map = bool(_SHOW.search(message))
    # No code read this turn is no reason to skip a lesson the person asked for: teach from the files in play.
    sources = files_read or (_fallback_sources(workspace, message, reply) if (wants_teaching or wants_map) else {})
    excerpts = _excerpts(workspace, sources) if sources else "(no code was read this turn)"
    ask = "\n(They are asking to understand the code, so worth_a_lesson should be true.)" if wants_teaching else ""
    calls = _known_calls(sources) if sources else ""
    known = f"\n\nKnown calls between these files:\n{calls}" if calls else ""
    prompt = f"Persona: {persona}\n\nUser asked:\n{message}{ask}\n\nAssistant answered:\n{reply}\n\nCode excerpts:\n{excerpts}{known}"
    result = await Runner.run(agent, prompt, max_turns=1)
    w = result.final_output
    if not isinstance(w, Walkthrough):
        print(f"tutor: nothing returned ({type(w).__name__})", file=sys.stderr)
        return None
    steps = _steps(w, workspace, sources) if (w.worth_a_lesson and sources) else []
    if w.worth_a_lesson and sources and not steps:
        print(f"tutor: none of {len(w.steps)} steps pointed at a real file: {[s.file for s in w.steps]}", file=sys.stderr)
    if len(steps) < 2:
        steps = []  # a one-step "lesson" isn't one
    trail = _trail(w, workspace, sources) if sources else []
    # One question at a time: the reply's own closing question wins over a separate check question.
    own = reply_question(reply)
    return {
        "summary": w.summary.strip(),
        "question": own or (w.check_question.strip() if steps else ""),
        "steps": steps,
        "show": w.show if trail else "none",
        "trail": trail,
        "check_question": "" if own else w.check_question,  # kept for older editor builds
        "minutes": max(1, w.minutes),
    }
