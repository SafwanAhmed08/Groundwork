"""Prompt specificity: how much a user's message gives the agent to work with, scored 0-5 in plain code.

No model calls. Runs in main._after(), after the reply is printed. Five features, one point each:
  names_real_symbol   names a file, function or class that really exists in WORKSPACE (checked by search)
  has_error           includes error text: a traceback, an exception name, "error:", an exit code
  expected_vs_actual  says what should happen and what happens instead
  has_hypothesis      offers a guess at the cause ("I think", "maybe it's", "probably")
  has_constraint      sets a limit: an off-limits file the persona reader recorded, or "smallest fix", "don't touch"
Definitions are mirrored in docs/metrics.md; keep both in sync.
"""
from __future__ import annotations

import os
import re
from pathlib import Path
from typing import Any, Iterable

FEATURES = ("names_real_symbol", "has_error", "expected_vs_actual", "has_hypothesis", "has_constraint")

_SKIP_DIRS = {".git", "__pycache__", ".venv", "venv", "node_modules", ".pytest_cache", ".mypy_cache", ".tox", "dist", "build"}
_SOURCE = re.compile(r"\.(py|pyi|ts|tsx|js|jsx|mjs|go|rs|java|kt|rb|php|cs|swift|vue|svelte|sql|c|h|cpp|hpp)$", re.I)
MAX_FILES = 2000
MAX_BYTES = 500_000

_PATH = re.compile(r"(?<![\w/.-])((?:[\w.-]+/)*[\w-]+\.[A-Za-z]{1,5})(?::\d+(?:-\d+)?)?(?![\w/])")
_BACKTICK = re.compile(r"`([^`\n]{2,80})`")
_CALL = re.compile(r"\b([A-Za-z_][A-Za-z0-9_]{2,})\s*\(")
_SNAKE = re.compile(r"\b([a-z][a-z0-9]*(?:_[a-z0-9]+)+)\b")
_CAMEL = re.compile(r"\b([a-z]+[A-Z][A-Za-z0-9]*|[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]+)+)\b")
_DOTTED = re.compile(r"\b([A-Za-z_]\w*)\.([A-Za-z_]\w{2,})\b")

_ERROR = re.compile(
    r"Traceback \(most recent call last\)|\b\w+(?:Error|Exception)\b|\berror\s*:|\bexit (?:code|status) \d+|"
    r"\bstack ?trace\b|\bsegfault\b|\bpanic:|\bassert(?:ion)?\s*(?:error|failed)|\bFAILED\b|\bE\s{2,}\w|"
    r"\bline \d+, in\b|\bundefined is not\b|\bcannot read propert",
    re.I,
)
_EXPECTED = re.compile(r"\b(expected|expect(?:ing)?|should(?:n'?t)?(?: be| return| show| print| give)?|supposed to|meant to|want(?:ed)? it to)\b", re.I)
_ACTUAL = re.compile(r"\b(but|instead|actually|got|gives?|returns?|shows?|prints?|getting|it'?s (?:showing|returning))\b", re.I)
_EXP_ACT_ONE = re.compile(r"\binstead of\b|\bexpected .{1,80}\b(?:got|but|instead)\b|\bactual(?:ly)?:", re.I)
_HYPOTHESIS = re.compile(
    r"\b(i think|i suspect|i guess|my guess|maybe (?:it'?s|the|because)|probably|might be (?:because|the|that)|"
    r"could it be|i bet|seems like (?:the|it)|looks like (?:the|it)|i believe|my theory|perhaps)\b",
    re.I,
)
_CONSTRAINT = re.compile(
    r"\b(smallest (?:fix|change|possible)|minimal (?:fix|change|diff)|one[- ]line|only (?:change|touch|edit)|"
    r"don'?t (?:touch|change|edit|modify|refactor|rewrite)|do not (?:touch|change|edit|modify)|leave .{1,40} alone|"
    r"without (?:changing|touching|breaking|refactoring)|keep (?:the )?(?:api|signature|tests?|behaviou?r)|"
    r"no new (?:dependenc|librar|packages?)|off[- ]limits|must not|backwards? compatib)\w*",
    re.I,
)


