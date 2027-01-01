const el = id => document.getElementById(id);
const make = (tag, text, className) => {
  const n = document.createElement(tag);
  if (text != null) n.textContent = text;
  if (className) n.className = className;
  return n;
};
const colors = ['#9673de','#56bfeb','#347cdc','#20acb1','#f4a33b','#45b981','#e07473','#6261b7'];
const decimals = new Intl.NumberFormat('en-US', {minimumFractionDigits:2, maximumFractionDigits:2, useGrouping:false});
const format = n => decimals.format(n);
const ms = n => format(n) + ' ms';
const hardware = /^boot-[a-z0-9-]+-[0-9a-f]{16}$/;
const archive = /^https:\/\/cnb\.cool\/rustsbi\/rustsbi\/-\/git\/raw\/perf-boot-results\/serial\/\d{4}-\d\d-\d\d\/virt-[a-z0-9-]+\.log\.gz$/;
const api = 'https://rustsbi-huabei-ci1.rustsbi.com:44301/v1/jobs/';

function logAction(s, index, group) {
  if (!s.job && archive.test(s.serialUrl)) {
    const link = make('a', '下载串口日志', 'log-button');
    link.href = s.serialUrl;
    link.setAttribute('aria-label', group + '，下载第 ' + index + ' 次启动日志');
    return link;
  }
  if (!hardware.test(s.job) || s.serialUrl !== api + s.job + '/serial.log') return make('span','—');
  const button = make('button', '复制下载命令', 'log-button');
  button.type = 'button';
  button.setAttribute('aria-label',group + '，复制第 ' + index + ' 次串口日志下载命令');
  const command = 'printf \'Authorization: Bearer %s\\n\' "$CI_TOKEN" | curl -fsS -H @- ' + s.serialUrl + ' -o ' + s.job + '.log';
  const wrapper = make('div',null,'log-control');
  const code = make('code',command);
  button.onclick = async () => {
    try {
      await navigator.clipboard.writeText(command);
      button.textContent = '已复制';
      setTimeout(() => { button.textContent = '复制下载命令'; }, 2200);
    } catch {
      code.hidden = false;
      window.getSelection().selectAllChildren(code);
    }
  };
  wrapper.append(button);
  code.hidden = true;
  wrapper.append(code);
  return wrapper;
}

function change(value, reference) {
  if (!(reference > 0) || !Number.isFinite(value)) return make('span', '—', 'delta');
  const n = (value / reference - 1) * 100;
  const sign = Math.abs(n) < .005 ? '' : n > 0 ? '+' : '−';
  const span = make('span', sign + format(Math.abs(n)) + '%',
    sign ? (n > 0 ? 'delta-slower' : 'delta-faster') : 'delta');
  span.title = '参照值 ' + ms(reference);
  return span;
}

function series(data) {
  return [
    ['RustSBI', data],
    ['OpenSBI', data.openSbi],
    ['RustSBI（昨天）', data.status === 'ok' ? data.yesterday : null],
  ];
}

// Summary statistics for both start points are computed once at publication.
function includingSpl(data) {
  function extend(group) {
    return group ? {...group, ...group.withSpl} : null;
  }
  return {...extend(data),openSbi:extend(data.openSbi),yesterday:extend(data.yesterday)};
}

function phases(component, withSpl) {
  const loader = component === 'uboot' ? [['U-Boot proper', '#d37b34']]
    : component === 'edk2' ? [['EDK2 SEC','#b56297'], ['EDK2 DXE','#d37b34'],
      ['EDK2 BDS','#376194'], ['Linux EFI stub','#53ab96']] : [];
  const kernel = ['内核入口准备', '内核基础初始化', '初始任务准备', '多核与调度准备',
    '驱动与子系统', '用户空间准备', '执行 /init'];
  const spl = withSpl ? [['U-Boot SPL','#4b7098']] : [];
  const syter = component === 'syterkit' ? [['SyterKit','#4b7098']] : [];
  return [...spl, ...syter, ['SBI 固件',colors[0]], ...loader, ...kernel.map((label,i) => [label,colors[i+1]])];
}

