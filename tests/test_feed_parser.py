import datetime
import io
import json
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts import update_feed


ROOT = Path(__file__).resolve().parents[1]


class FeedParserTests(unittest.TestCase):
    def test_strip_html_decodes_entities_and_truncates(self):
        self.assertEqual(update_feed.strip_html("<p>A &amp; B</p>"), "A & B")
        self.assertEqual(update_feed.strip_html("<b>abcdefgh</b>", 6), "abc...")

    def test_fetch_feed_parses_and_filters_fixture_without_network(self):
        fixture = (ROOT / "tests" / "fixtures" / "sample_feed.xml").read_bytes()
        now = datetime.datetime(2026, 11, 29, 12, tzinfo=datetime.timezone.utc).timestamp()
        with patch.object(update_feed.urllib.request, "urlopen", return_value=io.BytesIO(fixture)) as open_url, patch.object(
            update_feed.time, "time", return_value=now
        ):
            items = update_feed.fetch_feed({
                "name": "Fixture Source",
                "region": "Global",
                "category": "tech",
                "url": "https://example.com/feed.xml",
            })

        open_url.assert_called_once()
        self.assertEqual(len(items), 1)
        item = items[0]
        self.assertEqual(item["title"], "Valid & useful story")
        self.assertEqual(item["summary"], "A & B summary.")
        self.assertEqual(item["source"], "Fixture Source")
        self.assertEqual(item["url"], "https://example.com/valid-story")
        self.assertEqual(item["published_ts"], datetime.datetime(2026, 11, 29, 10, tzinfo=datetime.timezone.utc).timestamp())
        self.assertEqual(len(item["hash"]), 16)

    def test_deduplication_sorts_by_recency_and_limits_each_source(self):
        items = [
            {"published_ts": 9, "source": "A", "hash": "shared"},
            {"published_ts": 8, "source": "B", "hash": "b"},
            {"published_ts": 7, "source": "A", "hash": "a-2"},
            {"published_ts": 6, "source": "A", "hash": "a-3"},
            {"published_ts": 5, "source": "A", "hash": "a-4"},
            {"published_ts": 4, "source": "A", "hash": "a-5"},
            {"published_ts": 3, "source": "B", "hash": "shared"},
        ]

        deduped = update_feed.dedupe_items(items)

        self.assertEqual([item["published_ts"] for item in deduped], [9, 8, 7, 6, 5])
        self.assertLessEqual(sum(item["source"] == "A" for item in deduped), 4)
        self.assertEqual(len({item["hash"] for item in deduped}), len(deduped))

    def test_committed_news_json_matches_portal_contract(self):
        payload = json.loads((ROOT / "data" / "news.json").read_text(encoding="utf-8"))
        self.assertLessEqual({"updated_at", "feeds_ok", "feeds_total", "highlights", "items"}, payload.keys())
        for item in payload["items"]:
            with self.subTest(item=item.get("id", item.get("title"))):
                self.assertLessEqual({"title", "url", "source", "region", "category", "published_iso", "summary"}, item.keys())


if __name__ == "__main__":
    unittest.main()
