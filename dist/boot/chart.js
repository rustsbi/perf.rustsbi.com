const el = id => document.getElementById(id);
const make = (tag, text, className) => {
  const n = document.createElement(tag);
  if (text != null) n.textContent = text;
  if (className) n.className = className;
  return n;
};
const colors = ['#9572dd','#50a0de','#2b64c3','#25a89c','#e59839','#58b868','#d06e7a','#7554b3'];
const decimals = new Intl.NumberFormat('en-US', {minimumFractionDigits:2, maximumFractionDigits:2, useGrouping:false});
export const format = n => decimals.format(n);
const ms = n => format(n) + ' ms';
const hardware = /^boot-[a-z0-9-]+-[0-9a-f]{16}$/;
const archive = /^https:\/\/cnb\.cool\/rustsbi\/rustsbi\/-\/git\/raw\/perf-boot-results\/serial\/\d{4}-\d\d-\d\d\/virt-[a-z0-9-]+\.log\.gz$/;
const api = 'https://rustsbi-huabei-ci1.rustsbi.com:44301/v1/jobs/';

export function logAction(s, index, expanded = false) {
  if (!s.job && archive.test(s.serialUrl)) {
    const link = make('a', '下载串口日志', 'log-button');
    link.href = s.serialUrl;
    link.setAttribute('aria-label', '下载第 ' + index + ' 次启动日志');
    return link;
  }
  if (!hardware.test(s.job) || s.serialUrl !== api + s.job + '/serial.log') return make('span','—');
  const button = make('button', '复制下载命令', 'log-button');
  button.type = 'button';
  button.setAttribute('aria-label','复制第 ' + index + ' 次串口日志下载命令');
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
      if (expanded) code.parentElement.open = true;
      window.getSelection().selectAllChildren(code);
    }
  };
  wrapper.append(button);
  if (expanded) {
    const details = make('details');
    details.append(make('summary', '串口日志 API'), make('p','在本地设置项目令牌环境变量 CI_TOKEN 后执行。'), code);
    if (s.serialSha256) details.append(make('code', 'SHA256 ' + s.serialSha256));
    wrapper.append(details);
  } else {
    code.hidden = true;
    wrapper.append(code);
  }
  return wrapper;
}

export function change(value, reference) {
  if (!(reference > 0)) return make('span', '暂无可比数据', 'delta');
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

function phases(component, impl, withSpl) {
  const loader = component === 'uboot' ? [['U-Boot proper', '#d37b34']]
    : component === 'edk2' ? [['EDK2 SEC','#b56297'], ['EDK2 DXE','#d37b34'],
      ['EDK2 BDS','#376194'], ['Linux EFI stub','#53ab96']] : [];
  const kernel = ['内核入口准备', '内核基础初始化', '初始任务准备', '多核与调度准备',
    '驱动与子系统', '用户空间准备', '执行 /init'];
  const spl = withSpl ? [['U-Boot SPL','#4b7098']] : [];
  return [...spl, [impl,colors[0]], ...loader, ...kernel.map((label,i) => [label,colors[i+1]])];
}

export function chart(data, component, withSpl = false) {
  const groups = series(data);
  let selected = 0;
  const bars = el('bars');
  const cards = el('numbers');
  const metrics = [['median', '中位数', .5], ['p95', 'P95', .95]];
  function draw(key, title, q) {
    for (const card of cards.children) card.setAttribute('aria-pressed', String(card.dataset.key === key));
    el('metric').textContent = '启动阶段 · ' + title + '（ms）';
    const max = Math.max(...groups.map(([,row]) => row?.stats[key] || 0));
    const unit = 10 ** Math.floor(Math.log10(max));
    const limit = [1,1.2,1.4,1.6,1.8,2,2.5,3,3.5,4,4.5,5,6,7,8,9,10]
      .map(n => n * unit).find(n => n >= max) || max;
    document.querySelector('.axis').replaceChildren(...[0,1,2,3,4].map(i =>
      make('span',String(Number((i*limit/4).toFixed(3))))));
    bars.replaceChildren();
    for (const [i,[name,row]] of groups.entries()) {
      const grid = make('span',null,'gridlines');
      if (!row) {
        const line = make('div', null, 'sample no-sample');
        grid.append(make('span', '暂无可比数据'));
        line.append(make('span',name), grid, make('span','—'));
        bars.append(line);
        continue;
      }
      const total = row.stats[key];
      const times = stacked(row.samples, q);
      const labels = phases(component, i === 1 ? 'OpenSBI' : 'RustSBI', withSpl);
      const line = make('button',null,'sample');
      line.type = 'button';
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
      line.append(make('span',name),grid,make('span',format(total)));
      line.onclick = () => {
        selected = i;
        for (const b of bars.querySelectorAll('button')) b.setAttribute('aria-pressed',String(b === line));
        el('picked').textContent = name + ' · ' + title + '分段（ms）';
        el('legend').replaceChildren(...times.map((time,n) => {
          const entry = make('div');
          entry.style.setProperty('--mark',labels[n][1]);
          entry.append(make('span',labels[n][0]), make('strong',time.toFixed(3)));
          return entry;
        }));
      };
      bars.append(line);
    }
    bars.children[selected].click();
  }
  cards.replaceChildren();
  for (const [key,title,q] of metrics) {
    const button = make('button');
    button.type = 'button';
    button.dataset.key = key;
    const total = data.stats[key];
    button.append(make('span','RustSBI · ' + title, 'stat-name'), make('strong',ms(total)));
    for (const [i,label] of [[1,'相比 OpenSBI'], [2,'相比昨天']]) {
      const rel = make('span', null, 'comparison');
      rel.append(make('span', label), change(total, groups[i][1]?.stats[key]));
      button.append(rel);
    }
    button.onclick = () => draw(key,title,q);
    cards.append(button);
  }
  cards.firstChild.click();
}
