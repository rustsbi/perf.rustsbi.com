import {chart, format, logAction} from './chart.js';
const el = id => document.getElementById(id);
const make = (tag, value, cls) => {
  const node = document.createElement(tag);
  if (value != null) node.textContent = value;
  if (cls) node.className = cls;
  return node;
};
const machines = {
  d1: '全志 D1', 'f101-rv32': '全志 F101 RV32', f101: '全志 F101 RV64', v821: '全志 V821',
  k230: '嘉楠 K230', eic7700x: 'ESWIN EIC7700X', k1: 'SpacemiT K1', k3: 'SpacemiT K3', virt: 'QEMU virt',
};
const labels = { sbi: 'SBI', uboot: 'U-Boot', edk2: 'EDK2', linux: 'Linux', asterinas: 'Asterinas' };
const mode = { power: '断电冷启动', reset: '复位启动', emulator: '新建虚拟机' };
const ms = n => format(n) + ' ms';
const nameOf = key => labels[key] || key;
const title = test => nameOf(test.component) + ' → ' + nameOf(test.system);
const addr = (test, machine) => '?' + new URLSearchParams(machine ? { test, machine } : { test });
const buildLink = url => typeof url === 'string' && /^https:\/\/cnb\.cool\/rustsbi\/rustsbi\/-\/build\/logs\/[\w-]+$/.test(url);
let report;

function detail(test, id) {
  const data = test.results[id];
  el('detail').hidden = !data?.samples;
  if (el('detail').hidden) return;
  const { samples, stats, history: days } = data;
  const start = test.component === 'sbi' ? 'RustSBI' : nameOf(test.component);
  el('name').textContent = (machines[id] || id) + ' · ' + mode[data.mode];
  el('measure').textContent = (data.status === 'stale' ? data.date + ' · 上次有效 · ' : '') + start + ' 入口至 ' + nameOf(test.system) + ' PID 1（ms）';
  el('meta').textContent = [samples.length + ' 次', samples[0].harts + ' hart', data.hz / 1e6 + ' MHz', '均值 ' + ms(stats.mean)].join(' · ');
  const delta = change(data);
  if (delta.textContent !== '—') {
    el('meta').append(make('span', ' · 较上次 ' + delta.textContent, delta.className));
  }
  chart(data, start);
  el('raw').replaceChildren();
  samples.forEach((s, index) => {
    const tr = make('tr');
    [index + 1, format(s.preMs), format(s.osMs), format(s.ms)].forEach(v => tr.append(make('td', v)));
    const log = make('td');
    log.append(logAction(s, index + 1));
    tr.append(log, make('td', s.job || 'QEMU virt'));
    el('raw').append(tr);
  });
  el('versions').replaceChildren();
  const field = (label, value, url) => {
    const dd = make('dd'), content = make(url ? 'a' : 'span', value);
    if (url) content.href = url;
    dd.append(content);
    el('versions').append(make('dt', label), dd);
  };
  field('RustSBI', data.rustsbi, 'https://github.com/rustsbi/rustsbi/commit/' + data.rustsbi);
  if (data.uboot) field('U-Boot', data.uboot, 'https://github.com/u-boot/u-boot/commit/' + data.uboot);
  if (data.qemu) field('QEMU', data.qemu);
  if (data.linux) field('Linux', data.linux, 'https://github.com/YuzukiHD/linux-mainline/commit/' + data.linux);
  if (id === 'k3') field('中断配置', 'SBI IPI / TIME，精简设备树不启用 IMSIC 和 APLIC');
  if (buildLink(data.buildUrl)) field('构建', 'CNB 构建日志', data.buildUrl);
  else field('采集方式', id === 'virt' ? '首次实测 · QEMU 本地运行' : '首次实测 · 通过 CI1 调度');
  field('配置指纹', data.profile);
  for (const [key, digest] of Object.entries(data.sha256)) field(key + ' SHA256', digest);
  el('trend').replaceChildren();
  for (const day of [...days].reverse()) {
    const line = make('div', null, 'history-row');
    line.append(make('span', day.date + (day.profile === data.profile ? '' : ' · 旧配置')),
      make('span', 'P50 ' + ms(day.median)), make('span', 'P95 ' + ms(day.p95)));
    el('trend').append(line);
  }
}

function change(data) {
  const prev = data.history.at(-2);
  if (data.status !== 'ok' || !prev) return make('td', '—', 'number delta');
  if (prev.profile !== data.profile) return make('td', '配置变更', 'number delta');
  const n = (data.stats.median / prev.median - 1) * 100;
  const sign = Math.abs(n) < .005 ? '' : n > 0 ? '+' : '−';
  const cell = make('td', sign + format(Math.abs(n)) + '%', 'number ' +
    (sign ? (n > 0 ? 'delta-slower' : 'delta-faster') : 'delta'));
  cell.title = '对比 ' + prev.date + ' 的中位数 ' + ms(prev.median);
  return cell;
}

