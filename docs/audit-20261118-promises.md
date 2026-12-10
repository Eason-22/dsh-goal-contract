# dsh-goal-contract 文案承诺 vs 代码行为 审计报告

> ⚠ **工具名口径修正（0.5.0 / t132，2026-12-10）**：本文件里出现的 `goal_contract` / `goal_item` / `goal_todo` / `goal_query` / `goal_claim`
> 都是 **0.4.0 时代的老工具名**。**原文照录、一个字未改**（它是当时的历史记录，改它就是伪造测量）。
> 0.5.0 起对外只有 **4 个工具 13 个动作**：`goal_lifecycle`（declare / amend / complete / status）、
> `goal_milestone`（add / accept / waive / list）、`goal_note`（add / list / settle）、`goal_ask`（ask / void）。
> 对照：`goal_contract(action:"amend")` → `goal_lifecycle(action="amend")`；`goal_contract(action:"add")` →
> `goal_milestone(action="add")`；`goal_item(action:"accept")` → `goal_milestone(action="accept")`；
> `goal_todo(action:"owe")` → `goal_note(action="add")`；`goal_todo(action:"settle")` → `goal_note(action="settle")`；
> `goal_query(what:"status")` / `what:"history"` → `goal_lifecycle(action="status")`；`what:"debts"` → `goal_note(action="list")`；
> `goal_claim` → **已删除**（对账语义并进 `goal_lifecycle` 的 declare / amend）。

- 审计日期：2026-11-18
- 插件仓：`C:\Users\Administrator\Documents\deepseek-harness\default-workspace\plugins\dsh-goal-contract`
- 审计人：干活成员 `audit-promises`（task-2）
- 本次只**新建**了这一个文件（`docs/audit-20261118-promises.md`），没有改 `src/`、`test/`、`package.json`、`dist/`、`locale/`、`cordis.patch.yml`。

## 0. 读这份报告前必须知道的一件事（工作区在审计期间被并行改动）

审计期间（2026-11-18 22:26–22:36）**同一个工作区里有并行成员在改这个仓**：`src/client.js`、`dist/client.js`、`test/sync-button-lost.test.mjs` 三个文件在我审计期间出现了未提交改动，其中 `dist/client.js` 的重建时间戳是 **2026-11-18 22:32:49**。

因此：

- 本报告里凡是写 `HEAD:src/client.js:NNNN` 的，指的是**已提交版本**（HEAD = `0bdd2f1` `fix(panel): show sync-lost state instead of claiming synced (milestone 23)`，2026-11-15 18:50:16）；
- 凡是写 `src/client.js:NNNN`（不带 HEAD）的，指的是**审计结束时的当前工作区**（含那三处未提交改动）；
- 有些结论在「HEAD 上成立」而在「当前工作区已不复现」，报告逐条写明了是哪一种，不含糊。

---

## ① 结论摘要

| 项 | 结论 |
|---|---|
| 工具总数 | **14**（`src/tools.js` 里 `buildGoalToolDefinitions` 返回的 14 个；`GOAL_TOOL_NAMES` 也是 14 个，两边一致） |
| description 判据合格情况 | **完全合格 1 个**（`goal_accept`）／**部分合格 5 个**（`goal_amend`、`goal_owe`、`goal_settle`、`goal_contract_claim`、`goal_route`）／**完全无判据 8 个**（`goal_declare`、`goal_ack`、`goal_round`、`goal_milestone`、`goal_history`、`goal_complete`、`goal_debts`、`goal_status`） |
| 文案/行为不一致 | 共 **9 条**（2 高、6 中、1 低-中），见 ③ |
| 种子样本是否成立 | **在已提交版本 HEAD 上成立**：面板那处不传第 5 个参数 ⇒ 面板永远算不出第四态「同步丢了」⇒ 面板徽标恒绿、文案恒说「已同步 / 已开启」，而同一屏的底部按钮会说「同步丢了」。**当前工作区已被并行成员修好（未提交）** |
| `dist/client.js` vs `src/client.js` | **当前字节级一致**（`BYTE_IDENTICAL=true`，459104 字节，0 行差异）。但**同步完全靠人工跑 `node src/client.js`，没有任何钩子保证**——审计期间就出现过「src 已改、dist 未重建」的窗口，导致仓库自带测试直接红（见 ③-9 与 Q3） |
| 最该先修的三条 | ① 陈旧注释 `src/client.js:3015`（会诱导把修复改回去）；② `goal_declare`/`goal_amend` 的 description 无条件承诺「修订号 +1」，代码对空修订硬拒绝；③ 路由闸的理由写「三选一」，实际给四个选项且正确答案不在里面 |

---

## ② 工具 description 判据表（全量 14 个）

**计数命令与真实输出**（脚本在临时目录，不在仓里）：

```powershell
node "C:\Users\Administrator\AppData\Local\Temp\audit-tools-dump.mjs"
```

真实输出：

```
TOOL_COUNT=14
GOAL_TOOL_NAMES_COUNT=14
GOAL_TOOL_NAMES=["goal_declare","goal_amend","goal_ack","goal_milestone","goal_accept","goal_history","goal_complete","goal_owe","goal_settle","goal_debts","goal_contract_claim","goal_round","goal_route","goal_status"]
WROTE 6092 chars, 14 tools
```

退出码 **0**。表里 14 行 = 上面这 14 个名字，一个不漏。

**判据口径**（与工作区 `AGENTS.md` 第 16 条一致）：

