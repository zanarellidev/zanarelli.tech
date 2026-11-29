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
import time
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Set

import feedparser

USER_AGENT = "ZanarelliTechPortal/1.0 (+https://zanarelli.tech)"

FEEDS = [
    {"name": "Ars Technica", "region": "EUA", "category": "tech", "url": "https://feeds.arstechnica.com/arstechnica/technology-lab"},
    {"name": "TechCrunch", "region": "EUA", "category": "tech", "url": "https://techcrunch.com/feed/"},
    {"name": "The Verge", "region": "EUA", "category": "tech", "url": "https://www.theverge.com/rss/index.xml"},
    {"name": "MIT Tech Review", "region": "EUA", "category": "research", "url": "https://www.technologyreview.com/feed/"},
    {"name": "IEEE Spectrum", "region": "EUA", "category": "engineering", "url": "https://spectrum.ieee.org/feeds/feed.rss"},
    {"name": "Wired", "region": "EUA", "category": "tech", "url": "https://www.wired.com/feed/rss"},
    {"name": "Hacker News", "region": "EUA/Global", "category": "software", "url": "https://hnrss.org/frontpage?points=150"},
    {"name": "Lobste.rs", "region": "Global", "category": "software", "url": "https://lobste.rs/rss"},
    {"name": "InfoQ", "region": "EUA/Global", "category": "software", "url": "https://feed.infoq.com/"},
    {"name": "The New Stack", "region": "EUA", "category": "cloud", "url": "https://thenewstack.io/feed/"},
    {"name": "CNCF Blog", "region": "Global", "category": "cloud", "url": "https://www.cncf.io/blog/feed/"},
    {"name": "GitHub Blog", "region": "EUA", "category": "software", "url": "https://github.blog/feed/"},
    {"name": "Cloudflare Blog", "region": "EUA", "category": "infra", "url": "https://blog.cloudflare.com/rss/"},
    {"name": "Pragmatic Engineer", "region": "Europa/Global", "category": "software", "url": "https://newsletter.pragmaticengineer.com/feed"},
    {"name": "Martin Fowler", "region": "EUA/Global", "category": "architecture", "url": "https://martinfowler.com/feed.atom"},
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


def fresh_highlights(prev: Dict[str, Any], now: datetime.datetime):
    """Keep hand-curated highlights for 48 h; the page falls back to the newest items after that."""
    stamp = prev.get("highlights_at") or prev.get("updated_at") or ""
    try:
        since = datetime.datetime.strptime(stamp, "%Y-%m-%d %H:%M UTC").replace(tzinfo=datetime.timezone.utc)
    except ValueError:
        return [], ""
    if now - since > datetime.timedelta(hours=48):
        return [], stamp
    return prev.get("highlights", []), stamp


def main():
    items: List[Dict[str, Any]] = []
    feeds_ok = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as pool:
        futs = {pool.submit(fetch_feed, f): f for f in FEEDS}
        for f in concurrent.futures.as_completed(futs):
            try:
                items.extend(f.result())
                feeds_ok += 1
            except Exception:
                pass

    seen: Set[str] = set()
    deduped = []
    per_source: Dict[str, int] = {}
    for it in sorted(items, key=lambda x: x["published_ts"], reverse=True):
        if it["hash"] in seen or per_source.get(it["source"], 0) >= 4:
            continue
        seen.add(it["hash"])
        per_source[it["source"]] = per_source.get(it["source"], 0) + 1
        deduped.append(it)

    out_path = Path(__file__).resolve().parent.parent / "data" / "news.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    prev = {}
    if out_path.exists():
        try:
            prev = json.loads(out_path.read_text(encoding="utf-8"))
        except Exception:
            prev = {}

    now = datetime.datetime.now(datetime.timezone.utc)
    highlights, highlights_at = fresh_highlights(prev, now)

    payload = {
        "updated_at": now.strftime("%Y-%m-%d %H:%M UTC"),
        "feeds_ok": feeds_ok,
        "feeds_total": len(FEEDS),
        "highlights_at": highlights_at,
        "highlights": highlights,
        "items": deduped[:48],
    }
    out_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Updated {out_path}: feeds_ok={feeds_ok}/{len(FEEDS)}, items={len(payload['items'])}")


if __name__ == "__main__":
    main()
