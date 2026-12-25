"""Build one dashboard summary per platform and one trend per selectable benchmark."""

import hashlib
import json
import sys
from datetime import date, timedelta
from pathlib import Path


CONFIG = ("machine", "bootMode", "hartCount", "profile", "mbenchCommit", "qemuCommit", "qemuVersion")
IDENTITY = ("id", "unit", "parallel")
METRICS = ("cycles", "instret", "ns")


def pick(source, fields):
    return {field: source[field] for field in fields if field in source}


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()


def key(entry):
    return tuple(entry.get(field) for field in IDENTITY)


def benchmark(entry, *, current=False):
    row = pick(entry, (*IDENTITY, "group", "status"))
    if current:
        row.update(pick(entry, ("note", "skipReason")))
        if entry.get("pairedMetrics"):
            row["pairedMetrics"] = {
                metric: pick(stats, ("medianDelta", "q1Delta", "q3Delta"))
                for metric, stats in entry["pairedMetrics"].items() if metric in METRICS
            }
    if entry.get("metrics"):
        row["metrics"] = {
            metric: pick(stats, ("median_x100", "p95_x100"))
            for metric, stats in entry["metrics"].items() if metric in METRICS
        }
    return row


def configuration(report):
    run = pick(report, (*CONFIG, "runDate", "revisionDate", "rustsbiCommit"))
    if report.get("sampling"):
        run["sampling"] = pick(report["sampling"], ("boots",))
    return run


def add_changes(rows, reference, field):
    # Keep the unrounded ratio for sorting, matching the paired CNB measurements.
    baselines = {key(row): row.get("metrics", {}) for row in reference.get("benchmarks", [])}
    for row in rows:
        baseline = baselines.get(key(row), {})
        for metric, stats in row.get("metrics", {}).items():
            current = stats.get("median_x100")
            previous = baseline.get(metric, {}).get("median_x100")
            if current is not None and previous is not None and previous > 0:
                stats[field] = current / previous - 1


def summary(report):
    result = configuration(report)
    result.update(pick(report, ("schemaVersion", "finishedAt", "buildUrl", "source", "summary")))
    result["benchmarks"] = [benchmark(entry, current=True) for entry in report["benchmarks"]]
    if sampling := report.get("sampling"):
        result["sampling"].update(pick(sampling, ("captureArchive",)))
        if report["machine"] == "k1-board":
            result["sampling"]["runs"] = {
                name: {"summary": pick(run.get("summary", {}), ("quarantine_warnings",))}
                for name, run in sampling.get("runs", {}).items()
            }
    if opensbi := report.get("openSbi"):
        result["openSbi"] = pick(opensbi, ("commit", "version", "summary"))
        result["openSbi"]["benchmarks"] = [benchmark(row) for row in opensbi.get("benchmarks", [])]
        add_changes(result["benchmarks"], result["openSbi"], "openSbiDelta")
    if baseline := report.get("comparisonBaseline"):
        result["comparisonBaseline"] = {
            "rustsbiCommit": baseline["rustsbiCommit"],
            "benchmarks": [benchmark(row) for row in baseline["benchmarks"]],
        }
    # Only the values and configuration shown in the previous-day comparison.
    for name in ("previousDay", "revisionBaseline"):
        if previous := report.get(name):
            result[name] = configuration(previous)
            result[name]["benchmarks"] = [benchmark(row) for row in previous["benchmarks"]]
            add_changes(result["benchmarks"], result[name], "previousDelta")
            break
    return result


def prior_days(latest, archive):
    latest_day = date.fromisoformat(latest["runDate"])
    previous = latest.get("previousDay") or {}
    for offset in range(13, 0, -1):
        day = (latest_day - timedelta(days=offset)).isoformat()
        path = archive / f"{day}.json"
        if previous.get("runDate") == day:
            run = previous
        elif path.is_file():
            run = json.loads(path.read_bytes())
        else:
            continue
        if (isinstance(run, dict) and run.get("schemaVersion") == 1
                and run.get("machine") == latest["machine"] and run.get("runDate") == day
                and isinstance(run.get("benchmarks"), list)):
            yield run


def series(days, entries):
    # Retain days without a measurement so that the chart still shows gaps.
    histories = {key(entry): [] for entry in entries}
    for run in days:
        opensbi = run.get("openSbi") or {}
        rust = {key(row): benchmark(row) for row in run["benchmarks"]}
        other = {key(row): benchmark(row) for row in opensbi.get("benchmarks", [])}
        config = configuration(run)
        for identity, history in histories.items():
            point = dict(config, benchmarks=[rust[identity]] if identity in rust else [])
            if opensbi:
                point["openSbi"] = {
                    "commit": opensbi.get("commit"),
                    "benchmarks": [other[identity]] if identity in other else [],
                }
            history.append(point)
    return histories


def main(latest_path, archive_path, output_path):
    latest = json.loads(Path(latest_path).read_bytes())
    view = summary(latest)
    output = Path(output_path)
    trends = output.parent / "trends"
    trends.mkdir(parents=True, exist_ok=True)
    histories = series(prior_days(latest, Path(archive_path)), view["benchmarks"])
    for entry in view["benchmarks"]:
        identity = key(entry)
        if history := histories[identity]:
            data = encode({"latestDay": latest["runDate"], "benchmark": identity, "reports": history})
            # A change to this series gets a fresh CDN URL, including same-day reruns.
            name = hashlib.sha256(data).hexdigest()[:16]
            (trends / f"{name}.json").write_bytes(data)
            entry["trend"] = name
    output.write_bytes(encode(view))


if __name__ == "__main__":
    if len(sys.argv) == 1:
        for path in Path("dist").rglob("latest.json"):
            main(path, path.parent / "reports", path.parent / "summary.json")
    else:
        main(*sys.argv[1:])
