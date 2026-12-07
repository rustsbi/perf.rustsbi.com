const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });

export const metricNames = { cycles: '周期', instret: '指令', ns: 'ns' };

export function benchmarkKey(entry) {
  return JSON.stringify([entry.id, entry.unit, entry.parallel]);
}

export function measurement(entry, metric, key) {
  const value = entry?.metrics?.[metric]?.[key];
  return Number.isFinite(value) ? value : null;
}

export function formatMeasurement(value) {
  return value === null ? '—' : number.format(value / 100);
}

export function medianDelta(entry, baseline, metric) {
  const current = measurement(entry, metric, 'median_x100');
  const reference = measurement(baseline, metric, 'median_x100');
  return current !== null && reference !== null && reference > 0 ? current / reference - 1 : null;
}

export function comparisonDelta(entry, reference, metric, paired) {
  if (!paired) return medianDelta(entry, reference, metric);
  const value = entry?.pairedMetrics?.[metric]?.medianDelta;
  return Number.isFinite(value) ? value : null;
}

export function roundedPercent(ratio) {
  return ratio === null ? null : Math.round(ratio * 1000) / 10;
}

export function formatPercent(delta) {
  if (delta === null) return '—';
  const sign = delta < 0 ? '−' : delta > 0 ? '+' : '';
  return sign + number.format(Math.abs(delta)) + '%';
}

export const configurationFields = [
  'qemuCommit', 'qemuVersion', 'mbenchCommit', 'machine', 'bootMode', 'hartCount', 'profile',
];

export function sameConfiguration(first, second) {
  return configurationFields.every(field => first[field] === second[field])
    && (first.sampling?.boots ?? 1) === (second.sampling?.boots ?? 1);
}
