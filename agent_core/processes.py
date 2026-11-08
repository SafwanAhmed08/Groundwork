"""Bounded child processes. Cancellation and normal exit both reap their process trees."""
from __future__ import annotations

import asyncio
import os
import signal
import tempfile
from pathlib import Path
from typing import Mapping


async def run_command(args: list[str], *, cwd: Path, env: Mapping[str, str], timeout: float, limit: int = 6000) -> tuple[int, str]:
    # Files avoid unlimited in-memory output and pipes held open by grandchildren.
    with tempfile.TemporaryFile() as output:
        proc = await asyncio.create_subprocess_exec(
            *args, cwd=cwd, env=env, stdout=output, stderr=output,
            start_new_session=os.name != "nt",
        )
        timed_out = False
        try:
            await asyncio.wait_for(proc.wait(), timeout=max(0.05, timeout))
        except asyncio.TimeoutError:
            timed_out = True
        finally:
            if os.name != "nt":
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
            elif proc.returncode is None:
                proc.kill()
            await proc.wait()
        size = output.tell()
        output.seek(0)
        if size > limit:
            head = output.read(limit // 2)
            output.seek(-limit // 2, os.SEEK_END)
            raw = head + b"\n... (output shortened) ...\n" + output.read()
        else:
            raw = output.read()
        text = raw.decode("utf-8", "replace").strip()
        if timed_out:
            text += "\nTests exceeded the time available and were stopped."
        return (-1 if timed_out else int(proc.returncode)), text
