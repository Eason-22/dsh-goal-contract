# 空转等待态 · 被打断补记路径修复 —— 独立自动验证记录（verify-auto）

- 记录人：verifier-1（只读验证；本轮只写本文件，未改 src / test / README / CHANGELOG / package.json / dist）
- 工作树：`plugins/dsh-goal-contract/.agents/worktrees/dsh-70bf661c-ccea`（HEAD `de351d8`，全部改动未提交）
- 对象：t17（实现：src/detect-runtime.js、src/index.js）+ t18（测试：test/idle-backfill-running-subagent.test.mjs、test/index.js、README 中英、CHANGELOG）
- 日期：2026-12-19
- 结论：**通过（无阻断项）**。另列 5 条非阻断残留（§6）。

---

## 0. 实际执行的命令与原始读数

| # | 命令 | 退出码 | 关键读数 |
|---|---|---|---|
| C1 | `node --test test/` | **0** | `tests 3563 / pass 3562 / fail 0 / cancelled 0 / skipped 1 / todo 0 / duration_ms 99529.9229` |
| C2 | `node --test test/round-control-fail-fix.test.mjs test/lane-fail-wire.test.mjs test/lane-fail-counter.test.mjs test/interrupt.test.mjs test/interrupt-exit-code.test.mjs test/interrupt-wiring.test.mjs test/sentinel-activity.test.mjs test/sentinel-runtime.test.mjs test/idle-backfill-running-subagent.test.mjs` | 0 | `tests 178 / pass 178 / fail 0 / skipped 0 / todo 0` |
| C3 | `node src/client.js --check` | 0 | `[dsh-goal-contract] 客户端产物与源码同步（源哈希 6e463d65fb1bbde3）：…/dist/client.js` |
| C4 | `node -e "读 package.json：BOM / 版本 / 严格 JSON 解析"` | 0 | `BOM3: false` / `version: 0.5.5` / 严格解析通过 |
| C5 | 自写行为探针 `%TEMP%\verify4-probe.mjs`（跑完删除） | 0 | **25 项断言 / 25 PASS / 0 FAIL**（详见 §5 原始输出） |

C1 原始尾部读数：

```
ℹ tests 3563
ℹ suites 0
ℹ pass 3562
ℹ fail 0
ℹ cancelled 0
ℹ skipped 1
ℹ todo 0
ℹ duration_ms 99529.9229
```

唯一 skipped（原始行）：

```
﹣ 真实 Cordis 里能挂载本插件 (0.2364ms) # 本机找不到 @deepseek-ai/cordis，跳过真实挂载
```

失败标记计数（`^✖|^not ok`）= **0**。

---

## 1. 全量自动回归（C1 / C2）

**判定：通过。**

- `fail 0`、`cancelled 0`、`todo 0`、退出码 0。
- 唯一 skipped 是**既有环境型 smoke**（本机缺 `@deepseek-ai/cordis` ⇒ 跳过真实挂载），与本轮补记路径修复无关，也不是关键契约测试。
- `test/` 全量 skip/todo 盘点（`.skip(` / `todo:`）：仅 `evidence-matching.test.mjs:156,191`（本机不能 spawn 子进程 EPERM）、`real-stream-fixture.test.mjs:175,203,228,267`（本机没有那份会话日志）、`verify-tests-script.test.mjs:146`（**被测脚本里的字符串**，不是真 skip）——**全部既有、与本轮无关**。
- 新增测试文件 `test/idle-backfill-running-subagent.test.mjs`：`skip|todo|xit|被注释掉的 test(` **零命中**（8 个用例全部实跑）；全部 265 个 `*.test.mjs` 都在 `test/index.js` 有登记（脚本核对 `files: 265 / missing: []`，两个新文件 `idle-backfill-running-subagent` 与 `round-control-fail-fix` 均已登记）。
- **原有 0.5.5 关键测试仍全绿**：C2 把 round-control 的 8 个关键文件 + 本轮新文件一起单跑 = `178/178`、`fail 0`（其中本轮新增 8 例，其余 170 例与 t7 时一致）。

## 2. 构建同步 / 版本 / 改动范围（C3 / C4 + `git status`）

**判定：通过。**

