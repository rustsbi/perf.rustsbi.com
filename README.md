# RustSBI 性能测试

静态站默认展示 SpacemiT K3 实板的 CNB 每日 mbench 流水线最近一次通过的结果，包含每个基准项目的中位数和 P95，以及同环境的 OpenSBI 对比和前一日结果。页面支持按 SBI 扩展分组、查找和切换计量单位。

CNB 在同一 runner 交错启动当前 RustSBI、参照 RustSBI 和 OpenSBI 各 10 次。表中的中位数和 P95 各取每轮对应指标的中位数。变化百分比取同一轮新旧耗时比值的中位数，悬停百分比可查看四分位范围。

CNB 按北京时间归档报告。CNB 定时触发站点发布，GitHub Actions 另每 15 分钟检查一次，补同步较晚完成的报告。点击「原始 JSON」可下载包含逐轮测量数据的 `latest.json`。实板的采样方式、失败数、跨轮状态和 hart 隔离警告可在「测量详情」中展开查看。

SBI 测试的地址为 `/sbi/<平台>`，系统启动耗时的地址为 `/boot/<平台>`，例如 [K1 性能](https://perf.rustsbi.com/sbi/k1-board) 和 [K1 启动耗时](https://perf.rustsbi.com/boot/k1-board)。启动页用 `?test=` 选择其他启动路径。首页和 `/sbi/` 直接提供默认 K3 实板的页面，浏览器将地址更新为 `/sbi/k3-board`，无需跳转。GitHub Pages 备份的独立页面地址带 `.html` 后缀。

每个 SBI 页面内嵌样式、脚本、图标、本平台的摘要和默认基准的 14 天趋势。打开页面只需一次请求即可显示表格和图表。内嵌报告按字段分列，结构相同的对象共用一份键名列表，由 `inline-report.js` 无损还原。独立的 JSON 下载文件仍保留原字段和精度。

切换趋势基准时，浏览器按需加载对应的 `trends/<内容摘要>.json`。当日数据来自页面，之前 13 天的数据按基准名称、单位和并行 hart 数匹配。切换计量单位或重新选择已加载的基准无需再次下载。报告和趋势文件沿用原目录，QEMU virt 使用根目录，QEMU SpacemiT K3 使用 `k3/`，K3 实板使用 `k3-board/`。

中位数、P95、配对变化及其四分位数直接取自每日 CNB 报告。Pages 工作流在发布时按同一基准的中位数算出相对 OpenSBI 和前一日的变化，缺测或基线为零时不提供比值。浏览器使用未舍入的变化值排序，显示时将百分比保留到小数点后一位。

在仓库根目录运行 `python .github/scripts/build-history.py` 生成 SBI 页面数据，再运行 `python .github/scripts/boot_summary.py dist/boot/data.json dist/boot/summary.json` 生成启动页数据。运行 `python -m http.server 8000 --directory dist` 可以本地预览。要使用完整的 QEMU virt 历史归档，在启动服务器前运行 `python .github/scripts/build-history.py dist/latest.json <归档目录>/reports dist/summary.json`。归档按 `YYYY-MM-DD.json` 命名。

要验证发布版的首屏请求，生成页面数据后用 Node.js 和 Python 执行以下命令。将 `site` 设为尚不存在的输出目录，构建脚本会保留 `dist` 中的源文件。

```sh
npx --yes esbuild@0.28.2 dist/app.js --bundle --minify --charset=utf8 --outfile=dashboard.bundle.js
python .github/scripts/build_dashboard.py dist site dashboard.bundle.js
python -m http.server 8000 --bind 127.0.0.1 --directory site
```

## ESA Pages 发布

站点从同一次构建生成 GitHub Pages 备份和 ESA Pages 发布包。运行 `python .github/scripts/esa_assets.py <已构建站点> <新目录>` 生成发布包。输入目录需要有已嵌入摘要的启动页。每个平台以最新报告的北京日期为准，保留当天及之前 13 个自然日的趋势。启动详情以启动报告的北京日期为准。缺测留空，CNB 原始归档不受影响。

独立的 `publish-esa` 任务仅在 `main` 上执行。仓库变量 `ESA_OIDC_PROVIDER_ARN` 和 `ESA_ROLE_ARN` 指定阿里云身份提供商和角色，任务通过 GitHub OIDC 取得临时凭据并发布到 `rustsbi-perf`。工作流分别检查 GitHub 源站的 `/deployment.json` 和 ESA 的 `/esa-revision.json`，若版本落后则重试。

[CNB 流水线](https://cnb.cool/rustsbi/rustsbi/-/blob/cnb-ci/.cnb.yml) · [CNB 原始报告](https://cnb.cool/rustsbi/rustsbi/-/git/raw/perf-results/latest.json)

## QEMU SpacemiT K3

[切换到 K3](https://perf.rustsbi.com/sbi/qemu-k3-pico-itx) 可查看独立的测试结果、串口日志和 14 天趋势。跨平台的 hart 数、时钟和宿主机不同，百分比仅在同一平台内计算。

[CNB 流水线](https://cnb.cool/rustsbi/rustsbi/-/blob/cnb-ci/.cnb.yml) 每天北京时间 03:15 与其他平台一同启动，也可通过 `web_trigger_k3` 手动触发。测试使用本次同步的 RustSBI 提交，以最近一次成功的 K3 提交为基线。三组固件共用修复了工作 hart 定时器的 mbench `1332c46`，每组预热一次，再交错采集十轮。

流水线申请 20 个逻辑 CPU，通过 QMP 将八个 vCPU 绑定到不同核心，另用一个核心运行 QEMU 辅助线程。报告的 `sampling.hostPlacement` 记录实际绑定情况。

使用 Process Mission QEMU 的 `k3-pico-itx` 默认 8 个 X100 hart 和 2 GiB RAM，加载校验过的 SDK 设备树。该版本的 X100 模型默认不提供 PMP，且不允许命令行开启。工作流编译 QEMU 时为 X100 启用 PMP，并在设备树中补充 32 MiB 固件 RAM。三组固件使用同一模拟器和设备树。动态固件位于 `0x100000000`，mbench ELF 位于 `0x102000000`。验证通过后将[最新报告](https://cnb.cool/rustsbi/rustsbi/-/git/raw/perf-k3-results/latest.json)、每日归档和原始日志写入 CNB 的 `perf-k3-results` 分支。Pages 部署时从各自的归档生成各平台的历史文件。

## 实板采样

K1、K3、EIC7700X、F101 RV32 和 F101 RV64 各自使用同一份 mbench 对比两种固件。RustSBI 和 OpenSBI 各预热一次，再交错测量十轮，每轮交换先启动的固件。预热不计入统计。每项的中位数与 P95 分别取十轮对应指标的中位数。跨轮状态不一致的项目不计算耗时。旧的单次报告仍按原采样次数展示。

## SpacemiT K3 实板

[实板页面](https://perf.rustsbi.com/sbi/k3-board) 每天北京时间 03:15 与两个 QEMU 目标一起触发，也可通过 `web_trigger_k3_board` 手动运行。由 ci1 依次冷启动 RustSBI 和 [SpacemiT OpenSBI](https://github.com/spacemit-com/opensbi/tree/61cd5319681ead5d8cd025b64df1ef78a8731712)，使用同一份 mbench。U-Boot 只加载到 RAM，每次结束后断电。

[实板报告](https://cnb.cool/rustsbi/rustsbi/-/git/raw/perf-k3-board-results/latest.json) 独立保存在 `perf-k3-board-results`。下载包只包含 mbench 串口帧与运行清单。测试失败与跳过分开计数。缺少完整结束记录、镜像校验失败或未确认断电时保留上次报告。

## SpacemiT K1 实板

[K1 页面](https://perf.rustsbi.com/sbi/k1-board) 展示 MUSE Card V20 的 RustSBI 和 OpenSBI 实测。ci1 通过串口加载动态固件和 quick 模式的 mbench。板上配置为 8 hart、24 MHz 时基。从核启动超时时，报告保留失败和跳过的项目。没有完整的 OpenSBI 测量时不计算对照百分比。

每天北京时间 03:15 触发，也可用 CNB 的 web_trigger_k1_board 手动运行。[独立归档](https://cnb.cool/rustsbi/rustsbi/-/tree/perf-k1-board-results) 用于生成 14 天趋势。首份报告来自 2026-12-18 的 ci1 实测，随站点提供脱敏后的 mbench 帧和镜像摘要。后续 CNB 报告提供对应的构建和串口记录链接。

## 全志 D1 实板

[D1 页面](https://perf.rustsbi.com/sbi/d1-board) 展示 LCPI D1 V1.3 上玄铁 C906 单核的 RV64 quick 测试。ci1 使用同一份设备树和 mbench 镜像，分别预热 RustSBI 和 OpenSBI，再交错测量十轮。每次启动结束后检查串口是否返回 U-Boot。

CNB 每天北京时间 03:15 运行，也可手动触发 web_trigger_d1_board。站点从 [perf-d1-board-results](https://cnb.cool/rustsbi/rustsbi/-/tree/perf-d1-board-results) 刷新报告和历史曲线。

## 全志 F101 实板

[EIC7700X 页面](https://perf.rustsbi.com/sbi/eic7700x-board) 展示 EBC7700 SBC A1 的四核 RustSBI 实测。ci1 通过串口加载动态固件、精简设备树和 quick 模式的 mbench。首份报告在 WayEnable 为 0 时采集，L3 启用一路（256 KiB）。mbench 的板级补丁在输出结束后触发冷复位，CI 确认串口返回 M 模式 U-Boot。CNB 每天北京时间 03:15 依次运行 RustSBI 和上游 OpenSBI，也可用 web_trigger_eic7700x_board 手动触发。结果保存在 [perf-eic7700x-board-results](https://cnb.cool/rustsbi/rustsbi/-/tree/perf-eic7700x-board-results)。

[F101 页面](https://perf.rustsbi.com/sbi/f101-board) 展示 Yuzuki Neko 的单核 RV64 实测。ci1 通过串口将 RustSBI 动态固件、设备树和 quick 模式的 mbench 载入内存。测试结束后通过看门狗复位，确认返回 U-Boot 后发布结果。每天北京时间 03:15 触发，也可以手动运行 `web_trigger_f101_board`。结果分支为 `perf-f101-board-results`。

[F101 RV32 页面](https://perf.rustsbi.com/sbi/f101-rv32-board) 展示同一块板上的 RV32 RustSBI 和 OpenSBI 数据。每天北京时间 03:15 与 RV64 任务一起触发，共用串口队列。可手动运行 `web_trigger_f101_rv32_board`，结果分支为 `perf-f101-rv32-board-results`。

## 嘉楠 K230 实板

[K230 页面](https://perf.rustsbi.com/sbi/k230-board) 从 CNB 的 `perf-k230-board-results` 分支读取报告和历史记录。使用 01Studio CanMV 的 CPU0（玄铁 C908），通过 UART0 加载固件，同一份设备树和 mbench 用于 RustSBI 与 OpenSBI。首份有效报告发布前，页面显示暂无报告。

## 系统启动耗时

[系统启动耗时](https://perf.rustsbi.com/boot/)按启动组件和目标系统的组合选择测试项。直启、经 U-Boot proper 和经 EDK2 均从 RustSBI 或 OpenSBI 入口计到 Linux PID 1 第一条用户态指令。全志 D1、F101 两种位宽和 V821 另有 SyterKit → SBI → Linux，从 RAM 中的 SyterKit 程序开始，计入加载 SBI 的时间，不含 ROM 和 DDR 训练。默认优先 K3 等实板，QEMU 需要主动选择。两种实现交替运行，各做十次，在同一张图查看 RustSBI、OpenSBI 和昨天的 RustSBI。中位数与 P95 均按总耗时排序，各阶段使用同一对样本和权重插值。按未取整的分位数计算相比 OpenSBI 和昨天的百分比。仅使用前一北京自然日同配置的实测样本。

实板单独列出已识别的前级，包括部分板卡的 U-Boot SPL。板载加载器包含交互与上传，缺少同一计数器的 SPL 入口与出口，故只显示启动顺序。QEMU 的 U-Boot 路径还可切换到 SPL 入口重新计算总耗时和分段。EDK2 路径单独记录 SEC、DXE、BDS 与 Linux EFI stub。详见[计时程序](https://cnb.cool/rustsbi/rustsbi/-/tree/cnb-ci/.cnb/boot)。

部署时，`boot_summary.py` 根据原始计数生成[摘要](https://perf.rustsbi.com/boot/summary.json)，与样式和脚本一起嵌入启动页。切换主板、路径、中位数与 P95 无需下载完整记录。展开逐次计时、配置或历史时，页面按需读取对应主板和路径的详情，文件名包含内容摘要。

[启动日报](https://perf.rustsbi.com/boot/data.json)包含计数器原值、计时频率、当前统计和 14 天内的历史记录。实板样本的 `serialUrl` 需要 CI1 项目授权，页面生成使用本地环境变量 `CI_TOKEN` 的下载命令。QEMU 日志按原始 SHA256 归档，可直接下载。页面不接收令牌。

CNB 每天北京时间 00:05 启动独立测量。Pages 同步 `perf-boot-results/latest.json` 时，会运行 `python3 .github/scripts/boot_report.py dist/boot/data.json` 复核数据。无效快照不会覆盖本站记录。实板使用精简测试镜像，关闭 SBI 自身诊断和 Linux 控制台，保留 U-Boot 和 EDK2 自身输出。上电到被测组件入口及 PID 1 后的服务初始化不计时。
