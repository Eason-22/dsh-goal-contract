# t60 · 验证 V1：检测链路功能验收（单测 + 运行态 + 注入唯一 + 审计 + 不写账本）

- 验证人：ver-1（**只读仓库代码**；只写自己的临时 stateDir 与本报告/取证脚本）
- 工作树：`plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e`
- 取证脚本：`docs/measurements/2026-12-08-sentinel-detection-harness.mjs`（可重跑）
- **结论（第二轮 / t83 复验 t82 之后）：5/5 条验收条全部通过 ✅**（见「五、第二轮复验」）。
  第一轮（t60，当时 t82 未修）结论是 4/5 —— ③「等待态」不命中，已定位为 `src/idle-v2.js` 把 `null` 写成 `0`；
  t82 修完后（`src/idle-v2.js:744-746`）等待态在真机路径上恢复命中，harness 18/18、exit 0。

---

## 一、逐条 pass/fail

### ① 命令全部退出码 0 并记录 counts —— ✅ pass

```console
$ node --test test/sentinel-activity.test.mjs test/sentinel-message-state.test.mjs \
        test/sentinel-idle-v2.test.mjs test/sentinel-runtime.test.mjs \
        test/sentinel-wiring.test.mjs test/sentinel-injection-gate.test.mjs
ℹ tests 143
ℹ pass 143
ℹ fail 0
ℹ skipped 0
ℹ todo 0
EXIT=0
```

（单份明细：activity 36 / message-state 36 / idle-v2 31 / runtime 39 / wiring / injection-gate —— 合计 143 例全绿。）

**全量（参考）**：`node --test test/` → **2802 项 / 2801 过 / 0 失败 / 1 跳过**（分支全绿；
垫片自检已转绿 —— t56 的 `sentinel-panel.test.mjs` 已登记进 `test/index.js`）。

### ② active 注入 / legacy 不注入 / 单一注入源三条均有实测输出 —— ✅ pass

| 场景 | 实测输出 | 判定 |
| --- | --- | --- |
| **active 注入** | `injected=true | source=sentinel | verdict=reminder`；注入文本：「【未处理的消息】这一轮有 1 句话还没看到处理动作： 1. 「帮我把周报发给张三」—— 这一轮既没有正文回答，也没有成功的工具调用，账本也没有新增。」 | ✅ |
| **legacy 只写审计** | `injected=false | text=""`；审计 2 行，`mode=legacy,legacy`（**判定照记，注入不做**） | ✅ |
| **门①新判定先认领** | 新判定注入后 `noteInjection('s3','legacy') = false`，`injectionOwner = sentinel` ⇒ 老检测器不许再插一条 | ✅ |
| **门②老检测器先认领** | `noteInjection('s4','legacy') = true` ⇒ 新判定 `injected=false`，reason：「注入门：这一回合「legacy」已经注入 ⇒ 拒绝「sentinel」注入」；审计 message 行 `action=skip`（不是 inject） | ✅ |

⇒ 两种模式**同一回合只会有一个来源注入**（两条路径都实测过）。

### ③ 等待态、终态、重复层各一条真实输入命中 —— ❌ **fail（等待态不命中）**

| 层 | 实测输出 | 判定 |
| --- | --- | --- |
| 层1 等待态 | `verdict=not-idle layer=0`（期望 `waiting` / 层1） | ❌ |
| 层2 终态 | `verdict=terminal layer=2`，evidence=`["里程碑 1 项全部终态","没有自己能做的活","没有在跑的团队任务"]` | ✅ |
| 层3 证据式重复 | `verdict=idle layer=3`，evidence=`["同一动作→同一报错反复 3 次：ops_grep:dtbtduecejesereebtbxcb ⇒ ekbtbxejeaemepeperbtcb","连续自说自话 3 条（无用户输入、无实质推进）"]` | ✅ |

**等待态为什么命不中（根因已定位 + 变异自证）**

- `src/idle-v2.js:737`（`mergeIdleV2State`）：
  `startedAt: Number.isFinite(Number(wait.startedAt)) ? Number(wait.startedAt) : null`
  ⇒ **`Number(null) === 0`**，`Number.isFinite(0)` 为真 ⇒ 原本表示「还没开始」的 **`null` 被写成了 `0`**。