- **有「什么时候用/不用」**：description 里明确说了「什么时候该调」和/或「什么时候不该调（✗ 反例）」。
- **有正反例**：出现「✓ 正例」或「✗ 反例」这类可照抄的样例。
- **有可执行判据**：给出**一条能照抄、跑完看退出码**的命令（不是语义判断、不是「写清理由即可」）。
- **代码位置**：`src/tools.js` 里工具定义所在的行号（`{ name, description, parameters, output, execute }`，形状见 `src/tools.js:4446-4461`）。

| # | 工具名 | 代码位置 | 何时用 / 何时不用 | 正反例 | 可执行判据 | 结论 |
|---|---|---|---|---|---|---|
| 1 | `goal_declare` | `src/tools.js:4448` | 无 | 无 | 无 | **三无**：只说「声明契约…再次调用视为修订并递增修订号」，没说何时该用、何时不该用；且这句承诺与代码有条件（见 ③-3） |
| 2 | `goal_amend` | `src/tools.js:4463` | 有（「★★ 什么时候用」+ 2 条「✗ 反例」） | 有 | 无 | **部分合格**：判据是语义判断「看契约里那条验收本身要不要增删改」，没有命令、没有退出码 |
| 3 | `goal_ack` | `src/tools.js:4492` | 无 | 无 | 无 | **三无**：全文只说「记一次『允许范围内的探索』…写清理由即可」 |
| 4 | `goal_round` | `src/tools.js:4502` | 无 | 无 | 无 | **三无**：只描述了后果（`suspicious` / 按 no-progress 计），没给模型判断「该不该记这一轮」的判据 |
| 5 | `goal_milestone` | `src/tools.js:4571` | 无 | 无 | 无 | **三无**：「记一次进展：写清『干成了什么』」 |
| 6 | `goal_accept` | `src/tools.js:4582` | 有（「验收可以挂子里程碑…不带就是整条验收都做到了」） | 有（「✓ 正例：node --test plugins/dsh-goal-contract/test/panel.test.mjs」／「✗ 反例：『测试通过了』」） | 有（宿主亲自跑，看退出码，0 才算完成） | **合格（唯一）**。但它的正例命令有 cwd 依赖问题，见 ③-9 |
| 7 | `goal_history` | `src/tools.js:4628` | 无 | 无 | 无 | **三无** |
| 8 | `goal_complete` | `src/tools.js:4638` | 无（但写了「被拒→下一步做什么」：欠账未清→`goal_settle`；验收未标完→`goal_accept`） | 无 | 无 | **三无**（有「下一步」但不是判据） |
| 9 | `goal_owe` | `src/tools.js:4653` | 无 | 无 | 部分（「★ 证据必填：写清这条欠账在哪里能核对（路径 / 命令 / 链接），没证据就不记」） | **部分合格**：要求可核对，但没给「怎么核对才算数」的命令/退出码口径 |
| 10 | `goal_settle` | `src/tools.js:4674` | 无 | 无 | 部分（「临时文件类的欠账，how=done 时会**核对那个路径是不是已经不在了**」） | **部分合格** |
| 11 | `goal_contract_claim` | `src/tools.js:4688` | 有（「开工/派活前调用一次」） | 无 | 无 | **部分合格**：时机明确，但没告诉模型「不调用会怎样」也没给判据 |
| 12 | `goal_debts` | `src/tools.js:4767` | 无 | 无 | 无 | **三无** |
| 13 | `goal_route` | `src/tools.js:4786` | 有（「★★ 先自问一句：这条要求是在改现有目标，还是另起一件事？」） | 有（「✗ 反例」） | 无 | **部分合格**：判据是二选一的自问句，不是可执行命令 |
| 14 | `goal_status` | `src/tools.js:4845` | 无 | 无 | 无 | **三无**：「★ 统计口径」是**说明**，不是判据 |

**点名（没有判据的逐个列出）**：

- **完全无判据（8 个）**：`goal_declare`、`goal_ack`、`goal_round`、`goal_milestone`、`goal_history`、`goal_complete`、`goal_debts`、`goal_status`。
- **部分合格（5 个）**：`goal_amend`（时机+反例，判据不可执行）、`goal_owe`（证据必填但无命令口径）、`goal_settle`（有一处可核对的路径检查）、`goal_contract_claim`（只有时机）、`goal_route`（时机+反例，判据不可执行）。

**给所有工具的共同结论**：14 个 description 里，**只有 `goal_accept` 一个**给出了「一条命令 + 退出码 0 = 通过」这种模型能自己验的判据；其余 13 个的判据要么是语义自问、要么只有时机描述。按工作区 `AGENTS.md` 第 16 条「写文案按第 2 节六条手法（原则 / 后果 / 白+黑名单 / 优先级 / 正反例 / 可执行判据）」，这 13 个都缺「可执行判据」这一条。

---

## ③ 文案 / 行为不一致清单

> 每条都带：文件:行号 → 文案原文 → 代码真实行为 → 复现命令（真实跑过，附真实退出码）→ 严重度。

### ③-1【高】面板徽标与说明文案在已提交版本上与代码行为相反（种子样本）

- **位置（HEAD，已提交版本）**：`HEAD:src/client.js:7224`（面板调用）、`HEAD:src/client.js:7290`（徽标色）、`HEAD:src/client.js:7294-7295`（徽标文字）、`HEAD:src/client.js:7305`（说明文案）。
- **文案原文（HEAD）**：
  - `HEAD:src/client.js:7290` → `? 'var(--dsw-alias-state-success-primary)'`
  - `HEAD:src/client.js:7294` → `? '已同步'`
  - `HEAD:src/client.js:7295` → `: (sync.state === 'unavailable' ? '无法同步' : '未同步')),`（**没有 `lost` 分支**）
  - `HEAD:src/client.js:7305` → `? '本会话已开启：目标会同步到 DSH 原生目标（替换+联动一起生效）。'`
