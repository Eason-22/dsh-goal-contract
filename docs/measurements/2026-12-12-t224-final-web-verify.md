# 2026-12-12 · t224 最终真机复验（HEAD 82517a0）

- **任务**：t224 / t225 —— 冻结字节上的最终真机复验：四块用户可见行为、错误回执六条路、归属规则版线索、面板、13 动作回归。
- **字节**：HEAD `82517a0105dc14bc807e169c4aee035ea5aec561`（`fix(0.5.0): note 读失败不再抛宿主 + 扫描器补裸 await（棘轮基线）；report 闸区分声明与记录；recentAccept 读序修正（同批 25 句 A2 78.9%→100%）`）。
- **本单写区**：本文档（`docs/measurements/`）；`src` / `test` / `scripts` 全程零改动（见 §7 窗口核对）。

## 结论（先说结果）

- **四块 + 六条路 + 13 动作**：13 条判据全过（0 失败）。
- **归属规则版**：4 条判据全过（0 失败）——**「刚完成那条」线索在真机上亮了**（conf=0.85，线索原文见 §4）。
- **同一批 25 句冻结样本**：挂对 **19** ｜挂错 **0** ｜漏挂 **0** ｜该不挂却挂 **0**；A2（挂对÷应挂）**19/19 = 100.0%**，A1（挂对÷全部）19/25 = 76.0%。⇒ **≥80% ⇒ 保留**（与 t203 的 78.9% 相比，修掉读取顺序后 A2 到 100%）。
- **验收命令** `node --test test/behavior-contract-matrix.test.mjs` ⇒ **17/17 通过，退出码 0**。

## 1. 字节与环境

- **实例重启**：旧 pid **806982**（起于 2026-12-12 01:24:00）→ 杀 `dsh web` 由守护循环重拉 → 新 pid **874264**（2026-12-12 02:27:30 起），02:27:37 就绪。加载的字节 = profile 软链指向本 worktree。
- **开工 `lock --task t224`**（司律要求）：
  ```
  验证窗口已锁：HEAD 82517a0105dc｜2026-12-11T18:27:16.273Z｜t224 最终真机复验（HEAD 82517a0）
  当时的工作区指纹：e3b0c44298fc1c14
  本单起点已拍：.work/task-base.json（单号 t224｜HEAD 82517a01｜当时已脏 0 个文件属别的单）
  ```
  （指纹 `e3b0c44298fc1c14` = 空串的 sha256 ⇒ 当时工作区**零改动文件**。）
- **`check:env`**（本仓入口是 `node scripts/close-out.mjs env`；脚本里**没有** `check:env` 这个子命令，如实说明）：
  ```
  本次模型配置：抽取 siliconflow/Qwen/Qwen3-8B（强度 low）｜评审 opencode-go/deepseek-v4.1-flash（强度 low）
  实例 profile：desktop（来自 DSH_PROFILE）
  收口结论：环境一致（与基准逐项相符）—— 本轮结论可作依据。
  ```
- **13 个关键源文件 sha256（开工 = 收尾，Windows 与 WSL 两侧逐字相同）**：

| 文件 | sha256 |
|---|---|
| src/index.js | `861a1f2f906a09907ff6584e0eb45ac484cc0317aa962a0f5dc3287460ab38ae` |
| src/tools.js | `336b3e8f7e67eff08102556717c65299a259e0af6a5100a0c7e3a5a0b1de4c3f` |
| src/client.js | `beefc98e3ee8f24902593c3d5a4f429b4fd329536235d58574a65243d1dd06ee` |
| src/ledger.js | `37a4b6d7b5fb4f516f6444081aea8eb7ec61f13ef692fba9948e4da8a48715a2` |
| src/notes.js | `d1d9ef90f3b9a33b06a49ca43bf0ed843f88784d37253fdb5bd5217c367f8c71` |
| src/debts.js | `b0aaa03afcd6478d46cf174c264e7ac8d5dd9e31da3cdd837a4f772d11152ba7` |
| src/rules.js | `2be36a55c9d1983499da3a9f56fa5aa5add425a0090636b24b37beba34541711` |
| src/critic.js | `33b1e71b64ed337f3f5053618d5b603fac49d8203e1d16d14bee6fd7d6178b98` |
| src/accept-precheck.js | `7f9ddbed48dc17b20ab9d3f8e69953882c8dcda2f100c35abb0880e8ffbe79da` |
| src/state-route.js | `790bd0aeb4ae7d8e54dffc5d1e87056d821c693471bf01c279cde119011ff842` |
| src/projection.js | `95e015a76625f75ecba63581e3deca27aaf48a24b165ab9f72ad5f4dc8a7cccf` |
| src/goal-card.js | `f06c61f737fee3230a1522a94eb0e62e41e854c504a872928080258823b7fde9` |
| src/plan.js | `2af5bf5bb4db0f5069b10b7203a36879f63464b805c1428c2a6e4539f3961d43` |

