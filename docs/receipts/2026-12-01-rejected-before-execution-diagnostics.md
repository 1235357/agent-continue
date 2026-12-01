# 下发前拒绝与结果未知的区分诊断（issue #7）

日期：2026-12-01。GitHub issue #7（[Suggestion]: Improve safe diagnostics for rejected requests）。

## 问题

`agent_continue_operation_status` 只读持久受理槽（`mcp-operation-receipts/*.admitted`）。五条在把请求交给执行端之前就发生的派发级拒绝（prepared 形状 −32602、prepared 缺失/过期/不匹配 −32073、exact 形状 −32602、exact 摘要不匹配 −32072、摘要出现在错误工具 −32602）从不写任何记录，于是状态工具回答 `not-recorded`——与「从未见过的操作」无法区分。调用方只能把它当成连通性或执行失败，于是重试。

## 判别依据

`fenceToolReplays` 里的派发级拒绝在 `pending.set` / `dispatch` 之前 `return`，provider handler 可证从未运行——这是「未执行」的诚实依据。执行端返回 `isError: true` 只证明 handler 运行过，对副作用什么都不说明，因此保持「结果未知」。

## 改动

- `native/desktop-commander/operation-receipts.mjs`：新增 `createOperationRejections(root)`，独立目录 `mcp-operation-rejections/<sha256(id)>.rejected`，内容固定 `rejected\n`。与 `.admitted` 分开是必须的：受理槽是 create-only（`wx`），被 `prepared-process.mjs` 的 `revoke()` 认领；把拒绝写进去会破坏「同一 ID 改正后重试」和所有者撤销两条路径。复用既有目录/文件校验助手，维持 64 字节上限、`nlink === 1`、拒绝符号链接、16384 条上限、`0o700`/`0o600`。`record()` 吞掉一切异常，`lookup()` 读不到就回 `receipt-unavailable`（诊断读不到时保持未知，绝不猜测）。
- `native/desktop-commander/host.mjs`：`rejectNeverExecuted(operation, id, code, message)` 仅在 `validOperationId(operation)` 时记录拒绝，再回 `… This request did not execute.`。五条派发级拒绝改走该助手（尾部句子移入助手）。状态工具在持久槽 `not-recorded` 且拒绝记录命中时回答 `rejected-before-execution`。
- 有意不记录（同一 ID 必须仍可重试）：−32075 本机控制、−32071 pending 溢出/预约不可用、−32070 已预约、−32074 所有者先撤销、−32602 非法操作 ID、状态工具参数错误。
- 未动（issue 要求「所有授权与校验检查保持不变」）：`exactProcessArguments`、`canAdmit`、`reserve`、`recordResponse`、`recordBlocked`、`tools/list` 注入、两个工具描述符。

## 隐私边界

拒绝回执不记录命令行文本、shell 路径、摘要或调用方字段名；`agent_continue_operation_status` 的 `structuredContent` 只有 `{ status: 'rejected-before-execution' }`，回执文本就是状态本身。状态工具描述本次补上一句：`A rejected-before-execution receipt means the device refused the request and nothing ran.`，与原有「缺失或未确认的回执不是换新 ID 重试的许可」并列；未知结果路径（`not-recorded`/`admitted-outcome-unconfirmed`/`provider-reported-*`/`receipt-unavailable`）原样保留、即「报告未知并劝退重放」。

## 消费者边界（为何扩展界面不需要改）

`browser-wake.js` 的 `preparedStatuses` 和 `devices.js` 的 `preparedLabels` 服务于原生桥 `prepared-review`/`prepared-revoke`。该路径经 `device-native-host.mjs` 的 `createPreparedControl` → `openPreparedProcesses(root).inspect()`，只读持久 `.admitted` 槽，永不产出 `rejected-before-execution`。为它加白名单/文案是为不可能出现的值写代码，故不加；新状态只经 MCP 的 `agent_continue_operation_status` 工具暴露，正是 Dot/ChatGPT 直接调用的入口，也正是 issue 面向的调用方。

## 验证（本机实时运行）

- TDD：六条新测试先 RED（`not-recorded` ≠ `rejected-before-execution`；isError 测试起初误读信封而非 JSON-RPC result，属 harness 缺陷，改正后确认失败原因均为缺功能）后实现转 GREEN。
- `native/desktop-commander` `npm test`：`tests 298 / pass 294 / fail 0 / skipped 4`，含六条新测试与 `stdio.test.mjs` E2E（两处期望改为 `rejected-before-execution`：digest-mismatch 与 prepared-rejection 段；`:160` 从未引用的 ID 与 `:452` CLI 侧 revoke 参数失败保持 `not-recorded`）。
- `node --test ../../tests/hosted-managed-process-tests.mjs ../../tests/hosted-catalog-fixture-tests.mjs ../../tests/hosted-administrator-token-probe-tests.mjs`：`pass 12 / fail 0`，证明 `hosted-catalog-fixture.mjs` 对 `host.mjs` 的字符串锚点（含 −32074 行与 `const receipts = createOperationReceipts(root);`）未被本次编辑破坏。
- CI `native-runtime-tests.yml` core job 在 windows-latest 与 ubuntu-latest 上跑同一 `npm test`。
- 端到端复现（`d7364c5` 的 CI 红）：`npm test` 不含 `tunnel.test.mjs`，本地 `node --test tunnel.test.mjs` 因缺 `TUNNEL_CLIENT_TEST_EXE` 会跳过。下载 `tunnel-pins.json` 钉住的官方 `tunnel-client-runtime.exe`（归档 sha256 `e8962891…1f2fdd`、可执行文件 sha256 `cb3b2ab3…e06837`，均与 pins 核对一致）后跑 packaged 模式，逐字节复现 CI 失败：`tunnel.test.mjs:742` 把 digest-mismatch（−32072）后的状态工具期望仍钉在 `not-recorded`——正是 issue #7 要求改掉的那个歧义答案，且这次是经真实 `tunnel-client` 端到端证明。改为 `rejected-before-execution` 后，本机 packaged 全量 `tests 8 / pass 8 / fail 0`，`exactShellReceiptVerified: true`。步骤 49 的 `PowerShell=skipped; cold CMD=skipped` 是步骤 13 失败后的级联跳过，同一根因。

## 边界与后续

- `scripts/hosted-read-acceptance.mjs` 的 `receiptState` 只核持久槽，语义不变，未改。
- 载荷镜像 `native/bootstrap/payload/` 被 gitignore，由 `scripts/prepare-npm-payload.mjs` 生成；未新增载荷文件（新工厂位于已随包发布的 `operation-receipts.mjs` 内）。
- 管理员退役门 `Stage-WindowsAdministratorBundle.ps1:1082` 只核 `mcp-operation-receipts` 不存在（`Test-AdministratorOwnerAbsent` 是「这台机从没跑过任何操作」的证据，见 `tests/windows-failed-owner-recovery-tests.ps1:97-98`）。有意不把 `mcp-operation-rejections` 加进该门：拒绝回执恰恰证明什么都没执行，加进去会让「只收到过畸形请求、从未执行任何东西」这一最常见且最安全的状态永远退不了役。若将来要扩展该门，判据必须是「是否可能有副作用」，不是「状态目录里是否多了我们的文件」。
