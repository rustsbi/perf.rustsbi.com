import json
import sys
from datetime import date, timedelta
from pathlib import Path


def valid_snapshot(report, expected_day):
    return (
        isinstance(report, dict)
        and report.get("schemaVersion") == 1
        and report.get("runDate") == expected_day
        and isinstance(report.get("benchmarks"), list)
    )


def project_benchmarks(entries):
    projected = []
    for entry in entries:
        point = {key: entry[key] for key in ("id", "unit", "parallel") if key in entry}
        if "metrics" in entry:
            point["metrics"] = {
                name: {key: value for key, value in stats.items() if key != "bootMediansX100"}
                for name, stats in entry["metrics"].items()
            }
        projected.append(point)
    return projected


def project(report):
    fields = (
        "runDate", "rustsbiCommit", "mbenchCommit", "qemuCommit", "qemuVersion",
        "machine", "bootMode", "hartCount", "profile", "sampling",
    )
    snapshot = {key: report[key] for key in fields if key in report}
    snapshot["benchmarks"] = project_benchmarks(report["benchmarks"])
    if opensbi := report.get("openSbi"):
        snapshot["openSbi"] = {
            "commit": opensbi.get("commit"),
            "benchmarks": project_benchmarks(opensbi.get("benchmarks", [])),
        }
    return snapshot


def main(latest_path, archive_path, output_path):
    latest = json.loads(Path(latest_path).read_text(encoding="utf-8"))
    latest_day = date.fromisoformat(latest["runDate"])
    archive = Path(archive_path)
    snapshots = {}
    for offset in range(13, -1, -1):
        day = (latest_day - timedelta(days=offset)).isoformat()
        path = archive / f"{day}.json"
        if path.is_file():
            snapshot = json.loads(path.read_text(encoding="utf-8"))
            if valid_snapshot(snapshot, day):
                snapshots[day] = project(snapshot)

    # Prefer the latest report and its embedded comparison on matching dates.
    previous_day = (latest_day - timedelta(days=1)).isoformat()
    if valid_snapshot(latest.get("previousDay"), previous_day):
        snapshots[previous_day] = project(latest["previousDay"])
    snapshots[latest_day.isoformat()] = project(latest)
    history = {"latestDay": latest_day.isoformat(), "reports": [snapshots[day] for day in sorted(snapshots)]}
    Path(output_path).write_text(json.dumps(history, separators=(",", ":")), encoding="utf-8")


if __name__ == "__main__":
    main(*sys.argv[1:])
