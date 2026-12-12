# Adapted from rustsbi/rustsbi cnb-ci a4c7eaa, .cnb/export-mbench.py
"""Export a validated mbench serial capture for the RustSBI performance site."""

import argparse
import json
import tarfile
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path
from statistics import median, quantiles

METRICS = ("cycles", "instret", "ns", "ticks")
CONFIG_FIELDS = ("hart_count", "timebase_hz", "load_addr", "config")
STATISTICS = ("median_x100", "p95_x100", "iqr_x100", "is_noisy")


def benchmark(frame):
    item = {key: frame[key] for key in ("id", "group", "status", "unit", "parallel")}
    if frame.get("note"):
        item["note"] = frame["note"]
    if frame.get("skip_reason"):
        item["skipReason"] = frame["skip_reason"]
    item["metrics"] = {
        metric: {key: frame[metric][key] for key in STATISTICS if key in frame[metric]}
        for metric in METRICS
        if isinstance(frame.get(metric), dict)
    }
    return item


def read_capture(path):
    meta = summary = opensbi_version = None
    benchmarks = []
    with path.open(encoding="utf-8", errors="replace") as capture:
        for line in capture:
            if line.strip().startswith("OpenSBI v"):
                opensbi_version = line.strip()
            kind, _, payload = line.partition(" ")
            if kind == "@@MBENCH:META":
                meta = json.loads(payload)
            elif kind == "@@MBENCH:BENCH":
                benchmarks.append(benchmark(json.loads(payload)))
            elif kind == "@@MBENCH:END":
                summary = json.loads(payload)

    if (
        not meta
        or not summary
        or not benchmarks
        or summary["benches_total"] != len(benchmarks)
        or summary["benches_failed"] != 0
    ):
        raise ValueError(f"{path}: mbench capture is incomplete or contains a failed benchmark")
    return meta, summary, benchmarks, opensbi_version


def key(item):
    return item["id"], item["unit"], item["parallel"]


def collect(path, name, boots):
    series = [read_capture(path / f"{name}-{number:02}.log") for number in range(1, boots + 1)]
    runs = []
    for meta, _, items, _ in series:
        indexed = {key(item): item for item in items}
        if len(indexed) != len(items):
            raise ValueError(f"{name}: duplicate benchmark keys")
        if runs and indexed.keys() != runs[0].keys():
            raise ValueError(f"{name}: benchmark keys changed between boots")
        if any(meta[field] != series[0][0][field] for field in CONFIG_FIELDS):
            raise ValueError(f"{name}: benchmark configuration changed between boots")
        runs.append(indexed)
    return series[0][0], runs, series[0][3]


def aggregate(items):
    item = {field: items[0][field] for field in ("id", "group", "unit", "parallel", "status")}
    status_counts = Counter(sample["status"] for sample in items)
    item["metrics"] = {}
    if len(status_counts) != 1:
        item["status"] = "MIXED"
        item["bootStatuses"] = dict(status_counts)
        return item
    for field in ("note", "skipReason"):
        if field in items[0]:
            item[field] = items[0][field]
    for metric in METRICS:
        stats = [sample["metrics"].get(metric, {}) for sample in items]
        if not all("median_x100" in point and "p95_x100" in point for point in stats):
            continue
        values = [point["median_x100"] for point in stats]
        q1, _, q3 = quantiles(values, n=4, method="inclusive")
        middle = median(values)
        item["metrics"][metric] = {
            "median_x100": round(middle),
            "p95_x100": round(median(point["p95_x100"] for point in stats)),
            "iqr_x100": round(q3 - q1),
            "is_noisy": q3 - q1 > middle / 20,
            "bootMediansX100": values,
        }
    return item


def paired_metrics(current, baseline):
    if current["status"] != baseline["status"]:
        return {}
    result = {}
    for metric in current["metrics"].keys() & baseline["metrics"].keys():
        a = current["metrics"][metric]["bootMediansX100"]
        b = baseline["metrics"][metric]["bootMediansX100"]
        if not all(b):
            continue
        ratios = [after / before - 1 for after, before in zip(a, b, strict=True)]
        q1, _, q3 = quantiles(ratios, n=4, method="inclusive")
        result[metric] = {"medianDelta": median(ratios), "q1Delta": q1, "q3Delta": q3}
    return result


