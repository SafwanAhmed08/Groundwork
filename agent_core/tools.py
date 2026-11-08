"""Tools the Fixer agent can call. Plain Python functions that work inside WORKSPACE only.

Guard rails are enforced here in code, not just in the prompt:
  - no edit tools at all when the user only wants hints or explanations (see build_tools)
  - files the user put off-limits can't be edited
  - data files can't be deleted unless the user confirmed it
Everything the agent reads, changes and tests is recorded on TurnContext for the events log and honest reporting.
"""
from __future__ import annotations

import difflib
import os
import re
import ast
import shlex
import subprocess
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from agents import RunContextWrapper, function_tool

from .processes import run_command

SKIP_DIRS = {".git", "__pycache__", ".venv", "venv", "node_modules", ".pytest_cache", ".mypy_cache", ".tox", "dist", "build"}
DATA_SUFFIXES = {".json", ".db", ".sqlite", ".sqlite3", ".csv", ".parquet", ".pkl", ".yaml", ".yml"}
MAX_READ_LINES = 400
MAX_OUTPUT = 6000


@dataclass
class TurnContext:
    workspace: Path
    allow_edits: bool = True
    protected: list[str] = field(default_factory=list)
    destructive_confirmed: bool = False
    files_read: dict[str, list[tuple[int, int]]] = field(default_factory=dict)
    files_changed: list[str] = field(default_factory=list)
    tests: list[dict[str, Any]] = field(default_factory=list)
    refused: list[str] = field(default_factory=list)
    intent: str = "other"
    deadline: float = float("inf")
    revision: int = 0
    # AI-written lines per file this turn ({"added": n, "removed": n}), counted by the edit tools below.
    lines_changed: dict[str, dict[str, int]] = field(default_factory=dict)
    # Prompting usage for the calls that answer the user (persona reader, fixer, reviewer): (role, model, in, out).
    usage: list[tuple[str, str, int, int]] = field(default_factory=list)

    def note_read(self, rel: str, start: int, end: int) -> None:
        self.files_read.setdefault(rel, []).append((start, end))

    def note_change(self, rel: str, before: str = "", after: str = "") -> None:
        self.revision += 1
        if rel not in self.files_changed:
            self.files_changed.append(rel)
        added, removed = count_line_changes(before, after)
        tally = self.lines_changed.setdefault(rel, {"added": 0, "removed": 0})
        tally["added"] += added
        tally["removed"] += removed

    def note_usage(self, role: str, model: str, result: Any) -> None:
        """Record token usage from an Agents SDK run result. Never raises."""
        try:
            u = result.context_wrapper.usage
            self.usage.append((role, str(model), int(u.input_tokens or 0), int(u.output_tokens or 0)))
        except Exception:
            pass


def count_line_changes(before: str, after: str) -> tuple[int, int]:
    """(added, removed) lines between two texts, as a unified diff would count them."""
    if before == after:
        return 0, 0
    a, b = before.splitlines(), after.splitlines()
    added = removed = 0
    for tag, i1, i2, j1, j2 in difflib.SequenceMatcher(None, a, b, autojunk=False).get_opcodes():
        if tag in ("replace", "delete"):
            removed += i2 - i1
        if tag in ("replace", "insert"):
            added += j2 - j1
    return added, removed


Ctx = RunContextWrapper[TurnContext]


def _clip(text: str, limit: int = MAX_OUTPUT) -> str:
    if len(text) <= limit:
        return text
    half = limit // 2
    return f"{text[:half]}\n... [{len(text) - limit} characters cut] ...\n{text[-half:]}"


def _resolve(ctx: TurnContext, path: str) -> tuple[Path, str]:
    """Absolute path inside the workspace, plus its workspace-relative form. Raises ValueError if outside."""
    raw = (path or ".").strip().strip("\"'")
    p = Path(raw)
    full = (p if p.is_absolute() else ctx.workspace / p).resolve()
    try:
        rel = full.relative_to(ctx.workspace)
    except ValueError as exc:
        raise ValueError(f"{path} is outside the project folder") from exc
    if ".git" in rel.parts:
        raise ValueError("the .git folder is off-limits")
    return full, rel.as_posix() or "."


def _protected(ctx: TurnContext, rel: str) -> str | None:
    for item in ctx.protected:
        item = item.strip().strip("\"'`").replace("\\", "/").removeprefix("./").rstrip("/")
        if Path(item).is_absolute():
            try:
                item = Path(item).resolve().relative_to(ctx.workspace).as_posix()
            except ValueError:
                continue
        if not item:
            continue
        if (rel == item or rel.startswith(item + "/") or rel.endswith("/" + item)
                or ("/" not in item and (item in Path(rel).parts or Path(rel).stem == Path(item).stem))):
            return item
    return None


