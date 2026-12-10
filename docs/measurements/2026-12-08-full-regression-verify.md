# t88 · V3 全量回归核验（独立复核）

> ⚠ **工具名口径修正（0.5.0 / t132，2026-12-10）**：本文件里出现的 `goal_contract` / `goal_item` / `goal_todo` / `goal_query` / `goal_claim`
> 都是 **0.4.0 时代的老工具名**。**原文照录、一个字未改**（它是当时的历史记录，改它就是伪造测量）。
> 0.5.0 起对外只有 **4 个工具 13 个动作**：`goal_lifecycle`（declare / amend / complete / status）、
> `goal_milestone`（add / accept / waive / list）、`goal_note`（add / list / settle）、`goal_ask`（ask / void）。
> 对照：`goal_contract(action:"amend")` → `goal_lifecycle(action="amend")`；`goal_contract(action:"add")` →
> `goal_milestone(action="add")`；`goal_item(action:"accept")` → `goal_milestone(action="accept")`；
> `goal_todo(action:"owe")` → `goal_note(action="add")`；`goal_todo(action:"settle")` → `goal_note(action="settle")`；
> `goal_query(what:"status")` / `what:"history"` → `goal_lifecycle(action="status")`；`what:"debts"` → `goal_note(action="list")`；
> `goal_claim` → **已删除**（对账语义并进 `goal_lifecycle` 的 declare / amend）。

- **任务**：t88 — V3：全量回归 + 面板结构 + dist 同步 + 7 工具不丢
- **验证者**：ver-1b（attempt `254328fe-996f-43ea-9ed7-29879b951ec4`）
- **工作树**：`plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e`
- **时间**：2026-12-08 22:50 – 23:00 (+08:00)
- **性质**：只跑测试与验收，**未改任何实现**（`src/**` / `test/**` / `package.json` 一字未动；唯一新增文件是本报告 + `.work/` 下的临时核验脚本，`.work/` 已在 `.gitignore` 里）
- **结论**：**通过**（5 条验收全中）。附 2 条非阻塞发现，见 §7。

---

## 0. 前置：工作树当时正在被并发写入（影响读数可信度，先说清）

第一次 `npm test` 跑出 **2 条红**，核查后确认**不是本轮重构引入的回归，是并发写文件撞上了测试运行**：

| 证据 | 读数 |
|---|---|
| `src/index.js` mtime | `2026-12-08 22:51:23.027` |
| 当时 `date -Iseconds` | `2026-12-08T22:51:23+08:00` |
| ⇒ | **文件正在被写的那一刻，正好是第一次全量跑的那一秒** |
| 第一次全量 | tests 2805 / pass 2802 / **fail 2** / skipped 1 |
| 失败① | `test/sentinel-runtime.test.mjs:177` 「适配器：活动回合 → idle-v2 round」 `3 !== 1` |
| 失败② | `test/sentinel-wiring.test.mjs:192` 「① 账本增量：模型这一轮只记了进展 ⇒ 算已处理，不提醒」 `1 !== 0` |

判为并发瞬时红的依据（三条互相独立）：

1. 失败② **单独重跑即绿**（`node --test test/sentinel-wiring.test.mjs` → tests 12 / pass 12 / fail 0），说明不是稳定回归；
2. 失败① 也单独重跑过 → 48 pass / 1 fail（当时 `src/detect-runtime.js` 还没被同事改完），随后同事在 **22:52:13** 改 `test/sentinel-runtime.test.mjs`、在 **22:55:58** 改 `src/detect-runtime.js`；
3. 加一道**静默窗口闸**：每 30s 扫一次 `src/*.js` + `test/*.test.mjs` + `test/index.js` + `dist/client.js` 的 mtime 指纹，连续 3 次不变（≈90s 静默）才开始收口全量 —— 22:57:42 达成静默。

> ★ 复现同一坑的做法（给后面收口的人）：**先等静默窗口，再跑全量**，否则读数会被并发写废掉。

---

## 1. 验收条一：npm test 退出 0、fail=0

### 命令

```
npm test
```

（= `node --test test/`）

### 收口读数（静默窗口内，**连跑两次结果一致**）

| 次 | tests | pass | **fail** | skipped | cancelled | todo | duration | 退出码 |
|---|---|---|---|---|---|---|---|---|
| 第 1 次（静默窗口后） | **2816** | **2815** | **0** | **1** | 0 | 0 | 43.9 s | **0** |
| 第 2 次（复跑） | **2816** | **2815** | **0** | **1** | 0 | 0 | 42.5 s | **0** |

