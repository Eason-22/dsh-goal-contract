# 目标提醒 B+C 收口 —— 独立全量回归与范围核对（2026-12-26）

| 字段 | 内容 |
| --- | --- |
| 日期 | 2026-12-26 |
| 版本 | 插件 `dsh-goal-contract` 0.5.8（`package.json` version = `0.5.8`，本轮未改版本） |
| 源码 commit | 被测提交 `99607de`（分支 `dsh-093a788e-c150`，HEAD）；对照基线 `6354de0` |
| 环境 | Windows 桌面主机；Node v24.22.1；一次性隔离副本（`git clone --no-hardlinks`，含 `.git`）；经仓内共享沙箱启动器 `test/support/dsh-test-sandbox/bin/dsh-sandbox.mjs` 跑测试 |
| 测试细节 | 全量入口 `test/index.js`（仓内约定入口，聚合全部 `*.test.mjs`）；另跑基线 `6354de0` 全量做对照 |
| 怎么跑的 | 见下方「命令原文」；**绝不在活工作树跑全量**，两次全量都跑在 `~/.dsh-scratch/` 下的一次性隔离副本里 |
| 原始读数 | HEAD 全量：`tests 3525 / pass 3523 / fail 0 / skipped 2 / todo 0 / cancelled 0`，`duration_ms 110689.2824`，退出码 `0`；基线全量：`tests 3521 / pass 3519 / fail 0 / skipped 2 / todo 0`，`duration_ms 110388.09`，退出码 `0` |

## 1. 命令原文（可重跑）

### 1.1 HEAD 全量（隔离副本）

```
# 隔离副本（不复用旧副本、不删除任何目录）
git clone --no-hardlinks --branch dsh-093a788e-c150 <工作树> ~/.dsh-scratch/work/goal-reminder-bc/t3-verify-20261226-1945/repo

# 全量回归（在隔离副本目录内）
node test\support\dsh-test-sandbox\bin\dsh-sandbox.mjs run --owner verifier-1 --task t3 -- node --test test/index.js
```

沙箱启动器回执（run-summary，权威退出码）：

```
{"tool":"dsh-test-sandbox","event":"run-summary","root":"C:\\Users\\Administrator\\.dsh-scratch\\work\\t3\\20261226T114321Z-5366c585","kind":"work","owner":"verifier-1","task":"t3","runId":"20261226T114321Z-5366c585","isolateHome":false,"exitCode":0,"signal":null,"cleanup":{"ok":true,"errors":[]}}
```

### 1.2 基线全量（同一入口，仅换 commit）

```
git clone --no-hardlinks <工作树> ~/.dsh-scratch/work/goal-reminder-bc/t3-verify-20261226-1945/baseline-git
git -C ~/.dsh-scratch/work/goal-reminder-bc/t3-verify-20261226-1945/baseline-git switch --detach 6354de0
node test\support\dsh-test-sandbox\bin\dsh-sandbox.mjs run --owner verifier-1 --task t3-baseline -- node --test test/index.js
```

run-summary：`exitCode: 0`，`cleanup.ok: true`。

## 2. 全量读数（逐条）

| 指标 | HEAD `99607de` | 基线 `6354de0` | 差 |
| --- | --- | --- | --- |
| tests | 3525 | 3521 | +4 |
| pass | 3523 | 3519 | +4 |
| fail | 0 | 0 | 0 |
| skipped | 2 | 2 | 0 |
| todo | 0 | 0 | 0 |
| cancelled | 0 | 0 | 0 |
| duration_ms | 110689.2824 | 110388.09 | +301.19 |
| 退出码 | 0 | 0 | — |

- **失败逐条：无。** HEAD 日志里没有任何 `✖` / `not ok` / `failing` 行；`fail 0`。
- 本轮新增 4 条用例，与本轮收口方向一致（t2 列表行修复新增的正反例、t8 守卫小修新增的反证），净增后仍 `fail 0`。
- 读数与其它团队成员的独立读数一致（t9 在 `99607de` 的隔离副本读到 `tests 3525 / pass 3523 / fail 0 / skipped 2`），互为交叉验证。

## 3. 失败归属与测试真实性（不把跳过当通过）

本轮 **没有失败**，因此不存在「旧断言未更新 / 真实现缺陷 / 环境或并发」三类归属需要分辨。两条 `skipped` 逐条列明，且**不计入通过数**：

| # | 跳过用例 | 原因（原文） | 归属 | 是否本轮引入 |
| --- | --- | --- | --- | --- |
| 1 | P2 中文调研样本离线回测（临时文件可用时）：32/32 正例命中、0/140 负例误报 | 临时调研样本不可用；核心中文句式与反例已由 P2 永久 fixture 固定 | **环境**：临时调研样本不在机器上；用例自带说明，核心断言由永久 fixture 覆盖 | 否 —— 基线 `6354de0` 同样跳过这一条 |
| 2 | 真实 Cordis 里能挂载本插件 | 本机找不到 `@deepseek-ai/cordis`，跳过真实挂载 | **环境**：本机未安装 Cordis 依赖 | 否 —— 基线 `6354de0` 同样跳过这一条 |

