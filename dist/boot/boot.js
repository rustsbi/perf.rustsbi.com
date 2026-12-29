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
const labels = { syterkit:'SyterKit', sbi: 'SBI', uboot: 'U-Boot proper', edk2: 'EDK2', linux: 'Linux', asterinas: 'Asterinas' };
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
      tr.insertCell().append(logAction(s,index+1,label));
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
    empty.replaceChildren(make('h2',title(test)));
    empty.append(make('p', test.component === 'edk2'
      ? '当前 EDK2 镜像仅适用于 QEMU virt，实板尚未支持这条路径。'
      : '这条路径暂时没有完整的实板记录。'));
    if (virt?.samples) {
      const link = make('a','查看 QEMU virt 模拟器实测');
      link.href = addr(test.component + '-' + test.system, 'virt');
      empty.append(link);
    }
    return;
  }
  const {samples,history: days} = data;
  el('stamp').dateTime = data.date;
  el('stamp').textContent = (data.status === 'stale' ? '上次有效 · ' : '') +
    new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'long',day:'numeric',timeZone:'Asia/Shanghai'}).format(new Date(data.date));
  el('api-note').hidden = id === 'virt';
  el('name').textContent = machines[id] || id;
  el('name').classList.toggle('long-name', el('name').textContent.length >= 12);
  el('measure').textContent = mode[data.mode] + ' · 各 ' + samples.length + ' 次' +
    (data.serialMode === 'quiet' ? '' : ' · 保留启动日志');
  const hasSpl = id === 'virt' && test.component === 'uboot' && samples.every(s => s.spl > 0);
  el('spl-option').hidden = !hasSpl;
  el('spl').checked = false;
  const sequence = ['RustSBI / OpenSBI'];
  const syter = test.component === 'syterkit';
  if (syter) sequence.unshift('SyterKit（内存加载）');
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
    for (const [label,value] of [['未计时',before], ['计时',chainText]]) {
      if (value) chain.append(make('span',label),make('span',value));
    }
    el('meta').textContent = (spl ? 'SPL' : syter ? 'SyterKit' : 'SBI') + ' 入口至 PID 1';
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
  field('平台', (machines[id] || id) + ' · ' + samples[0].harts + ' hart · ' + data.hz/1e6 + ' MHz');
  field('串口输出', data.serialMode === 'quiet' ? 'SBI 与 Linux 诊断已关闭。计时结束后输出时间戳。' : '保留启动日志');
  if (data.syterkit) {
    field('SyterKit', data.syterkit, 'https://github.com/YuzukiHD/SyterKit/commit/' + data.syterkit);
    field('加载程序 SHA256', data.loaderSha256);
  }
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
  el('route').textContent = '各平台表现';
  el('paths').replaceChildren();
  for (const [k, item] of Object.entries(tests)) {
    const link = make('a');
    const compact = { 'sbi-linux':'直启 Linux', 'uboot-linux':'经 U-Boot', 'edk2-linux':'经 EDK2', 'syterkit-linux':'SyterKit' };
    link.setAttribute('aria-label',title(item));
    link.append(make('span',title(item),'wide'),make('span',compact[k] || title(item),'short'));
    link.href = addr(k, item.results[selected]?.samples ? selected : null);
    if (k === key) link.setAttribute('aria-current', 'page');
    el('paths').append(link);
  }
  const latest = report.date;
  const now = new Date(Date.now() + 8 * 3600000);
  const due = new Date(now - 8 * 3600000).toISOString().slice(0,10);
  const boards = new Set(hardware.filter(([,row]) => row.status === 'ok').map(([id]) => id.split('-')[0]));
  const configs = hardware.filter(([,row]) => row.status === 'ok').length;
  el('coverage').textContent = boards.size ? boards.size + ' 块实板' +
    (configs > boards.size ? ' · ' + configs + ' 种硬件配置' : '') : '仅模拟器';
  const warnings = [];
  if (latest < due) warnings.push('尚未收到最新日报，当前展示 ' + latest + ' 的记录。');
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
        td.append(make('span', tr.cells.length === 3 ? '相比 OpenSBI ' : '相比昨天 ', 'short'),
          ref ? change(s.median,ref.stats.median) : make('span','—','delta'));
        tr.append(td);
      }
    }
    el('rows').append(tr);
  }
  detail(test, selected);
  el('loading').hidden = true;
  el('results').hidden = false;
  if (scroll) {
    el('detail').tabIndex = -1;
    el('detail').focus({preventScroll:true});
    el('detail').scrollIntoView({block:'start'});
  }
}
try {
  const response = await fetch('./data.json', {cache:'no-cache'});
  if (!response.ok) throw new Error('缺少日报');
  report = await response.json();
  if (report.kind !== 'boot' || report.schemaVersion !== 2) throw new Error('未知的数据格式');
  if (buildLink(report.buildUrl)) {
    el('build').href = report.buildUrl;
    el('build').hidden = false;
  }
  render();
  window.addEventListener('popstate', () => render());
} catch (error) {
  el('loading').hidden = false;
  el('loading').textContent = '暂时无法载入启动记录，请稍后重试。';
  console.error(error);
}
