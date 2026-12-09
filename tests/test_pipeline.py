import datetime
import json
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from deploy import pipeline


ROOT = Path(__file__).resolve().parents[1]
PAGE = (
    '<!doctype html><meta http-equiv="Content-Security-Policy" '
    "content=\"default-src 'none'; script-src 'self'\">"
    '<script src="/app.js"></script><p>{}</p>'
)


class SiteRepository(unittest.TestCase):
    """A throwaway repository with the smallest valid site."""

    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name) / "repo"
        self.out = Path(directory.name) / "site"
        self.root.mkdir()
        self.run_git("init", "-q", "-b", "main")
        self.run_git("config", "user.name", "test")
        self.run_git("config", "user.email", "test@example.invalid")
        self.config = {
            "url": "https://example.invalid",
            "publish": ["index.html", "app.js"],
            "data": {"path": "data/feed.json", "min_items": 1, "item_keys": ["title", "url"]},
            "smoke": [],
        }
        self.write("deploy/site.json", json.dumps(self.config))
        self.write("index.html", PAGE.format("one"))
        self.write("app.js", "// one\n")
        self.write_data("first")
        self.commit("one")

    def run_git(self, *args):
        return subprocess.run(["git", *args], cwd=self.root, check=True, capture_output=True, text=True).stdout

    def write(self, name, text):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")

    def write_data(self, title):
        self.write("data/feed.json", json.dumps({"items": [{"title": title, "url": "https://example.invalid"}]}))

    def commit(self, message):
        self.run_git("add", "-A")
        self.run_git("commit", "-q", "-m", message)

    def release(self, tag):
        self.run_git("tag", tag)


class BuildAndCheckTests(SiteRepository):
    def test_build_publishes_only_the_manifest_and_data(self):
        self.write("secret.txt", "not public")
        self.commit("private file")

        manifest = pipeline.build(self.root, self.out)

        self.assertEqual(sorted(manifest["files"]), ["app.js", "data/feed.json", "index.html"])
        self.assertFalse((self.out / "secret.txt").exists())
        self.assertEqual(json.loads((self.out / "version.json").read_text())["commit"], manifest["commit"])
        pipeline.check(self.root, self.out)

    def test_check_rejects_inline_code_missing_files_and_bad_data(self):
        self.write("index.html", PAGE.format('<a href="/gone.css" onclick="x()">x</a><script>1</script>'))
        self.write("data/feed.json", '{"items": [{"title": "x", "url": "javascript:alert(1)"}]}')
        pipeline.build(self.root, self.out)

        with self.assertRaises(pipeline.PipelineError) as caught:
            pipeline.check(self.root, self.out)

        for expected in ("onclick", "inline <script>", "/gone.css", "non-HTTP url"):
            self.assertIn(expected, str(caught.exception))

    def test_empty_data_is_rejected(self):
        self.write("data/feed.json", '{"items": []}')
        problems = pipeline.check_data(self.root / "data/feed.json", self.config["data"])
        self.assertEqual(len(problems), 1)

    def test_manifest_cannot_reach_protected_paths(self):
        for path in ("../x", "/etc/passwd", ".github/workflows", "data", "deploy/site.json", "-rf", ":(top)"):
            with self.subTest(path=path), self.assertRaises(pipeline.PipelineError):
                pipeline.safe_path(path)


class VersionTests(SiteRepository):
    today = datetime.date(2026, 1, 2)

    def test_code_changes_get_a_new_version_and_data_changes_do_not(self):
        self.assertEqual(pipeline.next_version(self.root, self.today), "v2026.01.02.1")
        self.release("v2026.01.02.1")
        self.write_data("second")
        self.commit("feed")
        self.assertEqual(pipeline.next_version(self.root, self.today), "")
        self.write("app.js", "// two\n")
        self.commit("two")
        self.assertEqual(pipeline.next_version(self.root, self.today), "v2026.01.02.2")

    def test_versions_sort_numerically(self):
        for tag in ("v2026.01.02.2", "v2026.01.02.10", "v2025.12.31.1", "vnext"):
            self.release(tag)
        self.assertEqual(
            pipeline.versions(self.root), ["v2026.01.02.10", "v2026.01.02.2", "v2025.12.31.1"]
        )


