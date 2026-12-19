#!/usr/bin/env python3
"""Submit a reviewed OpenBlog draft with a locally staged, rights-checked cover."""
import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
import hashlib
from html import unescape
import json
import math
import os
from pathlib import Path
import re
from urllib.error import HTTPError, URLError
from urllib.parse import unquote, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

try:
    import fcntl
except ImportError:  # Windows test runners do not need cross-process locking.
    fcntl = None

PROFILE = Path(os.environ.get("OPENBLOG_PROFILE", Path.home() / ".hermes/profiles/research"))
STAGING = PROFILE / "blog_images/covers"
CREDITS = PROFILE / "blog_images/credits"
ORIGIN = os.environ.get("OPENBLOG_ORIGIN", "https://blog.naborajs.me").rstrip("/")
LOCAL_API = os.environ.get("OPENBLOG_LOCAL_API", "http://127.0.0.1:3100").rstrip("/")
COVER_RE = re.compile(r"^[a-z0-9-]{3,112}-cover[.]jpg$")
KEY_RE = re.compile(r"ob_[A-Za-z0-9_-]{43}")
DRAFT_ID_RE = re.compile(r"^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$", re.I)
SLUG_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
ALLOWED = {"section","title","topic","summary","body","cover_file","cover_alt","video_url","video_captions","transcript","sources","related_slugs","locations","geography_review","source_review"}
PLACEHOLDERS = re.compile(r"\b(?:lorem ipsum|todo:|citation needed|insert (?:source|citation|example)|to be added)\b", re.I)

class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

def jpeg_dimensions(data):
    if len(data) < 4 or data[:2] != b"\xff\xd8" or data[-2:] != b"\xff\xd9":
        raise ValueError("cover is not a complete JPEG")
    sof = {0xC0,0xC1,0xC2,0xC3,0xC5,0xC6,0xC7,0xC9,0xCA,0xCB,0xCD,0xCE,0xCF}
    pos = 2
    while pos + 4 <= len(data):
        if data[pos] != 0xFF:
            pos += 1
            continue
        while pos < len(data) and data[pos] == 0xFF:
            pos += 1
        if pos >= len(data):
            break
        marker = data[pos]
        pos += 1
        if marker in (0xD8,0xD9,0x01) or 0xD0 <= marker <= 0xD7:
            continue
        if marker == 0xDA:
            break
        if pos + 2 > len(data):
            break
        length = int.from_bytes(data[pos:pos+2], "big")
        if length < 2 or pos + length > len(data):
            raise ValueError("invalid JPEG segment")
        if marker in sof:
            if length < 7:
                raise ValueError("invalid JPEG frame")
            height = int.from_bytes(data[pos+3:pos+5], "big")
            width = int.from_bytes(data[pos+5:pos+7], "big")
            return width, height
        pos += length
    raise ValueError("JPEG dimensions could not be read")

def safe_https_bytes(url, host, limit, content_types):
    parsed = urlsplit(url) if isinstance(url, str) else None
    hosts = {host} if isinstance(host, str) else set(host)
    if (not parsed or parsed.scheme != "https" or parsed.hostname not in hosts or parsed.username or parsed.password
            or parsed.port not in (None, 443) or parsed.fragment):
        raise ValueError("image source must use an approved HTTPS host")
    request = Request(url, headers={
        "User-Agent": "OpenBlog/1.0 (+https://blog.naborajs.me/policy)",
        "Accept": ", ".join(content_types),
    })
    try:
        with build_opener(NoRedirect(), ProxyHandler({})).open(request, timeout=20) as response:
            if response.status != 200:
                raise ValueError("image source returned an unexpected status")
            content_type = response.headers.get_content_type().casefold()
            if content_type not in content_types:
                raise ValueError("image source returned an unsupported content type")
            declared = response.headers.get("Content-Length")
            if declared and int(declared) > limit:
                raise ValueError("image source exceeds the download limit")
            data = response.read(limit + 1)
    except HTTPError as error:
        raise ValueError("approved image source returned HTTP " + str(error.code)) from error
    if not data or len(data) > limit:
        raise ValueError("image source is empty or exceeds the download limit")
    return data


def plain_metadata(value):
    value = re.sub(r"<[^>]*>", " ", str(value or ""))
    return re.sub(r"\s+", " ", unescape(value)).strip()


