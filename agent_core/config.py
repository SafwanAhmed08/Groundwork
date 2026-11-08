"""Settings from the environment, with the agent's .env as a local fallback.

Environment variables, including explicitly empty values, always win over .env.
"""
from __future__ import annotations

import os
import re
import math
import tempfile
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# ESTIMATES ONLY: USD per 1M tokens, per model name, for the "prompting cost" metric (docs/metrics.md).
# Historical strong/fast aliases remain for saved sessions. Current Gemini estimates use
# standard short-context rates; billing tiers, caching and future price changes may differ.
DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai/"
DEFAULT_STRONG_MODEL = "gemini-3.1-pro-preview"
DEFAULT_FAST_MODEL = "gemini-3.8-flash"

PRICES_PER_1M_USD: dict[str, dict[str, float]] = {
    "gemini-3.1-pro-preview": {"input": 2.00, "output": 12.00},
    "gemini-3.8-flash": {"input": 0.75, "output": 3.75},
    "strong": {"input": 1.25, "output": 10.00},
    "fast": {"input": 0.30, "output": 2.50},
    "gemini-2.5-pro": {"input": 1.25, "output": 10.00},
    "gemini-2.5-flash": {"input": 0.30, "output": 2.50},
    "default": {"input": 1.25, "output": 10.00},
}


def estimate_cost_usd(model: str, tokens_in: int, tokens_out: int) -> float:
    """Estimated USD for one call, from PRICES_PER_1M_USD (falls back to the `default` row)."""
    p = PRICES_PER_1M_USD.get(model) or PRICES_PER_1M_USD["default"]
    return (tokens_in * p["input"] + tokens_out * p["output"]) / 1_000_000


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

    def get(name: str, default: str = "") -> str:
        # Even an explicitly empty variable wins over the development .env.
        # Never take credentials or workspace paths from the project being inspected.
        return os.environ.get(name, file_env.get(name, default)).strip()

    try:
        turn_timeout = float(get("TURN_TIMEOUT_SEC", "600"))
    except ValueError:
        turn_timeout = 600.0
    if not math.isfinite(turn_timeout) or turn_timeout <= 0:
        turn_timeout = 600.0
    return Settings(
        workspace=(Path(workspace).expanduser() if workspace is not None else Path(get("WORKSPACE", os.getcwd()))).resolve(),
        state_dir=(Path(state_dir).expanduser() if state_dir is not None else Path(get("STATE_DIR") or str(Path(tempfile.gettempdir()) / "groundwork-state"))).resolve(),
        session_id=session_id if session_id is not None else get("SESSION_ID", "default"),
        base_url=get("MODEL_BASE_URL", DEFAULT_BASE_URL),
        api_key=get("MODEL_API_KEY"),
        model_strong=get("MODEL_NAME", DEFAULT_STRONG_MODEL),
        model_fast=get("MODEL_NAME_FAST", DEFAULT_FAST_MODEL),
        turn_timeout=turn_timeout,
    )
