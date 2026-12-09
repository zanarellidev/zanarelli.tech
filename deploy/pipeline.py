#!/usr/bin/env python3
"""Build, check, verify, audit, version and roll back this static site.

Standard library only. The site is described by deploy/site.json; this file is
the same in zanarelli.dev and zanarelli.tech.
"""
from __future__ import annotations

import argparse
import contextlib
import datetime
import functools
import hashlib
import http.server
import json
import os
import re
import shutil
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from html.parser import HTMLParser
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[1]
CONFIG = "deploy/site.json"
HTTPS_PREFIX = "https://"
TAG = re.compile(r"^v\d{4}\.\d{2}\.\d{2}\.\d+$")
# Never published from the manifest and never touched by a rollback.
PROTECTED = {".git", ".github", "data", "deploy"}
CHROME = (
    "google-chrome",
    "chromium",
    "chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
)


class PipelineError(Exception):
    pass


def git(root: Path, *args: str) -> str:
    result = subprocess.run(["git", *args], cwd=root, capture_output=True, text=True)
    if result.returncode:
        raise PipelineError(f"git {' '.join(args)}: {result.stderr.strip()}")
    return result.stdout.strip()


def safe_path(path: str) -> str:
    parts = PurePosixPath(path).parts
    if not parts or path.startswith(("/", "-", ":")) or ".." in parts or parts[0] in PROTECTED:
        raise PipelineError(f"{CONFIG}: path not allowed: {path!r}")
    return path


def parse_config(text: str) -> dict:
    config = json.loads(text)
    for key in ("publish", "restore_also"):
        config[key] = [safe_path(path) for path in config.get(key, [])]
    if not config["publish"]:
        raise PipelineError(f"{CONFIG}: publish is empty")
    return config


def load_config(root: Path) -> dict:
    return parse_config((root / CONFIG).read_text(encoding="utf-8"))


# --- build ---------------------------------------------------------------

def stamp_sitemap(path: Path, today: datetime.date) -> None:
    """The home page changes with every build; other pages keep their own date."""
    if not path.is_file():
        return
    text = path.read_text(encoding="utf-8")
    home = re.compile(r"(<loc>https://[^/<]+/</loc>\s*<lastmod>)[^<]*(</lastmod>)")
    path.write_text(home.sub(rf"\g<1>{today.isoformat()}\g<2>", text), encoding="utf-8")


def build(root: Path, out: Path) -> dict:
    """Stage exactly what goes public and describe it in version.json."""
    config = load_config(root)
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    for name in [*config["publish"], config["data"]["path"]]:
        source, target = root / name, out / name
        if not source.exists():
            raise PipelineError(f"missing site file: {name}")
        target.parent.mkdir(parents=True, exist_ok=True)
        if source.is_dir():
            shutil.copytree(source, target)
        else:
            shutil.copy2(source, target)
    if (root / "CNAME").is_file():
        shutil.copy2(root / "CNAME", out / "CNAME")
    stamp_sitemap(out / "sitemap.xml", datetime.datetime.now(datetime.timezone.utc).date())

    files = {
        path.relative_to(out).as_posix(): hashlib.sha256(path.read_bytes()).hexdigest()
        for path in sorted(out.rglob("*"))
        if path.is_file()
    }
    manifest = {
        "commit": git(root, "rev-parse", "HEAD"),
        "built_at": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "files": files,
    }
    (out / "version.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    (out / ".nojekyll").touch()
    return manifest


# --- static checks -------------------------------------------------------

class PageScanner(HTMLParser):
    def __init__(self):
        super().__init__()
        self.local_refs: list[str] = []
        self.problems: list[str] = []
        self.policy = ""

    def handle_starttag(self, tag, attrs):
        attributes = dict(attrs)
        if tag == "script" and not attributes.get("src") and attributes.get("type") != "application/ld+json":
            self.problems.append("inline <script>")
        if tag == "style" or "style" in attributes:
            self.problems.append(f"inline style on <{tag}>")
        self.problems.extend(f"event handler {name} on <{tag}>" for name, _ in attrs if name.startswith("on"))
        if tag == "meta" and attributes.get("http-equiv") == "Content-Security-Policy":
            self.policy = attributes.get("content") or ""
        for name in ("src", "href"):
            value = attributes.get(name) or ""
            if value.startswith("/") and not value.startswith("//"):
                self.local_refs.append(value.split("?")[0].split("#")[0])


def check_data(path: Path, rules: dict) -> list[str]:
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
        items = payload["items"]
        if not isinstance(items, list):
            return [f"{path.name}: items is not a list"]
    except (OSError, ValueError, KeyError, TypeError) as error:
        return [f"{path.name}: unreadable ({error!r})"]
    problems = []
    if len(items) < rules.get("min_items", 1):
        problems.append(f"{path.name}: {len(items)} items, expected at least {rules.get('min_items', 1)}")
    for index, item in enumerate(items):
        missing = [key for key in rules.get("item_keys", []) if not (isinstance(item, dict) and item.get(key))]
        if missing:
            problems.append(f"{path.name}: item {index} lacks {', '.join(missing)}")
        elif not str(item.get("url", "")).startswith((HTTPS_PREFIX, "http://")):
            problems.append(f"{path.name}: item {index} has a non-HTTP url")
    return problems


def check(root: Path, site: Path) -> None:
    config = load_config(root)
    scanner = PageScanner()
    scanner.feed((site / "index.html").read_text(encoding="utf-8"))
    problems = scanner.problems
    if "default-src 'none'" not in scanner.policy or "unsafe-" in scanner.policy:
        problems.append("Content-Security-Policy is missing or permissive")
    problems += [
        f"index.html references a file that is not published: {ref}"
        for ref in scanner.local_refs
        if ref != "/" and not (site / ref.lstrip("/") / ("index.html" if ref.endswith("/") else "")).is_file()
    ]
    problems += check_data(site / config["data"]["path"], config["data"])
    if problems:
        raise PipelineError("\n".join(problems))


# --- browser smoke test --------------------------------------------------

class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        """Silence the per-request log."""


@contextlib.contextmanager
def serve(directory: Path):
    handler = functools.partial(QuietHandler, directory=str(directory))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_address[1]}/"
    finally:
        server.shutdown()
        server.server_close()