def commons_cover(filename, alt, slug, title):
    if not isinstance(filename, str) or not COVER_RE.fullmatch(filename):
        raise ValueError("cover_file must be one *-cover.jpg rights-record filename")
    if not isinstance(alt, str) or not alt.strip() or len(alt.strip()) > 180:
        raise ValueError("cover_alt must contain 1 to 180 characters")
    if STAGING.is_symlink() or not STAGING.is_dir():
        raise ValueError("private image-rights directory is unavailable")
    os.chmod(STAGING, 0o700)
    credit_path = CREDITS / (filename[:-10] + ".json")
    if CREDITS.is_symlink() or not CREDITS.is_dir() or credit_path.is_symlink() or not credit_path.is_file() or credit_path.stat().st_size > 32_000:
        raise ValueError("matching private image-rights record is required")
    os.chmod(CREDITS, 0o700)
    os.chmod(credit_path, 0o600)
    credit = json.loads(credit_path.read_text(encoding="utf-8"))
    source_info = credit.get("image_source")
    if credit.get("rights_verified") is not True or not isinstance(source_info, dict):
        raise ValueError("image-rights record must be verified")
    if credit.get("slug") != slug or credit.get("title") != title or credit.get("cover_file") != filename:
        raise ValueError("rights record must match the article and cover filename")
    if str(credit.get("cover_alt", "")).strip() != alt.strip():
        raise ValueError("draft alt text must match the rights record")
    if source_info.get("provider") != "Wikimedia Commons":
        raise ValueError("only verified Wikimedia Commons photo sources are enabled")
    if source_info.get("media_type") != "photograph":
        raise ValueError("the selected asset must be a researched photograph, not generated art, a diagram, or a screenshot")
    visual_review = plain_metadata(source_info.get("visual_review"))
    relevance = plain_metadata(source_info.get("relevance"))
    if not 20 <= len(visual_review) <= 500 or not 20 <= len(relevance) <= 500:
        raise ValueError("rights record must document visual inspection and article-specific relevance")
    source_url = str(source_info.get("source_url", "")).strip()
    license_url = str(source_info.get("license_url", "")).strip()
    creator = plain_metadata(source_info.get("creator"))
    license_name = plain_metadata(source_info.get("license"))
    download_url = str(source_info.get("download_url", "")).strip()
    source_digest = str(source_info.get("source_sha256", "")).strip().lower()
    parsed_source = urlsplit(source_url)
    if (parsed_source.scheme != "https" or parsed_source.hostname != "commons.wikimedia.org"
            or parsed_source.username or parsed_source.password or parsed_source.query or parsed_source.fragment
            or not unquote(parsed_source.path).startswith("/wiki/File:") or not creator or len(creator) > 240
            or not license_name or len(license_name) > 120):
        raise ValueError("rights record needs a Wikimedia file page, named creator, and license")
    if not re.fullmatch(r"[0-9a-f]{64}", source_digest):
        raise ValueError("rights record needs the SHA-256 of the selected Commons image")

    file_title = unquote(parsed_source.path).removeprefix("/wiki/")
    query = urlencode({
        "action": "query", "titles": file_title, "prop": "imageinfo",
        "iiprop": "url|extmetadata", "iiurlwidth": "1800", "format": "json", "formatversion": "2",
    })
    api_data = safe_https_bytes(
        "https://commons.wikimedia.org/w/api.php?" + query,
        "commons.wikimedia.org", 1_000_000, ["application/json"],
    )
    try:
        api_result = json.loads(api_data)
        page = api_result["query"]["pages"][0]
        image_info = page["imageinfo"][0]
        metadata = image_info["extmetadata"]
    except (KeyError, IndexError, TypeError, json.JSONDecodeError) as error:
        raise ValueError("Commons did not return usable file and license metadata") from error
    if page.get("missing") is not None:
        raise ValueError("Commons file page does not exist")
    canonical_page = urlsplit(str(image_info.get("descriptionurl", "")))
    if canonical_page.hostname != "commons.wikimedia.org" or unquote(canonical_page.path).casefold() != unquote(parsed_source.path).casefold():
        raise ValueError("rights record does not point to the canonical Commons file page")

    commons_license = plain_metadata(metadata.get("LicenseShortName", {}).get("value"))
    commons_license_url = str(metadata.get("LicenseUrl", {}).get("value") or "").strip()
    if commons_license.casefold() != license_name.casefold():
        raise ValueError("recorded license does not match the Commons file page")
    normalized_license = commons_license.casefold().replace("-", " ")
    if not (normalized_license in {"cc0", "public domain"}
            or normalized_license in {"cc by 2.0", "cc by 2.5", "cc by 3.0", "cc by 4.0"}):
        raise ValueError("only CC0, public-domain, or attribution-only CC BY cover photos are enabled")
    if commons_license_url.startswith("http://"):
        commons_license_url = "https://" + commons_license_url[len("http://"):]
    provided_license = urlsplit(license_url)
    canonical_license = urlsplit(commons_license_url)
    if (provided_license.scheme != "https" or provided_license.hostname != canonical_license.hostname
            or provided_license.path.rstrip("/").casefold() != canonical_license.path.rstrip("/").casefold()):
        raise ValueError("recorded license URL does not match the Commons file page")
    artist = plain_metadata(metadata.get("Artist", {}).get("value"))
    if not artist or creator.casefold() not in artist.casefold():
        raise ValueError("recorded creator does not match the Commons file page")

    canonical_asset = str(image_info.get("thumburl") or image_info.get("url") or "")
    provided_asset = urlsplit(download_url)
    expected_asset = urlsplit(canonical_asset)
    if (not canonical_asset or expected_asset.scheme != "https" or expected_asset.hostname not in {"upload.wikimedia.org", "thumb.wikimedia.org"}
            or provided_asset.scheme != "https" or provided_asset.hostname != expected_asset.hostname
            or provided_asset.username or provided_asset.password or unquote(provided_asset.path) != unquote(expected_asset.path)):
        raise ValueError("download URL does not match the Commons image asset")

    data = safe_https_bytes(canonical_asset, {"upload.wikimedia.org", "thumb.wikimedia.org"}, 5_000_000, ["image/jpeg"])
    if hashlib.sha256(data).hexdigest() != source_digest:
        raise ValueError("downloaded Commons image does not match the recorded SHA-256")
    width, height = jpeg_dimensions(data)
    if width < 1200 or height < 630 or not 1.3 <= width / height <= 2.4:
        raise ValueError("Commons image must be a landscape JPEG of at least 1200 by 630")
    credit_line = f"Image credit: [{creator}]({source_url}); [{license_name}]({license_url})."
    credit = {
        "provider": "Wikimedia Commons", "creator": creator, "license": license_name,
        "source_url": source_url, "license_url": license_url,
        "sha256": hashlib.sha256(data).hexdigest(), "media_type": "photograph",
        "visual_review": visual_review, "relevance": relevance,
    }
    return data, hashlib.sha256(data).hexdigest(), credit_line, credit

