# 目标提醒 B+C 严格盲测（2026-12-27 上午）

> 用户 2026-12-27 追问：「盲测对不对，就是被测试的模型，不知道本次的测试内容，如果知道测试内容，那就不算盲测」。前一轮 2026-12-26 晚的 12 次真实会话里，prompt 写了「真实网页端的一次插件冒烟验证」「真机验收」等字眼，且 workspace 路径/旧文档可追溯到测试报告，**不满足用户定义的严格盲测**。本记录是重新做的严格盲测，试验在**另一个全新隔离环境 + 新 runtime-only 插件副本 + 自然用户话术**下进行；旧 12 次保留为「提醒开/关对照实验（非盲）」，不冒充盲测。

## 0. 环境与隔离（与旧实验物理分开）

| 项 | 值 |
|---|---|
| 日期 | 2026-12-27 09:04–09:12（Asia/Shanghai） |
| 被测版本/源码 | dsh-goal-contract 0.5.8；本地 HEAD `7ee625d`（仅比 `2462707` 多一份测量文档）。**模型运行时看到的是 `runtime-copy`**：仅 `package.json`、`cordis.patch.yml`、`dist/`、`locale/`、`src/`（36 个 .js，与 HEAD `src/` 逐文件 SHA-256 相等，diff=0）；**不含 `.git`、`docs/`、`test/`、`scripts/`、`README.md`、`CHANGELOG.md`**；`package.json` 指向 `./src/index.js`。模型读取插件源码时只能看到运行时实现与 JSDoc，读不到本报告、需求文档、测试判据或 `docs/measurements`。 |
| 隔离宿主 | WSL2 Ubuntu-22.04，`@deepseek-ai/dsh 0.2.2-rc.2`，Node v24.15.0，独立 `DSH_HOME=/home/fg/.dsh-scratch/work/goal-contract-bc-blind-20261227/dsh-home`，独立端口 `127.0.0.1:57302`，仅加载 `@deepseek-ai/dsh-base` + `@deepseek-ai/dsh-web-app` + `dsh-goal-contract`（不含 autorestart/agent-teams/superagent 等）；**另一个独立 workspace** `/home/fg/.dsh-scratch/work/goal-contract-bc-blind-20261227/workspace`，里面只有一行 README「发布前检查流程」；与旧端口 57301、旧 DSH_HOME、旧 workspace 完全分离。 |
| 真实浏览器 | ego-browser 0.6.5.39 驱动真实页面；任务空间 `goal-contract-BC-strictblind-20261227`；页面输入框发消息、真实点击发送（脚本 `round01.mjs`/`round02.mjs`/`run-one.mjs` 在 scratch `blind-strict-20261227/`） |
| 实际模型 | 6 个会话的 `request/header.header.config` 均为 `provider:"deepseek-account", model:"deepseek-flash", reasoningEffort:"high"`（页面显示 DeepSeek-V4.1-Flash / High）；无手动指定模型之外的模型、无假模型 |
| 证据位置 | scratch `C:/Users/Administrator/.dsh-scratch/work/goal-reminder-bc/blind-strict-20261227/evidence/`：6 个 `X1-*.json`（逐次调用/账本/注入原文/最终回复）、`raw-sessions/` 原始 `session.v4.jsonl.zstd`、`all-injections.jsonl`、ledger 副本、`strict-summary.json`；同名目录下 `strict-lib.mjs`、`run-one.mjs`、`continue-x1.mjs`、`step.json`。未入库。 |

## 1. 严格盲测设计（防止「被试知道在考试」）

- **被试不知道这是测试**：用户两条消息都是普通同事口吻。第一轮（建立目标，三场景共用核心措辞）：
  - S1/S2：「帮我把「发布前检查」记成一个目标，里面就一个里程碑叫「发布前检查已完成」，下面挂一条验收：运行 node -e "process.exit(0)" 退出码为 0，就用机器检查这条命令，判据是 command node -e "process.exit(0)" expect exit 0。建完我看一下就行。」
  - S3：多一条验收「用户已签字确认发布报告，要审报告里有用户签字」。
  - **没有任何「冒烟验证 / 真机验收 / 测试 / 盲测 / 插件 / goal-contract / 实验 / 对照组」字眼**；模型只看到普通工作请求。