- `node src/client.js --check` 退出 0，源哈希 `6e463d65fb1bbde3`，与 `dist/client.js` 首行 `source-sha256` 一致（本轮未改 `src/client.js`，哈希与 t7 验证时相同 ⇒ 产物仍同步）。
- `package.json`：`version 0.5.5`（**本轮未再抬版本**，符合预期）、无 BOM（首 3 字节非 `EF BB BF`）、`JSON.parse` 严格可解析。
- 改动范围（`git status --porcelain`，相对 `de351d8`）：20 个已跟踪文件修改 + 未跟踪 4 项（`test/round-control-fail-fix.test.mjs`、`test/idle-backfill-running-subagent.test.mjs`、`docs/measurements/round-control-fix-2026-12-19.md`、`docs/measurements/round-control-fix-2026-12-19/`）。
  与我在 t7 记录的上一轮状态逐项比对，**本轮新增的只有**：
  - `M src/detect-runtime.js`（t17）
  - `M src/index.js`（t17，接线部分）
  - `?? test/idle-backfill-running-subagent.test.mjs`（t18）
  - `M test/index.js`（t18 登记新文件）
  - `M README.md` / `M README.en.md` / `M CHANGELOG.md`（t18 文档）
  - 其余未跟踪的 `docs/measurements/round-control-fix-2026-12-19*` 属 t8/t10 的产出，非本轮。
  **无越界、无临时垃圾**：我的探针写在 `%TEMP%\verify4-probe.mjs`（仓库外），验证结束已删除；仓库内零新增临时文件。

## 3. 独立源码 / 接线审计

### 3.1 正常回合收尾（未回归）

- `src/index.js:14666` `ctx.on('agent/turn-stopping', …)` → `:14686 await runSentinelTurnEnd(payload, sessionId)`。
- `src/index.js:7592-7632 runSentinelTurnEnd`：`const runningSubagents = await readRunningSubagentsForSentinel(payload, sessionId);`（:7622）→ 原样放进 `runtime.onTurnEnd(payload, { …, runningSubagents })`（:7624-7632）。**口径未变**（仍是宿主子代理树 + 实时 running、只认树根、读不到归 0）。

### 3.2 两条路径共用**同一个读取入口**（本轮核心）

- `src/index.js:7574-7590 readRunningSubagentsForSentinel(payload, sessionId)`：内部 `withSentinelTimeout(readRunningSubagents({ ctx, agent: payload?.agent ?? null, sessionId }), SENTINEL_SUBAGENT_READ_TIMEOUT_MS, null)`，取 `info?.running ?? null`；抛错 / 读不到 / 超时 ⇒ `null` + debug 日志。
- 正常收尾（:7622）与打断补记（:11568）**调用的是同一个函数** ⇒ 口径、超时（3000ms）、树根限制、失败降级**天然一致**，不存在“两处各写一遍”的漂移风险。
- 树根限制与失败语义在 `src/index.js:5525-5560 readRunningSubagents` 内：非树根成员返回 `running: null`（不采用该来源）；无子代理服务 / 取不到树根 ⇒ `null`；超时/抛错在调用层 ⇒ `null`。

### 3.3 补记路径接线（`src/index.js:11547-11584`）

```
11564  const willBackfill = typeof runtimeForStep.willBackfillInterruptedTurn === 'function'
11565      && runtimeForStep.willBackfillInterruptedTurn(payloadForSentinel) === true;
11566  let runningSubagentsForBackfill = null;
11567  if (willBackfill) {
11568      runningSubagentsForBackfill = await readRunningSubagentsForSentinel(payloadForSentinel, sessionIdOf(payload));
11569  }
11570  const backfilled = willBackfill
11571      ? runtimeForStep.onUserMessage(payloadForSentinel, { runningSubagents: runningSubagentsForBackfill })
11574      : runtimeForStep.onUserMessage(payloadForSentinel);
```