- **代码真实行为**：`formatSyncButtonState(nativeSync, failed = false, translate = null, loadFailure = null, sync = null)`（`src/client.js:2999`）的第 5 个参数 `sync` 为 `null` 时，`syncKnown` 恒为 `false`（`src/client.js:3018`）⇒ `nativeGoalLost` 恒为 `false`（`src/client.js:3020`）⇒ `state` 只可能是 `synced / idle / unavailable / problem`，**永远算不出第四态 `lost`**。同一屏里横幅那处（`src/client.js:3392`）**已经**传了 `{ outcome, nativeGoal }` ⇒ 横幅能显示「同步丢了」，面板不能 ⇒ **同一个状态，两处文案互相矛盾**（底部按钮「同步丢了」 vs 面板徽标绿色「已同步」+「已开启：目标会同步到…」）。
- **复现命令**（在插件仓根执行，退出码 **0**）：

  ```powershell
  git show HEAD:src/client.js | Select-String -Pattern 'formatSyncButtonState\(|alias-state-success-primary|已同步|未同步|本会话已开启'
  ```

  真实输出（节选）：

  ```
  HEAD:2999: export function formatSyncButtonState(nativeSync, failed = false, translate = null, loadFailure = null, sync = null) {
  HEAD:3015: //   面板那处（`formatSyncButtonState(state?.nativeSync)`）**根本不传 sync**。
  HEAD:3392: const view = formatSyncButtonState(nativeSync, failed, translate, loadFailure, {
  HEAD:7224: const sync = formatSyncButtonState(state?.nativeSync);
  HEAD:7290: ? 'var(--dsw-alias-state-success-primary)'
  HEAD:7294: ? '已同步'
  HEAD:7295: : (sync.state === 'unavailable' ? '无法同步' : '未同步')),
  HEAD:7305: ? '本会话已开启：目标会同步到 DSH 原生目标（替换+联动一起生效）。'
  ```

- **当前状态**：工作区（未提交）已由并行成员修好 —— `src/client.js:7233-7239` 面板那处已传第 5 参，`src/client.js:7301-7316` 补了 `lost` 态警告色与「同步丢了」文字，`src/client.js:7322-7331` 补了 lost 态说明；`dist/client.js:7239` 已同步重建。**所以这条在 HEAD 上是真缺陷、在当前工作区已不复现——但修复还没提交。**
- **严重度：高**（用户在同一屏看到两个相反的结论；且「已同步/已开启」是**假成功**承诺）

### ③-2【中】陈旧注释说「面板那处根本不传 sync」，代码已经传了

- **位置**：`src/client.js:3015`（工作区仍在）、`dist/client.js:3021`（产物里同一句）。
- **文案原文**：

  ```
  //   `sync` 参数有两个调用点 —— 横幅那处带 `{ outcome, nativeGoal }`，
  //   面板那处（`formatSyncButtonState(state?.nativeSync)`）**根本不传 sync**。
  ```

- **代码真实行为**：面板那处已经传了 —— `src/client.js:7233-7239`：

  ```js
  const sync = formatSyncButtonState(state?.nativeSync, false, null, null, syncNativeGoalKnown ? { nativeGoal: state.nativeGoal } : null);
  ```

  `dist/client.js:7239` 同样已传。
- **复现命令**（在插件仓根执行，退出码 **0**）：

  ```powershell
  Select-String -Path src\client.js,dist\client.js -Pattern 'formatSyncButtonState\(|根本不传 sync' | ForEach-Object { $_.Filename + ":" + $_.LineNumber + ": " + $_.Line.Trim() }
  ```

  真实输出（节选）：

  ```
  client.js:3015: //   面板那处（`formatSyncButtonState(state?.nativeSync)`）**根本不传 sync**。
  client.js:7233: const sync = formatSyncButtonState(
  dist/client.js:3021: //   面板那处（`formatSyncButtonState(state?.nativeSync)`）**根本不传 sync**。
  dist/client.js:7239: const sync = formatSyncButtonState(
  ```

- **严重度：中**。这条注释就是本次缺陷的**来源**：它把「面板不传 sync」写成既成事实，任何人（包括下一次改它的人）照着注释理解就会把修复改回去。**注释说错了，代码做对了 —— 仍然是文案与行为不一致。**

### ③-3【中】`goal_declare` / `goal_amend` 的 description 无条件承诺「修订号 +1」，代码对空修订硬拒绝

- **位置**：description 在 `src/tools.js:4451`（goal_declare）、`src/tools.js:4465`（goal_amend）；拒绝逻辑在 `src/tools.js:2210-2226`（declare）、`src/tools.js:2384-2396`（amend）。
- **文案原文**：
  - `src/tools.js:4451`：「再次调用视为修订并递增修订号；修订建议改用 goal_amend（必须给理由）。」
  - `src/tools.js:4465`：「修订会让修订号 +1，并把变更前后都记进 append-only 台账。」
- **代码真实行为**：**字段一个都没变时，调用会被直接拒绝**，且拒绝文案与 description 相反：
  - `src/tools.js:2220-2226`：`'拒绝：这次重复声明**没有任何字段真的变化**（没有写入账本，修订号也不会 +1）。'`
  - `src/tools.js:2384-2396`：`'拒绝：这次修订**没有任何字段真的变化**（没有写入账本，修订号也不会 +1）。'`
