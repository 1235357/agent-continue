# 可直接复制给接手同事（v3.6.5 · 2026-12-02 更新）

请接手 **Agent Continue**（仓库：`https://github.com/1235357/agent-continue.git`，分支 `main`，当前版本 **`v3.6.5`**），先按顺序阅读：

1. [docs/handoffs/2026-12-02-v3.6.5-HANDOFF.md](./2026-12-02-v3.6.5-HANDOFF.md)（**最新交接文档**：v3.6.4→v3.6.5 全部已解决问题、本机 Host 状态、剩余实机观察项与下一阶段路线）
2. [docs/DESIGN-v3.4.3-OBSERVER-AND-TELEMETRY.md](../DESIGN-v3.4.3-OBSERVER-AND-TELEMETRY.md)（Revision 10 完整设计与验收契约）
3. [docs/handoffs/2026-11-28-AGENT-CONTINUE-RETROSPECTIVE.zh-CN.md](./2026-11-28-AGENT-CONTINUE-RETROSPECTIVE.zh-CN.md)（全流程实战复盘与原则）
4. [docs/DEVELOPMENT-SETUP.md](../DEVELOPMENT-SETUP.md)（开发环境一键安装、VS Code 配置、扩展热加载与全量测试矩阵）
5. [docs/prompts/FULL-DELEGATION-DOT-PROMPT.md](../prompts/FULL-DELEGATION-DOT-PROMPT.md)（全权代理 / 分身事前放权与 `/elephant-goldfish` 提示词模板）
6. [CONTRIBUTING.md](../../CONTRIBUTING.md) 与 [CHANGELOG.md](../../CHANGELOG.md)

## 一键配置本地开发环境

- **Windows（PowerShell）**：
  ```powershell
  powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File scripts/bootstrap-dev.ps1
  ```
- **macOS / Linux**：
  ```bash
  bash scripts/bootstrap-dev.sh
  ```
完成后打开 `chrome://extensions` 开启开发者模式，点击 **加载已解压的扩展程序** 选择仓库根目录即可实测（VS Code 任务已配置在 `.vscode/tasks.json`）。

## 当前核心进展与严禁破坏的不变量（v3.6.5）

1. **v3.6.5 已落地的修复（基于 2026-12-02 `v3.6.4` 852 条实机日志 + v3.4.3 设计）**：
   - **消除 `unknown-modal` 误报（v3.6.4 曾出现 18 次）**：`dialog-classifier.js` 新增 `isVisibleBlockingDialog()` 与 `pruneHiddenDialogTimers()`（在认证返回前先清理隐藏 `forceMount` 计时器、`display: contents` + `TreeWalker(SHOW_TEXT)` 盒子校验、仅在 `node === dialog` 检查 `pointer-events: none`、`resetDialogTimers()` 重置键不破坏 `WeakMap` 引用）。
   - **零漏报接管监听 & 3 次防误停循环保护**：`content.js` 与 `adapter.js` 统一使用 `card:${userCount}:` 模态 token 状态机（未关弹窗跨回复保持原 token 防 3 次连发暂停；关闭再打开 `forceMount` 自动推进计数），修复 `.typing-indicator` + 主输入框 Send 判定、Citation fixed 浮层隔离、`\b` 单词边界正则与 `else if` 饥饿。
   - **消除 120s 短重试相位漂移与静默 `cancelled`**：`background.js` 的 `syncAlarm()` 将 `earlyShortRetry` 锚定到 `job.nextAt`，避免 27–247ms 早到周期闹钟被静默跳过拖成 120s；`checkRun()` 仅在最终结算为 `'cancelled'` 时把具体拒因（`page-mismatch`/`target-mismatch`/`invalid-phase`/`cancelled`）写入诊断并输出去重后的 `'cancelled'` 活动日志（保持 **Schema 7** 不变）。
   - **`incidentDeliveries` 有界净化**：`isIncidentTrace()` 排除 `'running'`、`initialize()` 在所有早返回前执行 250ms 有界清理并通过 `diagnosticStorageWrite` 防 `CLEAR_LOGS` 复活。
   - **受保护官方运行时连接基线（`e38d630`）**：保护已绑定公式化 `official-runtime*.json` 免受误覆盖并收紧启动就绪校验。

2. **安全边界与测试硬约束（严禁破坏）**：
   - `DEFAULT_CONFIG` 中 `autoAllow` / `autoAuthorizeTakeover` 默认必须为 `false`；真实 CAPTCHA 控件必须暂停；未知提交绝不盲重放。
   - `delivery-diagnostics.js` 与 `activity-export.js` 保持 **Schema 7** 不变；`persistDeliveryTrace` 保持 `get('deliveryDiagnostics')` 单字符串键查询（兼容 `tests/background-v2-tests.mjs` 桩）。
   - `package.json` CLI 版本独立保持 `"0.3.0"`，仅更新 `manifest.json`、`docs/STORE-LISTING.en.md`（line 3 两处）与 `CHANGELOG.md`。
   - **绝不提交** `native/dev/*.pem` 或 `private/`；更新 `%LOCALAPPDATA%\AgentContinue\app\` 时不得直接执行 `-ReplaceExisting` 惊扰用户运行中的 `official-runtime*.json` / `state/` / `tunnel-client`。

3. **下一阶段优先事项**：
   - 回收用户更新到 **v3.6.5**（扩展已热加载 + Host Payload `current`）后的长跑日志，实机核验：**① `unknown-modal` 归零、② `cancelled` 不再静默及短重试保持 60s 节律、③ Dot 流式输出时 disabled Send + `.typing-indicator` 是否需要更细流式信号**。
   - 继续推进 Windows Direct OpenAI Tunnel (`openai/tunnel-client`) + Desktop Commander + SSH 预检稳定化与商店（CWS `v3.6.5`）及 GitHub Release 资产验证。
