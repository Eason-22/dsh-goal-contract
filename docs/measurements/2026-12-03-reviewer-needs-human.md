# 2026-12-03 · 二审第三档「得你来定」不占补证次数 + 不按连续次数自动升级（0.2.15）

> 本记录于 **2026-12-05** 从 commit `6082e30` 的 body **原文**迁入，并附**两处当天（2026-12-05）新做的只读核对读数**。
> 原始读数是 **2026-12-03 那次实测**的结果，**不是**今天重跑的结果；数字一个都没有改写。

## 日期
- **实测当天：2026-12-03**（commit `6082e30` 提交时间 `2026-12-03 23:49:09 +0800`）
- 本记录迁入日期：2026-12-05（原始读数照抄，未重跑测试；另做了两条**只读**核对，见「原始读数」证据 ④⑤）

## 版本
- 插件版本：**0.2.15** —— 依据 commit body 首行：「0.2.15 二审三档 + 「等你拍板」停住（按用户裁定只认主动判不了）」。**未发布**到 npm。
- 源码 commit：`6082e309456972c6ea029f4bfcefa33c205575fe`　`0.2.15 二审三档 + 「等你拍板」停住（按用户裁定只认主动判不了）`
- 写这份记录时的仓库 HEAD：`01984927577e8f83515459a58af5638b9358d28c`（读数对应历史 commit，不是当前 HEAD）

## 环境
- 宿主：Windows 桌面版 DSH —— commit body 留了一条宿主侧读数：「宿主侧四个文件哈希与源码逐一相同（重启后核对）。」
- OS：Windows（**commit body 未留具体版本号** → 留档缺口）
- Node 版本：**commit body 未留档**
- 插件加载方式：本地工作区开发（`link:` 指向源码），未发布到 npm
- 二审（critic）跑在宿主侧模型路由上

## 测什么
本记录覆盖 2 条对外声明（编号取自盘点报告 `.work/release-030/claims-data-inventory.md`）：

| 编号 | 对外声明原文 | 位置（CHANGELOG） |
|---|---|---|
| **#16** | 「\| **得你来定** \| 证据本身是描述型/主观型，机器判不出真伪 \| **目标停在「等你拍板」**，不占补证次数、**不再空跑烧 token** \|」 | `CHANGELOG.md:211` |
| **#17** | 「**一句话说清边界**：「得你来定」只认二审自己说「这件事机器判不了」，**不按「连续几次证据不够」自动升级**——后者会推翻「补证 2 次也不硬锁死、换条新证据可以继续试」这条口子。」 | `CHANGELOG.md:216-217` |

判据：
1. **#16**：二审判成 `needs-human`（「机器判不了」）时，目标**停在「等你拍板」**并**停止空跑**：① **不占补证额度**；② **不再空跑烧 token**（跳过要花钱的模型判定）。
2. **#17**：主链**只认二审主动说的 `needs-human`**；**不按「连续 2 次 insufficient 自动转人档」**——`escalateAfterInsufficient` 这个纯函数**保留但不得接进主链**（`src/` 内除定义处外零调用点）。

## 怎么跑的
**当时的验收命令（commit body 只留了结论，没留命令原文）**：

```
node --test test/
```

分项复跑（盘点报告 `.work/release-030/claims-data-inventory.md` 记录的现成入口）：

```
node --test test/ledger-waiting-human.test.mjs    # #16：纯函数，零模型依赖
node --test test/auto-check.test.mjs              # #16：:138「判不了的 → 算待核对，不算还有活可做」
```

**#17 的一致性核对（当天新做的只读核对，2026-12-05）**：

```
grep -rn 'escalateAfterInsufficient' src/
grep -n 'needs-human' .work/t40/README-audit.md
```

**取原始读数的命令**：

```
git show -s --format=%b 6082e30
```

## 原始读数
### 证据 ①：commit body 原文（`git show -s --format=%b 6082e30`，全文照抄）

```
用户两次拍板定口径：
1. 二审说「机器判不了」时，目标停在「等你拍板」并停止空跑（不占补证额度、不再烧 token）。
2. 否决「连续 2 次 insufficient 自动转人档」——那会推翻 2026-11-22 定的
   「补证 2 次也不硬锁死、换条新证据可以继续试」。只认二审主动说的判不了。

改动：
- critic.js：REVIEWER_VERDICTS 加第三档 needs-human；提示词删掉「拿不准必须选
  insufficient」，改三档口径并给出判别消歧；JSON 模板带第三档。
  escalateAfterInsufficient 保留为纯函数但不接主链。
- ledger.js：WAITING_HUMAN_MARK / waitingHumanReasonOf / waitingHumanOf（纯函数）。
  不新增账本 kind、不动状态白名单。剥离标记时连分隔符一起剥（端到端抓到冒号残留）。
- tools.js：handleAccept 单条/多证据两条分支都加 needs-human 分流——记 pause、
  不写 reject、不写 accept；输出 schema 补 waitingHuman / waitingHumanReason。
- index.js：回合收尾在自动核对后、空转判定前确定性检查「等你拍板」，disarm 原生
  目标并 return，跳过要花钱的模型判定；写审计 why=waiting-human。PLUGIN_VERSION 同步。
- client.js：设置页二审卡片补「每次约 1100-1800 token」。

实测与验证：
- 全量测试 2000/2000 绿。
- 盲测 12 题（pass 3 / insufficient 6 / needs-human 3），题目不含答案：
  三个独立模型各判一遍 36/36；再用插件真实提示词原文判同样 12 题 12/12；合计 48/48。
- 端到端真实链路：二审说 needs-human 时返回 waitingHuman:true，账本 pause 1 条、
  reject 0 条、accept 0 条，读侧 waiting:true。
- 宿主侧四个文件哈希与源码逐一相同（重启后核对）。

顺带纠正上一份交接文档的统计：全量扫 2856 个账本分片实测打回 1462 次，其中
1232 次（84.3%）是证据命令本身跑不过，二审说证据不够只有 202 次（13.8%）。
下一轮主线应是「证据命令写错时提前拦」，不是继续加二审档位。
```

