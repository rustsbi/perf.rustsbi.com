import {chart, includingSpl, change, format, logAction, series} from './chart.js';
const el = id => document.getElementById(id);
const make = (tag, value, cls) => {
  const node = document.createElement(tag);
  if (value != null) node.textContent = value;
  if (cls) node.className = cls;
  return node;
};
const machines = {
  k3: 'SpacemiT K3', k1: 'SpacemiT K1', d1: '全志 D1', 'f101-rv32': '全志 F101 RV32', f101: '全志 F101 RV64', v821: '全志 V821',
  k230: '嘉楠 K230', eic7700x: 'ESWIN EIC7700X', virt: 'QEMU virt 模拟器',
};
const labels = { sbi: 'SBI', uboot: 'U-Boot proper', edk2: 'EDK2', linux: 'Linux', asterinas: 'Asterinas' };
const mode = { power: '断电冷启动', reset: '复位启动', emulator: '新建虚拟机' };
const ms = n => format(n) + ' ms';
const nameOf = key => labels[key] || key;
const title = test => test.path.map(nameOf).join(' → ');
const early = {
  k3: 'U-Boot SPL → U-Boot proper（M 模式）', k1: 'U-Boot SPL → U-Boot proper（M 模式）',
  k230: 'U-Boot SPL → U-Boot proper（M 模式）', d1: 'D1 boot0 → U-Boot proper（M 模式）',
  f101: 'SyterKit → U-Boot proper（M 模式）', 'f101-rv32': 'SyterKit → U-Boot proper（M 模式）',
  eic7700x: 'DDR 训练固件 → U-Boot proper（M 模式）', v821: 'E907 U-Boot → A27L2 启动桩',
  virt: 'QEMU MROM，未使用 U-Boot SPL',
};
const addr = (test, machine) => '?' + new URLSearchParams(machine ? { test, machine } : { test });
const buildLink = url => typeof url === 'string' && /^https:\/\/cnb\.cool\/rustsbi\/rustsbi\/-\/build\/logs\/[\w-]+$/.test(url);
let report;

function logs(data) {
  el('raw').replaceChildren();
  for (const [label,group] of series(data)) {
    if (!group) continue;
    const wrap = make('div',null,'table-wrap');
    wrap.tabIndex = 0;
    const table = make('table',null,'raw');
    const heading = table.createTHead().insertRow();
    for (const h of ['序号','进入内核前','内核至 PID 1','总耗时','串口日志','任务编号']) {
      heading.append(make('th',h));
    }
    const body = table.createTBody();
    group.samples.forEach((s,index) => {
      const tr = body.insertRow();
      [index + 1, format(s.preMs), format(s.osMs), format(s.ms)].forEach(v => tr.append(make('td', v)));
      tr.insertCell().append(logAction(s,index+1));
      tr.append(make('td', s.job || 'QEMU virt'));
    });
    wrap.append(table);
    el('raw').append(make('h3',label + ' · ' + (group.date || data.date) + '（ms）'),wrap);
  }
}