**⇒ 收口基线：tests 2816 / pass 2815 / fail 0 / skipped 1 / 退出码 0。**

### 那 1 条跳过是什么

```
﹣ 真实 Cordis 里能挂载本插件 (0.2689ms) # 本机找不到 @deepseek-ai/cordis，跳过真实挂载
```

**环境跳过**（本机没装 `@deepseek-ai/cordis`），与 2528 项基线里那 1 条跳过**同类**，不是本轮新出现的。

### 计数漂移（提醒：别拿绝对数去卡别人）

```
2528（原始基线） → 2802（t59 登记完） → 2816（本次收口）
```

期间多任务并行加用例，绝对数会漂；**以本次 2816 为收口基线**。

---

## 2. 验收条二：check-client-build 退出 0

### 命令

```
node scripts/check-client-build.mjs
```

### 输出（原文）

```
[dsh-goal-contract] 客户端产物与源码同步（源哈希 8094d0748b1bab3a）：C:\...\dsh-d8193892-092e\dist\client.js
check-client-build exit=0
```

- **退出码 0** ✓
- **源哈希 `8094d0748b1bab3a`** —— 与 t80 报告里的哈希**逐字相同** ⇒ `src/client.js` 自 t80（19:45:43）之后**一个字节没变**。
- `dist/client.js` mtime 是 22:51:16（被重新构建过），但内容哈希不变 ⇒ 重建产物与源码一致，**dist 已同步**。

### 面板结构旁证（顺带核的，read-only）

- `src/client.js` mtime = `2026-12-08 19:45:43` —— t80 写完后再没被动过；面板三块（勾不上诊断区 / 检测器开关卡 / 偏差单展示）与「三列 / 输入行 / 铃铛」结构都在（`src/client.js` 里 `gb-dock-row-v2` / `[data-role="pending-bell"]` / `PENDING_BELL_ELEMENT_ID` 等锚点齐全）。
- 面板相关用例全绿，见 §4。

---

## 3. 验收条三：7 个工具名全在，且无意外新增

### 三条独立证据

**证据① 运行时真导入（`node --input-type=module`）**

```
DEFINED  ["goal_claim","goal_query","goal_todo","goal_lifecycle","goal_item","goal_contract","goal_ask"]
VISIBLE  ["goal_contract","goal_item","goal_lifecycle","goal_claim","goal_query","goal_todo","goal_ask"]
```

- `GOAL_TOOL_NAMES`（本插件**定义**了哪些）= **7 个**
- `GOAL_TOOL_NAMES_VISIBLE`（**真机暴露**给模型的）= **7 个**
- 两者**集合完全相同**（只有顺序不同）⇒ 定义与对外一致，没有「定义了但没暴露」也没有「暴露了但没定义」。

**证据② 源码里没有任何别的工具名**

```
$ grep -oE "name: '[a-z_]+'" src/tools.js | sort -u
name: 'goal_ask'      name: 'goal_claim'    name: 'goal_contract'
name: 'goal_item'     name: 'goal_lifecycle' name: 'goal_query'
name: 'goal_todo'
```

- `src/tools.js` 里**每一个 `name:` 都是这 7 个**，**没有一个非 `goal_` 的工具名**。
- 与 `git show HEAD:src/tools.js` 逐行对比：**同样是这 7 个、各出现 1 次** ⇒ **本次重构一个工具都没多、没少、没改名**。

**证据③ 宿主注册路径只取可见名单**

```js
// src/index.js:4536
tools: [...GOAL_TOOL_NAMES_VISIBLE],
```

且既有断言**逐字钉死**了「必须是 7 个」（不是本轮新加的）：

```
test/goal-contract.test.mjs:324  assert.equal(GOAL_TOOL_NAMES_VISIBLE.length, 7, '对外可见名单必须是 7 个（8 − 2 + 1）');
test/goal-item.test.mjs:266     assert.equal(GOAL_TOOL_NAMES_VISIBLE.length, 7, '对外可见名单必须是 7 个（8 − 2 + 1）');
```

⇒ **7 个工具名全在，无意外新增。**

---

## 4. 验收条四：旧测试全绿（panel / panel-pending / settings / dock / state-route / client）

### 命令（逐份单跑，取每份自己的计数）

```
node --test test/<file>.test.mjs
```

### 逐份读数（**全部 fail=0**）