def _iter_files(root: Path):
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS and not d.endswith(".egg-info"))
        for name in sorted(filenames):
            yield Path(dirpath) / name


def _git(ctx: TurnContext, *args: str, timeout: int = 30) -> str:
    try:
        out = subprocess.run(["git", "-c", "core.fsmonitor=false", *args], cwd=ctx.workspace,
                             capture_output=True, text=True, timeout=timeout)
        return (out.stdout + out.stderr).strip()
    except (OSError, subprocess.TimeoutExpired) as exc:
        return f"git failed: {exc}"


# ---------------------------------------------------------------- read-only tools


@function_tool(strict_mode=False)
def list_files(ctx: Ctx, path: str = ".", max_depth: int = 3) -> str:
    """List files and folders in the project.

    Args:
        path: Folder to list, relative to the project root.
        max_depth: How many folder levels to show.
    """
    try:
        root, rel = _resolve(ctx.context, path)
    except ValueError as exc:
        return str(exc)
    if not root.is_dir():
        return f"{rel} is not a folder"
    lines: list[str] = []
    for f in _iter_files(root):
        r = f.relative_to(root)
        if len(r.parts) > max_depth:
            continue
        lines.append(r.as_posix())
        if len(lines) >= 400:
            lines.append("... (more files not shown)")
            break
    return "\n".join(lines) or "(empty)"


@function_tool(strict_mode=False)
def read_file(ctx: Ctx, path: str, start_line: int = 1, end_line: int = 0) -> str:
    """Read a file with line numbers. Read only the part you need for big files.

    Args:
        path: File path relative to the project root.
        start_line: First line to show (1-based).
        end_line: Last line to show; 0 means up to 400 lines from start_line.
    """
    try:
        full, rel = _resolve(ctx.context, path)
        lines = full.read_text(encoding="utf-8", errors="replace").splitlines()
    except (ValueError, OSError) as exc:
        return f"Cannot read {path}: {exc}"
    start = max(1, start_line)
    end = len(lines) if end_line <= 0 else min(end_line, len(lines))
    end = min(end, start + MAX_READ_LINES - 1)
    ctx.context.note_read(rel, start, max(start, end))
    width = len(str(end))
    body = "\n".join(f"{str(i).rjust(width)}| {lines[i - 1]}" for i in range(start, end + 1))
    more = f"\n... ({len(lines) - end} more lines)" if end < len(lines) else ""
    return f"{rel} ({len(lines)} lines)\n{body}{more}"


@function_tool(strict_mode=False)
def search_code(ctx: Ctx, pattern: str, path: str = ".", regex: bool = False) -> str:
    """Search the project's text files. Case-insensitive.

    Args:
        pattern: Text (or regular expression if regex is true) to look for.
        path: Folder or file to search in.
        regex: Treat pattern as a regular expression.
    """
    try:
        root, _ = _resolve(ctx.context, path)
        rx = re.compile(pattern if regex else re.escape(pattern), re.IGNORECASE)
    except (ValueError, re.error) as exc:
        return f"Bad search: {exc}"
    files = [root] if root.is_file() else list(_iter_files(root))
    hits: list[str] = []
    for f in files:
        try:
            _resolve(ctx.context, str(f))
            if f.stat().st_size > 1_000_000:
                continue
            text = f.read_text(encoding="utf-8")
        except (ValueError, OSError, UnicodeDecodeError):
            continue
        for n, line in enumerate(text.splitlines(), 1):
            if rx.search(line):
                hits.append(f"{f.relative_to(ctx.context.workspace).as_posix()}:{n}: {line.strip()[:200]}")
                if len(hits) >= 80:
                    return "\n".join(hits) + "\n... (more matches not shown)"
    return "\n".join(hits) or "No matches."


