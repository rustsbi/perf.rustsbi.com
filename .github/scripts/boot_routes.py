"""Publish the shared boot dashboard at each supported platform's URL."""

import json
import re

from boot_report import PLATFORMS


def write_pages(directory, *, clean_urls):
    index = directory / "index.html"
    slugs = {machine: machine if machine == "virt" else machine + "-board" for machine in PLATFORMS}
    links = {machine: slug if clean_urls else slug + ".html" for machine, slug in slugs.items()}
    # ESA reuses the GitHub build after shortening the history window.
    page = re.sub(rb"data-boot-pages='[^']*'",
                  b"data-boot-pages='" + json.dumps(links, separators=(",", ":")).encode() + b"'",
                  index.read_bytes(), count=1)
    index.write_bytes(page)
    for slug in slugs.values():
        (directory / (slug + ".html")).write_bytes(page)
