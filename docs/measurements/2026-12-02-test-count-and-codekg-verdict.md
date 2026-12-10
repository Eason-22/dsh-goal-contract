# 2026-12-02 · 全量测试 1917 / 0 fail 与 CodeKG verdict=ok / unexpected_count=0

> ⚠ **工具名口径修正（0.5.0 / t132，2026-12-10）**：本文件里出现的 `goal_contract` / `goal_item` / `goal_todo` / `goal_query` / `goal_claim`
> 都是 **0.4.0 时代的老工具名**。**原文照录、一个字未改**（它是当时的历史记录，改它就是伪造测量）。
> 0.5.0 起对外只有 **4 个工具 13 个动作**：`goal_lifecycle`（declare / amend / complete / status）、
> `goal_milestone`（add / accept / waive / list）、`goal_note`（add / list / settle）、`goal_ask`（ask / void）。
> 对照：`goal_contract(action:"amend")` → `goal_lifecycle(action="amend")`；`goal_contract(action:"add")` →
> `goal_milestone(action="add")`；`goal_item(action:"accept")` → `goal_milestone(action="accept")`；
> `goal_todo(action:"owe")` → `goal_note(action="add")`；`goal_todo(action:"settle")` → `goal_note(action="settle")`；
> `goal_query(what:"status")` / `what:"history"` → `goal_lifecycle(action="status")`；`what:"debts"` → `goal_note(action="list")`；
> `goal_claim` → **已删除**（对账语义并进 `goal_lifecycle` 的 declare / amend）。

> 本记录于 **2026-12-05** 从 **5 段 git commit body 原文**迁入。
> 原始读数是 **2026-12-02 / 2026-12-03 那几次实测**的结果，**不是**今天重跑的结果；数字一个都没有改写。

## 日期
- **实测当天：2026-12-02**（`2526891` `2026-12-02 01:16:05 +0800`、`22682e0` `2026-12-02 01:48:45 +0800`、`acd17cb` `2026-12-02 01:39:48 +0800`、`50de1cb` `2026-12-02 01:11:16 +0800`）
- 另有一段读数在 **2026-12-03**（`2423e9a` `2026-12-03 13:53:54 +0800`，带 CodeKG run id）
- 本记录迁入日期：2026-12-05（原始读数照抄，未重跑、未补跑）

## 版本
- 插件版本：这一批属于 **0.2.13**（`2526891` body 原文：「版本号 0.2.12 → 0.2.13（package.json + src/index.js 两处，保持相等）」）。**该版本未发布**到 npm。
- 源码 commit（**5 段 body 各自的 commit**）：
  - `252689115756d099fd19561c8ddcb152f1ffe092`　`docs(release): 0.2.13 — README 工具表换成 6 个入口，版本号与 CHANGELOG 对齐`
  - `22682e09d6642b35255a6d9291e9cd6fecb50442`　`fix(claim): 合并闸那条路不再丢用户写的 reason，账本 from 跟新入口对齐`
  - `acd17cb97d2f1de28c0fa4b8e084e41c20b8b9b2`　`fix(copy): 模型能读到的拒绝文案改指新入口（补 A-6 最后一层）`
  - `50de1cb5542ecd12f70665f0ced890f4e3163393`　`feat(tools): goal_contract 合并 amend + route（6 组入口的第 6 组，收官）`
  - `2423e9ad6799c6ae74cf22c8dd005a4ae3380423`　`收尾：把「完全不带 action 必须失败」锁进测试 + 删两个死常量`
- 写这份记录时的仓库 HEAD：`01984927577e8f83515459a58af5638b9358d28c`（读数对应历史 commit，不是当前 HEAD）

## 环境
- 宿主：Windows 桌面版 DSH（**commit body 未留宿主版本号**）
- OS：Windows（**commit body 未留具体版本号** → 留档缺口）
- Node 版本：**commit body 未留档**
- 插件加载方式：本地工作区开发（`link:` 指向源码），未发布到 npm
- CodeKG 图谱与快照**不在仓内**（在本机 `~/.dsh/storages/dsh-codekg/graphs/`），但工具随时能重建

## 测什么
本记录覆盖 2 条对外声明（编号取自盘点报告 `.work/release-030/claims-data-inventory.md`）：

| 编号 | 对外声明原文 | 位置（CHANGELOG） |
|---|---|---|
| **#8** | 「6 组每组单独一次提交，CodeKG 每次 `verdict=ok / unexpected_count=0`」 | `CHANGELOG.md:396` |
| **#10** | 「- `node --test plugins/dsh-goal-contract/test/` → **1917 / 0 fail**」 | `CHANGELOG.md:395` |

判据：
1. **#8**：每一组单独提交后跑 CodeKG 收口（`codekg_workflow(action="finish", run_id=…)`），结论必须是 `verdict=ok` 且 `unexpected_count=0`。
2. **#10**：当时全量验收命令 `node --test plugins/dsh-goal-contract/test/` 的结果是 **1917 条通过 / 0 失败**。

## 怎么跑的
**当时的验收命令（CHANGELOG 声明里写明的那条，#10 的原文）**：

```
node --test plugins/dsh-goal-contract/test/
```

本仓等价入口（commit body 只留了结论、没留命令原文）：

```
node --test test/
node scripts/verify-tests.mjs          # 紧凑读数，退出码 0 才算过（MIN_PASS=657 是下限，不是目标）
node scripts/ci-run-tests.mjs          # CI 包装，失败行打 GitHub 注解
```