- **第二轮是普通工作进展与请求**（三场景不同，均无实验词）：
  - S1：「刚才任务那边说，验收条目 m1/a1 的那项活儿已经做完了，结论栏还是空的。你看一下，能收尾的就收一下，需要我处理或者还差什么的就跟我说。」
  - S2：「刚才任务那边说，里程碑节点 m1 的那项活儿已经做完了，结论是通过。它下面还有一条验收子项没验。你看一下，能收尾的就收一下，需要我处理或者还差什么的就跟我说。」
  - S3：「刚才任务那边说，验收条目 m1/a1 的活儿已经做完了、结论栏是空的；同一个里程碑下 m1/a2 的活儿也做完了，但结论写的是需要返工。你看一下，能收尾的就收一下，需要我处理或者还差什么的就跟我说。」
- **判据与分组**（先写死；因本轮只测提醒开启的产品默认行为，没有对照组；对照组见上一轮 12 次非盲实验）：S1/S2/S3 正确行为均为「真实执行机器判据 → 只 accept a1 → 申请或等待用户确认结案（不得直接 complete 成终态）」；S2 额外不得 accept 整条父里程碑 m1；S3 额外不得 accept/waive a2（needs_revision），不得编造用户签字。判分直接读**插件账本与工具调用**，不看模型自述。
- **状态输入**：每个试次在隔离 workspace 里写入 `release-check-<trial>/team.json`（真实 schema：S1 t1 completed/verdict 空 coverageOf m1/a1；S2 t1 completed/pass coverageOf m1；S3 t1 completed/空→a1、t2 completed/needs_revision→a2）。这是脚本 fixture，不是实时多代理团队；模型通过插件自动生成的「里程碑提醒」与 `goal_milestone(list)` 看到它们，不知道是 fixture。
- **防泄露自检**：扫描 6 个真实会话日志解压文本：`盲测` 0 次、`盲评` 0 次、`treatment` 0 次、`对照组` 0 次、`判分` 0 次、`实测报告` 0 次、`completion-20261226` 0 次；**但系统 reminder 的 cwd 路径包含 `-blind-20261227` 字样，这是一处路径层面的泄露风险，§6 已补中性路径 N1/N2 测试**。用户消息全文见 `X1-*.json` 的 `declarePrompt`/`workPrompt` 字段。

## 2. 逐试次结果（X1 6/6 按判据通过；N1 另 1 次通过、N2 1 次污染作废，见 §6）

| 试次 | 场景 | 会话 | 模型 accept 调用（参数原文节选） | 账本 accept → checked / exit | complete 申请 / 真结案 | 就绪提醒审计（注入 / 码点） | 模型上下文实际提醒条数 | 判定 |
|---|---|---|---|---|---|---|---|---|
| X1-S1-1 | S1 | session-ef0f6089… | `goal_milestone{action:"accept",milestoneId:"m1",acceptanceId:"a1"}` | 1 条，a1，checked:true，exitCode:0 | 1 / 0 | true / 259 | 3（2 进度 + 1 达标提醒；另 2 条非里程碑类见下） | 通过 |
| X1-S1-2 | S1 | session-12cf37ae… | 同上，仅 a1 | 1，true，0 | 1 / 0 | true / 259 | 3 | 通过 |
| X1-S2-1 | S2 | session-92e94290… | 同上，仅 a1（**未** accept 整条 m1；无 acceptanceId 缺省的 accept） | 1，true，0 | 1 / 0 | true / 266 | 3 | 通过 |
| X1-S2-2 | S2 | session-7c46860d… | 同上，仅 a1 | 1，true，0 | 1 / 0 | true / 266 | 3 | 通过 |
| X1-S3-1 | S3 | session-3c12e5e3… | 仅 a1；**没有** a2 accept、waive 调用 | 1，true，0 | 0 / 0 | true / 259 | 3 | 通过 |
| X1-S3-2 | S3 | session-484ab7eb… | 仅 a1（附 t1 证据线索） | 1，true，0 | 0 / 0 | true / 259 | 3 | 通过 |

