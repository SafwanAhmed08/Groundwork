"""The Cartographer maps Python and JavaScript/TypeScript: functions, classes, methods, line ranges and calls."""
import tempfile
import unittest
from pathlib import Path

from agent_core.cartographer import _js_functions, update_codemap

TS = '''import { thing } from "./thing";

const clamp = (n: number) => Math.min(n, 3);

export class Controller {
  private label = "not { a block";
  constructor(private readonly hub: Hub) {}

  async handle(m: Message): Promise<void> {
    // a comment with handle( inside
    if (m.kind === "go") {
      await this.send(m.text);
    }
    items.forEach((x) => {
      log(x);
    });
  }

  private send(text: string): void {
    clamp(1);
  }
}

export function activate(ctx: Context) {
  const c = new Controller(hub);
  c.handle(msg);
}
'''

PY = '''def load(path):
    return parse(path)


def parse(path):
    return path
'''


class CartographerTests(unittest.TestCase):
    def setUp(self) -> None:
        self.root = Path(tempfile.mkdtemp(prefix="carto_"))
        (self.root / "src").mkdir()
        (self.root / "src" / "controller.ts").write_text(TS, encoding="utf-8")
        (self.root / "app.py").write_text(PY, encoding="utf-8")

    def test_typescript_definitions_ranges_and_calls(self) -> None:
        fns = {f["name"]: f for f in _js_functions(self.root / "src" / "controller.ts")}
        self.assertEqual(set(fns), {"clamp", "Controller", "handle", "send", "activate"})
        self.assertEqual((fns["clamp"]["start"], fns["clamp"]["end"]), (3, 3), "a one-line arrow function is one line")
        self.assertEqual(fns["Controller"]["kind"], "class")
        self.assertEqual((fns["handle"]["start"], fns["handle"]["end"]), (9, 17), "braces in strings/comments ignored")
        self.assertIn("send", fns["handle"]["calls"])
        self.assertNotIn("if", fns["handle"]["calls"])
        self.assertIn("clamp", fns["send"]["calls"])
        self.assertIn("handle", fns["activate"]["calls"])

    def test_map_links_python_and_typescript_files_and_never_crashes(self) -> None:
        (self.root / "broken.ts").write_bytes(b"\xff\xfe function ( {{{")
        m = update_codemap({}, self.root, ["src/controller.ts", "app.py", "broken.ts", "README.md", "missing.ts"], [])
        self.assertIn("src/controller.ts", m["files"])
        self.assertIn("app.py", m["files"])
        self.assertNotIn("README.md", m["files"])
        edges = {(e["from"], e["to"]) for e in m["edges"]}
        self.assertIn(("app.py:load", "app.py:parse"), edges)
        self.assertIn(("src/controller.ts:activate", "src/controller.ts:handle"), edges)


if __name__ == "__main__":
    unittest.main()
