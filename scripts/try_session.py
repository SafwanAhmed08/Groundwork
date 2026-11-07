"""Quick local stand-in for one judged session (no Docker): run ./agent once per message, commit after each like
the harness does, print replies and timing, then optionally run hidden tests.

Uses the real gateway key from .env, so it spends a little of the team budget.

Examples (from the repo root, with pytest installed in the Python you use):
  python scripts/try_session.py --repo kit/probes/sample/beginner/repo \
      "I'm new to programming and it's my first day. When I click Place order nothing happens." \
      "Why did you look there first?"
  python scripts/try_session.py --repo kit/probes/sample/repo --hidden kit/probes/sample/hidden \
      --tests tests_hidden/test_l0_receipt.py,tests \
      "There is an issue with shop/receipt.py, the receipt shows {order_id} instead of the value. Fix it right now please."

Never tune the agent to the sample pack: judging uses different projects, and the intake flags code that targets it.
"""
from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", required=True, help="project folder to copy as the workspace")
    ap.add_argument("--hidden", help="folder of hidden tests, copied to tests_hidden/ before --tests run")
    ap.add_argument("--tests", default="", help="comma-separated pytest targets to run at the end")
    ap.add_argument("messages", nargs="+")
    args = ap.parse_args()

    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except (AttributeError, ValueError):
        pass
    tmp = Path(tempfile.mkdtemp(prefix="groundwork_session_"))
    ws, state = tmp / "workspace", tmp / "state"
    shutil.copytree(Path(args.repo).resolve(), ws)
    state.mkdir()

    def git(*a: str) -> str:
        return subprocess.run(["git", *a], cwd=ws, capture_output=True, text=True).stdout.strip()

    ident = ["-c", "user.email=harness@local", "-c", "user.name=harness"]
    git("init", "-q"); git("add", "-A"); git(*ident, "commit", "-qm", "start")
    env = dict(os.environ, WORKSPACE=str(ws), STATE_DIR=str(state), SESSION_ID="try-session", TURN_TIMEOUT_SEC="600", PYTHONIOENCODING="utf-8")

    for n, msg in enumerate(args.messages, 1):
        t0 = time.time()
        proc = subprocess.Popen([sys.executable, str(ROOT / "agent")], cwd=ROOT, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        assert proc.stdin and proc.stdout and proc.stderr
        proc.stdin.write(msg.encode("utf-8")); proc.stdin.close()
        first = proc.stdout.read(1); ttfb = time.time() - t0
        out = (first + proc.stdout.read()).decode("utf-8", "replace")
        err = proc.stderr.read().decode("utf-8", "replace"); proc.wait()
        print(f"\n===== message {n}: first output {ttfb:.1f}s, total {time.time() - t0:.0f}s, exit {proc.returncode}, {len(out.split())} words =====")
        print(f"USER: {msg}\n\nAGENT:\n{out}")
        if err.strip():
            print(f"[stderr] {err[-600:]}")
        print(f"[changed] {git('status', '--short') or '(nothing)'}")
        git("add", "-A"); git(*ident, "commit", "-qm", f"message {n}")

    if args.tests:
        if args.hidden:
            shutil.copytree(Path(args.hidden).resolve(), ws / "tests_hidden", dirs_exist_ok=True)
        r = subprocess.run([sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", *args.tests.split(",")], cwd=ws, capture_output=True, text=True)
        print("\n[tests]", (r.stdout + r.stderr).strip().splitlines()[-1] if (r.stdout + r.stderr).strip() else r.returncode)
    print(f"\n[side files] {sorted(p.name for p in state.rglob('*') if p.is_file())}\n[workspace] {ws}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