| 用例文件 | tests | pass | fail | skipped | 归属 |
|---|---|---|---|---|---|
| `panel.test.mjs` | 154 | 154 | **0** | 0 | 面板主面板 |
| `panel-pending.test.mjs` | 34 | 34 | **0** | 0 | 面板未完结事项 |
| `sentinel-panel.test.mjs` | 21 | 21 | **0** | 0 | 面板新增三块（t56+t80） |
| `lane-settings-cards.test.mjs` | 11 | 11 | **0** | 0 | 设置页卡片 |
| `settings-disabled-states.test.mjs` | 5 | 5 | **0** | 0 | 设置页禁用态 |
| `dock-row-bell.test.mjs` | 16 | 16 | **0** | 0 | dock 行 / 铃铛 |
| `panel-onboarding-dock.test.mjs` | 8 | 8 | **0** | 0 | 引导 / dock |
| `state-route.test.mjs` | 77 | 77 | **0** | 0 | 状态路由 |
| `state-route-auth.test.mjs` | 5 | 5 | **0** | 0 | 路由鉴权 |
| `state-route-gate-ctx.test.mjs` | 4 | 4 | **0** | 0 | 路由闸 / ctx |
| `state-route-interrupt-upper.test.mjs` | 7 | 7 | **0** | 0 | 打断上层 |
| `client-boot.test.mjs` | 18 | 18 | **0** | 0 | 客户端启动 |
| `client-onboarding-hints.test.mjs` | 18 | 18 | **0** | 0 | 客户端引导提示 |
| **合计** | **378** | **378** | **0** | **0** | |

合并跑的一次（同样 fail=0）：

```
node --test test/panel.test.mjs test/panel-pending.test.mjs                    → tests 188 / pass 188 / fail 0
node --test test/lane-settings-cards.test.mjs test/settings-disabled-states.test.mjs \
       test/dock-row-bell.test.mjs test/panel-onboarding-dock.test.mjs \
       test/state-route.test.mjs test/state-route-auth.test.mjs \
       test/state-route-gate-ctx.test.mjs test/state-route-interrupt-upper.test.mjs \
       test/client-boot.test.mjs test/client-onboarding-hints.test.mjs           → tests 169 / pass 169 / fail 0
```

### 附：本次新增的 12 份用例也全绿

```
node --test test/accept-diagnosis.test.mjs test/acceptance-preflight.test.mjs test/deviation.test.mjs \
       test/sentinel-accept-precheck.test.mjs test/sentinel-activity.test.mjs test/sentinel-idle-v2.test.mjs \
       test/sentinel-injection-gate.test.mjs test/sentinel-message-state.test.mjs test/sentinel-panel.test.mjs \
       test/sentinel-replay.test.mjs test/sentinel-runtime.test.mjs test/sentinel-wiring.test.mjs
→ tests 286 / pass 286 / fail 0 / skipped 0
```

---

## 5. 验收条五：新增用例真登记（**按行判定**的证据）

### 为什么不能用垫片自检当证据

`test/index.js` 的垫片自检口径是 `/['"]\.\/([^'"]+\.test\.mjs)['"]/` —— **正则扫全文**，注释里提到文件名**也算**「被引用」⇒ **自检绿 ≠ 真登记**（假绿灯）。t59 已踩过这个坑并提醒过。

### 核验脚本（按行判定，只认行首是 `import` 语句的行）

- 脚本：`.work/t88-registration.mjs`（`.work/` 在 `.gitignore` 里，**不进仓库**）
- 命令：`node .work/t88-registration.mjs` ⇒ **退出码 0**

### 输出（原文）

```
=== 按行判定：test/index.js 登记核验 ===
目录里 *.test.mjs 份数: 218
真 import 行数（行首是 import 语句）: 219
真 import 去重后的份数: 218
漏登记（在目录里但没有真 import 行）: 0
多余登记（import 了但目录里没有）: 0
只在注释里被提到（垫片自检会误判成已登记）: 0

=== 相对 git HEAD 新增的 *.test.mjs: 12 份 ===
  IMPORTED  accept-diagnosis.test.mjs (test/index.js 第 468 行)
  IMPORTED  acceptance-preflight.test.mjs (test/index.js 第 469 行)
  IMPORTED  deviation.test.mjs (test/index.js 第 470 行)
  IMPORTED  sentinel-accept-precheck.test.mjs (test/index.js 第 474 行)
  IMPORTED  sentinel-activity.test.mjs (test/index.js 第 472 行)
  IMPORTED  sentinel-idle-v2.test.mjs (test/index.js 第 475 行)
  IMPORTED  sentinel-injection-gate.test.mjs (test/index.js 第 477 行)
  IMPORTED  sentinel-message-state.test.mjs (test/index.js 第 473 行)
  IMPORTED  sentinel-panel.test.mjs (test/index.js 第 481 行)
  IMPORTED  sentinel-replay.test.mjs (test/index.js 第 483 行)
  IMPORTED  sentinel-runtime.test.mjs (test/index.js 第 476 行)
  IMPORTED  sentinel-wiring.test.mjs (test/index.js 第 478 行)

结论: PASS
registration-check exit=0
```

