"""Offline boot overview and lazy detail contract tests."""
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from boot_summary import PLACEHOLDER, SCRIPT, build, embed, encode, inline_assets
from test_boot_report import DAY, NOW, YESTERDAY, entry, example

BUILD = 'https://cnb.cool/rustsbi/rustsbi/-/build/logs/cnb-eic-1kav17kt2'


class BootSummaryTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.raw = self.root / 'data.json'
        self.summary = self.root / 'summary.json'

    def read_compact(self, path):
        content = path.read_bytes()
        data = json.loads(content)
        self.assertEqual(content, json.dumps(data, separators=(',', ':'), ensure_ascii=False).encode())
        return data

    def generate(self, report):
        raw = json.dumps(report, indent=2).encode()
        self.raw.write_bytes(raw)
        build(self.raw, self.summary, NOW)
        self.assertEqual(self.raw.read_bytes(), raw)
        return self.read_compact(self.summary)

    def test_deployed_overview_needs_only_the_html_response(self):
        directory = Path(__file__).resolve().parents[2] / 'dist/boot'
        source = (directory / 'index.html').read_bytes()
        page = inline_assets(source, directory)
        self.assertNotIn(b'<link rel="stylesheet"', page)
        self.assertNotIn(b'<script type="module" src=', page)
        self.assertNotIn(b'../rustsbi-logo.png', page)
        self.assertIn((directory / 'boot.js').read_bytes(), page)
        self.assertIn((directory / 'boot.css').read_bytes(), page)
        self.assertIn((directory.parent / 'style.css').read_bytes(), page)
        self.assertEqual(page.count(PLACEHOLDER), 1)
        with self.assertRaises(ValueError):
            inline_assets(page, directory)

    def test_optional_inline_is_the_complete_compact_overview(self):
        html = self.root / 'index.html'
        template = b'<html>\r\n' + PLACEHOLDER + b'\r\n</html>'
        html.write_bytes(template)
        self.generate(example())
        self.assertEqual(html.read_bytes(), template)
        build(self.raw, self.summary, NOW, html=html)
        self.assertEqual(html.read_bytes(), template.replace(
            PLACEHOLDER, SCRIPT + self.summary.read_bytes() + b'</script>'))
        for invalid in (b'<html></html>', template + template, html.read_bytes()):
            html.write_bytes(invalid)
            with self.assertRaises(ValueError):
                build(self.raw, self.summary, NOW, html=html)
            self.assertEqual(html.read_bytes(), invalid)
        with self.assertRaises(ValueError):
            build(self.raw, self.summary, NOW, html=self.raw)

    def test_escaped_markup_and_unicode_are_safe_to_parse(self):
        payload = {'qemu': '中文</ScRiPt><script>alert("x")</script>\u2028&\u2029\\u003c'}
        page = embed(PLACEHOLDER, encode(payload))
        self.assertEqual(page.lower().count(b'</script>'), 1)
        raw = page.removeprefix(SCRIPT).removesuffix(b'</script>').decode()
        for ch in '<>&\u2028\u2029':
            self.assertNotIn(ch, raw)
            self.assertIn(f'\\u{ord(ch):04x}', raw)
        self.assertEqual(json.loads(raw), payload)

    def test_small_overview_and_versioned_details(self):
        report = example()
        report['buildUrl'] = BUILD
        report['tests']['sbi-linux']['results']['virt']['buildUrl'] = BUILD
        view = self.generate(report)
        self.assertEqual(view['buildUrl'], BUILD)
        self.assertNotIn('buildUrl', view['tests']['sbi-linux']['results']['virt'])
        self.assertLess(self.summary.stat().st_size, len(json.dumps(report)) // 5)
        for key in ('samples', 'history', 'profile', 'config', 'sha256', 'loaderSha256',
                    'serialUrl', 'serialSha256', 'qemuTrace', 'job', 'commit', 'owner', 'harts', 'rustsbi'):
            self.assertNotIn(f'"{key}":', self.summary.read_text())
        paths = set()
        for route, test in report['tests'].items():
            shown = view['tests'][route]
            self.assertEqual(shown['path'], test['path'])
            for machine, raw in test['results'].items():
                row = shown['results'][machine]
                path = self.root / row['detail']
                self.assertEqual(self.read_compact(path), raw)
                digest = hashlib.sha256(path.read_bytes()).hexdigest()[:16]
                self.assertEqual(row['detail'], f'details/{route}/{machine}-{digest}.json')
                paths.add(path)
                self.assertEqual(row['runs'], 10)
                self.assertEqual(row['serialMode'], 'quiet')
                for key in ('date', 'finishedAt', 'mode', 'status'):
                    self.assertEqual(row.get(key), raw.get(key))
                for key in (None, 'openSbi', 'yesterday'):
                    group, batch = (row[key], raw[key]) if key else (row, raw)
                    self.assertEqual('withSpl' in group, (route, machine) == ('uboot-linux', 'virt'))
                    for metric in ('median', 'p95'):
                        self.assertAlmostEqual(group['stats'][metric], batch['stats'][metric])
                        self.assertAlmostEqual(sum(group['phases'][metric]), group['stats'][metric])
                        self.assertEqual(len(group['phases'][metric]), len(batch['samples'][0]['phases']))
        self.assertEqual(paths, set((self.root/'details').rglob('*.json')))

    def test_spl_changes_whole_boot_rank_in_every_group(self):
        report = example()
        row = report['tests']['uboot-linux']['results']['virt']
        row['openSbi']['samples'][0]['fdtReserveWarning'] = True
        # Reverse the order of total times when SPL is selected. The two
        # slowest boots now have the two shortest SBI stages.
        for group in (row, row['openSbi'], row['yesterday']):
            for i, sample in enumerate(group['samples'], 1):
                for key in ('start', 'fw', 'supervisor', 'kernel', 'end'):
                    sample[key] += 250000
                for key in sample['stages']:
                    sample['stages'][key] += 250000
                sample['fwByHart'] = [t + 250000 for t in sample['fwByHart']]
                sample['spl'] = sample['start'] - (21-2*i)*10000
                sample['splByHart'] = [sample['spl']+j for j in range(4)]
        shown = self.generate(report)['tests']['uboot-linux']['results']['virt']
        details = self.read_compact(self.root / shown['detail'])
        self.assertTrue(details['openSbi']['samples'][0]['fdtReserveWarning'])
        for extra, group in enumerate((shown, shown['openSbi'], shown['yesterday'])):
            self.assertAlmostEqual(group['phases']['p95'][0], 9.55 + extra)
            included = group['withSpl']
            self.assertEqual(included['phases']['median'][:2], [10, 5.5 + extra])
            self.assertEqual(included['stats']['median'], 23.5 + extra)
            self.assertAlmostEqual(included['phases']['p95'][0], 18.1)
            self.assertAlmostEqual(included['phases']['p95'][1], 1.45 + extra)
            self.assertAlmostEqual(included['stats']['p95'], 27.55 + extra)
            self.assertAlmostEqual(sum(included['phases']['p95']), included['stats']['p95'])

    def test_missing_stale_and_old_three_route_snapshot(self):
        report = example()
        del report['tests']['syterkit-linux']
        report['buildUrl'] = None
        report['failures'] = ['k3-uboot', 'virt-uboot']
        results = report['tests']['uboot-linux']['results']
        results['k3'] = {'status': 'missing'}
        results['virt'] = dict(entry('uboot', 'virt', YESTERDAY, '2026-12-29T23:55:00+08:00'),
                               status='stale', rustsbi='7'*40, buildUrl=BUILD)
        view = self.generate(report)
        self.assertNotIn('syterkit-linux', view['tests'])
        self.assertIsNone(view['buildUrl'])
        self.assertNotIn('failures', view)
        self.assertEqual(view['date'], DAY)
        current = view['tests']['uboot-linux']['results']
        self.assertEqual(current['k3'], {'status': 'missing'})
        self.assertFalse(list((self.root/'details/uboot-linux').glob('k3-*.json')))
        stale = current['virt']
        self.assertEqual(stale['date'], YESTERDAY)
        self.assertEqual(stale['status'], 'stale')
        details = self.read_compact(self.root / stale['detail'])
        self.assertEqual(details['rustsbi'], '7'*40)
        self.assertEqual(details['buildUrl'], BUILD)
        self.assertNotIn('yesterday', stale)

    def test_updated_detail_does_not_change_other_paths(self):
        report = example()
        first = self.generate(report)['tests']
        entry = report['tests']['uboot-linux']['results']['virt']
        entry['history'].insert(0, dict(entry['history'][0], date='2026-12-28'))
        updated = self.generate(report)['tests']
        self.assertEqual(updated['sbi-linux'], first['sbi-linux'])
        before = first['uboot-linux']['results']['virt']
        after = updated['uboot-linux']['results']['virt']
        self.assertNotEqual(before['detail'], after['detail'])
        self.assertEqual(before['stats'], after['stats'])
        self.assertEqual(self.read_compact(self.root / after['detail']), entry)

    def test_reject_invalid_groups_dates_and_build_urls_before_writing(self):
        report = example()
        self.generate(report)
        original = self.summary.read_bytes()
        for field in ('openSbi', 'yesterday', 'syterkit-linux'):
            invalid = example()
            row = invalid['tests']['sbi-linux']['results']['virt']
            if field == 'openSbi':
                del row['openSbi']
            elif field == 'yesterday':
                row['yesterday']['date'] = DAY
            else:
                del invalid['tests'][field]['results']['f101']
            with self.subTest(field=field), self.assertRaises(ValueError):
                self.generate(invalid)
        for url in ('javascript:alert(1)', BUILD + '/extra', BUILD + '?a=1', 'https://example.org', 123):
            for group in ('top', 'board', 'previous'):
                invalid = example()
                row = invalid['tests']['sbi-linux']['results']['virt']
                {'top':invalid, 'board':row, 'previous':row['yesterday']}[group]['buildUrl'] = url
                with self.subTest(url=url, group=group), self.assertRaises(ValueError):
                    self.generate(invalid)
        self.assertEqual(self.summary.read_bytes(), original)
        with self.assertRaises(ValueError):
            build(self.raw, self.raw, NOW)


if __name__ == '__main__':
    unittest.main()
