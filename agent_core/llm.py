"""OpenAI-compatible Chat Completions for direct Gemini or a configured provider.

Tracing stays disabled so prompts and credentials remain with the configured provider.
"""
from __future__ import annotations

from urllib.parse import urlsplit

from agents import ModelSettings, OpenAIChatCompletionsModel, set_tracing_disabled
from openai import AsyncOpenAI, Timeout

from .config import Settings

set_tracing_disabled(True)


def _base(url: str) -> str:
    clean = url.rstrip("/")
    # Bare origins retain the conventional /v1 default; provider paths are complete.
    return f"{clean}/v1" if not urlsplit(clean).path else clean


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


# Leave room for reasoning tokens as well as the visible reply.
STRONG_SETTINGS = ModelSettings(max_tokens=16000)
FAST_SETTINGS = ModelSettings(max_tokens=4000)
