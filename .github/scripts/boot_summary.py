"""Build the boot overview and one versioned JSON detail per measured board and path."""
import argparse
import base64
import hashlib
import json
from pathlib import Path

from boot_report import HANDOFF, STAGES, verify


def encode(value):
    return json.dumps(value, separators=(',', ':'), ensure_ascii=False, allow_nan=False).encode()


def pick(obj, keys):
    return {key: obj[key] for key in keys if key in obj}


def quantiles(samples, hz, component, *, spl=False):
    # Rank whole boots in integer ticks. Adding SPL can change the two boots
    # selected for a quantile, even when the ordinary median is unchanged.
    def ticks(sample):
        path = [sample['start'], *(sample[k] for k in HANDOFF[component]), sample['kernel'],
                *(sample['stages'][k] for k in STAGES), sample['end']]
        if spl:
            path.insert(0, sample['spl'])
        return tuple((b - a) % 2**32 for a, b in zip(path, path[1:]))

    ordered = sorted(map(ticks, samples), key=sum)
    stats, phases = {}, {}
    for label, percent in (('median', 50), ('p95', 95)):
        index, weight = divmod((len(ordered)-1) * percent, 100)
        low, high = ordered[index], ordered[index + bool(weight)]
        # R7's fractional rank has denominator 100. Interpolate the same
        # samples in every segment, then convert weighted ticks to ms.
        weighted = [(100-weight)*a + weight*b for a, b in zip(low, high)]
        stats[label] = sum(weighted) * 10 / hz
        phases[label] = [v * 10 / hz for v in weighted]
    return dict(stats=stats, phases=phases)


def overview(entry, machine, component):
    def group(batch):
        result = quantiles(batch['samples'], entry['hz'], component)
        if machine == 'virt' and component == 'uboot':
            result['withSpl'] = quantiles(batch['samples'], entry['hz'], component, spl=True)
        return result

    data = pick(entry, ('status', 'date', 'finishedAt', 'mode', 'serialMode'))
    if entry['status'] == 'missing':
        return data
    data.update(group(entry))
    data['runs'] = len(entry['samples'])
    data['openSbi'] = group(entry['openSbi'])
    if 'yesterday' in entry:
        data['yesterday'] = group(entry['yesterday'])
    return data


SCRIPT = b'<script type="application/json" id="boot-summary">'
PLACEHOLDER = SCRIPT + b'</script>'
ESCAPES = str.maketrans({ch: f'\\u{ord(ch):04x}' for ch in '<>&\u2028\u2029'})


def embed(template, content):
    # A script's raw text is parsed as HTML before JSON.parse sees it. Escape
    # markup as JSON code points so the original strings round-trip exactly.
    if template.count(PLACEHOLDER) != 1:
        raise ValueError('expected exactly one empty boot-summary script')
    escaped = content.decode('utf-8').translate(ESCAPES).encode('utf-8')
    return template.replace(PLACEHOLDER, SCRIPT + escaped + b'</script>')


def inline_assets(page, directory):
    # Keep the overview usable if subsequent CDN requests stall. Only local,
    # trusted files from the checked-out site may become executable markup.
    for name, tag, start, end in (
        ('../style.css', b'<link rel="stylesheet" href="../style.css">', b'<style>', b'</style>'),
        ('./boot.css', b'<link rel="stylesheet" href="./boot.css">', b'<style>', b'</style>'),
        ('./boot.js', b'<script type="module" src="./boot.js"></script>',
         b'<script type="module">', b'</script>'),
    ):
        asset = (directory / name).read_bytes()
        if page.count(tag) != 1 or end[:-1] in asset.lower():
            raise ValueError(f'cannot inline {name}')
        page = page.replace(tag, start + asset + end)
    logo = base64.b64encode((directory / '../rustsbi-logo.png').read_bytes())
    return page.replace(b'"../rustsbi-logo.png"', b'"data:image/png;base64,' + logo + b'"')


def build(source, output, now=None, *, html=None, assets=False):
    if source.resolve() == output.resolve():
        raise ValueError('summary would replace the complete boot report')
    if html is not None and html.resolve() in (source.resolve(), output.resolve()):
        raise ValueError('HTML and JSON must have distinct paths')
    data = json.loads(source.read_bytes())
    verify(data, now)
    summary = pick(data, ('schemaVersion', 'kind', 'date', 'buildUrl'))
    summary['tests'] = {}
    for name, test in data['tests'].items():
        route = pick(test, ('component', 'system', 'path'))
        summary['tests'][name] = route
        route['results'] = {}
        for machine, entry in test['results'].items():
            row = overview(entry, machine, test['component'])
            route['results'][machine] = row
            if row['status'] == 'missing':
                continue
            # A cached summary must never address a different day's samples.
            content = encode(entry)
            version = hashlib.sha256(content).hexdigest()[:16]
            relative = f'details/{name}/{machine}-{version}.json'
            path = output.parent / relative
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(content)
            row['detail'] = relative
    content = encode(summary)
    if html is not None:
        template = html.read_bytes()
        if assets:
            template = inline_assets(template, html.parent)
        page = embed(template, content)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_bytes(content)
    if html is not None:
        html.write_bytes(page)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--html', type=Path, help='inline the summary in the deployment copy of index.html')
    options = parser.parse_args()
    build(options.source, options.output, html=options.html, assets=True)
