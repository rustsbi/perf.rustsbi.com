import {
  benchmarkKey, formatMeasurement, formatPercent, measurement, metricNames,
  roundedPercent, sameConfiguration,
} from './metrics.js';

const byId = id => document.getElementById(id);
const dayMilliseconds = 86400000;
const featured = new Map([
  ['base/get_spec_version', 1], ['time/set_timer', 1], ['hsm/get_status', 1],
]);
const series = [
  { id: 'current', label: 'RustSBI', color: '#2869b3' },
  { id: 'opensbi', label: 'OpenSBI', color: '#4f776a' },
  { id: 'previous', label: '前一日', color: '#89818d' },
];
const trendSeries = series.slice(0, 2);
const axisNumber = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 2 });

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function index(entries = []) {
  return new Map(entries.map(entry => [benchmarkKey(entry), entry]));
}

function isDated(report) {
  return /^\d{4}-\d{2}-\d{2}$/.test(report?.runDate) && Number.isFinite(Date.parse(report.runDate));
}

function qemuLabel(report) {
  const version = report.qemuVersion?.match(/\bversion\s+([\d.]+)/i)?.[1];
  return [version, report.qemuCommit?.slice(0, 8)].filter(Boolean).join(' · ');
}

function showTooltip(target, title, details) {
  const tooltip = byId('chart-tooltip');
  const lines = element('dl');
  for (const [key, value] of details) {
    if (value) lines.append(element('dt', key), element('dd', value));
  }
  tooltip.replaceChildren(element('strong', title), lines);
  tooltip.hidden = false;
  const anchor = target.getBoundingClientRect();
  const width = tooltip.offsetWidth;
  const height = tooltip.offsetHeight;
  const left = Math.max(8, Math.min(innerWidth - width - 8, (anchor.left + anchor.right - width) / 2));
  const top = anchor.bottom + height + 8 < innerHeight ? anchor.bottom + 6 : Math.max(8, anchor.top - height - 6);
  tooltip.style.inset = `${top}px auto auto ${left}px`;
}

function hideTooltip() {
  byId('chart-tooltip').hidden = true;
}

function configurationDetails(run, benchmark) {
  return [
    ['并行', `${benchmark.parallel} hart`],
    run.machine === 'meles-board' ? ['实板', '玄铁 TH1520 Milk-V Meles'] :
    run.machine === 'eic7700x-board' ? ['实板', 'ESWIN EIC7700X EBC7700'] :
    run.machine === 'k230-board' ? ['实板', '嘉楠 K230 01Studio CanMV CPU0'] :
    run.machine === 'v821-board' ? ['实板', '全志 V821 Avaota F1'] :
    run.machine === 'd1-board' ? ['实板', '全志 D1 LCPI D1 V1.3'] :
    run.machine === 'f101-board' ? ['实板', '全志 F101 RV64 Yuzuki Neko'] :
    run.machine === 'f101-rv32-board' ? ['实板', '全志 F101 RV32 Yuzuki Neko'] :
    run.machine === 'k1-board' ? ['实板', 'SpacemiT K1 MUSE Card V20'] :
    run.machine === 'k3-board' ? ['实板', 'SpacemiT K3'] : ['QEMU', qemuLabel(run)],
    ['配置', [run.machine, run.bootMode, run.profile, run.hartCount && `${run.hartCount} hart`].filter(Boolean).join(' · ')],
    ['mbench', run.mbenchCommit?.slice(0, 8)],
  ];
}

function tooltipValue(entry, metric, key) {
  const value = measurement(entry, metric, key);
  return value === null ? '—' : formatMeasurement(value) + ' ' + metricNames[metric];
}

function attachTooltip(target, title, details, anchor = target) {
  const show = () => showTooltip(anchor, title, details);
  target.addEventListener('focus', show);
  target.addEventListener('blur', hideTooltip);
  target.addEventListener('pointerenter', show);
  target.addEventListener('pointerleave', () => {
    if (target !== document.activeElement) hideTooltip();
  });
  target.addEventListener('keydown', event => {
    if (event.key === 'Escape') hideTooltip();
  });
  return show;
}

function axisStep(maximum) {
  const power = 10 ** Math.floor(Math.log10(maximum / 4));
  return ([1, 2, 2.5, 5, 10].find(step => maximum <= 4 * step * power) ?? 10) * power;
}