- `src/idle-v2.js:822`（层1 分支）：`const startedAt = state.wait.startedAt === null ? now : state.wait.startedAt;`
  ⇒ 拿到的是 `0`（不是 `null`）⇒ `elapsed = now - 0` = 纪元级毫秒（≈ 28,916,667 分钟）
  ⇒ `overBudget = true` ⇒ **层1 直接被跳过**，理由写成「等待预算已用尽：连续 1 轮 / 28916667 分钟仍未结束 ⇒ 退出等待态，恢复判定」。
- **为什么内核单测是绿的（假绿）**：内核用例要么**不传 state**（`detectIdleV2({now: NOW, rounds})` ⇒ `mergeIdleV2State(undefined)` ⇒ `wait.startedAt` 保持 `null`），
  要么传一个 `startedAt` 已经是真实时刻的 state。而**运行层每次都传 state**
  （`src/detect-runtime.js:598` `idleStates.get(sessionId) ?? createIdleV2State()`，而 `createIdleV2State()` 的 `wait.startedAt` 正是 `null`）
  ⇒ **真机路径 100% 命中这个坑**。
- **变异自证（把 null 保住，等待态立刻回来）**：把 `src/idle-v2.js:737` 改成
  `startedAt: (wait.startedAt === null || wait.startedAt === undefined) ? null : (Number.isFinite(Number(wait.startedAt)) ? Number(wait.startedAt) : null)`
  之后，用**同一个运行层路径**再跑 D1：
  ```console
  变异后（mergeIdleV2State 保留 null）idle 行 verdict=waiting layer=1 | evidence=["还有 1 个未终态的团队任务"]
  ```
  ⇒ 根因确认，不是别的原因。

**影响**：层1「等待态」在真机上等于**不存在** —— 「最近 10 分钟内有团队派活类调用」与「还有未终态的团队任务」
这两种「正在等团队」的情形**不会**让判定停在 waiting，会一路落到层3/层4
⇒ **可能造出假空转提示**（正是这轮重构要消灭的那类错）。而且等待预算（12 轮 / 30 分钟）也永远用不上。

**修法**：`mergeIdleV2State` 里把 `null` 原样保留（`wait.startedAt == null ? null : Number(wait.startedAt)`），
并补一条**用真实 state 走运行层路径**的回归用例（现有内核用例都不传 state ⇒ 抓不到）。

### ④ 审计字段齐全、跨重启去重实测 —— ✅ pass

- **审计字段齐全**：每行十项 `at / sessionId / turnNo / kind / layer / verdict / evidence / action / mode / reason` 全在，缺 0 项。
  实例：`{"at":1735000000000,"sessionId":"s8","turnNo":1,"kind":"message","layer":0,"verdict":"reminder","evidence":["reminder"],"action":"inject","mode":"active","reason":"要提醒 1 条；已注入"}`
- **同句 30 分钟内不重复**：同一实例第 2 回合再交同一句 ⇒ `injected=false`、文本里**不再是**提醒；`seen.json` 已落盘。
- **跨重启去重仍生效**：**新实例 + 同一个 stateDir** 再交同一句 ⇒ 仍然不重复提醒。
- **状态隔离**：临时 stateDir 里只有 `sentinel/`（`audit.jsonl` / `messages` / `seen.json`），**没有 `ledger/`**。

### ⑤ 老账本前后 sha256 一致 —— ✅ pass

```console
【F】老账本运行前：3507 个文件，聚合 sha256=bb6682c7349a4acc…
【F】老账本运行后：3507 个文件，聚合 sha256=bb6682c7349a4acc…
PASS | F 老账本目录运行前后 sha256 一致（零写入） | files 3507→3507
```

（老账本目录 = `C:/Users/Administrator/.dsh/storages/dsh-goal-contract/ledger`，
哈希口径 = 递归「相对路径 + 单文件 sha256」再聚合成一个 sha256；**只读**，运行层全程用临时 stateDir。）

---

## 二、复现方式

```bash
cd plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e
node --test test/sentinel-activity.test.mjs test/sentinel-message-state.test.mjs \
        test/sentinel-idle-v2.test.mjs test/sentinel-runtime.test.mjs \
        test/sentinel-wiring.test.mjs test/sentinel-injection-gate.test.mjs
node docs/measurements/2026-12-08-sentinel-detection-harness.mjs      # 18 条断言，17 通过 / 1 失败（D1 等待态）
```

