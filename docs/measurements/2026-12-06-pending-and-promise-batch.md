# 2026-12-06 待答作废不落账 · 两本分开记 · 刷新先闪旧问题 · 来源标签空标签（这一批改动的实测留档）

## 日期

2026-12-06（Asia/Shanghai）

## 版本

- 插件：`dsh-goal-contract` **0.3.0**（`package.json` 原文 `"version": "0.3.0"`）—— **尚未发布**（npm 上最新仍是 0.2.11）。
- 源码 commit：`git rev-parse --short HEAD` = **ccb0552**（完整 `ccb05521f3a3f763ca0da46bdad16e6e1ed1226c`，提交时间 `2026-12-06 08:20:44 +0800`，提交说明「修复：不再往会话日志写自定义事件（会把会话写坏）」）。
- 本批改动**尚未提交**：`src/` `test/` `dist/` `locale/` `docs/` 等在工作树里已改未提交（`git status --porcelain` 里 24 条 ` M` + 一批 `??`）。
- 被测的是**工作树当前状态**，不是某个 tag、不是 npm 版本。

## 环境

| 项 | 值 |
|---|---|
| 宿主类型 | **Windows 桌面版 DSH**（`C:\Users\Administrator\.dsh`，profile `desktop`） |
| OS | Windows **10.0.19045**（`process.platform=win32`，`process.arch=x64`） |
| Node | **v24.22.1** |
| 插件加载方式 | **`link:` 软链**：`C:\Users\Administrator\.dsh\profiles\desktop\node_modules\dsh-goal-contract` → `C:\Users\Administrator\Documents\deepseek-harness\default-workspace\plugins\dsh-goal-contract`（`ls -la` 读到的是符号链接，不是副本） |
| 仓库根（跑命令的目录） | `C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract` |
| 命令通道 | `ops_bash`（Windows 上的 MSYS Bash） |
| 插件存储目录 | `C:\Users\Administrator\.dsh\storages\dsh-goal-contract\`（待答结算记录落在这里） |

第 1~5 项读数跑在**上表这个 Windows 桌面侧环境**（Node v24.22.1）；第 6 项托管 web 真机读数跑在 **WSL 托管 web 实例**上（环境见被引用的那份记录 `docs/measurements/2026-12-06-promise-capture-realmachine.md`），两边不互相担保。

## 测什么

六组判据，逐条写清**预期什么、怎么算对**：

### 组 1 · 整仓全量测试（本次改动没有把任何一条用例跑红）

- **预期**：在插件仓根目录跑 `node --test test/`，**整仓**一条不漏地跑完，失败数为 0。
- **怎么算对**：命令输出里 `tests` / `pass` / `fail` / `cancelled` / `skipped` / `todo` 六个计数都读到，且 `fail 0`、进程退出码 0。
- **附带判据**：**垫片自检**（`test/index.js` 里的 `★★★ 垫片自检：目录里每份 *.test.mjs 都必须被本文件引用`）必须通过 —— 它保证目录里每一份 `*.test.mjs` 都被验收命令引用到，不会出现「新用例根本没进验收命令」的假绿灯。

### 组 2 · 「作废不落账」（task-125）

- **预期**：用户作废一个待答问题（`goal_ask` 的 `voidCallIds`）时，**只写一条「已作废」的结算记录**；那条记录**不落进账本**（不变成欠账），也**不再出现在「还等着答」的那一堆里**。
- **怎么算对**：`test/goal-ask-void-settle.test.mjs` 全绿；**变异自检**把「作废写结算记录」这段去掉 ⇒ 对应断言必须变红（证明这条用例不是摆设），恢复后全绿。
- **附带判据**：真实残留清理 —— 宿主存储里那份 `pending-settle.json` 的历史残留条目，必须被补写成作废状态，**按真实读路径读出来「还等着答」那堆为空**。

### 组 3 · 「两本分开记」（task-126）

- **预期**：用户说过的承诺记进**用户那一本**；助手自己说的话**不许**被当成用户的承诺记进另一本。语料里新加一类「谁说的」之后，**原来 96 句语料的三个读数不许变**。
- **怎么算对**：`test/promise-two-books.test.mjs` 全绿；`test/promise-eval-corpus.test.mjs` 全绿；原 96 句的三个读数仍是 **正例召回 40/40、负例误报 0/40、待确认命中 16/16**；**三次变异自检**分别让对应断言变红。

### 组 4 · 「刷新先闪旧问题」（task-127）

- **预期**：面板刷新时**不先闪旧问题** —— 刷新拿到的是当次的来源，不是上一轮快照里过期的来源。
- **怎么算对**：`test/panel-pending-source.test.mjs` 全绿；**变异 A**（改回「优先用快照」）⇒ 3 条红；**变异 B**（去掉子调用分支的作废处理）⇒ 2 条红；恢复后全绿。

### 组 5 · 来源标签空标签缺口（task-132）

- **预期**：来源标签该出现的地方不许出现**空标签**；所有 `import src/client.js` 的测试文件都得绿。
- **怎么算对**：`test/queue-source-label.test.mjs` 全绿；**变异 A / 变异 B** 各让对应断言变红；全部 `import src/client.js` 的 **47 个**测试文件一起跑，`fail 0`。

### 组 6 · 托管 web 真机验证（承诺自动记账）

- **预期**：7 条判据（宿主加载本仓源码 / 规则层真机生效 / 集体承诺 `（共享）` / 不该记的不记 / 每回合短唤起不刷屏 / 设置页文案排版 / 提问入口按钮仍在）**每条给「过 / 不过」**。
- **怎么算对**：托管 web 实例上真跑一遍，逐条给读数；不过的要写清差在哪。
- **本次特别要分清**：这 7 条的读数是**改前**跑的；本批按用户拍板的「两本分开记」改掉之后，**真机验证还没有重跑** ⇒ 记录里必须写「改前读数」与「改后待重跑」，不许把改前读数写成改后。
- **改后读数（2026-12-06 12:41–12:51 已重跑）**：见 **`docs/measurements/2026-12-06-pending-and-promise-batch-after.md`**（7 条主判据 + 本批新改的 2 条，逐条「过 / 不过」+ 原文读数 + 与改前逐条对照表 + 宿主加载证据）。上面那段**改前读数一个字没改**。

## 怎么跑的

全部命令在**插件仓根目录** `C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract` 下执行，命令通道 `ops_bash`（MSYS Bash）。

```bash
# 组 1 · 整仓全量（两个环节：主代理跑的正式留档值 + 留档时复跑的复核值）
node --test test/

