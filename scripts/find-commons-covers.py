#!/usr/bin/env python3
"""Find Commons photo candidates for editorial review. Never publishes."""
import argparse
from html import unescape
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import time
from urllib.error import HTTPError
from urllib.parse import unquote, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

COMMONS = "https://commons.wikimedia.org/w/api.php"
UPLOAD_HOSTS = {"upload.wikimedia.org", "thumb.wikimedia.org"}
REPO = Path(__file__).resolve().parents[1]
MAX_IMAGE = 5_000_000
SLUG = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
SOF = {0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def checked_url(value, hosts):
    if not isinstance(value, str):
        raise ValueError("missing URL")
    parsed = urlsplit(value)
    if (parsed.scheme != "https" or parsed.hostname not in hosts or parsed.username
            or parsed.password or parsed.port not in (None, 443) or parsed.fragment):
        raise ValueError("unapproved URL")
    return parsed


def fetch_bytes(url, hosts, content_type, limit):
    checked_url(url, hosts)
    request = Request(url, headers={
        "User-Agent": "OpenBlog/1.0 (+https://blog.naborajs.me/policy)",
        "Accept": content_type,
    })
    with build_opener(NoRedirect(), ProxyHandler({})).open(request, timeout=20) as response:
        if response.status != 200 or response.headers.get_content_type().lower() != content_type:
            raise ValueError("unexpected response")
        length = response.headers.get("Content-Length")
        if length and int(length) > limit:
            raise ValueError("response exceeds size limit")
        data = response.read(limit + 1)
    if not data or len(data) > limit:
        raise ValueError("empty or oversized response")
    return data


def plain(value):
    return re.sub(r"\s+", " ", unescape(re.sub(r"<[^>]*>", " ", str(value or "")))).strip()


def jpeg_size(data):
    if len(data) < 4 or data[:2] != b"\xff\xd8" or data[-2:] != b"\xff\xd9":
        raise ValueError("not a complete JPEG")
    pos = 2
    while pos + 4 <= len(data):
        if data[pos] != 0xFF:
            raise ValueError("invalid JPEG marker")
        while pos < len(data) and data[pos] == 0xFF:
            pos += 1
        if pos >= len(data):
            break
        marker = data[pos]
        pos += 1
        if marker in (0xD9, 0xDA):
            break
        if marker in (0xD8, 0x01) or 0xD0 <= marker <= 0xD7:
            continue
        if pos + 2 > len(data):
            break
        size = int.from_bytes(data[pos:pos + 2], "big")
        if size < 2 or pos + size > len(data):
            raise ValueError("invalid JPEG segment")
        if marker in SOF:
            if size < 7:
                break
            return int.from_bytes(data[pos + 5:pos + 7], "big"), int.from_bytes(data[pos + 3:pos + 5], "big")
        pos += size
    raise ValueError("missing JPEG frame")


def landscape(width, height):
    return (type(width) is int and type(height) is int and width >= 1200 and height >= 630
            and width * height <= 40_000_000 and 1.3 <= width / height <= 2.4)


def candidate(page):
    try:
        info = page["imageinfo"][0]
        meta = info["extmetadata"]
        if info.get("mime") != "image/jpeg" or not landscape(info.get("width"), info.get("height")):
            return None
        source = info["descriptionurl"]
        source_url = checked_url(source, {"commons.wikimedia.org"})
        if source_url.query or not unquote(source_url.path).startswith("/wiki/File:"):
            return None
        creator = plain(meta.get("Artist", {}).get("value"))
        license_name = plain(meta.get("LicenseShortName", {}).get("value"))
        license_url = str(meta.get("LicenseUrl", {}).get("value") or "").strip()
        if license_url.startswith("http://"):
            license_url = "https://" + license_url[7:]
        license_path = checked_url(license_url, {"creativecommons.org"})
        if license_path.query or not creator or len(creator) > 240 or len(license_name) > 120:
            return None
        normalized = license_name.casefold().replace("-", " ")
        by = re.fullmatch(r"cc by (2\.0|2\.5|3\.0|4\.0)", normalized)
        public = normalized in {"cc0", "public domain"}
        path = license_path.path.rstrip("/")
        if not ((by and path == "/licenses/by/" + by.group(1)) or
                (public and re.fullmatch(r"/publicdomain/(?:zero|mark)/1\.0(?:/deed\.[a-zA-Z-]+)?", path))):
            return None
        download = info.get("thumburl") or info["url"]
        checked_url(download, UPLOAD_HOSTS)
        if info.get("thumbmime", info.get("mime")) != "image/jpeg":
            return None
        return {"provider": "Wikimedia Commons", "source_url": source, "creator": creator,
                "license": license_name, "license_url": license_url, "download_url": download,
                "width": info["width"], "height": info["height"], "media_type": "unreviewed",
                "review_status": "visual_and_rights_review_required"}
    except (KeyError, IndexError, TypeError, ValueError):
        return None


def search(query):
    if not isinstance(query, str) or not 1 <= len(query.strip()) <= 200:
        raise ValueError("query must contain 1 to 200 characters")
    params = urlencode({"action": "query", "format": "json", "formatversion": "2",
                        "generator": "search", "gsrsearch": query.strip(),
                        "gsrnamespace": "6", "gsrlimit": "10", "prop": "imageinfo",
                        "iiprop": "url|size|mime|thumbmime|extmetadata", "iiurlwidth": "1800"})
    for attempt in range(3):
        try:
            result = json.loads(fetch_bytes(COMMONS + "?" + params, {"commons.wikimedia.org"}, "application/json", 1_000_000))
        except HTTPError as error:
            if error.code not in (429, 503) or attempt == 2:
                raise
            time.sleep(2 ** attempt)
            continue
        if result.get("error", {}).get("code") == "cirrussearch-too-busy-error" and attempt < 2:
            time.sleep(2 ** attempt)
            continue
        break
    if "error" in result:
        raise ValueError("Commons search returned an API error")
    pages = result.get("query", {}).get("pages", [])
    if not isinstance(pages, list):
        raise ValueError("invalid Commons search response")
    return [item for page in sorted(pages[:10], key=lambda page: page.get("index", 999))
            if (item := candidate(page))]


def private_directory(value):
    path = Path(value).absolute()
    if ".." in path.parts or any(part.is_symlink() for part in (path, *path.parents)):
        raise ValueError("staging path must not contain symlinks or parent traversal")
    resolved = path.resolve()
    if resolved == REPO or REPO in resolved.parents:
        raise ValueError("stage photos outside the repository")
    if not path.exists():
        path.mkdir(mode=0o700)
    if not path.is_dir() or (os.name != "nt" and path.stat().st_mode & 0o077):
        raise ValueError("staging directory must be private")
    return path


def write_private(path, data):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, "wb") as output:
            output.write(data)
    except BaseException:
        path.unlink(missing_ok=True)
        raise


