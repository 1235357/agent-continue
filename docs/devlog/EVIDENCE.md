# 2026-12-09 证据清单与变更表

> 本文件登记本轮所有可复核的客观证据：commit、release digest 变更、
> 测试结果、截图、用户提供的诊断文件、验证脚本。

## A. Git 提交链（Spartina-Technology/agent-continue, main）

| Commit | 说明 | 父提交 | 文件数 |
| --- | --- | --- | --- |
| `431fb33da0a7a1838e505d03558b79f9470f2188` | 初始 HEAD，v5.3.0 UI 更新 | — | — |
| `7c11d54bc7d71a59de33f7a7070368ff84915e5c` | `feat(release): single unified dev load-unpacked package for Chrome/Edge/Firefox` | `431fb33` | 20（+1215 / −310） |
| `a67b63fbff1bbfe0580b9e7ce42513318b27048f` | `fix(console,diagnostics): restore openExtensionPage and keep bridge-auto trail in exports` | `7c11d54` | 6（+218） |

两次推送均通过 GitHub REST Git Data API **精确复刻**：远端 tree 与 commit SHA
与本地完全一致，`force=false` 且推送前校验远端等于本地 parent。
`1235357/agent-continue` 是重定向别名，两个别名的 `ls-remote` 结果一致。

## B. release `v5.3.0` 资产 digest 变更（4-asset 结构始终不变）

| 资产 | 最初（失败日志中的旧包） | 第一次替换 | 第二次替换（当前线上） |
| --- | --- | --- | --- |
| `agent-continue-5.3.0.zip` | `bc658970…` (2,922,948 B) | `1ddb746a…` (3,129,627 B) | **`a4812862…` (3,130,358 B)** |
| `agent-continue-windows-bridge.zip` | **`e45a7895…` (135,790 B)** | `54fcec25…` (137,615 B) | `54fcec25…` (未变) |
| `install-bridge.ps1` | `780a47bf…` (7,320 B) | `24561035…` (7,485 B) | `24561035…` (未变) |
| `SHA256SUMS` | `996b7cd0…` | `8db10b62…` | **`4370eaa6…`** |

> `e45a7895cccf…` 正是用户两次安装日志里 `SHA-256 verified (e45a7895...)` 的 hash。
> 它从线上移除，标志「Ctrl+V 装旧 daemon」根因消除。

当前线上 `SHA256SUMS` 内容：

```
a4812862b0ecbe4eef8269cd4178940551e3d7091ab64cb377f13dbf9db6c03e  agent-continue-5.3.0.zip
54fcec25f1f99352b6f6ba13da9a4a446303203c4326ee86055b51b4b33e8c27  agent-continue-windows-bridge.zip
24561035fbe5f763e7f3b144938768c98b6d648abe8b5db701c63676fa6096bd  install-bridge.ps1
```

## C. 线上端到端验证结果

`https://github.com/Spartina-Technology/agent-continue/releases/latest/download/`
（`Ctrl+V` 实际走的重定向地址，重定向到 `release-assets.githubusercontent.com`）：

- 四个资产 sha256 全部 MATCH、无 CDN 缓存滞后；
- `SHA256SUMS` 三行与线上资产逐行自洽（全部 OK）；
- 线上 bridge ZIP 内五项修复命中：`UNPACKED_EXTENSION_ORIGIN_RE`、
  `39140..39150`、`Get-BridgeReadyOnRange`、`New-BridgeStartupShortcut`、
  `bridge-port.json`；
- 线上扩展 ZIP（264 members / `testzip None`）内 7 项检查 ALL PASS：
  `openExtensionPage` 已定义、`#expand` 调用它、向导 opener 仍删除、
  `EVENTS` 含 `bridge-auto`、Logs Tab 标签存在、英文 i18n 存在、manifest 无 `key`。

## D. 本地 E2E 链路验证

`fallback -> readyz -> hello -> pair -> token -> origin binding -> discovery`：

