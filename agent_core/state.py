"""Everything the agent remembers between messages lives in STATE_DIR (each message is a fresh process).

Files (all per session):
  history.json   compact conversation: user text, our reply, and notes on what we read/changed
  profile.json   the learner profile kept by the persona reader
  steps.json     the latest step-by-step walkthrough (read by the editor to highlight code)
  codemap.json   files, functions and calls we have seen (read by the editor for flowcharts)
  events.jsonl   one line per thing that happened (read by the editor for points and the city)
"""
from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any

from .config import Settings


class State:
    def __init__(self, settings: Settings) -> None:
        self.dir = settings.state_dir / f"groundwork_{settings.safe_session}"
        self.dir.mkdir(parents=True, exist_ok=True)

    def path(self, name: str) -> Path:
        return self.dir / name

    def read_json(self, name: str, default: Any) -> Any:
        try:
            return json.loads(self.path(name).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return default

    def write_json(self, name: str, data: Any) -> None:
        tmp = self.path(name + ".tmp")
        try:
            tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
            tmp.replace(self.path(name))
        except OSError:
            pass

    def append_event(self, kind: str, **data: Any) -> None:
        self.append_jsonl("events.jsonl", {"t": round(time.time(), 3), "kind": kind, **data})

    def append_jsonl(self, name: str, record: dict[str, Any]) -> None:
        try:
            with self.path(name).open("a", encoding="utf-8") as f:
                f.write(json.dumps(record, ensure_ascii=False) + "\n")
        except OSError:
            pass

    # ---- conversation history ----

    def history(self) -> list[dict[str, Any]]:
        data = self.read_json("history.json", [])
        return [t for t in data if isinstance(t, dict)] if isinstance(data, list) else []

    def save_turn(self, user: str, reply: str, notes: dict[str, Any]) -> None:
        number = self.turn_number()
        hist = self.history()
        hist.append({"user": user, "reply": reply, "notes": notes, "t": round(time.time(), 3)})
        self.write_json("history.json", hist[-40:])
        self.write_json("session.json", {"turns": number})

    def turn_number(self) -> int:
        session = self.read_json("session.json", {})
        turns = session.get("turns") if isinstance(session, dict) else None
        return (turns if isinstance(turns, int) and turns >= 0 else len(self.history())) + 1