function render(scroll = false) {
  const query = new URLSearchParams(location.search);
  const tests = report.tests;
  const key = Object.hasOwn(tests, query.get('test')) ? query.get('test') : Object.keys(tests)[0];
  const test = tests[key];
  const requested = query.get('machine');
  const entries = Object.entries(test.results).sort(([a], [b]) => Object.keys(machines).indexOf(a) - Object.keys(machines).indexOf(b));
  const selected = entries.find(([id,d]) => id === requested && d.samples)?.[0]
    || entries.find(([id,d]) => id === 'k3' && d.status === 'ok')?.[0]
    || entries.find(([,d]) => d.status === 'ok')?.[0] || entries.find(([,d]) => d.samples)?.[0];
  if ((requested && selected !== requested) || (query.has('test') && query.get('test') !== key)) {
    history.replaceState(null, '', addr(key, selected));
  }
  el('route').textContent = title(test) + ' · 平台汇总';
  el('groups').replaceChildren();
  el('paths').replaceChildren();
  for (const [k, item] of Object.entries(tests)) {
    const link = make('a', title(item));
    link.href = addr(k, item.results[selected]?.samples ? selected : null);
    if (k === key) link.setAttribute('aria-current', 'page');
    el('groups').append(link.cloneNode(true));
    el('paths').append(link);
  }
  const count = entries.filter(([,v]) => v.status === 'ok').length;
  const latest = report.date;
  const now = new Date(Date.now() + 8 * 3600000);
  const due = new Date(now - 3 * 3600000).toISOString().slice(0,10);
  el('stamp').textContent = latest + ' · 北京时间 · ' + count + ' / ' + entries.length + ' 个平台';
  const warnings = [];
  if (latest < due) warnings.push('尚未收到最新日报，当前展示 ' + latest + ' 的记录。');
  if (count < entries.length) warnings.push('部分平台本轮缺测。标有日期的旧结果不计入本次统计。');
  el('status').hidden = warnings.length === 0;
  el('status').textContent = warnings.join(' ');
  el('platform').replaceChildren();
  el('platform').onchange = e => {
    history.pushState(null, '', addr(key,e.target.value));
    render();
  };
  el('rows').replaceChildren();
  for (const [id, data] of entries) {
    const tr = make('tr'), td = make('td');
    tr.append(td);
    if (!data.samples) {
      td.textContent = machines[id] || id;
      const note = make('td', '暂无完整样本', 'number delta');
      note.colSpan = 6;
      tr.append(note);
    } else {
      el('platform').add(new Option(machines[id] || id, id, false, id === selected));
      const button = make('a', machines[id] || id);
      button.href = addr(key,id);
      if (id === selected) button.setAttribute('aria-current','true');
      button.append(make('span', mode[data.mode], 'tag'));
      td.append(button);
      if (data.status === 'stale') td.append(make('div', data.date + ' · 上次有效', 'stale'));
      if (id === selected) tr.className = 'active';
      tr.onclick = event => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        history.pushState(null, '', addr(key, id));
        render(true);
      };
      const s = data.stats;
      for (const value of [data.samples.length, ...[s.median,s.p95,s.min,s.max].map(format)]) tr.append(make('td', value, 'number'));
      tr.append(change(data));
    }
    el('rows').append(tr);
  }
  detail(test, selected);
  el('results').hidden = false;
  if (scroll) {
    el('detail').tabIndex = -1;
    el('detail').focus({preventScroll:true});
    el('detail').scrollIntoView({block:'start'});
  }
}
const toggle = el('sidebar-toggle');
toggle.onclick = () => {
  const collapsed = document.body.classList.toggle('sidebar-collapsed');
  el('sidebar').hidden = collapsed;
  toggle.setAttribute('aria-expanded', String(!collapsed));
  toggle.title = collapsed ? '显示侧栏' : '隐藏侧栏';
  toggle.setAttribute('aria-label', toggle.title);
};
try {
  const response = await fetch('./data.json', {cache:'no-cache'});
  if (!response.ok) throw new Error('缺少日报');
  report = await response.json();
  if (report.kind !== 'boot' || report.schemaVersion !== 1) throw new Error('未知的数据格式');
  if (buildLink(report.buildUrl)) {
    el('build').href = report.buildUrl;
    el('build').textContent = 'CNB 构建日志';
  }
  render();
  window.addEventListener('popstate', () => render());
} catch (error) {
  el('stamp').textContent = '暂时无法载入启动记录，请稍后重试。';
  console.error(error);
}