def smoke(root: Path, site: Path) -> None:
    """Load the built page in headless Chrome and require that it rendered."""
    patterns = load_config(root)["smoke"]
    chrome = next((found for name in CHROME if (found := shutil.which(name))), None)
    if not chrome:
        raise PipelineError("no Chrome or Chromium found for the smoke test")
    with serve(site) as url, tempfile.TemporaryDirectory() as profile:
        result = subprocess.run(
            [chrome, "--headless=new", "--disable-gpu", "--no-first-run", f"--user-data-dir={profile}",
             "--enable-logging=stderr", "--virtual-time-budget=5000", "--dump-dom", url],
            capture_output=True, text=True, timeout=90,
        )
    problems = [f"page did not render: /{p}/ not found" for p in patterns if not re.search(p, result.stdout)]
    problems += [
        line.strip() for line in result.stderr.splitlines()
        if "CONSOLE" in line and re.search(r"Uncaught|Content Security Policy|Refused to", line)
    ]
    if problems:
        raise PipelineError("\n".join(problems))


# --- production verification ---------------------------------------------

def fetch(url: str) -> bytes:
    request = urllib.request.Request(url, headers={"User-Agent": "site-pipeline", "Cache-Control": "no-cache"})
    with urllib.request.urlopen(request, timeout=20) as response:
        return response.read()


# Cloudflare, in front of the site, adds its own <script> tags to HTML responses
# (bot detection, Web Analytics, e-mail decoding). They all load from /cdn-cgi/
# or cloudflareinsights.com; everything else must still match byte for byte.
EDGE_MARKERS = (b"/cdn-cgi/", b"cloudflareinsights.com")


def strip_edge_scripts(html: bytes) -> bytes:
    """Drop the <script> blocks that load from Cloudflare; keep every other byte."""
    lower, kept, position = html.lower(), [], 0
    while (start := lower.find(b"<script", position)) != -1:
        end = lower.find(b"</script>", start)
        if end == -1:
            break
        end += len(b"</script>")
        kept.append(html[position:start])
        if not any(marker in lower[start:end] for marker in EDGE_MARKERS):
            kept.append(html[start:end])
        position = end
    kept.append(html[position:])
    return b"".join(kept)


def first_difference(served: bytes, built: bytes) -> str:
    index = next((i for i, (a, b) in enumerate(zip(served, built)) if a != b), min(len(served), len(built)))
    def around(data: bytes) -> str:
        return data[max(0, index - 40):index + 160].decode("utf-8", "replace")
    return f"at byte {index}, production has: {around(served)!r}, the build has: {around(built)!r}"


