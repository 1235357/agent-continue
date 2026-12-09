# Development Log — 开发日志

本目录归档 Agent Continue 在 **2026-12-09** 的完整开发过程：从「全新 Windows
一键安装失败」起，到唯一统一 dev load-unpacked 包上线、收尾 bug 修复，
再到本次全面回顾归档。**目标是可复核、可追溯，而不是只留结论。**

## 阅读顺序

| 顺序 | 文件 | 内容 |
| --- | --- | --- |
| 1 | [`2026-12-09-DEVELOPMENT-LOG.md`](./2026-12-09-DEVELOPMENT-LOG.md) | **主开发日志**：前因后果完整时间线（0 起点 → 8 当前状态与遗留） |
| 2 | [`2026-12-09-CONVERSATION-RECORD.md`](./2026-12-09-CONVERSATION-RECORD.md) | **会话记录原文**：22 条用户侧消息逐字（185 KB），含两次安装失败日志、三份上下文压缩总结、后台任务通知、截图引用路径 |
| 3 | [`2026-12-09-WORKLOG-RAW.md`](./2026-12-09-WORKLOG-RAW.md) | **当天实时工作日志原文**，原封不动复制 |
| 4 | [`2026-12-09-DECISIONS.md`](./2026-12-09-DECISIONS.md) | **技术决策全记录 D1–D15**，含每条理由、被否决方案与刻意不提交的内容 |
| 5 | [`EVIDENCE.md`](./EVIDENCE.md) | **证据清单**：commit 链、release digest 变更表、E2E/测试/静态校验结果、截图与脚本索引 |
| 6 | [`evidence/`](./evidence/) | 2 张用户截图 + 用户提供的 `agent-continue-activity.json` |
| 7 | [`verification/`](./verification/) | 2 个端到端验证脚本（端口回退链路、Origin allowlist 探针） |

关联：[`../incidents/2026-12-09-full-console-and-activity-export.md`](../incidents/2026-12-09-full-console-and-activity-export.md)
是第 6 轮 bug 的专项诊断报告；[`../LOAD-UNPACKED.md`](../LOAD-UNPACKED.md) 是唯一统一包加载说明。

## 本次归档的完整性边界

**逐字保留**：全部 22 条用户侧消息原文（含 `<user_query>` 标签、
`<system-reminder>` 上下文头、安装日志全文、三份压缩总结全文）、工作日志原文、
截图与诊断 JSON 原始字节、commit message、测试输出要点。

**唯一例外（安全边界）**：会话记录中 USER 19 / USER 20 含明文 GitHub token，
已替换为 `[REDACTED — GitHub credential; never commit tokens]`。
公开仓库绝不提交凭证；该 token 已在会话中明文暴露，请立即在 GitHub Settings
撤销并轮换。归档生成后用正则复核，确认无 `gh*_` 形态凭证残留。

**未纳入**：系统提示正文、工具调用参数与工具返回结果。它们不是用户消息，
且含内部指令与凭证。原始会话 JSONL（2036 行 / 10,166,664 字节）保存在本机：
`C:/Users/Administrator/.workbuddy/projects/c-Users-Administrator-Desktop/77fa196f-26f5-4e92-9975-e3fdfff3650a.jsonl`。

**刻意不提交到版本库**：4 个 `vendor/pdfjs/LICENSE*` 纯 CRLF 行尾变化
（会破坏 vendor 完整性校验）、`ac_dist_check/` 与 `ac_ff_test/` 临时验证产物
（其中两个 E2E 脚本已单独归档到 `verification/`）。

## 一句话回顾

用户要的是「真正一键 + 前端隐藏复杂性 + 日志是唯一可观测窗口」。
本轮依次解决：端口占用回退 → MV3 manifest 与权限弹窗 → 线上 release 从未更新
（旧 `e45a7895` bridge）→ 收敛为唯一统一三浏览器包 → 打通推送与 release 资产
→ 修复「完整控制台打不开 + 一键日志被导出白名单丢弃」两个复合缺陷
→ 完整归档开发日志。
