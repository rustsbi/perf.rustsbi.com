"""Check and install a system boot report without affecting mbench snapshots."""
import datetime as dt
import hashlib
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
BUILD_URL = re.compile(r'https://cnb\.cool/rustsbi/rustsbi/-/build/logs/[A-Za-z0-9_-]+')
RUNS = 10
SYTER_BOARDS = {'d1', 'f101', 'f101-rv32', 'v821'}
HANDOFF = {'sbi': (), 'syterkit': ('sbi',), 'uboot': ('supervisor',), 'edk2': ('supervisor', 'dxe', 'bds', 'efi')}
SWITCHED = {'k1', 'f101', 'f101-rv32', 'eic7700x'}
# Counter rate in MHz and online hart count for each CI configuration.
PLATFORMS = {'virt': (10, 4), 'k1': (24, 8), 'k3': (24, 16), 'eic7700x': (1, 4),
             'k230': (27, 1), 'd1': (24, 1), 'f101': (24, 1), 'f101-rv32': (24, 1),
             'v821': (40, 1), 'meles': (3, 4)}
EDK_PC = {'supervisor': 0x80180000, 'sec': 0x20000000, 'dxe': 0x2f6, 'bds': 0xc92, 'efi': 0x3f0}


def require(ok):
    if not ok:
        raise ValueError('invalid system boot report')


def check_build_url(record):
    url = record.get('buildUrl')
    require(url is None or isinstance(url, str) and BUILD_URL.fullmatch(url))


def timestamp(record):
    finished = dt.datetime.fromisoformat(record['finishedAt'])
    require(finished.tzinfo and finished.astimezone(BEIJING).date().isoformat() == record['date'])
    return finished


def duration(value, expected=None):
    require(type(value) in (int, float) and 0 < value < 45000)
    if expected is not None:
        require(math.isclose(value, expected, rel_tol=1e-12))


