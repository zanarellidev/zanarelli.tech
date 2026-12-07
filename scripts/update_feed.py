#!/usr/bin/env python3
"""Daily curated US & Europe Tech News feed updater for zanarelli.tech."""
from __future__ import annotations

import calendar
import concurrent.futures
import datetime
import email.utils
import hashlib
import html
import html.parser
import ipaddress
import json
import os
import re
import socket
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Set

import feedparser

USER_AGENT = "ZanarelliTechPortal/1.0 (+https://zanarelli.tech)"
HIGHLIGHT_TTL = datetime.timedelta(hours=48)
HACKER_NEWS = "Hacker News"
LOBSTERS = "Lobste.rs"
REGION_US_GLOBAL = "EUA/Global"

FEEDS = [
    {"name": "Ars Technica", "region": "EUA", "category": "tech", "url": "https://feeds.arstechnica.com/arstechnica/technology-lab"},
    {"name": "TechCrunch", "region": "EUA", "category": "tech", "url": "https://techcrunch.com/feed/"},
    {"name": "The Verge", "region": "EUA", "category": "tech", "url": "https://www.theverge.com/rss/index.xml"},
    {"name": "MIT Tech Review", "region": "EUA", "category": "research", "url": "https://www.technologyreview.com/feed/"},
    {"name": "IEEE Spectrum", "region": "EUA", "category": "engineering", "url": "https://spectrum.ieee.org/feeds/feed.rss"},
    {"name": "Wired", "region": "EUA", "category": "tech", "url": "https://www.wired.com/feed/rss"},
    {"name": HACKER_NEWS, "region": REGION_US_GLOBAL, "category": "software", "url": "https://hnrss.org/frontpage?points=150"},
    {"name": LOBSTERS, "region": "Global", "category": "software", "url": "https://lobste.rs/rss"},
    {"name": "InfoQ", "region": REGION_US_GLOBAL, "category": "software", "url": "https://feed.infoq.com/"},
    {"name": "The New Stack", "region": "EUA", "category": "cloud", "url": "https://thenewstack.io/feed/"},
    {"name": "CNCF Blog", "region": "Global", "category": "cloud", "url": "https://www.cncf.io/blog/feed/"},
    {"name": "GitHub Blog", "region": "EUA", "category": "software", "url": "https://github.blog/feed/"},
    {"name": "Cloudflare Blog", "region": "EUA", "category": "infra", "url": "https://blog.cloudflare.com/rss/"},
    {"name": "Pragmatic Engineer", "region": "Europa/Global", "category": "software", "url": "https://newsletter.pragmaticengineer.com/feed"},
    {"name": "Martin Fowler", "region": REGION_US_GLOBAL, "category": "architecture", "url": "https://martinfowler.com/feed.atom"},
    {"name": "LWN.net", "region": "EUA/Europa", "category": "systems", "url": "https://lwn.net/headlines/rss"},
    {"name": "The Register", "region": "Europa (UK)", "category": "tech", "url": "https://www.theregister.com/headlines.atom"},
    {"name": "Sifted", "region": "Europa", "category": "tech", "url": "https://sifted.eu/feed"},
    {"name": "The Next Web", "region": "Europa (NL)", "category": "tech", "url": "https://thenextweb.com/feed"},
    {"name": "EU-Startups", "region": "Europa", "category": "tech", "url": "https://www.eu-startups.com/feed/"},
    {"name": "Heise Online", "region": "Europa (DE)", "category": "tech", "url": "https://www.heise.de/rss/heise-top-atom.xml"},
]

