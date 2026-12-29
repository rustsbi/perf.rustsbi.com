"""Check and install a system boot report without affecting mbench snapshots."""
import datetime as dt
import json
import math
from pathlib import Path
import re
import statistics
import sys

BEIJING = dt.timezone(dt.timedelta(hours=8))
CLOCK_SKEW = dt.timedelta(minutes=15)
ARCHIVE = 'https://cnb.cool/rustsbi/rustsbi/-/git/raw/perf-boot-results/serial'
JOBS = 'https://rustsbi-huabei-ci1.rustsbi.com:44301/v1/jobs'
STAGES = ('start', 'rest', 'smp', 'basic', 'drivers', 'exec')
DIGEST = re.compile('[0-9a-f]{64}')
COMMIT = re.compile('[0-9a-f]{40}')
NAME = re.compile('[a-z0-9]+(?:-[a-z0-9]+)*')


def require(ok):
    if not ok:
        raise ValueError('invalid system boot report')


def timestamp(record):
    finished = dt.datetime.fromisoformat(record['finishedAt'])
    require(finished.tzinfo and finished.astimezone(BEIJING).date().isoformat() == record['date'])
    return finished


def duration(value, expected=None):
    require(type(value) in (int, float) and 0 < value < 45000)
    if expected is not None:
        require(math.isclose(value, expected))


def check_sample(sample, hz):
    ticks = [sample['start'], sample['kernel'], *(sample['stages'][k] for k in STAGES), sample['end']]
    require(all(type(t) is int and 0 <= t < 2**32 for t in ticks) and ticks[0])
    # A 32-bit clock can wrap during a boot. Check order in integer ticks.
    lengths = [(b - a) % 2**32 for a, b in zip(ticks, ticks[1:])]
    total = (ticks[-1] - ticks[0]) % 2**32
    require(all(lengths) and sum(lengths) == total and total < hz * 45)
    phases = sample['phases']
    require(isinstance(phases, list) and len(phases) == len(lengths))
    for phase, length in zip(phases, lengths):
        duration(phase, length * 1000 / hz)
    duration(sample['preMs'], lengths[0] * 1000 / hz)
    duration(sample['osMs'], (total - lengths[0]) * 1000 / hz)
    duration(sample['ms'], total * 1000 / hz)
    return total * 1000 / hz


def check_log(sample, machine, component, date, index, jobs):
    digest = sample['serialSha256']
    require(DIGEST.fullmatch(digest))
    if machine == 'virt':
        require('job' not in sample)
        expected = f'{ARCHIVE}/{date}/virt-{component}-{index:02d}-{digest}.log.gz'
    else:
        job = sample['job']
        suffix = '(?:-uboot)?' if component == 'uboot' else ''
        require(job not in jobs and re.fullmatch(f'boot-{re.escape(machine)}{suffix}-[0-9a-f]{{16}}', job))
        jobs.add(job)
        expected = f'{JOBS}/{job}/serial.log'
    require(sample['serialUrl'] == expected)


def check_history(entry):
    history = entry['history']
    require(isinstance(history, list) and 1 <= len(history) <= 30)
    previous = ''
    for row in history:
        day = row['date']
        require(dt.date.fromisoformat(day).isoformat() == day and previous < day)
        require(DIGEST.fullmatch(row['profile']))
        require(type(row['runs']) is int and 3 <= row['runs'] <= 100)
        duration(row['median'])
        duration(row['p95'])
        require(row['median'] <= row['p95'])
        previous = day
    latest = history[-1]
    require(latest['date'] == entry['date'] and latest['profile'] == entry['profile'])
    require(latest['runs'] == len(entry['samples']))
    for key in ('median', 'p95'):
        duration(latest[key], entry['stats'][key])


def check_entry(entry, machine, item, finished, jobs):
    status = entry['status']
    require(status in ('ok', 'stale', 'missing'))
    if status == 'missing':
        require('samples' not in entry)
        return
    # A partial rerun can leave an earlier success from the same Beijing day.
    completed = timestamp(entry)
    require(completed == finished if status == 'ok' else completed <= finished)
    require(COMMIT.fullmatch(entry['rustsbi']))
    if item['system'] == 'linux':
        require(COMMIT.fullmatch(entry['linux']))
    if item['component'] == 'uboot':
        require(COMMIT.fullmatch(entry['uboot']))
    hashes = entry['sha256']
    require(isinstance(hashes, dict) and {'kernel', 'bios'} <= hashes.keys())
    require(all(DIGEST.fullmatch(value) for value in hashes.values()))
    if machine == 'virt':
        require(entry['mode'] == 'emulator' and isinstance(entry['qemu'], str) and entry['qemu'])
    else:
        require(entry['mode'] in ('power', 'reset'))
    samples, hz = entry['samples'], entry['hz']
    require(type(hz) is int and hz > 0 and isinstance(samples, list) and 3 <= len(samples) <= 100)
    totals = []
    for index, sample in enumerate(samples, 1):
        harts = sample['harts']
        require(type(harts) is int and harts > 0 and harts == samples[0]['harts'])
        totals.append(check_sample(sample, hz))
        check_log(sample, machine, item['component'], entry['date'], index, jobs)
    stats = entry['stats']
    for key, func in [('min', min), ('max', max), ('mean', statistics.fmean), ('median', statistics.median)]:
        duration(stats[key], func(totals))
    duration(stats['p95'], statistics.quantiles(totals, n=100, method='inclusive')[94])
    for key in ('preMs', 'osMs'):
        duration(stats[key], statistics.median(s[key] for s in samples))
    check_history(entry)


def verify(data, now=None):
    try:
        require(data['kind'] == 'boot' and type(data['schemaVersion']) is int and data['schemaVersion'] == 1)
        require({'sbi-linux', 'uboot-linux', 'edk2-linux'} <= data['tests'].keys())
        finished = timestamp(data)
        require(finished <= (now or dt.datetime.now(dt.timezone.utc)) + CLOCK_SKEW)
        jobs = set()
        for name, item in data['tests'].items():
            require(NAME.fullmatch(item['component']) and NAME.fullmatch(item['system']))
            require(name == item['component'] + '-' + item['system'] and item['results'])
            for machine, entry in item['results'].items():
                require(NAME.fullmatch(machine))
                check_entry(entry, machine, item, finished, jobs)
        return finished
    except (KeyError, TypeError, AttributeError, OverflowError) as exc:
        raise ValueError('invalid system boot report') from exc


def install(candidate, dest=None, now=None):
    content = candidate.read_bytes()
    report = json.loads(content)
    finished = verify(report, now)
    if dest is None:
        return
    if dest.exists():
        # The previous snapshot may use an older serial archive naming scheme.
        previous = json.loads(dest.read_bytes())
        last = timestamp(previous)
        if finished == last and report == previous:
            return
        require(finished > last)
    dest.write_bytes(content)


if __name__ == '__main__':
    install(Path(sys.argv[1]), Path(sys.argv[2]) if len(sys.argv) == 3 else None)