### 1.1 两侧 sha256sum 原始输出（逐条对照）

**WSL 侧**（实例 profile 软链路径 `/home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract`，`/mnt/c/.../worktrees/dsh-080c1904-94df`）：

```
resolved: /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-080c1904-94df
861a1f2f906a09907ff6584e0eb45ac484cc0317aa962a0f5dc3287460ab38ae  src/index.js
336b3e8f7e67eff08102556717c65299a259e0af6a5100a0c7e3a5a0b1de4c3f  src/tools.js
beefc98e3ee8f24902593c3d5a4f429b4fd329536235d58574a65243d1dd06ee  src/client.js
37a4b6d7b5fb4f516f6444081aea8eb7ec61f13ef692fba9948e4da8a48715a2  src/ledger.js
d1d9ef90f3b9a33b06a49ca43bf0ed843f88784d37253fdb5bd5217c367f8c71  src/notes.js
b0aaa03afcd6478d46cf174c264e7ac8d5dd9e31da3cdd837a4f772d11152ba7  src/debts.js
2be36a55c9d1983499da3a9f56fa5aa5add425a0090636b24b37beba34541711  src/rules.js
33b1e71b64ed337f3f5053618d5b603fac49d8203e1d16d14bee6fd7d6178b98  src/critic.js
7f9ddbed48dc17b20ab9d3f8e69953882c8dcda2f100c35abb0880e8ffbe79da  src/accept-precheck.js
790bd0aeb4ae7d8e54dffc5d1e87056d821c693471bf01c279cde119011ff842  src/state-route.js
95e015a76625f75ecba63581e3deca27aaf48a24b165ab9f72ad5f4dc8a7cccf  src/projection.js
f06c61f737fee3230a1522a94eb0e62e41e854c504a872928080258823b7fde9  src/goal-card.js
2af5bf5bb4db0f5069b10b7203a36879f63464b805c1428c2a6e4539f3961d43  src/plan.js
```

**Windows 侧**（worktree 根，收尾时再算一次，与开工时逐字相同）：

```
861a1f2f906a09907ff6584e0eb45ac484cc0317aa962a0f5dc3287460ab38ae  src/index.js
336b3e8f7e67eff08102556717c65299a259e0af6a5100a0c7e3a5a0b1de4c3f  src/tools.js
beefc98e3ee8f24902593c3d5a4f429b4fd329536235d58574a65243d1dd06ee  src/client.js
37a4b6d7b5fb4f516f6444081aea8eb7ec61f13ef692fba9948e4da8a48715a2  src/ledger.js
d1d9ef90f3b9a33b06a49ca43bf0ed843f88784d37253fdb5bd5217c367f8c71  src/notes.js
b0aaa03afcd6478d46cf174c264e7ac8d5dd9e31da3cdd837a4f772d11152ba7  src/debts.js
2be36a55c9d1983499da3a9f56fa5aa5add425a0090636b24b37beba34541711  src/rules.js
33b1e71b64ed337f3f5053618d5b603fac49d8203e1d16d14bee6fd7d6178b98  src/critic.js
7f9ddbed48dc17b20ab9d3f8e69953882c8dcda2f100c35abb0880e8ffbe79da  src/accept-precheck.js
790bd0aeb4ae7d8e54dffc5d1e87056d821c693471bf01c279cde119011ff842  src/state-route.js
95e015a76625f75ecba63581e3deca27aaf48a24b165ab9f72ad5f4dc8a7cccf  src/projection.js
f06c61f737fee3230a1522a94eb0e62e41e854c504a872928080258823b7fde9  src/goal-card.js
2af5bf5bb4db0f5069b10b7203a36879f63464b805c1428c2a6e4539f3961d43  src/plan.js
```

