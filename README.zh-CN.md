<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Spartina-Technology/agent-continue/main/docs/assets/hero-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/Spartina-Technology/agent-continue/main/docs/assets/hero-light.svg">
  <img alt="Agent Continue — ChatGPT / Your Dot 后台定时续发与系统级 Windows + OpenSSH MCP 守护桥" src="https://raw.githubusercontent.com/Spartina-Technology/agent-continue/main/docs/assets/hero-dark.svg" width="100%">
</picture>

<br/>

[![GitHub Release](https://img.shields.io/github/v/release/Spartina-Technology/agent-continue?style=flat-square&logo=github&color=002FA7)](https://github.com/Spartina-Technology/agent-continue/releases/latest)
[![Extension CI](https://img.shields.io/github/actions/workflow/status/Spartina-Technology/agent-continue/test.yml?branch=main&style=flat-square&logo=githubactions&label=CI&color=0a0a0a)](https://github.com/Spartina-Technology/agent-continue/actions/workflows/test.yml)
[![Chrome 应用商店](https://img.shields.io/badge/Chrome_应用商店-Manifest_V3_纯净版-002FA7?style=flat-square&logo=googlechrome&logoColor=white)](https://chromewebstore.google.com/detail/agent-continue-background/jgjoeiidbnpmgbbhhmphicehbcdgbhga)
[![MCP 2025-11-25](https://img.shields.io/badge/MCP-2025--11--25_Streamable_HTTP-0a0a0a?style=flat-square)](https://github.com/Spartina-Technology/agent-continue/blob/main/bridge/README.md)
[![OpenAI 官方隧道](https://img.shields.io/badge/OpenAI_官方隧道-v0.0.22_全自动托管-002FA7?style=flat-square)](https://github.com/Spartina-Technology/agent-continue/blob/main/bridge/README.md)
[![License: MIT](https://img.shields.io/badge/License-MIT-525252?style=flat-square)](LICENSE)

<p>
  <a href="README.md">English</a> · <strong>简体中文</strong>
</p>

<p>
  <a href="https://chromewebstore.google.com/detail/agent-continue-background/jgjoeiidbnpmgbbhhmphicehbcdgbhga">Chrome 应用商店</a> ·
  <a href="https://github.com/Spartina-Technology/agent-continue/releases/latest">版本下载 (v5.6.0)</a> ·
  <a href="https://github.com/Spartina-Technology/agent-continue/blob/main/docs/ENGINEERING-BLOG.zh-CN.md">工程技术长文</a> ·
  <a href="https://1235357.github.io/agent-continue-blog.html">网页交互博客</a> ·
  <a href="https://github.com/Spartina-Technology/agent-continue/blob/main/docs/figures/agent-continue-architecture.drawio">Draw.io 架构源文件</a> ·
  <a href="https://github.com/Spartina-Technology/agent-continue/blob/main/docs/ASSISTANTS.md">多助手接入指南</a> ·
  <a href="https://github.com/Spartina-Technology/agent-continue/blob/main/bridge/README.md">Windows 守护桥</a> ·
  <a href="CHANGELOG.md">更新日志</a> ·
  <a href="PRIVACY.md">隐私政策</a> ·
  <a href="https://github.com/Spartina-Technology/agent-continue/blob/main/SECURITY.md">安全策略</a>
</p>

</div>

---

> [!TIP]
> **v5.6.0 — OpenAI 官方隧道 stdio 安全对齐、`--cws-pure` 端口回退 (`39140..39150`)、DPAPI 密钥保护与安全/UI 统一：**
> **v5.6.0** 在 [`native/desktop-commander/windows-full-mcp.mjs`](https://github.com/Spartina-Technology/agent-continue/blob/main/native/desktop-commander/windows-full-mcp.mjs) stdio 模式默认开启 [`bridge/mcp-security.mjs`](https://github.com/Spartina-Technology/agent-continue/blob/main/bridge/mcp-security.mjs) 策略拦截与 `audit.jsonl` 审计，在 `--cws-pure` 完整支持 `127.0.0.1:39140..39150` 回环端口回退，使用 Windows DPAPI 保护配置期提供的 OpenAI Admin Key，为故障转移备用隧道增加 120 秒恢复冷却期，优化非管理员 `AtLogOn` 计划任务自启（不再依赖 `.vbs` 包装），净化默认接管与高风险自动确认护栏，让 `onInstalled(update)` 智能区分系统环境与已暂停守护桥，并同步提供预构建 Firefox MV3 压缩包 `agent-continue-5.6.0-firefox.zip`。
> 延续 **v5.5.0**（智能未配对自动弹窗、Orbital-Bridge Porcelain/Indigo 界面、联动 [`1235357.github.io/agent-continue.html`](https://1235357.github.io/agent-continue.html)）与 **v5.4.0**（`bridge-port.json` 顺延发现、[`bridge-origin.mjs`](https://github.com/Spartina-Technology/agent-continue/blob/main/bridge-origin.mjs) 与 [`scripts/switch-manifest.mjs`](https://github.com/Spartina-Technology/agent-continue/blob/main/scripts/switch-manifest.mjs)）。

---

## 界面实拍

<table>
  <tr>
    <td width="46%" align="center" valign="top">
      <img src="https://raw.githubusercontent.com/Spartina-Technology/agent-continue/main/docs/assets/preview-extension.png" alt="Agent Continue Chrome 应用商店纯净版控制台" width="100%"/>
      <br/>
      <sub><strong>Product A · Chrome 应用商店纯净扩展</strong><br/>后台定时续发、本地 PDF/DOCX 导入、一键无限循环、零剪贴板与零切页打扰。</sub>
    </td>
    <td width="54%" align="center" valign="top">
      <img src="https://raw.githubusercontent.com/Spartina-Technology/agent-continue/main/docs/assets/preview-bridge-ui.png" alt="Agent Continue Windows 一键统一控制台" width="100%"/>
      <br/>
      <sub><strong>Product B · 独立 Windows 统一控制台（<code>/ui</code>）</strong><br/>一键环境检测 + 自动安装 <code>tunnel-client v0.0.22</code> + 集成官方 <code>doctor</code> + 开机系统级常驻自愈。</sub>
    </td>
  </tr>
</table>

---

## 双产品系统架构

<p align="center">
  <img src="docs/figures/agent-continue-architecture.svg" alt="Agent Continue v5.6.0 — 全链路系统架构与统一安全决策树" width="100%"/>
</p>

<p align="center">
  <strong>深度技术解析与可编辑图源：</strong>
  <a href="https://github.com/Spartina-Technology/agent-continue/blob/main/docs/ENGINEERING-BLOG.zh-CN.md">5 阶段工程实践长文 (中文)</a> ·
  <a href="https://github.com/Spartina-Technology/agent-continue/blob/main/docs/ENGINEERING-BLOG.md">English Blog</a> ·
  <a href="https://1235357.github.io/agent-continue-blog.html">网页交互版</a> ·
  <a href="https://github.com/Spartina-Technology/agent-continue/blob/main/docs/figures/agent-continue-architecture.drawio">架构 Draw.io XML</a> ·
  <a href="https://github.com/Spartina-Technology/agent-continue/blob/main/docs/figures/agent-continue-transport-recovery.svg">双传输与 120s 冷却恢复图</a> ·
  <a href="https://github.com/Spartina-Technology/agent-continue/blob/main/docs/figures/agent-continue-transport-recovery.drawio">恢复 Draw.io XML</a>
</p>

### 版本能力对比

| 核心能力 | Product A · 商店纯净版 | Product B · 独立 Windows 守护桥 | GitHub 完整扩展版 |
| --- | :---: | :---: | :---: |
| **交付产物** | `agent-continue-5.6.0-cws-store.zip` / `agent-continue-5.6.0-firefox.zip` | `agent-continue-windows-bridge.zip` / `install-bridge.ps1` | `agent-continue-5.6.0.zip` |
| **ChatGPT / Your Dot / 按需 Gemini & Claude 定时续发** | ✅ | — *(系统后台服务)* | ✅ |
| **本地 PDF / DOCX / Markdown / HTML 导入** | ✅ | — | ✅ |
| **`nativeMessaging` 权限** | ❌ 无 *(商店纯净合规)* | ❌ 无 *(不依赖浏览器)* | 可选 |
| **默认 OpenAI 官方托管隧道（`v0.0.22`）** | — | ✅ 自动下载校验与看门狗守护 | ✅ 支持 |
| **字面一键：环境+安装+26 工具 MCP+官方 Doctor** | — | ✅ 唯一主按钮全自动完成 | ✅ 集成快速通道 |
| **电脑重启不开 Chrome 仍自动恢复连接** | — | ✅ Windows 计划任务常驻 | 配合守护桥 / 登录恢复 |
| **无组织个人 ChatGPT 直连（OAuth 2.1 PKCE）** | — | ✅ Tailscale / Cloudflare | — |
| **物理急停开关（Kill Switch）与脱敏审计** | — | ✅ 系统托盘 + `/ui` | 配合守护桥 |

---

## 快速上手

### 在浏览器扩展内 3 步直连本机（推荐全新 Windows 电脑）

打开 Chrome / Edge 中的 **Agent Continue**（首次安装会自动弹出完整页面 [`connect.html`](https://github.com/Spartina-Technology/agent-continue/blob/main/connect.html)；或点击插件顶部**「连接这台电脑」**）：

1. **复制命令并唤醒本机连接器** — 点击**「一键复制安装命令」**授予本机 `http://127.0.0.1:39140..39150` 权限，随后按 <kbd>Win</kbd>+<kbd>R</kbd> → <kbd>Ctrl</kbd>+<kbd>V</kbd> → <kbd>Enter</kbd>（免 Git、无 UAC 弹窗、装好自动回连配对）。
2. **仅填入你自己的 OpenAI API Key** — 粘贴 **Admin Key**（`sk-admin-...`）即可全自动新建隧道、安装 `tunnel-client v0.0.22`、配置 26 工具 MCP（含桌面 Computer Use）、注册开机常驻并完成官方 `doctor` 体检 *(普通 Project Key 会在需要时自动展开 Tunnel ID 输入框；密钥绝不写入扩展存储)*。
3. **在 AI 助手完成连接** — 默认保留在 **ChatGPT / Dot**（开发者模式 → Create → Tunnel 保存即可），也可切换到 **Google Gemini**（Connectors → + Custom → Connect to an MCP server，Additional settings 留空直接 Next 并输入 Operator PIN）、**Anthropic Claude** 或 **DeepSeek · Kimi · GLM · MiniMax**（CLI/API/Agent 客户端 `mcpServers` Bearer JSON 配置；其网页版聊天框通常不提供自定义远程 MCP 弹窗）。详见 [`docs/ASSISTANTS.md`](https://github.com/Spartina-Technology/agent-continue/blob/main/docs/ASSISTANTS.md)。

### 1. 安装定时续发扩展（Chrome / Edge / Firefox）
- 直接前往 **[Chrome 应用商店](https://chromewebstore.google.com/detail/agent-continue-background/jgjoeiidbnpmgbbhhmphicehbcdgbhga)** 一键安装，或在 **[GitHub Releases](https://github.com/Spartina-Technology/agent-continue/releases/latest)** 下载开发者解压安装包 `agent-continue-5.6.0.zip`（Firefox 140.0+ 可直接下载预构建 `agent-continue-5.6.0-firefox.zip`，见 [`LOAD-UNPACKED.md`](https://github.com/Spartina-Technology/agent-continue/blob/main/LOAD-UNPACKED.md)），搭配 Windows 守护桥文件（`agent-continue-windows-bridge.zip`、`install-bridge.ps1`、`SHA256SUMS`）即可开箱即用。
- 打开任意 `chatgpt.com` 对话或 Your Dot 标签页（或点击控制台 / `connect.html` 授权访问 Google Gemini 与 Claude 后绑定已有 `/app/<id>` 或 `/chat/<id>` 会话），输入提示词或导入本地文档，绑定目标即可后台运行；随时按 <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Y</kbd> 暂停。

### 2. 全新 Windows 电脑免 Git 一行直装（默认 OpenAI 官方托管）

在**任意一台全新 Windows 10/11 电脑**（无需预装 Git、无需预装 Node.js、无需手动下载 `tunnel-client`、无需手写 YAML），打开 PowerShell 粘贴运行这一行命令即可全自动安装并弹出控制台：

```powershell
irm https://github.com/Spartina-Technology/agent-continue/releases/latest/download/install-bridge.ps1 | iex
```

*（更喜欢图形化压缩包？前往 [GitHub Releases](https://github.com/Spartina-Technology/agent-continue/releases/latest) 下载 `agent-continue-windows-bridge.zip`，解压后直接双击 `Install-AgentContinue-Bridge.cmd`；若已克隆仓库，直接运行 `powershell -ExecutionPolicy Bypass -File .\bridge\Install-WindowsBridge.ps1`。）*

**约 4 秒内全自动完成全部配置：**
1. 自动检查本机 Node.js（`>= 22`，缺失时自动下载便携 LTS ZIP 或通过 `winget` 安装）、PowerShell 与 OpenSSH（`ssh.exe`）。
2. 自动下载并通过 **SHA-256 校验**最新官方 `openai/tunnel-client v0.0.22` 至 `%LOCALAPPDATA%\AgentContinueBridge\bin\tunnel-client.exe`。
3. 自动创建或升级 OpenAI 官方配置，切换为内置 **26 工具 Windows + OpenSSH + Computer Use MCP** 并开启 `mcp.stdio_send_initialized_notification: true`（根除 HTTP 409 初始化拦截）。
4. 注册 **`AgentContinue Bridge Daemon`** Windows 计划任务（`AtLogOn` + 管理员模式附带 `AtStartup` + 失败重启，无需 `.vbs` 包装脚本）以及系统托盘急停图标。
5. 自动执行集成版官方 **`tunnel-client doctor --json`** 与 26 工具 MCP 实时握手校验。
6. 打开本机统一控制台 `http://127.0.0.1:39140/ui`（`39140..39150` 自动顺延并由 `bridge-port.json` 记录）—— 全新电脑只需填入 **OpenAI API Key**，点击**「自动配置与自愈」**即可完成配置。

> [!IMPORTANT]
> **没有 OpenAI Organization 的独立个人 ChatGPT Plus/Pro 账号怎么连？**
> 安装时加上 `-Mode tailscale`（免域名，复用原生 Tailscale Windows 系统服务）或 `-Mode cloudflare`，即可通过标准 **MCP `2025-11-25` Streamable HTTP + OAuth 2.1 PKCE (`S256`)** 直接接入 26 工具服务。详见 [`bridge/README.md`](https://github.com/Spartina-Technology/agent-continue/blob/main/bridge/README.md)。

---

## 内置 26 工具 Windows + OpenSSH + Computer Use MCP 能力一览

| 分类 | 工具清单 | 核心能力 |
| --- | --- | --- |
| **PowerShell 与状态** | `echo`、`windows_status`、`windows_powershell` | UTF-8 多行安全 PowerShell 执行（最长 3600 秒超时），原生当前用户环境。 |
| **持久化交互进程** | `start_process`、`interact_with_process`、`read_process_output`、`list_processes`、`kill_process` | 支持长时编译、科研训练、交互式终端跨轮次保活。 |
| **全盘文件操作** | `read_file`、`write_file`、`edit_file`、`create_directory`、`list_directory`、`move_file`、`stat_file`、`search_files` | 跨盘符精准读写编辑，内置敏感凭证路径护栏与可选工作区白名单。 |
| **桌面 Computer Use（需用户授权）** | `desktop_screenshot`、`desktop_list_windows`、`desktop_focus_window`、`desktop_ui_tree`、`desktop_mouse`、`desktop_keyboard`、`desktop_clipboard`、`desktop_browser_open` | 返回原生 MCP `ImageContent` 屏幕截图、UIA 无障碍控件树（屏蔽密码框值）、Win32 `SendInput` 键鼠、剪贴板及已登录本地 Chrome/Edge/默认浏览器打开（仅限 `http/https`）。可在 `connect.html` 随时开关。 |
| **OpenSSH 跳板机** | `ssh_exec`、`research_ssh` | 以本地 Windows 为安全跳板，通过 `~/.ssh/config` 远程操控多台 Linux / GPU 服务器，服务器无需暴露公网。 |

> [!CAUTION]
> **连接并授权后，会话可按所选 Windows 账户权限读写文件、执行 Shell 命令、查看及管理进程，范围不限于扩展或安装目录；这不是沙箱。**
> 系统默认启用敏感路径保护（拦截 `.ssh` 私钥、浏览器 `Login Data`/`Cookies`、`.aws/credentials` 与守护桥密钥）及托盘/`/ui` 物理急停开关。启用前请阅读 [`PRIVACY.md`](PRIVACY.md) 与 [`SECURITY.md`](https://github.com/Spartina-Technology/agent-continue/blob/main/SECURITY.md)。

---

## 技术架构与设计文档

| 主题 | 文档链接 |
| --- | --- |
| **5 阶段深度工程博客（中文 / EN）** | [`docs/ENGINEERING-BLOG.zh-CN.md`](https://github.com/Spartina-Technology/agent-continue/blob/main/docs/ENGINEERING-BLOG.zh-CN.md) · [`docs/ENGINEERING-BLOG.md`](https://github.com/Spartina-Technology/agent-continue/blob/main/docs/ENGINEERING-BLOG.md) · [`1235357.github.io/agent-continue-blog.html`](https://1235357.github.io/agent-continue-blog.html) |
| **可编辑双栏架构图源文件 (Draw.io)** | [`agent-continue-architecture.drawio`](https://github.com/Spartina-Technology/agent-continue/blob/main/docs/figures/agent-continue-architecture.drawio) · [`agent-continue-transport-recovery.drawio`](https://github.com/Spartina-Technology/agent-continue/blob/main/docs/figures/agent-continue-transport-recovery.drawio) |
| **多助手接入矩阵（Gemini · Claude · CLI/Agent）** | [`docs/ASSISTANTS.md`](https://github.com/Spartina-Technology/agent-continue/blob/main/docs/ASSISTANTS.md) |
| **独立 Windows 守护桥与 OAuth 2.1** | [`bridge/README.md`](https://github.com/Spartina-Technology/agent-continue/blob/main/bridge/README.md) |
| **观察器可靠性、取消诊断与事故遥测 (v3.4.3 / v3.6.5)** | [`DESIGN-v3.4.3-OBSERVER-AND-TELEMETRY.md`](https://github.com/Spartina-Technology/agent-continue/blob/main/docs/DESIGN-v3.4.3-OBSERVER-AND-TELEMETRY.md) |
| **持续自治、重启重绑与 Windows SSH 预检** | [`DESIGN-v3.3.0-CONTINUOUS-AUTONOMY-AND-RECOVERY.md`](https://github.com/Spartina-Technology/agent-continue/blob/main/docs/DESIGN-v3.3.0-CONTINUOUS-AUTONOMY-AND-RECOVERY.md) |
| **Windows 设备控制与官方隧道架构** | [`WINDOWS-DIRECT-TUNNEL-SSH-ARCHITECTURE.md`](https://github.com/Spartina-Technology/agent-continue/blob/main/docs/WINDOWS-DIRECT-TUNNEL-SSH-ARCHITECTURE.md) |
| **稳定性、暂停感知与防抖动引擎** | [`DESIGN-v3.2.0-STABILITY-AND-PAUSE-DETECTION.md`](https://github.com/Spartina-Technology/agent-continue/blob/main/docs/DESIGN-v3.2.0-STABILITY-AND-PAUSE-DETECTION.md) |
| **异常对话框与权限分类引擎** | [`DESIGN-v3.1.0-EXCEPTION-DIALOG-ENGINE.md`](https://github.com/Spartina-Technology/agent-continue/blob/main/docs/DESIGN-v3.1.0-EXCEPTION-DIALOG-ENGINE.md) |
| **强制输入框优先规则** | [`COMPOSER-PRIORITY.md`](https://github.com/Spartina-Technology/agent-continue/blob/main/docs/COMPOSER-PRIORITY.md) |
| **性能、安全与调度队列** | [`PERFORMANCE-ENGINE-OPTIMIZATION.md`](https://github.com/Spartina-Technology/agent-continue/blob/main/docs/PERFORMANCE-ENGINE-OPTIMIZATION.md) · [`WINDOWS-TUNNEL-SSH-SECURITY.md`](https://github.com/Spartina-Technology/agent-continue/blob/main/docs/WINDOWS-TUNNEL-SSH-SECURITY.md) · [`SCHEDULER-QUEUE-LOGIC.md`](https://github.com/Spartina-Technology/agent-continue/blob/main/docs/SCHEDULER-QUEUE-LOGIC.md) |

---

<details>
<summary><strong>调度功能明细、输入框优先与文件导入规范</strong></summary>

### 调度功能

| 类别 | 行为 |
| --- | --- |
| **目标** | 同时运行一个任务，绑定 ChatGPT 或 Your dot 会话 |
| **提示词** | 单条重复、队列循环、队列单遍、本地模板 |
| **计时** | 1–10080 分钟；间隔或回复结束后计时；可选本地时间静默时段 |
| **控制** | 开始、暂停、继续、立即发送、只读自检；可选已确认次数上限及停止标记 |
| **页面检查** | 精确目标身份检查、强制替换未发送文字、移除待发送附件、持续恢复提交前准备 |
| **后台操作** | 不激活目标标签，不使用系统剪贴板 |
| **界面** | 中英切换、浅色／深色／随系统主题；正文默认隐藏 |
| **记录** | 最多 200 条带本地时间戳的运行日志；schema 7 诊断 JSON 导出默认使用相对时间，不包含已存储的自由文本消息 |
| **恢复** | 仅在唯一识别到原目标后恢复；不会自动打开缺失的目标页面 |

### 单次提交与输入框优先规则

每次尝试仅使用一种提交机制：自动模式优先使用绑定目标输入框内可用的发送按钮，否则在 Your dot 使用 `Ctrl+Enter`，在普通 ChatGPT 使用 `Enter`。

**定时发送最初会替换绑定会话中的未发送文字，并移除待发送附件。** 持续发送模式可以在网站改写或规范化后采用准备后的输入框文字，只要它非空且可读取，而不是不断重新填写。只有匹配的新用户消息标记才计为本地确认；文字判断采用近似或部分匹配，可针对准备文本或配置提示词。进入终态 unknown 时会自动暂停且不增加确认次数，请核对会话后再继续。

### 本地文件导入

文本、Markdown、结构化文本、HTML、DOCX 与文本型 PDF 均在本地使用内置 PDF.js 处理（无在线转换或运行时 CDN）。队列最多 50 项；解析防护限定 DOCX/PDF ≤ 5 MiB、DOCX 正文 XML ≤ 4 MiB、PDF ≤ 100 页且限时 20 秒。详见 [`FILE_FORMATS.md`](https://github.com/Spartina-Technology/agent-continue/blob/main/docs/FILE_FORMATS.md)。

</details>

<details>
<summary><strong>更新已绑定插件与私有插件归档打包</strong></summary>

### 更新已绑定到账户的插件

插件注册保存在 ChatGPT 账户中，而非本机文件。当 MCP 工具名称、描述或参数结构更新时，**先重启本机 MCP 宿主，再在 ChatGPT 打开 Plugins，选中现有连接并选择刷新**，确认对外公布的工具清单变化后新建会话测试。**不要为工具元数据更新另加重复的自定义 MCP 服务器**。

### 私有插件归档（`--chatgpt-app-id`）

```bash
python scripts/package.py --chatgpt-app-id <asdk_app_...> --output-dir <仓库外已存在的目录>
```

命令生成仅含清单与 App ID 的 `agent-continue-windows-private-chatgpt.zip`（不含任何密钥），在 ChatGPT **Plugins → Add → Upload plugin archive** 导入。

</details>

<details>
<summary><strong>权限说明、隐私边界与 Schema 7 诊断披露</strong></summary>

| 权限 | 用途 |
| --- | --- |
| `https://chatgpt.com/*` | 目标识别、页面检查、填写提交与原目标恢复 |
| `activeTab` | 经用户操作访问所选标签页 |
| `scripting` | 执行目标页面检查与发送逻辑 |
| `storage` | 本地保存配置、提示词、队列、模板、语言、主题、日志及恢复状态 |
| `alarms` | 唤醒到期定时检查 |
| 可选 `power` | 明确开启时防止系统空闲休眠 |
| 可选 `nativeMessaging` *（仅 GitHub 完整版；商店纯净版已剥离）* | 联系单独安装的本机控制桥执行有限状态与生命周期控制 |

- **版本与发布边界**：源码版本、GitHub Releases、仓库包版本（`5.6.0`）、Chrome 应用商店审核与浏览器已安装版本相互独立。已单独发布的 v2.2.1 仍仅含调度与历史 schema 3 诊断；当前版本使用 **schema 7**。
- **诊断导出（`schema 7`）**：手动导出的诊断 JSON 不含提示词正文、聊天内容、本地路径、密钥或原始异常，默认仅含相对毫秒时间（仅支持页面提供默认关闭的精确时间选项）。`timing-probe` 诊断可保留 `kind`、`status`、`durationMs`、`firstMs`、`hidden`、`ok`、`allowed`。导出绝不自动上传。
- **Windows 遥测与数据说明**：固定版本 Desktop Commander 已在加载前通过 `telemetryEnabled: false` 与 `DESKTOP_COMMANDER_DISABLE_TELEMETRY=1` 禁用上游遥测。完整数据与删除边界详见 [`PRIVACY.md`](PRIVACY.md)、[`VALIDATION.md`](https://github.com/Spartina-Technology/agent-continue/blob/main/VALIDATION.md) 与 [`RUNTIME-ACCEPTANCE.md`](https://github.com/Spartina-Technology/agent-continue/blob/main/docs/RUNTIME-ACCEPTANCE.md)。

</details>

---

## 开发者与支持

- **维护者：** Zhentong Ye（[LinkedIn](https://www.linkedin.com/in/tony-zhentong-ye/)）
- **邮箱：** [zhentongye2028@u.northwestern.edu](mailto:zhentongye2028@u.northwestern.edu)
- **问题与建议：** [新建 GitHub Issue](https://github.com/Spartina-Technology/agent-continue/issues/new/choose)
- **参与贡献：** 见 [`CONTRIBUTING.md`](https://github.com/Spartina-Technology/agent-continue/blob/main/CONTRIBUTING.md) · **开源协议：** [MIT](LICENSE)