**⇒ 新增用例真登记：漏登记 0 / 多余登记 0 / 只在注释里 0；12 份新增全部有真 import 行并给出行号。**

---

## 6. 全部跑过的命令（原文清单）

| # | 命令 | 结果 |
|---|---|---|
| 1 | `npm test`（第 1 次，并发写入中） | tests 2805 / pass 2802 / **fail 2** / skipped 1 → **并发瞬时红，见 §0** |
| 2 | `node --test test/sentinel-runtime.test.mjs` | 48 / 48 / 1 fail（同一时刻的并发态） |
| 3 | `node --test test/sentinel-wiring.test.mjs` | 12 / 12 / **0 fail** ⇒ 失败②单独重跑即绿 |
| 4 | 静默窗口闸（mtime 指纹轮询，连续 3 次不变） | 22:57:42 达成静默 |
| 5 | `npm test`（第 2 次，收口） | **2816 / 2815 / 0 / 1，退出码 0**，43.9 s |
| 6 | `npm test`（第 3 次，复跑） | **2816 / 2815 / 0 / 1，退出码 0**，42.5 s |
| 7 | `node scripts/check-client-build.mjs` | **退出码 0**，源哈希 `8094d0748b1bab3a` |
| 8 | `node --input-type=module -e "import('./src/tools.js')…"` | DEFINED 7 / VISIBLE 7，集合相同 |
| 9 | `grep -oE "name: '[a-z_]+'" src/tools.js` | 只有那 7 个 `goal_*`，与 HEAD 一致 |
| 10 | `git show HEAD:src/tools.js \| grep -oE "name: 'goal_[a-z_]+'"` | 同为 7 个，各 1 次 |
| 11 | `node --test test/panel.test.mjs test/panel-pending.test.mjs` | 188 / 188 / **0** |
| 12 | `node --test test/lane-settings-cards… test/client-onboarding-hints…`（10 份） | 169 / 169 / **0** |
| 13 | 逐份 `node --test test/<file>.test.mjs`（13 份，见 §4 表） | 378 / 378 / **0** |
| 14 | `node --test`（12 份新增用例，见 §4 附） | 286 / 286 / **0** |
| 15 | `node .work/t88-registration.mjs` | **退出码 0**，PASS |

---

## 7. 发现（均**非阻塞**，不需要打回实现）

### F-1（提醒，不是回归）工作树并发写入会让全量读数失真

第一次全量 2 条红的根因是**同事正在写 `src/index.js` / `src/detect-runtime.js`**。已加静默窗口闸绕开。**建议收口前也走一遍静默闸**，否则收口基线可能拿到一条假红。

### F-2（既有债，非本轮引入）`test/index.js` 里有一份**重复 import**

```
DUPLICATE_IMPORT goal-change-gate.test.mjs (lines 96 & 226)
```

- `git show HEAD:test/index.js` 里**同样是 96 与 226 两行** ⇒ **既有债，本次重构没引入**。
- 无害：ESM 模块缓存 ⇒ 该文件只执行一次，**不影响测试计数**（2816 与 219 行 import 的关系自洽）。
- 但它恰好是「按行判定」能抓、而垫片自检抓不到的那一类 ⇒ 建议将来顺手删掉第 96 行那一行（**本单不改**，`test/**` 在本单禁改范围内）。

### F-3（环境）那 1 条 skip 是环境缺 `@deepseek-ai/cordis`

与 2528 项基线同类，不是本轮新引入。

---

## 8. 收口基线（供队长收口时直接引用）

```
npm test              ⇒ tests 2816 / pass 2815 / fail 0 / skipped 1 / 退出码 0（连跑两次一致，约 42–44 s）
check-client-build    ⇒ 退出码 0（源哈希 8094d0748b1bab3a，dist 与 src 同步）
工具名                ⇒ 7 个，DEFINED 与 VISIBLE 集合相同，与 git HEAD 逐字相同，无新增
旧测试                ⇒ panel/panel-pending/settings/dock/state-route/client 13 份共 378 项，0 失败
新增用例登记          ⇒ 目录 218 份 / 真 import 219 行（去重 218）/ 漏登记 0 / 多余 0 / 只在注释 0 / 12 份新增全部有真 import 行
```

**验收结论：5 条验收全部通过 ⇒ t88 可标记 completed。**
