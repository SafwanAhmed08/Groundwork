"""Cartographer: keeps a map of the code the agent has looked at (files, functions, who calls whom).

Plain code, no model call, so it's free and works headless. Python uses the ast module; JavaScript/TypeScript use a
small brace-matching scanner (functions, classes, methods, arrow-function constants, and what each one calls).
The editor turns codemap.json into flowcharts and uses the line ranges to highlight functions.
"""
from __future__ import annotations

import ast
import re
from pathlib import Path
from typing import Any

JS_SUFFIXES = {".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"}
MAX_BYTES = 400_000  # skip huge generated files

_IDENT = r"[A-Za-z_$][\w$]*"
_JS_DEFS = [
    ("function", re.compile(rf"^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*({_IDENT})\s*[<(]")),
    ("class", re.compile(rf"^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+({_IDENT})")),
    ("function", re.compile(rf"^\s*(?:export\s+)?(?:const|let|var)\s+({_IDENT})\s*(?::[^=]+)?=\s*(?:async\s*)?"
                            rf"(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|{_IDENT}\s*=>)")),
    # a method in a class body: indented `name(...) {` (modifiers allowed), not a call or a control statement
    ("function", re.compile(rf"^\s+(?:(?:public|private|protected|static|readonly|async|override|get|set)\s+)*"
                            rf"({_IDENT})\s*(?:<[^>]*>)?\s*\([^;]*\)\s*(?::\s*[^={{;]+)?\s*\{{\s*$")),
]
_NOT_NAMES = {
    "if", "for", "while", "switch", "catch", "function", "return", "with", "else", "do", "try", "new", "typeof",
    "await", "super", "constructor_call", "describe", "it", "test", "beforeEach", "afterEach", "beforeAll",
    "afterAll", "setTimeout", "setInterval", "require", "import",
}
_CALL = re.compile(rf"(?<![\w$])({_IDENT})\s*(?:<[^<>()]*>)?\s*\(")


def _strip_js(text: str) -> str:
    """The source with strings and comments blanked out (same length and line breaks), so braces and calls are real."""
    out = []
    i, n = 0, len(text)
    while i < n:
        c = text[i]
        if c == "/" and i + 1 < n and text[i + 1] == "/":
            j = text.find("\n", i)
            j = n if j < 0 else j
            out.append(" " * (j - i))
            i = j
        elif c == "/" and i + 1 < n and text[i + 1] == "*":
            j = text.find("*/", i + 2)
            j = n if j < 0 else j + 2
            out.append("".join("\n" if ch == "\n" else " " for ch in text[i:j]))
            i = j
        elif c in "'\"`":
            j = i + 1
            closed = False
            while j < n:
                ch = text[j]
                if ch == "\\":
                    j += 2
                    continue
                if ch == c:
                    closed = True
                    break
                if ch == "\n" and c != "`":  # an unclosed quote ends at the line break, which is kept
                    break
                j += 1
            j = min(j, n)
            out.append(c + "".join("\n" if ch == "\n" else " " for ch in text[i + 1:j]) + (c if closed else ""))
            i = j + 1 if closed else j
        else:
            out.append(c)
            i += 1
    return "".join(out)


def _js_functions(path: Path) -> list[dict[str, Any]]:
    try:
        if path.stat().st_size > MAX_BYTES:
            return []
        clean = _strip_js(path.read_text(encoding="utf-8", errors="replace"))
    except OSError:
        return []
    lines = clean.split("\n")
    out = []
    for idx, line in enumerate(lines):
        for kind, rx in _JS_DEFS:
            m = rx.match(line)
            if not m or m.group(1) in _NOT_NAMES:
                continue
            end = _block_end(lines, idx)
            body = "\n".join(lines[idx:end + 1])
            calls = sorted({c for c in _CALL.findall(body) if c not in _NOT_NAMES and c != m.group(1)} |
                           {c for c in re.findall(rf"\.({_IDENT})\s*\(", body) if c not in _NOT_NAMES})
            out.append({"name": m.group(1), "kind": kind, "start": idx + 1, "end": end + 1, "calls": calls[:40]})
            break
    return out


def _block_end(lines: list[str], start: int) -> int:
    """Index of the line that closes the block opened on (or just after) `start`; `start` if there is no block."""
    depth = 0
    opened = False
    for j in range(start, min(len(lines), start + 2000)):
        for ch in lines[j]:
            if ch == "{":
                depth += 1
                opened = True
            elif ch == "}":
                depth -= 1
                if opened and depth <= 0:
                    return j
        if not opened and (";" in lines[j] or j - start >= 4):  # e.g. `const f = (x) => x + 1;` has no block
            return j
    return start


def _functions(path: Path) -> list[dict[str, Any]]:
    try:
        tree = ast.parse(path.read_text(encoding="utf-8"))
    except (OSError, SyntaxError, UnicodeDecodeError, ValueError):
        return []
    out = []
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            calls = sorted(
                {
                    (c.func.id if isinstance(c.func, ast.Name) else c.func.attr)
                    for c in ast.walk(node)
                    if isinstance(c, ast.Call) and isinstance(c.func, (ast.Name, ast.Attribute))
                }
            )
            out.append(
                {
                    "name": node.name,
                    "kind": "class" if isinstance(node, ast.ClassDef) else "function",
                    "start": node.lineno,
                    "end": getattr(node, "end_lineno", node.lineno),
                    "calls": calls[:40],
                }
            )
    return out


def update_codemap(codemap: dict[str, Any], workspace: Path, files: list[str], changed: list[str]) -> dict[str, Any]:
    nodes: dict[str, Any] = dict(codemap.get("files", {}))
    for rel in files:
        suffix = Path(rel).suffix.lower()
        if suffix != ".py" and suffix not in JS_SUFFIXES:
            continue
        try:  # a side file: one odd source file must never stop the map (or the tutor and mayor after it)
            funcs = _functions(workspace / rel) if suffix == ".py" else _js_functions(workspace / rel)
        except Exception:
            funcs = []
        entry = dict(nodes.get(rel, {}))
        entry["functions"] = funcs
        entry["visits"] = int(entry.get("visits", 0)) + 1
        if rel in changed:
            entry["changed"] = int(entry.get("changed", 0)) + 1
        nodes[rel] = entry

    # Edges: a function in one known file calls a function defined in another known file.
    defined = {f["name"]: rel for rel, e in nodes.items() for f in e.get("functions", []) if f["kind"] == "function"}
    edges = []
    for rel, e in nodes.items():
        for f in e.get("functions", []):
            for name in f["calls"]:
                target = defined.get(name)
                if target and name != f["name"]:
                    edges.append({"from": f"{rel}:{f['name']}", "to": f"{target}:{name}"})
    return {"files": nodes, "edges": edges[:500]}