function breakdown(rows, labels, onPick) {
  const table = el('legend');
  table.replaceChildren();
  const head = table.createTHead().insertRow();
  head.append(make('th','启动阶段'));
  for (const [i,row] of rows.entries()) {
    const cell = make('th');
    const button = make('button');
    if (i === 2) button.append(make('span',row.name,'wide'),make('span','昨天','short'));
    else button.textContent = row.name;
    button.disabled = !row.times;
    button.type = 'button';
    button.setAttribute('aria-label', '查看' + row.name + '分段');
    button.onclick = () => onPick(i);
    cell.append(button);
    head.append(cell);
  }
  const comparisons = ['相比 OpenSBI','相比昨天'];
  for (const label of comparisons) head.append(make('th',label,'comparison'));
  function highlight(n) {
    for (const bar of el('bars').querySelectorAll('.bar')) {
      for (const [i,segment] of [...bar.children].entries()) {
        segment.classList.toggle('dim', n != null && i !== n);
      }
    }
  }
  const body = table.createTBody();
  for (const [n,[label,color]] of labels.entries()) {
    const tr = body.insertRow();
    const name = make('th');
    name.scope = 'row';
    const marker = make('span',null,'dot');
    marker.style.backgroundColor = color;
    name.append(marker,make('span',label));
    tr.append(name);
    for (const row of rows) tr.append(make('td',row.times ? row.times[n].toFixed(3) : '—'));
    for (const [i, label] of comparisons.entries()) {
      const cell = make('td',null,'comparison');
      cell.append(make('span',label + ' ','short'),change(rows[0].times[n],rows[i+1].times?.[n]));
      tr.append(cell);
    }
    tr.onmouseenter = () => highlight(n);
    tr.onmouseleave = () => highlight(null);
  }
}

let metric = 'median';

function chart(data, component, withSpl = false) {
  const groups = series(data);
  const bars = el('bars');
  const labels = phases(component, withSpl);
  const controls = el('numbers');
  let selected = 0;

  function draw() {
    const title = metric === 'median' ? '中位数' : 'P95';
    const rows = groups.map(([name,row]) => ({
      name, total:row?.stats[metric], times:row?.phases[metric],
    }));
    for (const choice of controls.children) {
      choice.setAttribute('aria-pressed', String(choice.dataset.key === metric));
    }
    el('metric').textContent = '分阶段启动耗时，' + title + '（ms）';
    el('primary').replaceChildren(make('span','RustSBI ' + title,'sr-only'),
      make('strong',format(rows[0].total), rows[0].total >= 999.995 ? 'long' : ''),make('span','ms','unit'));
    el('comparisons').replaceChildren();
    for (const [i,label] of [[1,'相比 OpenSBI'],[2,'相比昨天']]) {
      const line = make('div');
      line.append(make('span',label),change(rows[0].total,rows[i]?.total));
      el('comparisons').append(line);
    }

    const max = Math.max(...rows.map(row => row.total ?? 0));
    const unit = 10 ** Math.floor(Math.log10(max));
    const limit = [1,1.2,1.4,1.6,1.8,2,2.5,3,3.5,4,4.5,5,6,7,8,9,10]
      .map(n => n * unit).find(n => n >= max) || max;
    document.querySelector('.axis').replaceChildren(...[0,1,2,3,4].map(i =>
      make('span',String(Number((i*limit/4).toFixed(3))))));
    bars.replaceChildren();
    function pick(index) {
      selected = index;
      for (const [i,bar] of [...bars.children].entries()) {
        bar.setAttribute('aria-pressed',String(i === index));
      }
      for (const row of el('legend').rows) {
        for (let i = 1; i < row.cells.length; i++) {
          const cell = row.cells[i];
          cell.classList.toggle('emphasis', i === index + 1);
          cell.querySelector('button')?.setAttribute('aria-pressed', String(i === index + 1));
        }
      }

    }
    for (const [i,{name,total,times}] of rows.entries()) {
      const line = make('button',null,'sample');
      line.type = 'button';
      const grid = make('span',null,'gridlines');
      if (!times) {
        line.disabled = true;
        line.title = '昨天没有同配置的完整记录';
        line.setAttribute('aria-label', name + '，' + line.title);
        line.append(make('span',name),grid,make('span','—'),make('span','—','delta'));
        bars.append(line);
        continue;
      }
      line.setAttribute('aria-label', name + '，' + title + ' ' + ms(total) + '，查看阶段明细');
      const bar = make('span',null,'bar');
      bar.style.width = 100 * total / limit + '%';
      times.forEach((time,n) => {
        const segment = make('i');
        segment.style.width = 100 * time / total + '%';
        segment.style.backgroundColor = labels[n][1];
        segment.title = labels[n][0] + ' · ' + time.toFixed(3) + ' ms';
        bar.append(segment);
      });
      grid.append(bar);
      line.append(make('span',name),grid,make('span',format(total) + ' ms','duration'),
        i ? change(rows[0].total,total) : make('span'));
      line.onclick = () => pick(i);
      bars.append(line);
    }
    breakdown(rows,labels,pick);
    pick(selected);
  }
  for (const choice of controls.children) {
    choice.onclick = () => {
      metric = choice.dataset.key;
      draw();
    };
  }
  draw();
}

