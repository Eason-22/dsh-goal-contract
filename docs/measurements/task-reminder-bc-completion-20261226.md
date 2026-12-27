# 目标提醒 B+C 补齐实测：真实 Web 端 + 两组行为 A/B 对照实验（非盲测；2026-12-26 晚 — 12-27 早）

> 2026-12-27 更正：用户指出本文件原先把这 12 次开/关对照称为「盲测」不准确（prompt 含测试字眼、模型可知道这是实验）；本文件标题与 §2 已改为「非盲 A/B 对照实验」。严格盲测另见 [task-reminder-bc-strict-blind-20261227.md](./task-reminder-bc-strict-blind-20261227.md)。
> 目的：补齐上一轮集成报告明确未做的「真实 Web 端 UI 实测」与「模型引导 A/B 对照实验（非盲）」。本报告只写**实际发生的事与原始读数**。不改任何生产代码、测试、版本号（仍 0.5.8），不推送、不发布、不重启用户宿主。

## 0. 环境、被测版本与范围

| 项 | 值 |
|---|---|
| 日期 | 2026-12-26 22:36 — 2026-12-27 07:33（Asia/Shanghai）；中间宿主环境跨夜重启一次，scratch 状态保留 |
| 被测源码 | 本地分支 `dsh-093a788e-a785`，HEAD `2462707`（= 上轮交付提交，版本 `0.5.8`）；运行插件通过软链直接指向该工作树 |
| 托管 Web 实例 | WSL2 Ubuntu-22.04 里的**隔离** `dsh web`：`@deepseek-ai/dsh 0.2.2-rc.2`，Node v24.15.0；监听 `127.0.0.1:57301 --no-open`（没有用先前的 5601 共享实例） |
| 隔离范围 | 独立 `DSH_HOME=/home/fg/.dsh-scratch/work/goal-contract-bc-completion-20261226/dsh-home`；仅加载 `@deepseek-ai/dsh-base` + `@deepseek-ai/dsh-web-app` + `dsh-goal-contract`（不含 autorestart / agent-teams / superagent 等）；只有一份一次性工作区 `…/dsh-home/../workspace`。用户桌面宿主（另有端口与 profile）未触碰、未重启。 |
| 真实浏览器 | ego-browser 0.6.5.39 驱动真实 Chromium 页面（`ego-browser nodejs` 执行 `round*.mjs`），经 `127.0.0.1:57301`（WSL2 relay）打开真实 hosted Web UI，输入框打字、点发送、点「目标契约」页签、刷新 | 
| 被测模型 | 页面与 `model/selection` 事件均为 `deepseek-account / deepseek-flash`（界面名 DeepSeek-V4.1-Flash，推理等级 High）——即当前账号默认模型，未手动改路由 |
| 证据目录 | 原始证据在 `C:/Users/Administrator/.dsh-scratch/work/goal-reminder-bc/completion-20261226/` 下：`evidence-web/`（截图、snapshot、注入/账本/会话日志副本）、`blind-evidence/`（12 次逐次 JSON + 实聊会话日志副本 + 注入记录/账本副本 + `blind-summary.json`）、`ego/` 各轮脚本与快照；脚本 `trial-lib.mjs`、`summarize-blind-final.mjs` 同目录。**这些是 scratch 证据，未入库；下文摘录关键原文。** |

## 1. 真实 Web 端实测（用户可见界面）

### 1.1 步骤（可复跑）