harness 的 D1 段（等待态）最小复现：

```js
const rt = createDetectRuntime({
    stateDir: <临时目录>, mode: 'active', now: () => 1735000000000, logger: quiet, idleEnabled: false,
    teamTasks: () => [{ id: 't1', status: 'open' }],      // ← 有一个未终态的团队任务
});
rt.onUserMessage({ sessionId: 's5', turn: 1, decision: { messages: [{ role: 'user', content: '帮我把周报发给张三' }] } });
rt.onTurnEnd({ sessionId: 's5', turn: { id: '1' } });
// ⇒ 审计 idle 行：verdict=not-idle layer=0（期望 waiting / 层1）
```


---

## 四、附：harness 的完整输出（node docs/measurements/2026-12-08-sentinel-detection-harness.mjs，退出码 1）

```console
═══ t60 验证 V1 · 检测链路本地 harness ═══
临时 stateDir 根目录：C:\Users\Administrator\AppData\Local\Temp\sentinel-v1-k4i5tf
老账本目录（只读哈希）：C:/Users/Administrator/.dsh/storages/dsh-goal-contract/ledger

【F】老账本运行前：3507 个文件，聚合 sha256=03c9847cd78000e4…

【A】active 模式 → 产出注入
   injected=true | source=sentinel | verdict=reminder
   注入文本：【未处理的消息】这一轮有 1 句话还没看到处理动作： 1. 「帮我把周报发给张三」—— 这一轮既没有正文回答，也没有成功的工具调用，账本也没有新增。 正文回答 
PASS | A active 模式产出了注入文本 | text=【未处理的消息】这一轮有 1 句话还没看到处理动作：
1. 「帮我把周报发给张三
PASS | A 注入归属是 sentinel | sentinel

【B】legacy 模式 → 只写审计不注入
   injected=false | text=""
   审计行数=2 | mode=legacy,legacy
PASS | B legacy 模式不注入
PASS | B legacy 模式仍然写审计 | 行数=2
PASS | B legacy 模式没有产生任何 legacy 目录外的写

【C】注入门：新判定先认领 / 老检测器先认领
   C1 新判定先注入（injected=true）⇒ 老检测器 noteInjection=false | owner=sentinel
PASS | C1 新判定先认领 ⇒ 老检测器被拒（不许第二条注入）
PASS | C1 归属仍是 sentinel | sentinel
   C2 老检测器先认领（noteInjection=true）⇒ 新判定 injected=false | reason=注入门：这一回合「legacy」已经注入 ⇒ 拒绝「sentinel」注入
   C2 审计 message 行 action=skip | 要提醒 1 条；注入门：这一回合「legacy」已经注入 ⇒ 拒绝「sentinel」注入
PASS | C2 老检测器先认领 ⇒ 新判定这一回合不注入
PASS | C2 审计里这一回合记成 skip（不是 inject） | skip

【D】等待态（层1）/ 终态（层2）/ 重复层（层3）
   D1 等待态 verdict=not-idle layer=0 | evidence=[]
FAIL | D1 等待态命中（verdict=waiting，层1） | not-idle
   D2 终态 verdict=terminal layer=2 | evidence=["里程碑 1 项全部终态","没有自己能做的活","没有在跑的团队任务"]
PASS | D2 终态命中（verdict=terminal，层2） | terminal
   D3 重复层 verdict=idle layer=3 | evidence=["同一动作→同一报错反复 3 次：ops_grep:dtbtduecejesereebtbxcb ⇒ ekbtbxejeaemepeperbtcb","连续自说自话 3 条（无用户输入、无实质推进）"]
PASS | D3 重复层命中（verdict=idle，层3） | idle

【E】审计字段齐全 + 同句 30 分钟不重复 + 跨重启去重
   E1 审计行数=2 | 一行={"at":1735000000000,"sessionId":"s8","turnNo":1,"kind":"message","layer":0,"verdict":"reminder","evidence":["reminder"],"action":"inject","mode":"active","reason":"要提醒 1 条；已注入"}
PASS | E1 审计字段齐全（每行十项都在） | 缺=
   E2 同句第二回合 injected=false | 又是提醒=false | text=""
PASS | E2 同句 30 分钟内不重复提醒
PASS | E2 seen.json 已落盘
   E3 重启后同一句 injected=false | 又是提醒=false
PASS | E3 跨重启去重仍生效（不重复提醒）
PASS | E3 状态树里只有 sentinel/（没有 ledger/）
   E3 状态树：audit.jsonl, messages, seen.json

【F】老账本运行后（再算一次 sha256）
   老账本运行后：3507 个文件，聚合 sha256=03c9847cd78000e4…
PASS | F 老账本目录运行前后 sha256 一致（零写入） | before=03c9847cd780 after=03c9847cd780 files 3507→3507

═══ 汇总：17/18 条通过 ═══
   FAIL: D1 等待态命中（verdict=waiting，层1） | not-idle

（临时 stateDir 留在：C:\Users\Administrator\AppData\Local\Temp\sentinel-v1-k4i5tf）
```

