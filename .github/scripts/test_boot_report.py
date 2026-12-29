"""Offline checks for the Pages boot snapshot importer."""
import datetime as dt
import json
import unittest
from unittest.mock import Mock

from boot_report import ARCHIVE, JOBS, install, verify

NOW = dt.datetime(2026, 12, 29, 16, 1, tzinfo=dt.timezone.utc)
DAY = '2026-12-30'  # Just past midnight in Beijing.
STAMP = NOW.isoformat()
HASH = 'a' * 64


def entry(component, machine):
    """Small in-memory fixture, including one counter wrap."""
    samples = []
    for i in range(1, 4):
        first = 2**32 - 5000 if i == 1 else 100
        ticks = [(first + (i + j) * 10000) % 2**32 for j in range(8)]
        stages = dict(zip(('start', 'rest', 'smp', 'basic', 'drivers', 'exec'), ticks[1:7]))
        s = dict(start=first, kernel=ticks[0], end=ticks[-1], harts=4, stages=stages,
                 phases=[i] + [1] * 7, preMs=i, osMs=7, ms=i + 7, serialSha256=HASH)
        if machine == 'virt':
            s['serialUrl'] = f'{ARCHIVE}/{DAY}/virt-{component}-{i:02d}-{HASH}.log.gz'
        else:
            s['job'] = f'boot-{machine}-{i:016x}'
            s['serialUrl'] = f"{JOBS}/{s['job']}/serial.log"
        samples.append(s)
    result = dict(status='ok', date=DAY, finishedAt=STAMP, rustsbi='1' * 40, linux='2' * 40,
                  hz=10000000, profile=HASH, sha256={'kernel': HASH, 'bios': HASH},
                  stats=dict(min=8, max=10, mean=9, median=9, p95=9.9, preMs=2, osMs=7),
                  history=[dict(date=DAY, profile=HASH, median=9, p95=9.9, runs=3)], samples=samples)
    if component == 'uboot':
        result['uboot'] = '3' * 40
    if machine == 'virt':
        result.update(mode='emulator', qemu='QEMU test fixture')
    else:
        result.update(mode='reset', config=HASH)
    return result


def example():
    tests = {}
    for component in ('sbi', 'uboot', 'edk2'):
        results = {'virt': entry(component, 'virt')}
        tests[component + '-linux'] = dict(component=component, system='linux', results=results)
    tests['sbi-linux']['results']['f101-rv32'] = entry('sbi', 'f101-rv32')
    return dict(kind='boot', schemaVersion=1, date=DAY, finishedAt=STAMP, tests=tests)


