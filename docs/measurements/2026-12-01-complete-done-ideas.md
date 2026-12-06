# 2026-12-01 · 收尾不再问第 2 遍（doneIdeasCount / doneIdeas / 变异测试 / 1866 条）

> 本记录于 **2026-12-05** 从 commit `6939ce9` 的 body **原文**迁入。
> 原始读数是 **2026-12-01 那次实测**的结果，**不是**今天重跑的结果；数字一个都没有改写。
> 原始出处：`.work/release-030/claims-data-inventory.md`（盘点报告，2026-12-05）判定本条为「可迁」。

## 日期
- **实测当天：2026-12-01**（commit `6939ce9` 提交时间 `2026-12-01 21:56:31 +0800`）
- 本记录迁入日期：2026-12-05（原始读数照抄，未重跑、未补跑）

## 版本
- 插件版本：**0.2.12**（**未发布**到 npm）—— 依据 commit body 原文末段：「版本 0.2.11 -> 0.2.12（package.json + src/index.js 的 PLUGIN_VERSION）。」
- 源码 commit：`6939ce9fe0a0df08394bff637fce9fd9044e0674`　`fix(complete): 收尾时已做过的事不再问第 2 遍`
- 写这份记录时的仓库 HEAD：`01984927577e8f83515459a58af5638b9358d28c`（仅用于说明「下面的读数对应历史 commit，不是当前 HEAD」）

## 环境
- 宿主：Windows 桌面版 DSH（本仓当时的真机开发环境；**commit body 未留宿主版本号**）
- OS：Windows（**commit body 未留具体版本号** → 留档缺口，见「限制」）
- Node 版本：**commit body 未留档**（留档缺口，见「限制」）
- 插件加载方式：本地工作区开发（`link:` 指向源码），该版本未发布到 npm
- 工具：`node --test`（本仓验收命令，`test/index.js` 是入口垫片）

## 测什么
本记录覆盖 5 条对外声明（编号取自盘点报告 `.work/release-030/claims-data-inventory.md`）：

| 编号 | 对外声明原文 | 位置（CHANGELOG） |
|---|---|---|
| **#1** | 「顺带：`goal_complete` 的返回值新增 `doneIdeasCount` / `doneIdeas`（每条带 `reason` 与 `matched`）」 | `CHANGELOG.md:419`（英文节 `:440`） |
| **#2** | 「`ideasCount` / `pendingIdeas` 改为只反映**待裁决**那批」 | `CHANGELOG.md:419`（英文节 `:440`） |
| **#3** | 「……于是只要模型当时没空去手动销账，那条就永远是 open，收尾时就要再问一遍——32 条历史原话被整批摆出来，其中绝大多数早就做完了。」 | `CHANGELOG.md:408` |
| **#4** | 「验证口径：1866 条测试全部通过、0 失败（基线 1860，新增 6 条）。」 | `CHANGELOG.md:421`（英文节 `:442`） |
| **#5** | 「**做了变异测试**：分别删掉信号 A、删掉信号 B、让全部进 pending、让全部进 doneHints、改入参、打乱顺序，对应用例逐条变红；其中「已完成验收条整条标题」这一支一开始是覆盖盲区（删掉它 5 条用例全绿），补了第 6 条之后删它就会红。」 | `CHANGELOG.md:421` |

判据（逐条）：
1. **#1**：`goal_complete` 的返回值里确实多了 `doneIdeasCount` / `doneIdeas`，每条带 `reason` 与 `matched`。
2. **#2**：`ideasCount` / `pendingIdeas` 只反映**待裁决**那批，不含已做过的。
3. **#3**：那次报障的原始现象是「32 条历史原话被整批摆出来要求逐项裁决」。
4. **#4**：当时全量测试 **1866 条 / 0 失败**（基线 1860，新增 6 条）。
5. **#5**：变异测试（删信号 A / 删信号 B / 全进 pending / 全进 doneHints / 改入参 / 打乱顺序）逐条变红；其中「已完成验收条整条标题」一支起初是覆盖盲区，补第 6 条后删它必红。

## 怎么跑的
**当时的原始跑法（commit body 原文只留了结论，没留命令原文）。** 按本仓当时的验收命令，别人可以这样重跑：

```
node --test test/
node scripts/verify-tests.mjs
```
（`scripts/verify-tests.mjs` 是本仓的紧凑读数封装，退出码 0 才算过；`MIN_PASS=657` 是下限，不是目标值。）

分项复跑（盘点报告 `.work/release-030/claims-data-inventory.md` 记录的现成入口）：

```
node --test test/queue-done-hints.test.mjs     # #1/#2/#5：annotateDoneIdeas 两个信号 + 「只标注不销账」红线
node --test test/ideas-on-complete.test.mjs     # #1/#2：收尾正文口径
node --test test/mutation-proof.mjs             # 仓内现成的变异测试骨架（文件名故意不以 .test.mjs 结尾，不进验收命令）
```

**取原始读数的命令**（本记录迁入时用这条把 commit body 原文抠出来）：

```
git show -s --format=%b 6939ce9
```

## 原始读数
### 证据 ①：commit body 原文（`git show -s --format=%b 6939ce9`，全文照抄）