def repeated_prose_paragraph(body):
    """Detect exact repeated prose while ignoring fenced code and Markdown blocks."""
    seen = set()
    fence = None
    lines = []
    paragraphs = []
    for line in body.splitlines():
        marker = re.match(r"^\s{0,3}(```+|~~~+)", line)
        if marker:
            if lines:
                paragraphs.append("\n".join(lines))
                lines = []
            if fence is None:
                fence = marker.group(1)[0]
            elif marker.group(1)[0] == fence:
                fence = None
            continue
        if fence is not None:
            continue
        if not line.strip():
            if lines:
                paragraphs.append("\n".join(lines))
                lines = []
        else:
            lines.append(line)
    if lines:
        paragraphs.append("\n".join(lines))
    for paragraph in paragraphs:
        if re.search(r"(?m)^\s*(?:#{1,6}\s|>|[-*+]\s|\d+\.\s|\|)", paragraph):
            continue
        normalized = " ".join(paragraph.casefold().split())
        if len(normalized) < 100:
            continue
        if normalized in seen:
            return True
        seen.add(normalized)
    return False


def has_news_inline_evidence(body, sources):
    """Check for a listed source in prose, excluding fenced and inline code."""
    prose = re.sub(r"```[^\n]*\n.*?```|~~~[^\n]*\n.*?~~~", "", body, flags=re.S)
    prose = re.sub(r"`[^`\n]*`", "", prose)
    for match in re.finditer(r"(?<!!)\[(\d{1,3})\](?!\()", prose):
        if 1 <= int(match.group(1)) <= len(sources):
            return True
    urls = {source.get("url") for source in sources if isinstance(source, dict)}
    return any(match.group(1) in urls for match in re.finditer(r"\[[^\]\n]+\]\((https://[^\s()]+)\)", prose))


def review_news_sources(draft):
    """Private comparison notes only. No fetching arbitrary links or copying notes into posts."""
    sources = draft["sources"]
    review = draft.get("source_review")
    if not isinstance(review, list) or len(review) != len(sources):
        raise ValueError("source_review must contain one entry per source in citation order")

    def words(value):
        return re.findall(r"[^\W_]+", value.casefold())

    def phrases(tokens):
        return {tuple(tokens[i:i+12]) for i in range(len(tokens)-11)}

    body = re.sub(r"~~~.*?~~~|" + chr(96)*3 + r".*?" + chr(96)*3, "", draft["body"], flags=re.S)
    body = re.sub(chr(96) + "[^" + chr(96) + "\n]+" + chr(96), "", body)
    article = phrases(words(body)) | phrases(words(draft.get("summary", "")))
    citations = set(re.findall(r"(?<!!)\[(\d+)\](?!\()", body))
    groups = set()
    hosts = set()
    excerpts = set()
    for index, (source, item) in enumerate(zip(sources, review), 1):
        if not isinstance(item, dict) or item.get("url") != source["url"]:
            raise ValueError("source_review URL must match its source in order")
        if not all(isinstance(item.get(k), str) and item[k].strip() for k in ("origin", "claim", "excerpt")):
            raise ValueError("supply the originating publisher, supported claim and short source excerpt")
        excerpt = words(item["excerpt"])
        if not 20 <= len(excerpt) <= 80 or tuple(excerpt) in excerpts:
            raise ValueError("supply a distinct 20 to 80 word source excerpt for each claim")
        excerpts.add(tuple(excerpt))
        if article & phrases(excerpt):
            raise ValueError(f"source {index} overlaps the story by at least 12 consecutive words; review independently")
        if words(source["title"]) == words(draft["title"]):
            raise ValueError("write an original headline")
        if str(index) in citations or "](" + source["url"] + ")" in body:
            groups.add(tuple(words(item["origin"])))
            hosts.add(urlsplit(source["url"]).hostname.casefold().removeprefix("www."))
    if len(groups) < 2 or len(hosts) < 2:
        raise ValueError("cite at least two independent originating publishers inline")


def validate_publication(draft, credit_line):
    if draft.get("section") == "news" and "locations" not in draft:
        raise ValueError("news drafts must explicitly include a locations array; use [] when no place is safely verified")
    body = draft.get("body")
    if not isinstance(body, str) or PLACEHOLDERS.search(body):
        raise ValueError("article body is missing or contains a draft placeholder")
    minimum_words = 250 if draft["section"] == "news" else 650
    if len(body.split()) < minimum_words:
        raise ValueError(f"article needs at least {minimum_words} words before it can publish")
    minimum_headings = 2 if draft["section"] == "news" else 3
    if len(re.findall(r"(?m)^#{2,3}[ \t]+", body)) < minimum_headings:
        raise ValueError(f"article needs at least {minimum_headings} useful section headings")
    if repeated_prose_paragraph(body):
        raise ValueError("article repeats a substantial prose paragraph; remove duplicated boilerplate")
    sources = draft.get("sources")
    if not isinstance(sources, list) or len(sources) < 3 or len(sources) > 12:
        raise ValueError("article needs three to twelve specific source links")
    hosts = set()
    urls = set()
    for source in sources:
        if not isinstance(source, dict):
            raise ValueError("each source must include a title and HTTPS URL")
        address = source.get("url")
        title = source.get("title")
        parsed = urlsplit(address) if isinstance(address, str) else None
        if not parsed or parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
            raise ValueError("sources must be direct HTTPS links without embedded credentials")
        normalized = address.strip().rstrip("/").casefold()
        if normalized in urls:
            raise ValueError("source URLs must be unique")
        urls.add(normalized)
        hosts.add(parsed.hostname.casefold())
        if not isinstance(title, str) or not title.strip() or len(title.strip()) > 180:
            raise ValueError("every source needs a descriptive title")
    if len(hosts) < 2:
        raise ValueError("sources must come from at least two distinct hosts")
    if draft.get("section") == "news" and not has_news_inline_evidence(body, sources):
        raise ValueError("cite a listed source in the news body before publishing")
    if "locations" in draft:
        draft["locations"] = validate_story_locations(draft["locations"], sources)
    if draft.get("section") == "news":
        review_news_sources(draft)
        validate_geography_review(draft.get("geography_review"), sources, draft["locations"])
    elif "geography_review" in draft:
        raise ValueError("geography_review is only allowed on news drafts")
    if credit_line.casefold() not in body.casefold():
        raise ValueError("the verified cover credit must be visible in the article body")