def check_qemu(sample, component, hz):
    hart, starts = sample['bootHart'], sample['fwByHart']
    require(type(hart) is int and 0 <= hart < sample['harts'])
    require(isinstance(starts, list) and len(starts) == sample['harts'])
    require(all(type(t) is int and 0 < t < hz * 120 for t in starts))
    require(type(sample['fw']) is int and min(starts) == sample['fw'] == sample['start'])
    supervisor = sample['supervisor']
    require(type(supervisor) is int and starts[hart] < supervisor < sample['kernel'] < sample['end'] < hz * 120)
    require(sample['nextAddress'] == ('0x20000000' if component == 'edk2' else '0x80200000'))
    if component != 'edk2':
        require('qemuTrace' not in sample)
        return
    trace = sample['qemuTrace']
    require(isinstance(trace, dict) and trace.keys() == EDK_PC.keys())
    ticks = {}
    for name, pc in EDK_PC.items():
        point = trace[name]
        require(type(point['hart']) is int and point['hart'] == hart)
        require(re.fullmatch('0x[0-9a-f]+', point['pc']))
        address = int(point['pc'], 16)
        # DXE, BDS and the EFI stub may relocate in guest RAM.
        if pc > 0xfff:
            require(address == pc)
        else:
            require(0x80000000 <= address < 0xc0000000 and address % 4096 == pc)
        ns = point['virtualNs']
        require(type(ns) is int and ns > 0)
        ticks[name] = ns * hz // 1_000_000_000
    # The TCG supervisor callback immediately precedes guest rdtime.
    require(0 <= supervisor - ticks['supervisor'] < hz // 100)
    require(supervisor < ticks['sec'] < ticks['dxe'])
    require(all(sample[k] == ticks[k] for k in ('dxe', 'bds', 'efi')))


def check_sample(sample, component, machine, hz):
    stages = sample['stages']
    require(isinstance(stages, dict) and set(stages) == set(STAGES))
    require(type(sample['harts']) is int and sample['harts'] == PLATFORMS[machine][1])
    handoff = HANDOFF[component]
    require(('sbi' in sample) == (component == 'syterkit'))
    if component == 'syterkit':
        require(sample['sbi'] != 0)
    ticks = [sample['start'], *(sample[k] for k in handoff), sample['kernel'],
             *(stages[k] for k in STAGES), sample['end']]
    require(all(type(t) is int and 0 <= t < 2**32 for t in ticks) and ticks[0])
    if machine == 'virt' and component == 'uboot':
        spl = sample['splByHart']
        require(isinstance(spl, list) and len(spl) == sample['harts'])
        require(all(type(t) is int and 0 < t < sample['start'] for t in spl))
        require(type(sample['spl']) is int and sample['spl'] == min(spl))
    else:
        require(not {'spl', 'splByHart'}.intersection(sample))
    if machine == 'virt':
        check_qemu(sample, component, hz)
    else:
        require(not {'fw', 'fwByHart', 'bootHart', 'nextAddress', 'qemuTrace'}.intersection(sample))
        require(('supervisor' in sample) == (component == 'uboot'))
    if component != 'edk2':
        require(not {'dxe', 'bds', 'efi'}.intersection(sample))
    # A 32-bit clock can wrap during a boot. Check order in integer ticks.
    lengths = [(b - a) % 2**32 for a, b in zip(ticks, ticks[1:])]
    total = (ticks[-1] - ticks[0]) % 2**32
    require(all(lengths) and sum(lengths) == total and total < hz * 45)
    phases = sample['phases']
    require(isinstance(phases, list) and len(phases) == len(lengths))
    for phase, length in zip(phases, lengths):
        duration(phase, length * 1000 / hz)
    pre = (sample['kernel'] - sample['start']) % 2**32
    values = dict(ms=total * 1000 / hz, preMs=pre * 1000 / hz, osMs=(total - pre) * 1000 / hz)
    for key, value in values.items():
        duration(sample[key], value)
    return values


def check_log(sample, machine, component, impl, date, index, jobs):
    digest = sample['serialSha256']
    require(DIGEST.fullmatch(digest))
    if machine == 'virt':
        require('job' not in sample)
        expected = f'{ARCHIVE}/{date}/virt-{component}-{impl}-{index:02d}-{digest}.log.gz'
    else:
        job = sample['job']
        suffix = '(?:-uboot)?' if component == 'uboot' else '-syterkit' if component == 'syterkit' else ''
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
        require(type(row['runs']) is int and row['runs'] == RUNS)
        duration(row['median'])
        duration(row['p95'])
        require(row['median'] <= row['p95'])
        previous = day
    latest = history[-1]
    require(latest['date'] == entry['date'] and latest['profile'] == entry['profile'])
    require(latest['runs'] == len(entry['samples']))
    for key in ('median', 'p95'):
        duration(latest[key], entry['stats'][key])


def check_batch(batch, entry, machine, component, impl, day, jobs):
    hashes = batch['sha256']
    expected = {'kernel', 'bios', 'dtb'}
    if machine == 'virt':
        expected.update(('original', 'entry'))
        if component == 'uboot':
            expected.update(('uboot', 'spl', 'fit'))
        elif component == 'edk2':
            expected.update(('code', 'variables', 'plugin'))
    require(isinstance(hashes, dict) and hashes.keys() == expected)
    require(all(DIGEST.fullmatch(value) for value in hashes.values()))
    # Match export.py's canonical identity. Recompute it from each batch,
    # including yesterday, so copying today's profile cannot hide a new DTB.
    identity = dict(component=component, system='linux', machine=machine, hz=entry['hz'],
                    mode=entry['mode'], qemu=entry.get('qemu'), config=entry.get('config'),
                    images={k: v for k, v in hashes.items() if k not in ('bios', 'original', 'fit')},
                    boundaries=HANDOFF[component] + STAGES, harts=PLATFORMS[machine][1])
    if 'serialMode' in entry:
        require(entry['serialMode'] == 'quiet')
        identity['serialMode'] = entry['serialMode']
    if component == 'syterkit':
        require(COMMIT.fullmatch(entry['syterkit']) and DIGEST.fullmatch(entry['loaderSha256']))
        identity.update(syterkit=entry['syterkit'], loaderSha256=entry['loaderSha256'])
    profile = hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()
    require(profile == batch['profile'] == entry['profile'])
    samples = batch['samples']
    require(isinstance(samples, list) and len(samples) == RUNS)
    values = []
    for index, sample in enumerate(samples, 1):
        if machine == 'virt' and entry.get('serialMode') == 'quiet':
            require(sample['sbiId'] == ('0x4' if impl == 'rustsbi' else '0x1'))
        if machine in SWITCHED:
            if entry['mode'] == 'power':
                require(sample.get('powerCycle') is True)
            else:
                require('powerCycle' not in sample)
        values.append(check_sample(sample, component, machine, entry['hz']))
        check_log(sample, machine, component, impl, day, index, jobs)
    totals = [v['ms'] for v in values]
    stats = batch['stats']
    for key, func in [('min', min), ('max', max), ('mean', statistics.fmean), ('median', statistics.median)]:
        duration(stats[key], func(totals))
    duration(stats['p95'], statistics.quantiles(totals, n=100, method='inclusive')[94])
    for key in ('preMs', 'osMs'):
        duration(stats[key], statistics.median(v[key] for v in values))


def check_entry(entry, machine, component, report, finished, jobs):
    status = entry['status']
    require(status in ('ok', 'stale', 'missing'))
    if status == 'missing':
        require(set(entry) == {'status'})
        return
    # A partial rerun can leave an earlier success from the same Beijing day.
    check_build_url(entry)
    completed = timestamp(entry)
    require(completed == finished if status == 'ok' else completed <= finished)
    for key in ('rustsbi', 'linux'):
        require(COMMIT.fullmatch(entry[key]))
        if status == 'ok':
            require(entry[key] == report[key])
    require(entry['implementation'] == 'rustsbi')
    if component == 'uboot':
        require(COMMIT.fullmatch(entry['uboot']))
    require(type(entry['hz']) is int and entry['hz'] == PLATFORMS[machine][0] * 1_000_000)
    if machine == 'virt':
        require(entry['mode'] == 'emulator' and isinstance(entry['qemu'], str) and entry['qemu'])
    else:
        if machine in SWITCHED:
            # Archived reset runs remain readable after the cold-boot migration.
            require(entry['mode'] in ('power', 'reset'))
        else:
            require(entry['mode'] == ('power' if machine in ('k3', 'v821') else 'reset'))
        require(DIGEST.fullmatch(entry['config']))
    check_batch(entry, entry, machine, component, 'rustsbi', entry['date'], jobs)
    reference = entry['openSbi']
    require(re.fullmatch('[a-zA-Z0-9][a-zA-Z0-9-]{0,38}', reference['owner']))
    require(COMMIT.fullmatch(reference['commit']))
    require(reference['sha256']['bios'] != entry['sha256']['bios'])
    check_batch(reference, entry, machine, component, 'opensbi', entry['date'], jobs)
    check_history(entry)
    if 'yesterday' in entry:
        previous = entry['yesterday']
        check_build_url(previous)
        day = (completed.astimezone(BEIJING).date() - dt.timedelta(days=1)).isoformat()
        require(previous['date'] == day and COMMIT.fullmatch(previous['rustsbi']))
        check_batch(previous, entry, machine, component, 'rustsbi', day, jobs)
        for row in entry['history']:
            if row['date'] == day:
                require(row['profile'] == previous['profile'])
                for key in ('median', 'p95'):
                    duration(row[key], previous['stats'][key])


def verify(data, now=None):
    try:
        require(data['kind'] == 'boot' and type(data['schemaVersion']) is int and data['schemaVersion'] == 2)
        require(COMMIT.fullmatch(data['rustsbi']) and COMMIT.fullmatch(data['linux']))
        routes = {c + '-linux' for c in HANDOFF}
        # Continue accepting the previous public three-path snapshots.
        require(data['tests'].keys() in (routes, routes - {'syterkit-linux'}))
        check_build_url(data)
        finished = timestamp(data)
        require(finished <= (now or dt.datetime.now(dt.timezone.utc)) + CLOCK_SKEW)
        jobs = set()
        failures = []
        for name, item in data['tests'].items():
            component = item['component']
            require(name == component + '-linux' and item['system'] == 'linux')
            path = ['sbi', 'linux'] if component == 'sbi' else ['sbi', component, 'linux']
            if component == 'syterkit':
                path = ['syterkit', 'sbi', 'linux']
                require(item['results'].keys() == SYTER_BOARDS)
            require(item['path'] == path and item['results'])
            for machine, entry in item['results'].items():
                require(machine in PLATFORMS and (component != 'edk2' or machine == 'virt'))
                if 'syterkit-linux' in data['tests'] and entry['status'] != 'missing':
                    require(entry.get('serialMode') == 'quiet')
                check_entry(entry, machine, component, data, finished, jobs)
                if entry['status'] != 'ok':
                    failures.append(machine if component == 'sbi' and machine != 'virt' else f'{machine}-{component}')
        require(isinstance(data['failures'], list) and sorted(data['failures']) == sorted(failures))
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
