# 2026-12-06 · 发版前文档对齐这一批的守卫与整仓测试读数（task-150）

> 本记录只记一件事：**「对外说明与实测记录对齐」这一批（只改文档，不改代码）的三道守卫与整仓测试的真实读数**。
> 本轮**一个字代码都没改**：`src/**`、`test/**`、`dist/**`、`locale/**` 全部未动；写区只有 `README.md`、`README.en.md`、`CHANGELOG.md`、`docs/measurements/`、`docs/platform-matrix.md`。
> **本记录里没有「真机功能读数」** —— 今天那批界面与记账改动的真机读数在 `2026-12-06-hosted-web-task146-batch.md`、`2026-12-06-hosted-web-task149-drawer-width-height.md`、`2026-12-06-promise-capture-after-task142.md`、`2026-12-06-ledger-source-backfill-real-host.md` 里，不在本记录重复。

## 日期

2026-12-06（Asia/Shanghai），文档对齐这一批的收尾验证。

## 版本

- 插件：`dsh-goal-contract`，`package.json` version **0.3.0**（**尚未发布**；npm 上最新仍是 0.2.11）
- 被测源码 commit：HEAD = `ccb05521f3a3f763ca0da46bdad16e6e1ed1226c`（「修复：不再往会话日志写自定义事件」）
- **本批改动未提交**：`src/` `test/` `dist/` `locale/` 的改动在工作树里已改未提交（不是本单干的）。本单只改了对外说明与 `docs/measurements/`、`docs/platform-matrix.md`。

## 环境

| 项 | 值 |
|---|---|
| 宿主类型 | **Windows 桌面版 DSH**（本单只跑仓库内的命令，**不碰任何宿主进程**） |
| OS | Windows **10.0.19045**（`process.platform=win32`，`process.arch=x64`） |
| Node | **v24.22.1** |
| 插件加载方式 | **`link:` 软链**（`C:\Users\Administrator\.dsh\profiles\desktop\node_modules\dsh-goal-contract` → 仓库工作区） |
| 仓库根（跑命令的目录） | `C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract` |
| 命令通道 | `ops_bash`（Windows 上的 MSYS Bash） |

**本轮没有动任何宿主**：没有重启 DSH、没有碰用户正在用的桌面版 DSH、没有碰 WSL 里 5601 那个托管实例（那一轮的读数在别的记录里）。

## 测什么

三条判据，逐条写清「预期什么、怎么算对」：

1. **记录字段自检守卫必须全过** —— `node docs/measurements/check-records-fields.mjs` 必须退出码 0，且输出里出现「全部通过：N 份记录字段齐，20 条声明都有归属，2 条限定原文都在」。
2. **读数句守卫必须全绿** —— `node --test test/measurements-claims.test.mjs` 必须 `fail 0`；判据是 `README.md` / `README.en.md` / `CHANGELOG.md` 里每一句带读数的句子都能对上一份 `docs/measurements/` 记录。
3. **整仓测试** —— `node --test test/` 必须跑完并读到 `tests` / `pass` / `fail` / `cancelled` / `skipped` / `todo` 六个计数；**本单的验收标准是「文档改动没有让任何一条原本绿的守卫变红」**，不是「整仓全绿」（整仓有两条**本单开工前就红**的用例，见 §原始读数）。

## 怎么跑

命令原文（仓库根目录执行，别人照着能重跑）：

```bash
# ① 记录字段自检守卫
node docs/measurements/check-records-fields.mjs

# ② 读数句守卫
node --test test/measurements-claims.test.mjs

# ③ 整仓
node --test test/
```

## 原始读数

### ① 记录字段自检守卫 —— **过**（退出码 0）

