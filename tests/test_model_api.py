"""Request-level provider checks using dummy credentials and an in-memory HTTP transport."""
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'vendor'))
sys.path.insert(0, str(ROOT))

import httpx
from openai import AsyncOpenAI
from agents.models.interface import ModelTracing
from agent_core import config, llm


class ProviderSettingsTests(unittest.TestCase):
    def test_direct_defaults_require_a_user_key(self):
        with tempfile.TemporaryDirectory() as tmp:
            with patch.object(config, 'ROOT', Path(tmp)), patch.dict(os.environ, {}, clear=True):
                settings = config.load_settings()
                self.assertEqual(settings.base_url, config.DEFAULT_BASE_URL)
                self.assertEqual(settings.model_strong, config.DEFAULT_STRONG_MODEL)
                self.assertEqual(settings.model_fast, config.DEFAULT_FAST_MODEL)
                self.assertFalse(settings.has_model)
            with patch.object(config, 'ROOT', Path(tmp)), patch.dict(os.environ, {'MODEL_API_KEY': 'dummy'}, clear=True):
                self.assertTrue(config.load_settings().has_model)

    def test_provider_paths_are_preserved(self):
        for url, expected in (
            ('https://example.invalid', 'https://example.invalid/v1'),
            ('https://example.invalid/', 'https://example.invalid/v1'),
            ('https://example.invalid/v1/', 'https://example.invalid/v1'),
            (config.DEFAULT_BASE_URL, config.DEFAULT_BASE_URL.rstrip('/')),
            ('https://example.invalid/custom/api/', 'https://example.invalid/custom/api'),
        ):
            with self.subTest(url=url):
                self.assertEqual(llm._base(url), expected)


class ProviderRequestTests(unittest.IsolatedAsyncioTestCase):
    async def test_sdk_uses_direct_path_bearer_key_and_concrete_models(self):
        requests = []

        def respond(request):
            requests.append(request)
            payload = json.loads(request.content)
            return httpx.Response(200, json={
                'id': 'dummy-completion', 'object': 'chat.completion', 'created': 0,
                'model': payload['model'],
                'choices': [{'index': 0, 'message': {'role': 'assistant', 'content': 'No files changed.'},
                             'finish_reason': 'stop'}],
                'usage': {'prompt_tokens': 1, 'completion_tokens': 1, 'total_tokens': 2},
            })

        http_client = httpx.AsyncClient(transport=httpx.MockTransport(respond))

        def client(**kwargs):
            return AsyncOpenAI(**kwargs, http_client=http_client)

        with tempfile.TemporaryDirectory() as tmp:
            with patch.object(config, 'ROOT', Path(tmp)), patch.dict(os.environ, {'MODEL_API_KEY': 'dummy-google-key'}, clear=True):
                settings = config.load_settings()
            with patch.object(llm, 'AsyncOpenAI', side_effect=client):
                models = llm.Models(settings)
            try:
                for model in (models.strong, models.fast):
                    await model.get_response(
                        system_instructions='Answer briefly.', input='Hello', model_settings=llm.FAST_SETTINGS,
                        tools=[], output_schema=None, handoffs=[], tracing=ModelTracing.DISABLED,
                    )
            finally:
                await models.client.close()
        self.assertEqual(len(requests), 2)
        for request, name in zip(requests, (config.DEFAULT_STRONG_MODEL, config.DEFAULT_FAST_MODEL)):
            self.assertEqual(str(request.url), config.DEFAULT_BASE_URL + 'chat/completions')
            self.assertEqual(request.headers['authorization'], 'Bearer dummy-google-key')
            self.assertEqual(json.loads(request.content)['model'], name)

    async def test_gemini_tool_thought_signature_survives_the_agent_loop(self):
        from agents import Agent, Runner, function_tool
        requests = []

        @function_tool
        def project_name() -> str:
            return 'demo'

        def respond(request):
            payload = json.loads(request.content)
            requests.append(payload)
            message = {'role': 'assistant', 'content': 'The project is demo.'}
            if len(requests) == 1:
                message = {'role': 'assistant', 'content': None, 'tool_calls': [{
                    'id': 'call_project', 'type': 'function',
                    'function': {'name': 'project_name', 'arguments': '{}'},
                    'extra_content': {'google': {'thought_signature': 'dummy-signature'}},
                }]}
            return httpx.Response(200, json={
                'id': 'dummy-completion', 'object': 'chat.completion', 'created': 0,
                'model': payload['model'],
                'choices': [{'index': 0, 'message': message,
                             'finish_reason': 'tool_calls' if len(requests) == 1 else 'stop'}],
                'usage': {'prompt_tokens': 1, 'completion_tokens': 1, 'total_tokens': 2},
            })

        http_client = httpx.AsyncClient(transport=httpx.MockTransport(respond))
        with tempfile.TemporaryDirectory() as tmp:
            with patch.object(config, 'ROOT', Path(tmp)), patch.dict(os.environ, {'MODEL_API_KEY': 'dummy-google-key'}, clear=True):
                settings = config.load_settings()
            with patch.object(llm, 'AsyncOpenAI', side_effect=lambda **kw: AsyncOpenAI(**kw, http_client=http_client)):
                models = llm.Models(settings)
            try:
                result = await Runner.run(Agent(name='Provider check', model=models.strong,
                                               tools=[project_name], model_settings=llm.STRONG_SETTINGS),
                                          'What is the project name?')
            finally:
                await models.client.close()
        self.assertEqual(result.final_output, 'The project is demo.')
        self.assertEqual(len(requests), 2)
        replayed = next(m for m in requests[1]['messages'] if m.get('tool_calls'))
        self.assertEqual(replayed['tool_calls'][0]['extra_content']['google']['thought_signature'], 'dummy-signature')
        self.assertTrue(any(m.get('role') == 'tool' and m['content'] == 'demo' for m in requests[1]['messages']))
