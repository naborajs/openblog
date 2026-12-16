import hashlib
from http.server import BaseHTTPRequestHandler, HTTPServer
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import threading
import unittest
from urllib.error import HTTPError
from unittest.mock import patch


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "openblog-submit.py"
SPEC = importlib.util.spec_from_file_location("openblog_submit", SCRIPT)
submit = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(submit)


class CaptureHandler(BaseHTTPRequestHandler):
    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length)
        self.server.requests.append((self.command, self.path, self.headers, body))
        credit = self.server.expected_credit
        response = {
            "success": True,
            "slug": self.server.expected_slug,
            "attached_to_draft": True,
            "cover_url": "https://blog.naborajs.me/media/" + self.server.expected_digest + "-cover.jpg",
            "cover_alt": self.server.expected_alt,
            "cover_credit": credit,
        }
        encoded = json.dumps(response).encode()
        self.send_response(201)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)

    def do_GET(self):
        self.server.requests.append((self.command, self.path, self.headers, b""))
        if self.path == "/redirect":
            self.send_response(302)
            self.send_header("Location", "/followed")
            self.end_headers()
            return
        encoded = b"{}"
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)

    def log_message(self, *_args):
        pass


class OpenBlogSubmitTests(unittest.TestCase):
    def test_news_inline_evidence_requires_a_listed_prose_source(self):
        sources = [{"url": "https://example.org/report"}]
        for body in ("A claim [1].", "The [report](https://example.org/report) explains it."):
            self.assertTrue(submit.has_news_inline_evidence(body, sources))
        for body in ("A claim [2].", "`[1]`", "```\n[1]\n```", "[other](https://other.example/report)"):
            self.assertFalse(submit.has_news_inline_evidence(body, sources))

    def test_repeated_prose_is_rejected_without_flagging_code_or_lists(self):
        paragraph = "Research notes should connect observations to their original sources and help readers find the relevant context."
        self.assertTrue(submit.repeated_prose_paragraph(paragraph + "\n\n" + paragraph.upper()))
        self.assertFalse(submit.repeated_prose_paragraph("~~~\n" + paragraph + "\n~~~\n\n" + paragraph))
        self.assertFalse(submit.repeated_prose_paragraph("- " + paragraph + "\n\n- " + paragraph))
        with self.assertRaisesRegex(ValueError, "repeats a substantial prose"):
            submit.validate_publication({"section": "teaching", "body": "## One\n\n## Two\n\n## Three\n\n"
                + (paragraph + "\n\n") * 60}, "")

    @classmethod
    def setUpClass(cls):
        cls.server = HTTPServer(("127.0.0.1", 0), CaptureHandler)
        cls.server.requests = []
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.original_local_api = submit.LOCAL_API
        submit.LOCAL_API = f"http://127.0.0.1:{cls.server.server_port}"

    @classmethod
    def tearDownClass(cls):
        submit.LOCAL_API = cls.original_local_api
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=2)

    def setUp(self):
        self.server.requests.clear()

    def test_story_locations_require_bounded_coordinates_and_cited_evidence(self):
        sources = [{"url": "https://example.org/report", "title": "Report"}]
        location = {"name": "London", "region": "Greater London", "country": "United Kingdom",
                    "context": "The cited report identifies London as the location of the announced work.",
                    "latitude": 51.5072, "longitude": -0.1276,
                    "source_url": sources[0]["url"], "verified": True}
        self.assertEqual(submit.validate_story_locations([location], sources), [location])
        for invalid in (
            {**location, "latitude": 91},
            {**location, "source_url": "https://unrelated.example/report"},
            {**location, "verified": False},
            {**location, "latitude": True},
            {key: value for key, value in location.items() if key != "context"},
            {**location, "context": ""},
        ):
            with self.assertRaises(ValueError):
                submit.validate_story_locations([invalid], sources)

    def test_news_drafts_require_an_explicit_location_decision(self):
        with self.assertRaisesRegex(ValueError, "news drafts must explicitly include a locations array"):
            submit.validate_publication({"section": "news"}, "")
        with self.assertRaisesRegex(ValueError, "article body is missing"):
            submit.validate_publication({"section": "news", "locations": []}, "")

    def test_geography_review_requires_consistent_source_evidence(self):
        sources = [{"url": "https://example.org/report"}, {"url": "https://example.org/map"}]
        review = {"decision": "verified", "reason": "The report identifies the affected city and the map confirms it.",
                  "source_urls": [sources[0]["url"], sources[1]["url"]]}
        locations = [{"source_url": sources[1]["url"]}]
        submit.validate_geography_review(review, sources, locations)
        unlocated = {"decision": "unlocated", "reason": "The announcement describes a worldwide change without a specific place.",
                     "source_urls": [sources[0]["url"]]}
        submit.validate_geography_review(unlocated, sources, [])
        for invalid, places in (
            (None, []),
            ({**review, "extra": True}, locations),
            ({**review, "decision": []}, locations),
            ({**review, "reason": "Too short"}, locations),
            ({**review, "source_urls": [sources[0]["url"], sources[0]["url"]]}, locations),
            ({**review, "source_urls": ["https://other.example/map"]}, locations),
            ({**review, "source_urls": [sources[0]["url"]]}, locations),
            (review, []),
            (unlocated, locations),
        ):
            with self.subTest(review=invalid, locations=places):
                with self.assertRaises(ValueError):
                    submit.validate_geography_review(invalid, sources, places)

    def test_published_location_revisions_require_source_linked_review(self):
        sources = [{"url": "https://example.org/report"}]
        location = {"name": "London", "country": "United Kingdom",
                    "context": "The report identifies London as the affected city.",
                    "latitude": 51.5072, "longitude": -0.1276,
                    "source_url": sources[0]["url"], "verified": True}
        review = {"decision": "verified", "reason": "The cited report identifies the affected city.",
                  "source_urls": [sources[0]["url"]]}
        revision = {"slug": "example-story", "expected_title": "Example", "locations": [location]}
        with patch.object(submit, "read_public_article", return_value={"title": "Example", "sources": sources}), \
                patch.object(submit, "patch_api") as write, patch("builtins.print"):
            with self.assertRaisesRegex(ValueError, "geography_review"):
                submit.update_published("example-story", revision, "test-key", dry_run=True)
            with self.assertRaisesRegex(ValueError, "exact URLs"):
                submit.update_published("example-story", {**revision, "geography_review": {
                    **review, "source_urls": ["https://other.example/report"]}}, "test-key", dry_run=True)
            submit.update_published("example-story", {**revision, "geography_review": review}, "test-key", dry_run=True)
            write.assert_not_called()

    def test_media_upload_uses_expected_multipart_fields_and_auth(self):
        data = b"verified JPEG test bytes"
        digest = hashlib.sha256(data).hexdigest()
        credit = {
            "provider": "Wikimedia Commons", "creator": "Test Photographer", "license": "CC BY 4.0",
            "source_url": "https://commons.wikimedia.org/wiki/File:Example.jpg",
            "license_url": "https://creativecommons.org/licenses/by/4.0/", "sha256": digest,
            "media_type": "photograph", "visual_review": "A test fixture for the request builder only.",
            "relevance": "This fixture checks multipart transport without uploading a real image.",
        }
        self.server.expected_credit = credit
        self.server.expected_slug = "verified-article-slug"
        self.server.expected_alt = "A test photo used only to verify multipart fields."
        self.server.expected_digest = digest

        response = submit.upload_media(
            "ob_" + "x" * 43, self.server.expected_slug, data, self.server.expected_alt, credit,
        )

        self.assertTrue(response["attached_to_draft"])
        self.assertEqual(response["cover_credit"]["sha256"], digest)
        command, path, headers, body = self.server.requests[0]
        self.assertEqual((command, path), ("POST", "/api/v1/media"))
        self.assertEqual(headers.get("Authorization"), "Bearer ob_" + "x" * 43)
        self.assertIn("multipart/form-data; boundary=", headers.get("Content-Type", ""))
        self.assertIn(b'name="slug"\r\n\r\nverified-article-slug', body)
        self.assertIn(b'name="alt_text"', body)
        self.assertIn(b'name="cover_credit"', body)
        self.assertIn(b'name="file"; filename="cover.jpg"', body)
        self.assertIn(data, body)

    def test_api_client_does_not_follow_redirects(self):
        with self.assertRaises(HTTPError) as raised:
            submit.get_api("/redirect", "ob_" + "x" * 43)
        self.assertEqual(raised.exception.code, 302)
        raised.exception.close()
        self.assertEqual([request[1] for request in self.server.requests], ["/redirect"])

    def test_operator_key_is_read_only_from_environment(self):
        expected = "ob_" + "y" * 43
        with patch.dict("os.environ", {"OPENBLOG_API_KEY": expected}):
            self.assertEqual(submit.load_editorial_key(), expected)
        with patch.dict("os.environ", {"OPENBLOG_API_KEY": ""}):
            with self.assertRaisesRegex(ValueError, "unavailable"):
                submit.load_editorial_key()

    def test_submission_ledger_is_atomic_private_and_reusable(self):
        original_profile = submit.PROFILE
        with tempfile.TemporaryDirectory() as temporary:
            submit.PROFILE = Path(temporary) / "research"
            submit.PROFILE.mkdir()
            entry = {"state": "draft_created", "title": "A test title", "draft_id": "draft-id"}
            submit.save_submission_entry("fingerprint", entry)
            restored = submit.get_submission_entry("fingerprint")
            self.assertEqual(restored["state"], "draft_created")
            self.assertEqual(restored["draft_id"], "draft-id")
            self.assertTrue(restored["updated_at"])
            state_file = submit.PROFILE / "state" / "openblog-submissions.json"
            self.assertTrue(state_file.is_file())
            if os.name == "posix":
                self.assertEqual(state_file.stat().st_mode & 0o777, 0o600)
        submit.PROFILE = original_profile


if __name__ == "__main__":
    unittest.main()
