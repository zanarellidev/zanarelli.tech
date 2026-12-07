import contextlib
import datetime
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts import update_feed


class UpdateFeedTests(unittest.TestCase):
    def test_existing_editorial_highlights_have_a_valid_migration_timestamp(self):
        data_path = Path(__file__).resolve().parents[1] / "data" / "news.json"
        payload = json.loads(data_path.read_text(encoding="utf-8"))
        updated_at = datetime.datetime.strptime(
            payload["updated_at"], "%Y-%m-%d %H:%M UTC"
        ).replace(tzinfo=datetime.timezone.utc)

        current = update_feed.current_highlights(payload["highlights"], updated_at)

        self.assertEqual(len(current), len(payload["highlights"]))

    def test_highlight_expiration_handles_missing_expired_future_and_boundary_dates(self):
        now = datetime.datetime(2026, 11, 29, 12, tzinfo=datetime.timezone.utc)
        highlights = [
            {"headline": "current", "highlighted_at": "2026-11-28T12:00:00Z"},
            {"headline": "boundary", "highlighted_at": "2026-11-27T12:00:00+00:00"},
            {"headline": "expired", "highlighted_at": "2026-11-27T11:59:59Z"},
            {"headline": "future", "highlighted_at": "2026-11-29T12:00:01Z"},
            {"headline": "missing"},
            {"headline": "invalid", "highlighted_at": "not-a-date"},
            {"headline": "naive", "highlighted_at": "2026-11-29T11:00:00"},
        ]

        current = update_feed.current_highlights(highlights, now)

        self.assertEqual([item["headline"] for item in current], ["current", "boundary"])

    def test_all_failed_feeds_preserve_existing_output(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            output_path = Path(temp_dir) / "news.json"
            original = '{"items": ["previous"]}'
            output_path.write_text(original, encoding="utf-8")
            feeds = [{"name": "Example"}, {"name": "Another"}]
            stderr = io.StringIO()

            with patch.object(update_feed, "FEEDS", feeds), patch.object(
                update_feed, "fetch_feed", side_effect=OSError("offline")
            ), contextlib.redirect_stderr(stderr):
                with self.assertRaisesRegex(RuntimeError, "All RSS sources failed"):
                    update_feed.main(output_path)

            self.assertEqual(output_path.read_text(encoding="utf-8"), original)
            self.assertIn("Example feed failed: offline", stderr.getvalue())
            self.assertIn("Another feed failed: offline", stderr.getvalue())

    def test_partial_feed_failure_is_reported_and_successful_data_is_written(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            output_path = Path(temp_dir) / "news.json"
            feeds = [{"name": "Available"}, {"name": "Unavailable"}]
            successful_item = {
                "title": "A story",
                "url": "https://example.com/story",
                "source": "Available",
                "region": "Global",
                "category": "tech",
                "published_ts": 1,
                "hash": "story-hash",
            }

            def fetch(meta):
                if meta["name"] == "Unavailable":
                    raise OSError("offline")
                return [successful_item]

            stderr = io.StringIO()
            with patch.object(update_feed, "FEEDS", feeds), patch.object(
                update_feed, "fetch_feed", side_effect=fetch
            ), contextlib.redirect_stderr(stderr):
                update_feed.main(output_path)

            payload = json.loads(output_path.read_text(encoding="utf-8"))
            self.assertEqual(payload["feeds_ok"], 1)
            self.assertEqual(payload["feeds_total"], 2)
            self.assertEqual(payload["items"][0]["title"], "A story")
            self.assertIn("Unavailable feed failed: offline", stderr.getvalue())

    def test_empty_successful_feeds_preserve_existing_output(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            output_path = Path(temp_dir) / "news.json"
            original = '{"items": ["previous"]}'
            output_path.write_text(original, encoding="utf-8")
            feeds = [{"name": "Empty source"}]

            with patch.object(update_feed, "FEEDS", feeds), patch.object(
                update_feed, "fetch_feed", return_value=[]
            ):
                with self.assertRaisesRegex(RuntimeError, "No usable RSS items"):
                    update_feed.main(output_path)

            self.assertEqual(output_path.read_text(encoding="utf-8"), original)

    def test_strip_html_respects_word_boundaries_and_removes_wp_boilerplate(self):
        raw = "<p>Alpha beta gamma delta epsilon zeta.</p><p>The post Story appeared first on Blog.</p>"
        self.assertEqual(update_feed.strip_html(raw, 28), "Alpha beta gamma delta...")
        self.assertEqual(update_feed.strip_html(raw, 100), "Alpha beta gamma delta epsilon zeta.")

    def test_image_extension_detects_magic_bytes_and_rejects_svg_or_html(self):
        pad = b"0" * update_feed.MIN_THUMB_BYTES
        self.assertEqual(update_feed.image_extension(b"\xff\xd8\xff\xe0" + pad), ".jpg")
        self.assertEqual(update_feed.image_extension(b"\x89PNG\r\n\x1a\n" + pad), ".png")
        self.assertEqual(update_feed.image_extension(b"RIFF\x00\x00\x00\x00WEBPVP8 " + pad), ".webp")
        self.assertEqual(update_feed.image_extension(b"\xff\xd8\xff\xe0" + b"small"), "")
        self.assertEqual(update_feed.image_extension(b"<svg xmlns='http://www.w3.org/2000/svg'/>" + pad), "")
        self.assertEqual(update_feed.image_extension(b"<html>bad</html>" + pad), "")

    def test_sync_thumbnails_prunes_orphans_without_recomputing_kept_items(self):
        with tempfile.TemporaryDirectory() as tmp:
            thumb_dir = Path(tmp) / "assets" / "thumbs"
            thumb_dir.mkdir(parents=True)
            kept = thumb_dir / "keephash.jpg"
            orphan = thumb_dir / "stale.jpg"
            kept.write_bytes(b"\xff\xd8\xff\xe0" + b"a" * 32)
            orphan.write_bytes(b"\xff\xd8\xff\xe0" + b"b" * 32)
            items = [{"hash": "keephash", "url": "https://example.com/1", "thumb": "/assets/thumbs/keephash.jpg"}]

            with patch.object(update_feed, "fetch_thumb_for_item") as mocked_fetch:
                update_feed.sync_thumbnails(items, thumbs_dir=thumb_dir)

            mocked_fetch.assert_not_called()
            self.assertTrue(kept.exists())
            self.assertFalse(orphan.exists())


if __name__ == "__main__":
    unittest.main()