class BootReportTest(unittest.TestCase):
    def test_wrap_and_clock_tolerance(self):
        self.assertEqual(verify(example(), NOW - dt.timedelta(minutes=10)), NOW)
        with self.assertRaises(ValueError):
            verify(example(), NOW - dt.timedelta(hours=1))

    def test_beijing_date_and_zone_required(self):
        for stamp in ('2026-12-29T15:59:00+00:00', '2026-12-30T00:01:00'):
            with self.subTest(stamp=stamp), self.assertRaises(ValueError):
                verify(dict(example(), finishedAt=stamp), NOW)

    def test_partial_rerun_preserves_old_log_dates(self):
        report = example()
        results = report['tests']['uboot-linux']['results']
        results['new-board'] = entry('uboot', 'new-board')
        results['new-board']['status'] = 'stale'
        results['other-board'] = {'status': 'missing'}
        old = results['virt']
        old.update(status='stale', date='2026-12-29', finishedAt='2026-12-29T23:55:00+08:00')
        old['history'][0]['date'] = old['date']
        for sample in old['samples']:
            sample['serialUrl'] = sample['serialUrl'].replace(DAY, old['date'])
        verify(report, NOW)
        old['status'] = 'ok'
        with self.assertRaises(ValueError):
            verify(report, NOW)

    def test_view_fields_and_calculations(self):
        for section, field in [('entry', 'sha256'), ('entry', 'history'), ('entry', 'mode'),
                               ('sample', 'preMs'), ('sample', 'osMs'), ('sample', 'harts'),
                               ('sample', 'ms'), ('stats', 'preMs'), ('stats', 'osMs'),
                               ('stats', 'median'), ('stats', 'p95'), ('history', 'profile'),
                               ('history', 'runs'), ('history', 'median')]:
            with self.subTest(section=section, field=field):
                report = example()
                row = report['tests']['sbi-linux']['results']['virt']
                target = {'entry': row, 'sample': row['samples'][0], 'stats': row['stats'],
                          'history': row['history'][0]}[section]
                target[field] = 9999
                with self.assertRaises(ValueError):
                    verify(report, NOW)
                del target[field]
                with self.assertRaises(ValueError):
                    verify(report, NOW)

    def test_history_is_ordered_and_ends_at_the_report(self):
        report = example()
        row = report['tests']['edk2-linux']['results']['virt']
        day = row['history'][0]
        older = dict(day, date='2026-12-28')
        newer = dict(day, date='2026-12-29')
        row['history'] = [older, newer, day]
        verify(report, NOW)
        for history in ([], [day, day], [newer, older, day], [older, newer],
                        [dict(day, p95=1)], [dict(day, median=8.9)]):
            row['history'] = history
            with self.subTest(history=history), self.assertRaises(ValueError):
                verify(report, NOW)

    def test_zero_length_and_wrong_phase(self):
        for corrupt in ('equal', 'inverted', 'bad-duration', 'bad-type'):
            report = example()
            sample = report['tests']['sbi-linux']['results']['virt']['samples'][0]
            if corrupt == 'equal':
                sample['stages']['start'] = sample['kernel']
                sample['phases'][1:3] = [0, 2]
            elif corrupt == 'inverted':
                sample['stages']['rest'] = sample['kernel'] - 1
            else:
                sample['phases'][1] = True if corrupt == 'bad-type' else 1.001
            with self.subTest(corrupt=corrupt), self.assertRaises(ValueError):
                verify(report, NOW)

    def test_log_url_binds_component_day_index_and_hash(self):
        for key, wrong in [('virt-sbi-', 'virt-edk2-'), (DAY, '2026-12-29'), ('-01-', '-02-'),
                           (HASH, 'b' * 64), (HASH, HASH.upper()), ('-' + HASH, '')]:
            report = example()
            sample = report['tests']['sbi-linux']['results']['virt']['samples'][0]
            sample['serialUrl'] = sample['serialUrl'].replace(key, wrong)
            with self.subTest(key=key, wrong=wrong), self.assertRaises(ValueError):
                verify(report, NOW)

    def test_uboot_job_names(self):
        report = example()
        board = entry('uboot', 'k3')
        report['tests']['uboot-linux']['results']['k3'] = board
        verify(report, NOW)
        for sample in board['samples']:
            sample['job'] = sample['job'].replace('boot-k3-', 'boot-k3-uboot-')
            sample['serialUrl'] = f"{JOBS}/{sample['job']}/serial.log"
        verify(report, NOW)
        del report['tests']['uboot-linux']['results']['k3']
        report['tests']['sbi-linux']['results']['k3'] = board
        with self.assertRaises(ValueError):
            verify(report, NOW)

    def test_job_matches_board_and_cannot_repeat(self):
        for invalid in ('duplicate', 'wrong-machine', 'wrong-url'):
            report = example()
            samples = report['tests']['sbi-linux']['results']['f101-rv32']['samples']
            s = samples[0]
            if invalid == 'duplicate':
                s.update(job=samples[1]['job'], serialUrl=samples[1]['serialUrl'])
            elif invalid == 'wrong-machine':
                s['job'] = s['job'].replace('f101-rv32', 'f101')
                s['serialUrl'] = f"{JOBS}/{s['job']}/serial.log"
            else:
                s['serialUrl'] = samples[1]['serialUrl']
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                verify(report, NOW)

    def test_install_rejects_replay_and_preserves_previous_snapshot(self):
        candidate, dest = Mock(), Mock()
        content = json.dumps(example()).encode()
        candidate.read_bytes.return_value = content
        dest.exists.return_value = True
        dest.read_bytes.return_value = content
        install(candidate, dest, NOW)
        for previous in (dict(example(), finishedAt=(NOW + dt.timedelta(minutes=1)).isoformat()),
                         dict(example(), buildUrl='different')):
            dest.read_bytes.return_value = json.dumps(previous).encode()
            with self.assertRaises(ValueError):
                install(candidate, dest, NOW)
        dest.write_bytes.assert_not_called()
        dest.read_bytes.return_value = json.dumps(dict(example(), finishedAt='2026-12-30T00:00:00+08:00')).encode()
        install(candidate, dest, NOW)
        dest.write_bytes.assert_called_once_with(content)


if __name__ == '__main__':
    unittest.main()