class RollbackTests(SiteRepository):
    def setUp(self):
        super().setUp()
        self.release("v2026.01.02.1")
        self.config["publish"].append("extra.css")
        self.write("deploy/site.json", json.dumps(self.config))
        self.write("extra.css", "p{}")
        self.write("app.js", "// two\n")
        self.write("deploy/pipeline-marker", "new pipeline")
        self.write_data("newer")
        self.commit("two")

    def test_restores_site_files_and_keeps_data_and_pipeline(self):
        pipeline.rollback(self.root, "v2026.01.02.1")
        self.commit("rollback")

        self.assertEqual((self.root / "app.js").read_text(), "// one\n")
        self.assertFalse((self.root / "extra.css").exists())
        self.assertIn("newer", (self.root / "data/feed.json").read_text())
        self.assertTrue((self.root / "deploy/pipeline-marker").exists())
        pipeline.build(self.root, self.out)
        pipeline.check(self.root, self.out)

    def test_rejects_invalid_unknown_and_current_versions(self):
        self.release("v2026.01.02.2")
        for tag in ("main", "v1;rm -rf /", "v2020.01.01.1", "v2026.01.02.2"):
            with self.subTest(tag=tag), self.assertRaises(pipeline.PipelineError):
                pipeline.rollback(self.root, tag)
        self.assertEqual(self.run_git("status", "--porcelain"), "")

    def test_refuses_a_dirty_tree(self):
        self.write("app.js", "// local edit\n")
        with self.assertRaisesRegex(pipeline.PipelineError, "not clean"):
            pipeline.rollback(self.root, "v2026.01.02.1")
        self.assertEqual((self.root / "app.js").read_text(), "// local edit\n")


class VerifyTests(SiteRepository):
    def test_accepts_the_deployed_build_and_rejects_a_different_one(self):
        manifest = pipeline.build(self.root, self.out)
        with pipeline.serve(self.out) as url:
            pipeline.verify(url, manifest["commit"], timeout=0, wait=0)
            with self.assertRaisesRegex(pipeline.PipelineError, "expected"):
                pipeline.verify(url, "0" * 40, timeout=0, wait=0)
            (self.out / "app.js").write_text("// tampered\n")
            with self.assertRaisesRegex(pipeline.PipelineError, "app.js differs"):
                pipeline.verify(url, manifest["commit"], timeout=0, wait=0)

    def test_ignores_only_the_scripts_cloudflare_adds_to_html(self):
        manifest = pipeline.build(self.root, self.out)
        built = self.out.with_name(self.out.name + "-built")
        shutil.copytree(self.out, built)
        page = self.out / "index.html"
        original = page.read_bytes()
        injected = b'\n<script type="module" src="https://static.cloudflareinsights.com/beacon.min.js/v1" data-cf-beacon="{}"></script>\n'
        page.write_bytes(original.replace(b"</body>", injected + b"</body>") if b"</body>" in original else original + injected)
        with pipeline.serve(self.out) as url:
            with self.assertRaisesRegex(pipeline.PipelineError, "index.html differs"):
                pipeline.verify(url, manifest["commit"], timeout=0, wait=0)
            pipeline.verify(url, manifest["commit"], timeout=0, wait=0, site=built)
            page.write_bytes(original.replace(b"<", b"<!-- changed --><", 1))
            with self.assertRaisesRegex(pipeline.PipelineError, "index.html differs from the build at byte"):
                pipeline.verify(url, manifest["commit"], timeout=0, wait=0, site=built)


class SecurityTests(unittest.TestCase):
    def sarif(self, *results):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        rules = [
            {"id": "high", "properties": {"security-severity": "8.1"}},
            {"id": "low", "properties": {"security-severity": "2.0"}},
            {"id": "broken", "defaultConfiguration": {"level": "error"}},
        ]
        report = {"runs": [{"tool": {"driver": {}, "extensions": [{"rules": rules}]}, "results": list(results)}]}
        (Path(directory.name) / "scan.sarif").write_text(json.dumps(report))
        return Path(directory.name)

    def test_gate_reports_medium_or_higher_and_errors_only(self):
        reports = self.sarif(
            {"ruleId": "high"}, {"ruleId": "low"}, {"ruleId": "broken"},
            {"ruleId": "high", "suppressions": [{"kind": "inSource"}]},
        )
        findings = pipeline.sarif_findings(reports)
        self.assertEqual([finding.split()[0] for finding in findings], ["high", "broken"])

    def test_gate_fails_when_no_scan_ran(self):
        with tempfile.TemporaryDirectory() as directory, self.assertRaises(pipeline.PipelineError):
            pipeline.sarif_findings(Path(directory))

    def test_security_txt_must_have_a_contact_and_not_be_expiring(self):
        now = datetime.datetime(2026, 1, 1, tzinfo=datetime.timezone.utc)
        good = "Contact: mailto:a@example.invalid\nExpires: 2027-01-01T00:00:00Z\n"
        self.assertEqual(pipeline.security_txt_problems(good, now), [])
        self.assertEqual(len(pipeline.security_txt_problems("Expires: 2026-01-10T00:00:00Z\n", now)), 2)
        self.assertEqual(len(pipeline.security_txt_problems("Contact: x\nExpires: soon\n", now)), 1)

    def test_audit_auth_validates_headers_cors_and_error_codes(self):
        good_headers = {
            "strict-transport-security": "max-age=31536000; includeSubDomains",
            "x-content-type-options": "nosniff",
            "x-frame-options": "DENY",
            "referrer-policy": "no-referrer",
            "cache-control": "no-store",
        }
        redir = mock.MagicMock()
        redir.__enter__.return_value = redir
        redir.geturl.return_value = "https://auth.example.invalid/health"

        def fake_probe(url, method="GET", body=None, headers=None):
            if url.endswith("/health"):
                return 200, good_headers, b'{"ok":true}'
            if url.endswith("/api/oauth/google/verify"):
                return 401, good_headers, b'{"detail":"invalid"}'
            if method == "OPTIONS":
                return 400, {}, b"Disallowed CORS origin"
            return 404, good_headers, b'{"detail":"Not Found"}'

        with mock.patch.object(pipeline.urllib.request, "urlopen", return_value=redir), \
             mock.patch.object(pipeline, "certificate_days_left", return_value=60.0), \
             mock.patch.object(pipeline, "http_probe", side_effect=fake_probe):
            pipeline.audit_auth("https://auth.example.invalid")

        def bad_probe(url, method="GET", body=None, headers=None):
            if url.endswith("/health"):
                return 200, {}, b'{"ok":true}'
            if url.endswith("/api/oauth/google/verify"):
                return 500, {}, b"Internal Server Error"
            if method == "OPTIONS":
                return 200, {"access-control-allow-origin": "https://evil.invalid"}, b"OK"
            return 200, {}, b"{}"

        with mock.patch.object(pipeline.urllib.request, "urlopen", return_value=redir), \
             mock.patch.object(pipeline, "certificate_days_left", return_value=60.0), \
             mock.patch.object(pipeline, "http_probe", side_effect=bad_probe):
            with self.assertRaises(pipeline.PipelineError) as caught:
                pipeline.audit_auth("https://auth.example.invalid")
            msg = str(caught.exception)
            self.assertIn("Strict-Transport-Security", msg)
            self.assertIn("returned 500", msg)
            self.assertIn("CORS preflight", msg)
            self.assertIn("/docs exposed", msg)