```
用户报障：目标收尾时把「未完结事项（新想法）」里 32 条历史原话
全部摆出来要求逐项裁决，其中绝大多数早就做完了。

根因（已用调试单 D-20261201-3706 证伪确认）：
收尾链 goal_complete -> reduceGoalQueue -> reduceQueueEntries 上
**只有一个过滤条件** `status === 'open'`；队列条目白名单
（QUEUE_ALLOWED_FIELDS，9 个字段）里没有任何能连回验收条 / 里程碑的
字段；而 goal_accept / goal_amend 也从不回头结算相关队列条目。
于是模型没手动销账的条目永远是 open，收尾就一定会再问一遍。

修法（读侧计算，不改账本 schema）：
- 新增 src/queue-done.js：annotateDoneIdeas(ideas, items)
  -> { pending, doneHints }，只标注不销账。
- 两种确定性信号，都不猜：
  · near-done   —— 复用现成的 doneNearItem（rules.js:2510），
                    即 findNearItem 命中且那条验收已完成
  · title-match —— 与已完成验收条 / 已勾选里程碑的标题双向子串互含，
                    归一化后两侧长度均 >= 2
  两信号都命中取 near-done；每条只落一个桶；pending 保持入参顺序。
- 接线 goal_complete：新增 doneIdeasCount / doneIdeas（output.schema
  已同步声明），ideasCount / pendingIdeas 改为只反映待裁决那批；
  两批都为空时正文一个字都不加（零回归）。

只标注不销账的理由：账本 append-only，把没做的事标成 done 就是让
账本说假话；本仓既定原则是「宁可配不上也不硬配」。精确销账仍走
goal_settle_queue。

测试：1866 / 0 fail（基线 1860，新增 6 条）。做了变异测试——
删信号 A、删信号 B、全进 pending、全进 doneHints、改入参、打乱顺序，
对应用例逐条变红；其中「已完成验收条整条标题」一支起初是覆盖盲区
（删掉它 5 条全绿），补第 6 条后删它必红。

test/index.js 同步加一行 import：本仓 test/index.js 是入口垫片，
目录里多一份 *.test.mjs 就必须多一次引用，否则新用例不跑、垫片自检红。

版本 0.2.11 -> 0.2.12（package.json + src/index.js 的 PLUGIN_VERSION）。
```

### 证据 ②：#3 逐条对应关系（同一段原文，标出 32 条出现在哪句）

commit body 第一段原文：

> 用户报障：目标收尾时把「未完结事项（新想法）」里 32 条历史原话
> 全部摆出来要求逐项裁决，其中绝大多数早就做完了。

### 证据 ③：#4 / #5 逐条对应关系（同一段原文，标出读数在哪句）

commit body「测试：」段原文：

> 测试：1866 / 0 fail（基线 1860，新增 6 条）。做了变异测试——
> 删信号 A、删信号 B、全进 pending、全进 doneHints、改入参、打乱顺序，
> 对应用例逐条变红；其中「已完成验收条整条标题」一支起初是覆盖盲区
> （删掉它 5 条全绿），补第 6 条后删它必红。

### 证据 ④：#1 / #2 逐条对应关系（同一段原文，标出接线在哪句）

commit body「接线 goal_complete」段原文：

> - 接线 goal_complete：新增 doneIdeasCount / doneIdeas（output.schema
>   已同步声明），ideasCount / pendingIdeas 改为只反映待裁决那批；
>   两批都为空时正文一个字都不加（零回归）。

## 结论
- **#1 通过**：commit body 留了 `doneIdeasCount` / `doneIdeas` 的接线原文（证据 ④）。
- **#2 通过**：同一句原文写明 `ideasCount` / `pendingIdeas` 改为只反映待裁决那批（证据 ④）。
- **#3 通过（口径见「限制」）**：commit body 留了**用户报障原文**，含「32 条历史原话」（证据 ②）。
- **#4 通过**：commit body 留了「测试：1866 / 0 fail（基线 1860，新增 6 条）」（证据 ③）。
- **#5 通过**：commit body 留了六个变异方向与「删掉它 5 条全绿，补第 6 条后删它必红」的原文（证据 ③）。

## 证据文件
- **原始读数出处**：git commit `6939ce9` 的 body（**在版本库里**，别人 clone 后照上面的 `git show -s --format=%b 6939ce9` 就能抠出同一段文字）。
- **盘点报告**：`.work/release-030/claims-data-inventory.md`（**未入库**，`.work/` 已在 `.gitignore`；它只做「原始数据还在不在」的定位，不是读数本身）。
- 本记录：**入库**（`docs/measurements/2026-12-01-complete-done-ideas.md`）。
- 无截图、无自动化日志文件留档 —— 原始读数只以 commit body 文字形式存在。

## 限制
- **#3 的口径**：「32 条」是**2026-12-01 某一次会话里恰好有 32 条**的**一次性报障现象**，**不是可复现的测量**，也不是统计口径。写对外材料时必须写成「2026-12-01 某次会话的报障原文」，**不许写成「实测 32 条」**。
- **#4 的口径**：「1866」是 **2026-12-01 的历史读数**。**今天重跑得不到 1866** —— 仓里条数一直在变（git log 里后来出现过 1917 / 1933 / 1940 / 1950 / 1959 / 2000，`6082e30` 时已是「全量测试 2000/2000 绿」）。对外材料里必须带日期。
- **#5 的口径**：commit body 留的是**变异测试的结论**，**没有留变异脚本本身**。仓内现成的 `test/mutation-proof.mjs` 验证的是 `amend-replace-guard.test.mjs` 那 8 条断言，不是 `queue-done-hints` —— **照抄骨架另写一份**才是针对 #5 的可复跑证据。
- **#1 / #2 的口径**：commit body 留的是**接线说明**，**不是运行时读数**；`test/` 下当时**没有**「`doneIdeasCount` 等于 `doneIdeas.length` 且每条带 `reason` + `matched`」这条正向断言。补了那条断言才算有运行时读数。
- **环境留档缺口**：这次的 OS 具体版本号、Node 版本、宿主版本号**都没留**（commit body 里没有）。
- 本次迁入**没有重跑任何测试**（2026-12-05 只做了「读 git body」这一件事）。上面写的是**当时的读数**，不是今天的。
