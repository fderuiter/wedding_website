#!/usr/bin/env python3
"""Validate public documentation and SVG labels for prose quality rules.

Enforces:
- Zero em dashes (U+2014, &mdash;, &#8212;, &#x2014;)
- Zero en dashes (U+2013, &ndash;, &#8211;, &#x2013;)
- Zero double hyphens (--) in Markdown prose (ignoring code blocks, inline code,
  HTML comments, Markdown table separators, and CLI flags like --flag)
- Zero banned AI buzzwords or structural cliches across README.md,
  CONTRIBUTING.md, SECURITY.md, CODE_OF_CONDUCT.md, and docs/assets/*.svg
"""

from __future__ import annotations

import pathlib
import re
import sys
import xml.etree.ElementTree as ET
from collections.abc import Iterable

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent

MARKDOWN_TARGETS = [
    REPO_ROOT / "README.md",
    REPO_ROOT / "CONTRIBUTING.md",
    REPO_ROOT / "SECURITY.md",
    REPO_ROOT / "CODE_OF_CONDUCT.md",
]

SVG_GLOB_DIR = REPO_ROOT / "docs" / "assets"

EM_EN_DASH_PATTERNS = [
    (re.compile("\u2014"), "em dash (U+2014)"),
    (re.compile("\u2013"), "en dash (U+2013)"),
    (re.compile(r"&mdash;|&#8212;|&#x2014;", re.IGNORECASE), "HTML em dash entity"),
    (re.compile(r"&ndash;|&#8211;|&#x2013;", re.IGNORECASE), "HTML en dash entity"),
]

# Double hyphen used as a prose dash (surrounded by spaces or between words)
PROSE_DOUBLE_HYPHEN_RE = re.compile(r"(?:^|\s)--(?:\s|$)|[A-Za-z0-9]--[A-Za-z0-9]")

BANNED_BUZZWORDS = [
    "delve",
    "delves",
    "delving",
    "tapestry",
    "beacon",
    "seamless",
    "seamlessly",
    "game-changer",
    "game changer",
    "revolutionize",
    "revolutionizes",
    "revolutionizing",
    "leverage",
    "leverages",
    "leveraging",
    "empower",
    "empowers",
    "empowering",
    "elevate",
    "elevates",
    "elevating",
    "unleash",
    "unleashes",
    "unleashing",
    "unlock",
    "unlocks",
    "unlocking",
    "cutting-edge",
    "cutting edge",
    "next-gen",
    "next generation",
    "supercharge",
    "supercharges",
    "supercharging",
    "holistic",
    "synergy",
    "robust",
    "effortless",
    "effortlessly",
    "streamline",
    "streamlines",
    "streamlining",
    "transformative",
    "world-class",
    "state-of-the-art",
    "paradigm",
    "ever-evolving",
    "fast-paced",
    "realm",
    "pivotal",
]

BANNED_BUZZWORD_RE = re.compile(
    r"\b(?:" + "|".join(re.escape(w) for w in BANNED_BUZZWORDS) + r")\b",
    re.IGNORECASE,
)

STRUCTURAL_CLICHE_PATTERNS = [
    (
        re.compile(r"\bnot\s+just\b[^.\n]{1,80}\bit(?:'s|\s+is)\b", re.IGNORECASE),
        "structural cliche ('not just X, it's Y')",
    ),
    (
        re.compile(r"\bmore\s+than\s+just\b", re.IGNORECASE),
        "structural cliche ('more than just')",
    ),
    (
        re.compile(r"\bin\s+today(?:'s)?\s+(?:fast-paced|modern|digital)\b", re.IGNORECASE),
        "structural cliche ('in today's ... world')",
    ),
]

INLINE_CODE_RE = re.compile(r"`[^`]*`")
HTML_COMMENT_RE = re.compile(r"<!--.*?-->")
TABLE_SEP_RE = re.compile(r"^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$")
HR_RE = re.compile(r"^\s*[-*_]{3,}\s*$")
URL_RE = re.compile(r"https?://\S+")
MD_LINK_TARGET_RE = re.compile(r"\]\([^)\s]+\)")


