#!/usr/bin/env python3
"""Dependency-free checks for the Zotero Flow GitHub Pages site."""
from __future__ import annotations

import json
import re
import sys
import xml.etree.ElementTree as ET
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parents[1]
HTML_FILES = sorted(ROOT.rglob("*.html"))
INDEXABLE = [p for p in HTML_FILES if p.name != "404.html"]
ERRORS: list[str] = []
WARNINGS: list[str] = []


class PageParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.title_parts: list[str] = []
        self.description = ""
        self.canonical = ""
        self.h1_count = 0
        self.ids: set[str] = set()
        self.references: list[tuple[str, str]] = []
        self.json_ld: list[str] = []
        self.in_title = False
        self.in_h1 = False
        self.in_json_ld = False
        self.json_ld_parts: list[str] = []
        self.language = ""

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        a = dict(attrs)
        if tag == "html":
            self.language = a.get("lang", "") or ""
        if tag == "title":
            self.in_title = True
        if tag == "h1":
            self.h1_count += 1
            self.in_h1 = True
        if a.get("id"):
            self.ids.add(a["id"] or "")
        if tag == "meta" and (a.get("name") or "").lower() == "description":
            self.description = a.get("content", "") or ""
        if tag == "link" and (a.get("rel") or "").lower() == "canonical":
            self.canonical = a.get("href", "") or ""
        for attr in ("href", "src"):
            value = a.get(attr)
            if value:
                self.references.append((tag, value))
        if a.get("target", "").lower() == "_blank":
            rel = set((a.get("rel") or "").lower().split())
            if not {"noopener", "noreferrer"} & rel:
                ERRORS.append(f"target=_blank missing noopener/noreferrer: {a.get('href', '')}")
        if tag == "script" and (a.get("type") or "").lower() == "application/ld+json":
            self.in_json_ld = True
            self.json_ld_parts = []

    def handle_endtag(self, tag: str) -> None:
        if tag == "title":
            self.in_title = False
        if tag == "h1":
            self.in_h1 = False
        if tag == "script" and self.in_json_ld:
            self.json_ld.append("".join(self.json_ld_parts))
            self.in_json_ld = False
            self.json_ld_parts = []

    def handle_data(self, data: str) -> None:
        if self.in_title:
            self.title_parts.append(data)
        if self.in_json_ld:
            self.json_ld_parts.append(data)


def fail(message: str) -> None:
    ERRORS.append(message)


def resolve_local(page: Path, raw_url: str) -> tuple[Path | None, str]:
    parsed = urlsplit(raw_url)
    if parsed.scheme or parsed.netloc or raw_url.startswith("//"):
        return None, ""
    if parsed.path.startswith("/"):
        target = ROOT / parsed.path.lstrip("/")
    elif parsed.path:
        target = page.parent / unquote(parsed.path)
    else:
        target = page
    target = target.resolve()
    try:
        target.relative_to(ROOT.resolve())
    except ValueError:
        fail(f"local reference escapes site root: {page.relative_to(ROOT)} -> {raw_url}")
        return None, parsed.fragment
    if target.is_dir():
        target = target / "index.html"
    elif not target.suffix:
        candidate = target / "index.html"
        if candidate.exists():
            target = candidate
    return target, unquote(parsed.fragment)