function detail(test, id) {
  const data = test.results[id];
  el('detail').hidden = !data?.samples;
  const empty = el('no-board');
  empty.hidden = !el('detail').hidden;
  if (!empty.hidden) {
    const virt = test.results.virt;
    empty.replaceChildren(make('span', '该路径暂无可展示的实板数据。'));
    if (test.component === 'edk2') empty.append('当前 EDK2 镜像适用于 QEMU virt。');
    if (virt?.samples) {
      const link = make('a','查看 QEMU virt 模拟器实测');
      link.href = addr(test.component + '-' + test.system, 'virt');
      empty.append(link);
    }
    return;
  }
  const {samples,history: days} = data;
  el('name').textContent = machines[id] || id;
  el('measure').textContent = (data.status === 'stale' ? data.date + ' · 上次有效 · ' : '') +
    [mode[data.mode], '每种固件 ' + samples.length + ' 次', samples[0].harts + ' hart', data.hz / 1e6 + ' MHz'].join(' · ');
  const hasSpl = id === 'virt' && test.component === 'uboot' && samples.every(s => s.spl > 0);
  el('spl-option').hidden = !hasSpl;
  el('spl').checked = false;
  const sequence = ['RustSBI / OpenSBI'];
  if (test.component === 'uboot') sequence.push('U-Boot proper（S 模式）');
  if (test.component === 'edk2') sequence.push('EDK2 SEC', 'DXE', 'BDS', 'Linux EFI stub');
  sequence.push(nameOf(test.system),'PID 1');
  const chain = el('chain');
  const refresh = () => {
    const spl = hasSpl && el('spl').checked;
    const source = spl ? includingSpl(data) : data;
    const before = hasSpl ? (spl ? 'QEMU MROM' : 'QEMU MROM → U-Boot SPL') : early[id];
    const chainText = (spl ? ['U-Boot SPL',...sequence] : sequence).join(' → ');
    chain.replaceChildren();
    for (const [label,value] of [['前级 · 计时外',before], ['计时区间',chainText]]) {
      if (value) chain.append(make('span',label),make('span',value));
    }
    el('meta').textContent = (spl ? 'SPL' : 'SBI') + ' 入口至 PID 1';
    chart(source, test.component, spl);
    logs(source);
  };
  el('spl').onchange = refresh;
  refresh();
  el('versions').replaceChildren();
  const field = (label, value, url) => {
    const dd = make('dd'), content = make(url ? 'a' : 'span', value);
    if (url) content.href = url;
    dd.append(content);
    el('versions').append(make('dt', label), dd);
  };
  field('RustSBI', data.rustsbi, 'https://github.com/rustsbi/rustsbi/commit/' + data.rustsbi);
  const ref = data.openSbi;
  field('OpenSBI', ref.commit, 'https://github.com/' + ref.owner + '/opensbi/commit/' + ref.commit);
  if (data.yesterday) field('昨天 RustSBI', data.yesterday.rustsbi, 'https://github.com/rustsbi/rustsbi/commit/' + data.yesterday.rustsbi);
  if (id === 'k1') field('固件入口', 'K1 两种镜像从 0x10000 开始计时，OpenSBI 含看门狗保护代码。');
  if (data.uboot) field('U-Boot proper', data.uboot, 'https://github.com/u-boot/u-boot/commit/' + data.uboot);
  if (data.qemu) field('QEMU', data.qemu);
  if (data.linux) field('Linux', data.linux, 'https://github.com/YuzukiHD/linux-mainline/commit/' + data.linux);
  if ([...samples, ...ref.samples].some(s => s.fdtReserveWarning)) {
    field('串口提示', 'U-Boot 报告 FDT 内存预留错误（−17），所有计入样本都已执行 /init。');
  }
  if (id === 'k3') field('中断配置', 'SBI IPI / TIME，精简设备树不启用 IMSIC 和 APLIC');
  if (buildLink(data.buildUrl)) field('构建', 'CNB 构建日志', data.buildUrl);
  else field('采集方式', id === 'virt' ? '首次实测 · QEMU 本地运行' : '首次实测 · 通过 CI1 调度');
  field('配置指纹', data.profile);
  for (const [key, digest] of Object.entries(data.sha256)) {
    if (['bios','original','fit'].includes(key)) {
      field('RustSBI ' + key + ' SHA256', digest);
      field('OpenSBI ' + key + ' SHA256', ref.sha256[key]);
    } else field(key + ' SHA256', digest);
  }
  el('trend').replaceChildren();
  for (const day of [...days].reverse()) {
    const line = make('div', null, 'history-row');
    line.append(make('span', day.date + (day.profile === data.profile ? '' : ' · 旧配置')),
      make('span', 'P50 ' + ms(day.median)), make('span', 'P95 ' + ms(day.p95)));
    el('trend').append(line);
  }
}

function render(scroll = false) {
  const query = new URLSearchParams(location.search);
  const tests = report.tests;
  const key = Object.hasOwn(tests, query.get('test')) ? query.get('test') : Object.keys(tests)[0];
  const test = tests[key];
  const requested = query.get('machine');
  const entries = Object.entries(test.results).sort(([a], [b]) => Object.keys(machines).indexOf(a) - Object.keys(machines).indexOf(b));
  const hardware = entries.filter(([id]) => id !== 'virt');
  const selected = entries.find(([id,d]) => id === requested && d.samples)?.[0]
    || hardware.find(([,d]) => d.status === 'ok')?.[0] || hardware.find(([,d]) => d.samples)?.[0];
  if ((requested && selected !== requested) || (query.has('test') && query.get('test') !== key)) {
    history.replaceState(null, '', addr(key, selected));
  }
  el('route').textContent = title(test) + ' · 平台汇总';
  el('groups').replaceChildren();
  el('paths').replaceChildren();
  for (const [k, item] of Object.entries(tests)) {
    const link = make('a', title(item));
    link.href = addr(k, selected !== 'virt' && item.results[selected]?.samples ? selected : null);
    if (k === key) link.setAttribute('aria-current', 'page');
    el('groups').append(link.cloneNode(true));
    el('paths').append(link);
  }
  const count = entries.filter(([,v]) => v.status === 'ok').length;
  const latest = report.date;
  const now = new Date(Date.now() + 8 * 3600000);
  const due = new Date(now - 5 * 3600000).toISOString().slice(0,10);
  const boards = new Set(hardware.filter(([,row]) => row.status === 'ok').map(([id]) => id.split('-')[0]));
  const configs = hardware.filter(([,row]) => row.status === 'ok').length;
  el('stamp').textContent = latest + ' · 北京时间 · ' +
    (boards.size ? boards.size + ' 块实板' + (configs > boards.size ? '（' + configs + ' 种配置）' : '')
      : '暂无实板记录');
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
  el('summary').hidden = !selected;
  for (const [id, data] of entries) {
    const tr = make('tr'), td = make('td');
    tr.append(td);
    if (!data.samples) {
      td.textContent = machines[id] || id;
      const note = make('td', '暂无完整样本', 'number delta');
      note.colSpan = 4;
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
      for (const n of [s.median,s.p95]) tr.append(make('td', format(n), 'number'));
      for (const [,ref] of series(data).slice(1)) {
        const td = make('td',null,'number');
        td.append(ref ? change(s.median,ref.stats.median) : make('span','—','delta'));
        tr.append(td);
      }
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
  if (report.kind !== 'boot' || report.schemaVersion !== 2) throw new Error('未知的数据格式');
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