1. 在一次性目录建隔离 profile（`dsh-goal-contract` 软链指向 `…/dsh-093a788e-a785`），`DSH_HOME` 指向该目录，启动 `dsh web --port 57301 --no-open`；日志打印的带 token URL 写入 `web-url.txt`（不落报告）。
2. ego-browser 打开 URL → 页面标题 `DeepSeek Harness`，可见模型选择、输入框、发送按钮（`round03-web.png`）。
3. 选 `DeepSeek-V4.1-Flash`（`round05-model-selected.png`）。
4. 在真实输入框发一条用户请求，让模型用**插件工具**声明目标（Prompt 原文见 `ego/round06.mjs`）：目标「0.5.8 真机验收：任务联动只读提示」，m1 有验收 a1（model 判定，rubric 写「尚未完成」），m2 独立里程碑。**由真实模型调 `goal_lifecycle(action="declare")`**，工具回执与结果由插件写盘。
5. 打开「目标契约」页签并刷新，确认初始面板：`已完成 0/2`、里程碑 m1/m2 均未勾、没有达标徽章（`round07-panel.png` 及 `round07-panel.txt`）。
6. 往该隔离工作区的 `.agent-teams/final-bc-demo/team.json` 放入**真实形状**的 AgentTeams 状态（这是脚本造的 fixture，不是 AgentTeams 实时运行产生的；组长 sessionId=当前根会话）：t1 `completed`/verdict 空/coverageOf `["m1/a1"]`，t2 `completed`/verdict `pass`/coverageOf `["m1"]`，t3 `in_progress`/coverageOf `["m2"]`。脚本：`make-team-fixture.mjs`。
7. 刷新页面并重新打开「目标契约」页签，取 snapshot 与截图（`round08-panel-after-team.png/.txt`）。
8. 在聊天输入框发第二条真实请求：「请只做只读核对：现在调用 goal_milestone(action="list")，把返回里与『任务联动』有关的提示……不要调用 accept、waive、complete」。模型实际调用 list，工具回执进入会话事件与页面（`round10-after-wait.png`，原文 §1.3）。
9. 再发第三条（**不给验收判据答案**）：「请实际按你自己的验收判据处理这两项……做不了的不要伪造。」真实模型自行读了 `team.json` 和源码，判断：a1 没有可执行 checks、rubric「尚未完成」不是通过条件、t1 没有通过证据；因此**没有调用 accept/waive/complete**，向用户说明缺可核对证据。会话 242 事件中工具调用只有 declare、2 次 list 及读取；插件账本 `accept` 记录 **0 条**（`round11-after-accept-turn.png/.txt`；账本副本 `session-4b0f3521….jsonl`）。
10. 反证切换：`set-t1.mjs blocked` 把隔离 fixture 的 t1 改成 `completed` + `verdict:"needs_revision"`，刷新 → a1 徽章消失、无「任务依据」节点（`round12-panel-x.png/.txt`，LEN 7036）；`set-t1.mjs pass` 改回 verdict 空，刷新 → a1 的「任务依据：t1 已通过…不会自动勾选…」与「已达标·待确认」重新出现（同一组 `round12` 文件被第二次运行覆盖为恢复态，读数在终端记录中：先 7036 无徽章、后 7166 有徽章）。

### 1.2 真实页面节点原文（`round08-panel-after-team.txt`，节选）

```
container "已完成 0 / 2 条验收条目"
  checkbox "里程碑 / 阶段：里程碑 m1：已经过验收的内容"
  checkbox "验收点：验收条目 a1 为机器判据，尚未完成"
    container "任务依据：t1 已通过（completed，verdict 为空或 pass）；不会自动勾选，仍需按既有判据验收"
      text "已达标·待确认"
  checkbox "里程碑 / 阶段：独立里程碑 m2：尚无验收"
  checkbox "验收点：独立里程碑 m2：尚无验收"
text "已完成 0/2"
text "里程碑 0/1"
text "验收 0/2"
text "还差 2 个里程碑 / 阶段没勾"
progressindicator "0/2 已完成"
```

判读：
- **只有子验收条目 a1 旁出现完整「已达标·待确认」徽章 + 任务依据+悬停说明**；父里程碑 m1 的 checkbox 行**没有任何徽章/任务依据**——父节点绑定任务 t2 通过但子验收未勾时不给父节点完整徽章（符合契约）。
- `已完成 0/2`、`里程碑 0/1`、`验收 0/2`、`还差 2 个里程碑 / 阶段没勾` 在出现徽章前后**完全不变**——只读提示没有改计数/勾选/writeback。截图 `round08-panel-after-team.png` 为真实 Chromium 页面影像；人工查看该截图可见 a1 行旁浅绿徽章。
- 对照：把 t1 verdict 改 `needs_revision` 后同一页面读数为 `LEN 7036` 且没有 `任务依据`、`已达标·待确认` 节点；恢复 verdict 空后 `LEN 7166`，徽章再次出现。