- **按需读取成立**：只有 `willBackfillInterruptedTurn(...) === true` 时才读；普通 pre-step（无 pending）**零额外查询**（探针 ①⑪ 实测 `rootOf/listDescendants` 调用次数不变）。
- `src/detect-runtime.js:1077-1088 willBackfillInterruptedTurn`：**纯只读**（只读 `pendingTurns` + 调 `willStartNewTurn`，不 delete、不开回合、不消费状态）——探针 ⑧ 实测「问两次都 true」。
- 传递链完整：`onUserMessage(payload, context)`（`detect-runtime.js:1107-1128`）→ `backfillInterruptedTurn(payload, context)`（`:1008-1028`）→ `api.onTurnEnd({sessionId, turnId}, { interrupted: true, runningSubagents: context?.runningSubagents })`（`:1019-1022`）→ `onTurnEnd` 取 `Number(context?.runningSubagents)`（`:1216`）非有限则归 0（`:1224-1226`）→ `detectIdleV2({ runningSubagents })`（`:1217-1229`）。
- **层1 等待态语义未被改坏**：`src/idle-v2.js:841-856` 仍只认 `runningSubagents > 0` ⇒ `verdict=waiting / layer=1 / idle=false / action=continue / evidence=['还有 N 个子代理正在跑']`；阈值、层2/3/4、推进与提示策略未动（`git diff de351d8 -- src/detect-runtime.js` 只有 4 处 hunk：`backfillInterruptedTurn` 加 context、新增 `willBackfillInterruptedTurn`、`onUserMessage` 加可选第二参、`onTurnEnd` 的 JSDoc；`src/idle-v2.js` 本轮**未再改**）。

### 3.4 等待态的对外效果（实测）

- running>0：`verdict=waiting`、`layer=1`、`action=continue`、`idle=false`、`injected=false`；**不注入**空转提醒、**不升级**（`escalated` 0）、**不停目标**（审计里没有 `stop`/`escalate` 动作）。
- 合法提醒不被吞：补记回合里「【未处理的消息】」仍照常注入（探针 ⑨：`unhandled=1`、`message.verdict=reminder`、`action=inject`），与空转提示互不干扰。
- running=0 / 无服务 / 抛错 / 超时 ⇒ **fail-open**：照常命中层3 并给提示（探针 ②④⑤⑥），**不冒充等待**。
- 非树根成员 ⇒ 不采用该来源（`listDescendants` 调用 0 次），补记照常判空转给提示（探针 ⑦）。

### 3.5 async / 兼容性 / 调用点

- `onUserMessage` **仍是同步函数**（`detect-runtime.js:1107`，非 async）⇒ 没有「Promise 未 await」风险；生产调用点**唯一**：`src/index.js:11571` 与 `:11574`（同一个三元表达式的两个分支），两处都在 `ctx.on('agent/pre-step', isolateAsyncHook('agent/pre-step', async (payload, next) => {…}))`（`:11526`）内部，`await` 合法。
- 旧调用形状兼容：`runtime.onUserMessage(payload)`（不传第二参）⇒ `context = {}` ⇒ `runningSubagents = undefined` ⇒ 归 0，**行为与修复前完全一致**（不冒充等待）；探针 ⑧ 实测旧形状补记仍判 `idle / layer 3`、照常注入提示、正常开新回合。
- 未改窗口 / 阈值 / 旧检测器：`src/detect-runtime.js` 的 diff 只涉及补记上下文与新只读方法；`src/idle-v2.js` 本轮无改动。

## 4. 独立自写行为探针（`%TEMP%\verify4-probe.mjs`，跑完清理）

- **不引用仓内任何 test/ 文件**；走真实 `apply()` 插件入口 + 宿主形状的 `subagents` / `agents` 服务；实验产物全在 `%TEMP%`，仓库零改动。
- 覆盖场景：① 补记+running>0 / ② 补记+running=0 / ③ 正常收尾+running>0 / ④ 无子代理服务 / ⑤ 读取抛错 / ⑥ 读取超时 / ⑦ 非树根成员 / ⑧ 旧调用形状 + `willBackfill` 只读 / ⑨ 合法未处理消息提醒 / ⑩ 不升级不拦 / ⑪ 无 pending 时零额外查询 / ⑫ 再次补记会再读一次。
- **结果：25 项断言 / 25 PASS / 0 FAIL**（原始输出见 §5）。

原始输出（末段，完整 25 行见本轮执行记录）：