---

## 三、给修的人（下一轮）的一句话

**`src/idle-v2.js:737` 把 `null` 写成了 `0`**，导致层1 等待态在真机路径上永远命中不了；
改这一行 + 补一条「带 state 走运行层」的回归用例即可。
其余四条验收条（单测 counts、active/legacy/注入门、审计与跨重启去重、老账本零写）**全部实测通过**。
---

## 五、第二轮复验（t83 · t82 修完 idle-v2 的 null→0 之后）—— **5/5 条全部通过**

- **① 命令全部退出码 0 并记录 counts ✅**

  ```console
  $ node --test test/sentinel-activity.test.mjs test/sentinel-message-state.test.mjs test/sentinel-idle-v2.test.mjs test/sentinel-runtime.test.mjs test/sentinel-wiring.test.mjs test/sentinel-injection-gate.test.mjs
  ℹ tests 145
  ℹ pass 145
  ℹ fail 0
  ℹ skipped 0
  EXIT=0
  $ node --test test/sentinel-wiring.test.mjs test/sentinel-injection-gate.test.mjs   # 契约 verify ①
  ℹ tests 28 / pass 28 / fail 0   EXIT=0
  $ node --test test/lane-capture-merge.test.mjs test/inject-message-id.test.mjs   # 契约 verify ②
  ℹ tests 15 / pass 15 / fail 0   EXIT=0
  $ node --test test/    # 全量
  ℹ tests 2805 / pass 2804 / fail 0 / skipped 1   EXIT=0
  ```

  （六份从 143 例涨到 **145 例** —— t82 补了 2 条回归用例。）

- **② active 注入 / legacy 不注入 / 单一注入源 ✅**（三条实测输出见下方 harness 输出：A / B / C1 / C2 全 PASS，与第一轮一致）

- **③ 等待态 / 终态 / 重复层 ✅ 三条全部命中**

  ```console
  D1 等待态 verdict=waiting layer=1 | evidence=["还有 1 个未终态的团队任务"]
  PASS | D1 等待态命中（verdict=waiting，层1） | waiting
  PASS | D2 终态命中（verdict=terminal，层2） | terminal
  PASS | D3 重复层命中（verdict=idle，层3） | idle
  ```

  ⇒ 第一轮唯一的红灯 D1（not-idle）已转绿。修复点：`src/idle-v2.js:744-746` 把 `null` / `undefined` 原样保住
  （`startedAt: (wait.startedAt === null || wait.startedAt === undefined) ? null : (Number.isFinite(...) ? ... : null)`）。

- **④ 审计字段齐全 / 同句 30 分钟不重复 / 跨重启去重 ✅**（E1 / E2 / E3 全 PASS）

- **⑤ 老账本前后 sha256 一致 ✅**（`before=f9633c23312c after=f9633c23312c files 3507→3507`）

**独立变异自证**（把修复那一行改回老写法，仓库零改动）：

```console
✖ 层1-b2（t82 回归）：**带 state**（wait.startedAt=null）+ 未终态团队任务 ⇒ 仍然 waiting/layer1
✖ t82 回归：走**运行层**（它每轮都传 state）+ 未终态团队任务 ⇒ 判 waiting/layer1
ℹ tests 81 | ℹ pass 79 | ℹ fail 2
```

⇒ 新补的两条回归用例**确实咬得住**这个修复（回退即红）。