### 证据 ②：#16 的口径原文（用户拍板口径，commit body 第一段）

> 1. 二审说「机器判不了」时，目标停在「等你拍板」并停止空跑（不占补证额度、不再烧 token）。

### 证据 ③：#16 的端到端真实链路读数（commit body「实测与验证」段，逐字摘出）

> - 端到端真实链路：二审说 needs-human 时返回 waitingHuman:true，账本 pause 1 条、
>   reject 0 条、accept 0 条，读侧 waiting:true。

### 证据 ④：#17 的口径原文（commit body 第一段第 2 条 + 改动清单，逐字摘出）

> 2. 否决「连续 2 次 insufficient 自动转人档」——那会推翻 2026-11-22 定的
>    「补证 2 次也不硬锁死、换条新证据可以继续试」。只认二审主动说的判不了。

```
  escalateAfterInsufficient 保留为纯函数但不接主链。
```

### 证据 ⑤：2026-12-05 当天新做的只读核对读数（**本记录迁入时新跑**，不是历史读数）

命令与输出（MSYS Bash，仓库根目录）：

```
$ grep -rn 'escalateAfterInsufficient' src/
src/critic.js:1042:export function escalateAfterInsufficient({ verdict, consecutiveInsufficient = 0 } = {}) {
```

⇒ **`src/` 内除定义处外零调用点** —— 与 commit body 的「保留为纯函数但不接主链」一致。

```
$ grep -n 'needs-human' .work/t40/README-audit.md
50:| 38 | 已知局限「二审只做记录、不做拦截」 | 只记录、不拦截 | **已过时**（0.2.15 起二审三档）：insufficient → 记 reject + 失败返回（里程碑不写账本）；needs-human → `waitForHuman` 记「等你拍板」停住；异常时降级 `verdict:'pass'` | src/critic.js:793-864；src/tools.js:6415-6445、6669-6675 | ⚠️ **不一致（已改）** |
51:| 39 | 二审三结论（pass / insufficient / needs-human） | 三档 | `REVIEWER_VERDICTS = ['pass','insufficient','needs-human']`；主链**只认二审主动判的 needs-human**，不按「连续 2 次不够」自动升级 | src/critic.js:793、957-1010；src/tools.js:6423-6431 | ✅ 一致 |
```

⇒ 仓库自审那一行的结论是「**✅ 一致**」。
★ **行号漂移提示**：盘点报告里引的是 `.work/t40/README-audit.md:39`；**2026-12-05 当天读到的物理行号是 51**（该行自己的第一列仍写「39」）。**判据是引用的原文，不是行号。**

## 结论
- **#16 通过（口径 + 端到端读数三样都在）**：
  - 用户拍板口径（证据 ②）
  - 机制（commit body 改动清单：「index.js：回合收尾在自动核对后、空转判定前确定性检查「等你拍板」，disarm 原生目标并 return，跳过要花钱的模型判定；写审计 why=waiting-human。」）
  - 端到端读数（证据 ③：`waitingHuman:true`、账本 `pause 1 条 / reject 0 条 / accept 0 条`、读侧 `waiting:true`）
- **#17 通过**：
  - commit body 的「否决自动升级」段（证据 ④）
  - 仓库自审的一致性结论「✅ 一致」（证据 ⑤）
  - `grep -rn 'escalateAfterInsufficient' src/` 只有定义处、**零调用点**（证据 ⑤）

## 证据文件
- **原始读数出处**：git commit `6082e30` 的 body（**在版本库里**；`git show -s --format=%b 6082e30` 可抠出同一段文字）。
- **仓库自审**：`.work/t40/README-audit.md`（**未入库**，`.work/` 已 gitignore）。
- **盘点报告**：`.work/release-030/claims-data-inventory.md`（**未入库**，只做定位，不是读数本身）。
- 本记录：**入库**（`docs/measurements/2026-12-03-reviewer-needs-human.md`）。
- **没有截图、没有盲测题目原文留档、没有账本导出留档** —— 原始读数只以 commit body 文字形式存在。

## 限制
- **#17 的「仓内有反证」是一条需要更正的判断**：盘点报告指出 `test/critic-three-verdicts.test.mjs:64` 断言 `escalateAfterInsufficient({verdict:'insufficient', consecutiveInsufficient:2}) === 'needs-human'` —— **这不构成反证**：那个函数被**故意保留成纯函数**，断言的是「这个纯函数自己怎么算」，**不是**「生产链会调用它」。**「`src/` 内零调用点」这条 grep 读数才是 #17 的直接证据。**
- **盲测 48/48 那组读数**：commit body 留了结论，**但没有留存可复跑脚本**（题目 + 插件提示词原文 + 判定口径都没留档）。要复现得重建一遍。
- **#16 缺一条断言**：「判为 `needs-human` 时**不消耗补证次数 / 不进升级计数**」当时没有钉住。
- **commit body 里没有留宿主版本号、OS 版本、Node 版本**。
- **同一条 body 末段的账本分片读数（2856 / 1462 / 84.3% / 13.8%）属于另一条声明（#18），单独记在 `docs/measurements/2026-12-03-ledger-shard-scan.md`。**
- 本次迁入**没有重跑全量测试、没有重跑盲测**（2026-12-05 只做了「读 git body」+ 两条只读 grep）。
