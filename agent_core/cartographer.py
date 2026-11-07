"""Cartographer: keeps a map of the code the agent has looked at (files, functions, who calls whom).

Plain code (Python's ast), no model call, so it's free and works headless. The editor turns codemap.json into
flowcharts and uses the line ranges to highlight functions.
"""
from __future__ import annotations

import ast
from pathlib import Path
from typing import Any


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
        if not rel.endswith(".py"):
            continue
        funcs = _functions(workspace / rel)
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