def compare(base: str, commit: str, bust: str, site: Path | None = None) -> None:
    """Fail unless production serves the build of this commit, byte for byte."""
    manifest = json.loads(fetch(f"{base}/version.json{bust}"))
    if manifest["commit"] != commit:
        raise PipelineError(f"production serves {manifest['commit'][:7]}, expected {commit[:7]}")
    for name, digest in manifest["files"].items():
        # GitHub Pages consumes CNAME and does not serve it.
        if name == "CNAME":
            continue
        served = fetch(f"{base}/{name}{bust}")
        if hashlib.sha256(served).hexdigest() == digest:
            continue
        built_file = site / name if site else None
        if not (name.endswith(".html") and built_file and built_file.is_file()):
            raise PipelineError(f"{name} differs from the build")
        built = built_file.read_bytes()
        if hashlib.sha256(built).hexdigest() != digest:
            raise PipelineError(f"{name} differs from the build (local copy does not match the manifest)")
        served, built = strip_edge_scripts(served), strip_edge_scripts(built)
        # Cloudflare may also add a line break next to the scripts it inserts.
        if served != built and b"".join(served.split()) != b"".join(built.split()):
            raise PipelineError(f"{name} differs from the build {first_difference(served, built)}")


def verify(base: str, commit: str, timeout: float = 600, wait: float = 15, site: Path | None = None) -> None:
    """Retry the comparison while the CDN catches up."""
    base = base.rstrip("/")
    deadline = time.monotonic() + timeout
    attempt = 0
    while True:
        attempt += 1
        try:
            compare(base, commit, f"?v={commit[:12]}-{attempt}", site)
            return
        except (OSError, ValueError, KeyError, PipelineError) as error:
            if time.monotonic() >= deadline:
                raise PipelineError(f"verification failed: {error}") from error
            time.sleep(wait)


# --- security ------------------------------------------------------------

def sarif_rules(run: dict) -> dict:
    tool = run.get("tool", {})
    components = [tool.get("driver", {}), *tool.get("extensions", [])]
    return {rule["id"]: rule for part in components for rule in part.get("rules", [])}


def describe_finding(result: dict, rules: dict) -> str:
    """One line for a result that must block, or an empty string."""
    if result.get("suppressions"):
        return ""
    name = result.get("ruleId") or result.get("rule", {}).get("id", "unknown")
    rule = rules.get(name, {})
    level = result.get("level") or rule.get("defaultConfiguration", {}).get("level", "warning")
    severity = float(rule.get("properties", {}).get("security-severity", 0))
    if level != "error" and severity < 4.0:
        return ""
    location = (result.get("locations") or [{}])[0].get("physicalLocation", {})
    path = location.get("artifactLocation", {}).get("uri", "?")
    line = location.get("region", {}).get("startLine", "?")
    return f"{name} ({severity or level}) {path}:{line}"


def sarif_findings(directory: Path) -> list[str]:
    """Security results of medium severity or higher, plus anything reported as an error."""
    reports = sorted(directory.glob("*.sarif"))
    if not reports:
        raise PipelineError(f"no SARIF report in {directory}: the scan did not run")
    runs = [run for report in reports for run in json.loads(report.read_text(encoding="utf-8"))["runs"]]
    return [
        finding
        for run in runs
        for result in run.get("results", [])
        if (finding := describe_finding(result, sarif_rules(run)))
    ]


def security_txt_problems(text: str, now: datetime.datetime, margin_days: int = 30) -> list[str]:
    pairs = (line.partition(":") for line in text.splitlines())
    fields = {key.strip().lower(): value.strip() for key, _, value in pairs if value}
    problems = [] if fields.get("contact") else ["security.txt has no Contact"]
    try:
        expires = datetime.datetime.fromisoformat(fields["expires"].replace("Z", "+00:00"))
        if expires - now < datetime.timedelta(days=margin_days):
            problems.append(f"security.txt expires within {margin_days} days")
    except (KeyError, ValueError, TypeError):
        problems.append("security.txt has no valid Expires")
    return problems


def certificate_days_left(host: str) -> float:
    context = ssl.create_default_context()
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    with socket.create_connection((host, 443), timeout=20) as raw, context.wrap_socket(
        raw, server_hostname=host
    ) as tls:
        expires = ssl.cert_time_to_seconds(tls.getpeercert()["notAfter"])
    return (expires - time.time()) / 86400


