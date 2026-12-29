"""Offline checks for the Pages boot snapshot importer."""
import datetime as dt
import hashlib
import json
import unittest
from unittest.mock import Mock

from boot_report import ARCHIVE, JOBS, install, verify

NOW = dt.datetime(2026, 12, 29, 16, 1, tzinfo=dt.timezone.utc)
DAY = '2026-12-30'  # Just past midnight in Beijing.
STAMP = NOW.isoformat()
HASH = 'a' * 64


YESTERDAY = '2026-12-29'
LINUX = '2' * 40
RUSTSBI = '1' * 40
STAGES = ('start', 'rest', 'smp', 'basic', 'drivers', 'exec')


def entry(component, machine, day=DAY, stamp=STAMP, *, cold=False):
    """Ten samples per group, a wrapping physical clock and a Beijing day boundary."""
    handoff = {'sbi': (), 'syterkit': ('sbi',), 'uboot': ('supervisor',), 'edk2': ('supervisor', 'dxe', 'bds', 'efi')}[component]
    mode, mhz, harts = {'virt': ('emulator', 10, 4), 'k3': ('power', 24, 16),
                        'd1': ('reset', 24, 1), 'f101': ('reset', 24, 1), 'v821': ('power', 40, 1),
                        'meles': ('reset', 3, 4),
                        'f101-rv32': ('reset', 24, 1)}[machine]
    if cold:
        mode = 'power'
    images = dict(kernel=HASH, dtb='d' * 64)
    if machine == 'virt':
        images['entry'] = 'e' * 64
        if component == 'uboot':
            images.update(uboot=HASH, spl='6'*64)
        if component == 'edk2':
            images.update(code=HASH, variables=HASH, plugin=HASH)
    identity = dict(component=component, machine=machine, system='linux', hz=mhz * 1_000_000,
                    harts=harts, mode=mode, images=images, boundaries=handoff + STAGES,
                    config=None if machine == 'virt' else HASH,
                    qemu='QEMU test fixture' if machine == 'virt' else None)
    identity.update(serialMode='quiet')
    if component == 'syterkit':
        identity.update(syterkit='a'*40, loaderSha256='b'*64)
    profile = hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()

    def batch(impl, date, number):
        # Inputs except firmware stay fixed. A one-ms difference changes
        # every statistic and makes it possible to detect cross-group copies.
        hashes = dict(images, bios=str(number) * 64)
        if machine == 'virt':
            hashes['original'] = str(number + 3) * 64
            if component == 'uboot':
                hashes['fit'] = str(number + 4) * 64
        samples = []
        extra = number - 1
        for i in range(1, 11):
            first = 2**32 - 5000 if machine != 'virt' and i == 1 else 100
            phases = [i + extra] + [1] * (len(handoff) + 7)
            ticks = [(first + (i + extra + j) * mhz * 1000) % 2**32 for j in range(len(phases))]
            pre = i + extra + len(handoff)
            sample = dict(start=first, kernel=ticks[-8], end=ticks[-1], harts=harts,
                          stages=dict(zip(STAGES, ticks[-7:-1])), phases=phases,
                          preMs=pre, osMs=7, ms=pre + 7, serialSha256=HASH)
            sample.update(zip(handoff, ticks))
            if machine == 'virt':
                sample.update(sbiId='0x4' if impl == 'rustsbi' else '0x1', fw=first, fwByHart=[first + 5, first, first + 10, first + 15],
                              bootHart=0, nextAddress='0x20000000' if component == 'edk2' else '0x80200000',
                              serialUrl=f'{ARCHIVE}/{date}/virt-{component}-{impl}-{i:02d}-{HASH}.log.gz')
                if component == 'uboot':
                    sample.update(spl=50,splByHart=[50,60,70,80])
                if component == 'sbi':
                    sample['supervisor'] = first + 100
                if component == 'edk2':
                    points = {'supervisor': ('0x80180000', ticks[0] - 5), 'sec': ('0x20000000', ticks[0]+50),
                              'dxe': ('0x900002f6', ticks[1]), 'bds': ('0x90000c92', ticks[2]),
                              'efi': ('0x900003f0', ticks[3])}
                    sample['qemuTrace'] = {k: dict(pc=pc, hart=0, virtualNs=t * 100 + 80)
                                           for k, (pc, t) in points.items()}
            else:
                prefix = machine + ('-syterkit' if component == 'syterkit' else '')
                job = f'boot-{prefix}-{number:01x}{i:015x}'
                sample.update(job=job, serialUrl=f'{JOBS}/{job}/serial.log')
            if cold:
                sample['powerCycle'] = True
            samples.append(sample)
        offset = len(handoff) + extra
        stats = dict(min=8 + offset, max=17 + offset, mean=12.5 + offset, median=12.5 + offset,
                     p95=16.55 + offset, preMs=5.5 + offset, osMs=7)
        return dict(profile=profile, stats=stats, sha256=hashes, samples=samples)

    result = batch('rustsbi', day, 1)
    if component == 'syterkit':
        result.update(syterkit=identity['syterkit'], loaderSha256=identity['loaderSha256'])
    result.update(status='ok', serialMode='quiet', date=day, finishedAt=stamp, rustsbi=RUSTSBI, linux=LINUX,
                  implementation='rustsbi', mode=mode, hz=identity['hz'])
    result['openSbi'] = dict(batch('opensbi', day, 2), owner='riscv-software-src', commit='4' * 40)
    if day == DAY:
        result['yesterday'] = dict(batch('rustsbi', YESTERDAY, 3), date=YESTERDAY, rustsbi='5' * 40)
    result['history'] = [dict(date=x['date'], profile=profile, median=x['stats']['median'],
                              p95=x['stats']['p95'], runs=10)
                         for x in (result.get('yesterday'), result) if x]
    if component == 'uboot':
        result['uboot'] = '3' * 40
    if machine == 'virt':
        result['qemu'] = identity['qemu']
    else:
        result['config'] = HASH
    return result