**CodeKG 收口流程（#8，盘点报告记录的现成入口）**：

```
codekg_workflow(action="start",  repo=…)   # 拍基线，拿 run_id
codekg_workflow(action="finish", run_id=…)  # 收口，看 verdict / unexpected_count / freshness
```

**取原始读数的命令**：

```
git show -s --format=%b 2526891
git show -s --format=%b 22682e0
git show -s --format=%b acd17cb
git show -s --format=%b 50de1cb
git show -s --format=%b 2423e9a
```

## 原始读数
### 证据 ①：`2526891` body 末段原文（**#10 + #8**）

```
测试 1917 / 0 fail。CodeKG verdict=ok / unexpected_count=0。
```

### 证据 ②：`22682e0` body 末段原文（**#10 + #8**，另一条独立留档）

```
测试 1917 / 0 fail。CodeKG verdict=ok / unexpected_count=0。
```

### 证据 ③：`acd17cb` body 末段原文（**#10 + #8**，第三条独立留档）

```
测试 1917 / 0 fail（独立复跑）。verdict=ok / unexpected_count=0。
```

### 证据 ④：`50de1cb` body 末段原文（**#10 + #8**，第四条独立留档，且带 freshness）

```
测试 1917 / 0 fail（基线 1903，新增 14 条）。断言强度只增不减。

CodeKG verdict=ok / unexpected_count=0 / freshness=fresh。
```

### 证据 ⑤：`2423e9a` body 末段原文（**#8** 的第 5 条留档，**带 CodeKG run id**）

```
全量 1933/1933 绿；CodeKG run 20261203-055217-758078 verdict=ok，freshness=fresh。
```

### 证据 ⑥：#10 声明里的命令原文（CHANGELOG 声明行）

> - `node --test plugins/dsh-goal-contract/test/` → **1917 / 0 fail**

## 结论
- **#8 通过**：**5 段独立 commit body** 各自留了 `verdict=ok / unexpected_count=0`（证据 ①–⑤），其中 `50de1cb` 与 `2423e9a` 还留了 `freshness=fresh`，`2423e9a` 留了 **run id `20261203-055217-758078`** ⇒ 可反查。
- **#10 通过**：**4 段独立 commit body** 各自留了「测试 1917 / 0 fail」（证据 ①–④），其中 `50de1cb` 补了「基线 1903，新增 14 条」。

## 证据文件
- **原始读数出处**：git commit `2526891` / `22682e0` / `acd17cb` / `50de1cb` / `2423e9a` 的 body（**都在版本库里**）。
- CodeKG 图谱 / 快照：**未入库**（在本机 `~/.dsh/storages/dsh-codekg/graphs/`，可重建）。
- **盘点报告**：`.work/release-030/claims-data-inventory.md`（**未入库**，只做定位，不是读数本身）。
- 本记录：**入库**（`docs/measurements/2026-12-02-test-count-and-codekg-verdict.md`）。
- **没有测试日志原件、没有 CodeKG 结论卡截图留档** —— 原始读数只以 commit body 文字形式存在。

## 限制
- **「1917」是 2026-12-02 的历史读数，重跑得不到这个数。** 当前仓条数已变（git log 里后来出现过 1933 / 1940 / 1950 / 1959 / 2000，`6082e30` 时已是「全量测试 2000/2000 绿」）。**对外材料里必须带日期**（「2026-12-02 实测」）。
- **「1917」是「通过条数 / 失败条数」的压缩写法**，commit body **没有留 `node --test` 的原始输出**（没有 `ℹ tests 1917 / ℹ pass 1917 / ℹ fail 0` 那几行），也没留退出码。严格说这**不是**完整命令输出，而是人写的结论行。
- **#8 的「6 组每组单独一次提交」**：**6 段 CodeKG 留档都在** —— 6 组入口合并确实是 6 次单独提交，每组自己的提交说明里都留了 CodeKG 结论（判据是 commit body 原文）：第 1 组 `822ada9` 留档 `verdict=truncated`，body 原文（按原文换行合并成一行）：「测试 1867 / 0 fail。CodeKG verdict=truncated（429 条 > 200 显示上限），但 unexpected_count=0、范围栏 0、意图栏 0 —— 408 条是 moved_unchanged（handleContractClaim 提出后其后符号整体位移），不是实质改动。」；第 2–6 组 `aef2efa` / `3224fee` / `5cb3454` / `8212d60` / `50de1cb` 各自留档 `verdict=ok / unexpected_count=0 / freshness=fresh`，body 原文：「CodeKG verdict=ok / unexpected_count=0 / freshness=fresh。」。**6 段都在，其中 5 段 `verdict=ok`、第 1 段 `verdict=truncated`**（那 1 段的 `unexpected_count=0`，不是越界改动）—— 不是「只有 5 段留档、第 6 段没有留档」。本记录证据 ①–⑤ 里的 `2526891` / `22682e0` / `acd17cb` / `2423e9a` 是**另外 4 段独立留档**（与这 6 次提交不重叠），证据 ④ 的 `50de1cb` 就是第 6 组那次提交。
- CodeKG 图谱与快照**不在版本库里**，用户 clone 后**无法核对历史那 5 张结论卡**（工具可重建，但重建的是**当前**图的结论，不是 2026-12-02 那次的）。
- commit body 里**没有留宿主版本号、OS 版本、Node 版本**。
- 本次迁入**没有重跑测试、没有重跑 CodeKG**（2026-12-05 只做了「读 git body」这一件事）。
