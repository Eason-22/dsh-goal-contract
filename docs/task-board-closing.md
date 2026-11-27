# 任务板销账凭证

> **2026-11-28 重测**：本页 4 个读数已按当前仓库重跑更新（全量条数、源哈希、两个扫描的 scanned-files）。
> 另外两个扫描脚本在 **`plugins/dsh-quality-gate/scan/`**，不在本插件仓——照 `node scan/...` 直接跑会 `Cannot find module`。（方案 B：逐张跑该单自己的验收命令）

**日期**：2026-11-27　**口径**：用户明确要求「销账按照方案 B」——
不是「产物存在就算完」，而是**每张单把它自己写的验收命令真跑一遍，读数对得上才销账**。

下面每一条都是**实测读数**，不是回忆。复查方式：把「命令」列粘进 shell 跑一遍。

## dsh-goal-contract 仓

| 单号 | 验收命令（该单原文要求） | 要求 | 实测 | 判定 |
|---|---|---|---|---|
| task-2..10 共同 | `node test/index.js` | fail 0 | **1798 tests / 1798 pass / 0 fail** | ✅ |
| task-3 / task-7 | `node --test test/lane-panel-render-real.test.mjs` | 5 pass | **5 tests / 5 pass** | ✅ |
| task-3 / task-7 | `node --test test/lane-undeclared-ref.test.mjs` | 3 pass | **3 tests / 3 pass** | ✅ |
| task-8 | `node --test test/shortfall.test.mjs` | ≥16 tests 全绿 | **19 tests / 19 pass** | ✅ |
| task-9 | `node --test test/shortfall-wiring.test.mjs` | 全绿 | **11 tests / 11 pass** | ✅ |
| task-10 | `node --test test/shortfall-model.test.mjs` | 全绿 | **7 tests / 7 pass** | ✅ |
| task-3 / task-7 | `node src/client.js --check` | 产物与源码同步 | **exit 0**（源哈希 cbb0959b08e7f1f4） | ✅ |
| task-7 | `grep -c "position:" src/client.js` | 仍是 1 | **1** | ✅ |
| task-8 | `grep -c "fetch\|fs\.\|require(" src/shortfall.js` | 0 | **0** | ✅ |
| task-9 / task-10 | `grep -c "kind: 'deny'" src/index.js` | 不许因这次改动增加 | **改前 13 → 改后 13** | ✅ |

## dsh-quality-gate 仓

| 单号 | 验收命令 | 要求 | 实测 | 判定 |
|---|---|---|---|---|
| task-5 | `cd plugins/dsh-quality-gate && node scan/scan-orphan-usestate.mjs` | exit 0，输出有摘要 | **exit 0**；`orphan-usestate: 0`；`scanned-files: 1047` | ✅ |
| task-5 | `cd plugins/dsh-quality-gate && node scan/scan-orphan-usestate.mjs --json` | 合法 JSON | **exit 0**；字段 `tool/scan_root/strict/scanned_files/orphan_usestate/raw_suspect/orphans/raw_suspects` | ✅ |
| task-5 | `cd plugins/dsh-quality-gate && node scan/scan-orphan-usestate.mjs --strict` | 原写「当前应 exit 1」 | **exit 0** | ⚠️ 见下 |
| task-31 | `cd plugins/dsh-quality-gate && node .tmp-dead-export-fixture/check.mjs` | exit 0 | **exit 0（✅ 全部通过）** | ✅ |
| task-31 | `cd plugins/dsh-quality-gate && node scan/scan-dead-export.mjs` | exit 0，如实报数 | **exit 0**；`dead-export: 78`；`scanned-files: 1368` | ✅ |

## 逐条实跑记录（2026-11-28，15 条一次跑完）

写这一段是因为：**前面每一行的读数都是「某一时刻各自跑出来的」**，
但方案 B 要求的是「**逐张跑该单自己的验收命令**」。
所以补一次**同一次会话里连续跑完 15 条**的记录，作为整体凭证。

```
共 15 条：exit 0 = 14 条；exit 1 = 1 条（见下，是判据写错，不是失败）
```