- 两条跳过的**名称、原因与基线逐字相同**，说明既不是本轮改动引入，也不是断言陈旧。
- 没有 `todo`、没有 `cancelled`；没有「旧断言未更新」的痕迹（HEAD 与基线都 `fail 0`）。
- 没有并发/竞态型失败（`ledger-concurrent` 等并发用例全绿）。
- 跳过条数在两次全量中完全一致 ⇒ 覆盖率没有被本轮悄悄收窄。

## 4. 改动范围核对（相对恢复基线 `6354de0`）

`git diff --stat 6354de0..99607de`：

```
 README.en.md                              |  12 +-
 README.md                                 |  12 +-
 docs/requirements-reminder-bc-20261226.md |  50 +++--
 src/tools.js                              | 143 ++++++++++---
 test/mechanism-guards.test.mjs            | 118 ++++-------
 test/milestone-reminder.test.mjs          |   6 +-
 test/task-readiness-tools.test.mjs        | 335 +++++++++++++++++++++++++++---
 test/universality.test.mjs                | 105 +++++++++-
 8 files changed, 614 insertions(+), 167 deletions(-)
```

逐文件归属核对：

| 文件 | 归属 | 是否属于本轮收口范围 |
| --- | --- | --- |
| `src/tools.js` | t2/t21：父节点 ready 行取 canonical `nextStep`、每行 ≤300 码点 | 是（实现） |
| `test/task-readiness-tools.test.mjs` | t2/t21 对应正反例 | 是（测试） |
| `test/universality.test.mjs` | t8：豁免证据行号对齐 + 原文含登记词校验 | 是（测试） |
| `test/mechanism-guards.test.mjs` | t8：已删机制名注释补「保留原因」 | 是（测试） |
| `test/milestone-reminder.test.mjs` | t1/t2 口径同步 | 是（测试） |
| `docs/requirements-reminder-bc-20261226.md` | t7：列表行模板对齐实现、列表标签 vs 就绪提醒正文唯一裁决 | 是（文档） |
| `README.md` / `README.en.md` | t7：中英 README 同步 | 是（文档） |
| `docs/measurements/task-reminder-bc-fullsuite-20261226.md` | **本报告**（t3） | 是（测量报告） |

- **没有越界文件**：没有出现 `src/` 之外的实现改动、没有改 `package.json`（版本仍 `0.5.8`）、没有改 `cordis.patch.yml`、没有改 `dist/`。
- **没有临时物**：活工作树 `git status --short --ignored` 为空；工作树内无 `data/` 目录、无 `.log`/`.tmp`/`.tar` 残留；隔离副本与日志全部留在 `~/.dsh-scratch/work/goal-reminder-bc/t3-verify-20261226-1945/`。
- **主检出无泄漏**：主检出 `plugins/dsh-goal-contract`（master `ba0c9df`）里 `src/tools.js` 不含本轮的 `parentNodeReadyNextStep` / `节点绑定已通过` 标记，`docs/requirements-reminder-bc-20261226.md` 与本报告文件都不在主检出；主检出的改动状态与本轮无关，是本轮开始前就存在的 0.5.8 wip 快照（`98c984b`）状态。
- **分支未推送**：本轮提交只在本地分支 `dsh-093a788e-c150` 上，未 push、未改版本号、未动 `.agent-teams/`。

## 5. 文档 / 一致性守卫读数

全量 `test/index.js` 已包含仓内文档与一致性守卫（`docs-exempt`、`measurements-claims`、`line-endings`、`universality`、`mechanism-guards` 等），HEAD 全量 `fail 0` ⇒ 守卫全绿。

本报告写入后，另在**含本报告的新隔离副本**里定向复跑文档守卫子集，读数见下节（命令与读数一并记录）：

```
node test\support\dsh-test-sandbox\bin\dsh-sandbox.mjs run --owner verifier-1 --task t3-docguard -- node --test test/docs-exempt.test.mjs test/measurements-claims.test.mjs test/line-endings.test.mjs test/universality.test.mjs test/mechanism-guards.test.mjs
```

读数（在**含本报告**的隔离副本 `~/.dsh-scratch/work/goal-reminder-bc/t3-verify-20261226-1945/docguard` 里跑，副本由 `99607de` clone 后把本报告文件复制进去，未改任何其它文件）：

```
ℹ tests 41
ℹ pass 41
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 3930.9415
run-summary: exitCode 0, cleanup.ok true
```

⇒ 本报告落盘后文档/一致性守卫仍全绿（41 条 / 41 通过 / 0 失败 / 0 跳过）。

## 6. 结论

- **Verdict：通过。** 隔离副本独立全量 `tests 3525 / pass 3523 / fail 0 / skipped 2 / todo 0 / cancelled 0`，退出码 `0`；基线对照 `tests 3521 / pass 3519 / fail 0 / skipped 2`，本轮净增 4 条用例且零失败。
- 两条跳过是**环境性**且基线同款，不当作通过计入。
- 改动范围相对 `6354de0` 只含本轮收口文件 + 本测量报告；版本仍 `0.5.8`；无临时物、无主检出泄漏。
- 无阻断性发现。已知非阻断项（由上游复审登记、本任务不改代码）：`src/task-readiness.js` 就绪提醒正文里父节点行仍带完整「已达标·待确认」标记，与列表行口径分属两处用途；需求文档自身 §4.5 与 §4.4/§5.1.5 的措辞已在 t7 对齐并注明裁决。