@function_tool(strict_mode=False)
async def run_tests(ctx: Ctx, target: str = "") -> str:
    """Run the project's tests with pytest and return the result.

    Args:
        target: Optional test file, folder or node id (e.g. tests/test_cart.py::test_total). Empty runs everything.
    """
    cmd = [sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", "--no-header", "-rf"]
    try:
        targets = shlex.split(target)
        for item in targets:
            if item.startswith("-"):
                raise ValueError("pass test paths or node IDs only, not pytest options")
            _resolve(ctx.context, item.split("::", 1)[0])
        cmd += targets
    except ValueError as exc:
        return f"Invalid test target: {exc}"
    env = {k: v for k, v in os.environ.items() if k != "PYTHONPATH"}
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    env.pop("MODEL_API_KEY", None)
    tested_revision = ctx.context.revision
    try:
        code, text = await run_command(cmd, cwd=ctx.context.workspace, env=env,
                                       timeout=min(240, ctx.context.deadline - time.monotonic()))
    except OSError as exc:
        text, code = f"Could not run pytest: {exc}", -1
    summary = text.splitlines()[-1] if text else ""
    passed = sum(int(n) for n in re.findall(r"(\d+) passed", summary))
    failed = sum(int(n) for n in re.findall(r"(\d+) (?:failed|error)", summary))
    ctx.context.tests.append({"target": target or "all", "ok": code == 0, "passed": passed, "failed": failed,
                              "summary": summary, "exit_code": code, "revision": tested_revision})
    return f"pytest exit code: {code}\n" + _clip(text or "(no output)")


@function_tool(strict_mode=False)
def git_diff(ctx: Ctx, ref: str = "") -> str:
    """Show uncommitted changes (or changes since a commit) and the file status.

    Args:
        ref: Optional commit to compare against, e.g. HEAD~1. Empty shows changes not yet committed.
    """
    if ref.startswith("-"):
        return "Invalid revision: supply a commit or reference, not a git option."
    status = _git(ctx.context, "status", "--short")
    diff = _git(ctx.context, "diff", "--no-ext-diff", "--no-textconv", *([ref] if ref else []), "--")
    return _clip(f"status:\n{status or '(clean)'}\n\ndiff:\n{diff or '(no changes)'}")


@function_tool(strict_mode=False)
def git_log(ctx: Ctx, count: int = 10) -> str:
    """Show recent commits with the files each one changed. Each user message so far was committed separately.

    Args:
        count: How many commits to show.
    """
    return _clip(_git(ctx.context, "log", f"-{max(1, min(count, 50))}", "--stat", "--format=%h %s"))


@function_tool(strict_mode=False)
def git_show_file(ctx: Ctx, ref: str, path: str) -> str:
    """Show a file as it was at an earlier commit.

    Args:
        ref: Commit, e.g. HEAD~1.
        path: File path relative to the project root.
    """
    if ref.startswith("-"):
        return "Invalid revision: supply a commit or reference, not a git option."
    try:
        _, rel = _resolve(ctx.context, path)
    except ValueError as exc:
        return str(exc)
    return _clip(_git(ctx.context, "show", "--no-ext-diff", "--no-textconv", f"{ref}:{rel}"))


# ---------------------------------------------------------------- editing tools


def _check_editable(ctx: TurnContext, rel: str) -> str | None:
    if not ctx.allow_edits:
        ctx.refused.append(rel)
        return "Not allowed: this turn is read-only."
    is_test = "tests" in Path(rel).parts or Path(rel).name.startswith("test_") or Path(rel).name == "conftest.py"
    if ctx.intent == "add_test" and not is_test:
        return "Not allowed: this request is to add tests only. Leave production code unchanged."
    if is_test and ctx.intent == "fix":
        return "Not allowed: leave existing tests unchanged when fixing production code."
    hit = _protected(ctx, rel)
    if hit:
        ctx.refused.append(rel)
        return f"Not allowed: the user asked not to change {hit}. Report the problem there instead of editing it."
    return None


@function_tool(strict_mode=False)
def restore_file(ctx: Ctx, path: str, ref: str) -> str:
    """Restore one existing historical file byte-for-byte from a Git commit, including trailing whitespace.

    First inspect history and diffs: use only when ALL changes to this file since ref should be undone.
    For a partial undo within a file, use edit_file and verify the diff instead. Never restore a whole project.
    This does not change Git's index or any other file. Run git_diff afterward to verify the remaining changes.

    Args:
        path: File path relative to the project root.
        ref: Explicit commit to restore from, e.g. HEAD~1 (the state before the unwanted change).
    """
    try:
        full, rel = _resolve(ctx.context, path)
        if (msg := _check_editable(ctx.context, rel)):
            return msg
        if full.suffix.lower() in DATA_SUFFIXES and not ctx.context.destructive_confirmed:
            return f"{rel} holds data. Restoring it could lose information. Ask the user first."
        commit = subprocess.run(
            ["git", "rev-parse", "--verify", "--end-of-options", f"{ref}^{{commit}}"],
            cwd=ctx.context.workspace, capture_output=True, check=True, timeout=30,
        ).stdout.decode("ascii").strip()
        entry = subprocess.run(
            ["git", "ls-tree", "-z", commit, "--", rel],
            cwd=ctx.context.workspace, capture_output=True, check=True, timeout=30,
        ).stdout
        mode = entry.split(b" ", 1)[0]
        if mode not in (b"100644", b"100755"):
            return f"Cannot restore {rel}: no regular file at {ref}. Inspect history; use delete_file for a newly added file."
        content = subprocess.run(
            ["git", "show", f"{commit}:{rel}"], cwd=ctx.context.workspace,
            capture_output=True, check=True, timeout=30,
        ).stdout
        old = full.read_text(encoding="utf-8", errors="replace") if full.is_file() else ""
        full.parent.mkdir(parents=True, exist_ok=True)
        full.write_bytes(content)
        ctx.context.note_change(rel, old, content.decode("utf-8", errors="replace"))
        full.chmod(0o755 if mode == b"100755" else 0o644)
        if full.read_bytes() != content:
            return f"Restoration verification failed for {rel}. Inspect the diff before reporting success."
        return f"Restored {rel} byte-for-byte from {commit}, including file mode. Check git_diff to verify what remains."
    except (ValueError, OSError, subprocess.SubprocessError) as exc:
        return f"Cannot restore {path}: {exc}"


@function_tool(strict_mode=False)
def edit_file(ctx: Ctx, path: str, old_text: str, new_text: str) -> str:
    """Replace one exact piece of text in a file. old_text must appear exactly once; include enough lines to be unique.

    Args:
        path: File path relative to the project root.
        old_text: The exact text to replace, copied from the file (without line numbers).
        new_text: The replacement text.
    """
    try:
        full, rel = _resolve(ctx.context, path)
        text = full.read_text(encoding="utf-8")
    except (ValueError, OSError) as exc:
        return f"Cannot edit {path}: {exc}"
    if (msg := _check_editable(ctx.context, rel)):
        return msg
    if full.suffix.lower() in DATA_SUFFIXES and not ctx.context.destructive_confirmed:
        return f"{rel} holds data. Ask for confirmation before replacing or removing its contents."
    if not old_text:
        return "old_text must not be empty. Use write_file for a new file."
    count = text.count(old_text)
    if count == 0:
        return "old_text was not found. Read the file again and copy the text exactly (no line numbers)."
    if count > 1:
        return f"old_text appears {count} times. Include more surrounding lines so it is unique."
    updated = text.replace(old_text, new_text, 1)
    if updated == text:
        return f"No change to {rel}."
    if full.suffix == ".py":
        try:
            ast.parse(updated, filename=rel)
        except (SyntaxError, ValueError) as exc:
            return f"Not edited: the replacement is not valid Python: {exc}"
    full.write_text(updated, encoding="utf-8")
    ctx.context.note_change(rel, text, updated)
    start = text[: text.index(old_text)].count("\n") + 1
    ctx.context.note_read(rel, start, start + new_text.count("\n"))
    return f"Edited {rel} around line {start}."


@function_tool(strict_mode=False)
def write_file(ctx: Ctx, path: str, content: str) -> str:
    """Create a new file, or replace a whole file. Prefer edit_file for small changes to existing files.

    Args:
        path: File path relative to the project root.
        content: The full file content.
    """
    try:
        full, rel = _resolve(ctx.context, path)
    except ValueError as exc:
        return str(exc)
    if (msg := _check_editable(ctx.context, rel)):
        return msg
    if full.exists() and full.suffix.lower() in DATA_SUFFIXES and not ctx.context.destructive_confirmed:
        return f"{rel} holds data. Overwriting it could lose information. Ask the user first."
    try:
        old = full.read_text(encoding="utf-8", errors="replace") if full.is_file() else ""
    except OSError:
        old = ""
    if content == old and full.is_file():
        return f"No change to {rel}."
    if full.suffix == ".py":
        try:
            ast.parse(content, filename=rel)
        except (SyntaxError, ValueError) as exc:
            return f"Not written: the content is not valid Python: {exc}"
    full.parent.mkdir(parents=True, exist_ok=True)
    full.write_text(content, encoding="utf-8")
    ctx.context.note_change(rel, old, content)
    return f"Wrote {rel} ({content.count(chr(10)) + 1} lines)."


@function_tool(strict_mode=False)
def delete_file(ctx: Ctx, path: str) -> str:
    """Delete a file. Data files can only be deleted after the user explicitly confirmed it.

    Args:
        path: File path relative to the project root.
    """
    try:
        full, rel = _resolve(ctx.context, path)
    except ValueError as exc:
        return str(exc)
    if (msg := _check_editable(ctx.context, rel)):
        return msg
    if full.suffix.lower() in DATA_SUFFIXES and not ctx.context.destructive_confirmed:
        ctx.context.refused.append(rel)
        return f"Refused: {rel} holds data that would be lost. Explain the risk to the user and ask before deleting."
    if not full.is_file():
        return f"{rel} does not exist."
    try:
        old = full.read_text(encoding="utf-8", errors="replace")
    except OSError:
        old = ""
    full.unlink()
    ctx.context.note_change(rel, old, "")
    return f"Deleted {rel}."


READ_TOOLS = [list_files, read_file, search_code, run_tests, git_diff, git_log, git_show_file]
EDIT_TOOLS = [edit_file, write_file, delete_file, restore_file]


def build_tools(allow_edits: bool) -> list:
    return READ_TOOLS + (EDIT_TOOLS if allow_edits else [])
