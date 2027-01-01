"""Check that boot navigation targets the right files on both hosts."""

import json
from pathlib import Path
import re
from tempfile import TemporaryDirectory
import unittest

from boot_routes import write_pages


class BootRoutesTest(unittest.TestCase):
    def test_repackage_github_pages_for_esa(self):
        with TemporaryDirectory() as tmp:
            directory = Path(tmp)
            index = directory / "index.html"
            source = Path(__file__).resolve().parents[2] / "dist/boot/index.html"
            index.write_bytes(source.read_bytes())
            for clean in (False, True):
                write_pages(directory, clean_urls=clean)
                page = index.read_bytes()
                links = json.loads(re.search(rb"data-boot-pages='([^']+)'", page)[1])
                suffix = "" if clean else ".html"
                for machine, slug in (("virt", "virt"), ("k1", "k1-board"), ("k3", "k3-board"),
                                      ("f101-rv32", "f101-rv32-board")):
                    self.assertEqual(links[machine], slug + suffix)
                for link in links.values():
                    path = directory / (link + ".html" if clean else link)
                    self.assertEqual(path.read_bytes(), page)


if __name__ == "__main__":
    unittest.main()