def validate_page(page: Path, index: int) -> tuple[str, str]:
    parser = PageParser()
    parser.feed(page.read_text(encoding="utf-8"))
    title = "".join(parser.title_parts).strip()
    description = parser.description.strip()
    rel = page.relative_to(ROOT).as_posix()
    if not parser.language:
        fail(f"{rel}: missing html lang")
    if len(title) < 20 or len(title) > 75:
        fail(f"{rel}: title length {len(title)} outside 20–75: {title}")
    if page.name != "404.html" and (len(description) < 70 or len(description) > 180):
        fail(f"{rel}: description length {len(description)} outside 70–180")
    if parser.h1_count != 1:
        fail(f"{rel}: expected exactly one H1, found {parser.h1_count}")
    if page.name != "404.html" and not parser.canonical.startswith("https://amirhpartovi.github.io/zotero-flow/"):
        fail(f"{rel}: missing or unexpected canonical URL")
    if page.name != "404.html" and not parser.json_ld:
        fail(f"{rel}: missing structured data")
    for raw in parser.json_ld:
        try:
            json.loads(raw)
        except json.JSONDecodeError as exc:
            fail(f"{rel}: invalid JSON-LD: {exc}")
    for tag, raw in parser.references:
        if raw.startswith(("data:", "javascript:", "mailto:", "tel:")):
            continue
        target, fragment = resolve_local(page, raw)
        if target is None:
            continue
        if not target.exists():
            fail(f"{rel}: missing local {tag} target {raw}")
            continue
        if fragment and target.suffix.lower() in {".html", ".htm", ""}:
            target_parser = PageParser()
            try:
                target_parser.feed(target.read_text(encoding="utf-8"))
                if fragment not in target_parser.ids:
                    fail(f"{rel}: missing fragment #{fragment} in {target.relative_to(ROOT)}")
            except UnicodeDecodeError:
                fail(f"{rel}: linked HTML is not UTF-8: {raw}")
    return title, parser.canonical


def main() -> int:
    if not HTML_FILES:
        fail("no HTML pages found")
    titles: dict[str, str] = {}
    canonicals: dict[str, str] = {}
    for page in HTML_FILES:
        title, canonical = validate_page(page, len(titles))
        rel = page.relative_to(ROOT).as_posix()
        if page.name != "404.html":
            if title in titles:
                fail(f"duplicate title: {rel} and {titles[title]}")
            titles[title] = rel
            if canonical in canonicals:
                fail(f"duplicate canonical: {rel} and {canonicals[canonical]}")
            canonicals[canonical] = rel

    robots = ROOT / "robots.txt"
    sitemap_paths = [ROOT / "sitemap.xml", ROOT / "sitemap-pages.xml"]
    if not robots.exists():
        fail("robots.txt missing")
        robots_text = ""
    else:
        robots_text = robots.read_text(encoding="utf-8")
        if "Sitemap:" not in robots_text:
            fail("robots.txt missing Sitemap directive")
        if "https://amirhpartovi.github.io/zotero-flow/sitemap-pages.xml" not in robots_text:
            fail("robots.txt does not advertise sitemap-pages.xml")

    parsed_sitemaps: dict[str, set[str]] = {}
    for sitemap in sitemap_paths:
        if not sitemap.exists():
            fail(f"{sitemap.name} missing")
            continue
        try:
            root = ET.parse(sitemap).getroot()
            locs = [node.text or "" for node in root.iter() if node.tag.endswith("loc")]
            if len(locs) != len(set(locs)):
                fail(f"{sitemap.name} contains duplicate URLs")
            parsed_sitemaps[sitemap.name] = set(locs)
            for loc in locs:
                if loc not in canonicals:
                    fail(f"{sitemap.name} URL has no matching canonical page: {loc}")
        except ET.ParseError as exc:
            fail(f"invalid {sitemap.name}: {exc}")

    if len(parsed_sitemaps) == 2 and parsed_sitemaps["sitemap.xml"] != parsed_sitemaps["sitemap-pages.xml"]:
        fail("sitemap.xml and sitemap-pages.xml must contain the same canonical URLs")

    site_js = ROOT / "assets/site.js"
    site_css = ROOT / "assets/styles.css"
    if not site_js.exists():
        fail("assets/site.js missing")
    if not site_css.exists():
        fail("assets/styles.css missing")

    latest_xpi = "https://github.com/AmirHPartovi/zotero-flow/releases/latest/download/zotero-flow.xpi"
    if not any(latest_xpi in p.read_text(encoding="utf-8") for p in HTML_FILES):
        fail("no dynamic latest-release XPI link found")

    if ERRORS:
        print(f"FAILED: {len(ERRORS)} error(s)")
        for error in ERRORS:
            print(f"  - {error}")
        return 1
    print(f"PASS: {len(INDEXABLE)} indexable page(s), unique titles and canonicals, one H1 per page, valid JSON-LD, local links/assets, both sitemaps and robots.")
    if WARNINGS:
        print(f"{len(WARNINGS)} warning(s)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