**逐条对照结果**：13 行 sha256 **逐字相同**（0 处不同）⇒ 实例加载的就是 HEAD `82517a0` 那份字节。

**关于「字节有效」这个词**：本仓 `close-out.mjs check` 的**成功**措辞是「锁期间仓库没被动过 ⇒ 验证结论有效 / 收口结论：验证结论**有效**」；「字节失效」只出现在**失败**措辞里（`**字节失效**：窗口内…`）。下面 §7 贴的是成功那次的原文与退出码。

## 2. 四块用户可见行为

### 验收（declare / accept / waive / list + 证据规则 + 四档）

- declare=`true`；accept=`true`（`milestoneId+acceptanceId+evidence`，宿主真跑命令，退出码 0）；waive=`true`；list=`true`。
- list 回执原文：`里程碑 2 条；真做完 1/2 条验收条目（口径：验收条目各算 1 条；没有验收条目的里程碑整条算 1 条），1 条已豁免（不再要求做完）；进度 done 含豁免、percent 只算真做完。`
- list.nextStep 原文：`下一步：里程碑都判完了，可以 goal_lifecycle（action:"complete"）收尾。`
- 证据规则（`EVIDENCE_REQUIRED_RULE`）在**工具说明**与 **milestone 参数说明**里都出现；老迁移件不交证据 ⇒ 被拒并说清「必须带 evidence」。规则原文：
  > **要交 evidence ⇔ 这条没有冻结判据**（有 checks ∨ judge=machine/human ∨ rubric 非空且非迁移件 ⇒ 免交）；judge=model 且 rubric≠claim ⇒ 免交，但评审员要机器输出才判得过 ⇒ 建议补 checks 或 evidence。
- 四档「下一步」（真跑 + 渲染末行都带前缀）：

| 档 | 原文 |
|---|---|
| 空会话 | 下一步：先声明目标契约（goal_lifecycle（action:"declare"）：写清 objective 与里程碑） |
| 有待办 | 下一步：按里程碑往下做（0/2） |
| 已做满(有欠账) | 下一步：目标内容已做满（1/1）；还有 1 条未清欠账要销（goal_note(action:"list") 看清单 → goal_note(action:"settle") 销掉） |
| 可收尾 | 下一步：目标内容已做满，可以收尾（goal_lifecycle（action:"complete"）） |

### Plan（进契约 + exec-doc + 改范围要批准）

- declare 带 `plan`（objective/background/scope/constraints/workItems/decisions）⇒ `plan.present=true`、`planVersion=1`、`scope={"in":["src/client.js"],"out":["src/tools.js"]}`、`workItems=1`、`planProgress={done:0,total:2,percent:0}`。
- exec-doc：`renderPlanExecDoc(plan, contract)` 五节齐全（`## 背景与目标` / `## 讨论过的方案` / `## 最终定案` / `## 排除项与原因` / `## 关键约束`），渲染开头原文：`## 背景与目标 / 目标：把面板做完 / ## 讨论过的方案 / ## 最终定案 / 方案 v1（状态：draft） / - 做：src/client.js / ## 排除项与原因 / （无排除项） / ## 关键约束 / …`。
- 改范围要批准：无宿主批准时 amend 改范围 ⇒ `ok=false`「这次改的是**范围 / 验收**，必须有**用户本人的批准**（本次没有写入账本）…具体动了：src/other.js」；新增里程碑 ⇒ `ok=false`「新增里程碑就是改工作分解（WBS），需要用户批准…」。

### note（add / list / settle + 召回 + 收尾闸）

