# 给接手同事的入口（2026-12-03 · v3.7.0）

请先读 [v3.7.0 发版交接总结](./2026-12-03-v3.7.0-HANDOFF.md) 与 [Windows 与定时续办交接清单](./2026-12-03-WINDOWS-AND-SCHEDULER-HANDOFF.zh-CN.md)。当前已同步推送 **`v3.7.0`** 到 `origin/main`。

背景和实现细节参考：

1. [v3.7.0 技术交接](./2026-12-03-v3.7.0-HANDOFF.md) 与 [v3.7.0 设计文档](../DESIGN-v3.7.0-ONE-CLICK-TUNNEL-SETUP.md)（实机 `autoAllow` 弹窗放行 + 一键 Windows MCP/SSH/Entra ID SID 修复）
2. [v3.6.7 技术记录](./2026-12-02-v3.6.7-HANDOFF.md)（弹窗优先级、只读首绑与持久化许可绑定）
3. [docs/handoffs/2026-12-02-v3.6.6-HANDOFF.md](./2026-12-02-v3.6.6-HANDOFF.md)（v3.6.6 长会话 Dot 首页卡死性能根因与百倍级提速修复）
4. [docs/handoffs/2026-12-02-v3.6.5-HANDOFF.md](./2026-12-02-v3.6.5-HANDOFF.md)（v3.6.5 Revision 10 观察器/遥测/闹钟相位修复与受保护官方连接记录）
5. [docs/DESIGN-v3.4.3-OBSERVER-AND-TELEMETRY.md](../DESIGN-v3.4.3-OBSERVER-AND-TELEMETRY.md)（Revision 10 完整设计与验收契约）
6. [docs/handoffs/2026-11-28-AGENT-CONTINUE-RETROSPECTIVE.zh-CN.md](./2026-11-28-AGENT-CONTINUE-RETROSPECTIVE.zh-CN.md)（全流程实战复盘与原则）
7. [docs/DEVELOPMENT-SETUP.md](../DEVELOPMENT-SETUP.md)（开发环境一键安装、VS Code 配置、扩展热加载与全量测试矩阵）
8. [实际验收口径](../RUNTIME-ACCEPTANCE.md)（按同一次开机、确切会话、只读审计和明确授权核对）
9. [CONTRIBUTING.md](../../CONTRIBUTING.md) 与 [CHANGELOG.md](../../CHANGELOG.md)

## 本地开发与预览边界

按[开发环境说明](../DEVELOPMENT-SETUP.md)配置隔离环境。仓库根目录临时加载只适合开发；不能充当确切发布候选的验收。不要为验收绕过被阻止的扩展管理入口，也不要在生产配置中擅自替换已加载版本。

## 当前核心进展与严禁破坏的不变量（v3.7.0）

1. **v3.7.0 实机 `autoAllow` 弹窗放行与 `unknown-modal` 修复（`adapter.js` / `dialog-classifier.js` / `content.js`）**：
   - 无关良性 `[role="dialog"]` 浮层不再在 `autoAllow: true` 下阻断发送或误报 `approval-required`。
   - 独立及 React 异步挂载的 `"Always allow this tool?"` 确认弹窗（含前置 `<svg>` 图标、拆分 `<span>`、长 `>1200` 字符 MCP payload）均能自动点击（优先 `always-allow` > `allow-conversation` > `allow-once` > `allow`），仅抑制原地卡死的重渲染，并在弹窗打开 `>5s` 时杜绝 `unknown-modal` 误报。
2. **v3.7.0 Windows 一键隧道初始化与当前账户执行修复（见 [DESIGN-v3.7.0](../DESIGN-v3.7.0-ONE-CLICK-TUNNEL-SETUP.md)）**：
   - `profile.mjs` 与 `Stage-WindowsAdministratorBundle.ps1` 自动写入 `mcp.stdio_send_initialized_notification: true` 消除 HTTP `409 -32002`，并提供 `setup-cli.mjs repair-profile`。
   - `official-startup*.mjs` 支持 Entra ID / MSA 用户 SID（`S-1-12-1-...`）；`host.mjs` + `runtime.mjs` + `profile.mjs` 在 `<state>/home` 配置锁定后桥接真实用户 `HOME`/`USERPROFILE` 解锁 `~/.ssh`，默认 `fileWriteLineLimit` 提升至 `250`。
   - `ssh-preflight.mjs` / `bin.mjs` 支持 `--check-split-routing`；`build-windows-preview-kit.py`、`install.ps1` 固定 `NODE_OPTIONS` 预加载白名单与 `acceptance-evidence-tests.mjs` 回归全部修复。

3. **安全边界与测试硬约束（严禁破坏）**：
   - `DEFAULT_CONFIG` 中 `autoAllow` / `autoAuthorizeTakeover` 默认必须为 `false`；真实 CAPTCHA 控件必须暂停；未知提交绝不盲重放。
   - 短期 `styleCache` / `overlayRoots` **严禁跨 `await`（如 `wait()` / `stillAllowed()` / `safeSendMessage()`）复用**，防止读取过期样式/浮层状态。
   - `delivery-diagnostics.js` 与 `activity-export.js` 保持 **Schema 7** 不变；`persistDeliveryTrace` 保持 `get('deliveryDiagnostics')` 单字符串键查询。
   - `package.json` CLI 版本独立保持 `"0.3.0"`，仅更新 `manifest.json`、`docs/STORE-LISTING.en.md`（line 3 两处）与 `CHANGELOG.md`。
   - **绝不提交** `native/dev/*.pem` 或 `private/`；更新 `%LOCALAPPDATA%\AgentContinue\app\` 时不得直接执行 `-ReplaceExisting` 惊扰用户运行中的 `official-runtime*.json` / `state/` / `tunnel-client`。

4. **下一阶段优先事项**：
   - 用户恢复后，以确切候选和独立测试会话验证 Dot 两步弹窗是否识别正确，并保留明确的用户确认边界；不自动授予持久许可，不使用在途科研会话。
   - 普通 ChatGPT 与 Dot 的真实 Windows/SSH 调用、取消授权、暂停和浏览器重开分别验收；全部通过前不发布 GitHub Release 或提交 Chrome Web Store。
