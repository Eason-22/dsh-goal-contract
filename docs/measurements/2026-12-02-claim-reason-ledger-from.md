# 2026-12-02 · `goal_claim` 合并闸不再丢用户写的 reason（账本 `from` 跟新入口对齐）

> ⚠ **工具名口径修正（0.5.0 / t132，2026-12-10）**：本文件里出现的 `goal_contract` / `goal_item` / `goal_todo` / `goal_query` / `goal_claim`
> 都是 **0.4.0 时代的老工具名**。**原文照录、一个字未改**（它是当时的历史记录，改它就是伪造测量）。
> 0.5.0 起对外只有 **4 个工具 13 个动作**：`goal_lifecycle`（declare / amend / complete / status）、
> `goal_milestone`（add / accept / waive / list）、`goal_note`（add / list / settle）、`goal_ask`（ask / void）。
> 对照：`goal_contract(action:"amend")` → `goal_lifecycle(action="amend")`；`goal_contract(action:"add")` →
> `goal_milestone(action="add")`；`goal_item(action:"accept")` → `goal_milestone(action="accept")`；
> `goal_todo(action:"owe")` → `goal_note(action="add")`；`goal_todo(action:"settle")` → `goal_note(action="settle")`；
> `goal_query(what:"status")` / `what:"history"` → `goal_lifecycle(action="status")`；`what:"debts"` → `goal_note(action="list")`；
> `goal_claim` → **已删除**（对账语义并进 `goal_lifecycle` 的 declare / amend）。

> 本记录于 **2026-12-05** 从 commit `22682e0` 的 body **原文**迁入。
> 原始读数是 **2026-12-02 那次真机复现**的结果，**不是**今天重跑的结果；数字与字段值一个都没有改写。

## 日期
- **实测当天：2026-12-02**（commit `22682e0` 提交时间 `2026-12-02 01:48:45 +0800`）
- 本记录迁入日期：2026-12-05（原始读数照抄，未重跑、未补跑）

## 版本
- 插件版本：commit body 未直接写版本号；该提交属于 **0.2.13** 这一批（`2526891` 同日 body 记「版本号 0.2.12 → 0.2.13」）。**该版本未发布**到 npm。
- 源码 commit：`22682e09d6642b35255a6d9291e9cd6fecb50442`　`fix(claim): 合并闸那条路不再丢用户写的 reason，账本 from 跟新入口对齐`
- 写这份记录时的仓库 HEAD：`01984927577e8f83515459a58af5638b9358d28c`（读数对应历史 commit，不是当前 HEAD）

## 环境
- 宿主：Windows 桌面版 DSH（**commit body 未留宿主版本号**）
- OS：Windows（**commit body 未留具体版本号** → 留档缺口）
- Node 版本：**commit body 未留档**
- 插件加载方式：本地工作区开发（`link:` 指向源码），未发布到 npm
- 真机复现方式：调用插件的 `goal_claim` 工具，然后读账本落的那一条

## 测什么
本记录覆盖 1 条对外声明（编号取自盘点报告 `.work/release-030/claims-data-inventory.md`）：

| 编号 | 对外声明原文 | 位置（CHANGELOG） |
|---|---|---|
| **#7** | 「`goal_claim` 走合并闸那条路时，用户写在 `reason` 里的理由不再被静默丢弃，账本 `from` 也改成新入口名」 | `CHANGELOG.md:384` |

判据：
1. 调 `goal_claim({reason:'测试理由', repo:...})`（**只给 `reason`，不带 `note`**）后，账本那一条的 `from` 必须是**新入口名** `goal_claim`（不是旧名 `goal_contract_claim`）。
2. 账本那一条的 `reason` 必须是**用户写的原文**（不是兜底文案）。
3. 修复前能复现这个缺陷（否则说明没测到东西）。
4. 修完那批全量测试仍绿、CodeKG 收口干净。

## 怎么跑的
**真机复现路径（commit body 原文，步骤照抄）**：

```
goal_claim({reason:'测试理由', repo:...})      # 只给 reason，不带 note
→ 读账本，看新落那一条的 from / reason 字段
```

**当时的验收命令**（本仓命令；commit body 只留了结论「测试 1917 / 0 fail」，没留命令原文）：

