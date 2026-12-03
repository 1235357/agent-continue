# 给接手同事的入口（2026-12-03）

请先读 [最新的 Windows 与定时续办交接清单](./2026-12-03-WINDOWS-AND-SCHEDULER-HANDOFF.zh-CN.md)。当前目标由用户暂停；本次同步的是 **`v3.6.7`** 开发候选，不是正式安装、换绑、研究会话授权或发布的许可。

背景和实现细节参考：

1. [v3.6.7 技术记录](./2026-12-02-v3.6.7-HANDOFF.md)（弹窗、浏览器绑定、Windows 安装及逐轮验证）
2. [docs/handoffs/2026-12-02-v3.6.6-HANDOFF.md](./2026-12-02-v3.6.6-HANDOFF.md)（v3.6.6 长会话 Dot 首页卡死性能根因与百倍级提速修复）
3. [docs/handoffs/2026-12-02-v3.6.5-HANDOFF.md](./2026-12-02-v3.6.5-HANDOFF.md)（v3.6.5 Revision 10 观察器/遥测/闹钟相位修复与受保护官方连接记录）
4. [docs/DESIGN-v3.4.3-OBSERVER-AND-TELEMETRY.md](../DESIGN-v3.4.3-OBSERVER-AND-TELEMETRY.md)（Revision 10 完整设计与验收契约）
5. [docs/handoffs/2026-11-28-AGENT-CONTINUE-RETROSPECTIVE.zh-CN.md](./2026-11-28-AGENT-CONTINUE-RETROSPECTIVE.zh-CN.md)（全流程实战复盘与原则）
6. [docs/DEVELOPMENT-SETUP.md](../DEVELOPMENT-SETUP.md)（开发环境一键安装、VS Code 配置、扩展热加载与全量测试矩阵）
7. [实际验收口径](../RUNTIME-ACCEPTANCE.md)（按同一次开机、确切会话、只读审计和明确授权核对）
8. [CONTRIBUTING.md](../../CONTRIBUTING.md) 与 [CHANGELOG.md](../../CHANGELOG.md)

## 本地开发与预览边界

按[开发环境说明](../DEVELOPMENT-SETUP.md)配置隔离环境。仓库根目录临时加载只适合开发；不能充当确切发布候选的验收。不要为验收绕过被阻止的扩展管理入口，也不要在生产配置中擅自替换已加载版本。

## 当前核心进展与严禁破坏的不变量（v3.6.7）

1. **v3.6.7 候选针对两步工具确认被底层卡片遮挡的问题**：
   - **背景**：背景上传卡未卸载、前景显示第二层工具确认时，旧扫描顺序可能重复识别底层卡片。
   - **修复**：
     - [`adapter.js`](../../adapter.js)：`findApprovalPrompt()` 将前景对话框（`dialogs` 倒序）严格拆分为第一优先级评估；命中即直接返回，不再被底层 `recentAssistantTurns` / `inlineRoots` 倒序遮蔽；`surface` 改用 `.closest(...)` 准确归因 `'modal'`；`approvalPromptPattern` 补充 `"Always allow this tool?"` / `"Allow future calls to this tool"`。
     - [`dialog-classifier.js`](../../dialog-classifier.js)：归一化按键可见文字，识别特定的工具确认弹窗措辞；无法归类的界面仍按未知处理。
     - [`content.js`](../../content.js)：`hasUnansweredRoutineToolCard()` 尊重卡片 `data-agent-continue-allowed` 4s 冷却，避免点击内联卡后立即重复上报 `ROUTINE_APPROVAL_OBSERVED`，同时对无冷却的前景二次确认弹窗立即触发响应。

2. **v3.6.6 与 v3.6.5 已落地基线**：
   - **v3.6.6 性能修复**（短期单次扫描 `styleCache`/`currentOverlayScope`、`display: contents` 有界剪枝、`SCAN_DIALOG_CONTEXT` 同步 ACK、`MutationObserver` 过滤 `.typing-indicator`/`[aria-busy]`/`svg`）。
   - **v3.6.5 Revision 10**（`card:${userCount}:` 模态 token 状态机、`syncAlarm()` `earlyShortRetry` 60s 相位对齐、`checkRun()` 取消子原因归因、`incidentDeliveries` 有界净化、受保护官方运行时基线 `e38d630`）。

3. **安全边界与测试硬约束（严禁破坏）**：
   - `DEFAULT_CONFIG` 中 `autoAllow` / `autoAuthorizeTakeover` 默认必须为 `false`；真实 CAPTCHA 控件必须暂停；未知提交绝不盲重放。
   - 短期 `styleCache` / `overlayRoots` **严禁跨 `await`（如 `wait()` / `stillAllowed()` / `safeSendMessage()`）复用**，防止读取过期样式/浮层状态。
   - `delivery-diagnostics.js` 与 `activity-export.js` 保持 **Schema 7** 不变；`persistDeliveryTrace` 保持 `get('deliveryDiagnostics')` 单字符串键查询。
   - `package.json` CLI 版本独立保持 `"0.3.0"`，仅更新 `manifest.json`、`docs/STORE-LISTING.en.md`（line 3 两处）与 `CHANGELOG.md`。
   - **绝不提交** `native/dev/*.pem` 或 `private/`；更新 `%LOCALAPPDATA%\AgentContinue\app\` 时不得直接执行 `-ReplaceExisting` 惊扰用户运行中的 `official-runtime*.json` / `state/` / `tunnel-client`。

4. **下一阶段优先事项**：
   - 用户恢复后，以确切候选和独立测试会话验证 Dot 两步弹窗是否识别正确，并保留明确的用户确认边界；不自动授予持久许可，不使用在途科研会话。
   - 普通 ChatGPT 与 Dot 的真实 Windows/SSH 调用、取消授权、暂停和浏览器重开分别验收；全部通过前不发布 GitHub Release 或提交 Chrome Web Store。
