# Agent Continue

[English](README.md) | 简体中文

向一个已有的 ChatGPT 或 Your dot 会话定时发送自定义提示词。Windows 版本还提供需单独安装、明确授权的文件、Shell 与进程工具。

**3.9.0 发布版本：内置零依赖 18 工具完整当前用户 Windows 控制 MCP（`windows-full-mcp.mjs`，含 UTF-8 多行安全 `windows_powershell`、长时交互进程会话、全盘文件读写编辑搜索与 OpenSSH 远程跳板 `ssh_exec`）、原子化官方隧道配置升级与摘要同步（`upgradeOfficialRuntimeMcp`）、全标签页快速打通配置面板（`#turnkeyHeroCard` / `#turnkeyFullSetup`）、Dot 橙色 `↑` 纯图标发送按钮精准识别与锚定浮层过滤（`adapter.js`、`editor-commit.js`、`dialog-classifier.js`）、自适应防坍缩高速提示词注入、全面支持 Google Chrome、Microsoft Edge 与 Mozilla Firefox 三端 Manifest V3 兼容性（`scripts/package.py --firefox` 构建包、修复 SPA `history.pushState` `documentId` 引起的 `page-mismatch`、Firefox 可选 `power` 权限兜底），支持一键无限制持续推进（`#enableUnlimitedMode`、`unlimitedTakeover`、`autoContinueGeneration`）、多独立账号并行 OpenAI 隧道集群管理（`official-tunnels.json` 按 `--profile` 隔离、409 门禁自检、`official-browser-recovery.js` / `#officialEnableAutoRecovery` 开机与浏览器唤醒）、全标签页展开式安装与设备管理视图、跨原生桥接只读回退（`device_control` <-> `device_wake`）以及 Chrome / Edge / Firefox `HKCU` 伴随原生宿主注册 · Manifest V3 · 免费 · MIT 开源**

