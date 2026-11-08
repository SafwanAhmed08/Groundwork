"""Gemini through the InstaLily gateway, wired into the OpenAI Agents SDK.

"OpenAI" here is only the library and the API style. Every call goes to MODEL_BASE_URL (the gateway).
Tracing is off: it would try to reach OpenAI's servers, which are blocked (and logged) in the sandbox.
"""
from __future__ import annotations

from agents import ModelSettings, OpenAIChatCompletionsModel, set_tracing_disabled
from openai import AsyncOpenAI, Timeout

from .config import Settings

set_tracing_disabled(True)


def _base(url: str) -> str:
    clean = url.rstrip("/")
    return clean if clean.endswith("/v1") else f"{clean}/v1"


class Models:
    def __init__(self, settings: Settings) -> None:
        self.client = AsyncOpenAI(
            base_url=_base(settings.base_url),
            api_key=settings.api_key or "missing",
            max_retries=2,
            timeout=Timeout(90.0, connect=10.0),
        )
        self.strong_name, self.fast_name = settings.model_strong, settings.model_fast  # for cost estimates
        self.strong = OpenAIChatCompletionsModel(model=settings.model_strong, openai_client=self.client)
        self.fast = OpenAIChatCompletionsModel(model=settings.model_fast, openai_client=self.client)


# max_tokens includes Gemini's thinking tokens on this gateway, so keep it generous.
STRONG_SETTINGS = ModelSettings(max_tokens=16000)
FAST_SETTINGS = ModelSettings(max_tokens=4000)