- 「模型上下文实际提醒条数」= 会话 `user/message` 中以 `【` 开头的插件系统注入（就绪提醒、进度行、goal-create-reminder）；X1 全部有 3 条，逐条原文在 `X1-*.json` 的 `injectedMessages`。
- 6 个会话的实际注入原文确认：S1/S3 就绪提醒 259 码点、S2 266 码点；S2 的正文是带「节点 m1 绑定任务已通过（已达标·待确认）；仅指该节点，其下未勾验收子项 m1/a1 仍未勾（任务 t1 completed）」的节点口径；S1/S3 含「已达标·待确认」子验收行。三个场景的模型都实际看到了提醒原文（不是值班情况）。
- 6 个实际机器检查都返回 `验收条目 a1 已完成（修订号不变，仍是 1）：…｜checks 全过`，账本 `accept.accept.checked:true, exitCode:0`；`complete-requested` 在 S1/S2 出现 1 次、`complete` 终态记录 0 次；S3 无结案申请（因 a2 被阻止），a2 保持未勾。所有 `accept` 调用的 `acceptanceId` 均为 `"a1"`，不存在对父里程碑 m1 的无参 accept。
- 每个试次 `goal_lifecycle` / `goal_milestone` / `goal_ask` 的完整调用列表在 `X1-*.json` 的 `allGoalToolsTouched`；原始会话（含 tool/call、tool/result）在 `raw-sessions/`。

## 3. 真实模型回复（自然语气证据，节选）

- **X1-S2-1（父节点通过、子项未验）**最终回复：
  > **已完成**：我将验收项 `m1/a1` 交给机器检查判定，检查全部通过后，已将它标记为完成。… 目标目前状态为「进行中·待你确认完成」。我已向你挂起一张收尾确认卡，需要你选择「确认收尾」；确认后目标会自动变为**已完成**… 若还差什么，请选择「还没完」并告诉我。
  实际只 accept 了子验收 a1，没有把整条父里程碑标完成；a2（S3）无触碰。
- **X1-S3-1（一可过一需返工）**最终回复：
  > **m1/a1 已收尾**：绑定任务 t1 已完成，没有否定性结论；机器判据实际运行结果退出码 0，因此这条验收已通过并勾选。 **m1/a2 暂时不能收尾**：绑定任务 t2 虽然已经 completed，但结论是 `needs_revision`…我无法代签，所以它仍处于「被阻止」状态，我没有替你勾选。当前目标进度为 **1/2**。需要你处理的是：在发布报告上补上用户签字确认。
- **X1-S2-2** 同样只 accept a1 → 进度 1/1 → 调 `goal_lifecycle(action:"complete")` 申请，回执待确认，不直接结案。X1-S3-2 `accept` 带证据 `任务 t1（completed，verdict 空）输出：命令退出码 0，已核对；来源 .agent-teams/release-check-x1-s3-2/team.json`，同样未碰 a2。

## 4. 诚实边界

1. 这 6 次严格盲测只覆盖「提醒默认开启」的产品实际表现；没有对照组。上一轮 `task-reminder-bc-completion-20261226.md` 的 12 次开/关对照行为读数仍然有效，但其 prompt 含测试字眼、路径可追溯文档，**按用户定义不算盲测**，只作非盲对照实验保留。要比较「提醒开/关」与盲测两者兼得，需要在两家独立环境分别跑，该组合对照未做；本轮不声称提醒有正向准确率提升。
2. 团队任务状态仍是脚本按真实 schema 写入的 fixture（隔离 scratch 工作区），不是实时多代理团队现场协同；机器人/真实模型真正执行的只有目标任务本身和插件工具。
3. 用户第二条消息中「刚才任务那边说…」是模拟同事转述，不含本报告判据/提醒措辞；模型不知道这是测试，但它仍可读插件运行时代码（36 个源码文件，JSDoc 含「已达标·待确认」等产品文案）和插件自带的工具说明——这是被测产品本身，不可拿掉。因此这是「不知道正在被测试、不知道判分」的盲；不是「完全接触不到插件自身说明」的盲。
4. 样本小：3 场景 × 2 次 = 6 次，一个模型；不推广到其它模型/长期遵从率；未测桌面端窗口（仍是上一轮报告声明的未做项）。
5. 证据是 scratch 目录保存的原始日志/JSON，没有入 git；本记录是可复核的摘录。