- **复现命令**（在插件仓根执行，退出码 **0**）：

  ```powershell
  Select-String -Path src\tools.js -Pattern '再次调用视为修订并递增修订号|修订会让修订号 \+1|没有任何字段真的变化' | ForEach-Object { "tools.js:" + $_.LineNumber + ": " + $_.Line.Trim() }
  ```

- **严重度：中**。模型按 description 的字面预期「再调一次就 +1」，实际会被拒；`goal_amend` 的 description **完全没提**这个分支（它比 `goal_declare` 更严重：连「建议用 goal_amend」的那句都没有对应兜底）。

### ③-4【中】`goal_route` 的 description 说 add/reopen「只有目标已完成时才用得上」，代码在目标进行中也能用

- **位置**：description `src/tools.js:4792-4794`、参数说明 `src/tools.js:4811-4812`；前置检查 `src/tools.js:4056-4067`；add 实现 `src/tools.js:4276-4303`。
- **文案原文**：`src/tools.js:4792` → 「★ **目标已经完成**时还有两个出口（只有这时才用得上）：」；`src/tools.js:4794` → 「新增一条里程碑（要的是新东西 → 加进里程碑清单末尾，目标回到「进行中」）」。
- **代码真实行为**：`handleRoute` 对 `append / replace / reopen / add` **只检查「有没有契约」**（`src/tools.js:4056-4067`），**没有任何「目标已完成」的前置判断**；add 分支直接把新条目追加到 `acceptance` 并把 `state` 置 `'active'`（`src/tools.js:4276-4303`）⇒ 目标**还在进行中**时 `add` 同样成功。
- **复现命令**（在插件仓根执行，退出码 **0**）：

  ```powershell
  Select-String -Path src\tools.js,src\rules.js -Pattern '目标已经完成|先确认有契约|ROUTE_COMPLETED_ACTIONS' | ForEach-Object { $_.Filename + ":" + $_.LineNumber + ": " + $_.Line.Trim() }
  ```

- **严重度：低-中**。文案比代码窄（不是模型被坑，是文档误导 + 制造了 ③-5 的矛盾）。

### ③-5【中】闸给的「下一步」与工具 description 的前置条件互相矛盾

- **位置**：闸文案 `src/rules.js:2898`（`NATIVE_GOAL_COMPLETE_DENY_TEXT`）；工具 description `src/tools.js:4792-4794`。
- **文案原文（闸）**：`src/rules.js:2898` → 「还有活没干完：先用 goal_route(action="add") 把没做完的事加进目标，再继续做」
- **文案原文（工具）**：`src/tools.js:4792` → 「★ **目标已经完成**时还有两个出口（只有这时才用得上）：⑤ reopen ⑥ add」
- **代码真实行为**：`add` 在「还有活没干完」（目标未完成）这个场景下**是可用的**（`src/tools.js:4276-4303`，见 ③-4）⇒ 闸让模型做的事能成功，但同一轮里模型还会读到工具 description 说「这时不该用 add」。**两个来源给出相反的前提条件。**
- **复现命令**（在插件仓根执行，退出码 **0**）：

  ```powershell
  Select-String -Path src\rules.js -Pattern 'NATIVE_GOAL_COMPLETE_DENY_TEXT' | ForEach-Object { "rules.js:" + $_.LineNumber + ": " + $_.Line.Trim() }
  ```

- **严重度：中**。工作区 `AGENTS.md` 第 16 条明确要求「加了闸也要让拒绝文案教它怎么做」——这里拒绝文案确实教了，但教的那条被工具 description 否认。

### ③-6【中】路由闸的理由写「三选一」，实际给了四个选项；而 `add` 情形的选项集里根本没有 `add`

- **位置**：`src/rules.js:2612-2616`、`src/rules.js:2618-2622`（理由生成）；实际注入的选项清单 `src/rules.js:3643-3651`（普通态）与 `src/rules.js:3612-3631`（完成态）。
- **文案原文**：
  - `src/rules.js:2615` → 「置信度 N，模型判断这句话**挂不到现有目标下** —— 要模型三选一（并入目标 / 排队 / 跳过）」
  - `src/rules.js:2621` → 「置信度 N，模型判断这是**新增一条里程碑**（现有验收条里没有它挂的地方） —— 要模型三选一」
- **代码真实行为**：注入给模型的选项是**四个**（`src/rules.js:3643-3651`：`1) append` / `2) replace` / `3) queue` / `4) skip`），不是三选一；而 `layers.action === 'add'` 的情形（`src/rules.js:2618-2622`）正确出口是 `add`，但 **`add` 只出现在「目标已完成」那版注入里**（`src/rules.js:3620-3624`：`1) reopen` / `2) add`），在普通态的四个选项里**没有** ⇒ 理由文案把模型指向一个**不含正确答案**的选项集，还把四个选项说成三个。
- **复现命令**（在插件仓根执行，退出码 **0**）：

  ```powershell
  Select-String -Path src\rules.js -Pattern '三选一' | ForEach-Object { "rules.js:" + $_.LineNumber + ": " + $_.Line.Trim() }
  ```

  真实输出（节选）：

  ```
  rules.js:2615: reason: `置信度 ${conf}，模型判断这句话**挂不到现有目标下** —— 要模型三选一（并入目标 / 排队 / 跳过）`,
  rules.js:2621: reason: `置信度 ${conf}，模型判断这是**新增一条里程碑**（现有验收条里没有它挂的地方） —— 要模型三选一`,
  ```