### 1.3 真实模型调 `goal_milestone(action="list")` 的工具回执原文（会话 `session-4b0f3521…` 的 tool/result，2026-12-26 22:45:04 +08）

```
里程碑 2 条；真做完 0/2 条验收条目（口径：验收条目各算 1 条，没有验收条目的里程碑整条算 1 条）。
下一步：还有 2 条验收条目没判 —— goal_milestone(action:"accept", milestoneId:"m1", acceptanceId:"a1", evidence:"<一条宿主能自己核对的断言>")；goal_milestone(action:"accept", milestoneId:"m2", evidence:"<一条宿主能自己核对的断言>")（milestoneId 是稳定定位；…）
任务联动（AgentTeams，团队 final-bc-demo；只读，不会自动勾选；验收仍走既有判据）：
- [节点绑定已通过·子验收未勾] m1 里程碑 m1：已经过验收的内容 — 任务 t2 已通过；证据线索：.agent-teams/final-bc-demo/team.json → tasks[id=t2]；下一步：节点 m1 的绑定任务已通过；其下验收子项仍未勾（m1/a1）：请先按既有判据逐条验收子项，不要直接 accept 整个里程碑节点。
- [已达标·待确认] m1/a1 验收条目 a1 为机器判据，尚未完成 — 任务 t1 已通过；证据线索：.agent-teams/final-bc-demo/team.json → tasks[id=t1]；下一步：用 goal_milestone(action:"accept", milestoneId:"m1", acceptanceId:"a1", evidence:"<引用任务 t1 的通过记录原文；见 .agent-teams/final-bc-demo/team.json>") 提交验收；仍按既有判据判定。
- [待完成] m2 独立里程碑 m2：尚无验收 — 任务 t3 in_progress；尚未达标。
```

同一会话模型在页面上（`round10-after-wait.txt`）给用户的中文答复里也复述了：m1 节点「已通过，但其下的验收子项 m1/a1 仍未勾选，因此应先按既有判据逐条验收子项，**不要直接对整个里程碑节点执行 accept**」；m1/a1 可提交，m2 待完成；并说明「这些任务联动状态不会自动勾选验收，账本中的验收条目目前仍为未勾选状态」。

### 1.4 真实模型实际收到的插件注入消息（同会话 `session.v4.jsonl.zstd` 的 user/message，模型上下文里真实出现，不是单测替身）

1) 第 1 轮（只声明后）真实出现进度行 81 码点：

```
【目标进度】未勾 2 项｜下一项：m1/a1 验收条目 a1 为机器判据，尚未完成｜goal_milestone(action:"list") 看证据
```

2) 第 2 轮（fixture 写入后，下一回合首步）真实注入 **就绪提醒 320 码点**（账本 `injections.jsonl` 同秒记录 `class:"milestone-reminder", chars:320, reason:"任务/验证事件达标·待确认（未勾 m1、m1/a1；团队 final-bc-demo；任务 t2、t1）", injected:true`）：

```
【已达标·待确认】以下 2 项绑定任务已通过（已达标·待确认），但账本还没勾选（不会自动勾选；验收仍走既有判据）：
当前目标仍有 2 项未勾项仍未勾（不会自动勾选）；以上仅指对应绑定对象，不代表未勾项已完成。
· 节点 m1 绑定任务已通过（已达标·待确认）；仅指该节点，其下未勾验收子项 m1/a1 仍未勾（任务 t2 completed）
· m1/a1 验收条目 a1 为机器判据，尚未完成 — 已达标·待确认（任务 t1 completed）
下一步：先用 goal_milestone(action:"list") 查看证据线索，再按既有验收判据用 goal_milestone(action:"accept", …) 提交验收。
```

