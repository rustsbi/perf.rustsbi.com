'use strict';

const byId = id => document.getElementById(id);
const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
const timestamp = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'short',
});
const metricNames = { cycles: '周期', instret: '指令', ns: 'ns' };
const groupNames = {
  baseline: '基线', base: 'BASE', time: 'TIME', spi: 'IPI', rfnc: 'RFENCE',
  hsm: 'HSM', scale: '多核扩展', pmu: 'PMU', trap: 'Trap',
};
const statuses = { PASS: '通过', HW_NATIVE: '硬件原生', DELEGATED_TO_S: 'S 态执行' };
const skipReasons = {
  extension_unsupported: '固件未提供此扩展',
  function_unsupported: '固件未提供此功能',
  no_usable_resource: '缺少可用测试资源',
};
const state = {
  report: null, baseline: new Map(), previous: new Map(), previousComparable: false,
  group: '', metric: 'cycles', sort: null, descending: false,
};

function benchmarkKey(entry) {
  return JSON.stringify([entry.id, entry.unit, entry.parallel]);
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
    const name = group ? groupNames[group] || group.toUpperCase() : '全部基准';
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
  const measurement = entry?.metrics?.[state.metric]?.[key];
  return Number.isFinite(measurement) ? measurement : null;
}

function measure(entry, key) {
  const value = metricFor(entry, key);
  return value === null ? '—' : number.format(value / 100);
}

function cycleDelta(entry, baseline, referenceLabel) {
  if (state.metric !== 'cycles') return null;
  const current = metricFor(entry, 'median_x100');
  const reference = metricFor(baseline, 'median_x100');
  if (current === null || reference === null || reference <= 0) return null;
  const delta = Math.round((current / reference - 1) * 1000) / 10;
  const sign = delta < 0 ? '−' : delta > 0 ? '+' : '';
  const tone = delta < 0 ? ' delta-faster' : delta > 0 ? ' delta-slower' : '';
  const change = element('span', '(' + sign + number.format(Math.abs(delta)) + '%)', 'delta' + tone);
  change.title = '相对' + referenceLabel + '的中位数周期变化';
  return change;
}

function comparisonCell(reference, change) {
  const text = metricFor(reference, 'median_x100') === null
    ? '—'
    : measure(reference, 'median_x100') + ' / ' + measure(reference, 'p95_x100');
  const cell = element('td', text, 'number');
  if (change) cell.append(change);
  return cell;
}

function showPreviousDay(report) {
  const previous = report.previousDay;
  const note = byId('previous-note');
  if (!previous) {
    note.textContent = '前一日暂无成功的基准记录。';
    return;
  }
  const fields = ['qemuCommit', 'qemuVersion', 'mbenchCommit', 'machine', 'bootMode', 'hartCount', 'profile'];
  state.previous = new Map(previous.benchmarks.map(entry => [benchmarkKey(entry), entry]));
  state.previousComparable = fields.every(field => previous[field] === report[field]);
  note.textContent = '前一日基准：' + previous.runDate + '（北京时间）'
    + (state.previousComparable ? '。' : '。测试配置有变化，仅显示原始测量值。');
}

function renderRows() {
  const query = byId('search').value.trim().toLowerCase();
  const rows = state.report.benchmarks.filter(entry =>
    (!state.group || entry.group === state.group)
    && [entry.id, entry.group, entry.status, entry.note].some(value => value?.toLowerCase().includes(query))
  );
  if (state.sort) {
    rows.sort((first, second) => {
      const a = metricFor(first, state.sort);
      const b = metricFor(second, state.sort);
      if (a === null) return Number(b !== null);
      if (b === null) return -1;
      return state.descending ? b - a : a - b;
    });
  }
  for (const [id, key] of [['median-header', 'median_x100'], ['p95-header', 'p95_x100']]) {
    const heading = byId(id);
    if (state.sort === key) heading.setAttribute('aria-sort', state.descending ? 'descending' : 'ascending');
    else heading.removeAttribute('aria-sort');
  }
  byId('median-unit').textContent = metricNames[state.metric];
  byId('p95-unit').textContent = metricNames[state.metric];

  const tbody = byId('benchmarks');
  tbody.replaceChildren();
  for (const entry of rows) {
    const row = element('tr');
    const name = element('td');
    const status = element('td');
    name.append(element('code', entry.id));
    const kind = statuses[entry.status];
    status.append(element('span', kind || (entry.status.startsWith('SKIP') ? '跳过' : entry.status),
      'status-label ' + (kind ? 'status-effective' : 'status-skipped')));
    if (!kind) status.title = entry.status;
    const note = skipReasons[entry.skipReason] || entry.skipReason || entry.note;
    if (note) name.append(element('span', note, 'row-note'));
    const key = benchmarkKey(entry);
    const baseline = state.baseline.get(key);
    const previous = state.previous.get(key);
    const median = element('td', measure(entry, 'median_x100'), 'number');
    const baselineDelta = cycleDelta(entry, baseline, ' OpenSBI ');
    if (baselineDelta) median.append(baselineDelta);
    const previousDelta = state.previousComparable ? cycleDelta(entry, previous, '前一日') : null;
    row.append(name, status, median, element('td', measure(entry, 'p95_x100'), 'number'),
      comparisonCell(baseline), comparisonCell(previous, previousDelta));
    tbody.append(row);
  }
  if (!rows.length) {
    const row = element('tr');
    const empty = element('td', '未找到匹配的基准项目。');
    empty.colSpan = 6;
    row.append(empty);
    tbody.append(row);
  }
  byId('table-note').textContent = '显示 ' + rows.length + ' / ' + state.report.summary.total + ' 项';
}

