const el = id => document.getElementById(id);
const make = (tag, text, className) => {
  const n = document.createElement(tag);
  if (text != null) n.textContent = text;
  if (className) n.className = className;
  return n;
};
const colors = ['#9673de','#56bfeb','#347cdc','#20acb1','#f4a33b','#45b981','#e07473','#6261b7'];
const decimals = new Intl.NumberFormat('en-US', {minimumFractionDigits:2, maximumFractionDigits:2, useGrouping:false});
export const format = n => decimals.format(n);
const ms = n => format(n) + ' ms';
const hardware = /^boot-[a-z0-9-]+-[0-9a-f]{16}$/;
const archive = /^https:\/\/cnb\.cool\/rustsbi\/rustsbi\/-\/git\/raw\/perf-boot-results\/serial\/\d{4}-\d\d-\d\d\/virt-[a-z0-9-]+\.log\.gz$/;
const api = 'https://rustsbi-huabei-ci1.rustsbi.com:44301/v1/jobs/';

export function logAction(s, index, group) {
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

export function change(value, reference) {
  if (!(reference > 0) || !Number.isFinite(value)) return make('span', '—', 'delta');
  const n = (value / reference - 1) * 100;
  const sign = Math.abs(n) < .005 ? '' : n > 0 ? '+' : '−';
  const span = make('span', sign + format(Math.abs(n)) + '%',
    sign ? (n > 0 ? 'delta-slower' : 'delta-faster') : 'delta');
  span.title = '参照值 ' + ms(reference);
  return span;
}

export function series(data) {
  return [
    ['RustSBI', data],
    ['OpenSBI', data.openSbi],
    ['RustSBI（昨天）', data.status === 'ok' ? data.yesterday : null],
  ];
}

// R7 of total boot time. Give every phase the same two runs and weights,
// so the stacked widths add up to the reported quantile even for n=10.
export function stacked(samples, fraction) {
  const ordered = [...samples].sort((a,b) => a.ms - b.ms);
  const rank = fraction * (ordered.length - 1);
  const a = ordered[Math.floor(rank)], b = ordered[Math.ceil(rank)];
  return a.phases.map((t,i) => t + (b.phases[i] - t) * (rank % 1));
}

// Only the virtual U-Boot path has an independently stamped SPL start.
// Re-rank whole boots after changing the start, including for yesterday.
export function includingSpl(data) {
  function extend(group) {
    if (!group) return null;
    const samples = group.samples.map(s => {
      const spl = (s.start - s.spl) * 1000 / data.hz;
      return {...s, ms:(s.end - s.spl) * 1000 / data.hz, preMs:(s.kernel - s.spl) * 1000 / data.hz,
        phases:[spl,...s.phases]};
    });
    const sorted = samples.map(s => s.ms).sort((a,b) => a-b);
    const stats = {median:(sorted[4]+sorted[5])/2, p95:sorted[8]*.45+sorted[9]*.55};
    return {...group, samples, stats};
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

export function chart(data, component, withSpl = false) {
  const groups = series(data);
  const bars = el('bars');
  const labels = phases(component, withSpl);
  const controls = el('numbers');
  let selected = 0;

  function draw() {
    const title = metric === 'median' ? '中位数' : 'P95';
    const q = metric === 'median' ? .5 : .95;
    const rows = groups.map(([name,row]) => ({
      name, total:row?.stats[metric], times:row ? stacked(row.samples,q) : null,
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