```
1. daemon port = 39141 (39140 is held by another process)
2. /readyz ok = true tools = 26 mcpUrl = http://127.0.0.1:39141/mcp
3. /ext/hello bridge = true port = 39141 paired = false
4. /ext/pair status = 200 token issued = true
5. /ext/status with origin-bound token = 200
6. /ext/status with same token but different origin = 403 (must be 403)
7. discoverBridgeOrigin = http://127.0.0.1:39141 live = true
E2E PASS
```

Origin allowlist 探针（修复前 → 修复后）：

```
200  pinned DEV id (manifest key)      → 200
200  pinned CWS id                     → 200
403  path-derived unpacked id          → 200   ← 修复点
200  Firefox moz-extension id          → 200
403  evil origin                       → 403   ← 仍拒绝
403  no origin                         → 403   ← 仍拒绝
```

PowerShell bootstrap 本地镜像（`AC_TEST_BASE_URL=http://127.0.0.1:8795`）：
下载 + SHA-256 校验 + `Expand-Archive` 解压 PASS。
（曾尝试 `Add-Type` 被安全策略拦截，改用内置 `Expand-Archive`。）

## E. 测试与静态校验

| 项目 | 结果 |
| --- | --- |
| `node --test tests/support-tests.mjs` | **35 pass / 0 fail**（含 2 条新增回归测试） |
| `bridge/bridge.test.mjs` / `public-endpoint.test.mjs` / `worker-relay.test.mjs` / `extension-pairing.test.mjs` | 全部 PASS |
| `node --check` (popup / background / connect / activity-export / i18n / support / bridge-origin / switch-manifest) | 全部 OK |
| `python -m py_compile scripts/package.py` | OK |
| `manifest.json` / `manifest.firefox.json` JSON 解析 + 版本 5.3.0 | OK |
| `python -m unittest discover -s tests -p test_package.py` | 53 tests / 134s，6 个 FAIL 行 = 2 个失败源（旧 windows-release 5 个 subTest + Windows 8.3 短路径 1 个）；**无统一包相关回归** |
| `scripts/switch-manifest.mjs status/firefox/chromium/幂等` | 全部通过 |
| ZIP deep verify | 264 members、`testzip None`、无缺失 import、keyless、service_worker only、后台编排完整保留、`onInstalled` 不打开 connect.html |

## F. 用户提供的证据（已归档）

| 文件 | 来源 | 说明 |
| --- | --- | --- |
| `evidence/01-permission-dialog-missing.png` | USER 5 截图（434,831 B） | 「什么都没有弹出来，也自然没有重试」 |
| `evidence/02-full-console-error.png` | USER 21 截图（350,522 B） | 红字 `Unable to open the full console.` + `V5.3.0` 界面 |
| `evidence/agent-continue-activity.json` | `C:/Users/Administrator/Downloads/`（554 B） | `logs: []`、`excludedEntries: 5`、`omitted: 5`、`persistence: unknown`；另存于 `docs/incidents/2026-12-09-activity-export.json` |
| 安装失败日志全文 | USER 2 / USER 7 | 逐字保存在 `2026-12-09-CONVERSATION-RECORD.md` |

## G. 验证脚本（已归档）

- `verification/e2e-fallback.mjs` — 端口回退 → readyz → hello → pair → token →
  origin binding → discovery 全链路
- `verification/e2e-origin.mjs` — Origin allowlist 探针（pinned DEV / CWS /
  path-derived unpacked / Firefox / evil / no origin）

## H. 关联文档

- `docs/incidents/2026-12-09-full-console-and-activity-export.md` — 第 6 轮 bug 的
  完整诊断报告（根因、修复、验证）
- `docs/incidents/2026-12-09-activity-export.json` — 用户证据副本
- `LOAD-UNPACKED.md` — 唯一统一三浏览器 load-unpacked 加载说明
- `../CHANGELOG.md` — 5.3.0 发布说明

## I. 安全备注

- 会话中明文出现过的 GitHub token 已在本归档全部替换为
  `[REDACTED — GitHub credential; never commit tokens]`；
  `2026-12-09-CONVERSATION-RECORD.md` 生成后已用正则复核，确认无 `gh*_` 形态凭证残留。
- 请立即在 GitHub Settings 撤销并轮换该 token。