def strip_markdown_non_prose(line: str) -> str:
    """Remove inline code spans, HTML comments, URLs, and link targets before prose checks."""
    cleaned = HTML_COMMENT_RE.sub(" ", line)
    cleaned = INLINE_CODE_RE.sub(" ", cleaned)
    cleaned = URL_RE.sub(" ", cleaned)
    cleaned = MD_LINK_TARGET_RE.sub("]()", cleaned)
    return cleaned


def check_markdown_file(path: pathlib.Path) -> list[str]:
    violations: list[str] = []
    if not path.exists():
        return [f"{path.relative_to(REPO_ROOT)}: file not found"]

    rel = path.relative_to(REPO_ROOT).as_posix()
    lines = path.read_text(encoding="utf-8").splitlines()
    in_fence = False
    fence_char = ""
    fence_len = 0

    for lineno, raw_line in enumerate(lines, start=1):
        stripped = raw_line.lstrip()
        fence_match = re.match(r"^(`{3,}|~{3,})", stripped)
        if fence_match:
            marker = fence_match.group(1)
            if not in_fence:
                in_fence = True
                fence_char = marker[0]
                fence_len = len(marker)
            elif marker[0] == fence_char and len(marker) >= fence_len:
                in_fence = False
            continue

        # Always forbid em/en dashes even inside non-code lines; skip fenced code blocks
        if in_fence:
            continue

        for pattern, label in EM_EN_DASH_PATTERNS:
            if pattern.search(raw_line):
                violations.append(f"{rel}:{lineno}: contains forbidden {label}")

        if TABLE_SEP_RE.match(raw_line) or HR_RE.match(raw_line):
            continue

        prose = strip_markdown_non_prose(raw_line)

        if PROSE_DOUBLE_HYPHEN_RE.search(prose):
            violations.append(f"{rel}:{lineno}: contains double hyphen ('--') in prose")

        for match in BANNED_BUZZWORD_RE.finditer(prose):
            violations.append(
                f"{rel}:{lineno}: contains banned buzzword '{match.group(0)}'"
            )

        for pattern, label in STRUCTURAL_CLICHE_PATTERNS:
            if pattern.search(prose):
                violations.append(f"{rel}:{lineno}: contains {label}")

    return violations


def iter_svg_text_nodes(svg_path: pathlib.Path) -> Iterable[tuple[str, str]]:
    tree = ET.parse(svg_path)
    root = tree.getroot()
    for elem in root.iter():
        tag = elem.tag.split("}", 1)[-1]
        if tag in {"title", "desc", "text", "tspan"}:
            text = "".join(elem.itertext()).strip()
            if text:
                yield tag, text


def check_svg_file(path: pathlib.Path) -> list[str]:
    violations: list[str] = []
    rel = path.relative_to(REPO_ROOT).as_posix()
    raw = path.read_text(encoding="utf-8")

    for pattern, label in EM_EN_DASH_PATTERNS:
        if pattern.search(raw):
            violations.append(f"{rel}: contains forbidden {label}")

    try:
        for tag, text in iter_svg_text_nodes(path):
            if PROSE_DOUBLE_HYPHEN_RE.search(text):
                violations.append(
                    f"{rel} (<{tag}>): contains double hyphen ('--') in label '{text}'"
                )
            for match in BANNED_BUZZWORD_RE.finditer(text):
                violations.append(
                    f"{rel} (<{tag}>): contains banned buzzword '{match.group(0)}'"
                )
            for pattern, label in STRUCTURAL_CLICHE_PATTERNS:
                if pattern.search(text):
                    violations.append(f"{rel} (<{tag}>): contains {label}")
    except ET.ParseError as exc:
        violations.append(f"{rel}: invalid XML/SVG ({exc})")

    return violations


def main() -> int:
    violations: list[str] = []

    for md_path in MARKDOWN_TARGETS:
        violations.extend(check_markdown_file(md_path))

    if SVG_GLOB_DIR.exists():
        for svg_path in sorted(SVG_GLOB_DIR.glob("*.svg")):
            violations.extend(check_svg_file(svg_path))

    if violations:
        print("Documentation prose check failed:")
        for item in violations:
            print(f"  - {item}")
        return 1

    svg_count = len(list(SVG_GLOB_DIR.glob("*.svg"))) if SVG_GLOB_DIR.exists() else 0
    print(
        f"Documentation prose check passed ({len(MARKDOWN_TARGETS)} Markdown files, {svg_count} SVGs)."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