def validate_story_locations(locations, sources):
    if not isinstance(locations, list) or len(locations) > 8:
        raise ValueError("locations must be a list of at most eight verified places")
    source_urls = {source.get("url") for source in sources if isinstance(source, dict)}
    cleaned = []
    seen = set()
    required = {"name", "country", "context", "latitude", "longitude", "source_url", "verified"}
    allowed = required | {"region"}
    for location in locations:
        if not isinstance(location, dict) or not required.issubset(location) or not set(location).issubset(allowed):
            raise ValueError("each new location needs name, optional region, country, context, coordinates, source_url, and verified")
        name = location["name"].strip() if isinstance(location["name"], str) else ""
        raw_region = location.get("region", "")
        region = raw_region.strip() if isinstance(raw_region, str) else None
        country = location["country"].strip() if isinstance(location["country"], str) else ""
        context = location["context"].strip() if isinstance(location["context"], str) else ""
        latitude = location["latitude"]
        longitude = location["longitude"]
        source_url = location["source_url"]
        if (not name or len(name) > 120 or region is None or len(region) > 100 or not country or len(country) > 80
                or not context or len(context) > 320 or type(latitude) not in (int, float) or not math.isfinite(latitude)
                or not -90 <= latitude <= 90 or type(longitude) not in (int, float) or not math.isfinite(longitude)
                or not -180 <= longitude <= 180 or location["verified"] is not True
                or not isinstance(source_url, str) or len(source_url) > 1200):
            raise ValueError("location hierarchy, source-backed context, coordinates, or verification are invalid")
        parsed = urlsplit(source_url)
        if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password or source_url not in source_urls:
            raise ValueError("each location must cite one of the article's HTTPS sources")
        key = (name.casefold(), region.casefold(), country.casefold(), latitude, longitude, source_url)
        if key in seen:
            raise ValueError("duplicate locations are not allowed")
        seen.add(key)
        cleaned.append({"name": name, **({"region": region} if region else {}), "country": country,
                        "context": context, "latitude": latitude, "longitude": longitude,
                        "source_url": source_url, "verified": True})
    return cleaned

def validate_geography_review(review, sources, locations):
    """Validate news geography_review metadata against draft sources and locations."""
    if not isinstance(review, dict):
        raise ValueError("news drafts must include a geography_review object")
    if set(review) != {"decision", "reason", "source_urls"}:
        raise ValueError("geography_review must contain exactly decision, reason, and source_urls")
    decision = review["decision"]
    if not isinstance(decision, str) or decision not in ("verified", "unlocated"):
        raise ValueError("geography_review decision must be verified or unlocated")
    raw_reason = review["reason"]
    reason = raw_reason.strip() if isinstance(raw_reason, str) else ""
    if not 20 <= len(reason) <= 320:
        raise ValueError("geography_review reason must contain 20 to 320 characters")
    source_urls = review["source_urls"]
    if not isinstance(source_urls, list) or not 1 <= len(source_urls) <= 12:
        raise ValueError("geography_review source_urls must list 1 to 12 exact draft source URLs")
    draft_source_urls = {source.get("url") for source in sources if isinstance(source, dict)}
    seen_urls = set()
    for url in source_urls:
        if not isinstance(url, str) or url not in draft_source_urls:
            raise ValueError("geography_review source_urls must contain exact URLs from the draft sources")
        if url in seen_urls:
            raise ValueError("geography_review source_urls must be unique")
        seen_urls.add(url)
    if decision == "verified":
        if not locations:
            raise ValueError("verified geography_review requires at least one verified location")
        for location in locations:
            if location["source_url"] not in seen_urls:
                raise ValueError("every location source_url must be listed in geography_review source_urls")
    elif locations:
        raise ValueError("unlocated geography_review requires locations to be empty")

def api_request(method, path, key=None, payload=None, idempotency=None, multipart=None):
    if not path.startswith("/") or path.startswith("//"):
        raise ValueError("API path must be a local absolute path")
    headers = {"Accept": "application/json", "User-Agent": "OpenBlog/1.0 (+https://blog.naborajs.me/policy)"}
    if key:
        headers["Authorization"] = "Bearer " + key
    if idempotency:
        headers["Idempotency-Key"] = idempotency
    if multipart is not None:
        boundary = "----OpenBlog" + os.urandom(18).hex()
        chunks = []
        for name, value in multipart["fields"].items():
            chunks.extend((
                f"--{boundary}\r\n".encode(),
                f'Content-Disposition: form-data; name="{name}"\r\n\r\n'.encode(),
                str(value).encode("utf-8"), b"\r\n",
            ))
        chunks.extend((
            f"--{boundary}\r\n".encode(),
            f'Content-Disposition: form-data; name="file"; filename="cover.jpg"\r\n'.encode(),
            b"Content-Type: image/jpeg\r\n\r\n", multipart["file"], b"\r\n",
            f"--{boundary}--\r\n".encode(),
        ))
        request_data = b"".join(chunks)
        headers["Content-Type"] = f"multipart/form-data; boundary={boundary}"
    elif payload is not None:
        request_data = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        headers["Content-Type"] = "application/json"
    else:
        request_data = None
    request = Request(LOCAL_API + path, data=request_data, headers=headers, method=method)
    # Never forward a bearer credential through an ambient proxy or redirect.
    opener = build_opener(NoRedirect(), ProxyHandler({}))
    with opener.open(request, timeout=20) as response:
        if response.headers.get_content_type() != "application/json":
            raise ValueError("OpenBlog API returned a non-JSON response")
        raw = response.read(1_000_001)
        if len(raw) > 1_000_000:
            raise ValueError("OpenBlog API response exceeded the size limit")
        return response.status, json.loads(raw)