def example():
    tests = {}
    for component in ('sbi', 'uboot', 'edk2'):
        results = {'virt': entry(component, 'virt')}
        path = ['sbi', 'linux'] if component == 'sbi' else ['sbi', component, 'linux']
        tests[component + '-linux'] = dict(component=component, system='linux', path=path, results=results)
    tests['syterkit-linux'] = dict(component='syterkit', system='linux', path=['syterkit','sbi','linux'],
                                   results={k: entry('syterkit', k) for k in ('d1','f101','f101-rv32','v821')})
    tests['sbi-linux']['results']['f101-rv32'] = entry('sbi', 'f101-rv32')
    tests['uboot-linux']['results']['k3'] = entry('uboot', 'k3')
    return dict(kind='boot', schemaVersion=2, date=DAY, rustsbi=RUSTSBI, linux=LINUX,
                finishedAt=STAMP, tests=tests, failures=[])


class BootReportTest(unittest.TestCase):
    def test_cold_boot_needs_evidence_for_both_firmwares(self):
        report = example()
        rows = report['tests']['syterkit-linux']['results']
        for machine in ('f101', 'f101-rv32'):
            rows[machine] = entry('syterkit', machine, cold=True)
            verify(report, NOW)
            for batch in (rows[machine], rows[machine]['openSbi']):
                del batch['samples'][0]['powerCycle']
                with self.assertRaises(ValueError):
                    verify(report, NOW)
                batch['samples'][0]['powerCycle'] = True
        rows['d1'] = entry('syterkit', 'd1', cold=True)
        with self.assertRaises(ValueError):
            verify(report, NOW)

    def test_meles_timer_and_harts(self):
        report = example()
        result = entry('sbi', 'meles')
        report['tests']['sbi-linux']['results']['meles'] = result
        verify(report, NOW)
        result['hz'] = 24_000_000
        with self.assertRaises(ValueError):
            verify(report, NOW)
        result['hz'] = 3_000_000
        result['samples'][0]['harts'] = 1
        with self.assertRaises(ValueError):
            verify(report, NOW)

    def test_syterkit_is_first_and_uses_the_same_loader(self):
        for key, value in [('loaderSha256','3'*64), ('serialMode', 'verbose'), ('syterkit','3'*40)]:
            report = example()
            report['tests']['syterkit-linux']['results']['d1'][key] = value
            with self.assertRaises(ValueError):
                verify(report,NOW)
        for key in ('sbi','start'):
            report = example()
            report['tests']['syterkit-linux']['results']['f101']['samples'][0][key]=0
            with self.assertRaises(ValueError):
                verify(report,NOW)
        for key in ('path','results'):
            report = example()
            item = report['tests']['syterkit-linux']
            if key == 'results':
                del item[key]['v821']
            else:
                item[key] = ['sbi','syterkit','linux']
            with self.assertRaises(ValueError):
                verify(report,NOW)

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
        results['k3']['status'] = 'stale'
        results['k1'] = {'status': 'missing'}
        old = results['virt'] = entry('uboot', 'virt', YESTERDAY, '2026-12-29T23:55:00+08:00')
        old.update(status='stale', rustsbi='6' * 40)
        report['failures'] = ['k3-uboot', 'k1-uboot', 'virt-uboot']
        verify(report, NOW)
        old['status'] = 'ok'
        report['failures'].remove('virt-uboot')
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
                          'history': row['history'][-1]}[section]
                target[field] = 9999
                with self.assertRaises(ValueError):
                    verify(report, NOW)
                del target[field]
                with self.assertRaises(ValueError):
                    verify(report, NOW)

    def test_history_is_ordered_and_ends_at_the_report(self):
        report = example()
        row = report['tests']['edk2-linux']['results']['virt']
        day = row['history'][-1]
        older = dict(day, date='2026-12-28')
        newer = row['history'][0]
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
                           ('virt-sbi-rustsbi-', 'virt-sbi-opensbi-'), (HASH, 'b' * 64), (HASH, HASH.upper()), ('-' + HASH, '')]:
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
        sample = report['tests']['sbi-linux']['results']['f101-rv32']['samples'][0]
        sample['job'] = sample['job'].replace('boot-f101-rv32-', 'boot-f101-rv32-uboot-')
        sample['serialUrl'] = f"{JOBS}/{sample['job']}/serial.log"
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

    def test_v2_metadata_and_path(self):
        for field, value in [('schemaVersion', 1), ('schemaVersion', 2.0), ('rustsbi', HASH),
                             ('linux', 'f' * 40), ('failures', ['virt-uboot'])]:
            with self.subTest(field=field), self.assertRaises(ValueError):
                verify(dict(example(), **{field: value}), NOW)
        report = example()
        report['tests']['edk2-linux']['path'] = ['edk2', 'linux']
        with self.assertRaises(ValueError):
            verify(report, NOW)

    def test_ten_samples_and_independent_stats_in_every_group(self):
        for name in ('current', 'openSbi', 'yesterday'):
            for field in ('missing', 'extra', 'median', 'mean', 'preMs', 'osMs', 'p95', 'phases', 'harts'):
                report = example()
                entry = report['tests']['uboot-linux']['results']['k3']
                batch = entry if name == 'current' else entry[name]
                if field == 'missing':
                    batch['samples'].pop()
                elif field == 'extra':
                    batch['samples'].append(batch['samples'][0])
                elif field == 'phases':
                    # The sum and the SBI + U-Boot subtotal stay the same.
                    phases = batch['samples'][-1]['phases']
                    phases[0], phases[1] = phases[1], phases[0]
                elif field == 'harts':
                    batch['samples'][1][field] = 8
                else:
                    batch['stats'][field] += .1
                with self.subTest(name=name, field=field), self.assertRaises(ValueError):
                    verify(report, NOW)

    def test_profile_is_recomputed_for_both_comparisons(self):
        for section in ('openSbi', 'yesterday'):
            for field in ('kernel', 'dtb', 'entry', 'code', 'variables', 'plugin'):
                report = example()
                row = report['tests']['edk2-linux']['results']['virt']
                row[section]['sha256'][field] = 'b' * 64
                with self.subTest(section=section, field=field), self.assertRaises(ValueError):
                    verify(report, NOW)
            report = example()
            row = report['tests']['uboot-linux']['results']['virt']
            row[section]['sha256']['uboot'] = 'b' * 64
            with self.assertRaises(ValueError):
                verify(report, NOW)
        report = example()
        row = report['tests']['sbi-linux']['results']['virt']
        row['openSbi']['sha256']['bios'] = row['sha256']['bios']
        with self.assertRaises(ValueError):
            verify(report, NOW)
        report = example()
        row = report['tests']['sbi-linux']['results']['f101-rv32']
        for group in (row, row['openSbi'], row['yesterday']):
            del group['sha256']['dtb']
        with self.assertRaises(ValueError):
            verify(report, NOW)

    def test_only_adjacent_beijing_day_can_be_yesterday(self):
        for day in ('2026-12-28', DAY, '2026-12-31'):
            report = example()
            # Physical logs have no embedded date, so only the calendar
            # check can reject this otherwise well-formed comparison.
            previous = report['tests']['uboot-linux']['results']['k3']['yesterday']
            previous['date'] = day
            with self.subTest(day=day), self.assertRaises(ValueError):
                verify(report, NOW)
        report = example()
        del report['tests']['uboot-linux']['results']['k3']['yesterday']
        verify(report, NOW)

    def test_cross_group_log_reuse(self):
        for component, machine in (('uboot', 'k3'), ('edk2', 'virt')):
            for name in ('openSbi', 'yesterday'):
                report = example()
                entry = report['tests'][component+'-linux']['results'][machine]
                source = entry['samples'][0]
                other = entry[name]['samples'][0]
                other['serialUrl'] = source['serialUrl']
                if 'job' in source:
                    other['job'] = source['job']
                with self.subTest(component=component, name=name), self.assertRaises(ValueError):
                    verify(report, NOW)

    def test_qemu_clocks_and_stages(self):
        for key, value in [('fwByHart', [100, 100]), ('fwByHart', [99, 100, 100, 100]),
                           ('fw', 101), ('nextAddress', '0x80200000'), ('bootHart', True),
                           ('supervisor', 100), ('dxe', 0), ('bds', 20001), ('efi', 2**32)]:
            report = example()
            row = report['tests']['edk2-linux']['results']['virt']['openSbi']['samples'][0]
            row[key] = value
            with self.subTest(key=key), self.assertRaises(ValueError):
                verify(report, NOW)

    def test_trace_has_matching_pcs_hart_and_virtual_clock(self):
        for label, key, value in [('supervisor', 'virtualNs', 3_010_100), ('sec', 'virtualNs', 50),
                                  ('supervisor', 'pc', '0x20000000'), ('efi', 'pc', '0x500003f0'),
                                  ('dxe', 'pc', '0x90000c92'), ('efi', 'hart', 1),
                                  ('bds', 'virtualNs', 2_000_000), ('efi', 'virtualNs', True)]:
            report = example()
            row = report['tests']['edk2-linux']['results']['virt']['yesterday']['samples'][0]
            row['qemuTrace'][label][key] = value
            with self.subTest(label=label, key=key), self.assertRaises(ValueError):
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
