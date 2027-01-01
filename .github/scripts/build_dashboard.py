"""Publish one self-contained SBI dashboard per platform from the CI summaries."""

import argparse
import base64
import json
import re
import shutil
from pathlib import Path

import boot_routes
from inline_report import pack


DEFAULT = "k3-board"
LINK = re.compile(r'href="\?machine=([a-z0-9-]+)" id="([a-z0-9-]+)"')
ESCAPES = str.maketrans({ch: f"\\u{ord(ch):04x}" for ch in "<>&\u2028\u2029"})


def page_name(platform):
    return f"sbi/{platform}.html"


def inline_assets(root, bundle):
    template = (root / "index.html").read_text(encoding="utf-8")
    css = (root / "style.css").read_text(encoding="utf-8")
    if "</style" in css.lower() or "</script" in bundle.lower():
        raise ValueError("unexpected closing tag in dashboard assets")
    logo = base64.b64encode((root / "rustsbi-logo.png").read_bytes()).decode("ascii")
    for tag, replacement in (
        ('<img src="./rustsbi-logo.png"', '<img'),
        ('<link rel="stylesheet" href="./style.css">', f"<style>{css}</style>"),
        ('<link rel="modulepreload" href="./metrics.js">', ""),
        ('<link rel="modulepreload" href="./charts.js">', ""),
        ('<script src="./app.js" type="module"></script>', f'<script type="module">{bundle}</script>'),
    ):
        if template.count(tag) != 1:
            raise ValueError(f"expected one {tag}")
        template = template.replace(tag, replacement)
    return template.replace('"./rustsbi-logo.png"', f'"data:image/png;base64,{logo}"')


def page_summary(directory, machine):
    report = json.loads((directory / "summary.json").read_bytes())
    if report["machine"] != machine:
        raise ValueError(f"wrong dashboard summary for {machine}")
    # Match the initial selection in charts.js. Other trends stay on demand.
    rows = report["benchmarks"]
    initial = next((row for row in rows if row["id"] == "base/get_spec_version"
                    and row["parallel"] == 1), rows[0])
    if name := initial.get("trend"):
        if not re.fullmatch("[0-9a-f]{16}", name):
            raise ValueError(f"invalid trend filename for {machine}")
        trend = json.loads((directory / "trends" / f"{name}.json").read_bytes())
        key = [initial.get(field) for field in ("id", "unit", "parallel")]
        if trend["benchmark"] != key or trend["latestDay"] != report["runDate"]:
            raise ValueError(f"wrong initial trend for {machine}")
        report["defaultTrend"] = trend
    # HTML parses raw script text before JSON.parse. Preserve arbitrary benchmark notes.
    return json.dumps(pack(report), ensure_ascii=False, allow_nan=False, separators=(",", ":")).translate(ESCAPES)


def build(root, output, bundle):
    template = inline_assets(root, bundle)
    platforms = LINK.findall(template)
    if (DEFAULT, DEFAULT) not in platforms or template.count("</body>") != 1:
        raise ValueError("missing default dashboard or invalid template")
    if len(set(p for p, _ in platforms)) != template.count('href="?machine='):
        raise ValueError("duplicate or unrecognized dashboard link")

    def link(match):
        platform, machine = match.groups()
        href = "/" + page_name(platform)
        return f'href="{href}" data-platform="{platform}" id="{machine}"'

    template = LINK.sub(link, template)
    shutil.copytree(root, output)
    (output / "sbi").mkdir()
    for platform, machine in platforms:
        directory = root / {"virt": ".", "k3-pico-itx": "k3"}.get(machine, machine)
        pending = f'id="{machine}" data-pending="true"' in template
        content = "" if pending else page_summary(directory, machine)
        data = (f'<script type="application/json" id="dashboard-summary" '
                f'data-platform="{platform}">{content}</script>')
        page = template.replace("</body>", data + "\n</body>")
        (output / page_name(platform)).write_text(page, encoding="utf-8")
    for home in ("index.html", "sbi/index.html"):
        shutil.copyfile(output / page_name(DEFAULT), output / home)
    if (output / "boot/summary.json").exists():
        boot_routes.write_pages(output / "boot", clean_urls=False)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("bundle", type=Path)
    args = parser.parse_args()
    build(args.root, args.output, args.bundle.read_text(encoding="utf-8"))
