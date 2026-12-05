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
const state = { report: null, group: '', metric: 'cycles', sort: null, descending: false };

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function setCommit(id, repository, commit, label) {
  const link = byId(id);
  link.textContent = label || commit.slice(0, 12);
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
  const measurement = entry.metrics?.[state.metric]?.[key];
  return Number.isFinite(measurement) ? measurement : null;
}

function measure(entry, key) {
  const value = metricFor(entry, key);
  return value === null ? '—' : number.format(value / 100);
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
    if (entry.note) name.append(element('span', entry.note, 'row-note'));
    row.append(name, status, element('td', measure(entry, 'median_x100'), 'number'),
      element('td', measure(entry, 'p95_x100'), 'number'));
    tbody.append(row);
  }
  if (!rows.length) {
    const row = element('tr');
    const empty = element('td', '未找到匹配的基准项目。');
    empty.colSpan = 4;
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
