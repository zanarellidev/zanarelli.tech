#!/usr/bin/env python3
"""Daily curated US & Europe Tech News feed updater for zanarelli.tech."""
from __future__ import annotations

import calendar
import concurrent.futures
import datetime
import email.utils
import hashlib
import html
import json
import os
import re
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
REGION_US_GLOBAL = "EUA/Global"

FEEDS = [
    {"name": "Ars Technica", "region": "EUA", "category": "tech", "url": "https://feeds.arstechnica.com/arstechnica/technology-lab"},
    {"name": "TechCrunch", "region": "EUA", "category": "tech", "url": "https://techcrunch.com/feed/"},
    {"name": "The Verge", "region": "EUA", "category": "tech", "url": "https://www.theverge.com/rss/index.xml"},
    {"name": "MIT Tech Review", "region": "EUA", "category": "research", "url": "https://www.technologyreview.com/feed/"},
    {"name": "IEEE Spectrum", "region": "EUA", "category": "engineering", "url": "https://spectrum.ieee.org/feeds/feed.rss"},
    {"name": "Wired", "region": "EUA", "category": "tech", "url": "https://www.wired.com/feed/rss"},
    {"name": HACKER_NEWS, "region": REGION_US_GLOBAL, "category": "software", "url": "https://hnrss.org/frontpage?points=150"},
    {"name": "Lobste.rs", "region": "Global", "category": "software", "url": "https://lobste.rs/rss"},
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
    r"\b(black friday|cyber monday|best deals?|save \$?\d+|% off|percent off|discount code|gift guide|sponsored|promo code|buying guide)\b",
    re.I,
)
SLOP_RE = re.compile(
    r"\b(sponsors-only|podcast episode|weekly roundup|deal of the day|horoscope|sweepstakes|giveaway)\b"
    r"|^\s*(release\s+)?v?\d+\.\d+\.\d+(\s*\(lts\))?\s*$",
    re.I,
)
AGGREGATOR_SOURCES = {HACKER_NEWS, "Lobste.rs"}
MAX_QUEUE_ITEMS = 60
MAX_NEW_PER_SOURCE = 2


def strip_html(raw: str, max_chars: int = 320) -> str:
    if not raw:
        return ""
    text = html.unescape(re.sub(r"<[^>]+>", " ", raw))
    text = re.sub(r"\s+", " ", text).strip()
    return (text[: max_chars - 3].rstrip() + "...") if len(text) > max_chars else text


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


def fetch_feed(meta: Dict[str, str]) -> List[Dict[str, Any]]:
    req = urllib.request.Request(meta["url"], headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=12) as resp:
        raw_bytes = resp.read(4 * 1024 * 1024)
    parsed = feedparser.parse(raw_bytes)
    out = []
    now_ts = time.time()
    for entry in parsed.entries[:20]:
        title = strip_html(entry.get("title", ""), 200)
        link = (entry.get("link") or "").strip()
        if not title or not is_safe_http_url(link) or PROMO_RE.search(title):
            continue
        ts = parse_ts(entry)
        if ts > now_ts + 3600 or ts < now_ts - 48 * 3600:
            continue
        raw_sum = entry.get("summary") or entry.get("description") or ""
        if meta["name"] == "Hacker News" and "Comments URL:" in raw_sum:
            raw_sum = ""
        cleaned_sum = strip_html(raw_sum, 300)
        if cleaned_sum.lower() in {"comments", "comment"} or cleaned_sum == title:
            cleaned_sum = ""
        out.append({
            "title": title,
            "url": link,
            "source": meta["name"],
            "region": meta["region"],
            "category": meta["category"],
            "published_ts": ts,
            "published_iso": datetime.datetime.fromtimestamp(ts, datetime.timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
            "summary": cleaned_sum,
            "hash": hashlib.sha256(link.split("?", 1)[0].rstrip("/").encode()).hexdigest()[:16],
        })
    return out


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
    valid_prev = [it for it in prev_items if isinstance(it, dict) and it.get("hash") and it.get("title")]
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
    print(f"Updated {out_path}: feeds_ok={feeds_ok}/{len(FEEDS)}, items={len(payload['items'])}")


if __name__ == "__main__":
    main()