function showReport(report) {
  const date = new Date(report.finishedAt);
  if (report.schemaVersion !== 1 || !Array.isArray(report.benchmarks) || !Number.isFinite(date.valueOf())) {
    throw new Error('Invalid benchmark report');
  }
  state.report = report;
  state.baseline = new Map((report.openSbi?.benchmarks || []).map(entry => [benchmarkKey(entry), entry]));
  byId('opensbi-version').textContent = report.openSbi?.version?.replace(/^OpenSBI\s+/, '') || '—';
  if (/^[0-9a-f]{40}$/.test(report.openSbi?.commit || '')) {
    setCommit('opensbi-commit', 'riscv-software-src/opensbi', report.openSbi.commit);
    byId('opensbi-commit').hidden = false;
  }
  const format = report.qemuVersion.match(/\bversion\s+([\d.]+)/i);
  const qemuLabel = (format ? format[1] + ' · ' : '') + report.qemuCommit.slice(0, 8);
  byId('run-subtitle').textContent = timestamp.format(date) + ' 北京时间 · QEMU ' + report.machine
    + ' · ' + report.bootMode + ' · ' + report.profile;
  byId('total').textContent = report.summary.total;
  byId('effective').textContent = report.summary.passed + report.summary.native + report.summary.delegated;
  byId('skipped').textContent = report.summary.skipped;
  byId('harts').textContent = report.hartCount;
  setCommit('rustsbi-commit', 'rustsbi/rustsbi', report.rustsbiCommit);
  setCommit('mbench-commit', 'rustsbi/mbench', report.mbenchCommit);
  setCommit('qemu-commit', 'processmission/qemu', report.qemuCommit, qemuLabel);
  const build = new URL(report.buildUrl);
  if (build.origin === 'https://cnb.cool' && build.pathname.startsWith('/rustsbi/rustsbi/-/build/logs/')) {
    byId('build-link').href = build.href;
  }
  showPreviousDay(report);
  createGroups(report.benchmarks);
  selectGroup('');
  byId('group-navigation').hidden = false;
  byId('results').hidden = false;
}

byId('search').addEventListener('input', renderRows);
byId('group-select').addEventListener('change', event => selectGroup(event.target.value));
byId('metrics').addEventListener('click', event => {
  const metric = event.target.dataset.metric;
  if (!metric) return;
  state.metric = metric;
  for (const button of byId('metrics').children) {
    button.setAttribute('aria-pressed', String(button.dataset.metric === metric));
  }
  renderRows();
});
for (const button of document.querySelectorAll('[data-sort]')) {
  button.addEventListener('click', () => {
    state.descending = state.sort === button.dataset.sort && !state.descending;
    state.sort = button.dataset.sort;
    renderRows();
  });
}

fetch('./latest.json', { cache: 'no-store' })
  .then(response => {
    if (!response.ok) throw new Error('Benchmark report unavailable');
    return response.json();
  })
  .then(showReport)
  .catch(() => {
    byId('run-subtitle').textContent = 'CNB 每日 mbench 基准测试';
    const notice = byId('load-error');
    notice.textContent = '暂时无法读取测试结果。你可以刷新页面，或查看 CNB 构建日志。';
    notice.hidden = false;
  });
