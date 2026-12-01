# popup「重启自恢复」实机线路验收（2026-12-01）

对象：本轮给 popup 设置页 Windows 设备卡新增的第二条只读状态行 `#deviceStartupState`，
由 `popup-device-status.js` 的 `readDeviceStartupState` + `renderStartupStatusLine` 驱动，
读的是原生宿主诊断动作 `official-startup-status`（`native/desktop-commander/device-native-host.mjs`
的 `diagnosticActions` 集合内，与 `official-tunnel-status` 同级，只读）。
本轮只读：不启停、不修复、不撤销、不安装，不触碰现有隧道与 Private Research MCP。

## 为什么这条线值得接进 popup

目标里「重启电脑后可以自恢复」是系统级要求，此前只有设备页会读 `official-startup-status`，
popup 完全看不到。用户站在 popup 前只能确认「MCP 与隧道现在通」，确认不了「重启之后还通不通」。
这条线把七个字段原样呈现为一句人话，且与 MCP/隧道行一样在打开弹窗时自动预读。

## 实机环境

- 扩展：Agent Continue `3.6.4`，ID `kpjgmkakklpdhjmbfahlkffgkcphebkc`，unpacked 从本仓库工作树加载。
- 本机桥接注册：`HKCU\Software\Google\Chrome\NativeMessagingHosts\com.agentcontinue.device_control`
  → `C:\Users\zye12\AppData\Local\AgentContinue\native-host.json`，
  `path` 为 `native-launcher.exe`，`allowed_origins` 恰为上述扩展 ID。

## 证据一：已注册宿主对 `official-startup-status` 的真实回执

用与 popup 完全相同的 Native Messaging 帧（4 字节小端长度 + UTF-8 JSON），以扩展 origin 作为首参
启动注册清单里的 `native-launcher.exe`，只发送一条：

```json
{"version":1,"id":"startupcheck01","action":"official-startup-status"}
```

宿主原样回帧（逐字保留）：

```json
{"version":1,"id":"startupcheck01","action":"official-startup-status","ok":true,"state":{"enabled":"enabled","task":"not-observed","entry":"ready","mechanism":"startup-folder","helper":"valid","profile":"bound","user":"current"}}
```

读法：重启自恢复已启用，恢复方式是当前用户「启动文件夹」回退（不是计划任务），
启动入口就绪、登录助手有效、配置档案已绑定、登录用户为当前用户。
`task: not-observed` 与 `mechanism: startup-folder` 自洽——本机走的是启动文件夹这条回退路径，
因此没有计划任务可观测，这是该机制下的正常组合，不是缺口。

## 证据二：popup 的读取器与渲染器逐字消费这份真实回执

把上面那份 `state` 交给 `readDeviceStartupState`（伪 runtime 复刻真宿主行为：回显 id / action / ok）：

- `status: observed`；
- 只发出 **一条** 消息，宿主名恰为 `com.agentcontinue.device_control`，
  载荷恰为 `{version:1, id:<uuid>, action:"official-startup-status"}`——没有任何其它动作；
- `renderStartupStatusLine` 中文渲染：
  `重启自恢复 已启用 · 计划任务 未观测 · 启动入口 就绪 · 恢复方式 启动文件夹 · 登录助手 有效 · 配置档案 已绑定 · 登录用户 当前`；
- 英文渲染：
  `restart recovery enabled · task not observed · startup entry ready · mechanism startup folder · login helper valid · profile bound · user current`。

## 证据三：失败关闭与「不越权」

- 宿主回帧不回显请求 id（把 id 改成 `not-echoed`）→ `readDeviceStartupState` 返回
  `{"status":"unavailable","reason":"bridge"}`，中文渲染为「未知：本机桥接不可用」，不抛异常；
- 动作被换成写操作 `official-runtime-repair`、`ok:false`、或枚举漂移（`mechanism:"task-scheduler-extra"`）
  三种伪造回帧，均失败关闭为同一结果；
- 未授予 `nativeMessaging` 时返回 `{"status":"notPermitted"}` 且 **一条消息都不发**；
- 渲染只走闭集枚举表：把 `mechanism` 伪造成 `SYNTHETIC-PRIVATE-TEXT` 后，输出既不含该字符串，
  也不泄漏到别处，而是落到「unknown / 未知」。

## 边界：本轮没有做什么

- 没有点击真实 popup 里的那条新行。popup 是独立且瞬时的系统窗口，其 DOM 不在父窗口 UIA 树内，
  上一轮已记录这一点；本轮改用「宿主真实回帧 + 同一份读取器/渲染器」做端到端验证，
  覆盖的是线路本身，不是那一次人眼可见的点击。
- 没有启用/停用重启自恢复，没有注册或修改任何计划任务或启动文件夹项，
  没有重启机器，没有停止 `tunnel-client`，没有改动 Private Research MCP。
- 「自然重启后隧道自恢复」这一项的真实验收另有回执（登录助手任务运行回执），不在本轮范围。

## 回归

- `node --test tests/popup-device-status-tests.mjs`：17 通过 0 失败（含本轮新增 6 项）。
- `node --test tests/ui-v2-tests.mjs`：88/88。
- `node --check popup.js`、`node --check popup-device-status.js`：通过。
- 全量 `npm test` 见对应提交；本轮改动仅涉及 popup 设备卡的第二条只读行与其共享模块。