def get_api(path, key=None):
    return api_request("GET", path, key=key)


def post_api(path, key, payload, idempotency=None):
    return api_request("POST", path, key=key, payload=payload, idempotency=idempotency)


def patch_api(path, key, payload):
    return api_request("PATCH", path, key=key, payload=payload)


def upload_media(key, slug, data, alt, credit):
    if len(data) > 5_000_000:
        raise ValueError("verified cover exceeds the API's 5 MB upload limit")
    status, result = api_request("POST", "/api/v1/media", key=key, multipart={
        "fields": {
            "slug": slug,
            "alt_text": alt.strip(),
            "cover_credit": json.dumps(credit, ensure_ascii=False, separators=(",", ":")),
        },
        "file": data,
    })
    digest = hashlib.sha256(data).hexdigest()
    uploaded_credit = result.get("cover_credit") if isinstance(result, dict) else None
    if (status != 201 or not isinstance(result, dict) or result.get("success") is not True
            or result.get("slug") != slug or result.get("cover_alt") != alt.strip()
            or not isinstance(uploaded_credit, dict) or uploaded_credit.get("sha256") != digest
            or not isinstance(result.get("cover_url"), str)):
        raise ValueError("media API did not confirm the verified image and rights metadata")
    return result

def load_editorial_key():
    key = os.environ.get("OPENBLOG_API_KEY", "").strip()
    if not KEY_RE.fullmatch(key):
        raise ValueError("OPENBLOG_API_KEY is unavailable to this Hermes run")
    return key

def read_public_article(slug):
    status, article = get_api("/api/v1/articles/" + slug)
    if status != 200:
        raise ValueError("published article could not be read from the local API")
    if not isinstance(article, dict) or article.get("slug") != slug or not isinstance(article.get("title"), str):
        raise ValueError("published article API response did not match the requested slug")
    return article

def verify_public_cover(cover_url, digest):
    data = safe_https_bytes(cover_url, "blog.naborajs.me", 5_000_000, ["image/jpeg"])
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError("public cover did not return the verified Commons image bytes")

def verify_public_attribution(slug, credit):
    page_url = ORIGIN + "/articles/" + slug
    page = safe_https_bytes(page_url, "blog.naborajs.me", 1_000_000, ["text/html"])
    html = page.decode("utf-8", errors="replace")
    if ('class="image-credit"' not in html or
            unescape(credit["creator"]) not in unescape(html) or
            unescape(credit["license"]) not in unescape(html)):
        raise ValueError("public article page did not show the verified photographer and license credit")


def verify_published_article(slug, title, digest, credit):
    article = read_public_article(slug)
    cover_credit = article.get("cover_credit")
    if (article.get("title") != title or not isinstance(article.get("cover_url"), str)
            or not isinstance(cover_credit, dict) or cover_credit.get("sha256") != digest):
        raise ValueError("public article API does not match the saved publication record")
    verify_public_cover(article["cover_url"], digest)
    verify_public_attribution(slug, credit)
    return article

def replace_cover(secret, slug, filename, alt, article, validated=None):
    data, digest, _credit_line, credit = validated or commons_cover(filename, alt, slug, article["title"])
    uploaded = upload_media(secret, slug, data, alt, credit)
    payload = {
        "cover_url": uploaded["cover_url"],
        "cover_alt": uploaded["cover_alt"],
        "cover_credit": uploaded["cover_credit"],
    }
    status, result = patch_api("/api/v1/articles/" + slug, secret, payload)
    if (status != 200 or not isinstance(result, dict) or result.get("success") is not True
            or result.get("slug") != slug or set(result.get("updated_fields", [])) != set(payload)):
        raise ValueError("article PATCH did not confirm the exact cover fields")
    updated = read_public_article(slug)
    updated_credit = updated.get("cover_credit") if isinstance(updated, dict) else None
    if (updated.get("cover_url") != payload["cover_url"] or updated.get("cover_alt") != payload["cover_alt"]
            or not isinstance(updated_credit, dict) or updated_credit.get("sha256") != digest):
        raise ValueError("public article API did not return the uploaded image and verified rights")
    verify_public_cover(payload["cover_url"], digest)
    verify_public_attribution(slug, credit)
    return result


def slug_candidate(title):
    value = unescape(str(title or "")).lower()
    value = re.sub(r"<[^>]*>", " ", value)
    value = value.encode("ascii", "ignore").decode("ascii")
    value = re.sub(r"[^a-z0-9]+", "-", value).strip("-")[:100].rstrip("-")
    return value or "article"


def private_json(path, profile, limit=256_000):
    resolved = path.resolve(strict=True)
    if not resolved.is_relative_to(profile) or resolved.stat().st_size > limit:
        raise ValueError("input JSON must be within the private research profile and within the size limit")
    value = json.loads(resolved.read_text(encoding="utf-8"))
    if not isinstance(value, dict):
        raise ValueError("input JSON must contain one object")
    return value