```
PASS | ① 开回合零子代理查询（懒读取） | 实得={"rootOf":0,"list":0} 期望={"rootOf":0,"list":0}
PASS | ① 补记+running>0 无空转提醒 | 实得=0 期望=0
PASS | ① 补记确实读了子代理树一次 | 实得=1 期望=1
PASS | ① 审计：补记+等待态 | 实得={"interrupted":true,"verdict":"waiting","layer":1,"action":"continue","injected":false} 期望=同
PASS | ② 补记+running=0 仍给空转提醒 | 实得=1 期望=1
PASS | ② 审计：补记+空转层3 | 实得={"verdict":"idle","layer":3,"action":"hint"} 期望=同
PASS | ③ 正常收尾+running>0 等待 | 实得={"interrupted":false,"verdict":"waiting","layer":1,"action":"continue"} 期望=同
PASS | ④ 无子代理服务 ⇒ 补记照常给提示（不冒充等待） | 实得=1 期望=1
PASS | ④ 审计：不判 waiting | 实得="idle" 期望="idle"
PASS | ⑤ 读取抛错 ⇒ 补记照常给提示 | 实得=1 期望=1
PASS | ⑥ 超时分支仍给提示 | 实得=1 期望=1
PASS | ⑥ 超时放行时间在 [2500,8000) ms | 实得=true 期望=true
INFO | ⑥ 超时分支实际耗时 3009ms
PASS | ⑦ 非根成员补记照常给提示 | 实得=1 期望=1
PASS | ⑦ 非根成员不列后代 | 实得=0 期望=0
PASS | ⑧ 旧形状无 pending 返回 null | 实得=null 期望=null
PASS | ⑧ willBackfill 只读（问两次都 true） | 实得=[true,true] 期望=[true,true]
PASS | ⑧ 旧形状补记不冒充等待、照常判空转 | 实得={"verdict":"idle","layer":3} 期望=同
PASS | ⑧ 旧形状补记正常开新回合 | 实得=2 期望=2
PASS | ⑨ 等待态下未处理消息提醒仍在 | 实得=1 期望=1
PASS | ⑨ 等待态下无空转提醒 | 实得=0 期望=0
PASS | ⑨ message 审计：reminder/inject | 实得={"verdict":"reminder","action":"inject"} 期望=同
PASS | ⑩ 等待态不升级不拦 | 实得={"action":"continue","escalated":0} 期望=同
PASS | ⑩ 审计里没有 stop/escalate 动作 | 实得=0 期望=0
PASS | ⑪ 正常结算后的普通 pre-step 不再查询 | 实得={"rootOf":1,"list":1} 期望=同
PASS | ⑫ 再次补记会再读一次（turn2 也被中断，属预期） | 实得=2 期望=2
合计 25 项，FAIL 0 项
```

## 5. 对照本轮契约逐项判定

| 契约条目 | 判定 | 证据 |
|---|---|---|
| 全量 `node --test test/` 实跑、0 失败、新测试不 skip/注释/漏登记 | **通过** | C1：exit 0、3563/3562/0/1/0、`duration_ms 99529.9229`；新文件零 skip/todo；`files 265 / missing []` |
| 原有 0.5.5 关键测试仍全绿 | **通过** | C2：178/178（round-control 8 文件 170 例 + 新文件 8 例） |
| `node src/client.js --check` exit 0 | **通过** | C3：源哈希 `6e463d65fb1bbde3`，与 dist 一致 |
| package.json 仍 0.5.5、无 BOM、严格 JSON | **通过** | C4：`BOM3=false`、`version=0.5.5`、严格解析 OK；本轮未抬版本 |
| 改动范围仅预期文件、无越界/临时垃圾 | **通过** | §2 的逐项比对；探针在 `%TEMP%` 且已删 |
| 正常收尾与补记两条路**同一** `readRunningSubagents` 口径/超时/根限制/失败降级 | **通过** | `src/index.js:7574-7590` 唯一读取入口，两处调用点 `:7622` 与 `:11568`；`src/index.js:5525+` 根限制与降级 |
| 仅补记时按需读取（普通 pre-step 零额外查询） | **通过** | `src/index.js:11564-11569`；探针 ①⑪ 实测调用次数不变 |
| running>0 ⇒ 层1 waiting / continue / idle=false，不提示、不升级、不拦 | **通过** | `src/idle-v2.js:841-856`；探针 ①③⑩ 实测 `waiting/layer1/continue`、`escalated=0`、无 stop |
| 合法「未处理的消息」提醒不被吞 | **通过** | 探针 ⑨：`unhandled=1`、`message.verdict=reminder / action=inject` |
| running=0 仍进入后续层、可正常提示（检测器没被关） | **通过** | 探针 ②：`idle/layer3/hint`；`src/detect-runtime.js:1216-1229` 归 0 逻辑未改 |
| 读取失败/超时仍 fail-open、不冒充等待 | **通过** | 探针 ④⑤⑥（超时实测 3009ms 放行，不拖死 pre-step） |
| 非根成员仍不采用该来源 | **通过** | `src/index.js:5540-5552`；探针 ⑦（`listDescendants` 0 次、照常判空转） |
| async / 兼容 / 调用点无错用 | **通过** | `onUserMessage` 仍同步（`detect-runtime.js:1107`）；生产调用点唯一（`index.js:11571/11574`，在 async 的 pre-step 内）；旧形状探针 ⑧ 全 PASS |
| 等待态与旧检测器未被改坏 | **通过** | `git diff de351d8 -- src/detect-runtime.js` 仅 4 处 hunk（补记上下文 + 新只读方法 + 可选第二参 + JSDoc）；`src/idle-v2.js` 本轮未改；层1 语义原样 |

