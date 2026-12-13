# 2026-12-13 路 刷新闸 / 分片读缓存 / 回包裁剪 / 客户端合取（0.5.2）

> 注：本记录里的体积/耗时数字一律写成「数字 空格 单位」（如 `35.8 ms`），
> 这样 `measurements-claims` 守卫才能把它们当成独立读数取到（贴着单位的数字会被当成型号/版本号跳过）。

## 日期

- 实测：**2026-12-12 深夜 — 2026-12-13 凌晨**（Asia/Shanghai）
- 记录整理：2026-12-13

## 版本

- 插件版本：**0.5.1 → 0.5.2**（只抬补丁号；本批属性能修复，无新能力）
- 分支：`perf-refresh-slim`（工作树 `.agents/worktrees/perf-refresh-slim`，基线 `65a779b7`）
- **未发布到 npm**；未合并回主检出

## 环境

- 宿主：Windows 桌面版 DSH（本地工作树）
- Node：v24.22.1
- 加载方式：本地工作区（`link:` 指向源码）；本次读数全部在**工作树副本**上跑，未动 profile
- 真实账本：`~/.dsh/storages/dsh-goal-contract/ledger/`，测量前**整目录复制到临时目录**再读，测完删除

## 测什么

| 项 | 改前（T0 基线） | 改后（T11 / T16 后） |
|---|---|---|
| 一次状态构建的分片全量读次数 | 4 | 1 |
| 账本读取耗时（分片 5494230 字节 ≈ 5.24 MB / 1256 条） | 127.87 ms | 35.8 ms |
| 状态回包（同一会话） | 5.432 MB | 1.054 MB |
| 状态回包（第二会话 3105303 字节 / 1262 条） | 3.107 MB | 0.729 MB |
| 默认回包条目上限 | 全量（1256 条） | 200 条（计数上限） |
| 空条目的地板（同一会话） | — | 0.19 MB |
| 平均条目体积 | — | 4.5 KB（最长 56 KB） |
| 同一刷新信号的客户端请求数 | 2 | 1 |
| 全量测试 | 3377 passed / 0 failed / 1 skipped | 3468 passed / 0 failed / 1 skipped（总 3469 条） |

刷新信号来源（真实大会话 `session-1df31e27-d69b-4bdf-80c2-b99def972699`，21258 事件）：

- 刷新信号总数 626；其中来自 `turn/end` 的 459 条（73 %）
- 目标工具结果 94、`goal/change` 47、用户答复 26
- ⇒ 改后 `turn/end` 只在「面板可见数据真的变了」时 bump（`action` / `route` / `capture-sample` 不算可见）

## 怎么跑

1. 把真实账本目录复制到 `%TEMP%` 临时副本（只读；不碰生产账本）。
2. 用 `createLedger` + `shardLedgerPort` 复现一次状态构建的调用序列（`read` / `history` / `currentRevision` / `debts` + `buildStatePayload`），给 `port.load` 包计数器。
3. 分别记录 `shardLoads`（真实读盘次数）、`ledgerMs`、`payloadMB`（`JSON.stringify` 后字节数 / 1024 / 1024）。
4. 全量回归：`node --test test/`。
5. 客户端产物：`node src/client.js --check`。

复跑 3–5 次取稳定值（机器空闲时抖动 < 1 ms）；上面的 35.8 ms 取 5 次复跑区间的上沿。

## 原始读数（原文摘录）

T0 基线（改前）：

```json
{ "sessionId": "session-1df31e27-d69b-4bdf-80c2-b99def972699", "shardBytes": 5494230,
  "ledgerLoads": 4, "ledgerMs": 127.87, "payloadMB": 5.432, "entries": 1256 }
{ "sessionId": "session-24d7d8dc-cb41-4569-92a1-32813baa0778", "shardBytes": 3105303,
  "ledgerLoads": 4, "ledgerMs": 71.01, "payloadMB": 3.107, "entries": 1262 }
```

改后（T11 复验）：

```json
{ "sessionId": "session-1df31e27-...", "shardLoads": 1, "readFileCalls": 1,
  "ledgerMs": 35.52, "payloadMB": 1.054, "visibleEntries": 200, "entryTotal": 1256, "entriesTruncated": true }
{ "sessionId": "session-24d7d8dc-...", "shardLoads": 1, "readFileCalls": 1,
  "ledgerMs": 20.46, "payloadMB": 0.729, "visibleEntries": 200, "entryTotal": 1262, "entriesTruncated": true }
```

拆包（session-1df31e27，1.054 MB）：`entries` 200 条约 0.86 MB（平均 4.5 KB、最长 56 KB）、
非条目底噪 0.19 MB（contract 75874 B + queue 53029 B + debts 50360 B + blocks 9656 B + card 9220 B）。
⇒ **0.30 MB 在这个会话只够放 10 条**，与「最近 200 条」互斥；200 是**计数上限**，不是体积上限。

全量回归（2026-12-13）：

```
ℹ tests 3469
ℹ pass 3468
ℹ fail 0
ℹ skipped 1
```

唯一 skipped = 「真实 Cordis 里能挂载本插件」（本机无 `@deepseek-ai/cordis`，与基线一致）。

## 限制

- 账本目录是**复制后**测的：真实写入并发不在测量范围内（读缓存对 append 后的失效由单元测试覆盖）。
- `ledgerMs` 只含账本读取阶段；`payloadMs`（`buildStatePayload` + `stringify`）另记，不与前者混算。
- 「626 / 459 / 73 %」来自 2026-12-12 的**一次**统计（同一会话 21258 事件）；不是多会话平均。
- 回包体积随条目内容变化，不同会话不可直接对比绝对值；只对比**同一会话改前/改后**。
- 宿主侧真实 UI 效果（面板刷新频率）未在本记录测量：宿主 profile 是 junction 指向主检出，
  工作树改动默认不生效，需合并后重载才能真机观察。