PROMO_RE = re.compile(
    r"\b(black friday|cyber monday|best deals?|save \$?\d+|% off|percent off|discount code|gift guide|sponsored|promo code|buying guide|where to buy|how to watch)\b",
    re.I,
)
SLOP_RE = re.compile(
    r"\b(sponsors-only|podcast episode|weekly roundup|deal of the day|horoscope|sweepstakes|giveaway|snl|saturday night live|lampoons|yearly recaps?|app recaps?)\b"
    r"|^\s*(release\s+)?v?\d+\.\d+\.\d+(\s*\(lts\))?\s*$",
    re.I,
)
AGGREGATOR_SOURCES = {HACKER_NEWS, LOBSTERS}
PRIMARY_HIGHLIGHT_EXCLUDE = {"Heise Online", HACKER_NEWS, LOBSTERS}
MAX_QUEUE_ITEMS = 60
MAX_NEW_PER_SOURCE = 2
MAX_THUMBS_PER_RUN = 40
MIN_THUMB_BYTES = 8 * 1024
MAX_THUMB_BYTES = 1500 * 1024
ICON_HINT_RE = re.compile(r"(favicon|apple-touch-icon|icon-\d+x\d+|\.svg(?:\?|$))", re.I)
IMAGE_META_KEYS = {"og:image", "og:image:secure_url", "twitter:image", "twitter:image:src"}