const machines = {
  meles: '玄铁 TH1520',
  k3: 'SpacemiT K3', k1: 'SpacemiT K1', d1: '全志 D1', 'f101-rv32': '全志 F101 RV32', f101: '全志 F101 RV64', v821: '全志 V821',
  k230: '嘉楠 K230', eic7700x: 'ESWIN EIC7700X', virt: 'QEMU virt 模拟器',
};
const labels = { syterkit:'SyterKit', sbi: 'SBI', uboot: 'U-Boot proper', edk2: 'EDK2', linux: 'Linux', asterinas: 'Asterinas' };
const mode = { power: '断电冷启动', reset: '复位启动', emulator: '新建虚拟机' };
const nameOf = key => labels[key] || key;
const title = test => test.path.map(nameOf).join(' → ');
const early = {
  meles: '原厂 DDR SPL → M 模式 U-Boot → 四核启动程序',
  k3: 'U-Boot SPL → U-Boot proper（M 模式）', k1: 'U-Boot SPL → U-Boot proper（M 模式）',
  k230: 'U-Boot SPL → U-Boot proper（M 模式）', d1: 'D1 boot0 → U-Boot proper（M 模式）',
  f101: 'SyterKit → U-Boot proper（M 模式）', 'f101-rv32': 'SyterKit → U-Boot proper（M 模式）',
  eic7700x: 'DDR 训练固件 → U-Boot proper（M 模式）', v821: 'E907 U-Boot → A27L2 启动桩',
  virt: 'QEMU MROM，未使用 U-Boot SPL',
};
const pages = JSON.parse(document.documentElement.dataset.bootPages);
function addr(test, machine) {
  // The unbuilt preview contains only index.html.
  if (!pages) return '?' + new URLSearchParams(machine ? { test, machine } : { test });
  const page = './' + (pages[machine] || '');
  return test === Object.keys(report.tests)[0] ? page : page + '?' + new URLSearchParams({ test });
}
const buildLink = url => typeof url === 'string' && /^https:\/\/cnb\.cool\/rustsbi\/rustsbi\/-\/build\/logs\/[\w-]+$/.test(url);
let report;

function logs(data, spl) {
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
      const pre = spl ? (s.kernel-s.spl)*1000/data.hz : s.preMs;
      const total = spl ? (s.end-s.spl)*1000/data.hz : s.ms;
      [index + 1, format(pre), format(s.osMs), format(total)].forEach(v => tr.append(make('td', v)));
      tr.insertCell().append(logAction(s,index+1,label));
      tr.append(make('td', s.job || 'QEMU virt'));
    });
    wrap.append(table);
    el('raw').append(make('h3',label + ' · ' + (group.date || data.date) + '（ms）'),wrap);
  }
}