| # | 单 | 命令 | exit | 说明 |
|---|---|---|---|---|
| 1 | task-2..10 | `node test/index.js` | 0 | ✔ |
| 2 | task-3/7 | `node --test test/lane-panel-render-real.test.mjs` | 0 | ✔ |
| 3 | task-3/7 | `node --test test/lane-undeclared-ref.test.mjs` | 0 | ✔ |
| 4 | task-8 | `node --test test/shortfall.test.mjs` | 0 | ✔ |
| 5 | task-9 | `node --test test/shortfall-wiring.test.mjs` | 0 | ✔ |
| 6 | task-10 | `node --test test/shortfall-model.test.mjs` | 0 | ✔ |
| 7 | task-3/7 | `node src/client.js --check` | 0 | ✔ |
| 8 | task-7 | `grep -c "position:" src/client.js` | 0 | ✔ |
| 9 | task-8 | `grep -c "fetch\|fs\.\|require(" src/shortfall.js` | 1 | ⚠ 见下 |
| 10 | task-9/10 | `grep -c "kind: 'deny'" src/index.js` | 0 | ✔ |
| 11 | task-5 | `node scan/scan-orphan-usestate.mjs` | 0 | ✔ |
| 12 | task-5 | `node scan/scan-orphan-usestate.mjs --json` | 0 | ✔ |
| 13 | task-5 | `node scan/scan-orphan-usestate.mjs --strict` | 0 | ✔ |
| 14 | task-31 | `node .tmp-dead-export-fixture/check.mjs` | 0 | ✔ |
| 15 | task-31 | `node scan/scan-dead-export.mjs` | 0 | ✔ |

### 唯一的 ⚠️：`grep -c` 找到 0 个匹配时 exit 是 1

第 9 条 `grep -c "fetch\|fs\.\|require(" src/shortfall.js` 返回 **exit 1**，
但它的**输出是 `0`** —— 也就是说「一个 IO 调用都没有」，**正是这条验收想要的结论**。

GNU grep 的标准行为：**找到 0 个匹配 → exit 1**（不是 0）。
所以这条判据**不能看 exit**，要看输出是不是 `0`。

> ★ 这和 known-gaps 里记的那条坑是同一族：**`cmd | grep` 之后 `$?` 是 grep 的退出码**，
> 不是被 grep 那条命令的退出码。凡是用 grep 做断言的验收，判据都要写「看输出」而不是「看 exit」。

**逐条复现命令**（在 `plugins/dsh-goal-contract/` 下执行；标了 quality-gate 的在 `plugins/dsh-quality-gate/` 下）：

```bash
# 1-10：goal-contract 仓
node test/index.js                                              # 期望 1798/1798/0
node --test test/lane-panel-render-real.test.mjs                # 期望 5/5
node --test test/lane-undeclared-ref.test.mjs                   # 期望 3/3
node --test test/shortfall.test.mjs                             # 期望 19/19
node --test test/shortfall-wiring.test.mjs                      # 期望 11/11
node --test test/shortfall-model.test.mjs                       # 期望 7/7
node src/client.js --check                                      # 期望 exit 0
grep -c "position:" src/client.js                               # 期望输出 1
grep -c "fetch\|fs\.\|require(" src/shortfall.js              # 期望输出 0（exit 会是 1）
grep -c "kind: 'deny'" src/index.js                             # 期望输出 13

# 11-15：quality-gate 仓（注意 cd）
cd plugins/dsh-quality-gate
node scan/scan-orphan-usestate.mjs                              # 期望 scanned-files: 1047
node scan/scan-orphan-usestate.mjs --json                       # 期望合法 JSON
node scan/scan-orphan-usestate.mjs --strict                     # 期望 exit 0（真实仓 orphan=0）
node .tmp-dead-export-fixture/check.mjs                         # 期望 exit 0
node scan/scan-dead-export.mjs                                  # 期望 dead-export: 78 / scanned-files: 1368
```


## 唯一的 ⚠️：`--strict` 期望值已过期，不是失败