@contextmanager
def submission_state_lock():
    directory = PROFILE / "state"
    if directory.is_symlink():
        raise ValueError("private submission-state directory must not be a symbolic link")
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    if os.name == "posix" and directory.stat().st_mode & 0o077:
        raise ValueError("private submission-state directory must use mode 0700")
    lock_path = directory / "openblog-submissions.lock"
    if lock_path.is_symlink():
        raise ValueError("private submission-state lock must not be a symbolic link")
    descriptor = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o600)
    try:
        if os.name == "posix" and os.fstat(descriptor).st_mode & 0o077:
            raise ValueError("private submission-state lock must use mode 0600")
        if fcntl is not None:
            fcntl.flock(descriptor, fcntl.LOCK_EX)
        yield directory / "openblog-submissions.json"
    finally:
        if fcntl is not None:
            fcntl.flock(descriptor, fcntl.LOCK_UN)
        os.close(descriptor)


def read_submission_state(path):
    if path.is_symlink():
        raise ValueError("private submission-state file must not be a symbolic link")
    if not path.exists():
        return {}
    if (not path.is_file() or (os.name == "posix" and path.stat().st_mode & 0o077)
            or path.stat().st_size > 5_000_000):
        raise ValueError("private submission-state file is unsafe or too large")
    value = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(value, dict):
        raise ValueError("private submission-state file is invalid")
    return value


def get_submission_entry(fingerprint):
    with submission_state_lock() as path:
        return read_submission_state(path).get(fingerprint)