class _MetaImageParser(html.parser.HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.image_url = ""

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if self.image_url or tag.lower() != "meta":
            return
        attr_map = {k.lower(): (v or "").strip() for k, v in attrs}
        key = (attr_map.get("property") or attr_map.get("name") or "").lower()
        if key in IMAGE_META_KEYS and attr_map.get("content"):
            self.image_url = attr_map["content"]


def _strip_wp_boilerplate(text: str) -> str:
    lower = text.lower()
    idx = lower.rfind(" the post ")
    if idx == -1 and lower.startswith("the post "):
        idx = 0
    if idx != -1 and " appeared first on " in lower[idx:]:
        text = text[:idx].rstrip()
        if text.endswith(("[…]", "[...]")):
            text = text[:-3].rstrip()
    return text


def strip_html(raw: str, max_chars: int = 320) -> str:
    if not raw:
        return ""
    text = html.unescape(re.sub(r"<[^>]+>", " ", raw))
    text = _strip_wp_boilerplate(re.sub(r"\s+", " ", text).strip())
    if len(text) <= max_chars:
        return text
    limit = max(1, max_chars - 3)
    cut = text[:limit].rsplit(" ", 1)[0].rstrip(" .,:;-")
    return (cut if len(cut) >= limit // 2 else text[:limit].rstrip(" .,:;-")) + "..."


def parse_ts(entry: Any) -> float:
    for attr in ("published_parsed", "updated_parsed"):
        val = entry.get(attr)
        if val:
            try:
                return float(calendar.timegm(val))
            except Exception:
                pass
    for attr in ("published", "updated"):
        val = entry.get(attr)
        if val:
            try:
                dt = email.utils.parsedate_to_datetime(val)
                if dt:
                    return dt.timestamp()
            except Exception:
                pass
    return time.time()


def is_safe_http_url(url: str) -> bool:
    try:
        parsed = urllib.parse.urlparse(url)
        return parsed.scheme in ("http", "https") and bool(parsed.netloc)
    except Exception:
        return False


def is_public_https_url(url: str) -> bool:
    try:
        parsed = urllib.parse.urlparse(url)
        if parsed.scheme != "https" or not parsed.hostname:
            return False
        infos = socket.getaddrinfo(parsed.hostname, None)
        for info in infos:
            addr = ipaddress.ip_address(info[4][0].split("%", 1)[0])
            if not addr.is_global:
                return False
        return True
    except Exception:
        return False


def image_extension(data: bytes) -> str:
    if len(data) < MIN_THUMB_BYTES:
        return ""
    if data.startswith(b"\xff\xd8\xff"):
        return ".jpg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return ".png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return ".webp"
    return ""


def _candidate_media_urls(entry: Any) -> List[str]:
    candidates: List[str] = []
    for key in ("media_content", "media_thumbnail"):
        for media in entry.get(key) or ():
            if isinstance(media, dict) and media.get("url"):
                candidates.append(str(media["url"]))
    for enc in entry.get("enclosures") or ():
        if isinstance(enc, dict) and enc.get("href") and str(enc.get("type", "")).startswith("image/"):
            candidates.append(str(enc["href"]))
    return candidates


def extract_feed_image(entry: Any, base_url: str) -> str:
    for raw_url in _candidate_media_urls(entry):
        joined = urllib.parse.urljoin(base_url, html.unescape(raw_url.strip()))
        if joined.startswith("https://") and not ICON_HINT_RE.search(joined):
            return joined
    return ""


def discover_article_image(article_url: str) -> str:
    if not is_public_https_url(article_url):
        return ""
    req = urllib.request.Request(article_url, headers={"User-Agent": "Mozilla/5.0 (compatible; ZanarelliTechBot/1.0)"})
    with urllib.request.urlopen(req, timeout=8) as resp:
        ctype = resp.headers.get("Content-Type", "").lower()
        if "html" not in ctype and ctype:
            return ""
        snippet = resp.read(140_000).decode("utf-8", errors="ignore")
    parser = _MetaImageParser()
    parser.feed(snippet)
    if not parser.image_url:
        return ""
    img_url = urllib.parse.urljoin(article_url, html.unescape(parser.image_url))
    if not img_url.startswith("https://") or ICON_HINT_RE.search(img_url):
        return ""
    return img_url


def fetch_thumb_for_item(item: Dict[str, Any], thumbs_dir: Path) -> str:
    item_hash = item.get("hash", "")
    if not item_hash:
        return ""
    for ext in (".jpg", ".png", ".webp"):
        existing = thumbs_dir / f"{item_hash}{ext}"
        if existing.is_file() and existing.stat().st_size >= MIN_THUMB_BYTES:
            return f"/assets/thumbs/{item_hash}{ext}"

    img_url = str(item.get("_candidate_img") or "").strip()
    if not img_url:
        try:
            img_url = discover_article_image(str(item.get("url", "")))
        except Exception:
            img_url = ""
    if not img_url or not is_public_https_url(img_url):
        return ""

    try:
        req = urllib.request.Request(img_url, headers={"User-Agent": "Mozilla/5.0 (compatible; ZanarelliTechBot/1.0)"})
        with urllib.request.urlopen(req, timeout=10) as resp:
            raw = resp.read(MAX_THUMB_BYTES + 1)
        if len(raw) > MAX_THUMB_BYTES:
            return ""
        ext = image_extension(raw)
        if not ext:
            return ""
        thumbs_dir.mkdir(parents=True, exist_ok=True)
        out_file = thumbs_dir / f"{item_hash}{ext}"
        out_file.write_bytes(raw)
        return f"/assets/thumbs/{item_hash}{ext}"
    except Exception:
        return ""


def _fetch_all_thumbs(need_fetch: List[Dict[str, Any]], thumbs_dir: Path) -> None:
    if not need_fetch:
        return
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        futs = {pool.submit(fetch_thumb_for_item, it, thumbs_dir): it for it in need_fetch}
        for fut in concurrent.futures.as_completed(futs):
            it = futs[fut]
            try:
                if thumb_path := fut.result():
                    it["thumb"] = thumb_path
            except Exception:
                pass


def sync_thumbnails(items: List[Dict[str, Any]], thumbs_dir: Path) -> None:
    thumbs_dir.mkdir(parents=True, exist_ok=True)
    need_fetch = [it for it in items[:MAX_THUMBS_PER_RUN] if not it.get("thumb")]
    _fetch_all_thumbs(need_fetch, thumbs_dir)
    for it in items:
        it.pop("_candidate_img", None)
        thumb = str(it.get("thumb") or "")
        if thumb and not (thumbs_dir.parent.parent / thumb.lstrip("/")).is_file():
            it.pop("thumb", None)
    active_hashes = {it.get("hash", "") for it in items if it.get("hash")}
    for old_file in thumbs_dir.iterdir():
        if old_file.is_file() and old_file.stem not in active_hashes:
            old_file.unlink(missing_ok=True)


def current_highlights(highlights: Any, now: datetime.datetime) -> List[Dict[str, Any]]:
    if not isinstance(highlights, list):
        return []

    now_utc = now.astimezone(datetime.timezone.utc)
    current = []
    for highlight in highlights:
        if not isinstance(highlight, dict):
            continue
        highlighted_at = highlight.get("highlighted_at")
        if not isinstance(highlighted_at, str):
            continue
        try:
            timestamp = datetime.datetime.fromisoformat(highlighted_at.replace("Z", "+00:00"))
        except ValueError:
            continue
        if timestamp.tzinfo is None:
            continue
        age = now_utc - timestamp.astimezone(datetime.timezone.utc)
        if datetime.timedelta(0) <= age <= HIGHLIGHT_TTL:
            current.append(highlight)
    return current


def _parse_feed_entry(entry: Any, meta: Dict[str, str], now_ts: float) -> Dict[str, Any] | None:
    title = strip_html(entry.get("title", ""), 200)
    link = (entry.get("link") or "").strip()
    if not title or not is_safe_http_url(link) or PROMO_RE.search(title):
        return None
    ts = parse_ts(entry)
    if ts > now_ts + 3600 or ts < now_ts - 48 * 3600:
        return None
    raw_sum = entry.get("summary") or entry.get("description") or ""
    if meta["name"] == HACKER_NEWS and "Comments URL:" in raw_sum:
        raw_sum = ""
    cleaned_sum = strip_html(raw_sum, 210)
    if cleaned_sum.lower() in {"comments", "comment"} or cleaned_sum == title:
        cleaned_sum = ""
    item_obj: Dict[str, Any] = {
        "title": title,
        "url": link,
        "source": meta["name"],
        "region": meta["region"],
        "category": meta["category"],
        "published_ts": ts,
        "published_iso": datetime.datetime.fromtimestamp(ts, datetime.timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
        "summary": cleaned_sum,
        "hash": hashlib.sha256(link.split("?", 1)[0].rstrip("/").encode()).hexdigest()[:16],
    }
    if feed_img := extract_feed_image(entry, link):
        item_obj["_candidate_img"] = feed_img
    return item_obj


def fetch_feed(meta: Dict[str, str]) -> List[Dict[str, Any]]:
    req = urllib.request.Request(meta["url"], headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=12) as resp:
        raw_bytes = resp.read(4 * 1024 * 1024)
    parsed = feedparser.parse(raw_bytes)
    now_ts = time.time()
    return [item for entry in parsed.entries[:20] if (item := _parse_feed_entry(entry, meta, now_ts))]


def dedupe_items(items: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    seen: Set[str] = set()
    deduped = []
    per_source: Dict[str, int] = {}
    for item in sorted(items, key=lambda entry: entry["published_ts"], reverse=True):
        source = item["source"]
        if item["hash"] in seen or per_source.get(source, 0) >= 4:
            continue
        seen.add(item["hash"])
        per_source[source] = per_source.get(source, 0) + 1
        deduped.append(item)
    return deduped


def _norm_title(title: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", title.lower()).strip()


def review_news_item(
    item: Dict[str, Any],
    seen_hashes: Set[str],
    seen_titles: Set[str],
    per_source_new: Dict[str, int],
) -> bool:
    """Content Reviewer gate: reject duplicates, promo/AI slop, and thin blurbs."""
    item_hash = item.get("hash", "")
    title = item.get("title", "")
    norm = _norm_title(title)
    source = item.get("source", "")
    if not item_hash or not title or item_hash in seen_hashes or norm in seen_titles:
        return False
    if PROMO_RE.search(title) or SLOP_RE.search(title):
        return False
    summary = item.get("summary", "").strip()
    if source not in AGGREGATOR_SOURCES and len(summary) < 35 and len(title) < 45:
        return False
    if source not in AGGREGATOR_SOURCES and summary and len(summary) < 25:
        return False
    if per_source_new.get(source, 0) >= MAX_NEW_PER_SOURCE:
        return False
    return True


def enqueue_news_items(
    prev_items: List[Dict[str, Any]],
    fresh_items: List[Dict[str, Any]],
    max_items: int = MAX_QUEUE_ITEMS,
) -> List[Dict[str, Any]]:
    """Preserve existing queue and enqueue only newly approved relevant items."""
    valid_prev = []
    for it in prev_items:
        if not (isinstance(it, dict) and it.get("hash") and it.get("title")):
            continue
        s = str(it.get("summary") or "")
        if len(s) > 210:
            it = {**it, "summary": strip_html(s, 210)}
        elif s.endswith("...."):
            it = {**it, "summary": s.rstrip(".") + "..."}
        valid_prev.append(it)
    seen_hashes = {it["hash"] for it in valid_prev}
    seen_titles = {_norm_title(it["title"]) for it in valid_prev}
    per_source_new: Dict[str, int] = {}
    approved_new: List[Dict[str, Any]] = []

    for item in sorted(fresh_items, key=lambda entry: entry.get("published_ts", 0), reverse=True):
        if not review_news_item(item, seen_hashes, seen_titles, per_source_new):
            continue
        seen_hashes.add(item["hash"])
        seen_titles.add(_norm_title(item["title"]))
        src = item.get("source", "")
        per_source_new[src] = per_source_new.get(src, 0) + 1
        approved_new.append(item)

    merged = approved_new + valid_prev
    merged.sort(key=lambda entry: entry.get("published_ts", 0), reverse=True)
    return merged[:max_items]


def main(out_path: Path | None = None):
    items: List[Dict[str, Any]] = []
    feeds_ok = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as pool:
        futs = {pool.submit(fetch_feed, f): f for f in FEEDS}
        for f in concurrent.futures.as_completed(futs):
            try:
                items.extend(f.result())
                feeds_ok += 1
            except Exception as exc:
                print(f"Warning: {futs[f]['name']} feed failed: {exc}", file=sys.stderr)

    if feeds_ok == 0:
        raise RuntimeError("All RSS sources failed; retaining the existing news feed.")
    if not items:
        raise RuntimeError("No usable RSS items were collected; retaining the existing news feed.")

    deduped = dedupe_items(items)

    if out_path is None:
        out_path = Path(__file__).resolve().parent.parent / "data" / "news.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    prev = {}
    if out_path.exists():
        try:
            prev = json.loads(out_path.read_text(encoding="utf-8"))
        except Exception:
            prev = {}

    prev_items = prev.get("items", []) if isinstance(prev.get("items"), list) else []
    queued = enqueue_news_items(prev_items, deduped, MAX_QUEUE_ITEMS) if prev_items else deduped[:MAX_QUEUE_ITEMS]

    thumbs_dir = out_path.resolve().parent.parent / "assets" / "thumbs"
    sync_thumbnails(queued, thumbs_dir)

    updated_at = datetime.datetime.now(datetime.timezone.utc)
    highlights = current_highlights(prev.get("highlights", []), updated_at)
    payload = {
        "updated_at": updated_at.strftime("%Y-%m-%d %H:%M UTC"),
        "feeds_ok": feeds_ok,
        "feeds_total": len(FEEDS),
        "highlights": highlights,
        "items": queued,
    }
    out_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    thumbs_count = sum(1 for it in queued if it.get("thumb"))
    print(f"Updated {out_path}: feeds_ok={feeds_ok}/{len(FEEDS)}, items={len(payload['items'])}, thumbs={thumbs_count}")


if __name__ == "__main__":
    main()
