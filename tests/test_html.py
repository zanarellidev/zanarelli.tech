import unittest
from html.parser import HTMLParser
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


class DocumentValidator(HTMLParser):
    VOID_ELEMENTS = {
        "area", "base", "br", "col", "embed", "hr", "img", "input",
        "link", "meta", "param", "source", "track", "wbr",
    }

    def __init__(self):
        super().__init__()
        self.open_elements = []
        self.errors = []
        self.ids = set()

    def handle_starttag(self, tag, attrs):
        attributes = dict(attrs)
        element_id = attributes.get("id")
        if element_id and element_id in self.ids:
            self.errors.append(f"duplicate id: {element_id}")
        if element_id:
            self.ids.add(element_id)
        if tag not in self.VOID_ELEMENTS:
            self.open_elements.append(tag)

    def handle_endtag(self, tag):
        if not self.open_elements or self.open_elements[-1] != tag:
            self.errors.append(f"unexpected closing tag: {tag}")
            return
        self.open_elements.pop()


class HtmlValidationTests(unittest.TestCase):
    def test_document_has_balanced_tags_unique_ids_and_local_assets(self):
        html_path = ROOT / "index.html"
        document = html_path.read_text(encoding="utf-8")
        self.assertTrue(document.lower().startswith("<!doctype html>"))

        parser = DocumentValidator()
        parser.feed(document)
        parser.close()

        self.assertEqual(parser.errors, [])
        self.assertEqual(parser.open_elements, [])
        self.assertTrue((ROOT / "styles.css").is_file())
        self.assertTrue((ROOT / "scripts" / "app.js").is_file())
        self.assertTrue((ROOT / "assets" / "theme.js").is_file())
        self.assertTrue((ROOT / "assets" / "cover.js").is_file())
        self.assertTrue((ROOT / "assets" / "auth.js").is_file())
        self.assertTrue((ROOT / "assets" / "chat.js").is_file())
        self.assertTrue((ROOT / "privacidade" / "index.html").is_file())
        for font in ("bricolage-grotesque", "inter"):
            self.assertTrue((ROOT / "assets" / "fonts" / f"{font}.woff2").is_file())
            self.assertTrue((ROOT / "assets" / "fonts" / f"{font}.LICENSE.txt").is_file())


if __name__ == "__main__":
    unittest.main()
