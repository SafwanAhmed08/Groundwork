"""ACP mode: one long-running process speaking the Agent Client Protocol (JSON-RPC over stdio), for JetBrains Air.

Started by `./agent --acp`. Local use only: the judged image never runs this and does not ship the ACP SDK
(requirements-acp.txt is installed into vendor/ by hand). Based on the SDK's examples/echo_agent.py (0.12.x).

  new_session  workspace = the cwd Air sends, state = ~/.groundwork/acp/<session id>
  prompt       text blocks joined -> main.handle() -> one agent message chunk -> stop_reason end_turn
               side files are written after the chunk is sent, as in the CLI

stdout carries protocol messages only. Before anything else runs, the real stdout is duplicated for the protocol and
fd 1 / sys.stdout are pointed at stderr, so a stray print (ours, a library's or a child process's) cannot corrupt it.
"""
from __future__ import annotations

import asyncio
import logging
import os
import sys
from pathlib import Path
from typing import Any
from uuid import uuid4

from acp import (
    Agent,
    InitializeResponse,
    NewSessionResponse,
    PromptResponse,
    RequestError,
    run_agent,
    text_block,
    update_agent_message,
)
from acp.interfaces import Client
from acp.schema import (
    AudioContentBlock,
    ClientCapabilities,
    EmbeddedResourceContentBlock,
    HttpMcpServer,
    ImageContentBlock,
    Implementation,
    McpServerStdio,
    ResourceContentBlock,
    SseMcpServer,
    TextContentBlock,
)

STATE_ROOT = Path.home() / ".groundwork" / "acp"
log = logging.getLogger("groundwork.acp")


def _text_of(block: Any) -> str:
    if isinstance(block, dict):
        kind, text = block.get("type", "text"), block.get("text")
    else:
        kind, text = getattr(block, "type", "text"), getattr(block, "text", None)
    return text if kind == "text" and isinstance(text, str) else ""


class GroundworkAgent(Agent):
    _conn: Client

    def __init__(self) -> None:
        self._sessions: dict[str, Path] = {}  # session id -> workspace
        self._running: dict[str, asyncio.Task[str]] = {}

    def on_connect(self, conn: Client) -> None:
        self._conn = conn

    async def initialize(
        self,
        protocol_version: int,
        client_capabilities: ClientCapabilities | None = None,
        client_info: Implementation | None = None,
        **kwargs: Any,
    ) -> InitializeResponse:
        return InitializeResponse(protocol_version=protocol_version)

    async def new_session(
        self,
        cwd: str,
        additional_directories: list[str] | None = None,
        mcp_servers: list[HttpMcpServer | SseMcpServer | McpServerStdio] | None = None,
        **kwargs: Any,
    ) -> NewSessionResponse:
        session_id = uuid4().hex
        self._sessions[session_id] = Path(cwd)
        log.info("new session %s in %s", session_id, cwd)
        return NewSessionResponse(session_id=session_id)

    async def prompt(
        self,
        session_id: str,
        prompt: list[
            TextContentBlock
            | ImageContentBlock
            | AudioContentBlock
            | ResourceContentBlock
            | EmbeddedResourceContentBlock
        ],
        **kwargs: Any,
    ) -> PromptResponse:
        workspace = self._sessions.get(session_id)
        if workspace is None:
            raise RequestError.invalid_params({"sessionId": session_id, "reason": "unknown session"})
        message = "\n".join(t for t in (_text_of(b) for b in prompt) if t)

        from .config import load_settings  # imported here: the Agents SDK takes a couple of seconds to load
        from .main import Turn, handle, write_side_files

        settings = load_settings(workspace=workspace, state_dir=STATE_ROOT / session_id, session_id=session_id)
        turn = Turn(message, settings)
        task = asyncio.ensure_future(handle(turn))
        self._running[session_id] = task
        try:
            reply = await task
        except asyncio.CancelledError:
            return PromptResponse(stop_reason="cancelled")
        finally:
            self._running.pop(session_id, None)

        await self._conn.session_update(session_id=session_id, update=update_agent_message(text_block(reply)))
        await write_side_files(turn)
        return PromptResponse(stop_reason="end_turn")

    async def cancel(self, session_id: str, **kwargs: Any) -> None:
        task = self._running.get(session_id)
        if task is not None:
            task.cancel()


class _WriteProtocol(asyncio.BaseProtocol):
    """Flow control for the protocol pipe (what asyncio.StreamWriter.drain() waits on)."""

    def __init__(self) -> None:
        self._paused = False
        self._waiter: asyncio.Future[None] | None = None

    def pause_writing(self) -> None:
        self._paused = True

    def resume_writing(self) -> None:
        self._paused = False
        if self._waiter is not None and not self._waiter.done():
            self._waiter.set_result(None)
        self._waiter = None

    async def _drain_helper(self) -> None:
        if self._paused:
            self._waiter = asyncio.get_running_loop().create_future()
            await self._waiter


class _FileTransport(asyncio.WriteTransport):
    """Synchronous writes, for when stdout is a regular file (asyncio pipe transports refuse those)."""

    def __init__(self, out: Any) -> None:
        super().__init__()
        self._out, self._closing = out, False

    def write(self, data: bytes) -> None:
        if not self._closing:
            self._out.write(data)
            self._out.flush()

    def is_closing(self) -> bool:
        return self._closing

    def close(self) -> None:
        self._closing = True

    def can_write_eof(self) -> bool:
        return False


async def _serve(protocol_out: Any) -> None:
    loop = asyncio.get_running_loop()
    reader = asyncio.StreamReader(limit=50 * 1024 * 1024)
    await loop.connect_read_pipe(lambda: asyncio.StreamReaderProtocol(reader), sys.stdin)
    write_protocol = _WriteProtocol()
    try:
        transport, _ = await loop.connect_write_pipe(lambda: write_protocol, protocol_out)
    except ValueError:
        transport = _FileTransport(protocol_out)
    writer = asyncio.StreamWriter(transport, write_protocol, None, loop)
    # run_agent's naming is from the client's side: input_stream is what we write, output_stream what we read.
    await run_agent(GroundworkAgent(), input_stream=writer, output_stream=reader)


def main() -> int:
    logging.basicConfig(stream=sys.stderr, level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")
    if os.name == "nt":  # no fd juggling on Windows: the SDK's own stdio streams use sys.stdout directly
        asyncio.run(run_agent(GroundworkAgent()))
        return 0
    sys.stdout.flush()
    protocol_out = os.fdopen(os.dup(1), "wb", buffering=0)
    os.dup2(2, 1)  # fd 1 (inherited by child processes too) now goes to stderr
    sys.stdout = sys.stderr
    try:
        asyncio.run(_serve(protocol_out))
    except KeyboardInterrupt:
        pass
    return 0
