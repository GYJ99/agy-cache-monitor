# 开发进展记录

本仓库包含三套纯本地只读的编程智能体监控插件：
1. [`orca-plugin/`](../orca-plugin)：Orca 多智能体实时缓存命中与生成速度监控插件（`AGY Cache Monitor / AI 缓存监控`）。
2. [`agy-sidecar-plugin/`](../agy-sidecar-plugin)：Antigravity IDE Sidecar 侧边栏实时缓存监控插件。
3. [`orca-usage-insights/`](../orca-usage-insights)：Orca 全编程智能体用量与双币种（USD/CNY）花费统计插件（`Agent Usage Insights`）。

---

## 迭代里程碑

### 一、AI 缓存与速度监控插件（`orca-plugin` & `agy-sidecar-plugin`）
- **v0.1.0**：完成零依赖日志解析核心 [`core/monitor-core.mjs`](../core/monitor-core.mjs)，实现 Orca 底部状态栏 + 侧边栏面板以及 Antigravity IDE Sidecar 离线仪表盘（0 Skill / 0 Rule / 0 Hook / 0 MCP，零额外 Token 开销）。
- **v0.2.0**：新增 [`orca-plugin/src/orca-context.ts`](../orca-plugin/src/orca-context.ts)，结合 Orca `workspace.changed` 事件与本地状态库只读解析，实现切换 Orca 工作区/会话标签页时自动同步当前会话与可读标题。
- **v0.3.0**：
  - 扩展支持 **Antigravity、Codex、Claude Code、Grok、Devin、Qoder CN、Pi、OpenCode、OMP** 9 大智能体，增量热扫描 50 个最近会话约 21ms。
  - 新增每轮输出速度（`t/s`）与会话平均速度统计，逐轮明细表增加「速度」列，状态栏同步展示智能体前缀与实时速度。

### 二、Agent Usage Insights 多智能体用量与花费插件（`orca-usage-insights`）
- **v0.1.0**：实现 10 大编程智能体（含 Cursor 本地会话检测）统一采集器 [`collector.ts`](../orca-usage-insights/src/collector.ts)、主流模型定价与双币种折算引擎 [`pricing.ts`](../orca-usage-insights/src/pricing.ts)，支持 `今日 / 近7天 / 近一月 / 全部` 四维度统计与每日分智能体平滑面积图。
- **v0.1.1**：修复 `tokenTrackingNote` 可选字段序列化问题，增加全层级严格纯 JSON 序列化保护与单元测试断言。
- **v0.2.0**：
  - 固定顶部智能体筛选胶囊与明细列表排序（`filterChips`），勾选切换智能体时界面布局与数值永不跳动。
  - 新增 [`fx.ts`](../orca-usage-insights/src/fx.ts) 每日单次实时美元/人民币汇率拉取与本地缓存（`open.er-api.com` 主源 + `api.frankfurter.dev` 备源），支持手动覆盖与一键还原。
- **v0.3.0**：
  - 原创设计「精密极光遥测光轨」矢量顶栏底图，原生适配浅色与深色双主题。
  - 默认打开视图调整为「今日（`today`）」。