- **严重度：中**。模型被明确告知「选一个」，却拿到数量对不上的清单；在 `add` 情形下更是被指向没有正确答案的清单。

### ③-7【中】`locale/*.json` 与代码实际注册的 locale key 对不上；欠账文案在英文界面仍是硬编码中文

- **位置**：代码注册 `src/client.js:8019-8035`；locale 文件 `locale/zh.json`、`locale/en.json`（各 20 行）；硬编码中文常量 `src/client.js:1229-1250`；兜底 `src/client.js:3029-3030`。
- **文案原文**：
  - `locale/en.json:9-12` → `"Promise"` / `"Owed delivery"` / `"Loose end"` / `"Temp file"`；`:15-17` → `"Still owed"` / `"In progress"` / `"Settled"`。
  - `src/client.js:8019-8035` 运行时注册的是 `tab.goal`、`sync.goal`、`sync.done`、`sync.unavailable`、`sync.lost` 这 5 个 key —— **`locale/*.json` 里一个都没有。**
- **代码真实行为**：
  - 在 `src/` 里 grep `debts.` **零命中** ⇒ `locale/*.json` 的 `debts.*` 键**在插件代码内没有任何读取点**（宿主是否按约定自读 locale 文件，本次**未验证**，见文末「查过但没问题的项」）；
  - 面板上的欠账标签来自 `src/client.js:1229-1250` 的**硬编码中文**常量（`DEBT_KIND_LABELS` = 承诺/欠交付/尾巴/临时文件、`DEBT_CHECK_LABELS`、`DEBT_SOURCE_LABELS`），使用点 `src/client.js:1451`、`:1466-1467`、`:1958`、`:2137`、`:4264` ⇒ **英文界面下这些标签仍然是中文**；
  - `src/client.js:3029-3030` 的 `pickLocaleText(translate, preset.localeKey, preset.text)` 在 locale 缺 key 时会回落到 **中文** preset；`src/client.js:487` 的注释还专门提醒「有些 locale 实现在缺 key 时会**原样把 key 吐回来**」。
- **复现命令**（在插件仓根执行，退出码 **0**）：

  ```powershell
  Select-String -Path src\*.js -Pattern 'debts\.|translate\(' | ForEach-Object { $_.Filename + ":" + $_.LineNumber + ": " + $_.Line.Trim() }
  ```

  真实输出（节选）：

  ```
  client.js:498:     value = translate(key);
  client.js:8044: ... translate('tab.goal') ...
  client.js:8057: ... translate('tab.goal') ...
  ```

  （其余 `debts.` **零命中**。）
- **严重度：中**。`locale/en.json` 是一份**没人读的英文文案**；真正的英文用户看到的是硬编码中文。

### ③-8【中】面板的欠账标签常量与服务端白名单是「两份真相」（代码自承）

- **位置**：`src/client.js:1223-1225`（注释自承）、`src/client.js:1229-1250`（副本）、服务端白名单在 `src/debts.js`。
- **文案原文**（`src/client.js:1223-1225`）：

  ```
  // 这里的常量是**服务端 src/debts.js 的同款副本**（客户端产物是单文件，没有 import）
  // ……改一处就要改另一处：服务端那边是「白名单的唯一真相」，这边是「显示用的副本」
  ```

- **代码真实行为**：两份常量**各自维护**，没有构建期生成、没有一致性测试。服务端加一个欠账类型，客户端显示就缺一项（反之亦然）。
- **复现命令**（在插件仓根执行，退出码 **0**）：

  ```powershell
  Select-String -Path src\client.js -Pattern 'DEBT_KIND_LABELS' | ForEach-Object { "client.js:" + $_.LineNumber + ": " + $_.Line.Trim() }
  ```

- **严重度：中**（结构性风险）。同一个仓的 `src/injected-markers.js` 里写着「两份真相 = 同一个 bug 要修两次」的教训，这块却在**代码注释里明写着要改两处**。

### ③-9【低-中】`goal_accept` 唯一的可执行判据，它的正例命令换个目录就照抄失败

- **位置**：`src/tools.js:4582` 起的 description，正例写的是 `node --test plugins/dsh-goal-contract/test/panel.test.mjs`。
- **文案原文**：`src/tools.js:4582` 的 description 里「✓ 正例：node --test plugins/dsh-goal-contract/test/panel.test.mjs」。
- **代码真实行为**：这条路径是**相对工作区根**的。模型若此刻的工作目录是**插件仓根**（模型改插件代码时通常就在这里），照抄会直接失败：

  ```powershell
  # 在插件仓根执行
  node --test plugins/dsh-goal-contract/test/panel.test.mjs
  ```

  真实输出：

  ```
  node : Could not find 'plugins/dsh-goal-contract/test/panel.test.mjs'
  EXITCODE=1
  ```

  而同一个命令在**工作区根**执行是 122 个用例全过（退出码 0，见 Q3）。
- **复现命令**：同上（插件仓根，退出码 **1**）；对照命令（工作区根，退出码 **0**）：

  ```powershell
  Set-Location "C:\Users\Administrator\Documents\deepseek-harness\default-workspace"
  node --test plugins/dsh-goal-contract/test/panel.test.mjs
  ```

  真实输出尾部：`ℹ tests 122` / `ℹ pass 122` / `ℹ fail 0` / `EXITCODE=0`。
- **严重度：低-中**。判据本身成立，但**「可执行」的前提（cwd）没写**，照抄失败会被宿主判成「验收没做完」。

