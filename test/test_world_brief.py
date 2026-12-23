import importlib.util
from datetime import datetime, timezone
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location("world", Path(__file__).parents[1] / "scripts/world-brief.py")
world = importlib.util.module_from_spec(spec)
spec.loader.exec_module(world)


class WorldTest(unittest.TestCase):
    def test_sources_and_freshness(self):
        now = datetime(2026, 12, 23, tzinfo=timezone.utc)
        def item(host, day=22):
            return f"<item><title>Lead</title><link>https://{host}/article</link><pubDate>{day} Dec 2026 14:00:00 GMT</pubDate></item>"
        data = "<rss>" + item("world.example.org") * 2 + item("example.org.evil.org") + item("example.org", 19) + item("example.org", 24) + "</rss>"
        rows = world.parse(data.encode(), ["example.org"], now)
        self.assertEqual([r["url"] for r in rows], ["https://world.example.org/article"])
        with self.assertRaises(ValueError):
            world.parse(b"<!DOCTYPE rss><rss/>", ["example.org"], now)