let current;
function detail(test, id) {
  const data = current = test.results[id];
  el('detail').hidden = !data?.stats;
  const empty = el('no-board');
  empty.hidden = !el('detail').hidden;
  if (!empty.hidden) {
    const virt = test.results.virt;
    empty.replaceChildren(make('h2',title(test)));
    empty.append(make('p', test.component === 'edk2'
      ? '当前 EDK2 镜像仅适用于 QEMU virt，实板尚未支持这条路径。'
      : '这条路径暂时没有完整的实板记录。'));
    if (virt?.stats) {
      const link = make('a','查看 QEMU virt 模拟器实测');
      link.href = addr(test.component + '-' + test.system, 'virt');
      empty.append(link);
    }
    return;
  }

  el('stamp').hidden = data.status !== 'stale';
  el('stamp').dateTime = data.date;
  el('stamp').textContent = '上次有效 · ' + data.date;
  el('api-note').hidden = id === 'virt';
  el('name').textContent = machines[id] || id;
  el('name').classList.toggle('long-name', el('name').textContent.length >= 12);
  el('measure').textContent = mode[data.mode] + ' · 各 ' + data.runs + ' 次' +
    (data.serialMode === 'quiet' ? '' : ' · 保留启动日志');
  const hasSpl = id === 'virt' && test.component === 'uboot' && Boolean(data.withSpl);
  el('spl-option').hidden = !hasSpl;
  el('spl').checked = false;
  const sequence = ['RustSBI / OpenSBI'];
  const syter = test.component === 'syterkit';
  if (syter) sequence.unshift('SyterKit（内存加载）');
  if (test.component === 'uboot') sequence.push('U-Boot proper（S 模式）');
  if (test.component === 'edk2') sequence.push('EDK2 SEC', 'DXE', 'BDS', 'Linux EFI stub');
  sequence.push(nameOf(test.system),'PID 1');
  const chain = el('chain');
  let loaded;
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
    if (loaded) logs(loaded, spl);
  };
  el('spl').onchange = refresh;
  refresh();
  const panes = ['sessions','configuration','history'].map(el);
  const areas = ['raw','versions','trend'].map(el);
  let pending = false;
  async function load() {
    if (pending || loaded || !panes.some(pane => pane.open)) return;
    pending = true;
    for (const area of areas) area.textContent = '正在读取明细…';
    try {
      const info = await readDetails(data);
      if (current !== data) return;
      logs(info, hasSpl && el('spl').checked);
      versions(info,id);
      loaded = info;
    } catch (error) {
      if (current !== data) return;
      for (const area of areas) {
        const retry = make('button','重试');
        retry.type = 'button';
        retry.onclick = load;
        const note = make('p','读取明细失败。','load-error');
        note.append(retry);
        area.replaceChildren(note);
      }
      console.error(error);
    } finally {
      pending = false;
    }
  }
  for (const area of areas) area.replaceChildren();
  for (const pane of panes) pane.ontoggle = load;
  load();
}

const requests = new Map();
async function readDetails(data) {
  const url = data.detail;
  if (!/^details\/[a-z0-9-]+\/[a-z0-9-]+-[a-f0-9]{16}\.json$/.test(url)) throw Error('无效的详情地址');
  if (!requests.has(url)) {
    requests.set(url, fetch(url, {signal: AbortSignal.timeout(15000)}).then(async response => {
      if (!response.ok) throw Error('未能获取本次启动明细');
      const entry = await response.json();
      if (entry.finishedAt !== data.finishedAt || entry.samples.length !== data.runs) throw Error('明细与摘要不符');
      return entry;
    }).catch(error => { requests.delete(url); throw error; }));
  }
  return requests.get(url);
}