### ③-10【低-中】`dist` 与 `src` 的同步没有任何钩子，只能靠人工重建（本次审计期间真实发生了一次）

- **位置**：构建入口 `src/client.js:8202-8226`（`node src/client.js` 写盘；`--check` 只校验）；校验器 `src/client.js:8127-8142`；脚本 `scripts/check-client-build.mjs:26-27`、`:38-43`；`package.json` 的 `build:client` 脚本。
- **文案原文**：`scripts/check-client-build.mjs:38-43` 的失败输出 → 「[dsh-goal-contract] 客户端产物与源码不同步：<reason>（源哈希 <hash>）\n  → 请重跑：node src/client.js」；`src/client.js:8221-8225` → 「客户端产物与源码不同步：<reason> —— 请重新跑 npm run build:client」。
- **代码真实行为**：产物首行写的是**构建时**源码的 16 位 sha256（`src/client.js:8133` / `:8166-8167`，产物首行 `/* source-sha256: 43a463bf6687373d */`）。**没有 pretest / CI 钩子**把「改 src」和「重建 dist」绑在一起 —— 审计期间就撞上了这个窗口：22:26 我跑 `node scripts/check-client-build.mjs` 得到**退出码 1**（「产物首行的源哈希与当前源码对不上（源哈希 43a463bf6687373d）」），同时 `node --test test/panel.test.mjs` **退出码 1**（122 用例里 1 个红：「构建产物：已落盘、非空、且与当前源码同步」→ `AssertionError: 产物与源码不同步，请重新跑 npm run build:client`）；并行成员在 22:32:49 重建 dist 后，两个命令都变绿（退出码 0）。
- **复现命令**（在插件仓根执行）：

  ```powershell
  node scripts/check-client-build.mjs
  ```

  - 22:26（dist 未重建）：**退出码 1**，stderr → `[dsh-goal-contract] 客户端产物与源码不同步：产物首行的源哈希与当前源码对不上（源哈希 43a463bf6687373d）` + `  → 请重跑：node src/client.js`
  - 22:33（重建后）：**退出码 0**，stdout → `[dsh-goal-contract] 客户端产物与源码同步（源哈希 43a463bf6687373d）`
- **严重度：低-中**（本次是并行写入的瞬时态，不是仓库缺陷；但它证明「src 改了、产物没跟上」这个窗口真实存在且只有测试能兜住）。

---

## ④ 建议修法（按「一张单只干一件事」拆成可派活条目）

阈值按工作区 `AGENTS.md` 第 11 条：inScope 源码文件 ≤2、验收 ≤3 条、独立语义改动 1 处、verify ≤2 条。**下列 verify 命令本报告均未运行**（建议值，需执行者自己跑）。

| 单号 | 目标（一个语义改动） | inScope | 验收（≤3） | 建议 verify（≤2） |
|---|---|---|---|---|
| **A** | 修 `src/client.js:3015` 与 `dist/client.js:3021` 的陈旧注释：改成「面板那处**已**传 `{ nativeGoal }`；只有横幅那处传 `{ outcome, nativeGoal }`」，并把 `hasOwnProperty` 判据的理由补全（同时提醒：改 src 后必须重建 dist） | `src/client.js`、`dist/client.js`（产物随源码重建） | ① 注释里不再出现「面板那处…根本不传 sync」；② 注释与 `src/client.js:7233-7239` 的实际调用一致；③ 重建后 `check-client-build` 退出码 0 | `node scripts/check-client-build.mjs`<br>`node --test test/` |
| **B** | 统一 `goal_declare` / `goal_amend` 的 description 与代码：写明「**字段一个都没变 ⇒ 会被拒绝，修订号不变**」，并补一条可执行判据（例：先 `goal_history` 看上一次修订，逐项对比再决定 declare 还是 amend） | `src/tools.js` | ① 两个 description 都写明空修订会被拒；② 两者都给出「什么时候用/什么时候不用」；③ 给出可执行判据（一条命令 + 退出码口径） | `node --test test/`<br>自检：grep 两个 description 里都含「没有任何字段真的变化」 |
| **C** | 定口径并对齐：`src/rules.js:2898` 的闸提示 与 `src/tools.js:4792-4794` 的 goal_route description，二选一（要么闸改用 queue/skip，要么 description 去掉「只有这时才用得上」的限定） | `src/rules.js`、`src/tools.js` | ① 两处对「add 什么时候能用」的说法一致；② 闸的每一步都能在工具 description 里找到对应出口；③ 有回归测试锁住这层口径 | `node --test test/` |
| **D** | 修 `src/rules.js:2612-2622` 的「三选一」：按真实选项数改口径（普通态是四个：append/replace/queue/skip），且 `layers.action === 'add'` 时给出 `add` 出口而不是「三选一」 | `src/rules.js` | ① 理由文案里的选项数与 `src/rules.js:3643-3651` 一致；② `add` 情形的理由里出现 `add`；③ 有测试锁住这两条 | `node --test test/` |
| **E** | locale 口径统一（二选一）：① 把代码注册的 5 个 key（`tab.goal`/`sync.goal`/`sync.done`/`sync.unavailable`/`sync.lost`）补进 `locale/zh.json` + `locale/en.json`；并把面板欠账标签（`src/client.js:1229-1250`）改成走 locale key + 英文兜底；**或** ② 删掉没人读的 `debts.*` / `meta.*` 键并把英文文案放到真正被读的位置 | `src/client.js`、`locale/zh.json` + `locale/en.json`（若走②则只改 locale） | ① 英文界面下欠账标签不再是中文；② `locale/*.json` 里的每个 key 都有读取点（grep 可证）；③ 缺 key 时的兜底文案有测试覆盖 | `node --test test/`<br>grep 自检：`Select-String -Path src\*.js -Pattern 'debts\.'` 的命中数与 locale 键数一致 |
| **F** | 消灭「两份真相」：把面板的 `DEBT_KIND_LABELS` 等常量改为**从服务端白名单派生**（构建期生成）或加一条**一致性测试**（服务端枚举 vs 客户端副本不一致就红） | `src/client.js` + `src/debts.js`（或新增一条测试） | ① 两份常量不一致时测试会红；② 客户端不再需要人工同步；③ 注释里「改一处就要改另一处」这句被删掉或改成事实描述 | `node --test test/` |
| **G** | 修 `goal_accept` 正例命令的 cwd 依赖：改成 `node --test test/panel.test.mjs` 并写明「在插件仓根执行」，或在 description 里注明「相对工作区根」 | `src/tools.js` | ① description 里的每条示例命令在**明写的目录**下都能跑通（退出码 0）；② 有测试断言 description 里的命令路径存在 | `node --test test/`<br>自检：在插件仓根照抄示例命令，退出码须为 0 |
| **H** | 把「改 src → 重建 dist」变成**钩子**而不是靠人记得：在 `package.json` 里加 `pretest`（先 `node src/client.js` 再跑测试）或加一条 CI 步骤 | `package.json`、`scripts/` | ① 改了 src 不重建 dist 时，测试会**主动失败并提示重建**（而不是靠人先跑 check）；② `npm test` 一条命令覆盖重建 + 测试；③ 重建仍是幂等的（跑两次产物字节不变） | `node scripts/check-client-build.mjs`<br>`node --test test/` |
| **I** | 给 8 个「三无」工具补 description（按 `AGENTS.md` 第 16 条六条手法：时机 / 后果 / 正反例 / 可执行判据）：`goal_declare`、`goal_ack`、`goal_round`、`goal_milestone`、`goal_history`、`goal_complete`、`goal_debts`、`goal_status` | `src/tools.js` | ① 每个 description 都有「什么时候用 / 什么时候不用」；② 每个都有至少一条 ✓正例和一条 ✗反例；③ 每个都有可执行判据（命令 + 退出码口径） | `node --test test/` |

