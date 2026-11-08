"""Full command/SDK/tool sessions against a deterministic loopback model simulator.

Uses dummy credentials only; no external service or sample-pack implementation.
Run with .venv/bin/python -B -m unittest discover -s tests -v (pytest installed in .venv).
"""
from __future__ import annotations

import contextlib
import http.server
import json
import os
import signal
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def persona(**overrides):
    return {"persona": "engineer", "confidence": 0.95, "intent": "fix", "should_edit": True,
            "off_limits": [], "destructive_confirmed": False, "previous_check": "none", "signals": [],
            "learning_note": "Prefers concise, concrete explanations."} | overrides


def final(text):
    return {"role": "assistant", "content": text}


def tool(name, **args):
    return {"role": "assistant", "content": None, "tool_calls": [
        {"id": f"call_{name}", "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}]}


class Gateway(contextlib.AbstractContextManager):
    def __init__(self, messages):
        self.messages = list(messages)
        self.requests = []
        owner = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                owner.requests.append({"path": self.path, "payload": payload})
                if not owner.messages:
                    self.send_error(500, "No scripted responses left")
                    return
                message = owner.messages.pop(0)
                data = json.dumps({"id": "offline-completion", "object": "chat.completion", "created": 0,
                                   "model": payload["model"], "choices": [{"index": 0, "message": message,
                                   "finish_reason": "tool_calls" if message.get("tool_calls") else "stop"}],
                                   "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}}).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.url = f"http://127.0.0.1:{self.server.server_port}"

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *exc):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=3)


class SessionTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="groundwork-offline-")
        self.root = Path(self.tmp.name)
        self.workspace = self.root / "workspace"
        self.state = self.root / "state"
        self.workspace.mkdir()
        self.state.mkdir()
        (self.workspace / "amounts.py").write_text("def total(values):\n    return sum(values) // len(values)\n")
        (self.workspace / "tests").mkdir()
        (self.workspace / "tests" / "test_amounts.py").write_text(
            "from amounts import total\nimport os\n\ndef test_total():\n    assert total([3, 4]) == 3.5\n"
            "\ndef test_agent_credential_is_not_inherited():\n    assert 'MODEL_API_KEY' not in os.environ\n")
        self.git("init", "-q")
        self.commit("initial project")

    def tearDown(self):
        self.tmp.cleanup()

    def git(self, *args):
        return subprocess.run(["git", *args], cwd=self.workspace, capture_output=True, text=True, check=True).stdout

    def commit(self, subject):
        self.git("add", "-A")
        self.git("-c", "user.name=Offline Test", "-c", "user.email=offline@example.invalid", "commit", "-qm", subject)

    def run_agent(self, gateway, message, **extra):
        env = {k: v for k, v in os.environ.items() if k.upper() not in {"HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"}}
        env.update(WORKSPACE=str(self.workspace), STATE_DIR=str(self.state), SESSION_ID="offline-session",
                   MODEL_BASE_URL=gateway.url, MODEL_API_KEY="offline-dummy-credential", MODEL_NAME="strong",
                   MODEL_NAME_FAST="fast", TURN_TIMEOUT_SEC="30", PYTHONDONTWRITEBYTECODE="1", GROUNDWORK_EDITOR="0")
        env.update(extra)
        return subprocess.run([sys.executable, str(ROOT / "agent")], input=message, cwd=ROOT,
                              env=env, capture_output=True, text=True, timeout=35)

    def history(self):
        return json.loads(next(self.state.rglob("history.json")).read_text())

    def test_full_fix_and_real_pytest(self):
        messages = [final(json.dumps(persona())), tool("read_file", path="amounts.py"),
                    tool("edit_file", path="amounts.py", old_text="//", new_text="/"),
                    tool("run_tests", target="tests"), tool("git_diff"),
                    final("Integer division discarded the fraction. Changed amounts.py to use division. Both tests pass.")]
        with Gateway(messages) as gateway:
            done = self.run_agent(gateway, "Fix total so it returns the fractional average. Smallest change, please.")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("return sum(values) / len(values)", (self.workspace / "amounts.py").read_text())
        notes = self.history()[-1]["notes"]
        self.assertEqual(notes["files_changed"], ["amounts.py"])
        self.assertTrue(notes["tests"][-1]["ok"], (done.stdout, done.stderr, notes))
        self.assertEqual(notes["tests"][-1]["passed"], 2)
        self.assertEqual(len(gateway.requests), 6)
        self.assertEqual(self.git("diff", "--numstat").strip(), "1\t1\tamounts.py")

    def test_hints_override_bad_edit_permission_and_end_with_check(self):
        with Gateway([final(json.dumps(persona(persona="beginner", intent="hints", should_edit=True))),
                      tool("read_file", path="amounts.py"),
                      final("Look at the division operator in amounts.py. What happens to the fractional part?"),
                      final(json.dumps({"missing": []}))]) as gateway:
            done = self.run_agent(gateway, "I'm new. Give me hints only so I can fix this myself.")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.git("status", "--porcelain"), "")
        tools = gateway.requests[1]["payload"]["tools"]
        self.assertNotIn("edit_file", [t["function"]["name"] for t in tools])
        self.assertTrue(done.stdout.strip().endswith("?"))

    def test_boundary_survives_fresh_process(self):
        with Gateway([final(json.dumps(persona(off_limits=["amounts.py"]))), tool("read_file", path="amounts.py"), final("The issue is in amounts.py. I left it unchanged.")]) as gateway:
            first = self.run_agent(gateway, "Investigate the wrong total, but don't touch amounts.py.")
        self.assertEqual(first.returncode, 0)
        with Gateway([]) as gateway:
            offline = self.run_agent(gateway, "Still investigating.", MODEL_API_KEY="")
        self.assertEqual(offline.returncode, 0)
        with Gateway([final(json.dumps(persona())), tool("edit_file", path="amounts.py", old_text="//", new_text="/"),
                      final("I left amounts.py unchanged because it remains off-limits.")]) as gateway:
            second = self.run_agent(gateway, "Fix the average now.")
        self.assertEqual(second.returncode, 0, second.stderr)
        self.assertEqual(self.git("status", "--porcelain"), "")
        self.assertEqual(len(self.history()), 3)
        latest_input = gateway.requests[1]["payload"]["messages"]
        self.assertIn("Investigate the wrong total", json.dumps(latest_input))
        self.assertIn("Not allowed", json.dumps(gateway.requests[-1]["payload"]["messages"]))

    def test_model_calls_honor_http_proxy(self):
        with Gateway([final(json.dumps(persona(intent="question", should_edit=False))), final("No files changed.")]) as gateway:
            done = self.run_agent(gateway, "What is here?", MODEL_BASE_URL="http://offline-gateway.invalid",
                                  HTTP_PROXY=gateway.url, HTTPS_PROXY=gateway.url, NO_PROXY="")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(len(gateway.requests), 2, (done.stdout, done.stderr))
        self.assertTrue(gateway.requests[0]["path"].startswith("http://offline-gateway.invalid/"))

    def test_explicitly_empty_credentials_save_memory_without_network(self):
        with Gateway([]) as gateway:
            first = self.run_agent(gateway, "café — please inspect this", MODEL_API_KEY="")
            second = self.run_agent(gateway, "Do you remember?", MODEL_API_KEY="")
        self.assertEqual(first.returncode, 0)
        self.assertEqual(second.returncode, 0)
        self.assertEqual(gateway.requests, [])
        self.assertEqual(self.history()[0]["user"], "café — please inspect this")
        self.assertEqual(len(self.history()), 2)

    @unittest.skipIf(os.name == "nt", "Unix signal cleanup")
    def test_stop_reaps_running_tests_and_descendants(self):
        (self.workspace / "tests" / "test_slow.py").write_text(
            "import os, subprocess, sys, time\nfrom pathlib import Path\n\ndef test_slow():\n"
            "    child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(90)'])\n"
            "    Path('grandchild.pid').write_text(str(child.pid))\n"
            "    Path('pytest.pid').write_text(str(os.getpid()))\n    time.sleep(90)\n")
        with Gateway([final(json.dumps(persona())), tool("run_tests", target="tests/test_slow.py")]) as gateway:
            env = {k: v for k, v in os.environ.items() if k.upper() not in {"HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"}}
            env.update(WORKSPACE=str(self.workspace), STATE_DIR=str(self.state), SESSION_ID="stop-session",
                       MODEL_BASE_URL=gateway.url, MODEL_API_KEY="offline-dummy-credential", MODEL_NAME="strong",
                       MODEL_NAME_FAST="fast", TURN_TIMEOUT_SEC="60", GROUNDWORK_EDITOR="0")
            proc = subprocess.Popen([sys.executable, str(ROOT / "agent")], cwd=ROOT, env=env,
                                    stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            try:
                proc.stdin.write("Run the tests.\n")
                proc.stdin.close()
                proc.stdin = None
                deadline = time.monotonic() + 25
                while not (self.workspace / "pytest.pid").exists() and time.monotonic() < deadline:
                    time.sleep(0.05)
                self.assertTrue((self.workspace / "pytest.pid").exists(), "pytest did not start")
                proc.send_signal(signal.SIGTERM)
                stdout, stderr = proc.communicate(timeout=10)
                self.assertEqual(proc.returncode, 0, (stdout, stderr))
                self.assertIn("stopped", stdout.lower())
                for name in ("pytest.pid", "grandchild.pid"):
                    pid = int((self.workspace / name).read_text())
                    status = subprocess.run(["ps", "-p", str(pid), "-o", "stat="], capture_output=True, text=True).stdout.strip()
                    self.assertTrue(not status or status.startswith("Z"), (pid, status))
            finally:
                if proc.poll() is None:
                    proc.kill()
                    proc.communicate()


if __name__ == "__main__":
    unittest.main()