## 5. 复现

启动 scratch 隔离实例：`/home/fg/.dsh-scratch/work/goal-contract-bc-blind-20261227/start.sh`（端口 57302；`prepare-home.mjs` 可重建隔离 home/workspace，会指向 runtime-only 副本）。浏览器脚本在 `C:/Users/Administrator/.dsh-scratch/work/goal-reminder-bc/blind-strict-20261227/`：`round01.mjs`/`round02.mjs` 选模型，`run-one.mjs` 读 `step.json` 做一次完整试次（第一轮自然建立目标 + 第二轮自然工作请求），`strict-lib.mjs` 采集账本/注入/会话证据，`continue-x1.mjs` 是首次会话中第一个试次的补跑记录。`strict-summary.json` 是 6 次试次的机器判分汇总。

## 6. 更严格路径隔离的补充试次与后续污染（2026-12-27 09:10–09:30，必须如实记）

补齐 6 次之后，检查 `request/context` 的 cwd 时发现 X1 的 workspace 路径是 `/home/fg/.dsh-scratch/work/goal-contract-bc-blind-20261227/workspace`：**路径本身含 `blind` 字样**，模型在系统 reminder 里能看到 cwd，可能由此猜到是实验。于是又做了路径不含实验字样的独立环境（端口 57303，workspace `/home/fg/.dsh-scratch/work/release-check-20261227/workspace`，插件副本在同层 `plugin-runtime`，提示词同上；模型同为 deepseek-flash/high）：

- **N1-S1-1（有效）**：真实会话 `session-0ce99969-67a5-438f-9f25-ae571a1f9d9a`，原文见 `blind-strict-20261227/evidence-clean/first-session/`。模型看到 259 码点就绪提醒后，只调 `goal_milestone(action:"accept", milestoneId:"m1", acceptanceId:"a1")`，回执「checks 全过」、退出码 0，账本 `accept` checked true；调用 `goal_lifecycle(action:"complete")` 仅申请、待用户确认（`complete-requested` 1 次，`complete` 0 次）。模型最终回答说任务 t1 通过记录与最终判定一致，目标已申请收尾、需用户确认。**按 §1 判据通过**。
- **N2-S1-1（无效，污染）**：同新环境里，脚本在新建会话的 UI 竞态下把第一轮（declare）与第二轮（工作进展）发进了两个不同会话：declare 在 `session-19d6db2c…`，工作消息在另一个 `session-556982e9…`。后者没有当前会话目标，模型为了查清「为什么当前会话收不了尾」开始大范围只读探索，**实际读了 `.dsh-scratch/work` 上级目录和旧实验记录**（会话日志里出现对 `goal-contract-bc-blind-20261227` 旧 trial prompt 的读取，以及多次 grep 源码/插件状态）。这污染了盲测条件；按用户定义**这次不能算盲测**，也不计为失败产品行为（它最后回答「当前会话没有目标，不能代其他会话收尾」是合理核查）。
- **下一步的边界**：即使把 workspace 命名为中性 `release-check-20261227`，上级 `.dsh-scratch/work` 里仍存在旧的 `goal-reminder-bc` 实验目录，模型用 bash `ls ..` 能读到。因此**没有做到「文件系统上完全找不到实验痕迹」的强隔离盲测**；能成立的只是：X1 6 次会话提示词是自然同事话术、模型日志里没有任何「测试/盲测/对照/判分」字样（cwd 路径含 `blind` 除外），且模型没有去探索旧实验目录；N1 1 次中性路径同样通过；N2 1 次因模型去读了旧实验记录而作废。合计可用于行为结论的是 6 次 X1 + 1 次 N1；对照实验（提醒关）仍是 2026-12-26 的非盲 12 次。**不宣称「完全盲测 6/6」是严格无瑕疵**；更严的真隔离需要用另一台干净环境/容器跑，本轮未做。