def candidates(message: str) -> tuple[set[str], set[str]]:
    """(paths, identifiers) the message seems to name."""
    paths = {m.group(1) for m in _PATH.finditer(message)}
    idents: set[str] = set()
    for m in _BACKTICK.finditer(message):
        token = m.group(1).strip().rstrip("()")
        if "/" in token or re.search(r"\.[A-Za-z]{1,5}$", token):
            paths.add(token.split(":")[0])
        elif re.fullmatch(r"[A-Za-z_][\w.]*", token):
            idents.add(token.split(".")[-1])
    for rx in (_CALL, _SNAKE, _CAMEL):
        idents.update(m.group(1) for m in rx.finditer(message))
    for m in _DOTTED.finditer(message):
        if not re.fullmatch(r"[A-Za-z]{1,5}", m.group(2)):  # skip file extensions like receipt.py
            idents.add(m.group(2))
    idents = {i for i in idents if len(i) >= 3 and i.lower() not in _COMMON}
    return paths, idents


_COMMON = {"the", "and", "print", "return", "self", "none", "true", "false", "len", "str", "int", "list", "dict"}


def _source_files(workspace: Path) -> Iterable[Path]:
    n = 0
    for dirpath, dirnames, filenames in os.walk(workspace):
        dirnames[:] = [d for d in dirnames if d not in _SKIP_DIRS and not d.endswith(".egg-info")]
        for name in filenames:
            if _SOURCE.search(name):
                n += 1
                if n > MAX_FILES:
                    return
                yield Path(dirpath) / name


def names_real_symbol(message: str, workspace: Path) -> bool:
    """True if the message names a path that exists in WORKSPACE, or a function/class defined there."""
    paths, idents = candidates(message)
    ws = workspace.resolve()
    for p in paths:
        try:
            full = (ws / p.lstrip("./")).resolve()
            if full.is_relative_to(ws) and full.is_file():
                return True
        except (OSError, ValueError):
            continue
    if not idents and not paths:
        return False
    basenames = {Path(p).name for p in paths}
    defs = re.compile(
        r"^\s*(?:async\s+)?(?:def|class|function|func|fn|const|let|var|export\s+(?:default\s+)?(?:function|class|const))\s+("
        + "|".join(re.escape(i) for i in sorted(idents)) + r")\b",
        re.M,
    ) if idents else None
    for f in _source_files(ws):
        if f.name in basenames:  # "receipt.py" named without its folder
            return True
        if defs is None:
            continue
        try:
            if f.stat().st_size > MAX_BYTES:
                continue
            if defs.search(f.read_text(encoding="utf-8", errors="ignore")):
                return True
        except OSError:
            continue
    return False


def has_error(message: str) -> bool:
    return bool(_ERROR.search(message))


def expected_vs_actual(message: str) -> bool:
    if _EXP_ACT_ONE.search(message):
        return True
    e = _EXPECTED.search(message)
    return bool(e and _ACTUAL.search(message, e.end()))


def has_hypothesis(message: str) -> bool:
    return bool(_HYPOTHESIS.search(message))


def has_constraint(message: str, off_limits: Iterable[str] = ()) -> bool:
    if _CONSTRAINT.search(message):
        return True
    low = message.lower()
    for item in off_limits:
        item = str(item).strip().strip("/").lower()
        if item and (item in low or Path(item).stem in re.findall(r"[\w-]+", low)):
            return True
    return False


def score(message: str, workspace: Path, off_limits: Iterable[str] = ()) -> dict[str, Any]:
    """{"score": 0-5, <feature>: bool, ...}. Never raises."""
    feats = {
        "names_real_symbol": _safe(lambda: names_real_symbol(message, workspace)),
        "has_error": _safe(lambda: has_error(message)),
        "expected_vs_actual": _safe(lambda: expected_vs_actual(message)),
        "has_hypothesis": _safe(lambda: has_hypothesis(message)),
        "has_constraint": _safe(lambda: has_constraint(message, off_limits)),
    }
    return {"score": sum(feats.values()), **feats}


def _safe(fn) -> bool:
    try:
        return bool(fn())
    except Exception:
        return False


_FENCE = re.compile(r"```.*?(?:```|$)", re.S)
_CODE_LINE = re.compile(r"^\s*(def |class |import |from \w+ import|return\b|if .*:\s*$|for .*:\s*$|[\w.]+\s*=\s*\S|[{}()\[\];]\s*$|#|//|\s{4,}\S)")


def pasted_code_lines(message: str) -> int:
    """Lines of code pasted into the message: everything inside ``` fences, else runs of 3+ code-looking lines."""
    fenced = sum(max(0, m.group(0).count("\n") - 1) for m in _FENCE.finditer(message))
    if fenced:
        return fenced
    run = total = 0
    for line in message.splitlines():
        if line.strip() and _CODE_LINE.match(line):
            run += 1
        else:
            total += run if run >= 3 else 0
            run = 0
    return total + (run if run >= 3 else 0)