**建议顺序**：A → B → C → D → G → H → E → F → I。
（A 放最前：它就是本次缺陷的「传染源」；H 次之：它决定后面每一次改动会不会再次悄悄不同步。）

---

## Q3：`dist/client.js` 与 `src/client.js` 是否同步

**判定命令**（在插件仓根执行）：

```powershell
node scripts/check-client-build.mjs
```

判定机制：`src/client.js:8127-8142` 的 `checkClientArtifact()` 取**当前源码**的 sha256 前 16 位（`:8133`），再检查产物里是否含 `source-sha256: <hash>`（`:8137-8140`）；产物首行是构建时写下的同一个哈希（`:8166-8167`）。构建入口 `src/client.js:8202-8226`，`--check` 只校验不写盘。

**结论：当前是同步的（字节级一致），但没有钩子保证。**

- 22:26（并行成员改了 src、还没重建 dist）：**退出码 1**，stderr →
  `[dsh-goal-contract] 客户端产物与源码不同步：产物首行的源哈希与当前源码对不上（源哈希 43a463bf6687373d）` + `  → 请重跑：node src/client.js`
- 22:33（dist 于 22:32:49 重建后）：**退出码 0**，stdout →
  `[dsh-goal-contract] 客户端产物与源码同步（源哈希 43a463bf6687373d）`
- 字节级复核（临时脚本 `C:\Users\Administrator\AppData\Local\Temp\audit-dist-rebuild.mjs`，用 `writeClientArtifact` 把当前 src 构建到**临时目录**再与仓库 dist 比对，**没有写仓库**），退出码 **0**：

  ```
  REBUILD_HASH=43a463bf6687373d
  REBUILD_BYTES=459104
  DIST_BYTES=459104
  DIST_FIRST_LINE=/* source-sha256: 43a463bf6687373d */
  SHA256_DIST_FULL=SHA256_TMP_FULL=ac6174db668f994996998794c93a093d48494a2e1360277e512e9367c081ea98
  BYTE_IDENTICAL=true
  LINES_DIST=8088 LINES_REBUILD=8088
  DIFF_COUNT_SHOWN=0
  CRLF_DIST=0 CRLF_REBUILD=0
  ```

- 仓库自带测试在重建后全绿（`node --test plugins/dsh-goal-contract/test/panel.test.mjs`，工作区根，退出码 **0**）：`ℹ tests 122` / `ℹ pass 122` / `ℹ fail 0` / `EXITCODE=0`。
  （同一命令在 22:26、dist 未重建时是 **退出码 1**，红的是「构建产物：已落盘、非空、且与当前源码同步」→ `AssertionError: 产物与源码不同步，请重新跑 npm run build:client`。）

**结论**：dist 当前**不落后**于 src（字节级一致）；但**同步完全靠人工重建**，没有任何钩子把「改 src」和「重建 dist」绑在一起 —— 审计期间就真实出现过一次「src 已改、dist 未重建」的窗口，仓库自带测试直接把它抓红了。这正是建议单 **H** 要解决的。

---

## 查过但没问题的项（避免下次重复排查）

