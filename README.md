<div align="center">

![AGY Cache Monitor & Agent Usage Insights](./assets/hero-banner.png)

# AGY Cache Monitor & Agent Usage Insights

**零 Token 税、纯本地只读的多编程智能体实时缓存命中、输出速度 (`t/s`) 与双币种（USD / CNY）用量监控套件**

[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e?style=flat-square)](./LICENSE)
[![Node.js >= 22](https://img.shields.io/badge/Node.js-%3E%3D22-38bdf8?style=flat-square)](#环境要求)
[![Runtime Dependencies: 0](https://img.shields.io/badge/Runtime%20Deps-0-8b5cf6?style=flat-square)](#隐私与安全承诺)
[![Orca Plugin](https://img.shields.io/badge/Orca-Plugin%20Suite-f59e0b?style=flat-square)](#快速安装)
[![Antigravity Sidecar](https://img.shields.io/badge/Antigravity-Sidecar-06b6d4?style=flat-square)](#3-antigravity-ide-sidecar-侧边栏插件)

</div>

---

## ✨ 项目简介

本仓库包含三套**零第三方依赖、纯本地只读**的插件，解决日常同时使用多个 AI 编程智能体时的两大痛点：
1. **实时看不清当前会话的 KV-Cache 命中率、上下文膨胀和每轮生成速度** → **`AI 缓存监控`**（Orca 插件 + Antigravity IDE Sidecar）
2. **多智能体分散在各目录，无法统一统计今日 / 近 7 天 / 近一月 / 全部的 Token 消耗与美元/人民币折合花费** → **`Agent Usage Insights`**（Orca 插件）

---

## 📸 界面预览

### 1. Agent Usage Insights（浅色 / 深色双主题自适应）

> 默认打开即显示 **「今日」**，支持一键切换 `今日 / 近7天 / 近一月 / 全部`、`Tokens / 美元($) / 人民币(¥)`、智能体多选过滤（固定排序不跳动）与每日自动实时汇率。

| 浅色极光主题（Light） | 深色曜石主题（Dark） |
| :---: | :---: |
| ![Agent Usage Insights Light](./assets/usage-insights-light.png) | ![Agent Usage Insights Dark](./assets/usage-insights-dark.png) |

### 2. AI 缓存与速度监控（Orca 侧边栏 + 底部状态栏 + Antigravity Sidecar）

> 实时跟随当前聚焦的 Orca 会话窗口（自动识别 9 大智能体），底部状态栏常驻命中率、上下文长度与实时速度 (`t/s`)，逐轮明细高亮切模型掉缓存、缓存骤降与单轮大输入。

![AI Cache and Speed Monitor Preview](./assets/cache-monitor-preview.png)

---

## 🧩 套件包含的 3 个插件

| 目录 | 插件名称 | 适用宿主 | 核心能力 |
| :--- | :--- | :--- | :--- |
| [`orca-plugin/`](./orca-plugin) | **AI 缓存监控** (`agy-cache-monitor`) | **Orca** | 兼容 **9 大智能体**，自动跟随 Orca 当前会话窗口，底部状态栏 + 侧边栏逐轮缓存命中率与 **每轮输出速度 (`t/s`)** |
| [`orca-usage-insights/`](./orca-usage-insights) | **Agent Usage Insights** (`agent-usage-insights`) | **Orca** | 兼容 **10 大智能体**，默认展示 **今日**，支持 `今日 / 近7天 / 近一月 / 全部`、双币种 (`$`/`¥`) 折算、每日单次实时汇率、分智能体面积趋势图与按模型/按日账单 |
| [`agy-sidecar-plugin/`](./agy-sidecar-plugin) | **AGY Cache Monitor** (`agy-cache-monitor`) | **Antigravity IDE** | 原生 `SIDECAR_UI_ENTRYPOINT_AUX_PANE` 侧边栏实时趋势仪表盘，同时支持 `--standalone` 本地浏览器独立预览 |

---

## 🤖 支持的 10 大编程智能体

| 智能体 | 本地只读数据源 | 用量 & 费用统计 | 实时缓存 & 窗口跟随 | 每轮速度 (`t/s`) 来源 |
| :--- | :--- | :---: | :---: | :--- |
| **Claude Code** | `~/.claude/projects/**/*.jsonl` | ✅ | ✅ | 原生耗时 / 相邻步骤估算 |
| **Codex** | `~/.codex/sessions/**/*.jsonl` | ✅ | ✅ | 差分间隔估算 |
| **Antigravity** | `~/.gemini/antigravity*/brain/**/transcript.jsonl` | ✅ | ✅ | 相邻步骤耗时估算 |
| **Grok** | `~/.grok/sessions/*/*/updates.jsonl` | ✅（优先原生计费） | ✅ | 原生 `apiDurationMs` |
| **Devin** | `~/.local/share/devin/cli/sessions.db` (SQLite) | ✅ | ✅ | 原生 `tokens_per_sec` |
| **Qoder CN** | `~/.qoder-cn/projects/*/*.jsonl` | ✅ | ✅ | 原生耗时 / 相邻步骤估算 |
| **Pi** | `~/.pi/agent/sessions/**/*.jsonl` | ✅（优先原生计费） | ✅ | 原生 `durationMs` |
| **OpenCode** | `~/.local/share/opencode/opencode.db` + JSON | ✅（优先原生计费） | ✅ | 原生 `completed - created` |
| **OMP** | `~/.omp/**/*.jsonl` | ✅（优先原生计费） | ✅ | 原生 `durationMs` |
| **Cursor** | `Cursor/User/globalStorage/state.vscdb` (SQLite) | 🟡（检测本地会话数 / 非零 Token） | — | — |

---

## 🔒 隐私与安全承诺

- **零额外 Token 税**：所有插件均**不注册任何 Skill、Rule、Hook 或 MCP Server**，不会向模型系统提示词注入任何额外字节。
- **纯本地只读，绝不读正文**：仅解析本地日志中的数值与时间戳元数据（`input_tokens`、`cache_read_tokens`、`output_tokens`、`created_at`、`model`、`cost`），不读取、不存储、不展示任何对话正文或密钥。
- **极简联网边界**：
  - `AI 缓存监控`（Orca & Sidecar）：**100% 离线，零外联网络请求**。
  - `Agent Usage Insights`：仅用于获取实时 `USD → CNY` 汇率（主源 `open.er-api.com`，备源 `api.frankfurter.dev`），**每个自然日最多请求 1 次**并持久化缓存至 `~/.cache/orca-agent-usage-insights/fx-cache.json`，不携带任何本地数据；断网自动回退至历史缓存或手动汇率。
- **最小权限原则**：`Agent Usage Insights` 声明 `capabilities: []`；`AI 缓存监控` 仅声明只读 `workspace:read` 用于监听工作区切换。

---

## 🚀 快速安装

### 环境要求
- **Node.js `>= 22.16`**（使用内置 `node:sqlite`，**无需 `npm install`**）
- **Orca Desktop `>= 1.4.248`** 和/或 **Google Antigravity IDE**

先克隆仓库到本地：
```bash
git clone https://github.com/GYJ99/agy-cache-monitor.git
cd agy-cache-monitor
```

### 1. 安装 Orca 插件：`Agent Usage Insights`（10 智能体用量与花费）

先运行以下命令预览权限清单并获取审批指纹：
```bash
orca plugin install ./orca-usage-insights
```
确认权限无误后，按终端提示加上 `--approve <fingerprint>` 完成安装，并打开侧边栏：
```bash
orca plugin open local.agent-usage-insights --panel agent-usage-insights
```

### 2. 安装 Orca 插件：`AI 缓存监控`（9 智能体实时缓存与速度）

预览权限并获取审批指纹：
```bash
orca plugin install ./orca-plugin
```
确认权限并加上 `--approve <fingerprint>` 安装后，打开侧边栏：
```bash
orca plugin open local.agy-cache-monitor --panel agy-cache-monitor
```

### 3. 安装 Antigravity IDE Sidecar 侧边栏插件

```bash
agy plugin install ./agy-sidecar-plugin
agy plugin enable agy-cache-monitor
```
重启或刷新 Antigravity IDE 后，在右上角辅助面板 `+` 中打开 **AGY 缓存监控** 即可。

也支持独立模式直接在本地浏览器打开预览（仅绑定 `127.0.0.1`）：
```bash
node ./agy-sidecar-plugin/sidecars/cache-monitor/server.mjs --standalone --port 18765
```

---

## 🛠 本地校验与自测

```bash
# 1. 共享核心解析引擎单元测试
node --test ./core/monitor-core.test.mjs

# 2. Orca 插件：AI 缓存监控 校验、单测与组件渲染检查
orca plugin validate ./orca-plugin --json
orca plugin test ./orca-plugin --json
orca plugin check ./orca-plugin --json

# 3. Orca 插件：Agent Usage Insights 校验与单测
orca plugin validate ./orca-usage-insights --json
orca plugin test ./orca-usage-insights --json

# 4. Antigravity Sidecar 严格校验与端到端自测
agy plugin validate --strict ./agy-sidecar-plugin
node ./agy-sidecar-plugin/sidecars/cache-monitor/server.mjs --test
```

---

## 📁 目录结构

```text
agy-cache-monitor/
├── assets/                        # README 高清脱敏展示图
├── core/                          # 共享零依赖解析引擎与单元测试
├── orca-plugin/                   # Orca 插件 1：9 智能体缓存与速度监控（自动跟随窗口）
├── orca-usage-insights/           # Orca 插件 2：10 智能体用量与双币种花费统计（每日实时汇率）
├── agy-sidecar-plugin/            # Antigravity IDE Sidecar 侧边栏插件
├── scripts/                       # 核心引擎同步脚本
├── doc/                           # 阶段迭代进展文档
├── LICENSE                        # MIT License
└── README.md
```

---

## 📄 License

[MIT](./LICENSE)