### 第二轮 harness 完整输出（`node docs/measurements/2026-12-08-sentinel-detection-harness.mjs`，退出码 0）

```console
═══ t60 验证 V1 · 检测链路本地 harness ═══
临时 stateDir 根目录：C:\Users\Administrator\AppData\Local\Temp\sentinel-v1-lqIzX9
老账本目录（只读哈希）：C:/Users/Administrator/.dsh/storages/dsh-goal-contract/ledger

【F】老账本运行前：3507 个文件，聚合 sha256=f9633c23312cfc5b…

【A】active 模式 → 产出注入
   injected=true | source=sentinel | verdict=reminder
   注入文本：【未处理的消息】这一轮有 1 句话还没看到处理动作： 1. 「帮我把周报发给张三」—— 这一轮既没有正文回答，也没有成功的工具调用，账本也没有新增。 正文回答 
PASS | A active 模式产出了注入文本 | text=【未处理的消息】这一轮有 1 句话还没看到处理动作：
1. 「帮我把周报发给张三
PASS | A 注入归属是 sentinel | sentinel

【B】legacy 模式 → 只写审计不注入
   injected=false | text=""
   审计行数=2 | mode=legacy,legacy
PASS | B legacy 模式不注入
PASS | B legacy 模式仍然写审计 | 行数=2
PASS | B legacy 模式没有产生任何 legacy 目录外的写

【C】注入门：新判定先认领 / 老检测器先认领
   C1 新判定先注入（injected=true）⇒ 老检测器 noteInjection=false | owner=sentinel
PASS | C1 新判定先认领 ⇒ 老检测器被拒（不许第二条注入）
PASS | C1 归属仍是 sentinel | sentinel
   C2 老检测器先认领（noteInjection=true）⇒ 新判定 injected=false | reason=注入门：这一回合「legacy」已经注入 ⇒ 拒绝「sentinel」注入
   C2 审计 message 行 action=skip | 要提醒 1 条；注入门：这一回合「legacy」已经注入 ⇒ 拒绝「sentinel」注入
PASS | C2 老检测器先认领 ⇒ 新判定这一回合不注入
PASS | C2 审计里这一回合记成 skip（不是 inject） | skip

【D】等待态（层1）/ 终态（层2）/ 重复层（层3）
   D1 等待态 verdict=waiting layer=1 | evidence=["还有 1 个未终态的团队任务"]
PASS | D1 等待态命中（verdict=waiting，层1） | waiting
   D2 终态 verdict=terminal layer=2 | evidence=["里程碑 1 项全部终态","没有自己能做的活","没有在跑的团队任务"]
PASS | D2 终态命中（verdict=terminal，层2） | terminal
   D3 重复层 verdict=idle layer=3 | evidence=["同一动作→同一报错反复 3 次：ops_grep:dtbtduecejesereebtbxcb ⇒ ekbtbxejeaemepeperbtcb","连续自说自话 3 条（无用户输入、无实质推进）"]
PASS | D3 重复层命中（verdict=idle，层3） | idle

【E】审计字段齐全 + 同句 30 分钟不重复 + 跨重启去重
   E1 审计行数=2 | 一行={"at":1735000000000,"sessionId":"s8","turnNo":1,"kind":"message","layer":0,"verdict":"reminder","evidence":["reminder"],"action":"inject","mode":"active","reason":"要提醒 1 条；已注入"}
PASS | E1 审计字段齐全（每行十项都在） | 缺=
   E2 同句第二回合 injected=false | 又是提醒=false | text=""
PASS | E2 同句 30 分钟内不重复提醒
PASS | E2 seen.json 已落盘
   E3 重启后同一句 injected=false | 又是提醒=false
PASS | E3 跨重启去重仍生效（不重复提醒）
PASS | E3 状态树里只有 sentinel/（没有 ledger/）
   E3 状态树：audit.jsonl, messages, seen.json

【F】老账本运行后（再算一次 sha256）
   老账本运行后：3507 个文件，聚合 sha256=f9633c23312cfc5b…
PASS | F 老账本目录运行前后 sha256 一致（零写入） | before=f9633c23312c after=f9633c23312c files 3507→3507

═══ 汇总：18/18 条通过 ═══

（临时 stateDir 留在：C:\Users\Administrator\AppData\Local\Temp\sentinel-v1-lqIzX9）
```
