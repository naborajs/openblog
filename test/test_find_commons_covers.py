import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from urllib.error import HTTPError


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "find-commons-covers.py"
SPEC = importlib.util.spec_from_file_location("find_commons_covers", SCRIPT)
covers = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(covers)


def page():
    return {"index": 1, "imageinfo": [{
        "mime": "image/jpeg", "thumbmime": "image/jpeg", "width": 2400, "height": 1600,
        "descriptionurl": "https://commons.wikimedia.org/wiki/File:Notebook.jpg",
        "thumburl": "https://upload.wikimedia.org/example/Notebook.jpg",
        "extmetadata": {"Artist": {"value": "<a>Example Artist</a>"},
                        "LicenseShortName": {"value": "CC BY 4.0"},
                        "LicenseUrl": {"value": "https://creativecommons.org/licenses/by/4.0/"}},
    }]}


def jpeg(width, height):
    return (b"\xff\xd8\xff\xc0\x00\x11\x08" + height.to_bytes(2, "big")
            + width.to_bytes(2, "big") + b"\x00" * 10 + b"\xff\xd9")


class CommonsCoverTests(unittest.TestCase):
    def test_candidate_is_unreviewed_and_requires_matching_license(self):
        value = covers.candidate(page())
        self.assertEqual(value["creator"], "Example Artist")
        self.assertEqual(value["media_type"], "unreviewed")
        for field, invalid in (("LicenseShortName", "CC BY-SA 4.0"),
                               ("LicenseUrl", "https://creativecommons.org/licenses/by/3.0/"),
                               ("Artist", "")):
            item = page()
            item["imageinfo"][0]["extmetadata"][field]["value"] = invalid
            self.assertIsNone(covers.candidate(item))

    def test_rejects_non_photo_formats_bad_dimensions_and_untrusted_urls(self):
        for field, invalid in (("mime", "image/png"), ("width", 900),
                               ("height", 4000), ("thumburl", "http://upload.wikimedia.org/x"),
                               ("descriptionurl", "https://commons.wikimedia.org.evil.test/wiki/File:X")):
            item = page()
            item["imageinfo"][0][field] = invalid
            self.assertIsNone(covers.candidate(item))
        for url in ("https://user@upload.wikimedia.org/x", "https://upload.wikimedia.org:444/x"):
            with self.assertRaises(ValueError):
                covers.checked_url(url, covers.UPLOAD_HOSTS)

    def test_stage_hashes_bytes_and_never_approves_or_overwrites(self):
        data = jpeg(1800, 1200)
        self.assertEqual(covers.jpeg_size(data), (1800, 1200))
        with tempfile.TemporaryDirectory() as tmp, patch.object(covers, "fetch_bytes", return_value=data):
            directory = covers.private_directory(tmp)
            result = covers.stage(covers.candidate(page()), directory, "test-article", "Test article")
            self.assertEqual(result["sha256"], hashlib.sha256(data).hexdigest())
            record = json.loads((directory / result["record"]).read_text(encoding="utf-8"))
            self.assertFalse(record["rights_verified"])
            self.assertEqual(record["cover_alt"], "")
            self.assertEqual((directory / result["image"]).read_bytes(), data)
            with self.assertRaises(FileExistsError):
                covers.stage(covers.candidate(page()), directory, "test-article", "Test article")
            self.assertEqual((directory / result["image"]).read_bytes(), data)

    def test_invalid_jpeg_and_repository_staging_are_rejected(self):
        with self.assertRaises(ValueError):
            covers.jpeg_size(b"not a jpeg")
        with self.assertRaises(ValueError):
            covers.private_directory(covers.REPO / "private-candidates")

    def test_search_retries_rate_limits_and_validates_results(self):
        error = HTTPError(covers.COMMONS, 429, "rate limited", {}, None)
        self.addCleanup(error.close)
        result = json.dumps({"query": {"pages": [page()]}}).encode()
        with patch.object(covers, "fetch_bytes", side_effect=[error, result]), patch.object(covers.time, "sleep") as sleep:
            self.assertEqual(len(covers.search("notebook")), 1)
            sleep.assert_called_once()
        with self.assertRaises(ValueError):
            covers.search("")


if __name__ == "__main__":
    unittest.main()
