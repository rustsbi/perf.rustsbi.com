# RustSBI 性能测试

静态站展示 CNB 每日 mbench 流水线最近一次通过的结果，包含每个基准项目的中位数和 P95，以及同环境的 OpenSBI 对比和前一日结果。页面支持按 SBI 扩展分组、查找和切换计量单位。

CNB 在同一 runner 交错启动当前 RustSBI、参照 RustSBI 和 OpenSBI 各 10 次。表中的中位数和 P95 各取每轮对应指标的中位数。变化百分比取同一轮新旧耗时比值的中位数，悬停百分比可查看四分位范围。

CNB 在 perf-results 分支按北京时间归档报告，并通过 latest.json 发布最新结果和前一日记录。GitHub Pages 工作流每 15 分钟检查一次报告，更新站点的 JSON 副本，浏览器从本站读取该文件。报告包含 RustSBI、mbench 和 QEMU 提交，以及对应的 CNB 构建链接。

在仓库根目录运行 `python -m http.server 8000 --directory dist` 可以本地预览。将 CNB 的最新报告 保存为 dist/latest.json 即可预览真实数据。

[CNB 流水线](https://cnb.cool/rustsbi/rustsbi/-/blob/cnb-ci/.cnb.yml) · [CNB 原始报告](https://cnb.cool/rustsbi/rustsbi/-/git/raw/perf-results/latest.json)