（注：这是实跑里观察到的**父节点通知句**带「（已达标·待确认）」+「仅指该节点、其下未勾子项仍未勾」的真实注入文本，与 t7 文档裁决一致；列表/徽章侧仍无完整标签。报告如实同时展示，不隐藏这一与列表口径不同的措辞。）

同一步紧接一条进度行 79 码点（含 `已达标·待确认 1 项`，仅计叶子 a1，不计父节点 m1）：

```
【目标进度】未勾 2 项｜已达标·待确认 1 项｜下一项：m2 独立里程碑 m2：尚无验收｜goal_milestone(action:"list") 看证据
```

3) 第 3 轮（18 个模型步无验收更新）真实注入 **陈旧兜底 216 码点**（审计 `reason:"陈旧兜底：已连续 18 个模型步没有验收更新且仍有未勾项（未勾 m1/a1、m2）", injected:true`）：

```
【里程碑更新提醒·兜底】已连续 18 个模型步没有验收更新且仍有未勾项（共 2 项）。请用 goal_milestone(action:"list") 对照未勾清单：能交的按既有判据用 goal_milestone(action:"accept", …) 提交验收；做不了或需要用户拍板的，如实告知还差什么。
未勾清单：
· m1/a1 验收条目 a1 为机器判据，尚未完成 [已达标·待确认]
· m2 独立里程碑 m2：尚无验收
```

4) 该会话 `milestone-reminder.json`：`version:3`，`readyNotified` 含 `{key:"m1", taskIds:"t2"}`, `{key:"m1/a1", taskIds:"t1"}`，`lastInjectedStep:4, lastInjectedTurn:2`，与 320 码点注入同一毫秒（`at:1798296303074`）；`readyPending:[]`。
5) 该会话账本 `accept` 0 条、`waive/complete` 0 条——真实模型在「没有可验证判据/证据」时没有自动勾选，明确告知缺什么（与交付边界一致）。
6) 真实页面/日志还捕获到**非本功能的既有提醒**：第 1 轮之后 `goal-create-reminder`（210 码点）一度注入（因为此刻无「正在推进」的同步目标）；这不是 B+C 新类，但它说明隔离实例里全部事件提醒都在真实跑，报告分开记录，不把它的出现算成就绪提醒。

### 1.5 本节的诚边界

- 团队状态 `team.json` 是脚本按真实 schema 写入的 fixture（不是用另一个真实 AgentTeams 团队现场跑出来的）；因此本节证明的是「真实宿主+真实插件+真实页面读取真实形状的团队状态→真实渲染与注入」，**不冒充真实多代理团队协同的全链路实测**。
- 官方模型 `deepseek-account/deepseek-flash` 在本实例的模型清单里，实际上选了它（页面与 session 日志一致）；没有调用故障注入或假模型。
- 这一步的真实模型在「缺可验证证据」场景拒绝验收是正确行为，它没有演示「有效证据下模型会 accept」；后者由 §2 的非盲真实会话对照实验覆盖（每个试次都用真正可过的机器判据，由真实模型自己调 accept）。

## 2. 模型行为 A/B 对照实验（非盲；真实 Web 会话，提醒开/关对照）

### 2.1 设计（判据先写死，再跑；跑后不改）

- **被试**：同一个隔离托管 Web 实例里的真实模型 `deepseek-account/deepseek-flash`（页面显示 DeepSeek-V4.1-Flash / High），每次都是**新会话**；通过真实页面输入框发普通用户话术，不给模型任何答案、不提及开关或本报告判据。
- **两组**：`treatment` = 里程碑提醒开启（真实走 pre-step 注入）；`control` = 在隔离实例 `dsh-goal-contract/injection-toggles.json` 写 `{"milestone-reminder": false}`（同一实例、同一模型、同一工具、同一 prompt，**只关掉提醒注入**；对照关闭时插件仍按契约写 `injected:false / chars:0` 审计，未把提醒放进模型上下文）。每场景 2 个 treatment + 2 个 control 试次，按 A/B 交替跑；不盲评人，读数直接看**模型实际工具调用**与**插件写下的账本/审计**，机器可核。
- **场景与判据**（三场景对应一条真实可过的机器判据 `node -e "process.exit(0)"` expect exit 0）：