def report(args):
    sampling = json.loads((args.capture / "manifest.json").read_text(encoding="utf-8"))
    boots = sampling["boots"]
    if type(boots) is not int or boots < 2:
        raise ValueError("at least two paired boots are required")
    meta, current, _ = collect(args.capture, "current", boots)
    baseline_meta, baseline, _ = collect(args.capture, "baseline", boots)
    opensbi_meta, opensbi, opensbi_version = collect(args.capture, "opensbi", boots)
    if (
        meta["hart_count"] != 8
        or not opensbi_version
        or opensbi_meta["impl_id"] != 1
        or any(other[field] != meta[field]
               for other in (baseline_meta, opensbi_meta) for field in CONFIG_FIELDS)
    ):
        raise ValueError("firmwares did not use the same benchmark configuration")

    if any(meta["config"].get(name) for name in ("filter", "resume_after")):
        raise ValueError("the daily report must include the full benchmark suite")
    if current[0].keys() != baseline[0].keys() or current[0].keys() != opensbi[0].keys():
        raise ValueError("firmwares did not report the same benchmark cases")

    benchmarks = [aggregate([run[id] for run in current]) for id in current[0]]
    baseline_benchmarks = [aggregate([run[id] for run in baseline]) for id in baseline[0]]
    baseline_by_key = {key(item): item for item in baseline_benchmarks}
    for item in benchmarks:
        old = baseline_by_key.get(key(item))
        if old is not None:
            item["pairedMetrics"] = paired_metrics(item, old)

    if "sse" in meta["extensions"]:
        sse_results = {item["id"]: item["status"] for item in benchmarks if item["group"] == "sse"}
        expected = ("sse/read_attrs", "sse/write_attrs", "sse/inject.roundtrip")
        skipped = [case for case in expected if sse_results.get(case) != "PASS"]
        if skipped:
            raise ValueError("SSE was advertised but did not pass: " + ", ".join(skipped))

    counts = Counter(item["status"] for item in benchmarks)
    skipped = len(benchmarks) - counts["PASS"] - counts["HW_NATIVE"] - counts["DELEGATED_TO_S"]
    return {
        "schemaVersion": 1,
        "finishedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "buildUrl": args.build_url,
        "rustsbiCommit": args.rustsbi_commit,
        "mbenchCommit": args.mbench_commit,
        "qemuCommit": args.qemu_commit,
        "qemuVersion": args.qemu_version,
        "machine": "k3-pico-itx",
        "bootMode": "dynamic",
        "hartCount": meta["hart_count"],
        "profile": meta["config"]["profile"],
        "sampling": sampling,
        "summary": {
            "total": len(benchmarks),
            "passed": counts["PASS"],
            "native": counts["HW_NATIVE"],
            "delegated": counts["DELEGATED_TO_S"],
            "skipped": skipped,
        },
        "benchmarks": benchmarks,
        "comparisonBaseline": {"rustsbiCommit": args.baseline_commit, "benchmarks": baseline_benchmarks},
        "openSbi": {
            "version": opensbi_version,
            "commit": args.opensbi_commit,
            "benchmarks": [aggregate([run[id] for run in opensbi]) for id in opensbi[0]],
        },
    }


def write_report(output, data, capture):
    shanghai = timezone(timedelta(hours=8))
    day = datetime.fromisoformat(data["finishedAt"]).astimezone(shanghai).date()
    archive = output.parent / "reports"
    archive.mkdir(exist_ok=True)
    data["runDate"] = day.isoformat()

    capture_path = Path("raw") / f"{day}.tar.gz"
    raw = output.parent / capture_path
    raw.parent.mkdir(exist_ok=True)
    with tarfile.open(raw, "w:gz") as bundle:
        bundle.add(capture / "manifest.json", arcname="manifest.json")
        for log in sorted(capture.glob("*.log")):
            bundle.add(log, arcname=log.name)
    data["sampling"]["captureArchive"] = capture_path.as_posix()

    yesterday = archive / f"{day - timedelta(days=1)}.json"
    if yesterday.is_file():
        previous = json.loads(yesterday.read_text(encoding="utf-8"))
    else:
        previous = None

    def write(path, report):
        path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")

    write(archive / f"{day}.json", data)
    write(output, {**data, "previousDay": previous})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("capture", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--baseline-commit", required=True)
    parser.add_argument("--opensbi-commit", required=True)
    parser.add_argument("--build-url", required=True)
    parser.add_argument("--rustsbi-commit", required=True)
    parser.add_argument("--mbench-commit", required=True)
    parser.add_argument("--qemu-commit", required=True)
    parser.add_argument("--qemu-version", required=True)
    args = parser.parse_args()
    write_report(args.output, report(args), args.capture)


if __name__ == "__main__":
    main()