function versions(data, id) {
  const {samples, history: days} = data;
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
  const filename = location.pathname.split('/').at(-1);
  const requested = pages ? Object.keys(pages).find(id => pages[id] === filename) : query.get('machine');
  const routes = Object.keys(tests);
  let key = Object.hasOwn(tests, query.get('test')) ? query.get('test') : routes[0];
  if (requested && !tests[key].results[requested]?.stats) {
    key = routes.find(k => tests[k].results[requested]?.stats) || key;
  }
  const test = tests[key];
  const entries = Object.entries(test.results).sort(([a], [b]) => Object.keys(machines).indexOf(a) - Object.keys(machines).indexOf(b));
  const hardware = entries.filter(([id]) => id !== 'virt');
  const selected = entries.find(([id,d]) => id === requested && d.stats)?.[0]
    || hardware.find(([,d]) => d.status === 'ok')?.[0] || hardware.find(([,d]) => d.stats)?.[0];
  if ((requested && selected !== requested) || (query.has('test') && query.get('test') !== key)) {
    history.replaceState(null, '', addr(key, selected));
  }
  el('route').textContent = '各平台表现';
  el('paths').replaceChildren();
  el('groups').replaceChildren();
  for (const [k, item] of Object.entries(tests)) {
    const link = make('a');
    const compact = { 'sbi-linux':'直启 Linux', 'uboot-linux':'经 U-Boot', 'edk2-linux':'经 EDK2', 'syterkit-linux':'SyterKit' };
    link.setAttribute('aria-label',title(item));
    link.append(make('span',title(item),'wide'),make('span',compact[k] || title(item),'short'));
    link.href = addr(k, item.results[selected]?.stats ? selected : null);
    if (k === key) link.setAttribute('aria-current', 'page');
    const sidebar = link.cloneNode(false);
    sidebar.textContent = title(item);
    el('groups').append(sidebar);
    el('paths').append(link);
  }
  const latest = report.date;
  const now = new Date(Date.now() + 8 * 3600000);
  const due = new Date(now - 8 * 3600000).toISOString().slice(0,10);
  const boards = new Set(hardware.filter(([,row]) => row.status === 'ok').map(([id]) => id.split('-')[0]));
  const configs = hardware.filter(([,row]) => row.status === 'ok').length;
  const coverage = boards.size ? boards.size + ' 块实板' +
    (configs > boards.size ? '（' + configs + ' 种配置）' : '') : '仅模拟器';
  el('coverage').textContent = latest + ' · 北京时间 · ' + coverage;
  const warnings = [];
  if (latest < due) warnings.push('尚未收到最新日报，当前展示 ' + latest + ' 的记录。');
  const missing = entries.filter(([,row]) => row.status === 'missing').map(([id]) => machines[id] || id);
  if (missing.length) warnings.push(missing.join('、') + ' 没有两组各 10 次的完整记录，未计入统计。');
  const stale = entries.filter(([,row]) => row.status === 'stale').map(([id]) => machines[id] || id);
  if (stale.length) warnings.push(stale.join('、') + ' 展示上次有效记录，未计入当天统计。');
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
    if (!data.stats) {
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
const toggle = el('sidebar-toggle');
toggle.onclick = () => {
  const collapsed = document.body.classList.toggle('sidebar-collapsed');
  el('sidebar').hidden = collapsed;
  toggle.setAttribute('aria-expanded', String(!collapsed));
  toggle.title = collapsed ? '显示侧栏' : '隐藏侧栏';
  toggle.setAttribute('aria-label', toggle.title);
};
try {
  const inline = el('boot-summary').textContent.trim();
  if (inline) {
    report = JSON.parse(inline);
  } else {
    const response = await fetch('./summary.json', {signal: AbortSignal.timeout(12000)});
    if (!response.ok) throw new Error('未找到启动摘要');
    report = await response.json();
  }
  if (report.kind !== 'boot' || report.schemaVersion !== 2) throw new Error('未知的数据格式');
  if (buildLink(report.buildUrl)) {
    el('build').href = report.buildUrl;
    el('build').textContent = 'CNB 构建日志';
  }
  // Route changes can use the same in-memory summary.
  for (const nav of [el('paths'),el('groups')]) {
    nav.onclick = event => {
      const link = event.target.closest('a');
      if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      history.pushState(null,'',link.href);
      render();
      window.scrollTo(0,0);
    };
  }
  render();
  window.addEventListener('popstate', () => render());
} catch (error) {
  el('loading').hidden = false;
  const retry = make('a','重新加载');
  retry.href = location.href;
  el('loading').replaceChildren('暂时无法读取启动摘要。', retry);
  console.error(error);
}
