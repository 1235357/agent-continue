# 2026-11-30 设备设置页实机验收与载荷字段审计

本轮两项工作：在真实 Chrome 中对新用户「使用已有 MCP 连接」入口做实机只读验收；
并核清 `renderRuntimePayloadState` 读取 `expectedFiles` 而 `parsePayloadAuditResult`
只产出 `currentFiles` 这一疑点是否为真实缺陷。未修改任何代码、未安装、未停进程、
未触发新的设备调用。

## 1. setup.html（设备设置）实机只读验收

在已安装 manifest 3.6.4 的真实 Chrome（扩展 ID
`kpjgmkakklpdhjmbfahlkffgkcphebkc`）中打开 `setup.html`，界面语言简体中文：

- 「使用已有 MCP 连接」区块首屏可见，「检查 MCP」按钮标题带 `· 就绪`。
- 展开面板后逐项状态（全部为本机真实值，非测试夹具）：
  - MCP 配置：已配置
  - 隧道配置：已配置
  - 官方客户端：运行中
  - 官方隧道：就绪
  - 对话授权：未观测（面板明说此状态不代表对话授权或远端调用成功）
- 反馈文案：「检测到现有 MCP 与官方隧道；请复用现有连接并在设备页维护，无需重新
  安装。此状态不代表对话授权或远端调用成功。」并给出 OpenAI 隧道管理与设备页两个
  入口链接。
- 面板自述为只读：「检查当前登录用户的现有 MCP 配置与官方隧道；不下载、不安装、
  不重连、不修改现有连接。」本次点击仅展开面板读取状态，未触发任何写操作。

这把「从零开始的新用户如果已有可用 MCP，第一入口就是复用现有连接」这条产品决策
在真实扩展渲染层落实并验证了一遍（此前只验证过 devices.html 一侧）。

## 2. `expectedFiles` 与 `currentFiles` 字段审计（结论：无缺陷）

疑点：`setup-payload-audit.js` 里 `renderRuntimePayloadState` 的 upgrade-required
分支读 `payload.expectedFiles`，而 `parsePayloadAuditResult` 归一化对象只有
`currentFiles`。若把解析器输出喂给该渲染器，会显示 `N/undefined`。

全仓 grep 证据（`renderRuntimePayloadState|parsePayloadAuditResult`）：

- 生产调用方只有一处：`devices.js:1573`
  `text('runtimePayload', renderRuntimePayloadState(runtimeDiagnostic?.payload, getLanguage()))`。
  该 payload 来自 `device-control.js:177`（`expectedFiles: response.payload.expectedFiles`），
  且 `device-control.js:70` 的 `validPayloadState` 强制要求 `expectedFiles`；
  原生宿主 `native/desktop-commander/runtime-diagnostics.mjs:70` 本身就产出
  `expectedFiles`。因此行内渲染的 25/25 是真实期望数。
- `parsePayloadAuditResult` 只被 `setup.js:1023` 消费，喂给同一模块的
  `renderPayloadAuditResult`，而后者正确使用 `currentFiles`。
- 测试夹具（`tests/setup-payload-audit-tests.mjs` 等）均以带 `expectedFiles` 的
  runtimePayload 形状调用渲染器。

没有任何调用方把解析器输出传入 `renderRuntimePayloadState`，两个渲染器各自对应
各自的合法形状，跨形状误用不存在。结论：不是缺陷，不改代码；若未来有人把解析器
输出接到该渲染器，`validPayloadState` 一类的形状校验仍是第一道门。

## 3. CI 与 issue 队列状态（写入时点）

- `70e777f`：Extension checks `completed: success`；Experimental native runtime
  checks（含步骤 43）`in_progress`，本机等价命令已验证 158/158 通过。
- `32336bb`（本收据所在 HEAD 之前一条）：Extension checks `in_progress`，
  Public documentation Pages `completed: success`。
- GitHub issue/PR 队列：开集为空（0 issue / 0 PR），无可执行事项。

步骤 43 的 CI 裁决以监视任务轮询 `46502455617` 为准；两工作流均
`completed: success` 之前，「修复 CI 步骤 43」任务保持打开。
