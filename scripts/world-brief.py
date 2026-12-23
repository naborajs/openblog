"""Collect private discovery links only. No model, publishing credentials or article bodies."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone, timedelta
from email.utils import parsedate_to_datetime
import json
import os
from pathlib import Path
import tempfile
from urllib.parse import urlsplit
from urllib.request import Request, urlopen
from xml.etree import ElementTree as ET

FEEDS = {
    "BBC World": ("https://feeds.bbci.co.uk/news/world/rss.xml", "bbc.co.uk", "bbc.com"),
    "Al Jazeera": ("https://www.aljazeera.com/xml/rss/all.xml", "aljazeera.com"),
    "UN News": ("https://news.un.org/feed/subscribe/en/news/all/rss.xml", "un.org"),
}
DEST = Path.home() / ".cache/openblog/world.json"


def allowed(url, domains):
    parsed = urlsplit(url)
    host = parsed.hostname or ""
    return parsed.scheme == "https" and not parsed.username and not parsed.password and any(
        host == domain or host.endswith("." + domain) for domain in domains)


def parse(data, domains, now):
    if len(data) > 2000000 or b"<!DOCTYPE" in data.upper() or b"\0" in data:
        raise ValueError("Unexpected feed")
    result = {}
    for item in ET.fromstring(data).iter("item"):
        try:
            link = (item.findtext("link") or "").strip().split("#")[0]
            title = " ".join((item.findtext("title") or "").split())[:200]
            date = parsedate_to_datetime(item.findtext("pubDate") or "")
            if title and allowed(link, domains) and now - timedelta(hours=48) <= date <= now:
                result[link] = {"title": title, "url": link, "published": date.isoformat()}
        except (ValueError, TypeError, OverflowError):
            continue
        if len(result) == 12:
            break
    return list(result.values())


def collect(name):
    url, *domains = FEEDS[name]
    try:
        with urlopen(Request(url, headers={"User-Agent": "OpenBlog/1.0 (+https://blog.naborajs.me/policy)"}), timeout=10) as response:
            if response.url != url:  # Feed hosts can differ from their article domains.
                return []
            return parse(response.read(2000001), domains, datetime.now(timezone.utc))
    except (OSError, ValueError, ET.ParseError):
        return []


def main():
    with ThreadPoolExecutor(max_workers=3) as workers:
        sources = dict(zip(FEEDS, workers.map(collect, FEEDS)))
    print({name: len(rows) for name, rows in sources.items()})
    if not any(sources.values()):
        raise SystemExit("No fresh feeds. Retaining previous timestamped cache.")
    DEST.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", dir=DEST.parent, delete=False) as tmp:
        json.dump({"as_of": datetime.now(timezone.utc).isoformat(), "sources": sources}, tmp)
    os.replace(tmp.name, DEST)


if __name__ == "__main__":
    main()
