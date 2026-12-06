import re
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
HTML = (ROOT / "index.html").read_text(encoding="utf-8")
CSS = (ROOT / "styles.css").read_text(encoding="utf-8")
APP = (ROOT / "scripts" / "app.js").read_text(encoding="utf-8")
THEME = (ROOT / "assets" / "theme.js").read_text(encoding="utf-8")


def css_variables(selector):
    match = re.search(rf"{re.escape(selector)}\s*\{{([^}}]+)\}}", CSS)
    if not match:
        raise AssertionError(f"CSS theme block not found: {selector}")
    return dict(re.findall(r"--([\w-]+):\s*(#[0-9a-fA-F]{6})", match.group(1)))


def contrast_ratio(foreground, background):
    def luminance(color):
        channels = [int(color[i : i + 2], 16) / 255 for i in (1, 3, 5)]
        linear = [
            channel / 12.92 if channel <= 0.04045 else ((channel + 0.055) / 1.055) ** 2.4
            for channel in channels
        ]
        return sum(weight * channel for weight, channel in zip((0.2126, 0.7152, 0.0722), linear))

    light, dark = sorted((luminance(foreground), luminance(background)), reverse=True)
    return (light + 0.05) / (dark + 0.05)


class AccessibilityTests(unittest.TestCase):
    def test_secondary_text_meets_wcag_aa_in_both_themes(self):
        themes = (
            css_variables(":root"),
            css_variables('html[data-theme="dark"]'),
        )
        for theme in themes:
            with self.subTest(background=theme["paper"]):
                for token in ("muted", "faint", "accent-ink"):
                    self.assertGreaterEqual(
                        contrast_ratio(theme[token], theme["paper"]),
                        4.5,
                        f"--{token} does not meet 4.5:1 on --paper",
                    )

    def test_keyboard_focus_and_toggle_states_are_exposed(self):
        self.assertIn(":focus-visible", CSS)
        self.assertIn('<output id="updated" aria-live="polite">', HTML)
        self.assertIn('id="wireCount" aria-live="polite" aria-atomic="true"', HTML)
        self.assertIn('id="themeBtn" type="button" aria-label="Alternar tema" aria-pressed="false"', HTML)
        self.assertIn("b.setAttribute('aria-pressed', String(active));", APP)
        self.assertIn("b.setAttribute('aria-pressed', String(isDark));", THEME)

    def test_expired_editorial_highlights_are_not_rendered(self):
        self.assertIn("function isCurrentHighlight(highlight, now = Date.now())", APP)
        self.assertIn("age >= 0 && age <= HIGHLIGHT_TTL_MS", APP)
        self.assertIn(
            "(DATA.highlights || []).filter(highlight => isCurrentHighlight(highlight))",
            APP,
        )


if __name__ == "__main__":
    unittest.main()
