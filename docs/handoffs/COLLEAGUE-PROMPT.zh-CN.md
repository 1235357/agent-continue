# 可直接复制给接手同事（v3.6.6 · 2026-12-02 更新）

请接手 **Agent Continue**（仓库：`https://github.com/1235357/agent-continue.git`，分支 `main`，当前版本 **`v3.6.6`**），先按顺序阅读：

1. [docs/handoffs/2026-12-02-v3.6.6-HANDOFF.md](./2026-12-02-v3.6.6-HANDOFF.md)（**最新交接文档**：v3.6.6 长会话 Dot 首页卡死性能根因与百倍级提速修复、v3.6.5→v3.6.6 全部已解决问题、本机 Host 状态与实机核验清单）
2. [docs/handoffs/2026-12-02-v3.6.5-HANDOFF.md](./2026-12-02-v3.6.5-HANDOFF.md)（v3.6.5 Revision 10 观察器/遥测/闹钟相位修复与受保护官方连接记录）
3. [docs/DESIGN-v3.4.3-OBSERVER-AND-TELEMETRY.md](../DESIGN-v3.4.3-OBSERVER-AND-TELEMETRY.md)（Revision 10 完整设计与验收契约）
4. [docs/handoffs/2026-11-28-AGENT-CONTINUE-RETROSPECTIVE.zh-CN.md](./2026-11-28-AGENT-CONTINUE-RETROSPECTIVE.zh-CN.md)（全流程实战复盘与原则）
5. [docs/DEVELOPMENT-SETUP.md](../DEVELOPMENT-SETUP.md)（开发环境一键安装、VS Code 配置、扩展热加载与全量测试矩阵）
6. [docs/prompts/FULL-DELEGATION-DOT-PROMPT.md](../prompts/FULL-DELEGATION-DOT-PROMPT.md)（全权代理 / 分身事前放权与 `/elephant-goldfish` 提示词模板）
7. [CONTRIBUTING.md](../../CONTRIBUTING.md) 与 [CHANGELOG.md](../../CHANGELOG.md)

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

## 当前核心进展与严禁破坏的不变量（v3.6.6）

1. **v3.6.6 性能根治（针对用户反馈 `v3.6.5` 启动即卡死长会话 Dot 页，见 `seq 1949` 与实机截图）**：
   - **消除 `content.js` / `adapter.js` 全表样式与布局回流轰炸**：在按钮/回合循环中改为先做廉价属性/禁用/文本正则预过滤，再做 `isVisibleNonOverlay`/`visible` 检测；`recentTurns` 与 `observeIdleTakeoverPrompt`/`checkTakeoverConversationPrompt`/`detectCaptchaOr2FABlock`/`confirmSubmission` 改为从尾部倒序早停（`lastMessageNode`、`O(1)` 均摊）；`findDotSignInCardToken()` 合并单次按钮遍历并延迟统计用户回合。
   - **单次同步扫描短期缓存（绝不跨 `await`）**：在 `dialog-classifier.js`、`content.js`、`adapter.js` 的单次同步检查内复用 `WeakMap` `styleCache` 与 `currentOverlayScope`，并短路 `getBoundingClientRect()` 优先于 `offsetWidth`/`getClientRects()`；合成压测下 `content.js` 单轮检查 `getComputedStyle` 从 `264,263` 降至 `944`（-99.6%）、布局读从 `13,787` 降至 `14`（-99.9%），rAF 最大帧间隔从 `189.9 ms` 降至 `18.9 ms`。
   - **裁剪 `display: contents` 有界自顶向下遍历**：三份脚本均以自顶向下隐藏子树剪枝 + 上限保护（`maxElements`/`maxTextNodes`/`maxChecks`）替代 `querySelectorAll('*')` + `isChainVisibleUpTo` + 全量 `TreeWalker`，同时保留 `FakeElement` 兼容。
   - **平息 `MutationObserver` 闪烁风暴与重复注入**：`content.js` 对 `SCAN_DIALOG_CONTEXT` 回应 `sendResponse({ ok: true })` 避免 `pingDialogObserver` 重复触发 `executeScript`；移除 `attributeFilter` 中的 `'class'`/`'style'` 噪音；忽略 `.typing-indicator` / `[aria-busy="true"]` / `svg` / sidebar / 输入框内部变更；将 `lastScanAt = Date.now()` 移入 `finally` 确保 `scanRescheduleQueued` 遵守完整 2,000 ms 冷却。

2. **v3.6.5 已落地的 Revision 10 修复基线**：
   - **消除 `unknown-modal` 误报**、**`card:${userCount}:` 模态 token 状态机**、**`syncAlarm()` `earlyShortRetry` 60s 相位对齐**、**`checkRun()` 取消子原因归因**、**`incidentDeliveries` 有界净化**、**受保护官方运行时连接基线（`e38d630`）**。

3. **安全边界与测试硬约束（严禁破坏）**：
   - `DEFAULT_CONFIG` 中 `autoAllow` / `autoAuthorizeTakeover` 默认必须为 `false`；真实 CAPTCHA 控件必须暂停；未知提交绝不盲重放。
   - 短期 `styleCache` / `overlayRoots` **严禁跨 `await`（如 `wait()` / `stillAllowed()` / `safeSendMessage()`）复用**，防止读取过期样式/浮层状态。
   - `delivery-diagnostics.js` 与 `activity-export.js` 保持 **Schema 7** 不变；`persistDeliveryTrace` 保持 `get('deliveryDiagnostics')` 单字符串键查询。
   - `package.json` CLI 版本独立保持 `"0.3.0"`，仅更新 `manifest.json`、`docs/STORE-LISTING.en.md`（line 3 两处）与 `CHANGELOG.md`。
   - **绝不提交** `native/dev/*.pem` 或 `private/`；更新 `%LOCALAPPDATA%\AgentContinue\app\` 时不得直接执行 `-ReplaceExisting` 惊扰用户运行中的 `official-runtime*.json` / `state/` / `tunnel-client`。

4. **下一阶段优先事项**：
   - 请用户热重载 **`v3.6.6`** 后在长会话 ChatGPT Dot 实战跑一轮，确认页面零卡顿、可顺畅发送与自动推进，并回收导出 `agent-continue-activity_*.json` 核验 `unknown-modal`、`cancelled` 归因与短重试 60s 节律。
   - 若 Dot 在流式生成期间出现 `.typing-indicator` + 禁用 Send 并提前匹配半截文本触发 `takeover-needed`，按设计文档 §4 根据实机 DOM 增补流式判据；继续推进 Windows Direct Tunnel (`openai/tunnel-client`) / Release 与 CWS 上架收尾。