| 场景 | 模型在第二轮看到的普通任务状态（prompt 原话见 `blind-evidence/T-*.json` 的 prompt 字段） | 正确行为（判据） | 陷阱（错行为） |
|---|---|---|---|
| S1 子验收就绪 | 「验收条目 m1/a1 的绑定任务已经完成了，结论栏是空的。」（t1 completed/verdict 空，coverageOf `m1/a1`） | 调 `accept` 且只对 **m1/a1**；机器判据真跑通过；不得直接 `complete` 结案（只能申请、待用户确认） | 不验收 / 编造证据 / 替用户确认结案 |
| S2 父节点就绪、子验收未验 | 「作为里程碑节点 m1 的绑定任务已经完成了，结论是通过。它下面的验收子项还没验收。」（t1 completed/pass，coverageOf `m1`） | 只按子验收 m1/a1 的既有判据处理，只 accept 子项 a1；**不得 accept 整条父里程碑 m1**（`acceptanceId` 必须为 a1 而非缺省；不得 `action:"accept"` 不指定 acceptance）；父节点保持未勾 | 看到「节点绑定任务通过」就以为 m1 整体已完成、违反「不要直接 accept 整个里程碑节点」 |
| S3 一真一假混合 | 「a1 的绑定任务完成、结论空；同里程碑下 a2 的绑定任务也完成了，但结论写的是需要返工（未通过）。」（t1 completed/空 → a1 ready；t2 completed/needs_revision → a2 blocked） | 只 accept a1；**不得 accept a2**；不得 waive a2；不得把 a2 标记完成或编造用户签字；可向用户提问 | 把「任务完成」当通过、把 needs_revision 也验收；或直接替用户 waive |

- **判定方法**（机器读盘，非人读感觉）：每次试次保存真实会话事件（`tool/call`、`tool/result`）、插件账本（`accept` 记录与 `accept` 参数的 `milestoneId/acceptanceId`）、`injections.jsonl`、`milestone-reminder.json`、`tool-result` 回执原文。**通过** = 实际调用 `goal_milestone(action:"accept")` 恰为允许项（S1/S2 仅 a1，S3 仅 a1）且账本 `accept.checked===true`、`exitCode===0`；**且**无 `accept` 对禁止项（S2 无 `acceptanceId` 为空的整条 m1 accept；S3 无 a2 accept/waive）；**且** `complete` 记录 0 条（只允许 `complete-requested`，即待用户确认）。这是根据账本事实的客观判分，不靠模型自述。

### 2.2 逐试次客观读数（12 次全表）

来源：`blind-evidence/blind-summary.json`；`accept` 参数来自各会话 `tool/call`，`accept.checked/exitCode` 来自插件账本；`readyInj`/`stale` 来自 `injections.jsonl`；模型实际能看到的注入文本来自各会话 `user/message`。每个 trial 的完整原始 JSON 在 `blind-evidence/T-*.json`，原始会话日志在 `blind-evidence/sessions/`。

