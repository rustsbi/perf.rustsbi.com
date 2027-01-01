import { createOverview } from './charts.js';
import { unpack } from './inline-report.js';
import {
  benchmarkKey, formatMeasurement, formatPercent, measurement, metricNames,
  roundedPercent, sameConfiguration,
} from './metrics.js';

const byId = id => document.getElementById(id);
const timestamp = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'short',
});
const groupNames = {
  baseline: '基线', base: 'BASE', time: 'TIME', spi: 'IPI', rfnc: 'RFENCE',
  hsm: 'HSM', scale: '多核扩展', pmu: 'PMU', trap: 'Trap',
};
const crossHartCases = new Set([
  'spi/send_ipi.one', 'spi/send_ipi.all', 'spi/pingpong',
  'rfnc/fence_i.all', 'rfnc/sfence_vma.page.all', 'rfnc/sfence_vma.range.all',
  'rfnc/sfence_vma.all', 'rfnc/sfence_vma_asid.page.all', 'rfnc/sfence_vma_asid.all',
  'rfnc/hfence_gvma', 'rfnc/hfence_gvma_vmid', 'rfnc/hfence_vvma', 'rfnc/hfence_vvma_asid',
  'hsm/start_stop', 'hsm/suspend.retentive', 'hsm/suspend.non_retentive',
]);
const statuses = { PASS: '通过', HW_NATIVE: '硬件原生', DELEGATED_TO_S: 'S 态执行' };
const skipReasons = {
  extension_unsupported: '固件未提供此扩展',
  function_unsupported: '固件未提供此功能',
  no_usable_resource: '缺少可用测试资源',
};
const state = {
  report: null, rows: [], baseline: new Map(), previous: new Map(), comparison: new Map(),
  group: '', metric: 'cycles', sort: null, descending: false,
};
let renderOverview;