- add=`true`（noteId=`n01-80c86c`）｜list=`true`（openCount=1）｜settle=`true`（销掉后 openCount=0）。
- 召回：`noteCueMatches(cue.milestone=m1, event.milestone=m1)=true`、`(m2)=false`；`noteShouldSurface(turn 3)=true`，同轮已 surface 再判=`false`；`noteRecallText("回头把导出补上")` 原样。
- 收尾闸：有未结 note 时 `complete` ⇒ `ok=false`「这个目标还不能标完成：还有 1 条未完结事项没处理…三条出路：①settle done ②settle dropped ③force」；`force:true` ⇒ `ok=true`。

### 注入（每回合固定注入 0）

- 连跑 4 轮后 `injections.jsonl`：4 条审计，`injected=true` 4 条；**属于被删掉的 9 个 class 的 0 条**。
- 按 class：`{"session-status-line":1,"unhandled-message":3}` —— 前者是「会话第一轮且已有契约」的状态行，后者是检测器事件触发（`reason=新检测器命中（kind=message，事件触发）`），都不是「每回合固定注入」。
- 已删 class 清单（9 个，实测**一次都没注入**）：`detector-toggle / goal-ask-reminder / promise-declare / capture-reminder / goal-overlong / goal-done / should-create-goal / debt-summary / preflight-brief`。

## 3. 错误回执六条路（账本主读抛错）

注入方式：`Object.create(ledger)` 覆盖 `read` 为 `async () => { throw new Error("disk down") }`（与仓内 t220 同一手法），逐条调用：

| # | 路 | 抛出 | ok | message | ledgerHealth |
|---|---|---|---|---|---|
| 1 | status | **无** | false | 有 | unreadable |
| 2 | list | **无** | false | 有 | unreadable |
| 3 | note(list) | **无** | true | 有 | （无） |
| 4 | note(add) | **无** | true | 有 | （无） |
| 5 | note(settle) | **无** | false | 有 | （无） |
| 6 | complete | **无** | false | 有 | unreadable |

- 原文举例：
  - status：`账本读不出来（disk down）——这不代表一条验收都不存在。`
  - list：`账本读不出来（disk down）—— 这次结论**不可用**，不代表没有里程碑、也不代表一条都没做完。先修账本再查。`
  - complete：`账本读不出来（disk down）—— 这次**没有收尾**，也不代表目标已经完成、更不代表还剩多少没做。先修账本再重试 complete。本次没有写入账本。`
- **六条全部零抛出、全部有回执**（`ok` 是布尔、`message` 非空）。三条需要契约的路（status/list/complete）用同一个词 `ledgerHealth=unreadable`。
- `complete` 的读失败回执另带：`readDegraded=true`、`kind="complete"`、`nextStep="下一步：账本读不出来，先修账本（这时 goal_lifecycle（action…"`（实测补读一次，逐字）。
- ★ 如实说明：`note(list)` / `note(add)` 这一对**不读 `ledger.read`**（它们走 note 事件流与 `append`）⇒ 在这次注入下它们本来就不会失败（回执 `ok=true` 是真实行为，不是「读失败被吞了」）。这条验收要求的是「六条都给回执、零抛出」，六条都满足。

## 4. 归属规则版（真机）

| # | 场景 | 句子 | 读数 | 判定 |
|---|---|---|---|---|
| G1 | 明确点名 | 跑通测试那条已经过了 | 挂到 **跑通测试**（conf=0.95，线索「点名标题「跑通测试」」） | ✅ |
| G2 | **刚完成那条**（今天修的那一行） | 嗯，再大一点（先真 accept m2） | 挂到 **把面板按钮改大**（conf=0.85，线索「本轮刚 accept「把面板按钮改大」」） | ✅ |
| G3 | 无关句 | 今天天气不错 | 未挂，进队列 `low_conf` | ✅ |
| G4 | 抽取失败四种 | 说句话（mode=model + 四种坏 llm） | 四种都进队列 `extract_unavailable` | ✅ |

