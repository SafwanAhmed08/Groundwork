"""What the user did in the editor since their last message (written by the VS Code extension to
STATE_DIR/groundwork_<session>/editor_activity.json just before it runs ./agent).

Only exists in the editor. Headless judging has none, and everything here is optional.
Shape: {"files": [{"file": "shop/orders.py", "seconds": 130}], "debug_sessions": 1, "debug_seconds": 190,
        "selections": [{"file": "...", "start": 12, "end": 18}]}
"""
from __future__ import annotations

from typing import Any


def _dur(seconds: float) -> str:
    s = int(seconds)
    return f"{s // 60}m{s % 60:02d}s" if s >= 60 else f"{s}s"


def summarise(activity: dict[str, Any]) -> str:
    """One short paragraph for the agents, or '' when there's nothing worth saying."""
    if not isinstance(activity, dict):
        return ""
    parts = []
    files = [f for f in activity.get("files", []) if isinstance(f, dict) and f.get("seconds", 0) >= 10]
    files.sort(key=lambda f: -f.get("seconds", 0))
    if files:
        parts.append("looked at " + ", ".join(f"{f['file']} ({_dur(f['seconds'])})" for f in files[:5]))
    if activity.get("debug_sessions"):
        parts.append(f"ran the debugger {activity['debug_sessions']} time(s) for {_dur(activity.get('debug_seconds', 0))} in total")
    sels = activity.get("selections") or []
    if sels:
        parts.append("selected " + ", ".join(f"{s['file']}:{s['start']}-{s['end']}" for s in sels[:3]))
    if not parts:
        return ""
    return "In the editor since their last message, the user " + "; ".join(parts) + "."
