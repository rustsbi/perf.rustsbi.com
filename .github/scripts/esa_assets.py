"""Build an independent ESA Pages tree from the generated GitHub Pages site."""

import argparse
from datetime import date, timedelta
import hashlib
import json
from pathlib import Path
import re
import shutil

import boot_routes
import boot_summary
from build_dashboard import DEFAULT, page_name


def copy_dashboard(source, dest, machine):
    summary = json.loads((source / "summary.json").read_bytes())
    if summary["machine"] != machine:
        raise ValueError(f"wrong summary for {machine}")
    day = date.fromisoformat(summary["runDate"])
    dest.mkdir(exist_ok=True)
    for name in ("summary.json", "latest.json"):
        shutil.copyfile(source / name, dest / name)

    # The UI links to CNB unless the capture was published directly by CI1.
    capture = summary.get("sampling", {}).get("captureArchive")
    if machine.endswith("-board") and not summary.get("buildUrl") and capture == f"raw/{day}.tar.gz":
        (dest / "raw").mkdir()
        shutil.copyfile(source / capture, dest / capture)

    for row in summary["benchmarks"]:
        if not (digest := row.get("trend")):
            continue
        if not re.fullmatch("[0-9a-f]{16}", digest):
            raise ValueError(f"invalid trend filename for {machine}")
        path = Path("trends") / f"{digest}.json"
        content = (source / path).read_bytes()
        trend = json.loads(content)
        if (hashlib.sha256(content).hexdigest()[:16] != digest
                or trend["latestDay"] != summary["runDate"]
                or trend["benchmark"] != [row.get(k) for k in ("id", "unit", "parallel")]
                or any(not 1 <= (day - date.fromisoformat(run["runDate"])).days <= 13
                       for run in trend["reports"])):
            raise ValueError(f"invalid trend for {machine}: {digest}")
        (dest / "trends").mkdir(exist_ok=True)
        (dest / path).write_bytes(content)


def build_boot(source, dest):
    data = json.loads((source / "data.json").read_bytes())
    # CNB dates are Beijing calendar dates. A gap must not extend this window.
    start = (date.fromisoformat(data["date"]) - timedelta(days=13)).isoformat()
    for test in data["tests"].values():
        for machine, entry in test["results"].items():
            if entry["status"] == "missing":
                continue
            if entry["date"] < start:
                test["results"][machine] = {"status": "missing"}
                continue
            entry["history"] = [record for record in entry["history"] if record["date"] >= start]
            if "yesterday" in entry and entry["yesterday"]["date"] < start:
                del entry["yesterday"]

    # Reuse the bundled CSS and JS, replacing the summary and all hashed detail links.
    page = (source / "index.html").read_bytes()
    old = boot_summary.embed(boot_summary.PLACEHOLDER, (source / "summary.json").read_bytes())
    if page.count(old) != 1:
        raise ValueError("boot page does not match boot/summary.json")
    dest.mkdir()
    html = dest / "index.html"
    html.write_bytes(page.replace(old, boot_summary.PLACEHOLDER))
    raw = dest / "data.json"
    raw.write_bytes(boot_summary.encode(data))
    boot_summary.build(raw, dest / "summary.json", html=html)
    boot_routes.write_pages(dest, clean_urls=True)


def build(source, output):
    if output.resolve().is_relative_to(source.resolve()):
        raise ValueError("ESA output must be outside the source site")
    output.mkdir(parents=True)
    # Publish only reachable assets. Keep deployment.json on the GitHub origin.
    index = (source / "index.html").read_text(encoding="utf-8")
    links = re.findall(r'data-platform="([a-z0-9-]+)" id="([a-z0-9-]+)"( data-pending="true")?', index)
    if not links:
        raise ValueError("missing dashboard links")
    (output / "sbi").mkdir()
    for platform, machine, pending in links:
        page = page_name(platform)
        # ESA redirects /name.html to /name. Keep the file and link to its final URL.
        content = (source / page).read_bytes()
        content = re.sub(rb'href="/sbi/([a-z0-9-]+)\.html" data-platform=',
                         rb'href="/sbi/\1" data-platform=', content)
        (output / page).write_bytes(content)
        if not pending:
            directory = {"virt": ".", "k3-pico-itx": "k3"}.get(machine, machine)
            copy_dashboard(source / directory, output / directory, machine)
    for home in ("index.html", "sbi/index.html"):
        shutil.copyfile(output / page_name(DEFAULT), output / home)
    build_boot(source / "boot", output / "boot")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    build(args.source, args.output)