- G2 是本次最关键的读数：**`recentAccept` 读取顺序修正后，线索② 在 0.5.0 的目标形状下真的亮了**（修前是死路：拿子条目 claim 比里程碑标题）。
- G4 的四种：`no-llm / timeout / bad-json / missing-field` → 队列来源全部 `extract_unavailable`，且 `attached=null`（不写半截卡）。
- **同一批 25 句冻结样本复跑**（样本表 sha256 `8b8378d5981285ab35d6238c5d901a6af2094e4ef2f63e25218ce53ad09efa1e`，标注未改）：

| 口径 | 读数 |
|---|---|
| 挂对 / 挂错 / 漏挂 / 该不挂却挂 | 19 / 0 / 0 / 0 |
| A2（挂对 ÷ 应挂 19） | **100.0%** ⇒ 保留 |
| A1（挂对 ÷ 全部 25） | 76.0% |

逐句读数见 `%TEMP%\t224-readings-25.json`（与 `t203-readings.json` 同结构）。对比：t203 时 A2=78.9%；本字节 **100.0%**。

## 5. 面板（浏览器真机）

- 实例：`http://127.0.0.1:5601/?token=…`（托管 web，pid 874264）。
- 截图：`%TEMP%\t224-panel.png`、`t224-panel-open.png`、`t224-panel-final.png`、`t224-panel-overlay.png`、`t224-panel-dialog.png`。
- 节点原文（snapshot 片段，逐字）：

```
tab [ref=17, loc=role:tab[name="目标契约"]]
text "目标契约"
text "当前目标："
container "目标状态：进行中"
container "已完成 1 / 2 条验收条目"
text "1/2 项 · 1/2 点"
progressindicator "1/2 已完成"
text "目标里程碑详情"
checkbox "里程碑 / 阶段：面板能看到契约与下一步"
checkbox "验收点：面板目标契约页签能看到这条里程碑"
button "打开执行方案" [ref=19, loc=css:button[aria-label="打开执行方案"]]
dialog "执行方案"
  text "执行方案"
  text "这个目标还没有执行方案"
  text "未完结事项"
  text "没有未结事项"
  text "下一步"
  text "面板目标契约页签能看到这条里程碑"
```

- 判读：
  - **关键标签**：`目标契约` / `当前目标：` / `目标状态：进行中` / `已完成 1 / 2 条验收条目` / `目标里程碑详情` / `执行方案` / `未完结事项` —— 全部在 snapshot 里。
  - **「下一步」**：执行方案浮窗里的 `text "下一步"` + 真实卡片内容 `text "面板目标契约页签能看到这条里程碑"`（来自 `state.card.next`）。
  - **计数口径**：面板三处读数同一把尺 —— `已完成 1 / 2 条验收条目`、`1/2 项 · 1/2 点`、`progressindicator "1/2 已完成"`；口径**说明句**（`（口径：验收条目各算 1 条；…）`）在**工具回执**里（§2 已贴原文），面板本身不印这句。
  - **豁免显示**：⚠ 如实标注 ——本合同所在的这个会话里**没有豁免条目可看**；且面板的契约卡**不渲染 `[豁免]` 标记**（`src/client.js` 里 `[豁免]` grep = **0 命中**）。豁免的显示在**工具回执**（`list` 渲染 `[豁免] m1 …`，§2 已读）与**欠账面板块**的「已豁免 N 条」分区。所以本条只算「面板关键标签 + 下一步 + 计数」三项有面板原文；**豁免显示没有面板读数**，不冒充。
  - 插件自己的只读路由：`POST /api/dsh-goal-contract/state` 空体 ⇒ `403 {"ok":false,"error":"session-id-required"}`；带 sessionId ⇒ `403 {"ok":false,"error":"session-not-current"}`（插件自己的错误形状 ⇒ 插件在宿主里活着）。

## 6. 13 动作回归

