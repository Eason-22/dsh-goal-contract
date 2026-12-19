# 验证6 · 补记等待态修复的独立对抗样例与「去掉修复必红」变异检验

- 角色：verifier-3（只验证；工作区产品代码/测试/文档零改动）
- 验证对象：worktree `dsh-70bf661c-ccea`（0.5.5，含 t17 实现 D / t18 实现 E / t19 审查 D-E）
- 日期：2026-12-19
- 实验环境（全部在工作区外）：
  - `%TEMP%\dsh-verify3-lab-2\` —— 当前 worktree 的副本（src/test/dist/locale/scripts/docs/package.json），我自写的 `bb2.mjs`（独立对抗）、`mutate2.mjs`（变异驱动）、`probe-l4.mjs` / `probe-lag.mjs` / `probe-lag2.mjs`（读数探针）
  - `%TEMP%\dsh-verify3-mut2\M1|M2|M3|M4|M5a|M5b\` —— 逐项注入旧缺陷的隔离副本
- 结论摘要：**通过（无阻断）**。独立对抗 **24 项 / 0 失败 / 0 未处理 Promise 拒绝**；6 类变异（含「丢掉补记运行数」旧 bug）**每一类都被新回归测试抓住**（变红 2/3/4/1/6/3 条）。留 **1 条覆盖缺口**（多会话隔离没有专门回归用例）+ 1 条已量化的延迟风险（补记 pre-step 最多 +3.0s）。

---

## 1. 我独立对抗了什么（不引用仓内任何 test 文件）

### 1.1 接线形状（我自己搭的假宿主 + 真实插件入口）

- 真实 `apply(ctx, { stateDir })` 入口；`ctx.reflect.get` 提供宿主形状的 `subagents`（`rootOf(agent)` / `listDescendants(rootId)`）与 `agents`（`get(id).status`）两个服务（`readRunningSubagents` 读的就是这两个）。
- 驱动真实事件：`agent/pre-step`（带宿主 decision 回调）、`tools/result`、`agent/turn-stopping`。
- 读真实审计：`<stateDir>/sentinel/audit.jsonl` 的 `kind='idle'` / `kind='message'` 行（`interrupted` / `verdict` / `layer` / `action` / `evidence`）。

### 1.2 逐项结果（24 项全通过；`TOTAL 24 / FAILURES 0`，`UNHANDLED_REJECTIONS 0`）

| # | 场景 | 读数 |
|---|---|---|
| 一 | 补记 + running=**1**（层3 同动作同观察候选） | waiting / layer1 / action=continue / idle=false、**不注入空转提醒**；审计 `evidence=['还有 1 个子代理正在跑']` |
| 一 | 补记 + running=**2** | 同上（`还有 2 个…`） |
| 一 | 补记 + running=**5** | 同上（`还有 5 个…`） |
| 一 | 补记 + running=2 且**层3 同报错候选**（3 次同动作同报错失败） | 仍 waiting（等待态优先于层3） |
| 一 | 补记 + running=1 且**层4 形状**（8 次不同动作、无新读数） | 仍 waiting（不提示） |
| 一 | 层4 真实入口形状的对照读数（如实记录） | `hints=0 verdict=not-idle layer=0` —— 采集层把该回合标成「有推进」⇒ **本形状在真实入口不产生层4 候选**（不是修复失效） |
| 一 | 层4 优先级（判定层直测 `detectIdleV2`） | 8 轮无推进：running=0 ⇒ **层4 idle**；running=2 ⇒ **层1 waiting**（等待态压过层4） |
| 一 | 对照：层3 候选 + running=0 | 命中层3 / action=hint / 注入空转提醒（检测器没被关掉） |
| 二 | 读取**抛错** | fail-open：不冒充等待、照常给层3 提示、pre-step 未被拖死 |
| 二 | 宿主**无子代理服务** | 同上 |
| 二 | 读取**超时**（假宿主延迟 3600ms > 3000ms 上限） | 同上；实测等到 ~3s 上限才放行（< 8s） |
| 二 | **非树根成员**（`agent.id ≠ rootId`） | 不采用该来源：照常判层3 给提示；`rootOf` 被调用但 `listDescendants` **调用 0 次** |
| 二 | **多会话隔离**：A 有 2 个 running、B 没有 | B 判 idle/层3（不被 A 压制）；A 判 waiting，`evidence=['还有 2 个子代理正在跑']`（读的是自己的数） |
| 二 | 补记 waiting 时**合法「未处理的消息」提醒** | 仍注入（1 条，含被打断那一轮的原话）；审计 `kind=message verdict=reminder action=inject interrupted=true`，同时 idle 行仍是 waiting/layer1/continue |
| 三 | **无 pending 的普通 pre-step** | `rootOf=0`、`listDescendants=0`；首步耗时 < 800ms（无 3s 延迟） |
| 三 | 正常收尾（`agent/turn-stopping`）running>0 | 仍 waiting / layer1 / continue（非补记行），读一次子代理状态（回归） |
| 三 | 旧调用形状 `runtime.onUserMessage(payload)` | 不抛错、返回补记对象、**不冒充等待**（判 idle/层3、照常注入提示） |
| 三 | `willBackfillInterruptedTurn` 纯只读 | 连问两次都 true、不消费 pending |
| 三 | 传 context 的新形状 `onUserMessage(payload,{runningSubagents:3})` | waiting / layer1 / **不注入** |
| 三 | 连续两条（再一条）用户消息 | 先补记上一轮、再开新回合（`listTurns` 1→2→3）；第三条消息补记的是**第二轮**（`turnNo=2`），顺序不串 |
| 三 | 层1 优先级（`detectIdleV2` 直测） | running>0 ⇒ waiting/layer1/idle=false，压过层3 候选 |
| 四 | 抽样：退出码 1（`meta.opsShell.exitCode` / `value.exitCode` / 正文 `[exit code:1]`）不算工具失败（t8 修复仍在） | 通过 |
| 四 | 抽样：同一错连续计数仍工作（6 次同错拦、不同错不拦） | 通过 |
| 四 | 空转阈值/推进常量未变 | `REPEAT_OBSERVATION_MIN=4`、`REPEAT_ERROR_MIN=3`、`BURN_TRIGGER=0.6`、`LONG_WINDOW_ROUNDS=8`、`SELF_TALK_MIN=3`、`PING_PONG_MIN=6` 全部与基线同值 |
| 四 | 采集层失败口径未变：退出码非 0 但 `isError:false` ⇒ `ok=true`、无报错签名 | 通过 |

### 1.3 延迟实测（reviewer-1 的 L2「补记 pre-step 最多 3s」量化）

| 场景 | 实测 |
|---|---|
| 补记 pre-step（宿主子代理读取慢 5s ⇒ 撞 3000ms 超时上限） | **3020ms** |
| 同一回合内的后续模型步（**没有新用户消息**） | **1ms**，`rootOf=0` / `listDescendants=0` |
| 无 pending 的普通 pre-step | < 800ms，零查询 |

⇒ 额外延迟**只落在「用户打断后新消息到来触发补记」这一条路径**上（≤3s）；正常回合内的模型步零查询、零延迟。

---

## 2. 「去掉修复必红」变异检验（工作区外隔离副本，零改动）

跑的新/相关回归文件：`test/idle-backfill-running-subagent.test.mjs`（t18 新回归，8 例）+ `test/idle-subagent-waiting.test.mjs` + `test/sentinel-runtime.test.mjs`，合计 **92 例**。

| 变异 | 改坏位置（文件:位置） | 注入内容 | 读数 | **变红用例（去重）** |
|---|---|---|---|---|
| **M1** 丢掉补记上下文里的 runningSubagents（回到旧 bug） | `src/index.js` `agent/pre-step` 接线（`onUserMessage(payload, {runningSubagents})` 那三行） | 改成 `onUserMessage(payloadForSentinel)`（不传 context） | tests92 / pass90 / **fail2** | ① `★★★ a. 真实 pre-step 补记 + 运行中子代理>0：补记回合命中第1层等待…` ② `★★★ e. 补记回合 running>0：idle 走等待态，但「未处理的消息」合法提醒仍照常注入` |
| **M2** 读取失败/读不到时**伪造等待** | `src/index.js` `readRunningSubagentsForSentinel`（`runningSubagents = info?.running ?? null`） | 改成 `?? 1`（读不到也当有 1 个在跑） | 92 / 89 / **fail3** | ① `★★★ c2. 非树根成员…不采用该来源` ② `★★★ d. 补记时读取抛错/服务缺失/超时 ⇒ fail-open 不冒充等待` ③ `★ t16（H，真实接线）：成员会话…不判 waiting` |
| **M3** 非根成员也采用 root 的后代计数 | `src/index.js` `readRunningSubagents`（树根限制 `agentId !== rootId`） | 取消树根限制 | 92 / 88 / **fail4** | ① `★★★ c2…` ② `★ t16（H）：非根会话…不采用「子代理在跑 ⇒ 等待」这条` ③ `★ t16（H，判别力）：非根会话（自己+兄弟都在跑）⇒ 不判 waiting` ④ `★ t16（H，真实接线）…` |
| **M4** 补记等待态吞掉合法未处理消息提醒 | `src/detect-runtime.js` `onTurnEnd` 的注入内容计算（`const wanted = reminderText !== '' ? reminderText : idleText;`） | waiting 时把 `reminderText` 一起吞掉 | 92 / 91 / **fail1** | ① `★★★ e. 补记回合 running>0：idle 走等待态，但「未处理的消息」合法提醒仍照常注入` |
| **M5a** 普通 pre-step（无 pending）也无条件多读一次 | `src/index.js` `agent/pre-step`（`if (willBackfill) {`） | 改成 `if (true) {` | 92 / 86 / **fail6** | ① `★★★ a…` ② `★★★ b. 对照：running=0 ⇒ 仍命中层3 空转并注入提示` ③ `★★★ c1. 正常回合收尾…` ④ `★★★ c2…` ⑤ `★★★ d…` ⑥ `★★★ f. 懒读取对照：无 pending 的普通 pre-step 不查子代理…` |
| **M5b** 跨会话串数（复用上一次读到的运行数） | `src/index.js` `readRunningSubagentsForSentinel` | 读不到时回退到「上一次读到的数」（模块外全局） | 92 / 89 / **fail3** | ① `★★★ c2…` ② `★★★ d…` ③ `★ t16（H，真实接线）…` |

**结论：6 类变异全部被守，每类 ≥1 条（实际 1–6 条）新回归变红 —— 没有「改坏仍绿」的漏测项。**

### 2.1 变异自检（避免「假绿」）

- 每次注入后都**重新读回被改的文件**，断言注入片段的第一行确实在文件里（本次 6/6 全部为「是」）。
- M1 的注入点选在「接线真正把 context 交出去」的那三行，而不是某个早退之后 ⇒ 变异确实改变执行路径（第一次跑 t9 的 M1 时就踩过「插在早退后 ⇒ 变异无效 ⇒ 假绿」的坑，这次先做自检）。
- 每项变异都跑**同一组**回归文件（92 例），读数可比。
- M5b 的 catch 属「同一进程内跨用例状态」触发（见 §3.1），不是专门的跨会话断言 —— 已如实标注。

---

## 3. 发现

### 3.1 覆盖缺口（非阻断，建议补一条用例）：**多会话隔离没有专门回归用例**
- 现状：`test/` 里**没有任何**「两个会话各有不同 running 数、互不串」的用例（我扫了 `test/idle-backfill-running-subagent.test.mjs`、`test/idle-subagent-waiting.test.mjs`、`test/sentinel-runtime.test.mjs`：会话 id 都是单会话 `s1` / `root-1` / `member-1`）。
- 影响：变异 M5b（跨会话串数）虽然**变红了**，但红的是 `c2` 与 `d`（它们在前一个用例留下了同进程的全局残留）—— 属于**顺序依赖的偶然 catch**，不是「多会话隔离」这条契约本身被钉住。
- 当前实现本身没问题（`readRunningSubagents` 按 `payload.agent` 逐次读取，插件内无跨会话共享状态；我的独立用例实测 A=2/B=0 互不串）。
- 建议（不在本任务改）：加一条「A 会话 2 个 running、B 会话 0 个 ⇒ B 补记判 idle、A 补记判 waiting 且读数是 2」的回归用例。

### 3.2 已量化的延迟风险（reviewer-1 的 L2，现已实测）
- 补记 pre-step 在宿主子代理读取慢时最多 **+3.0s**（实测 3020ms）；正常回合内的模型步 **1ms / 零查询**。
- 触发条件明确：只有「用户打断后新消息到来、需要补记上一轮」这一条路径会读。

### 3.3 方法学限制（如实记录，非产品缺陷）
- 我的「层4 燃烧率候选」在**真实入口**上构造不出来：采集层把该回合标成「有推进」⇒ `burnRate=0`（实测 `verdict=not-idle`）。因此层4 的优先级我是在**判定层直测**（`detectIdleV2` + 8 轮 `advance:false`）验证的：running=0 ⇒ 层4 idle、running=2 ⇒ 层1 waiting。
- 全量回归在**临时副本**里跑会红 12 条，全部是环境性守卫（缺 README/CHANGELOG/ORIGIN.md/cordis.patch.yml 等根文件、LF 守卫、以及「仓库在 %TEMP% 里 ⇒ temp-artifact 守卫按设计触发」）；为拿真实读数，我在**工作区**里跑了一次全量（只读执行，跑前跑后 `git status --porcelain` 完全一致 ⇒ 没留下任何改动）：
  `node --test test/` ⇒ **tests 3563 / pass 3562 / fail 0 / skipped 1 / duration_ms 96784.9169**（唯一 skipped 是既有 smoke「真实 Cordis 里能挂载本插件」，本机缺 `@deepseek-ai/cordis`）。

### 3.4 未覆盖 / 做不到

- **未做真机（真实 DSH 宿主）实测**：本任务限定实验在工作区外副本；真机对照由 t8/verifier-2 承担。本记录的所有读数都来自本地 Node 进程，**不是宿主真机**。
- 未起真实 Cordis（缺 `@deepseek-ai/cordis`）：`apply()` 走**假 ctx**（事件钩子为真、宿主环境为桩）。
- 未覆盖：子代理打断通知链路（`recordSubagentInterrupt` / `takeSubagentInterruptNotice`）端到端、面板 UI 文案渲染、`readRunningSubagents` 在真实宿主 `subagents` 服务上的返回形状（只按 `src/index.js` 的调用契约构造）。
- 未改动任何产品/测试/文档（本次唯一写入物是本证据文件）。

---

## 4. 验收对照

| 验收项 | 判定 | 证据 |
|---|---|---|
| 独立黑盒/真实入口对抗覆盖：补记+运行中>0（1/2/N）在层3/层4 候选下均 waiting 不提示；补记+0 仍正常提示；读取失败/超时/无服务不冒充等待；非根成员不采用；多会话不串数；补记合法未处理消息提醒不吞；旧调用形状兼容；无未处理 Promise / 顺序错 | **通过** | §1.2：24 项 / 0 失败 / 0 unhandledRejection；覆盖 running=1/2/5、层3 同观察与同报错两种候选、层4 形状、running=0 对照、抛错/无服务/超时、非根成员、多会话隔离、合法提醒、旧调用形状、连续消息顺序 |
| 普通无需补记 pre-step 不无谓查询子代理（或如实记录取舍）；正常收尾 waiting 与 t8 已修失败判定/阈值未被改坏 | **通过** | §1.2（三/四）与 §1.3：普通 pre-step 零查询、<800ms；同回合后续模型步 1ms/零查询；正常收尾 running>0 仍 waiting；退出码 1 不算失败、同一错连续计数仍工作；6 个空转阈值常量与基线同值；工作区全量 3563/3562/0 fail |
| 工作区外变异至少覆盖 5 类，逐项记录变红测试名/数量与插入自检；有改坏仍绿即列漏测缺口 | **通过** | §2：M1/M2/M3/M4/M5a/M5b 六类全部变红（2/3/4/1/6/3 条），注入自检 6/6 通过；唯一缺口是「多会话隔离无专门用例」（§3.1），已如实列出 |
| 所有实验在临时副本/独立脚本，工作区产品测试文档零改动；输出中文证据与任务摘要，限制/风险如实列 | **通过** | 实验目录 `%TEMP%\dsh-verify3-lab-2` 与 `%TEMP%\dsh-verify3-mut2\M*`；工作区 `git status --porcelain` 跑前跑后一致；本文件是唯一写入物；限制见 §3.3/§3.4 |

---

## 附：本次用到的临时物（结束时可清理）

- `%TEMP%\dsh-verify3-lab-2\` —— 工作区副本 + `bb2.mjs`（24 项独立对抗）+ `mutate2.mjs`（变异驱动）+ `mutation-report-2.json` + `probe-l4.mjs` / `probe-lag.mjs` / `probe-lag2.mjs`（读数探针）
- `%TEMP%\dsh-verify3-mut2\M1|M2|M3|M4|M5a|M5b\` —— 6 个变异隔离副本