[Chrome 应用商店](https://chromewebstore.google.com/detail/agent-continue-background/jgjoeiidbnpmgbbhhmphicehbcdgbhga) · [GitHub Releases](https://github.com/1235357/agent-continue/releases) · [源码](https://github.com/1235357/agent-continue) · [更新记录](CHANGELOG.md) · [隐私说明（英文）](PRIVACY.md)

## 技术文档与底层架构

底层原理：
* [观察器可靠性、取消诊断与事故遥测设计 (v3.4.3 / v3.6.5)](https://github.com/1235357/agent-continue/blob/main/docs/DESIGN-v3.4.3-OBSERVER-AND-TELEMETRY.md) — `isVisibleBlockingDialog()` 与 `display: contents` 可见性对齐、`forceMount`/常驻登录弹窗 token 状态机、`syncAlarm()` 短重试 `job.nextAt` 相位对齐、`checkRun()` 取消子原因追踪与 `incidentDeliveries` 有界修复。
* [持续自治、恢复与 Windows SSH 预检架构设计 (v3.3.0)](https://github.com/1235357/agent-continue/blob/main/docs/DESIGN-v3.3.0-CONTINUOUS-AUTONOMY-AND-RECOVERY.md) — 重启后唯一标签自动重绑、`preDispatch` 安全恢复、Dot 会话身份稳定性、可选常规工具自动允许（OAuth 自动暂停）、可选 Dot 接管与登录授权自动回复（CAPTCHA/2FA 自动暂停），以及 `ssh-preflight`。
* [Windows 设备控制与官方隧道架构](https://github.com/1235357/agent-continue/blob/main/docs/WINDOWS-DIRECT-TUNNEL-SSH-ARCHITECTURE.md) — OpenAI 隧道数据路径、各层授权、`ssh-preflight` 预检诊断及 Windows 运行时验收。
* [稳定性、暂停感知与防抖动引擎设计 (Stability & Anti-Thrashing Design)](https://github.com/1235357/agent-continue/blob/main/docs/DESIGN-v3.2.0-STABILITY-AND-PAUSE-DETECTION.md) — Dot 暂停状态识别与调度器防高频注入设计。
* [异常对话框与权限引擎设计 (Exception Dialog Engine Design)](https://github.com/1235357/agent-continue/blob/main/docs/DESIGN-v3.1.0-EXCEPTION-DIALOG-ENGINE.md) — 会话过期、OAuth 登录与工具权限多级分类处理。
* [技术架构与复盘报告 (Technical Architecture)](https://github.com/1235357/agent-continue/blob/main/docs/TECHNICAL-RETROSPECTIVE-AND-ARCHITECTURE.md)
* [性能引擎优化 (Performance Engine)](https://github.com/1235357/agent-continue/blob/main/docs/PERFORMANCE-ENGINE-OPTIMIZATION.md)
* [Windows 隧道与 SSH 安全 (Windows Tunnel & SSH Security)](https://github.com/1235357/agent-continue/blob/main/docs/WINDOWS-TUNNEL-SSH-SECURITY.md)
* [调度队列逻辑 (Scheduler Queue Logic)](https://github.com/1235357/agent-continue/blob/main/docs/SCHEDULER-QUEUE-LOGIC.md)


已单独发布的 v2.2.1 仍仅含调度、发送确认修复、开发者支持及 schema 3 诊断，不含 Windows 控制，其公开资产保持不变。源码版本、GitHub 发布、npm 发布、商店审核与浏览器已安装版本是不同状态；请分别核对对应页面和扩展详情，不能把本说明当成发布或安装回执。

根目录 npm CLI 的版本独立保持为 0.3.0。GitHub Release、Chrome 应用商店及本机已安装版本请分别核对。

## Windows 设备设置

**2026 年 12 月 7 日交付状态（3.9.0）：** 标签发行工作流（`.github/workflows/release.yml`）会在推送 tag 时构建 Chrome / Edge / Firefox 三端扩展包、Windows 安装包与管理员包、安装脚本、暂存器、`0.3.0` npm 包与 `SHA256SUMS` 校验清单（默认先创建草稿 Draft Release，人工核验后转为公开正式版）。GitHub 自动生成的 Source Archive 不是可运行安装器。安装前请务必核对 GitHub Releases 中的实际公开发行状态与 `SHA256SUMS` 校验；本机实测已跑通内置 18 工具完整 Windows MCP 升级、多浏览器唤醒、409 免疫及多独立账号并行隧道控制，洁净机 UAC 管理员安装包端到端验收仍为单独的正式转公开前核验门禁。

全新安装浏览器管理模式时，先选择当前账户或管理员范围，再审阅并同意所选权限。扩展包含已核验的发布入口时，复制其中的 PowerShell 或 CMD 命令，在本机终端运行。命令会下载并核验匹配的安装文件，无需手动解压；复制不等于执行。仅独立管理器备用命令和基于安装包的检查需要从已核验、解压的安装包目录运行。当前账户模式可在同意后按需安装官方便携 Node.js。Agent Continue 采用命令式安装，不使用自制 EXE/MSI 安装程序；Node.js、OpenAI 官方隧道客户端及上游依赖仍在浏览器外执行。详见[安装命令与范围选择](https://github.com/1235357/agent-continue/blob/main/native/bootstrap/README.md#windows-command-installation)。源码中的命令不证明公开 npm 包已经可用。

**连接并授权后，会话可按所选 Windows 账户权限读写文件、执行 Shell 命令、查看及管理进程，范围不限于扩展或安装目录；这不是沙箱。** 当前账户模式使用既有权限；管理员模式单独请求 Windows 提权（UAC），将受保护运行时放在 Program Files，并注册浏览器主机及管理员所有者计划任务。独立运行的当前账户模式不注册浏览器主机；浏览器管理的当前账户模式使用 HKCU，管理员注册使用受保护的 HKLM。可选 `nativeMessaging`、Windows 批准与 OpenAI 会话授权相互独立。安装不等于会话授权。浏览器管理的安装器本身以暂停状态完成；用户本次明确同意安装及连接后，保持有效的原设置页可在核对匹配安装回执后另请求一次连接。当前账户使用独立的一次性证明，不借用管理员通道或旧的仅安装同意；已有安装不会被自动接管或解除暂停，结果不明时保留原操作 ID 查询，不盲目重发。独立当前账户安装可在提供隧道参数且同意连接时请求一次连接，引导提示要求输入 `CONNECT`；浏览器管理的当前账户引导则确认 `REGISTER`，该安装步骤不启动隧道。安装和连接可能分别需要 UAC，不承诺一次批准完成全部步骤。本候选流程仍待最终安装制品的实际验收。

托管工具需要配置 OpenAI 工作区／应用、官方隧道及受本机保护的运行密钥文件。只在本机终端输入文件路径，不要把密钥粘贴到扩展、剪贴板、复制命令或聊天。当前账户配置引用原文件；管理员绑定将密钥复制到本机受保护的 `<bundle-root>.secrets/runtime.key`，原文件仍由你管理。工具参数及敏感结果（文件正文、路径、命令输出、进程信息）经 OpenAI 传输，不经过开发者中继。访问控制不代表磁盘或内存中不存在明文密钥，也不代表工具数据不会离开设备。

固定版本的 Desktop Commander 依赖包含上游遥测，独立使用时默认开启；本项目封装在导入前同时设置 `telemetryEnabled: false` 和 `DESKTOP_COMMANDER_DISABLE_TELEMETRY=1`，启动时校验策略，安装依赖时禁用 npm 生命周期脚本。这不证明所有设备网络流量均被阻止。本机工具历史可能保留参数和结果；警告级隧道日志、按需预备的命令文件及持久控制记录与扩展精简诊断是不同存储。部分操作证据在“清空数据”后保留。启用前请阅读[完整 Windows 数据说明（英文）](PRIVACY.md#optional-windows-access-and-approvals)。

设备暂停与调度暂停相互独立；普通“断开并暂停”不停止独立的管理员运行时。管理员 Pause 请求停止，需核对原生回执与实际状态，不能把请求确认当成已经停止。Revoke 禁止该安装未来启动；OpenAI 会话访问或运行密钥需另行撤销。管理员浏览器重开恢复默认关闭，仅明确启用后恢复仍获授权的原运行意图，不得覆盖人工 Pause/Revoke。控制不能撤回已传结果、撤销既有文件修改，也不保证终止主动分离的程序。清空扩展数据或卸载扩展不会移除 Windows 运行时、任务／主机注册、受保护凭据或工具历史；设置页卸载选项目前只生成计划，不执行清理。

11 月 8 日的验收记录包含浏览器真实连接至与 3.0.4 原生载荷匹配的受保护运行时。普通 ChatGPT 与 Dot 各实际执行了管理员命令、临时文件写读以及自有子进程启停，并在本机独立核对。这次安装的浏览器管理式 Pause／Revoke 和完整浏览器退出重开恢复仍是单独、尚未完成的验收项。其后 `main` 对来源不明的旧 Pause 记录所作修复，不包含在不可变的 3.0.4 发布资产内。

历史 checkpoint97 记录的是另一份 r11 安装的真实完整应用退出、重开、运行意图恢复和匹配的 Devices Pause／Revoke 停止回执；该安装最终已撤销且未运行。不能把这些回执当成当前安装的证明。这些有范围的测试不保证未来每次恢复，也不证明当前账户托管操作、自动接管既有安装或商店审核通过。匹配发布资产及提交审核回执在[运行时验收](https://github.com/1235357/agent-continue/blob/main/docs/RUNTIME-ACCEPTANCE.md)中单独记录。操作前需读取当前状态；本文不重连或重放操作。[交接记录](https://github.com/1235357/agent-continue/blob/main/docs/DEVELOPMENT-HANDOFF.md)保留日期与验证范围。

## 私有插件归档

ChatGPT 可以导入与单个账户绑定的私有插件归档。插件已在 ChatGPT 安装且可用时，无需重新生成归档。

`--chatgpt-app-id` 填目标插件的官方 ZIP 导出中记录的注册 App ID（`.app.json` → `apps` → 对应条目 → `id`）。已核对的导出在清单中使用 `asdk_app_…`，同一个 App 的 ChatGPT 页面 URL 则使用[官方打包指南](https://developers.openai.com/plugins/build/plugins#create-and-test-a-plugin-locally-with-an-mcp-server)所示的 `plugin_asdk_app_…`。请填写清单值，不要填写页面 URL、隧道 ID 或 API 密钥。在本仓库根目录运行：

```
python scripts/package.py --chatgpt-app-id <asdk_app_...> --output-dir <仓库外已存在的目录>
```

命令会生成 `agent-continue-windows-private-chatgpt.zip`，内含 `.codex-plugin/plugin.json` 与 `.app.json`。归档只包含插件清单和 OpenAI 平台 app ID，不含运行密钥、隧道程序、SSH 凭据或其他机密，因此**不要分享**；它与生成时提供的 `asdk_app_...` 账户绑定，每个账户需单独生成。

导入方式：打开 ChatGPT 的 **Plugins** → **Add** → **Upload plugin archive**，选择该 ZIP。这条路径与 Chrome 应用商店发布、公开插件目录提交相互独立。扩展自身设置页会在首次安装后打开，并在其中逐步说明安装、连接与上传归档的流程。

**同一台 Windows 上多 ChatGPT 账号／多 Dot／多浏览器（Chrome 与 Edge）共用规则：** 本机只需运行一套官方隧道：当前账户模式会同时注册 Chrome 与 Edge 的 `HKCU` 原生宿主（管理员模式注册 Chrome 主机键并由 Edge 兼容读取）。多个 Chrome 或 Edge 配置文件以及不同的 ChatGPT／Dot 账号只要接入同一个 OpenAI Organization 的隧道，并在各浏览器配置文件安装同一扩展 ID、在各自 ChatGPT 插件页单独完成连接绑定与账号授权，即可共用同一条本机 Windows 隧道，无需重复安装多套本地运行时。当前边界：本机单用户安装一次托管一个激活的 `tunnel_id` 与运行密钥，暂不支持同机同用户同时并行托管多个互不相同的独立组织 `tunnel_id`。

## 更新已绑定到账户的插件

插件绑定注册在 ChatGPT 账户上，而不是本机文件里，因此工具更新不需要重新添加连接器。当 MCP 服务的工具名称、描述或参数结构变化时，先重启本机 MCP 宿主，再在 ChatGPT 打开 **Plugins**，选中现有连接并选择**刷新**；确认对外公布的工具清单已经变化，然后新建一个对话重跑受影响的操作。不要为一次工具元数据更新另加重复的自定义 MCP 服务器，也不要重新走注册流程；模型自述不算刷新生效的证据。以上遵循[官方连接指南](https://developers.openai.com/plugins/deploy/connect-chatgpt#refresh-metadata)；在本账户真实点击一次刷新并留下回执仍是未完成的验收。

## 开发者与支持

候选源码的“运行记录”新增逐轮诊断：当前阶段与原因、模型／DOM 写入次数、就绪与授权重试、扩展实际提交动作、手动接管、回执观测及总耗时／同步写入耗时。最近保留 20 轮、每轮最多 64 次阶段变化，同时额外持久化最近 200 条非正常发送事件（`incidentLogs`）、20 条异常／慢写／接管轮次详情（`incidentDeliveries`）与累计统计计数（`activityStats`），避免长跑 20 轮之后早期暂停或异常现场被覆盖。schema 7 导出这些结构化生命周期字段与脱敏分类（`targetKind`、`runKind`、`trigger`、`surface`、`optionKind`、白名单分类标记 `evidence` 与关联轮次 `sequence`），绝不导出提示词、聊天正文、路径、密钥或原始异常。手动发送已准备的配置提示词后，本轮停止继续注入并核实匹配回执；手动与扩展发送分别计数。源码候选的行为不代表旧版已安装实例已更新。

- **开发者：** Zhentong Ye
- **邮箱：** [zhentongye2028@u.northwestern.edu](mailto:zhentongye2028@u.northwestern.edu)
- **项目：** [1235357/agent-continue](https://github.com/1235357/agent-continue)
- **问题反馈：** [新建 GitHub Issue](https://github.com/1235357/agent-continue/issues/new/choose) 或 [查看已有问题](https://github.com/1235357/agent-continue/issues)
- **作者 LinkedIn：** [Zhentong Ye](https://www.linkedin.com/in/tony-zhentong-ye/)

从“设置”或“运行记录”的支持链接打开“开发者与支持”，可查看上述联系方式及已安装的扩展版本。该页面默认英语，可切换简体中文。报告问题时，请手动填写扩展版本、浏览器版本、操作系统，并使用合成提示词说明复现步骤、预期行为与实际行为。会话类型选择普通 ChatGPT 或 Your dot；界面、设置或导入问题可选择 **Not applicable / extension interface**。独立的 **Suggestion** 建议表单不要求会话目标或日志。

如需诊断材料，请在“运行记录”或支持页面手动导出，审阅 JSON 文件后，再自行决定是否在 Issue 的可选诊断字段中附上脱敏副本。两处均使用 schema 7，包含已安装的扩展版本，但不复制已存储的自由文本消息及未知字段。原生控制诊断可包含随机请求／操作编号、固定操作状态与失败阶段枚举，以及仅含枚举的设备／隧道／启动状态摘要；还可包含 `payloadState` 原生载荷审计状态、预期／已安装文件数、规范清单哈希、清单是否一致，以及有界的漂移／缺失／额外文件名列表。绝不包含命令文本、本地路径、密钥或原始错误。**GitHub Issue 及其附件是公开的。** 反馈正文与附件均需移除身份识别信息、私人提示词、会话网址、凭据、Cookie 和文档。不要附上配置备份、运行密钥、原始工具历史、预备命令或原生状态目录。日志仍可能体现任务时间及状态，不保证匿名。导出日志不会自动上传文件或联系开发者。

日志在本机带有时间戳，但诊断导出默认使用相对毫秒，不包含精确时间戳或导出时间。只有支持页面提供默认关闭的“包含精确时间”（**Include exact timestamps**）选项；“运行记录”导出没有精确时间选项。相对时间也可能识别活动模式。`timing-probe` 诊断还可保留 `kind`、`status`、限制在 0–Number.MAX_SAFE_INTEGER 毫秒的数值 `durationMs`／`firstMs`，以及实际为布尔值的 `hidden`、`ok`、`allowed`，包括 false。这些本机采集的字段可反映页面隐藏状态及探测／授权结果；不含消息正文不代表不采集数据。详见 [诊断导出与隐私边界](PRIVACY.md#diagnostic-log-export)。

## 调度版安装

新商店条目已于 2026 年 11 月 17 日核实公开上架 3.0.22。它与原 3.0.20 条目的扩展 ID 和本地存储不同，不会自动更新原条目或迁移任务。请避免在两份安装中运行重复定时任务。商店上架不代表包含后续未编号源码修复，也不代表 Windows 运行时已完成本次实机验收。

使用上方商店链接，或从 GitHub Releases 选择实际可用的安装 ZIP。解压到长期保留的目录，打开 `chrome://extensions` 或 `edge://extensions`，开启开发者模式，点击“加载已解压的扩展程序”，选择直接包含 `manifest.json` 的 `AgentContinue` 文件夹，不要选择 ZIP 或上级目录。

清单声明最低 Chromium 120，不代表所有浏览器和平台组合都已测试。GitHub 自动生成的源码压缩包不是准备好的安装包，PDF 资源需要按 [开发说明](CONTRIBUTING.md) 组装。验证范围见 [VALIDATION.md](VALIDATION.md)。

## 开始任务

1. 在 `chatgpt.com` 打开已有的 ChatGPT 或 Your dot 会话，登录并等待输入框加载。
2. 打开扩展，输入提示词或导入本机文件。
3. 选择目标标签并检查设置。默认每 20 分钟重复同一条提示词，不限制已确认发送次数，到期尝试打断正在生成的回复。
4. 先运行只读页面自检，再绑定目标并开始。默认等待完整间隔才首次发送，也可开启立即首次发送。
5. 在扩展内或通过 `Ctrl+Shift+Y` 暂停。“立即发送一次”会真实提交消息，不是模拟测试。

界面默认英语，可在“设置 → Language / 语言”切换简体中文，选择保存在本机。切换不会翻译提示词、导入正文或自定义名称。继续任务沿用原提示词、目标、间隔及计数；修改配置后需重新绑定并开始，计数随新任务重置。仅导入文件不会启动或发送。

未安装的源码候选还提供“提示词 → 手动使用 TXT 附件”：先暂停任务，选择重复模式，手动填写正整数提交序号并下载当前编辑草稿为 UTC 时间戳命名的 UTF-8 TXT，再自行上传和发送；期间保持任务暂停，因为定时发送会移除待发送附件。序号不会自动累计或持久保存。本地文件包含提示词，上传后聊天服务会收到内容；附件与消息正文的语义可能不同。这不是自动发送或已发布版本的声明。

## 调度功能

| 类别 | 行为 |
| --- | --- |
| 目标 | 同时运行一个任务，绑定 ChatGPT 或 Your dot 会话 |
| 提示词 | 单条重复、队列循环、队列单遍、本地模板 |
| 计时 | 1–10080 分钟；间隔或回复结束后计时；可选本地时间静默时段 |
| 控制 | 开始、暂停、继续、立即发送、只读自检；可选已确认次数上限及停止标记 |
| 页面检查 | 精确目标身份检查、强制替换未发送文字、移除待发送附件、持续恢复提交前准备 |
| 后台操作 | 不激活目标标签，不使用系统剪贴板 |
| 界面 | 中英切换、浅色／深色／随系统主题；正文默认隐藏 |
| 记录 | 最多 200 条带本地时间戳的运行日志；诊断 JSON 导出默认使用相对时间，不包含已存储的自由文本消息 |
| 支持 | 开发者联系方式、已安装版本及 schema 7 诊断；精确时间导出仅限在支持页面明确勾选 |
| 恢复 | 仅在唯一识别到原目标后恢复；不会自动打开缺失的目标页面 |

## 单次提交与限制

每次尝试都需通过当前后台许可，且只使用一种提交机制。自动模式优先使用绑定目标输入区域内可用的发送按钮，否则在 Your dot 使用 Ctrl+Enter，在普通 ChatGPT 使用 Enter。也可明确指定仅按钮或仅 Ctrl+Enter。同一次尝试不会再切换其他机制。

切换 Dot 会话路径不会把任务转移到新地址。请重新打开原会话，或暂停任务后明确绑定新地址。查询参数、链接片段和末尾斜杠不改变已绑定的路径。

**定时发送最初会替换绑定会话中的未发送文字，并移除待发送附件。** 支持的编辑器可以通过公开模型接口写入长文本；事件回退路径则分批输入，不会主动在分批边界添加空行。保存的原文不变，但 CR/CRLF 会规范为 LF。持续发送模式可以在网站改写或规范化后采用准备后的输入框文字，只要它非空且可读取，而不是不断重新填写；这是优先继续提交、而非保证原文逐字不变的明确选择。合成私有模型案例仍会在公开 DOM／模型完全匹配时提交旧文字；这些检查不能证明网站另行维护的发送模型已同步。附件通过网站控件解除待发送选择，不删除账户存储或本地原文件。旧 `extensionPriority` 布尔值统一归一化为 `true`；“继续”保留原提示词、目标、间隔及计数。手动暂停、当前授权和精确目标守卫仍有效。详见 [强制输入框优先规则](docs/COMPOSER-PRIORITY.md)。

只有匹配的新用户消息标记才计为本地确认；文字判断采用近似或部分匹配，可针对准备文本或配置提示词，不验证原文每一个字符。输入框清空或忙碌不等于成功。当前源码候选的发送轮进入终态 unknown 时，即使没有派发记录也会暂停，且不增加确认发送计数。明确点击“继续”前请先核对会话：未确认的提交可能已经送达，继续可能再次提交、造成重复。人工提交未确认、回执不匹配或有歧义、部分附件或目标变化等情况也会暂停检查；正在等待回执的调用可能一直等待而未进入终态，直到手动暂停。暂停无法撤回已派发动作，页面确认不等于服务端回执，也不保证恰好一次交付。

恢复时，旧版启用中且空闲的任务可能仅因累计 unknown 次数非零而保守暂停，即使之前的未知结果已经解决；累计次数本身不能证明当前仍有未解决的提交。页面文档被替换时，如果无法证明本次尝试未提交，候选也会暂停而不重放。决定是否继续前请先核对会话。

当前启用中的同一次发送不设置就绪或回执等待总时限。页面渲染缓慢、注入调用丢失返回值不会授权再次点击；同一次调用通过独立校验的结果消息通道继续等待，直到取得结果、手动暂停或目标失效。单条命令的有限许可仅为当前活动调用续期，不是等待总时限，也不保证冻结页面或不可用服务一定恢复。若页面未确认取消，界面明确报告不确定并暂时隔离旧命令许可，不冒称已经停止。

确认只是页面层观察，不是服务端回执。旧节点被复用为新消息时仍保留未知；旧历史同时换成新节点与此前未见的 ID 时，仅靠这些 DOM 检查无法可靠区分它与真正的新确认。

电脑和浏览器必须运行，目标页面必须可执行且已登录。定时器、后台连接与防丢弃设置不保证精确时刻，也无法阻止所有冻结。错过的周期不会集中补发。可选 `power` 权限仅防止空闲休眠，不覆盖手动休眠或合盖行为。网页改版可能导致不兼容；扩展不增加账号额度或上下文，也不保证 Agent 持续工作或完成目标。

## 文件导入

文本、Markdown、结构化文本、HTML、DOCX 和可提取文字的 PDF 在本机处理。HTML 不执行脚本；DOCX、PDF 提取文字而非保留排版。PDF.js 资源随包提供，不调用在线转换或运行时 CDN。不支持旧 `.doc`、加密文档、密码保护 PDF；扫描 PDF 需另行 OCR。

插件不再设置单条提示词字符上限、队列正文总字符上限或纯文本文件字节上限；队列仍最多 50 项。实际容量受浏览器存储、内存、消息传递及目标服务限制，绝不静默截断。文档解析防护仍保留：DOCX/PDF 文件最多 5 MiB、DOCX 正文 XML 最多 4 MiB、PDF 最多 100 页且解析最多 20 秒。编码识别及阅读顺序可能有误，敏感或依赖排版的文档需检查提取结果。详见 [文件格式](docs/FILE_FORMATS.md)。

## 数据与权限

提示词调度／文件导入无需独立扩展账号或 API key，不使用开发者收集服务器、分析遥测或云同步；仍需在目标网站登录 ChatGPT，已发送提示词按该服务政策处理。可选 Windows 托管工具则需要本机运行密钥及上述独立授权，并经 OpenAI 传输工具参数／结果，不能套用调度版的“无需密钥”说明。遥测配置与 Windows 记录详见[隐私说明](PRIVACY.md#windows-telemetry-logs-and-durable-records)。

`https://chatgpt.com/*` 用于目标识别、检查、填写、发送及恢复；`activeTab` 用于用户操作时访问所选标签；`scripting` 执行页面逻辑；`storage` 本地保存配置、正文、队列、模板、语言、主题、日志及恢复状态；`alarms` 唤醒调度；可选 `power` 在明确开启时防止空闲休眠。

历史稳定版 v2.2.1 不请求 `nativeMessaging` 或包含 Windows 控制；Windows 版保留已有的可选 `nativeMessaging`，用于与单独安装、绑定扩展的本机桥接交换有限状态、连接、Pause/Revoke、恢复及预备进程引用检查。它不安装软件、不授予 Windows 提权或会话访问，也不通过桥接发送任意 Shell 正文。未增加全站点、Cookie、剪贴板或 debugger 权限；设置页可在用户操作后用剪贴板 API 复制命令，调度发送不使用剪贴板。这些浏览器权限边界不限制已单独授权的 Windows 账户级工具。

本地存储不加密，隐藏正文不等于安全隔离。默认配置导出不包含提示词及队列正文，需明确选择才包含。“清空数据”保留语言及持久设备／控制证据；未确认的页面提交还可能保留许可截止时间，在到期前阻止新任务，到期后不自动删除该时间戳。清空会移除管理员浏览器恢复偏好，但不请求 Windows Pause/Revoke，也不删除原生状态、原始文件、导出文件或已发送数据。完整数据流和删除范围见 [隐私说明（英文）](PRIVACY.md)。

## 项目

贡献：[1235357/agent-continue](https://github.com/1235357/agent-continue)。采用 [MIT 许可证](LICENSE)。