```
docs/measurements/ 下待检记录 31 份（README.md 是模板本身，不检）

=== 一、字段检查 ===
  OK   2026-12-06-doc-align-full-suite.md  (9/9 字段齐)
  OK   2026-12-06-promise-capture-eval.md  (9/9 字段齐)
  OK   2026-12-06-promise-capture-realmachine.md  (9/9 字段齐)
  …（其余 28 份同样 9/9 字段齐）

=== 二、20 条声明编号 -> 归属记录 ===
  OK   #1  ->  2026-12-01-complete-done-ideas.md
  …（20 条全部有归属）

=== 三、限定原文检查 ===
  OK   #22  「不是已证实的结论」出现在：2026-12-04-body-card-not-rendered.md
  OK   #18  「不是通用指标」出现在：2026-12-03-ledger-shard-scan.md

全部通过：31 份记录字段齐，20 条声明都有归属，2 条限定原文都在。
```

### ② 读数句守卫 —— **全绿**（`fail 0`）

```
  README.md：收 26 句读数句，26 句有出处 / 0 句没出处
  README.en.md：收 20 句读数句，20 句有出处 / 0 句没出处
  CHANGELOG.md：收 84 句读数句，84 句有出处 / 0 句没出处
  自检：当前 130 句读数句，130 句有出处 / 0 句没出处（(c) 不看这个数字 —— 判据恒不恒真靠下面的变异自检证明）
✔ ★ 读数句守卫：README.md 里带读数的句子必须能对上一份 docs/measurements/ 记录
✔ ★ 读数句守卫：README.en.md 里带读数的句子必须能对上一份 docs/measurements/ 记录
✔ ★ 读数句守卫：CHANGELOG.md 里带读数的句子必须能对上一份 docs/measurements/ 记录
✔ ★ 读数句守卫 · 判据自检：判据没写窄、也没写成恒真
ℹ tests 4
ℹ pass 4
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
```

### ③ 整仓 `node --test test/` —— **两条红，且这两条在动手改文档之前就已经红了**

改文档**之前**（本单开工前跑的第一次整仓）：

```
ℹ tests 2394
ℹ pass 2392
ℹ fail 2
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 39432.2535
（进程退出码 1）
```

改文档**之后**（本单收尾复跑）：

```
ℹ tests 2394
ℹ pass 2392
ℹ fail 2
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 39392.1307
（进程退出码 1）
```

**两次的 `tests / pass / fail` 三个计数逐字相同，失败用例名逐字相同** —— 本单（只改文档）对整仓的**净影响 = 0 条新增失败、0 条修复**。

**两条红的原文（逐字）**：

```
test at test\universality.test.mjs:261:1
✖ ★ 通用性：src/ 里不许出现任何具体生态名（源码零耦合，上架硬要求） (12.9538ms)
  AssertionError [ERR_ASSERTION]: ★ src/client.js 里出现了具体生态名「dsh-secret-vault」——上架要求「认形状不认名字」：用 send_message / *_task 这类通用后缀判断，不要写死某家插件的全名（那样换个生态就废了）
      at TestContext.<anonymous> (file:///C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/test/universality.test.mjs:266:20)

test at test\goal-cache-background.test.mjs:683:1
✖ ★ task-100 ③：提问入口在收到**零参数**通知后出现（goal_ask 挂问题 ⇒ 不刷新页面就出现入口） (3.6362ms)
  AssertionError [ERR_ASSERTION]: ★ 第一拍还没有待答问题 ⇒ 不渲染
  + actual - expected
  + {
  +   children: [
  +     {
  +       children: [
  +         {
  +           children: [
  +             {
  +               children: [
  +                 {
  +                   children: [],
  +                   props: {
  +                     'data-role': 'pending-questions',
  +                     style: {
  +                       display: 'contents'
  +                     }
  +                   },
  +                   type: 'div'
  +                 }
  +               ],
  +               props: {
  +                 type: 'button'
  +               },
  +               ...
  +             }
  +           ],
  +           ...
  +         }
  +       ]
  +     }
  +   ]
  - null
      at TestContext.<anonymous> (file:///C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/test/goal-cache-background.test.mjs:730:16)
```

**这两条红的归属（如实说明，不在本单的处理范围内）**：

