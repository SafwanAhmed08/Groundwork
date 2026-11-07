"""Settings from the environment (the harness) with a .env file as fallback for local runs.

Environment variables always win over .env, as the contract requires. Never hard-code keys or providers.
"""
from __future__ import annotations

import os
import re
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def _load_env_file(path: Path) -> dict[str, str]:
    out: dict[str, str] = {}
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return out
    for raw in lines:
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[len("export "):].strip()
        key, sep, value = line.partition("=")
        if not sep:
            continue
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        if key.strip():
            out[key.strip()] = value
    return out


@dataclass(frozen=True)
class Settings:
    workspace: Path
    state_dir: Path
    session_id: str
    base_url: str
    api_key: str
    model_strong: str
    model_fast: str
    turn_timeout: float

    @property
    def has_model(self) -> bool:
        return bool(self.base_url and self.api_key)

    @property
    def safe_session(self) -> str:
        return re.sub(r"[^A-Za-z0-9_.-]+", "_", self.session_id).strip("_") or "default"


def load_settings(
    workspace: str | Path | None = None,
    state_dir: str | Path | None = None,
    session_id: str | None = None,
) -> Settings:
    """Build settings from env/.env. The three overrides let one long-running process (ACP mode) serve sessions
    with different project folders; anything left as None comes from WORKSPACE / STATE_DIR / SESSION_ID as before."""
    file_env = _load_env_file(ROOT / ".env")
    file_env.update(_load_env_file(Path.cwd() / ".env"))

    def get(name: str, default: str = "") -> str:
        return (os.environ.get(name) or file_env.get(name) or default).strip()

    try:
        turn_timeout = float(get("TURN_TIMEOUT_SEC", "600"))
    except ValueError:
        turn_timeout = 600.0
    return Settings(
        workspace=(Path(workspace).expanduser() if workspace is not None else Path(get("WORKSPACE", os.getcwd()))).resolve(),
        state_dir=(Path(state_dir).expanduser() if state_dir is not None else Path(get("STATE_DIR", "."))).resolve(),
        session_id=session_id if session_id is not None else get("SESSION_ID", "default"),
        base_url=get("MODEL_BASE_URL"),
        api_key=get("MODEL_API_KEY"),
        model_strong=get("MODEL_NAME", "strong"),
        model_fast=get("MODEL_NAME_FAST", "fast"),
        turn_timeout=turn_timeout,
    )
