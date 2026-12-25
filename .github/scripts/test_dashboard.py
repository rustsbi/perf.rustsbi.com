import json
import runpy
import tempfile
import unittest
from pathlib import Path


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


if __name__ == "__main__":
    unittest.main()