def stage(item, directory, slug, title):
    data = fetch_bytes(item["download_url"], UPLOAD_HOSTS, "image/jpeg", MAX_IMAGE)
    width, height = jpeg_size(data)
    if not landscape(width, height):
        raise ValueError("download is not a suitable landscape JPEG")
    digest = hashlib.sha256(data).hexdigest()
    name = "candidate-" + digest
    image_path, record_path = directory / (name + "-cover.jpg"), directory / (name + ".json")
    record = {"slug": slug, "title": title, "cover_file": image_path.name, "cover_alt": "",
              "rights_verified": False, "image_source": {**item, "source_sha256": digest,
              "visual_review": "", "relevance": ""}}
    write_private(image_path, data)
    try:
        write_private(record_path, (json.dumps(record, ensure_ascii=False, indent=2) + "\n").encode())
    except BaseException:
        image_path.unlink(missing_ok=True)
        raise
    return {"image": image_path.name, "record": record_path.name, "sha256": digest}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--query", required=True)
    parser.add_argument("--limit", type=int, default=3, choices=range(1, 6))
    parser.add_argument("--stage-dir")
    parser.add_argument("--slug")
    parser.add_argument("--title")
    args = parser.parse_args()
    try:
        directory = None
        if args.stage_dir:
            if (not args.slug or len(args.slug) > 120 or not SLUG.fullmatch(args.slug)
                    or not args.title or len(args.title.strip()) > 180):
                raise ValueError("staging requires a valid --slug and --title")
            directory = private_directory(args.stage_dir)
        results, seen = [], set()
        for item in search(args.query):
            if item["source_url"] in seen:
                continue
            seen.add(item["source_url"])
            if directory:
                item["staged"] = stage(item, directory, args.slug, args.title.strip())
            results.append(item)
            if len(results) >= args.limit:
                break
        print(json.dumps({"status": "review_required", "candidates": results}, ensure_ascii=False, indent=2))
    except (OSError, ValueError, KeyError, TypeError) as error:
        print(json.dumps({"status": "error", "reason": str(error)[:180]}), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