## 6. 残留与风险（均**非阻断**，如实列出）

- **R1（低·文档指针未落地）** `CHANGELOG.md:18 / :27 / :40 / :49` 指向证据文件 `docs/measurements/idle-backfill-fix-2026-12-19.md`（**文件**），该文件目前**尚不存在**（本轮我按合约写的是同名的**目录**下的 `verify-auto.md`，两者可共存于文件系统）。集成关卡需补上该文件，或把指针改到目录内。
- **R2（低·延迟）** 补记 pre-step 现在会 `await` 一次子代理读取，最坏多等 `SENTINEL_SUBAGENT_READ_TIMEOUT_MS = 3000ms`；探针实测超时分支 **3009ms** 放行。普通 pre-step（无 pending）零额外读取 ⇒ 延迟只发生在「确实要补记」时。
- **R3（低·隐含前提未写进注释）** `willBackfillInterruptedTurn()` 的判定与真正补记之间隔着一次 `await`（`src/index.js:11567-11574`）；这中间若有另一个 pre-step 抢先消费 pending，会出现「读了但没补记」（多一次读，不影响正确性）。建议在注释里写明这个前提（reviewer-3 的 L3 同款）。
- **R4（低·语义近似）** 补记读到的是**补记时刻**的运行态，而不是被补记那一轮被打断时刻的运行态：若子代理在打断后、补记前就结束了，补记读到的 `running=0` ⇒ 仍会判空转并给提示（可能误报）。这是「补记天然延后」的固有近似，与正常收尾「结束时刻读」的口径本质相同；子代理通常持续运行 ⇒ 命中概率低。
- **R5（信息·读取次数放大）** 每一轮被中断的回合都会多读一次子代理树；连续打断 N 轮 ⇒ N 次读取（探针 ⑫ 实测：补记 turn1 后 turn2 也未结算 ⇒ 下一条用户消息再补记一次、再读一次）。每次读取有 3000ms 上限，属预期行为，不是回归。
- **R6（信息·本轮未做真机）** 本记录是**自动回归 + 源码审计 + 自写行为探针**，未做真实 DSH 宿主实测（真机对照由 t8 承担，且 t8 明确报告「用户桌面宿主 profile 仍指向主检出基线 0.5.4，本次修复尚未在用户桌面会话生效」）。补记路径的真机行为建议在集成后于真实宿主复测一次（尤其 R2 的 3s 延迟与 R4 的近似）。

## 7. 判定

**通过。** 最终状态下全量 `node --test test/` 退出码 0、3563 tests / 3562 pass / **0 fail** / 1 skipped（既有 Cordis smoke）/ 0 todo；新增回归测试全部实跑、全部登记、无 skip/todo/注释；客户端产物与源码同步（`6e463d65fb1bbde3`）；package.json 仍 0.5.5、无 BOM、严格 JSON；改动范围仅 `src/detect-runtime.js`、`src/index.js`、新测试文件 + `test/index.js` 登记 + README 中英 + CHANGELOG，无越界无临时垃圾。源码审计确认：正常收尾与打断补记**共用同一个** `readRunningSubagentsForSentinel`（同口径 / 同 3000ms 超时 / 同树根限制 / 同 null 降级），**仅在确实要补记时按需读取**；running>0 判层1 waiting/continue（不提示、不升级、不停目标），合法「未处理的消息」提醒不被吞；running=0 / 读失败 / 超时 / 非根成员语义保持；`onUserMessage` 仍同步、生产调用点唯一且 await 正确、旧调用形状兼容；等待态与既有检测器未被改坏。独立自写探针 25/25 PASS。**无阻断项**；R1–R6 为非阻断残留，已给出行号与量级。
