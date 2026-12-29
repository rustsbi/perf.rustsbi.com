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

export function chart(data, component) {
  const labels = [component, '内核入口准备', '内核基础初始化', '初始任务准备', '多核与调度准备', '驱动与子系统', '用户空间准备', '执行 /init'];
  const {stats, samples} = data;
  const ordered = samples.map((s, i) => ({...s, index: i+1})).sort((a,b) => a.ms-b.ms);
  const mid = (samples.length-1)/2;
  const bars = el('bars');
  bars.replaceChildren();
  el('numbers').replaceChildren();
  for (const [key,val] of [['中位数',stats.median],['P95',stats.p95],['最快',stats.min],['最慢',stats.max]]) {
    const div = make('div');
    div.append(make('dt',key),make('dd',format(val)));
    el('numbers').append(div);
  }
  const unit = 10 ** Math.floor(Math.log10(stats.max));
  const limit = [1,1.2,1.4,1.6,1.8,2,2.5,3,3.5,4,4.5,5,6,7,8,9,10]
    .map(n => n * unit).find(max => max >= stats.max);
  const step = limit / 4;
  const axis = document.querySelector('.axis');
  axis.replaceChildren(...[0,1,2,3,4].map(i => make('span',String(Number((i*step).toFixed(3))))));
  const select = (sample, button) => {
    for (const b of bars.children) b.setAttribute('aria-pressed',String(b === button));
    el('picked').textContent = '第 ' + sample.index + ' 次启动 · ' + ms(sample.ms);
    const legend = el('legend');
    legend.replaceChildren();
    sample.phases.forEach((duration,i) => {
      const entry = make('div');
      entry.style.setProperty('--mark',colors[i]);
      entry.append(make('span',labels[i]),make('strong',duration.toFixed(3)));
      legend.append(entry);
    });
    const serial = el('serial');
    serial.replaceChildren();
    serial.append(make('span', sample.job || 'QEMU virt · 第 ' + sample.index + ' 次'),logAction(sample,sample.index,true));
  };
  for (const [i,s] of ordered.entries()) {
    const middle = Math.abs(i-mid) <= .5;
    const label = (i === 0 ? '最快' : i === samples.length-1 ? '最慢' : i === mid ? '中位' : middle ? '中间' : '') + ' #' + s.index;
    const line = make('button',null,'sample' + (middle ? ' middle' : ''));
    line.type = 'button';
    line.setAttribute('aria-label',label + '，' + ms(s.ms) + '，查看阶段明细');
    const grid = make('span',null,'gridlines');
    const bar = make('span',null,'bar');
    bar.style.width = 100 * s.ms / limit + '%';
    s.phases.forEach((time,n) => {
      const segment = make('i');
      segment.style.width = 100 * time / s.ms + '%';
      segment.style.backgroundColor = colors[n];
      segment.title = labels[n] + ' · ' + time.toFixed(3) + ' ms';
      bar.append(segment);
    });
    grid.append(bar);
    line.append(make('span',label),grid,make('span',format(s.ms)));
    line.onclick = () => {
      const url = new URL(location.href);
      url.searchParams.set('run',s.index);
      history.replaceState(null,'',url);
      select(s,line);
    };
    bars.append(line);
  }
  const run = Number(new URLSearchParams(location.search).get('run'));
  const chosen = ordered.findIndex(s => s.index === run);
  const selected = chosen < 0 ? Math.floor(mid) : chosen;
  select(ordered[selected],bars.children[selected]);
}