function groupLabel(group) {
  return group ? groupNames[group] || group.toUpperCase() : '全部基准';
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function setCommit(id, repository, commit, label) {
  const link = byId(id);
  link.textContent = label || commit.slice(0, 8);
  link.href = 'https://github.com/' + repository + '/commit/' + encodeURIComponent(commit);
  link.title = commit;
}

function selectGroup(group) {
  state.group = group;
  byId('group-select').value = group;
  for (const button of byId('groups').children) {
    button.setAttribute('aria-pressed', String(button.dataset.group === group));
  }
  renderRows();
}

function createGroups(benchmarks) {
  const counts = new Map([['', benchmarks.length]]);
  for (const entry of benchmarks) counts.set(entry.group, (counts.get(entry.group) || 0) + 1);
  const buttons = byId('groups');
  const select = byId('group-select');
  for (const [group, count] of counts) {
    const name = groupLabel(group);
    const button = element('button');
    button.type = 'button';
    button.dataset.group = group;
    button.append(element('span', name), element('span', count, 'group-count'));
    button.addEventListener('click', () => selectGroup(group));
    const option = element('option', name);
    option.value = group;
    buttons.append(button);
    select.append(option);
  }
}

function metricFor(entry, key) {
  return measurement(entry, state.metric, key);
}

function measure(entry, key) {
  return formatMeasurement(metricFor(entry, key));
}

function medianChange(ratio, label, spread) {
  const delta = roundedPercent(ratio);
  const line = element('div', undefined, 'relative-change');
  const change = element('span', formatPercent(delta), 'delta');
  if (delta < 0) change.classList.add('delta-faster');
  if (delta > 0) change.classList.add('delta-slower');
  if (spread && Number.isFinite(spread.q1Delta) && Number.isFinite(spread.q3Delta)) {
    const q1 = formatPercent(roundedPercent(spread.q1Delta));
    const q3 = formatPercent(roundedPercent(spread.q3Delta));
    line.title = '配对变化的四分位范围 ' + q1 + ' 至 ' + q3;
  }
  line.append(element('span', label), change);
  return line;
}

function columnValue(entry, column) {
  if (column === 'opensbi-change') return metricFor(entry, 'openSbiDelta');
  if (column === 'previous-change') {
    if (!state.report.comparisonBaseline) return metricFor(entry, 'previousDelta');
    const delta = entry.pairedMetrics?.[state.metric]?.medianDelta;
    return Number.isFinite(delta) ? delta : null;
  }
  return metricFor(entry, column);
}

function comparisonCell(reference) {
  if (reference?.status === 'MIXED') return element('td', '状态不一致', 'number');
  if (reference?.status === 'FAIL') return element('td', '失败', 'number');
  const text = metricFor(reference, 'median_x100') === null
    ? '—'
    : measure(reference, 'median_x100') + ' / ' + measure(reference, 'p95_x100');
  return element('td', text, 'number');
}

function showPreviousDay(report) {
  const previous = report.previousDay ?? report.revisionBaseline;
  const note = byId('previous-note');
  if (!previous) {
    note.textContent = '前一日暂无成功的基准记录。';
    return;
  }
  state.previous = new Map(previous.benchmarks.map(entry => [benchmarkKey(entry), entry]));
  note.textContent = '前一日基准：' + (previous.revisionDate ?? previous.runDate) + '（北京时间）'
    + (sameConfiguration(previous, report) ? '。' : '。两日测试配置不同，变化幅度包含环境差异。');
}

function configureComparison(report) {
  const baseline = report.comparisonBaseline;
  state.comparison = baseline
    ? new Map(baseline.benchmarks.map(entry => [benchmarkKey(entry), entry]))
    : state.previous;
  if (!baseline) return;
  byId('comparison-caption').textContent = '同次基准对比';
  const sort = document.querySelector('[data-sort="previous-change"]');
  sort.setAttribute('aria-label', '按同次基准配对百分比排序');
  byId('comparison-faster').textContent = '较同次基准提升';
  byId('comparison-slower').textContent = '较同次基准下降';
  const repeat = report.sampling.boots;
  const note = byId('paired-note');
  note.hidden = false;
  note.textContent =
    '基准提交 ' + baseline.rustsbiCommit.slice(0, 8)
    + '，每版启动 ' + repeat + ' 次。变化百分比取配对比值的中位数，'
    + '表中的中位数与 P95 均为每轮对应指标的中位数。';
}

function benchmarkRowId(entry) {
  return 'benchmark-' + encodeURIComponent(benchmarkKey(entry));
}

function jumpToBenchmark(entry) {
  const target = benchmarkRowId(entry);
  if (!byId(target)) {
    byId('search').value = '';
    byId('change-filter').value = '';
    selectGroup(entry.group);
  }
  const row = byId(target);
  if (!row) return;
  document.querySelector('.benchmark-selected')?.classList.remove('benchmark-selected');
  row.classList.add('benchmark-selected');
  row.tabIndex = -1;
  row.focus({ preventScroll: true });
  row.scrollIntoView({ block: 'center', inline: 'nearest' });
}

function renderRows() {
  const query = byId('search').value.trim().toLowerCase();
  const [comparison, sign] = byId('change-filter').value.split(':');
  const direction = Number(sign);
  const rows = state.rows.filter(entry =>
    (!state.group || entry.group === state.group)
    && [entry.id, entry.group, entry.status, entry.note].some(value => value?.toLowerCase().includes(query))
    && (!comparison || Math.sign(roundedPercent(columnValue(entry, comparison)) ?? 0) === direction)
  );
  if (state.sort) {
    rows.sort((first, second) => {
      const a = columnValue(first, state.sort);
      const b = columnValue(second, state.sort);
      if (a === null) return Number(b !== null);
      if (b === null) return -1;
      return state.descending ? b - a : a - b;
    });
  }
  for (const button of document.querySelectorAll('[data-sort]')) {
    const heading = button.closest('th');
    if (state.sort === button.dataset.sort) {
      heading.setAttribute('aria-sort', state.descending ? 'descending' : 'ascending');
    }
    else heading.removeAttribute('aria-sort');
  }
  byId('median-unit').textContent = metricNames[state.metric];
  byId('p95-unit').textContent = metricNames[state.metric];

  const tbody = byId('benchmarks');
  tbody.replaceChildren();
  for (const entry of rows) {
    const row = element('tr');
    row.id = benchmarkRowId(entry);
    const name = element('td');
    const parallel = element('td', entry.parallel ?? '—', 'number');
    const status = element('td');
    name.append(element('code', entry.id));
    if (crossHartCases.has(entry.id) || (entry.id === 'scale/sfence_vma' && entry.parallel > 1)) {
      parallel.append(element('span', '跨核', 'row-note'));
    }
    const kind = statuses[entry.status];
    const label = entry.status === 'MIXED' ? '状态不一致' : entry.status === 'NOT_RUN' ? '未运行' : entry.status.startsWith('SKIP') ? '跳过' : entry.status;
    status.append(element('span', kind || label,
      'status-label ' + (kind ? 'status-effective' : 'status-skipped')));
    if (!kind) status.title = entry.status;
    const note = skipReasons[entry.skipReason] || entry.skipReason || entry.note;
    if (note) name.append(element('span', note, 'row-note'));
    const key = benchmarkKey(entry);
    const baseline = state.baseline.get(key);
    const reference = state.comparison.get(key);
    const paired = Boolean(state.report.comparisonBaseline);
    const median = element('td', measure(entry, 'median_x100'), 'number');
    median.append(
      medianChange(columnValue(entry, 'opensbi-change'), '对 OpenSBI'),
      medianChange(columnValue(entry, 'previous-change'),
        paired ? '对同次基准' : '对前一日',
        paired ? entry.pairedMetrics?.[state.metric] : null),
    );
    row.append(name, parallel, status, median, element('td', measure(entry, 'p95_x100'), 'number'),
      board && !baseline ? element('td', state.report.openSbi ? '未运行' : '—', 'number') : comparisonCell(baseline), comparisonCell(reference));
    tbody.append(row);
  }
  if (!rows.length) {
    const row = element('tr');
    const empty = element('td', '未找到匹配的基准项目。');
    empty.colSpan = 7;
    row.append(empty);
    tbody.append(row);
  }
  byId('table-note').textContent = '显示 ' + rows.length + ' / ' + state.rows.length + ' 项';
}

function showReport(report) {
  const date = new Date(report.finishedAt);
  if (report.machine !== machine || report.schemaVersion !== 1 || !Array.isArray(report.benchmarks) || !Number.isFinite(date.valueOf())) {
    throw new Error('Invalid benchmark report');
  }
  state.report = report;
  state.baseline = new Map((report.openSbi?.benchmarks || []).map(entry => [benchmarkKey(entry), entry]));
  state.rows = [...report.benchmarks];
  if (board) {
    const current = new Set(state.rows.map(benchmarkKey));
    for (const [key, { id, group, unit, parallel }] of state.baseline) {
      if (!current.has(key)) state.rows.push({ id, group, unit, parallel, status: 'NOT_RUN' });
    }
  }
  byId('opensbi-version').textContent = report.openSbi?.version?.replace(/^OpenSBI\s+/, '') || '—';
  if (/^[0-9a-f]{40}$/.test(report.openSbi?.commit || '')) {
    setCommit('opensbi-commit', platform === 'k3-board' ? 'spacemit-com/opensbi' : 'riscv-software-src/opensbi', report.openSbi.commit);
    byId('opensbi-commit').hidden = false;
  }
  const target = board ? boardLabel : 'QEMU ' + report.machine + (k3 ? ' (X100 +PMP)' : '');
  byId('run-subtitle').textContent = timestamp.format(date) + ' 北京时间 · ' + target
    + ' · ' + report.bootMode + ' · ' + report.profile;
  byId('total').textContent = state.rows.length;
  byId('effective').textContent = report.summary.passed + report.summary.native + report.summary.delegated;
  byId('skipped').textContent = report.summary.skipped;
  byId('harts').textContent = report.hartCount;
  setCommit('rustsbi-commit', 'rustsbi/rustsbi', report.rustsbiCommit);
  setCommit('mbench-commit', 'rustsbi/mbench', report.mbenchCommit);
  if (board) {
    byId('qemu-revision').hidden = true;
    byId('timing-note').textContent = meles
      ? 'TH1520 搭载四个玄铁 C910 核，时基为 3 MHz。该实板未实现 PMP，测试固件不提供 PMP 隔离。'
      : k230
      ? '通过 CPU0 调试串口加载，在玄铁 C908 单核上运行 RV64 quick 测试，时基为 27 MHz。'
      : d1
      ? '通过串口加载，在玄铁 C906 单核上运行 RV64 quick 测试，时基为 24 MHz。'
      : eic
      ? '通过串口加载，在四核 SiFive P550 上运行 quick 测试。L3 保留上电配置，启用 1 路（256 KiB）。'
      : neko
      ? `串口加载到内存，在玄铁 C907 单核上运行 ${rv32 ? 'RV32' : 'RV64'} quick 测试。`
      : k1
      ? '串口加载，使用适配 K1 的 mbench。两种固件的设备树仅串口配置不同。8 hart 为板上配置，实际参与数视从核启动情况而定。'
      : '每次测试后断电，实测耗时可能受板上频率和温度变化影响。';
    const note = byId('board-note');
    byId('board-details').hidden = false;
    if (!report.openSbi) {
      byId('opensbi-version').textContent = '暂无数据';
      document.querySelectorAll('[value^="opensbi-change"], [data-sort="opensbi-change"], .series-opensbi')
        .forEach(control => { control.hidden = true; });
      note.textContent = `RustSBI 单次实测，共 ${report.summary.total} 项，失败 ${report.summary.failed} 项。暂无 OpenSBI 对照。`;
    } else {
      const boots = report.sampling?.boots ?? 1;
      const sampling = boots > 1
        ? `两种固件各预热 1 次，再交错测量 ${boots} 轮。中位数和 P95 分别取各轮对应指标的中位数。`
        : '两种固件各运行一次。';
      const describe = (name, summary) => `${name} 共 ${summary.total} 项，失败 ${summary.failed} 项`
        + (summary.mixed ? `，跨轮状态不一致 ${summary.mixed} 项` : '') + '。';
      const source = meles && report.source === 'ci1' ? 'CI1 实板串口实测。' : k230 && report.source === 'local' ? '本机串口实测。' : '';
      note.textContent = source + sampling + describe('RustSBI', report.summary) + describe('OpenSBI', report.openSbi.summary)
        + '缺失或状态不一致的项目不参与比较。';
    }
    if (k1 && Object.values(report.sampling?.runs ?? {}).some(run => run.summary?.quarantine_warnings)) {
      note.textContent += '本轮出现 hart 隔离警告，请结合串口记录解读多核结果。';
    }
  } else {
    const format = report.qemuVersion.match(/\bversion\s+([\d.]+)/i);
    const qemuLabel = (format ? format[1] + ' · ' : '') + report.qemuCommit.slice(0, 8);
    setCommit('qemu-commit', 'processmission/qemu', report.qemuCommit, qemuLabel);
  }
  const build = report.buildUrl && new URL(report.buildUrl);
  if (!build) byId('build-link').hidden = true;
  if (build?.origin === 'https://cnb.cool' && build.pathname.startsWith('/rustsbi/rustsbi/-/build/logs/')) {
    byId('build-link').href = build.href;
  }
  const capture = report.sampling?.captureArchive;
  if (/^\d{4}-\d{2}-\d{2}$/.test(report.runDate) && capture === `raw/${report.runDate}.tar.gz`) {
    const download = byId('capture-download');
    const branch = v821 ? 'perf-avaota-f1-board-results' : board ? `perf-${machine}-results` : k3 ? 'perf-k3-results' : 'perf-results';
    download.href = board && !build ? `/${machine}/${capture}` : 'https://cnb.cool/rustsbi/rustsbi/-/git/raw/' + branch + '/' + capture;
    download.hidden = false;
  }
  showPreviousDay(report);
  configureComparison(report);
  createGroups(state.rows);
  selectGroup('');
  byId('group-navigation').hidden = false;
  byId('results').hidden = false;
  renderOverview = createOverview(report, state.baseline, state.previous, groupLabel, jumpToBenchmark, dataRoot);
  renderOverview(state.metric);
}

const sidebarToggle = byId('sidebar-toggle');
sidebarToggle.addEventListener('click', () => {
  const collapsed = document.body.classList.toggle('sidebar-collapsed');
  byId('sidebar').hidden = collapsed;
  const label = collapsed ? '显示侧栏' : '隐藏侧栏';
  sidebarToggle.setAttribute('aria-expanded', String(!collapsed));
  sidebarToggle.setAttribute('aria-label', label);
  sidebarToggle.title = label;
});
sidebarToggle.hidden = false;

byId('search').addEventListener('input', renderRows);
byId('group-select').addEventListener('change', event => selectGroup(event.target.value));
byId('change-filter').addEventListener('change', renderRows);
const metricButtons = document.querySelectorAll('[data-metric]');
for (const button of metricButtons) {
  button.addEventListener('click', () => {
    state.metric = button.dataset.metric;
    for (const option of metricButtons) {
      option.setAttribute('aria-pressed', String(option.dataset.metric === state.metric));
    }
    renderRows();
    renderOverview(state.metric);
  });
}
for (const button of document.querySelectorAll('[data-sort]')) {
  button.addEventListener('click', () => {
    state.descending = state.sort === button.dataset.sort && !state.descending;
    state.sort = button.dataset.sort;
    renderRows();
  });
}

const embedded = byId('dashboard-summary');
// The bundled page includes the logo only once, as its favicon.
if (embedded) document.querySelector('.brand img').src = document.querySelector('link[rel="icon"]').href;
// Only an unbundled local preview needs to select a report from the query string.
const requested = !embedded && new URLSearchParams(location.search).get('machine');
const platform = embedded?.dataset.platform || (requested && [...document.querySelectorAll('.platforms a')]
  .some(link => new URL(link.href).searchParams.get('machine') === requested) ? requested : 'k3-board');
const k3 = platform === 'qemu-k3-pico-itx';
const k1 = platform === 'k1-board';
const rv32 = platform === 'f101-rv32-board';
const neko = rv32 || platform === 'f101-board';
const eic = platform === 'eic7700x-board';
const d1 = platform === 'd1-board';
const k230 = platform === 'k230-board';
const v821 = platform === 'v821-board';
const meles = platform === 'meles-board';
const board = meles || v821 || k230 || d1 || eic || neko || k1 || platform === 'k3-board';
const boardLabel = meles ? '玄铁 TH1520 实板 · Milk-V Meles' : v821 ? '全志 V821 实板 · Avaota F1' : k230 ? '嘉楠 K230 实板 · 01Studio CanMV CPU0' : d1 ? '全志 D1 实板 · LCPI D1 V1.3' : eic ? 'ESWIN EIC7700X 实板 · EBC7700' : neko ? `全志 F101 ${rv32 ? 'RV32' : 'RV64'} 实板 · Yuzuki Neko` : k1 ? 'SpacemiT K1 实板 · MUSE Card V20' : 'SpacemiT K3 实板';
const machine = board ? platform : k3 ? 'k3-pico-itx' : 'virt';
const dataRoot = board ? `/${machine}/` : k3 ? '/k3/' : '/';
byId(machine).setAttribute('aria-current', 'page');
byId('raw-report').href = dataRoot + 'latest.json';
if (embedded && ['/', '/index.html', '/sbi/', '/sbi/index.html'].includes(location.pathname)) {
  // The home document already contains this board. Do not request it a second time.
  history.replaceState(null, '', byId(machine).href + location.hash);
}

async function loadReport() {
  if (embedded) return unpack(JSON.parse(embedded.textContent));
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(dataRoot + 'summary.json?v=2', { signal: controller.signal });
    if (!response.ok) throw new Error('Benchmark report unavailable');
    return await response.json();
  } finally {
    clearTimeout(timeout);
  }
}

if (byId(machine).dataset.pending) {
  byId('run-subtitle').textContent = boardLabel;
  byId('raw-report').hidden = true;
  const notice = byId('load-error');
  notice.textContent = '正在等待首份通过校验的 mbench 实板报告。CNB 每日测试完成后，此处将展示 RustSBI 和 OpenSBI 的对比结果。';
  notice.hidden = false;
} else loadReport()
  .then(showReport)
  .catch(error => {
    byId('run-subtitle').textContent = board ? boardLabel : k3 ? 'QEMU SpacemiT K3 · k3-pico-itx' : 'CNB 每日 mbench 基准测试';
    const notice = byId('load-error');
    notice.textContent = error.name === 'AbortError' ? '读取测试结果超时。' : board ? `暂时没有可用的 ${boardLabel} 报告。` : k3
      ? '暂时没有可用的 K3 报告。请查看 K3 构建日志，或切换到 QEMU virt。'
      : '暂时无法读取测试结果。你可以刷新页面，或查看 CNB 构建日志。';
    const retry = element('a', '重新加载');
    retry.href = byId(machine).href;
    notice.append(' ', retry);
    notice.hidden = false;
  });