def audit(url: str) -> None:
    """Checks that only make sense against production."""
    host = urllib.parse.urlsplit(url).hostname
    problems = []
    # Plain HTTP on purpose: the check is that it redirects.
    request = urllib.request.Request(f"http://{host}/", headers={"User-Agent": "site-pipeline"})  # NOSONAR
    with urllib.request.urlopen(request, timeout=20) as response:
        if not response.geturl().startswith(HTTPS_PREFIX):
            problems.append("plain HTTP is not redirected to HTTPS")
    if (days := certificate_days_left(host)) < 14:
        problems.append(f"certificate expires in {days:.0f} days")
    scanner = PageScanner()
    scanner.feed(fetch(f"{HTTPS_PREFIX}{host}/").decode("utf-8"))
    problems += scanner.problems
    if "default-src 'none'" not in scanner.policy or "unsafe-" in scanner.policy:
        problems.append("Content-Security-Policy is missing or permissive")
    text = fetch(f"{HTTPS_PREFIX}{host}/.well-known/security.txt").decode("utf-8")
    problems += security_txt_problems(text, datetime.datetime.now(datetime.timezone.utc))
    if problems:
        raise PipelineError("\n".join(problems))


def http_probe(url: str, method: str = "GET", body: bytes | None = None, headers: dict | None = None) -> tuple[int, dict[str, str], bytes]:
    req = urllib.request.Request(url, data=body, method=method, headers={"User-Agent": "site-pipeline", **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=20) as response:
            return response.status, {k.lower(): v for k, v in response.headers.items()}, response.read()
    except urllib.error.HTTPError as error:
        return error.code, {k.lower(): v for k, v in error.headers.items()}, error.read()


def _check_auth_transport(host: str) -> list[str]:
    problems = []
    # Plain HTTP on purpose: verify redirect to HTTPS.
    request = urllib.request.Request(f"http://{host}/health", headers={"User-Agent": "site-pipeline"})  # NOSONAR
    with urllib.request.urlopen(request, timeout=20) as response:
        if not response.geturl().startswith(HTTPS_PREFIX):
            problems.append("auth plain HTTP is not redirected to HTTPS")
    if (days := certificate_days_left(host)) < 14:
        problems.append(f"auth certificate expires in {days:.0f} days")
    return problems


def _check_auth_headers(headers: dict[str, str]) -> list[str]:
    checks = [
        ("max-age=" not in headers.get("strict-transport-security", ""), "auth missing Strict-Transport-Security"),
        (headers.get("x-content-type-options", "").lower() != "nosniff", "auth missing X-Content-Type-Options: nosniff"),
        (headers.get("x-frame-options", "").upper() != "DENY", "auth missing X-Frame-Options: DENY"),
        (not headers.get("referrer-policy"), "auth missing Referrer-Policy"),
        ("no-store" not in headers.get("cache-control", "").lower(), "auth missing Cache-Control: no-store"),
    ]
    return [msg for failed, msg in checks if failed]


def audit_auth(url: str = "https://auth.zanarelli.dev") -> None:
    """Verify TLS, security headers, CORS, and error handling of the identity service."""
    base = url.rstrip("/")
    host = urllib.parse.urlsplit(base).hostname
    problems = _check_auth_transport(host)

    status, headers, raw = http_probe(f"{base}/health")
    if status != 200 or not json.loads(raw.decode("utf-8")).get("ok"):
        problems.append(f"auth /health unexpected response ({status})")
    problems += _check_auth_headers(headers)

    v_status, _, _ = http_probe(
        f"{base}/api/oauth/google/verify",
        method="POST",
        body=b'{"id_token":"invalid.jwt.token","nonce":"audit"}',
        headers={"Content-Type": "application/json"},
    )
    if v_status != 401:
        problems.append(f"auth /api/oauth/google/verify returned {v_status} on malformed token (expected 401)")

    c_status, c_headers, _ = http_probe(
        f"{base}/api/otp/request",
        method="OPTIONS",
        headers={"Origin": "https://evil.invalid", "Access-Control-Request-Method": "POST"},
    )
    if c_headers.get("access-control-allow-origin") or c_status == 200:
        problems.append("auth CORS preflight allowed untrusted origin")

    for hidden_path in ("/docs", "/openapi.json"):
        h_status, _, _ = http_probe(f"{base}{hidden_path}")
        if h_status != 404:
            problems.append(f"auth {hidden_path} exposed ({h_status})")

    if problems:
        raise PipelineError("\n".join(problems))


# --- versions and rollback -----------------------------------------------

def versions(root: Path) -> list[str]:
    tags = [tag for tag in git(root, "tag", "--list", "v*").splitlines() if TAG.match(tag)]
    return sorted(tags, key=lambda tag: [int(n) for n in tag[1:].split(".")], reverse=True)


def next_version(root: Path, today: datetime.date | None = None) -> str:
    """Tag for HEAD, or an empty string when only data changed since the last one."""
    existing = versions(root)
    if existing:
        changed = git(root, "diff", "--name-only", existing[0], "HEAD", "--", ".", ":(exclude)data")
        if not changed:
            return ""
    today = today or datetime.datetime.now(datetime.timezone.utc).date()
    prefix = f"v{today:%Y.%m.%d}."
    last = max((int(tag.removeprefix(prefix)) for tag in existing if tag.startswith(prefix)), default=0)
    return f"{prefix}{last + 1}"


def rollback(root: Path, tag: str) -> None:
    """Stage the site files of a released version. Data and pipeline stay current."""
    if not TAG.match(tag):
        raise PipelineError(f"not a version: {tag!r} (expected vYYYY.MM.DD.N)")
    if git(root, "status", "--porcelain"):
        raise PipelineError("working tree is not clean")
    ref = f"refs/tags/{tag}"
    git(root, "rev-parse", "--verify", f"{ref}^{{commit}}")
    current = load_config(root)
    target_text = git(root, "show", f"{ref}:{CONFIG}")
    target = parse_config(target_text)
    wanted = [*target["publish"], *target["restore_also"]]
    # Fail before touching anything if the version is incomplete.
    for path in wanted:
        git(root, "cat-file", "-e", f"{ref}:{path}")
    stale = sorted({*current["publish"], *current["restore_also"], *wanted})
    git(root, "rm", "-r", "-q", "--ignore-unmatch", "--", *stale)
    git(root, "checkout", ref, "--", *wanted, CONFIG)
    if not git(root, "diff", "--cached", "--name-only"):
        raise PipelineError(f"the site already matches {tag}")


def require_valid_data() -> None:
    rules = load_config(ROOT)["data"]
    if problems := check_data(ROOT / rules["path"], rules):
        raise PipelineError("\n".join(problems))


def require_no_findings(directory: str) -> None:
    if findings := sarif_findings(Path(directory)):
        raise PipelineError("\n".join(findings))


COMMANDS = {
    "build": lambda args: build(ROOT, Path(args.out).resolve()),
    "check": lambda args: check(ROOT, Path(args.out).resolve()),
    "smoke": lambda args: smoke(ROOT, Path(args.out).resolve()),
    "check-data": lambda args: require_valid_data(),
    "verify": lambda args: verify(load_config(ROOT)["url"], args.commit, site=Path(args.site).resolve()),
    "audit": lambda args: audit(load_config(ROOT)["url"]),
    "audit-auth": lambda args: audit_auth(args.url),
    "sarif-gate": lambda args: require_no_findings(args.directory),
    "next-version": lambda args: print(next_version(ROOT)),
    "versions": lambda args: print("\n".join(versions(ROOT))),
    "rollback": lambda args: rollback(ROOT, args.tag),
}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("build", "check", "smoke"):
        commands.add_parser(name).add_argument("out", nargs="?", default="_site")
    for name in ("check-data", "audit", "next-version", "versions"):
        commands.add_parser(name)
    commands.add_parser("audit-auth").add_argument("url", nargs="?", default="https://auth.zanarelli.dev")
    verify_parser = commands.add_parser("verify")
    verify_parser.add_argument("commit")
    verify_parser.add_argument("site", nargs="?", default="_site")
    commands.add_parser("sarif-gate").add_argument("directory")
    commands.add_parser("rollback").add_argument("tag")
    args = parser.parse_args(argv)

    try:
        COMMANDS[args.command](args)
    except (PipelineError, OSError, subprocess.TimeoutExpired) as error:
        print(f"error: {error}", file=sys.stderr)
        if os.environ.get("GITHUB_ACTIONS") == "true":
            # Show the reason on the run page and in the failure e-mail, not only in the log.
            summary = " | ".join(str(error).splitlines())[:900]
            print(f"::error title=pipeline {args.command}::{summary}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