class RepositoryTests(unittest.TestCase):
    """The real site must always be buildable by its own manifest."""

    def test_site_builds_and_passes_static_checks(self):
        with tempfile.TemporaryDirectory() as directory:
            out = Path(directory) / "site"
            pipeline.build(ROOT, out)
            pipeline.check(ROOT, out)

    def test_one_line_commands_are_valid_yaml(self):
        # A ": " inside an unquoted one-line command makes GitHub reject the workflow.
        for workflow in (ROOT / ".github" / "workflows").glob("*.yml"):
            for line in workflow.read_text(encoding="utf-8").splitlines():
                command = line.split("run:", 1)[1].strip() if line.strip().startswith(("run:", "- run:")) else ""
                if command and command[0] not in "|>\"'":
                    with self.subTest(workflow=workflow.name, command=command):
                        self.assertNotIn(": ", command)

    def test_workflows_never_check_out_a_caller_supplied_ref(self):
        for workflow in (ROOT / ".github" / "workflows").glob("*.yml"):
            with self.subTest(workflow=workflow.name):
                self.assertNotIn("ref: ${{ inputs.", workflow.read_text(encoding="utf-8"))

    def test_every_accepted_alert_has_a_reason(self):
        for line in (ROOT / "deploy" / "zap-rules.tsv").read_text(encoding="utf-8").splitlines():
            if line and not line.startswith("#"):
                self.assertRegex(line, r"^\d+\tIGNORE\t\(.{10,}\)$")

    def test_scanner_image_is_pinned_by_version_and_digest(self):
        script = (ROOT / "deploy" / "zap.sh").read_text(encoding="utf-8")
        self.assertRegex(script, r"zaproxy:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}")

    def test_actions_are_pinned_to_commit_hashes(self):
        for workflow in (ROOT / ".github" / "workflows").glob("*.yml"):
            for line in workflow.read_text(encoding="utf-8").splitlines():
                reference = line.split("uses:", 1)[1].split("#")[0].strip() if "uses:" in line else ""
                if reference and not reference.startswith("./"):
                    with self.subTest(workflow=workflow.name, action=reference):
                        self.assertRegex(reference, r"@[0-9a-f]{40}$")


class SeoTests(unittest.TestCase):
    def test_sitemap_home_gets_build_day_and_other_pages_keep_theirs(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "sitemap.xml"
            path.write_text(
                "<urlset><url><loc>https://example.com/</loc><lastmod>2020-01-01</lastmod></url>"
                "<url><loc>https://example.com/about/</loc><lastmod>2021-02-03</lastmod></url></urlset>",
                encoding="utf-8",
            )
            pipeline.stamp_sitemap(path, datetime.date(2026, 12, 1))
            text = path.read_text(encoding="utf-8")
        self.assertIn("<loc>https://example.com/</loc><lastmod>2026-12-01</lastmod>", text)
        self.assertIn("<lastmod>2021-02-03</lastmod>", text)

    def test_structured_data_block_is_not_reported_as_inline_script(self):
        scanner = pipeline.PageScanner()
        scanner.feed('<script type="application/ld+json">{"@type":"WebSite"}</script><script>x()</script>')
        self.assertEqual(scanner.problems, ["inline <script>"])


if __name__ == "__main__":
    unittest.main()
