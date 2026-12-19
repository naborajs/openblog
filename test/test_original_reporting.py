import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location("publisher", Path(__file__).parents[1] / "scripts/openblog-submit.py")
publisher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(publisher)


class EvidenceTests(unittest.TestCase):
    def setUp(self):
        sources = [{"url": f"https://example{i}.org/report", "title": f"Source number {i}"} for i in range(3)]
        self.draft = {"sources": sources, "title": "Local access will change", "body": "The plan [1] differs from the first public notice [2].",
                      "source_review": [{"url": src["url"], "origin": f"Desk {i}", "claim": "Dates differ",
                                         "excerpt": " ".join(f"record{i}word{j}" for j in range(25))}
                                        for i, src in enumerate(sources)]}

    def test_distinct_corroboration(self):
        publisher.review_news_sources(self.draft)
        self.draft["source_review"][1]["origin"] = "DESK 0"
        with self.assertRaisesRegex(ValueError, "independent"):
            publisher.review_news_sources(self.draft)

    def test_excerpt_overlap_and_missing_packet(self):
        self.draft["body"] += self.draft["source_review"][2]["excerpt"].upper()
        with self.assertRaisesRegex(ValueError, "overlaps"):
            publisher.review_news_sources(self.draft)
        del self.draft["source_review"]
        with self.assertRaisesRegex(ValueError, "source_review"):
            publisher.review_news_sources(self.draft)

    def test_code_is_not_an_attribution(self):
        self.draft["body"] = "One source [1], a code example `[2]`."
        with self.assertRaisesRegex(ValueError, "independent"):
            publisher.review_news_sources(self.draft)
