# popup「检查 MCP 与隧道」实机线路验收（2026-11-30）

对象：`a22cac5` 引入的 `popup-device-status.js`（`readDeviceTunnelState` + `renderDeviceStatusLine`），
即 popup 设置页 Windows 设备卡的 `#deviceMcpState` / `#checkDeviceMcp`。
本轮只读：不启停、不修复、不安装，不触碰现有隧道与 Private Research MCP。

## 实机环境

- 扩展：Agent Continue `3.6.4`，ID `kpjgmkakklpdhjmbfahlkffgkcphebkc`，以 unpacked 方式从本仓库工作树加载
  （stable Chrome Default profile 的 `Secure Preferences` 已核对路径），并在 chrome://extensions 重新加载过。
- 本机桥接注册：`HKCU\Software\Google\Chrome\NativeMessagingHosts\com.agentcontinue.device_control`
  → `C:\Users\zye12\AppData\Local\AgentContinue\native-host.json`，
  其 `path` 为 `C:\Users\zye12\AppData\Local\AgentContinue\native-launcher.exe`，
  `allowed_origins` 恰为上述扩展 ID。

## 证据一：已注册宿主对 popup 那一条消息的真实回执

用与 popup 完全相同的 Native Messaging 帧（4 字节小端长度 + JSON），以扩展 origin 作为首参启动注册清单里的
`native-launcher.exe`，只发送一条：

```json
{"version":1,"id":"acceptance-x1","action":"official-tunnel-status"}
```

宿主原样回帧（242 字节，逐字保留）：

```json
{"version":1,"id":"acceptance-x1","action":"official-tunnel-status","ok":true,"state":{"mcp":"configured","mcpHealth":"ready","configuration":"configured","client":"running","tunnel":"ready","paused":false,"chatAuthorization":"not-observed"}}
```

结论：MCP 已配置、健康就绪、隧道配置已配置、客户端运行中、官方隧道就绪、未暂停——
「浏览器插件检查的状态就是 mcp 是否安装成功、tunnel 是否成功建立起来」这条核心诉求，
在当前这台 Windows 上由已注册宿主给出了全绿真实值。

## 证据二：popup 自己的读取器与渲染器消费该回执

把上述原始回执按宿主真实行为（回显请求 id/version/action）注入 `readDeviceTunnelState`：

- `readDeviceTunnelState` 返回 `{"status":"observed","state":{…全绿…}}`；
- 恰好一次 `sendNativeMessage('com.agentcontinue.device_control', {version:1,id,action:'official-tunnel-status'})`；
- `renderDeviceStatusLine(view,'zh-CN')` 输出与测试钉死的整行一致：
  `MCP 已配置 · 健康就绪 · 隧道配置已配置 · 客户端运行中 · 官方隧道就绪 · 未暂停 · 对话授权未观测`；
  英文对应行同构。

反向对照（失败关闭的真实体现）：把回执按**未回显 id**的形态喂给同一读取器，得到
`{"status":"unavailable","reason":"bridge"}` 并渲染为「未知：本机桥接不可用」——
校验不严的响应不会被显示为状态，与 `tests/popup-device-status-tests.mjs` 的 9 条断言一致。

## 证据三：真实 Chrome 中的渲染

Computer Use 观察到 stable Chrome 工具栏按钮即显示扩展实时状态
（「Agent Continue — 已确认发送 4 次；约 10 分钟后继续。」），popup 打开后任务页正常渲染
（倒计时、已确认发送 4、目标会话 Dot、暂停/自检/立即发送），页脚「本地处理 · 后台运行 · 由你掌控」，
重载后加载的正是 `a22cac5` 的代码。

## 边界（如实记录）

- popup 是独立临时窗口，窗口外像素点击即令其消失，AX 树不暴露 popup DOM；本轮**未完成**在真实 popup 内
  用鼠标点击「设置 → 检查 MCP 与隧道」的最后一次人工点击。功能路径已由证据一＋二覆盖：
  popup 按钮的处理器只做「禁用按钮 → readDeviceTunnelState → renderDeviceMcpState」，
  两个被替换的环节均已用真实宿主字节验证。
- 该回执不背书任何历史调用细节（命令、输出），它只证明本轮这一次只读状态查询的完整往返。

## 回归与提交

- `node --test tests/popup-device-status-tests.mjs`：9/9 PASS（提交于 `a22cac5`）。
- 全量 `npm test`：EXIT=0、1166 PASS（提交于 `a22cac5`，日志 `/tmp/ac-test-75.log`）。
- 本验收未改动任何扩展代码，仅新增本回执。