| 工具 / 动作 | ok | status | 抛出 |
|---|---|---|---|
| goal_lifecycle/declare | true | ok | 无 |
| goal_lifecycle/status | true | （undefined） | 无 |
| goal_lifecycle/amend | true | ok | 无 |
| goal_milestone/add | true | milestone_added | 无 |
| goal_milestone/accept | true | ok | 无 |
| goal_milestone/waive | true | waived | 无 |
| goal_milestone/list | true | listed | 无 |
| goal_note/add | true | note_added | 无 |
| goal_note/list | true | ok | 无 |
| goal_note/settle | false（负例：id 不存在） | error | 无 |
| goal_lifecycle/complete | true | ok | 无 |
| goal_ask/ask | false（无用户在场） | error | 无 |
| goal_ask/void | false（没有待答） | rejected | 无 |

13/13 动作都真调过、都有回执、**零抛出**；负例（settle 不存在 id / ask 没有用户 / void 没有待答）都给出明确失败回执而不是异常。

## 7. 窗口核对（结论前）

- **结论前 `check`（在本文档写出之前跑，工作区零改动）**：
  ```
  验证窗口核对：扫了 0 个改动文件（锁文件 1 个）
  锁期间仓库没被动过 ⇒ 验证结论有效
  收口结论：验证结论**有效**（窗口内仓库没被动过，扫了 0 个改动文件）。
  ```
  退出码 **0**（`CHECK_EXIT=0`）。
- **写出本文档之后再跑一次 `check`**（如实记录）：它会报「1 个改动文件 ⇒ 字节失效」—— 那 1 个文件就是**本文档自己**：
  ```
  git status --porcelain  ⇒  ?? docs/measurements/2026-12-12-t224-final-web-verify.md
  git status --porcelain -- src test scripts  ⇒  0 行
  ```
  即：**被测字节（src/）零改动**；先 `check` 后写记录的顺序是刻意的 —— 结论成立时窗口是干净的，记录是产物、不是对被测字节的改动。
- HEAD 开工与收尾都是 `82517a0105dc14bc807e169c4aee035ea5aec561`。

## 8. 做不了项 / 局限（如实）

1. **真·磁盘故障**：六条路是用「`ledger.read` 抛错」注入模拟的（与仓内 t220 同一手法）。真把在用实例的账本读坏会连带打坏所有在用会话，**不这么做**。
2. **面板层的豁免显示**：面板契约卡不渲染 `[豁免]`（源码 0 命中），本会话也没有豁免条目；豁免读数只在工具回执与欠账分区里。已在上文如实标注，**不冒充面板读数**。
3. **`check:env` 子命令不存在**：本仓收口入口是 `node scripts/close-out.mjs env`（用法表里没有 `check:env`）。已按 `env` 跑并贴「本次模型配置」一行。
4. **模型版归属的准确率**：本轮只跑规则版；`mode=model` 只用于抽取失败的四种坏 llm 用例（G4），**没有**在 25 句样本上跑模型版（那要临时切在用实例配置，需用户同意）。
5. **注入的 4 轮样本量**：4 轮内未见已删 class 注入；这是抽样读数，不是「永远不注入」的归纳证明（那一层由仓内 `injection-zero` 与审计机制用例守着）。

## 9. 复跑命令

```bash
# 环境 + 窗口
node scripts/close-out.mjs env
node scripts/close-out.mjs lock --topic "t224 最终真机复验（HEAD 82517a0）" --task t224
node scripts/close-out.mjs check
# 四块 + 六条路 + 13 动作
node %TEMP%\t224-probe.mjs
# 归属规则版（含刚完成那条 / 四种抽取失败）
node %TEMP%\t224-attr.mjs
# 同一批 25 句冻结样本
node %TEMP%\t224-run-25.mjs
# 面板（ego-browser）
ego-browser nodejs -e "await import('file:///C:/Users/Administrator/AppData/Local/Temp/t224-ego6.mjs')"
# 契约 verify
node --test test/behavior-contract-matrix.test.mjs
```

原始读数：`%TEMP%\t224-readings.json`、`t224-attr-readings.json`、`t224-readings-25.json`；跑批日志：`t224-probe.log`、`t224-attr.log`、`t224-run-25.log`、`t224-verify.log`。

（不出示本记录的自哈希：它会随本行一起变 ⇒ 自指不成立。要校验本记录与当次运行是否一致，看 §1 的 13 个源文件哈希与 §7 的窗口核对读数。）