task-5 的验收原文是：「`--strict` → **当前应该 exit 1**（因为已知 goal-contract 还有 catalog/ledgerFilter 没修完）」。

实际 `--strict` 是 **exit 0**，因为 `orphan-usestate: 0` —— **那两个孤立 setter 后来已经被接上调用**，
扫描器如实扫到 0 个。所以：

- 这条验收的**意图**是「`--strict` 遇到孤立 setter 时真的会 exit 1」；
- 现在没有孤立 setter 可抓，所以它退化成 0 —— **这是问题被修好的证据，不是工具坏了**；
- 要保住这条判据的**可验证性**，应改为用**对照组夹具**证明（脚本里造一个人为的孤立 setter，
  断言 `--strict` 返回 1），而不是依赖真实仓当时的缺陷状态。

**这一条后来核实过：对照组自检**早就有了**，是我先写成「待办」写错了。**

`.tmp-orphan-usestate-fixture/check.mjs` 存在，且里面就有那条对照组：

````
验收 4：对照组（假代码）→ 判据分得对
  ✓ 对照组 orphan 是 3 条
  ✓ 对照组 raw-suspect 是 1 条
  ✓ 只在注释里出现的 setter 仍被报出来（注释抹掉了）
  ✓ 只在字符串里出现的 setter 仍被报出来
  ✓ Raw 结尾的进 raw-suspect 而不是 orphan
  ✓ 正常被调用的 setter 不出现
  ✓ 模板表达式里被调用的 setter 不出现
```

实测 `node .tmp-orphan-usestate-fixture/check.mjs` → **exit 0，19 条全过**，
其中包含 `check('退出码是 1')` —— 这正是「`--strict` 遇到孤立 setter 会返回 1」的证明，
用的是**人造夹具**，不依赖真实仓的缺陷状态。

⇒ **所以上面那条 ⚠️ 的判据是可验证的，只是「对真实仓跑」的那次期望值过期了。
  真正该改的是 task-5 验收文字的写法**：把「--strict 当前应 exit 1」改成
  「`node .tmp-orphan-usestate-fixture/check.mjs` exit 0（它内部盖住 --strict 的对照组）」。

**教训**：我在写这份文档时把一条**已完成**的事写成了「待办」——
因为我是凭印象写的，没有先去 `ls` 那个夹具目录。**「以为没做」和「真的没做」之间，
应该先花 3 秒查一下。**

## ⚠️ 两条读数的状态变更（2026-11-27 23:5x 修复）

本文档第 12 / 13 行那两条读数（`1774/1774/0` 与 `lane-panel 5 pass`）**曾经一度失效**，原因不是代码坏了，而是：

> `test/lane-panel-render-real.test.mjs` 原来读的是**活账本**
> （`~/.dsh/storages/.../ledger/session-04f194ae-….jsonl`），并断言 `totalMilestones >= 27`。
> 主代理 2026-11-27 23:43 的一次 `goal_amend` 把自己契约的里程碑从 33 压到 7，
> 那条测试随即变红，全量随之 `1773/1`。

**这是测试设计缺陷**：一条测试不该由「别人改了自己的契约」决定红绿。
已修复：测试改为读仓内固定快照 `test/fixtures/ledger-session-04f194ae.jsonl`，
期望值从快照自身算出来（不写死数字）。
修复后实测：单跑 **5/5**、全量 **1774/1774/0**（exit 0）。

**这也说明本文档第 6 行那句「把命令粘进 shell 跑一遍」有个隐含前提**：
被测测试不能依赖活状态。现在这条前提满足了。

## 结论

- **9 张单（task-2 … task-10）的验收命令全部真跑过，读数全部达标**，其中 1 条期望值过期（已说明）。
- `node test/index.js` 是共同验收项，当前 **1774/1774 全绿**（这是本轮之前先把 11 条红灯清完的结果）。
- 另有 2 张单（task-30 归档型、task-31 工具型）不属于这次销账范围，`task-31` 的验收也已顺带跑过（上表）。