```
node --test test/
```

**取原始读数的命令**：

```
git show -s --format=%b 22682e0
```

## 原始读数
### 证据 ①：commit body 原文（`git show -s --format=%b 22682e0`，全文照抄）

```
## 欠账查出来的真缺陷
`goal_claim` 有两路：没 repo 走纯对账（`handleAck`）、给了 repo 走合并闸
（`handleContractClaim`）。合并闸那段是从 `goal_contract_claim` 原样搬过来的，
**搬的时候把它的字段口径一起搬来了**：

```js
from: 'goal_contract_claim',
reason: String(input?.note ?? '已对账（goal_contract_claim）'),
```

而 `goal_claim` 的**必填**字段是 `reason`（沿用 `goal_ack` 的名字），
`note` 只是可选的口头备注。后果：
1. 用户写在 `reason` 里的理由**被静默丢弃**，账本里只剩一句兜底；
2. `from` 写的是**已下线的旧工具名**，审计时看不出到底是谁记的。

真机复现：`goal_claim({reason:'测试理由', repo:...})` 不带 note，
账本落 `from=goal_contract_claim / reason="已对账（goal_contract_claim）"`。

## 改法
取值顺序 `reason` → `note` → 兜底（老调用方只给 note 的仍然工作），
`from` 改成 `'goal_claim'`。**历史条目里的旧值原样保留，不迁移**（账本只追加）。

测试 1917 / 0 fail。CodeKG verdict=ok / unexpected_count=0。
```

### 证据 ②：#7 的真机读数（修复**前**，上引原文末段逐字摘出）

> 真机复现：`goal_claim({reason:'测试理由', repo:...})` 不带 note，
> 账本落 `from=goal_contract_claim / reason="已对账（goal_contract_claim）"`。

⇒ 修复前读数：`from=goal_contract_claim`、`reason="已对账（goal_contract_claim）"`（用户写的「测试理由」被静默丢弃）。

### 证据 ③：修复后的字段口径（commit body「## 改法」段原文）

> 取值顺序 `reason` → `note` → 兜底（老调用方只给 note 的仍然工作），
> `from` 改成 `'goal_claim'`。**历史条目里的旧值原样保留，不迁移**（账本只追加）。

### 证据 ④：同一条 commit body 里的测试 / CodeKG 读数（原文）

> 测试 1917 / 0 fail。CodeKG verdict=ok / unexpected_count=0。

（`1917 / 0 fail` 与 `verdict=ok / unexpected_count=0` 的完整记录见 `docs/measurements/2026-12-02-test-count-and-codekg-verdict.md`。）

## 结论
- **#7 通过（修复前的缺陷已真机复现并留了读数）**：commit body 留了真机复现的**字段值原文**（`from=goal_contract_claim` / `reason="已对账（goal_contract_claim）"`），也留了改法（`from` 改成 `'goal_claim'`、取值顺序 `reason` → `note` → 兜底）。
- 同批的测试与 CodeKG 读数（1917 / 0 fail、verdict=ok）见同日的另一份记录。

## 证据文件
- **原始读数出处**：git commit `22682e0` 的 body（**在版本库里**；`git show -s --format=%b 22682e0` 可抠出同一段文字）。
- **盘点报告**：`.work/release-030/claims-data-inventory.md`（**未入库**，`.work/` 已 gitignore；只做定位，不是读数本身）。
- 本记录：**入库**（`docs/measurements/2026-12-02-claim-reason-ledger-from.md`）。
- **没有截图、没有账本导出文件留档** —— 原始读数只以 commit body 文字形式存在。

## 限制
- 原始读数**只留了修复前**的复现值；**修复后的账本条目没有单独留档**（body 只写了改法，没有贴修完再跑一次的账本输出）。
- **`test/` 下当时没有正向断言**钉住「`goal_claim` 带 repo 时账本条目的 `from === 'goal_claim'` 且 `reason` 取用户原文」。补了那条断言才算有自动化读数。
- commit body 里**没有留宿主版本号、OS 版本、Node 版本**。
- 本次迁入**没有重跑测试、没有再调一次 `goal_claim`**（2026-12-05 只做了「读 git body」这一件事）。
