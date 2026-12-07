import re
import unittest
from html.parser import HTMLParser
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
INDEX = (ROOT / "index.html").read_text(encoding="utf-8")
APP = (ROOT / "scripts" / "app.js").read_text(encoding="utf-8")


class InlineCodeParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.inline_script = False
        self.inline_style = False
        self.event_handlers = []
        self.style_attributes = []

    def handle_starttag(self, tag, attrs):
        attributes = dict(attrs)
        if tag == "script" and not attributes.get("src") and attributes.get("type") != "application/ld+json":
            self.inline_script = True
        if tag == "style":
            self.inline_style = True
        self.event_handlers.extend(name for name, _ in attrs if name.lower().startswith("on"))
        if "style" in attributes:
            self.style_attributes.append(tag)


class ContentSecurityPolicyTests(unittest.TestCase):
    def test_page_uses_only_external_local_code_and_no_inline_attributes(self):
        parser = InlineCodeParser()
        parser.feed(INDEX)

        self.assertFalse(parser.inline_script)
        self.assertFalse(parser.inline_style)
        self.assertEqual(parser.event_handlers, [])
        self.assertEqual(parser.style_attributes, [])
        self.assertRegex(INDEX, r'href="/styles\.css(?:\?v=[^"]+)?"')
        self.assertRegex(INDEX, r'src="/scripts/app\.js(?:\?v=[^"]+)?" defer')
        self.assertIsNone(re.search(r"\bstyle\s*=", APP, re.IGNORECASE))
        self.assertIsNone(re.search(r"\son[a-z]+\s*=", APP, re.IGNORECASE))

    def test_policy_does_not_allow_inline_scripts_or_styles(self):
        match = re.search(
            r'<meta http-equiv="Content-Security-Policy" content="([^"]+)"',
            INDEX,
        )
        self.assertIsNotNone(match)
        policy = match.group(1)
        self.assertNotIn("'unsafe-inline'", policy)
        self.assertIn("script-src 'self'", policy)
        self.assertIn("default-src 'none'", policy)
        self.assertIn("style-src 'self'", policy)
        self.assertIn("font-src 'self'", policy)
        self.assertIn("connect-src 'self' https://auth.zanarelli.dev wss://chat.zanarelli.dev;", policy)
        self.assertNotIn("fonts.googleapis.com", INDEX)


if __name__ == "__main__":
    unittest.main()
