"""Offline checks for the read-only Pages to ESA packaging step."""

import hashlib
import json
from pathlib import Path
import shutil
from tempfile import TemporaryDirectory
import unittest

import boot_summary
import build_dashboard
from esa_assets import build, build_boot, copy_dashboard
from test_boot_report import DAY, entry, example
from test_dashboard import build as history, report


class AssetsTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.site = self.root / "site"
        self.esa = self.root / "esa"

    def boot_site(self, data):
        folder = self.site / "boot"
        folder.mkdir(parents=True)
        raw = folder / "data.json"
        raw.write_bytes(boot_summary.encode(data))
        html = folder / "index.html"
        html.write_bytes(b"<style>body{}</style>" + boot_summary.PLACEHOLDER)
        boot_summary.build(raw, folder / "summary.json", html=html)
        return folder

    def test_boot_rewrites_dates_hashes_and_inline_summary_in_copy_only(self):
        data = example()
        rows = data["tests"]["sbi-linux"]["results"]["virt"]["history"]
        rows[:0] = [dict(rows[0], date=d) for d in ("2026-12-16", "2026-12-17")]
        stale = entry("uboot", "k3", "2026-12-16", "2026-12-16T12:00:00+08:00")
        data["tests"]["uboot-linux"]["results"]["k3"] = dict(stale, status="stale")
        data["failures"] = ["k3-uboot"]
        source = self.boot_site(data)
        original = {path: path.read_bytes() for path in source.rglob("*") if path.is_file()}
        build_boot(source, self.esa)
        self.assertTrue(all(path.read_bytes() == contents for path, contents in original.items()))
        raw = json.loads((self.esa / "data.json").read_bytes())
        current = raw["tests"]["sbi-linux"]["results"]["virt"]
        self.assertEqual(current["history"], rows[1:])
        self.assertEqual(raw["tests"]["uboot-linux"]["results"]["k3"], {"status": "missing"})
        summary = (self.esa / "summary.json").read_bytes()
        inline = boot_summary.embed(boot_summary.PLACEHOLDER, summary)
        self.assertEqual((self.esa / "index.html").read_bytes(), b"<style>body{}</style>" + inline)
        details = set()
        for test, route in json.loads(summary)["tests"].items():
            for machine, row in route["results"].items():
                if row["status"] == "missing":
                    self.assertNotIn("detail", row)
                    continue
                path = self.esa / row["detail"]
                details.add(path)
                content = path.read_bytes()
                self.assertEqual(json.loads(content), raw["tests"][test]["results"][machine])
                self.assertEqual(path.name, f"{machine}-{hashlib.sha256(content).hexdigest()[:16]}.json")
        self.assertEqual(set((self.esa / "details").rglob("*.json")), details)

    def test_only_referenced_trends_and_local_downloads_are_published(self):
        root = self.root / "src"
        root.mkdir()
        dist = Path(__file__).resolve().parents[2] / "dist"
        for name in ("style.css", "index.html", "rustsbi-logo.png"):
            shutil.copyfile(dist / name, root / name)
        pages = build_dashboard.LINK.findall((root / "index.html").read_text(encoding="utf-8"))
        for platform, machine in pages:
            directory = root / {"virt": ".", "k3-pico-itx": "k3"}.get(machine, machine)
            directory.mkdir(exist_ok=True)
            latest = dict(report(DAY), machine=machine, buildUrl="https://cnb.cool/")
            if machine == "k1-board":
                latest["buildUrl"] = None
                latest["sampling"]["captureArchive"] = f"raw/{DAY}.tar.gz"
                latest["previousDay"] = report("2026-12-29")
            raw = directory / "latest.json"
            raw.write_bytes(boot_summary.encode(latest))
            history(raw, directory / "reports", directory / "summary.json")
        build_dashboard.build(root, self.site, "console.log(1)")
        self.boot_site(example())
        board = self.site / "k1-board"
        (board / "raw").mkdir()
        for day in (DAY, "2026-12-16"):
            (board / "raw" / f"{day}.tar.gz").write_bytes(b"archive")
        (board / "trends/unused.json").write_bytes(b"unused")
        (self.site / "deployment.json").write_text("{}", encoding="utf-8")
        build(self.site, self.esa)
        self.assertFalse((self.esa / "deployment.json").exists())
        self.assertEqual([p.name for p in self.esa.glob("*.html")], ["index.html"])
        self.assertEqual(len(list((self.esa / "sbi").glob("*.html"))), len(pages) + 1)
        for home in ("index.html", "sbi/index.html"):
            self.assertEqual((self.esa / home).read_bytes(), (self.esa / "sbi/k3-board.html").read_bytes())
        for page in (self.esa / "sbi").glob("*.html"):
            content = page.read_bytes()
            for platform, _ in pages:
                self.assertIn(f'href="/sbi/{platform}" data-platform="{platform}"'.encode(), content)
            self.assertIn(b'href="/sbi/k1-board.html"', (self.site / "sbi" / page.name).read_bytes())
        self.assertEqual(len(list(self.esa.rglob("latest.json"))), len(pages))
        self.assertEqual([p.name for p in self.esa.rglob("*.tar.gz")], [f"{DAY}.tar.gz"])
        self.assertEqual(len(list(self.esa.rglob("trends/*.json"))), 2)
        for path in (self.esa / "k1-board").rglob("*"):
            if path.is_file():
                self.assertEqual(path.read_bytes(), (self.site / path.relative_to(self.esa)).read_bytes())
        with self.assertRaises(FileExistsError):
            build(self.site, self.esa)
        with self.assertRaises(ValueError):
            build(self.site, self.site / "nested")
        next((board / "trends").glob("????????????????.json")).write_bytes(b"{}")
        with self.assertRaises(ValueError):
            copy_dashboard(board, self.root / "invalid", "k1-board")


if __name__ == "__main__":
    unittest.main()