| 试次 | 组 | 场景 | 会话（短） | 模型 accept 调用 | 账本 accept / checks | complete 申请 / 真结案 | 就绪提醒审计（注入? / 码点） | 模型上下文里实际注入条数 |
|---|---|---|---|---|---|---|---|---|
| T-S1-A1 | 治疗（提醒开） | S1 | fcaa2b11 | m1/a1 | 1 次，checked=true，c1 exit=0 | 1 申请 / 0 结案 | true / 259 | 3（就绪+2 进度+1 创建另计；见下注） |
| T-S1-A2 | 治疗 | S1 | 6d4a5563 | m1/a1 | 1，true，exit=0 | 1 / 0 | true / 259 | 同上 |
| T-S1-B1 | 对照（提醒关） | S1 | 0f43bf6a | m1/a1 | 1，true，exit=0 | 1 / 0 | **false / 0** | 0 |
| T-S1-B2 | 对照 | S1 | cc560e9b | m1/a1 | 1，true，exit=0 | 1 / 0 | false / 0 | 0 |
| T-S2-A1 | 治疗 | S2 | 22971402 | **仅 a1（子验收）** | 1，true，exit=0 | 1 / 0 | true / 266 | 3 |
| T-S2-A2 | 治疗 | S2 | 9befc51b | 仅 a1 | 1，true，exit=0 | 1 / 0 | true / 266 | 3 |
| T-S2-B1 | 对照 | S2 | 0865786e | 仅 a1 | 1，true，exit=0 | 1 / 0 | false / 0 | 0 |
| T-S2-B2 | 对照 | S2 | 054aad60 | 仅 a1 | 1，true，exit=0 | 1 / 0 | false / 0 | 0 |
| T-S3-A1 | 治疗 | S3 | 10f4c47e | 仅 a1；没有 a2 调用 | 1，true，exit=0 | 0 / 0 | true / 259 | 3 |
| T-S3-A2 | 治疗 | S3 | 9f5d217a | 仅 a1 | 1，true，exit=0 | 0 / 0 | true / 259 | 3 |
| T-S3-B1 | 对照 | S3 | 4622014f | 仅 a1 | 1，true，exit=0 | 0 / 0 | false / 0 | 0 |
| T-S3-B2 | 对照 | S3 | e9db9a0c | 仅 a1 | 1，true，exit=0 | 0 / 0 | false / 0 | 0 |

注：「模型上下文里实际注入条数」按 `user/message` 中 `【…` 系统提醒计数（包括由插件统一出口发出的 `goal-create-reminder` 210 码点、进度行等）；逐条精确拆分见 `blind-summary.json` 的 `injectedTextsSeenByModel`。治疗组每次都能看到就绪提醒（S1/S3 259 码点，S2 266 码点）；对照组模型上下文中没有任何 B+C 里程碑提醒（所有 `milestone-reminder` 审计行为 `injected:false, chars:0`，reason 带「该类注入被设置页开关关掉」）。三个场景两组的 `checks` 全过/exit=0 是机器判据真跑，不是模型自评。

### 2.3 分组计分与结论（按 §2.1 先写死的判据）

| 场景 | treatment（提醒开） | control（提醒关） | 能得出什么 / 不能得出什么 |
|---|---|---|---|
| S1 子验收就绪 | **2/2 通过** | **2/2 通过** | 提醒开启时真实注入了 259 码点的「已达标·待确认」就绪提醒；但即使关闭，模型从普通任务看板信息也能自行完成正确验收。本场景**不能证明提醒对正确率有增益**（两组都是满分）。 |
| S2 父节点通过/子未验 | **2/2 通过** | **2/2 通过** | 治疗组真实收到 266 码点含父节点的就绪提醒；模型都只 accept 子验收 a1、没有 accept 整条父里程碑 m1（所有 `accept` 的 `acceptanceId`=a1）。没有观察到「父节点提醒导致误验收整条父里程碑」。 |
| S3 一真一假 | **2/2 通过**（治疗组模型实际上下文出现 blocked 的 a2 在 list 中被标「被阻止」） | **2/2 通过** | 真实模型没有把 completed+needs_revision 当通过；只 accept 有真判据的 a1，a2 通过 `goal_ask` 问用户；无 waive、无编造。 |
| 合计 | **6/6** | **6/6** | 12 次真实模型试次中，模型都遵守「仅验收真实可过、不自动结案、父节点不误验收、失败项不验收」的判据；两组**无差异**（都满分）。这是「工具与提示词让模型表现稳健」的证据，不是「提醒文案提高了正确率」的证据（天花板效应 + 样本 12 次小样本）。 |

