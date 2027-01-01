import json
import re
import runpy
import shutil
import tempfile
import unittest
from pathlib import Path

from build_dashboard import build as publish, page_summary
from test_inline_report import unpack


build = runpy.run_path(str(Path(__file__).with_name("build-history.py")))["main"]


def row(parallel):
    stats = {"median_x100": 0, "p95_x100": 123, "bootMediansX100": [0, 1, 2]}
    return {
        "id": "scale/base_ecall", "unit": "op", "parallel": parallel, "group": "scale",
        "status": "PASS", "metrics": {
            name: stats.copy() for name in ("cycles", "ns", "instret", "ticks")
        },
        "pairedMetrics": {"cycles": {"medianDelta": 0, "q1Delta": -0.2, "q3Delta": 0.4}},
    }


def report(day):
    return {
        "machine": "k1-board", "runDate": day, "schemaVersion": 1,
        "benchmarks": [row(1), row(4)], "openSbi": {"benchmarks": [row(4)], "commit": "abc"},
        "sampling": {"boots": 10, "runs": {"rustsbi": {"summary": {"quarantine_warnings": 1}}}},
    }


class DashboardTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.archive = self.root / "reports"
        self.archive.mkdir()

    def generate(self, latest):
        raw = self.root / "latest.json"
        raw.write_bytes(json.dumps(latest).encode())
        output = self.root / "summary.json"
        build(raw, self.archive, output)
        self.assertEqual(json.loads(raw.read_bytes()), latest)
        self.assertFalse((self.root / "history.json").exists())
        return json.loads(output.read_bytes())

    def test_summary_preserves_comparisons_without_samples(self):
        latest = report("2026-12-25")
        latest["previousDay"] = report("2026-12-24")
        latest["comparisonBaseline"] = {"rustsbiCommit": "def", "benchmarks": [row(1)]}
        view = self.generate(latest)
        self.assertNotIn("bootMediansX100", json.dumps(view))
        self.assertEqual(view["sampling"], latest["sampling"])
        self.assertEqual(view["benchmarks"][0]["pairedMetrics"], row(1)["pairedMetrics"])
        for data in (view, view["previousDay"], view["comparisonBaseline"], view["openSbi"]):
            metrics = data["benchmarks"][0]["metrics"]
            self.assertEqual(set(metrics), {"cycles", "instret", "ns"})
            self.assertEqual(metrics["cycles"], {"median_x100": 0, "p95_x100": 123})

    def test_changes_use_matching_hart_count_and_positive_reference(self):
        latest = report("2026-12-25")
        latest["previousDay"] = report("2026-12-24")
        latest["benchmarks"][1]["metrics"]["cycles"]["median_x100"] = 75
        latest["openSbi"]["benchmarks"][0]["metrics"]["cycles"]["median_x100"] = 100
        latest["previousDay"]["benchmarks"][1]["metrics"]["cycles"]["median_x100"] = 50
        latest["previousDay"]["benchmarks"][0]["metrics"]["cycles"]["median_x100"] = 10
        single, multi = self.generate(latest)["benchmarks"]
        self.assertEqual(multi["metrics"]["cycles"]["openSbiDelta"], -0.25)
        self.assertEqual(multi["metrics"]["cycles"]["previousDelta"], 0.5)
        self.assertEqual(multi["pairedMetrics"]["cycles"]["medianDelta"], 0)
        self.assertNotIn("previousDelta", multi["metrics"]["ns"])
        self.assertNotIn("openSbiDelta", single["metrics"]["cycles"])
        self.assertEqual(single["metrics"]["cycles"]["previousDelta"], -1)

    def test_per_benchmark_window_and_missing_measurements(self):
        latest = report("2026-12-25")
        for day in ("2026-12-11", "2026-12-12", "2026-12-24"):
            (self.archive / f"{day}.json").write_bytes(json.dumps(report(day)).encode())
        latest["previousDay"] = report("2026-12-24")
        latest["previousDay"]["benchmarks"] = [row(1)]
        view = self.generate(latest)
        for entry in view["benchmarks"]:
            path = self.root / "trends" / (entry["trend"] + ".json")
            trend = json.loads(path.read_bytes())
            parallel = entry["parallel"]
            self.assertEqual(trend["benchmark"], [entry["id"], "op", parallel])
            self.assertEqual(trend["latestDay"], latest["runDate"])
            first, last = trend["reports"]
            self.assertEqual([first["runDate"], last["runDate"]], ["2026-12-12", "2026-12-24"])
            self.assertEqual([b["parallel"] for b in first["benchmarks"]], [parallel])
            self.assertEqual(bool(last["benchmarks"]), parallel == 1)
            self.assertEqual(bool(last["openSbi"]["benchmarks"]), parallel == 4)

    def test_first_report_without_opensbi_or_history(self):
        latest = report("2026-12-25")
        del latest["openSbi"]
        view = self.generate(latest)
        self.assertNotIn("openSbi", view)
        self.assertNotIn("trend", view["benchmarks"][0])

    def test_only_the_initial_trend_is_embedded(self):
        latest = report("2026-12-25")
        latest["previousDay"] = report("2026-12-24")
        entry = row(1)
        entry.update(id="base/get_spec_version", note="</script><b>&\u2028\u2029")
        latest["benchmarks"].append(entry)
        expected = self.generate(latest)
        encoded = page_summary(self.root, "k1-board")
        self.assertFalse(any(ch in encoded for ch in "<>&\u2028\u2029"))
        embedded = unpack(json.loads(encoded))
        trend = embedded.pop("defaultTrend")
        self.assertEqual(embedded, expected)
        self.assertEqual(trend["benchmark"], ["base/get_spec_version", "op", 1])
        self.assertEqual(len(trend["reports"]), 1)
        self.assertNotIn("defaultTrend", json.loads((self.root / "summary.json").read_bytes()))

    def test_self_contained_pages_match_platform_links(self):
        source = Path(__file__).resolve().parents[2] / "dist"
        root = self.root / "dist"
        root.mkdir()
        for name in ("index.html", "style.css", "rustsbi-logo.png"):
            shutil.copyfile(source / name, root / name)
        template = (root / "index.html").read_text(encoding="utf-8")
        links = re.findall(r'href="\?machine=([^"]+)" id="([^"]+)"', template)
        self.assertGreater(len(links), 2)
        for platform, machine in links:
            directory = root / {"virt": ".", "k3-pico-itx": "k3"}.get(machine, machine)
            directory.mkdir(exist_ok=True)
            latest = dict(report("2026-12-25"), machine=machine)
            (directory / "summary.json").write_bytes(json.dumps(latest).encode())
        output = self.root / "site"
        publish(root, output, "console.log(123)")
        self.assertEqual((root / "index.html").read_text(encoding="utf-8"), template)
        for platform, machine in links:
            name = f"sbi/{platform}.html"
            page = (output / name).read_text(encoding="utf-8")
            self.assertIn('<script type="module">console.log(123)</script>', page)
            self.assertNotIn('<link rel="stylesheet"', page)
            self.assertNotIn("modulepreload", page)
            self.assertNotIn("./rustsbi-logo.png", page)
            self.assertEqual(page.count("data:image/png;base64,"), 1)
            self.assertNotIn('href="?machine=', page)
            self.assertIn('href="/sbi/k3-board.html" data-platform="k3-board"', page)
            self.assertIn('href="/sbi/virt.html" data-platform="virt"', page)
            start = f'id="dashboard-summary" data-platform="{platform}">'
            embedded = unpack(json.loads(page.split(start)[1].split("</script>")[0]))
            self.assertEqual(embedded["machine"], machine)
            self.assertNotIn("defaultTrend", embedded)
        for home in ("index.html", "sbi/index.html"):
            self.assertEqual((output / home).read_bytes(), (output / "sbi/k3-board.html").read_bytes())

    def test_reject_mismatched_page_data(self):
        latest = report("2026-12-25")
        latest["previousDay"] = report("2026-12-24")
        view = self.generate(latest)
        with self.assertRaises(ValueError):
            page_summary(self.root, "virt")
        path = self.root / "trends" / (view["benchmarks"][0]["trend"] + ".json")
        trend = json.loads(path.read_bytes())
        trend["latestDay"] = "2026-12-24"
        path.write_bytes(json.dumps(trend).encode())
        with self.assertRaises(ValueError):
            page_summary(self.root, "k1-board")


if __name__ == "__main__":
    unittest.main()