# 组 2 · 作废不落账
node --test test/goal-ask-void-settle.test.mjs

# 组 3 · 两本分开记
node --test test/promise-two-books.test.mjs
node --test test/promise-eval-corpus.test.mjs

# 组 4 · 刷新先闪旧问题
node --test test/panel-pending-source.test.mjs

# 组 5 · 来源标签空标签缺口
node --test test/queue-source-label.test.mjs
# 全部 import src/client.js 的测试文件一起跑（47 个文件）
node --test $(grep -l "src/client.js" test/*.test.mjs)

# 组 2 附带判据 · 真实残留清理（读宿主存储，只读）
cd /c/Users/Administrator/.dsh/storages/dsh-goal-contract
cat pending-settle.json.bak-20261206T031818Z
cat pending-settle.json

# 组 6 · 托管 web 真机验证：命令与脚本见
#   docs/measurements/2026-12-06-promise-capture-realmachine.md 的「怎么跑的」一节
#   （脚本在 .work/realmachine/，未入库）
```

**变异自检怎么跑**（组 2/3/4/5 各自的那几条）：临时把被测实现改坏（例：把「作废写结算记录」那段去掉、把「优先用快照」改回来），跑对应的 `node --test <文件>`，看**对应的断言有没有变红**，然后把实现改回去再跑一遍确认恢复全绿。**变异自检必须临时改 `src/**`，所以它不在这份留档的执行范围内** —— 那几条读数是各任务单当时跑出来的，这里如实引用，不假装本记录自己又跑了一遍。

## 原始读数

### A 组 1 · 整仓全量测试（**本批的正式留档值**，主代理 task-133 给出，照抄）

```
tests 2370 / pass 2370 / fail 0 / cancelled 0 / skipped 0 / todo 0
duration_ms 38992.9753
退出码 0
```

- 垫片自检那条也在里面通过（目录里每份 `*.test.mjs` 都被引用）。
- 命令：`node --test test/`，在插件仓根目录。

### A 组 2 · 「作废不落账」（task-125）

- 新增 `test/goal-ask-void-settle.test.mjs` **7 例全绿**。
- 变异自检把「作废写结算记录」去掉 → **3 条红**，恢复后全绿。
- 残留清理：备份 `pending-settle.json.bak-20261206T031818Z`，**4 条补写成作废**，真实读路径验证「还等着答」那堆为空。

### A 组 3 · 「两本分开记」（task-126）

- 新增 `test/promise-two-books.test.mjs` **11 例全绿**。
- 语料新增「谁说的」一类后 `test/promise-eval-corpus.test.mjs` **14 例全绿**，且原 96 句三个读数**未变**：**正例召回 40/40、负例误报 0/40、待确认命中 16/16**。
- **三次变异自检**分别让对应断言变红。

### A 组 4 · 「刷新先闪旧问题」（task-127）

- 新增 `test/panel-pending-source.test.mjs` **8 例全绿**。
- 变异 A（改回「优先用快照」）→ **3 条红**；变异 B（去掉子调用分支的作废处理）→ **2 条红**；恢复后全绿。

### A 组 5 · 来源标签空标签缺口（task-132）

- 新增 `test/queue-source-label.test.mjs` **5 例全绿**。
- 变异 A / 变异 B 各让对应断言变红。
- 全部 `import src/client.js` 的 **47 个**测试文件：**`tests 826 / pass 826 / fail 0`**。

### A 组 6 · 托管 web 真机验证（**改前读数**，详见 `docs/measurements/2026-12-06-promise-capture-realmachine.md`）

- **7 条判据 4 过 3 不过。**
- 那 3 条不过的根因就是「规则层把助手自己的话当成用户的承诺」。
- **本批已按用户拍板的「两本分开记」改掉，但改后还没有重跑真机验证** ⇒ 见下面「结论」一节的「改后待重跑」。

### B 组 · 留档时的**独立复跑复核**（留档代理自己跑的，跟上面 A 组是**不同的运行**）

留档时在同一台机器、同一份工作树上重跑了两遍，用途是核对 A 组读数没记错。**这是另外的运行，`duration_ms` 本来就会不同 —— 所以 A 组的 `38992.9753` 一个字都没改，B 组另列。**

```
# node --test test/            （整仓）—— 留档时复跑第 1 次
✔ ★★★ 垫片自检：目录里每份 *.test.mjs 都必须被本文件引用 (0.1131ms)
tests 2370
pass 2370
fail 0
cancelled 0
skipped 0
todo 0
duration_ms 39312.4257
退出码 0

# node --test test/            （整仓）—— 留档时复跑第 2 次
✔ ★★★ 垫片自检：目录里每份 *.test.mjs 都必须被本文件引用 (0.123ms)
tests 2370
pass 2370
fail 0
cancelled 0
skipped 0
todo 0
duration_ms 39720.9433
退出码 0

# node --test test/goal-ask-void-settle.test.mjs
tests 7 / pass 7 / fail 0 / cancelled 0 / skipped 0 / todo 0
duration_ms 189.3604

# node --test test/promise-two-books.test.mjs
tests 11 / pass 11 / fail 0 / cancelled 0 / skipped 0 / todo 0
duration_ms 318.7062

# node --test test/promise-eval-corpus.test.mjs
tests 14 / pass 14 / fail 0 / cancelled 0 / skipped 0 / todo 0
duration_ms 104.6102

# node --test test/panel-pending-source.test.mjs
tests 8 / pass 8 / fail 0 / cancelled 0 / skipped 0 / todo 0
duration_ms 191.8016

# node --test test/queue-source-label.test.mjs
tests 5 / pass 5 / fail 0 / cancelled 0 / skipped 0 / todo 0
duration_ms 78.9816

# node --test $(grep -l "src/client.js" test/*.test.mjs)
# grep -l "src/client.js" test/*.test.mjs | wc -l  =>  47
tests 826 / pass 826 / fail 0 / cancelled 0 / skipped 0 / todo 0
duration_ms 6187.6918
```

**B 组的结论**：六个用例文件的条数（7 / 11 / 14 / 8 / 5）、整仓 2370/0、47 个文件的 826/0 —— **与 A 组逐个数字一致**。

### B 组 2 附带判据 · 真实残留清理（读宿主存储的原文）

备份文件（改写前）：

```json
{
  "session-1df31e27-d69b-4bdf-80c2-b99def972699": {
    "call_function_341hw6zlotfm_1": { "status": "answered", "answer": "既然是纯代码的，那就可以了，保持现状", "at": 1796523184521 },
    "call_function_u6jqg7h9gcmt_1": { "status": "answered", "answer": "既然是纯代码的，那就可以了，保持现状", "at": 1796523184522 }
  }
}
```

当前文件（清理后）：

```json
{
  "session-1df31e27-d69b-4bdf-80c2-b99def972699": {
    "call_function_341hw6zlotfm_1": { "status": "answered", "answer": "既然是纯代码的，那就可以了，保持现状", "at": 1796523184521 },
    "call_function_u6jqg7h9gcmt_1": { "status": "answered", "answer": "既然是纯代码的，那就可以了，保持现状", "at": 1796523184522 },
    "call_function_drjuvj7q00fo_1": { "status": "voided", "answer": null, "at": 1796527098135 },
    "call_function_tad5y91gp2mp_2": { "status": "voided", "answer": null, "at": 1796527098135 },
    "call_function_ur1ugtjvsluc_1": { "status": "voided", "answer": null, "at": 1796527098135 },
    "call_function_ewh6ik41xddt_1": { "status": "voided", "answer": null, "at": 1796527098135 }
  }
}
```

- 备份文件 `pending-settle.json.bak-20261206T031818Z` **确实存在**（`C:\Users\Administrator\.dsh\storages\dsh-goal-contract\` 下）。
- 备份里有 **2 条** `answered`；当前文件里 **4 条** `status: "voided"`（`call_function_drjuvj7q00fo_1` / `call_function_tad5y91gp2mp_2` / `call_function_ur1ugtjvsluc_1` / `call_function_ewh6ik41xddt_1`，`at` 都是 `1796527098135`）。
- 当前文件里**没有任何一条 `status` 是「还等着答」**（没有 `pending` 条目）⇒ 「还等着答」那堆**为空**，与读数一致。

## 结论

| # | 组 | 结论 | 一句话依据（读数） |
|---|---|---|---|
| 1 | 整仓全量测试 | **过** | `tests 2370 / pass 2370 / fail 0 / cancelled 0 / skipped 0 / todo 0`，`duration_ms 38992.9753`，退出码 0；垫片自检通过。留档时复跑复核：`2370 / pass 2370 / fail 0`，`duration_ms 39312.4257`，退出码 0。 |
| 2 | 作废不落账（task-125） | **过** | 新增 `test/goal-ask-void-settle.test.mjs` 7 例全绿（复跑复核 `tests 7 / pass 7 / fail 0`）；变异自检去掉「作废写结算记录」→ 3 条红，恢复后全绿；残留清理有据：备份 `pending-settle.json.bak-20261206T031818Z` 存在，当前文件里 4 条 `status: "voided"`，无「还等着答」条目。 |
| 3 | 两本分开记（task-126） | **过** | 新增 `test/promise-two-books.test.mjs` 11 例全绿（复跑复核 `tests 11 / pass 11 / fail 0`）；`test/promise-eval-corpus.test.mjs` 14 例全绿（复跑复核 `tests 14 / pass 14 / fail 0`）；原 96 句三个读数**未变**：正例召回 **40/40**、负例误报 **0/40**、待确认命中 **16/16**；三次变异自检分别让对应断言变红。 |
| 4 | 刷新先闪旧问题（task-127） | **过** | 新增 `test/panel-pending-source.test.mjs` 8 例全绿（复跑复核 `tests 8 / pass 8 / fail 0`）；变异 A → 3 条红，变异 B → 2 条红，恢复后全绿。 |
| 5 | 来源标签空标签缺口（task-132） | **过** | 新增 `test/queue-source-label.test.mjs` 5 例全绿（复跑复核 `tests 5 / pass 5 / fail 0`）；变异 A/B 各让对应断言变红；47 个 `import src/client.js` 的测试文件 `tests 826 / pass 826 / fail 0`（复跑复核同样 826/826/0，`grep -l` 数出 47 个文件）。 |
| 6 | 托管 web 真机验证 | **改前：4 过 3 不过；改后：待重跑** | **改前读数**（11:02–11:10 那一次）：7 条判据里 **1、5、6、7 过，2、3、4 不过**；3 条不过指向同一个根因 —— 规则层把**助手自己的话**当成用户的承诺（留痕里被记下的 `evidence` 全是助手的英文）。**本批已按用户拍板的「两本分开记」把根因改掉，但改后真机验证还没有重跑 ⇒ 改后读数＝「待重跑」，不是「已通过」。** **（2026-12-06 12:41–12:51 已重跑：改后 7 条主判据仍是 4 过 3 不过、额外 2 条都过；逐条「过 / 不过」+ 原文读数见 `docs/measurements/2026-12-06-pending-and-promise-batch-after.md`。）** |

**组 6 的两段读数要分清（不许混写）**：

| | 读数 | 状态 |
|---|---|---|
| **改前** | 7 条判据 **4 过 3 不过**（不过的是 2、3、4） | 已实测，有据 |
| | **改后** | **已重跑（2026-12-06 12:41–12:51）：7 条主判据 4 过 3 不过，额外 2 条都过** | **读数见 `docs/measurements/2026-12-06-pending-and-promise-batch-after.md`；不许只写「已通过」而不给读数** |

**改后要重跑什么**（改完代码后必须再跑一遍托管 web 真机验证，把新读数补进 `docs/measurements/2026-12-06-promise-capture-realmachine.md` 或本记录的后续条目）：

1. 判据 2 —— 规则层抓到的候选句**只来自用户的话**；面板上「机器从你的话里抓到的承诺」这个来源标签**真的渲染出来**；`（无期限）` 计数不再为 0。
2. 判据 3 —— 集体承诺入账且带 `（共享）`；不再被 `G6` 判重挡掉。
3. 判据 4 —— 「不该记的不记」：用户说「这个按钮是灰色的」**不新增**任何承诺欠账。

**这次重跑的结果（2026-12-06 12:41–12:51，逐条对应上面三条）**：

1. 判据 2 —— **部分达成**：面板每一行都渲染出非空来源标签了，但用户那句**仍拿不到**「机器从你的话里抓到的承诺」这个标签、`（无期限）` 计数**仍是 0**（规则层用户本册这一轮零新增）。
2. 判据 3 —— **部分达成**：集体承诺**入账了**、不再被 G6 判重挡掉，但 `（共享）` 标记**仍是 0**。
3. 判据 4 —— **未达成**：该回合**仍新增 1 条**承诺欠账，内容是助手自己的英文；不过它已经改记到**助手那一本**（标签「机器从助手的话里抓到的承诺」），**不再冒充「你的承诺」**。

逐条原文读数、与改前的对照表见 `docs/measurements/2026-12-06-pending-and-promise-batch-after.md`。

**改后真机验证未重跑之前，本批在真机层面的结论只能是「根因已改、改后待验」，不能写成「真机通过」。**

**（2026-12-06 12:41–12:51 已重跑：改后结论不是「真机通过」，而是「根因已改、判据 2/3 仍不过、但不过的根因已换成另一个（规则层用户本册零新增）」；读数见 `docs/measurements/2026-12-06-pending-and-promise-batch-after.md`。）**

## 证据文件

### 已入库 `docs/measurements/`

| 文件 | 对应内容 |
|---|---|
| `docs/measurements/2026-12-06-pending-and-promise-batch.md` | **本文件**（组 1~6 的读数留档） |
| `docs/measurements/2026-12-06-promise-capture-realmachine.md` | 组 6 的**改前**真机读数原文（7 条判据逐条、截图、脚本、宿主侧产物路径） |
| `docs/measurements/2026-12-06-promise-capture-eval.md` | 组 3 里「原 96 句语料」的三个读数出处（正例召回 40/40、负例误报 0/40、待确认命中 16/16） |

### 组 6 的截图（已入库 `docs/measurements/`）

| 文件 | 对应判据 |
|---|---|
| `docs/measurements/2026-12-06-promise-capture-panel.png` | 判据 2/3/4 —— 「目标追踪」页签的「未完结事项」列表 |
| `docs/measurements/2026-12-06-promise-capture-negative-case.png` | 判据 4 —— 发完「这个按钮是灰色的」之后的同一面板 |
| `docs/measurements/2026-12-06-promise-capture-settings.png` | 判据 6 —— 设置卡里改过的那句说明 |
| `docs/measurements/2026-12-06-promise-capture-pending.png` | 判据 7 —— 提问浮窗展开态 |

### 未入库（宿主侧 / 本机侧）

- 宿主存储残留清理的原文：`C:\Users\Administrator\.dsh\storages\dsh-goal-contract\pending-settle.json` 与 `pending-settle.json.bak-20261206T031818Z`（**未入库**；内容原文已抄在「原始读数 · B 组 2 附带判据」一节）。
- 组 6 的托管实例脚本（`start-instance.sh` / `check-ledger.sh` / `check-session-log.sh` / `ego/round-*.mjs` 等）在 `.work/realmachine/`，**未入库**。
- 组 6 的宿主侧产物（WSL 上的账本 / 捕获留痕 / 会话日志）路径见 `2026-12-06-promise-capture-realmachine.md` 的「证据文件」一节，**未入库**。

### 新增 / 改动的用例文件（供复核，本记录不改动它们）

`test/goal-ask-void-settle.test.mjs`、`test/promise-two-books.test.mjs`、`test/promise-eval-corpus.test.mjs`、`test/panel-pending-source.test.mjs`、`test/queue-source-label.test.mjs`。

## 限制

1. **组 2/3/4/5 的「变异自检」读数（几条红）本记录没有自己重跑** —— 变异自检必须临时改坏 `src/**`，而这份留档的写区只有 `docs/measurements/`（纪律：绝对不许改 `src/**`、`test/**`）。那几条读数如实引用各任务单（task-125 / 126 / 127 / 132）当时跑出来的结果，**没有假装本记录又跑了一遍**。
2. **组 6 的「改后待重跑」不是通过** —— 只测过改前。改后真机验证跑完之前，任何对外说明都**不许**把这 7 条判据写成「改后已通过」。
3. **A 组和 B 组是不同的运行**（A 组 1 次 + B 组 2 次，共 3 次）—— 条数逐个一致，但 `duration_ms` 不同（A 组 `38992.9753`；B 组两次 `39312.4257` / `39720.9433`）。**对外引用请用 A 组**；B 组只是复核，不许拿它替换 A 组。
4. **只测了 Windows 桌面侧的 Node（命令行自动化读数）** —— 组 1~5 是**命令行自动化读数**，不是真机界面读数。组 6 那份才是托管 web 的真机读数，且是**改前**的。
5. **组 5 的「47 个文件」是按 `grep -l "src/client.js" test/*.test.mjs` 数出来的** —— 只覆盖 `import src/client.js` 这一类；不 import 的用例文件不在这个 826 里（它们在整仓 2370 里）。
6. **组 3 的「原 96 句未变」是在 `test/promise-eval-corpus.test.mjs` 这条用例里断言的** —— 96 句是**手写中文语料**（正例 40 / 负例 40 / 待确认 16），不是公开标注集；样本量小，不能当通用指标。
7. **本批改动尚未提交** —— 本记录测的是 commit `ccb0552` 之后的**工作树状态**（含未提交改动）。提交后代码若再变，这份记录里的读数就对应不上那时的工作树了。
8. **本记录只新增了 `docs/measurements/` 下一个文件** —— 没有改 `src/**`、`test/**`、`dist/**`、README、CHANGELOG、`package.json`，没有 `git add/commit/push`。