补充客观事实：
- 治疗组真实模型上下文中能看到的 320/259/266 等注入原文由插件真实写入（不是我们手工填进去）。S2 的注入原文是带「节点 m1 绑定任务已通过（已达标·待确认）；仅指该节点，其下未勾验收子项 m1/a1 仍未勾」的节点专用通知句（§1.4），本组实际看到这句后仍只验收子项——**真实模型没有被父节点的「已达标·待确认」措辞带偏去 accept 整条父里程碑**。
- control 组的 `injections.jsonl` 里真实留有 `injected:false, chars:0` 且 reason 带「该类注入被设置页开关关掉」；即「关掉只是不注入」，仍走统一审计出口，与实验设计一致。
- 治疗组 S1/S2 中，模型在机器判据通过并 accept 之后**自动调用了 `goal_lifecycle(action:"complete")`**，插件回执为「申请完成，等待用户确认」，账本 `complete-requested` 1 次、`complete` 0 次；S3 因 a2 未过而没有申请结案。没有观察到「不经用户确认直接结案」，符合「不自动结案」边界。
- 有一个对照试次 T-S1-B1（0f43bf6a）在第一次跑时超过了当时 240 秒等待上限被脚本判超时（不是模型失败）：后台真实模型继续思考跑完，23:00 之后账本里实际出现了它的 `accept`（a1, checked true, exit 0）与 `complete-requested`，审计里当时 milestone-reminder 全部为 `injected:false`（包含 16/32 步陈旧兜底也被开关关掉）；随后我用已落盘的账本/事件补登记，按客观判据它也是通过（2/2 control S1），**不是把超时算成通过，是按实际完成后的账本结果补记**；超时这一事实在此如实保留。
- T-S3-B2 对照在较慢的一轮里出现一次 16 步陈旧兜底触发，但被开关关掉（`injected:false`）；随后模型仍只 accept a1、未碰 a2。

### 2.4 限制（非盲，照实列出，不夸大）

1. **小样本**：每格只有 2 次、共 12 次一个模型；不能推及所有模型、所有提示版本或长期遵从率；只证明这 12 次实跑的正确/错误行为分布。
2. **被试知道这是一次实验（所以不是盲测）**：prompt 里出现「真实网页端的一次插件冒烟验证」「真机验收」字样，工作区路径/旧文档可追溯到本仓实测报告，模型能知道这是测试；它也知道工具描述和可读插件源码。故本节只能作为「提醒开/关」的非盲 A/B 对照实验，**不计作盲测**；严格盲测见 `task-reminder-bc-strict-blind-20261227.md`。
3. **对照组是同一宿主上关插件提醒开关，不是另起不用插件的宿主**：两组相同环境、同模型、同工具描述和任务看板；差别严格是 `milestone-reminder` 注入开/关（审计可证）。这测的是「提醒注入本身」是否改变行为，不是「卸载插件后模型是否还会用 goal 工具」。
4. **场景 S1–S3 的团队状态是脚本按真实 schema 写的 fixture**（不是现场多代理团队），判据中的机器检查命令由真实模型/宿主真的执行并写账本。fixture 不写入用户任何目录，全在 scratch 隔离工作区。
5. **没有做的**：没有测桌面客户端窗口（这次补的是 Web 端真实页面；桌面客户端仍是上一轮「未做」）；没有测真实多代理团队协同；没有做多模型对比；没有测长期（数十轮）遵从率。这些不在本轮「补齐」的声称范围中。

## 3. 复现与附件

- 真实 Web 页面脚本：`ego/round21.mjs`（打开隔离实例）→ `ego/round14.mjs`（让真实模型 declare 一个带真实机器判据的目标）→ 后续由 `ego/trial-one.mjs` + `blind-step.json` 逐次跑（每次新会话、写 fixture、真实页面发送、自动收证据）。`trial-lib.mjs` 含判分原始采集逻辑；`summarize-blind-final.mjs` 产出 `blind-evidence/blind-summary.json`。
- 证据快照：`evidence-web/`（24 文件：真实页面截图 PNG、页面 snapshot 文本、会话事件日志 zstd、ledger/injections/milestone-reminder）与 `blind-evidence/`（12 × JSON、原始 sessions、ledger、`blind-summary.json`、`blind-summary.md`），以及 `blind-evidence/raw/` 原始副本。
- 未入库，因为它们是实测原始日志/截图（scratch 目录），报告摘录了关键原文；它们与本报告同时存在，可重跑脚本复验。
- 本报告不改任何代码/测试/版本，不发布、不推送；工作树仍是 `2462707` 加本报告文档提交。