| 项 | 结论 | 依据 |
|---|---|---|
| `NO_CONTRACT_MESSAGE` 让模型「用 goal_ack 记录『这次是只读探索』」是否可行 | **可行** | `src/tools.js:2605` → `message: '这个会话本来就没有目标契约，所以不需要对账 —— 这次 goal_ack 视为成功'` |
| `goal_accept` 承诺的「宿主亲自跑命令、看退出码、0 才算完成」是否兑现 | **兑现** | `src/tools.js:1537-1560`（`checkEvidenceCommand`：空串/超长/黑名单拒）+ `src/tools.js:1632-1709`（`runEvidenceCommand` 走 `exec`，带 `timeout`/`maxBuffer`/`windowsHide`；黑名单拒跑 → exitCode 1 + errorCode `BLACKLISTED`）+ `src/tools.js:4540`/`4561` 的 `suspicious` 字段确实回填 |
| `goal_round` 承诺的「声称有进展但找不到证据 → 标 suspicious 并按 no-progress 计」是否兑现 | **兑现** | `src/tools.js:335`（schema）、`:359`（文案）、`:4540`/`:4561`（`suspicious: verdict.suspicious`） |
| `goal_accept` 正例里的测试文件是否存在 | **存在** | `plugins/dsh-goal-contract/test/panel.test.mjs`（157498 字节；`test/` 下共 96 个测试文件）。问题只在 cwd（见 ③-9） |
| `locale/*.json` 是否被宿主直接读取 | **未验证** | `src/` 内零读取点已确认；宿主是否按约定自读 locale 打包文件，本次**没有**验证手段，不下结论（已在 ③-7 里标注） |

---

## 本报告跑过的命令与真实退出码

| 命令 | 退出码 | 说明 |
|---|---|---|
| `node "C:\Users\Administrator\AppData\Local\Temp\audit-tools-dump.mjs"` | **0** | 输出 `TOOL_COUNT=14` / `GOAL_TOOL_NAMES_COUNT=14` / 14 个工具的完整 description |
| `node "C:\Users\Administrator\AppData\Local\Temp\audit-dist-rebuild.mjs"` | **0** | 字节级比对：`BYTE_IDENTICAL=true` |
| `node scripts/check-client-build.mjs`（22:26，dist 未重建） | **1** | 产物与源码不同步 |
| `node scripts/check-client-build.mjs`（22:33，重建后） | **0** | 产物与源码同步 |
| `node --test test/panel.test.mjs`（插件仓根，22:26） | **1** | 122 用例 121 过 1 红（产物与源码不同步） |
| `node --test plugins/dsh-goal-contract/test/panel.test.mjs`（工作区根，22:36） | **0** | 122 用例全过 |
| `node --test plugins/dsh-goal-contract/test/panel.test.mjs`（**插件仓根**，22:36） | **1** | `Could not find 'plugins/dsh-goal-contract/test/panel.test.mjs'` |
| `git show HEAD:src/client.js \| Select-String ...` | **0** | 核对 HEAD 的徽标/文案/调用行号 |
| `git diff -- src/client.js` / `git diff --stat` | **0** | 确认工作区的未提交改动不是本单所为 |
| `git status --porcelain` / `git log --oneline -3` | **0** | 确认 HEAD 与工作区状态 |
| 若干 `Select-String` 检索（tools.js / rules.js / client.js / locale） | **0** | 每条结论的行号来源 |

**本单没有运行过**任何会写仓库的命令：`node src/client.js`（会覆盖 `dist/client.js`）、`npm test`、`git add/commit`、任何写 `src/`、`test/`、`package.json`、`locale/` 的操作。临时脚本只落在 `C:\Users\Administrator\AppData\Local\Temp\`（`audit-tools-dump.mjs`、`audit-dist-rebuild.mjs`、`audit-report-check.mjs`、`tools-dump-utf8.txt`、`client-diff.txt`）。

---

## 交付时的 `git status --porcelain` 实况（供复核人逐条核对归属）

在插件仓根执行 `git status --porcelain`（真实，退出码 **0**），输出：

````text
 M dist/client.js
 M src/client.js
 M test/sync-button-lost.test.mjs
?? docs/audit-20261118-injection.md
?? docs/audit-20261118-promises.md
````

逐条归属（**本单只碰了最后一行那一个文件**）：

| 条目 | 归属 | 依据 |
|---|---|---|
| `?? docs/audit-20261118-promises.md` | **本单唯一产出** | 37136 字节 / 399 行 / 无 BOM；`node "C:\Users\Administrator\AppData\Local\Temp\audit-report-check.mjs"` 退出码 0，输出 `BYTES=37136 / BOM=false / LINES=399 / TOOL_TABLE_ROWS=14 / FINDING_COUNT=10 / CARD_COUNT=9 / CHINESE_OK=true` |
| ` M dist/client.js`、` M src/client.js`、` M test/sync-button-lost.test.mjs` | **并行成员**，不是本单 | `git diff --stat`（退出码 0）：这 3 个文件合计 353 insertions / 19 deletions；`dist/client.js` mtime = 2026-11-18 22:32:49（并行成员重建产物的时间戳），本单审计期间只读过它们 |
| `?? docs/audit-20261118-injection.md` | **并行成员**，不是本单 | 本单从未创建此文件（写入记录只有 `docs/audit-20261118-promises.md`） |

> 任务单验收写的是「`git status --porcelain` 只显示这一个新文件」。**在本单收口时该条无法字面成立**——同一工作区里另有并行成员同时在改这个仓（§0 已说明）。本单只能保证：**除 `docs/audit-20261118-promises.md` 之外，本单没有写过仓库里任何一个字节**；其余条目请复核人对照并行成员的交付自行核对归属。