def save_submission_entry(fingerprint, entry):
    with submission_state_lock() as path:
        state = read_submission_state(path)
        entry["updated_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
        state[fingerprint] = entry
        encoded = json.dumps(state, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        temporary = path.with_name("." + path.name + "." + os.urandom(12).hex() + ".tmp")
        descriptor = os.open(temporary, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        try:
            with os.fdopen(descriptor, "wb") as handle:
                handle.write(encoded)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temporary, path)
            os.chmod(path, 0o600)
        finally:
            if temporary.exists():
                temporary.unlink()


def update_published(slug, update, key, dry_run=False):
    if not SLUG_RE.fullmatch(slug) or len(slug) > 120:
        raise ValueError("update requires a valid published article slug")
    article = read_public_article(slug)
    expected_title = update.get("expected_title")
    if expected_title is not None and (not isinstance(expected_title, str) or expected_title != article["title"]):
        raise ValueError("published title does not match the revision's expected_title")
    allowed = {"slug", "expected_title", "body", "summary", "related_slugs", "locations", "geography_review", "cover_file", "cover_alt"}
    unknown = set(update) - allowed
    if unknown:
        raise ValueError("unsupported revision fields: " + ", ".join(sorted(unknown)))
    patch = {}
    if "body" in update:
        if not isinstance(update["body"], str) or not update["body"].strip() or len(update["body"]) > 50_000:
            raise ValueError("revised body must contain 1 to 50,000 characters")
        patch["body"] = update["body"].strip()
    if "summary" in update:
        if not isinstance(update["summary"], str) or not update["summary"].strip() or len(update["summary"].strip()) > 320:
            raise ValueError("revised summary must contain 1 to 320 characters")
        patch["summary"] = update["summary"].strip()
    if "related_slugs" in update:
        related = update["related_slugs"]
        if (not isinstance(related, list) or len(related) > 8
                or any(not isinstance(item, str) or not SLUG_RE.fullmatch(item) for item in related)
                or len(set(related)) != len(related) or slug in related):
            raise ValueError("related_slugs must contain up to eight unique published slugs")
        for related_slug in related:
            read_public_article(related_slug)
        patch["related_slugs"] = related
    if "locations" in update:
        patch["locations"] = validate_story_locations(update["locations"], article.get("sources", []))
        validate_geography_review(update.get("geography_review"), article.get("sources", []), patch["locations"])
    elif "geography_review" in update:
        raise ValueError("geography_review requires a locations revision")
    cover_file = update.get("cover_file")
    cover_alt = update.get("cover_alt")
    if (cover_file is None) != (cover_alt is None):
        raise ValueError("cover_file and cover_alt must be supplied together")
    cover_data = None
    credit = None
    digest = None
    if cover_file is not None:
        if not isinstance(cover_file, str) or not COVER_RE.fullmatch(cover_file):
            raise ValueError("cover_file must be one verified *-cover.jpg filename")
        if not isinstance(cover_alt, str) or not cover_alt.strip() or len(cover_alt.strip()) > 180:
            raise ValueError("cover_alt must contain 1 to 180 characters")
        cover_data, digest, _credit_line, credit = commons_cover(cover_file, cover_alt, slug, article["title"])
        if dry_run:
            patch.update({"cover_file": cover_file, "cover_alt": cover_alt.strip()})
        else:
            uploaded = upload_media(key, slug, cover_data, cover_alt, credit)
            patch.update({
                "cover_url": uploaded["cover_url"],
                "cover_alt": uploaded["cover_alt"],
                "cover_credit": uploaded["cover_credit"],
            })
    if not patch:
        raise ValueError("revision contains no editable fields")
    if dry_run:
        print(json.dumps({"status": "validated", "slug": slug, "fields": sorted(patch)}))
        return
    status, result = patch_api("/api/v1/articles/" + slug, key, patch)
    if (status != 200 or not isinstance(result, dict) or result.get("success") is not True
            or result.get("slug") != slug or set(result.get("updated_fields", [])) != set(patch)):
        raise ValueError("published article PATCH did not confirm the requested fields")
    updated = read_public_article(slug)
    for field in ("body", "summary", "related_slugs", "locations"):
        if field in patch and updated.get(field) != patch[field]:
            raise ValueError("public article API did not confirm the updated " + field)
    if digest:
        updated_credit = updated.get("cover_credit") if isinstance(updated, dict) else None
        if (not isinstance(updated_credit, dict) or updated_credit.get("sha256") != digest
                or not isinstance(updated.get("cover_url"), str)):
            raise ValueError("public article API did not confirm the uploaded cover rights")
        verify_public_cover(updated["cover_url"], digest)
        verify_public_attribution(slug, credit)
    print(json.dumps({"status": "updated", "slug": slug, "fields": sorted(patch)}))

def main():
    cli = argparse.ArgumentParser()
    cli.add_argument("draft", nargs="?", type=Path)
    cli.add_argument("--update-json", type=Path, help="private JSON revision for PATCHing an existing published article")
    cli.add_argument("--dedupe")
    cli.add_argument("--replace-cover", metavar="SLUG", help="replace only the cover of a published article")
    cli.add_argument("--cover-file", help="private staged *-cover.jpg name for --replace-cover")
    cli.add_argument("--cover-alt", help="literal image description for --replace-cover")
    cli.add_argument("--dry-run", action="store_true", help="Validate only; do not upload or call the API.")
    args = cli.parse_args()
    try:
        public_origin = urlsplit(ORIGIN)
        local_api = urlsplit(LOCAL_API)
        if public_origin.scheme != "https" or public_origin.hostname != "blog.naborajs.me" or public_origin.username or public_origin.password or public_origin.path:
            raise ValueError("OPENBLOG_ORIGIN must match the configured OpenBlog HTTPS site")
        if local_api.scheme != "http" or local_api.hostname not in ("127.0.0.1", "localhost", "::1") or local_api.username or local_api.password:
            raise ValueError("OPENBLOG_LOCAL_API must point to the local OpenBlog HTTP listener")
        profile = PROFILE.resolve(strict=True)

        if args.update_json:
            if args.draft or args.dedupe or args.replace_cover or args.cover_file or args.cover_alt:
                raise ValueError("--update-json cannot be combined with draft or cover-only arguments")
            update = private_json(args.update_json, profile)
            slug = update.get("slug")
            if not isinstance(slug, str):
                raise ValueError("revision JSON needs a slug")
            key = load_editorial_key() if not args.dry_run else ""
            update_published(slug, update, key, args.dry_run)
            return

        if args.replace_cover:
            slug = args.replace_cover.strip()
            if not SLUG_RE.fullmatch(slug) or len(slug) > 120 or args.draft or args.dedupe:
                raise ValueError("use --replace-cover with one article slug and no draft or --dedupe")
            if not isinstance(args.cover_file, str) or not COVER_RE.fullmatch(args.cover_file):
                raise ValueError("--replace-cover requires one private *-cover.jpg rights-record file")
            if not isinstance(args.cover_alt, str) or not args.cover_alt.strip() or len(args.cover_alt.strip()) > 180:
                raise ValueError("--replace-cover requires concise, literal alt text")
            article = read_public_article(slug)
            data, digest, _credit_line, credit = commons_cover(args.cover_file, args.cover_alt, slug, article["title"])
            if args.dry_run:
                print(json.dumps({"status":"validated","slug":slug,"cover_sha256":digest,"cover_credit":credit}))
                return
            key = load_editorial_key()
            result = replace_cover(key, slug, args.cover_file, args.cover_alt, article,
                                   (data, digest, _credit_line, credit))
            updated = read_public_article(slug)
            print(json.dumps({"status":"cover_updated","slug":slug,"cover_url":updated["cover_url"],"cover_sha256":digest}))
            return

        if not args.draft or not args.dedupe or args.cover_file or args.cover_alt:
            raise ValueError("draft submission requires a draft path and --dedupe; use --replace-cover for a published image")
        draft_path = args.draft.resolve(strict=True)
        if not draft_path.is_relative_to(profile) or draft_path.stat().st_size > 256_000:
            raise ValueError("draft must be under the research profile and at most 256 KB")
        identity = args.dedupe.strip().casefold()
        if not identity or len(identity) > 250:
            raise ValueError("dedupe identity must contain 1 to 250 characters")
        draft = json.loads(draft_path.read_text(encoding="utf-8"))
        if not isinstance(draft, dict) or draft.get("section") not in ("news","teaching","find-out"):
            raise ValueError("draft must be an OpenBlog article with a valid section")
        unknown = set(draft) - ALLOWED
        if unknown:
            raise ValueError("unsupported draft fields: " + ", ".join(sorted(unknown)))
        if "cover_url" in draft:
            raise ValueError("direct cover URLs are not accepted; provide cover_file")
        cover_name = draft.get("cover_file")
        if not isinstance(cover_name, str) or not COVER_RE.fullmatch(cover_name):
            raise ValueError("cover_file must be one *-cover.jpg rights-record filename")
        image_slug = cover_name[:-10]
        data, digest, credit_line, credit = commons_cover(cover_name, draft.get("cover_alt"), image_slug, draft.get("title"))
        if not isinstance(draft.get("body"), str):
            raise ValueError("article body is required before publication")
        if credit_line.casefold() not in draft["body"].casefold():
            draft["body"] = draft["body"].rstrip() + "\n\n" + credit_line
        validate_publication(draft, credit_line)
        payload = dict(draft)
        payload.pop("cover_file")
        payload.pop("cover_alt", None)
        payload.pop("geography_review", None)
        payload.pop("source_review", None)
        payload["cover_alt"] = None
        payload["cover_url"] = None
        if args.dry_run:
            print(json.dumps({"status":"validated","cover_file":cover_name,"section":payload["section"]}))
            return
        key = load_editorial_key()
        fingerprint = hashlib.sha256((payload["section"] + ":" + identity).encode()).hexdigest()
        idempotency = "hermes-" + fingerprint
        payload_digest = hashlib.sha256(json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")).hexdigest()
        entry = get_submission_entry(fingerprint)
        existing_entry = entry is not None
        if existing_entry:
            if (not isinstance(entry, dict) or entry.get("payload_sha256") != payload_digest
                    or entry.get("cover_sha256") != digest or entry.get("title") != payload["title"]):
                raise ValueError("this dedupe identity is already linked to a different draft or cover")
            if entry.get("state") == "duplicate_conflict":
                print(json.dumps({"status":"duplicate_conflict","title":payload["title"],"action":"editorial_review_required"}))
                return
            if entry.get("state") == "published":
                slug = entry.get("slug")
                if not isinstance(slug, str) or not SLUG_RE.fullmatch(slug):
                    raise ValueError("private publication ledger has an invalid slug")
                article = verify_published_article(slug, payload["title"], digest, credit)
                print(json.dumps({"status":"already_published","slug":slug,"url":ORIGIN + "/articles/" + slug,"cover_url":article["cover_url"]}))
                return
            if entry.get("state") not in {"creating", "draft_created", "cover_attached"}:
                raise ValueError("private publication ledger has an unknown state")
        else:
            check_path = "/api/v1/articles/check?" + urlencode({"slug": slug_candidate(payload["title"]), "title": payload["title"]})
            check_status, duplicate = get_api(check_path, key)
            if (check_status != 200 or not isinstance(duplicate, dict)
                    or not isinstance(duplicate.get("exists"), bool)):
                raise ValueError("duplicate-check API did not return a valid result")
            if duplicate["exists"]:
                print(json.dumps({"status":"duplicate_skipped","existing_slug":duplicate.get("existing_slug"),"title_duplicate":duplicate.get("title_duplicate")}))
                return
            entry = {
                "state": "creating", "payload_sha256": payload_digest,
                "cover_sha256": digest, "title": payload["title"], "section": payload["section"],
            }
            save_submission_entry(fingerprint, entry)

        duplicate = None
        if existing_entry and entry.get("state") == "creating":
            check_path = "/api/v1/articles/check?" + urlencode({"slug": slug_candidate(payload["title"]), "title": payload["title"]})
            check_status, duplicate = get_api(check_path, key)
            if (check_status != 200 or not isinstance(duplicate, dict)
                    or not isinstance(duplicate.get("exists"), bool)):
                raise ValueError("duplicate-check API did not return a valid result while resuming")

        status, response = post_api("/api/v1/drafts", key, payload, idempotency)
        result = response.get("draft")
        if status not in (200, 201) or not isinstance(result, dict) or not isinstance(result.get("id"), str) or not DRAFT_ID_RE.fullmatch(result["id"]):
            raise ValueError("draft API response was incomplete")
        if not isinstance(result.get("slug"), str) or not SLUG_RE.fullmatch(result["slug"]):
            raise ValueError("draft API returned an invalid article slug")
        if entry.get("draft_id") and entry["draft_id"] != result["id"]:
            raise ValueError("idempotent draft response does not match the private recovery ledger")
        if entry.get("slug") and entry["slug"] != result["slug"]:
            raise ValueError("idempotent draft slug does not match the private recovery ledger")
        if duplicate and duplicate["exists"]:
            matching_slugs = {match.get("slug") for match in duplicate.get("matches", []) if isinstance(match, dict)}
            if result["slug"] not in matching_slugs:
                entry["state"] = "duplicate_conflict"
                save_submission_entry(fingerprint, entry)
                print(json.dumps({"status":"duplicate_conflict","existing_slug":duplicate.get("existing_slug"),"created_slug":result["slug"],"action":"no_publish_editorial_review_required"}))
                return
        entry.update({"state": "draft_created", "draft_id": result["id"], "slug": result["slug"]})
        save_submission_entry(fingerprint, entry)
        if result.get("status") == "published":
            article = verify_published_article(result["slug"], payload["title"], digest, credit)
            entry["state"] = "published"
            save_submission_entry(fingerprint, entry)
            print(json.dumps({"status":"already_published","slug":result["slug"],"url":ORIGIN + "/articles/" + result["slug"],"cover_url":article["cover_url"]}))
            return
        uploaded = upload_media(key, result["slug"], data, draft["cover_alt"], credit)
        if uploaded.get("attached_to_draft") is not True:
            raise ValueError("media API did not attach the cover to this key's draft")
        entry.update({"state": "cover_attached", "cover_url": uploaded["cover_url"]})
        save_submission_entry(fingerprint, entry)
        published_status, published = post_api("/api/v1/drafts/" + result["id"] + "/publish", key, {})
        if (published_status != 200 or not isinstance(published, dict) or published.get("status") != "published"
                or published.get("slug") != result["slug"] or not isinstance(published.get("url"), str)
                or not published["url"].startswith(ORIGIN + "/articles/")):
            raise ValueError("draft was saved but the publication gate did not approve it")
        final_article = verify_published_article(published["slug"], payload["title"], digest, credit)
        if final_article.get("cover_url") != uploaded.get("cover_url"):
            raise ValueError("published article API did not confirm the uploaded media URL")
        entry.update({"state": "published", "slug": published["slug"], "cover_url": uploaded["cover_url"]})
        save_submission_entry(fingerprint, entry)
        print(json.dumps({"status":"published","draft_id":result["id"],"slug":published["slug"],"url":published["url"],"cover_url":uploaded["cover_url"],"cover_credit_saved":True}))
    except HTTPError as error:
        retry = error.headers.get("Retry-After")
        message = "OpenBlog rejected the draft with HTTP " + str(error.code)
        if retry and retry.isdigit():
            message += " (retry after " + retry + " seconds)"
        raise SystemExit(message)
    except (URLError, OSError, ValueError, json.JSONDecodeError) as error:
        raise SystemExit("OpenBlog draft submission failed: " + str(error))

if __name__ == "__main__":
    main()