function drawLines(lines) {
  const canvas = byId('trend-lines');
  const bounds = canvas.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return;
  const scale = window.devicePixelRatio || 1;
  canvas.width = Math.round(bounds.width * scale);
  canvas.height = Math.round(bounds.height * scale);
  const context = canvas.getContext('2d');
  if (!context) return;
  for (const { style, points } of lines) {
    // Stroke in CSS pixels so line weight stays uniform on resize and high-DPI screens.
    context.save();
    context.scale(scale, scale);
    context.strokeStyle = style.color;
    context.lineWidth = 1.8;
    context.setLineDash(style.id === 'opensbi' ? [5, 4] : []);
    context.beginPath();
    for (let i = 1; i < points.length; i++) {
      const from = points[i - 1];
      const to = points[i];
      if (!from || !to || to.day - from.day !== dayMilliseconds || !sameConfiguration(from.run, to.run)) continue;
      context.moveTo(from.x * bounds.width / 100, from.y * bounds.height / 100);
      context.lineTo(to.x * bounds.width / 100, to.y * bounds.height / 100);
    }
    context.stroke();
    context.restore();
  }
}

export function createOverview(report, opensbi, previous, labelGroup, jumpToBenchmark, dataRoot) {
  const barScope = byId('bar-scope');
  const historySelect = byId('history-benchmark');
  const bars = byId('comparison-bars');
  const all = index(report.benchmarks);
  const featuredEntries = [...featured].map(([id, parallel]) =>
    report.benchmarks.find(entry => entry.id === id && entry.parallel === parallel)).filter(Boolean);
  barScope.add(new Option('代表基准', ''));
  barScope.add(new Option('全部基准', '*'));
  for (const group of new Set(report.benchmarks.map(entry => entry.group))) {
    barScope.add(new Option(labelGroup(group), group));
  }
  for (const [key, entry] of all) {
    historySelect.add(new Option(`${entry.id} · ${entry.parallel} hart`, key));
    // The base extension also works on platforms with only one hart.
    if (entry.id === 'base/get_spec_version' && entry.parallel === 1) historySelect.value = key;
  }

  const days = new Map();
  function addDay(run) {
    if (isDated(run) && run.machine === report.machine && Array.isArray(run.benchmarks)) {
      days.set(run.runDate, { run, current: index(run.benchmarks), opensbi: index(run.openSbi?.benchmarks) });
    }
  }
  addDay(report.previousDay);
  addDay(report);
  let metric = 'cycles';
  let lines = [];
  const historyCache = new Map();
  if (report.defaultTrend) {
    const { benchmark, reports } = report.defaultTrend;
    historyCache.set(JSON.stringify(benchmark), reports);
    reports.forEach(addDay);
  }
  let historyRequested = false;
  let historyLoading = false;
  let historyFailed = false;
  let pending;

  async function selectTrend() {
    pending?.abort();
    days.clear();
    addDay(report.previousDay);
    addDay(report);
    const key = historySelect.value;
    const trend = all.get(key)?.trend;
    const cached = historyCache.get(key);
    historyLoading = historyRequested && !cached && /^[0-9a-f]{16}$/.test(trend);
    historyFailed = false;
    if (cached) cached.forEach(addDay);
    renderTrend();
    if (!historyLoading) return;

    const controller = new AbortController();
    pending = controller;
    try {
      const response = await fetch(dataRoot + 'trends/' + trend + '.json', { signal: controller.signal });
      if (!response.ok) throw new Error('Trend unavailable');
      const history = await response.json();
      if (controller.signal.aborted) return;
      if (history.latestDay !== report.runDate || JSON.stringify(history.benchmark) !== key
          || !Array.isArray(history.reports)) throw new Error('Mismatched trend');
      history.reports.forEach(addDay);
      historyCache.set(key, history.reports);
    } catch {
      if (controller.signal.aborted) return;
      historyFailed = true;
    }
    pending = undefined;
    historyLoading = false;
    renderTrend();
  }

  function renderBars() {
    const scope = barScope.value;
    const entries = scope === '*' ? report.benchmarks
      : scope ? report.benchmarks.filter(entry => entry.group === scope)
        : (featuredEntries.length ? featuredEntries : report.benchmarks).slice(0, 3);
    bars.replaceChildren();
    bars.classList.toggle('bars-scroll', Boolean(scope));
    if (scope) bars.tabIndex = 0;
    else bars.removeAttribute('tabindex');
    for (const entry of entries) {
      const key = benchmarkKey(entry);
      const samples = [entry, opensbi.get(key), previous.get(key)];
      const values = samples.map(sample => measurement(sample, metric, 'median_x100'));
      if (values.every(value => value === null)) continue;
      const max = Math.max(0, ...values);
      const group = element('div', undefined, 'bar-group');
      const heading = element('h4');
      heading.append(element('code', entry.id), element('span', `${entry.parallel} hart`));
      group.append(heading);

      for (const [i, style] of series.entries()) {
        if (style.id === 'opensbi' && !report.openSbi) continue;
        const value = values[i];
        const row = element(value === null ? 'div' : 'button', undefined, `bar-row series-${style.id}`);
        const track = element('span', undefined, 'bar-track');
        if (value !== null) {
          const fill = element('span', undefined, 'bar-fill');
          fill.style.width = (max > 0 ? 100 * value / max : 0) + '%';
          track.append(fill);
        }
        const delta = i === 0 ? null : roundedPercent(measurement(entry, metric,
          style.id === 'opensbi' ? 'openSbiDelta' : 'previousDelta'));
        const change = element('span', i === 0 || delta === null ? '' : formatPercent(delta), 'bar-change');
        if (delta < 0) change.classList.add('delta-faster');
        if (delta > 0) change.classList.add('delta-slower');
        const text = formatMeasurement(value);
        const barValue = value !== null && text.length > 10 ? axisNumber.format(value / 100) : text;
        row.append(element('span', style.label, 'bar-label'), track,
          element('span', barValue, 'bar-value'), change);
        if (value !== null) {
          row.type = 'button';
          row.dataset.benchmark = key;
          row.setAttribute('aria-label', `${entry.id}，${entry.parallel} hart，${style.label}，${formatMeasurement(value)} ${metricNames[metric]}，查看结果`);
          const run = i === 2 ? (report.previousDay ?? report.revisionBaseline) : report;
          const commit = i === 1 ? report.openSbi?.commit : run.rustsbiCommit;
          attachTooltip(row, entry.id, [
            ['数据', style.label], ['日期', run.revisionDate ?? run.runDate],
            ['中位数', tooltipValue(samples[i], metric, 'median_x100')],
            ['P95', tooltipValue(samples[i], metric, 'p95_x100')],
            ['提交', commit?.slice(0, 8)], ...configurationDetails(run, entry),
          ]);
          row.addEventListener('click', () => {
            hideTooltip();
            historySelect.value = key;
            selectTrend();
            jumpToBenchmark(entry);
          });
        }
        group.append(row);
      }
      bars.append(group);
    }
    if (!bars.children.length) bars.append(element('p', '此范围暂无可绘制的测量值。', 'figure-note'));
    const environmentNote = report.previousDay && !sameConfiguration(report.previousDay, report)
      ? ' 两日配置不同，变化包含环境差异。' : '';
    byId('bar-note').textContent = `中位数（${metricNames[metric]}）越低越好。柱长在组内缩放，百分比为当前 RustSBI 相对基线的变化。选择柱条可查看结果。${environmentNote}`;
  }

  function renderTrend() {
    const key = historySelect.value;
    const entry = all.get(key);
    const ordered = [...days.values()].sort((a, b) => a.run.runDate.localeCompare(b.run.runDate));
    const dateValues = ordered.map(day => Date.parse(day.run.runDate));
    const first = dateValues[0];
    const last = dateValues.at(-1);
    const x = day => first === last ? 50 : 100 * (day - first) / (last - first);
    const points = byId('trend-points');
    const ticks = byId('trend-ticks');
    const dates = byId('trend-dates');
    const empty = byId('history-empty');
    const note = byId('history-note');
    const chart = byId('history-chart');
    points.replaceChildren();
    ticks.replaceChildren();
    dates.replaceChildren();
    byId('history-unit').textContent = `中位数（${metricNames[metric]}）`;
    lines = trendSeries.map(style => ({ style, points: ordered.map(({ run, ...benchmarks }, i) => {
      const sample = benchmarks[style.id].get(key);
      const value = measurement(sample, metric, 'median_x100');
      return value === null ? null : { run, sample, value, day: dateValues[i], x: x(dateValues[i]) };
    }) }));
    const values = lines.flatMap(line => line.points.filter(Boolean).map(point => point.value));
    chart.hidden = !values.length;
    empty.hidden = Boolean(values.length);
    empty.textContent = historyLoading ? '正在读取历史快照…' : '此基准暂无当前单位的历史数据。';
    note.textContent = values.length ? `${ordered[0].run.runDate} 至 ${ordered.at(-1).run.runDate}（北京时间） · 缺测或配置变更处断线。` : '';
    if (historyLoading && values.length) note.textContent += ' 正在读取历史快照…';
    if (historyFailed) note.textContent += ' 历史数据加载失败，仅显示本次报告中的数据。';
    if (!values.length) return;

    const step = axisStep(Math.max(100, ...values) * 1.1);
    const top = Math.ceil(Math.max(100, ...values) / step) * step;
    const y = value => 100 * (1 - value / top);
    for (let value = 0; value <= top + step / 100; value += step) {
      const tick = element('div', undefined, 'trend-tick');
      tick.style.top = y(value) + '%';
      tick.append(element('span', axisNumber.format(value / 100)));
      ticks.append(tick);
    }
    const dateInterval = Math.max(1, Math.ceil((dateValues.length - 1) / 4));
    for (const [i, day] of dateValues.entries()) {
      if (i % dateInterval !== 0 && i !== dateValues.length - 1) continue;
      if (i > 0 && i < dateValues.length - 1 && x(last) - x(day) < 15) continue;
      const label = element('span', ordered[i].run.runDate.slice(5));
      label.style.left = x(day) + '%';
      dates.append(label);
    }
    for (const [i, { run }] of ordered.entries()) {
      const dayPoints = lines.map(line => line.points[i]);
      if (!dayPoints.some(Boolean)) continue;
      let anchor;
      for (const [j, point] of dayPoints.entries()) {
        if (!point) continue;
        point.y = y(point.value);
        const mark = element('span', undefined, `trend-point series-${trendSeries[j].id}`);
        mark.style.left = point.x + '%';
        mark.style.top = point.y + '%';
        mark.dataset.day = run.runDate;
        mark.setAttribute('aria-hidden', 'true');
        points.append(mark);
        anchor ??= mark;
      }
      const button = element('button', undefined, 'trend-target');
      button.type = 'button';
      button.style.left = x(dateValues[i]) + '%';
      button.dataset.day = run.runDate;
      const details = dayPoints.flatMap((point, j) => {
        if (!point) return [];
        const name = trendSeries[j].label;
        return [
          [name, tooltipValue(point.sample, metric, 'median_x100') + ' 中位数'],
          [name + ' P95', tooltipValue(point.sample, metric, 'p95_x100')],
        ];
      });
      button.setAttribute('aria-label', [run.runDate, ...details.map(([label, value]) => `${label} ${value}`)].join('，'));
      const show = attachTooltip(button, entry.id, [
        ['日期', run.revisionDate ?? run.runDate], ...details,
        ['RustSBI 提交', run.rustsbiCommit?.slice(0, 8)],
        ['OpenSBI 提交', run.openSbi?.commit?.slice(0, 8)], ...configurationDetails(run, entry),
      ], anchor);
      button.addEventListener('click', show);
      points.append(button);
    }
    drawLines(lines);
  }

  barScope.addEventListener('change', () => {
    hideTooltip();
    renderBars();
    bars.scrollTop = 0;
  });
  historySelect.addEventListener('change', () => {
    hideTooltip();
    selectTrend();
  });
  new ResizeObserver(() => drawLines(lines)).observe(byId('trend-plot'));
  window.addEventListener('scroll', hideTooltip, { passive: true, capture: true });
  const observer = new IntersectionObserver(entries => {
    if (!entries.some(entry => entry.isIntersecting)) return;
    observer.disconnect();
    historyRequested = true;
    selectTrend();
  });
  observer.observe(historySelect.closest('.history-figure'));

  return selectedMetric => {
    metric = selectedMetric;
    hideTooltip();
    renderBars();
    renderTrend();
  };
}
