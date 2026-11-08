"""The Tutor's trail (places to light up for a flow / connections / where) is checked against the real files."""
import tempfile
import unittest
from pathlib import Path

from agent_core.tutor import Place, Walkthrough, _trail


def walk(show: str, places: list[Place]) -> Walkthrough:
    return Walkthrough(show=show, trail=places, summary="s", worth_a_lesson=False, steps=[], check_question="", minutes=1)


class TrailTests(unittest.TestCase):
    def setUp(self) -> None:
        self.root = Path(tempfile.mkdtemp(prefix="trail_"))
        (self.root / "shop").mkdir()
        (self.root / "shop" / "a.py").write_text("\n".join(f"line {i}" for i in range(1, 21)), encoding="utf-8")
        (self.root / "shop" / "b.py").write_text("x = 1\ny = 2\n", encoding="utf-8")
        self.sources = {"shop/a.py": [(1, 20)], "shop/b.py": [(1, 2)]}

    def test_none_gives_nothing(self) -> None:
        self.assertEqual(_trail(walk("none", [Place(label="a", file="shop/a.py", start_line=1, end_line=2)]), self.root, self.sources), [])

    def test_flow_needs_two_real_places_and_keeps_order(self) -> None:
        w = walk("flow", [Place(label="first", file="shop/a.py", start_line=3, end_line=5), Place(label="second", file="shop/b.py", start_line=1, end_line=2)])
        got = _trail(w, self.root, self.sources)
        self.assertEqual([t["label"] for t in got], ["first", "second"])
        self.assertEqual(got[0]["anchor"], {"file": "shop/a.py", "start": 3, "end": 5})

    def test_missing_files_duplicates_and_bad_lines_are_dropped_or_clamped(self) -> None:
        w = walk(
            "flow",
            [
                Place(label="ghost", file="shop/nope.py", start_line=1, end_line=2),
                Place(label="ok", file="a.py", start_line=18, end_line=99),  # folder dropped by the model, end past EOF
                Place(label="dup", file="shop/a.py", start_line=18, end_line=20),
                Place(label="inverted", file="shop/b.py", start_line=2, end_line=1),
            ],
        )
        got = _trail(w, self.root, self.sources)
        self.assertEqual([t["label"] for t in got], ["ok", "inverted"])
        self.assertEqual(got[0]["anchor"], {"file": "shop/a.py", "start": 18, "end": 20})
        self.assertEqual(got[1]["anchor"], {"file": "shop/b.py", "start": 2, "end": 2})

    def test_a_single_place_is_enough_for_where_but_not_for_flow(self) -> None:
        one = [Place(label="only", file="shop/a.py", start_line=1, end_line=2)]
        self.assertEqual(len(_trail(walk("where", one), self.root, self.sources)), 1)
        self.assertEqual(_trail(walk("flow", one), self.root, self.sources), [])
        self.assertEqual(_trail(walk("links", one), self.root, self.sources), [])

    def test_at_most_eight(self) -> None:
        many = [Place(label=f"p{i}", file="shop/a.py", start_line=i, end_line=i) for i in range(1, 13)]
        self.assertEqual(len(_trail(walk("flow", many), self.root, self.sources)), 8)


if __name__ == "__main__":
    unittest.main()