- 第一条（`test/universality.test.mjs`）：断言的是 `src/client.js` 里出现了具体生态名 `dsh-secret-vault`。**这是源码问题，不是文档问题**，本单只改文档、不许改 `src/**`。
- 第二条（`test/goal-cache-background.test.mjs:730`）：断言「第一拍还没有待答问题 ⇒ 不渲染」，而当前实现**渲染了**铃铛壳（`data-role="pending-questions"` / `display:contents`）。这正是今天这批改动的一部分 —— 实测记录里明确写「0 条待答时铃铛仍在、不消失」（见 `docs/measurements/2026-12-06-hosted-web-task149-drawer-width-height.md` 判据⑩：`bellPresentAtZero: true`、`bellZeroHasNoBadge: true`）。**这条断言与今天这批改动的新行为直接冲突**，但改断言属于改 `test/**`，本单不许动 —— 已交主代理裁决。

## 结论

| 判据 | 结论 | 一句话依据（读数） |
|---|---|---|
| ① 记录字段自检守卫 | **过** | 退出码 0；「全部通过：31 份记录字段齐，20 条声明都有归属，2 条限定原文都在」 |
| ② 读数句守卫 | **全绿** | `tests 4 / pass 4 / fail 0`；README.md 26 句、README.en.md 20 句、CHANGELOG.md 84 句读数句全部有出处，合计 130 句、0 句没出处 |
| ③ 整仓测试 | **跑完，但不是全绿** | 改文档前后都是 `tests 2394 / pass 2392 / fail 2 / cancelled 0 / skipped 0 / todo 0`，退出码 1；两条红在改文档之前就已存在，改文档前后逐字相同 |

**本单（只改文档）对整仓的净影响 = 0 条新增失败、0 条修复。**

## 证据文件

**已入库**：

| 文件 | 是什么 |
|---|---|
| `plugins/dsh-goal-contract/docs/measurements/2026-12-06-doc-align-full-suite.md` | 本记录 |

**未入库**（本机临时目录，不进 npm 包）：

| 文件 | 是什么 |
|---|---|
| `%TEMP%/dsh-t150/full-suite-before.txt` | 改文档**之前**的整仓原始 stdout（`tests 2394 / pass 2392 / fail 2`） |
| `%TEMP%/dsh-t150/full-suite-after.txt` | 改文档**之后**的整仓原始 stdout（同上，计数逐字相同） |
| `%TEMP%/dsh-t150/guard1-after.txt` | `check-records-fields.mjs` 的原始 stdout |
| `%TEMP%/dsh-t150/guard2-after.txt` | `measurements-claims.test.mjs` 的原始 stdout |
| `%TEMP%/dsh-t150/claims-before.txt` | 改文档之前的读数句逐句清单（119 句，全部有出处） |
| `%TEMP%/dsh-t150/claims-after.txt` | 改文档之后的读数句逐句清单（130 句，全部有出处） |
| `%TEMP%/dsh-t150/list-claims.mjs` | 生成上面两份清单的脚本（判据与 `test/measurements-claims.test.mjs` 逐字一致，只读，不改仓库） |

## 限制

1. **本记录只覆盖「命令跑出来的读数」，不覆盖任何功能读数**。今天那批界面与记账改动的功能读数（宽度跟随、高度不顶出可见区、位置对调、提交只管当前一条、铃铛复位、助手本、引用不记、补来源、去重豁免）在 `2026-12-06-hosted-web-task146-batch.md`、`2026-12-06-hosted-web-task149-drawer-width-height.md`、`2026-12-06-promise-capture-after-task142.md`、`2026-12-06-ledger-source-backfill-real-host.md` 里。
2. **整仓不是全绿**：两条红是**本单开工前就存在的**，本单没有让任何一条变红，也没有把任何一条修好 —— 修它们要改 `src/**` / `test/**`，不在本单写区（见 §原始读数里逐字贴出的断言原文）。
3. **本记录只跑了仓库内的 Node 命令**：没有重启 DSH、没有碰桌面版 DSH、没有碰 WSL 5601 那个托管实例、没有任何浏览器自动化。
4. **`duration_ms` 每次跑都不一样**（这一轮两次整仓分别 39432.2535 与 39392.1307 毫秒），引用时以 `tests / pass / fail` 三个计数为准。
5. **「31 份记录」含本记录自己**（`check-records-fields.mjs` 会把 `docs/measurements/` 下除 `README.md` 模板外的所有 `.md` 都算进去）。
