# Agent Continue 接手清单（2026-12-03，Chicago）

开发目标已由用户暂停；源码交接不授权安装、提权、换绑、操作研究系统或发布。当前内容是 v3.6.7 的开发快照；之前的发布版本仍应以 GitHub Releases 或浏览器商店为准。

## 从哪里继续

- 先读 [v3.6.7 技术交接](./2026-12-02-v3.6.7-HANDOFF.md)、[开发环境](../DEVELOPMENT-SETUP.md)、[Windows 架构](../WINDOWS-DIRECT-TUNNEL-SSH-ARCHITECTURE.md)及[运行时验收](../RUNTIME-ACCEPTANCE.md)。
- 项目分为浏览器定时续办（普通 ChatGPT 与 Dot）和 Windows 设备连接两部分。扩展负责配置及状态；实际调用走 OpenAI Secure MCP Tunnel。不把合成的调度测试算作设备连接证据。
- 此交接未上传密钥、私有验收包、本机配置、账户或生产诊断数据。需要验收包时从要验收的确切提交重建成对候选并记录摘要，不要混用旧候选的验收记录。

## 接手续做顺序

1. 核对目标提交的 GitHub CI 和打包清单。先在隔离 Windows 环境验证安装或更新、浏览器原生桥接及显式授权。不要对生产安装做热替换，也不要关闭现用浏览器、科研任务或切换 VPN 来制造验收事件。
2. 核对普通 ChatGPT 与 Dot 的实际调用。分别使用独立测试会话，明确目标和权限，另验浏览器重开、暂停和撤销。不把旧回执、待批准、无响应或模型自报算成成功。
3. 自然登录或重启后，同一次开机按顺序保存启动修复、撤销、显式恢复与恢复后的新调用证据。状态必须匹配实际回执；不以路由表、套接字或进程存在推断工具成功。
4. 等精确构建、两个产品界面及重启/撤销门禁都有证据后，再安排 GitHub Release 和 Chrome 商店提交。这两项均不是本次源码同步的一部分。

## 源码入口

| 范围 | 入口 |
| --- | --- |
| Dot/UI 调度 | `adapter.js`、`dialog-classifier.js`、`content.js`、`background.js` |
| Windows 安装与桥接 | `native/bootstrap/install.ps1`、`device-control.js`、`devices.js` |
| 启动回执 | `native/desktop-commander/official-startup-runtime.mjs` |
| 验收与发布 | `scripts/verify-acceptance.mjs`、`.github/workflows/native-runtime-tests.yml`、`.github/workflows/release.yml` |
