# 提醒与双语关键词 —— 2026-12-19 完整实施方案落地口径（本轮唯一权威）

> ⚠️ **已被 0.5.8 方案 A 取代（仅里程碑更新提醒的触发门槛，旧门槛已废止）**：本文 §2.3 中关于「共有实词线索」（`contentCluesOf` / `MILESTONE_GENERIC_CLUES` / 停用词与泛词剔除）的匹配门槛、以及「完成句 × 未勾项」按条对应的旧口径，已在 0.5.8 被彻底删除；里程碑更新提醒现在只要求目标资格满足且最终可见回复含至少一句明确完成句，不再按具体条目做任何对应 / 匹配。现行口径以 [docs/requirements-milestone-reminder-trigger-20261223.md](./requirements-milestone-reminder-trigger-20261223.md) 与中英文 README（[README.md](../README.md) / [README.en.md](../README.en.md)）为准。本文其它仍有效的口径（完成句中文 / 英文词族与否定 / 问句排除、24 步 / 4 turn 双冷却、冷却中命中当场丢弃、状态 v2、未过提醒、开关等）保持有效；涉及旧门槛的原文（含各处「不变 / 唯一权威」标注中针对旧门槛的部分）只作历史留档，均随本注失效，不得再作为实现或验收依据。

| 项 | 值 |
| --- | --- |
| 文档性质 | requirements / 本轮已确认口径与验收记录（中文） |
| 日期 | 2026-12-19 |
| 方案依据 | `G:/桌面/dsh-goal-contract-提醒与双语关键词完整实施方案-2026-12-19.md` |
| 代码基线 | worktree `dsh-5cea72a8-24c9`（HEAD 起点 `50c0909`，本轮全部改动在工作区） |
| 本轮版本 | **不抬版本号**（`package.json` 保持 0.5.5）；只落 worktree |
| 取代关系 | 取代 [requirements-milestone-reminder-acceptance-20261219.md](./requirements-milestone-reminder-acceptance-20261219.md) 中与「里程碑冷却待发/状态 v2 字段」冲突的旧口径，以及 [requirements-simplify-20261217.md](./requirements-simplify-20261217.md) 中所有仍指向「冷却期命中落盘待发」的表述；两份旧文档中未被本轮触及的验收员链路、收尾闸、执行方案移除等口径继续有效 |

> **唯一权威声明（本轮范围）**：涉及①目标完成后的创建提醒冻结与已完成分支文案、②里程碑更新提醒冷却期丢弃与中英完成句匹配、③空转三层口径 / 空转档位 `detectFrom` / 强制打断前三项独立、④独立「待用户决定提醒」、⑤完成确认 / 纯应答 / 无需处理 / 用户驳回等关键词的中英覆盖、⑥对应设置页与证据脚本的口径，一律以本文档为准。
> 本文档只记录已确认要求与可核对验收；不补写未产生的测试读数与实测数字。

---

## 1. 目标完成后的创建提醒（`goal-create-reminder`）

- **冻结语义（2 个 turn）**：设目标完成的回合是 `T`：
  - `T` 回合剩余模型步不提醒；
  - `T+1`、`T+2` 不提醒；
  - 从 `T+3` 开始重新具备资格，但**仍只在正偶数回合**提醒。
  - 例子：`T=4 → 第 8 回合`；`T=5 → 第 8 回合`；`T=3 → 第 6 回合`。
- **起点记录**：`goal_lifecycle(action:"complete")` 成功写成 `complete` 时记录当前 turn；pre-step 首次看到账本已为 `complete` 且状态无起点时以当前 turn 补记起点；完成记录 `at` 变化视为再次完成并重置起点；非 complete / active 状态清除冻结。旧状态文件没有起点字段时按首次看到 complete 的回合重新起算，不因升级立刻打扰。
- **中断冻结**：期间目标被 `restart` / `goal_milestone(action:"add")` / `amend` 拉回进行中时停止冻结；之后再次完成重新起算。
- **已完成分支文案（逐字）**：已完成状态下不再用旧《目标创建提醒》叫模型 `declare` 新建目标，改用《目标已完成·后续提醒》：

```
【目标已完成·后续提醒】这个目标已经完成。请先看用户想做什么：如果用户要继续原来的目标，用 goal_lifecycle(action:"restart") 恢复；如果用户要给这个目标新增里程碑，用 goal_milestone(action:"add")；如果用户要改目标或验收，先用 goal_ask 跟用户确认，再用 goal_lifecycle(action:"amend") 修改。已经有目标契约时，不要再调 goal_lifecycle(action:"declare") 当作新建目标；没有要继续的事，就忽略本条。
```

- **其它状态不变**：未完成、没有契约、已暂停、等你拍板、等你确认完成等分支的触发时机与文案保持现状。
- **状态文件**：`<stateDir>/goal-create-reminder.json` 只保留白名单键 `lastInjectedTurnKey` / `lastInjectedAt` / `lastSuppressedTurnKey` / `completedFreezeStartTurn` / `completedAt`；每个主会话独立、跨重启保留；读失败 fail-open 不提醒不崩；开关关闭仍写 `injected:false` 审计并记本 turn 已评估，不推进实际注入态。

---

## 2. 里程碑更新提醒（`milestone-reminder`）

### 2.1 冷却：命中当场丢弃，不再留待发

- **双冷却阈值不变**：距上次实际注入至少 **24 个模型步** AND 至少 **4 个 turn**；从未实际注入不冷却；模型步序号按会话累计、持久化、重启续算。
- **回合末判定**：先判冷却。冷却未同时满足 ⇒ 本次命中**当场丢弃**：不写待发、不排下次、不保留任何候选；本步不注入、不写该类审计。
- **冷却满足后的新命中**：只在紧接的下一模型步注入一次；该步仍复核目标仍 active、仍有未勾项、不等拍板 / 待确认完成、开关开启。没有新的最终回复再次命中就一直不发——不补发旧命中。
- **开关关闭**：不更新冷却、不产生补发队列；到点仍写 `injected:false, chars:0` 审计。只有实际注入成功才更新 `lastInjectedStep / lastInjectedTurn / lastInjectedAt`。
- **未过提醒不变**：新出现带验收载荷的 `reject` 或 `reviewer-down:` / `milestone-lock:` 的 `owed` 仍在下一个模型步一次性注入《里程碑未过提醒》，不按 24/4 冷却卡、不更新更新提醒冷却、仍受持久水位 `acceptanceFailedWatermark` 控制；与更新提醒共用 `milestone-reminder` 类与开关。

### 2.2 状态文件（v2；彻底没有 `pendingReminder`）

`<stateDir>/milestone-reminder.json` 归约结果：

```json
{
  "version": 2,
  "sessions": {
    "<sessionId>": {
      "stepSeq": 0,
      "lastInjectedStep": 0,
      "lastInjectedTurn": 0,
      "lastInjectedAt": 0,
      "pendingFailedReminder": false,
      "acceptanceFailedWatermark": -1
    }
  }
}
```

- 状态版本保持 **2**，不再引入任何待发字段；`normalizeMilestoneReminderState` 的返回对象不含 `pendingReminder`。
- 旧 v1 / v2 原始数据即使带 `pendingReminder`，读入时一律忽略丢弃，不出现在归一化结果、不恢复待发、不补发旧提醒。
- 保留字段与旧兼容：`stepSeq / lastInjectedStep / lastInjectedTurn / lastInjectedAt` 非负有限数值；`pendingFailedReminder` 布尔（一次性未过待提醒）；`acceptanceFailedWatermark` 非负整数或 `-1`。坏形状 / 宿主键 / 原型键丢弃。

### 2.3 完成句与英文覆盖

- **中文完成表达**：既有词表全部保留，新增 **「验收通过」**；**否定排除词**新增 **「未验收通过」**（防止「未验收通过」包含「验收通过」被反向误判为完成）。「验收还没通过」「验收未通过」等仍因否定词排除。
- **英文完成表达**（单独英文词表、按词边界匹配、大小写不敏感，不塞进中文 `includes`）：至少覆盖 `done / completed / finished / implemented / fixed / resolved / passed / verified / merged / released / shipped / deployed / delivered / landed`、`tests pass / tests passed / all tests pass / all tests passed`、以及验收通过的常用自然写法：`acceptance passed / acceptance pass / acceptance check passed / acceptance checks passed / acceptance criteria passed / acceptance criteria met / acceptance criteria are met / acceptance criteria have been met / acceptance criteria were met / acceptance criteria satisfied / acceptance tests passed / validation passed / validation succeeded / validated / verification passed / acceptance succeeded` 等；`is complete / are complete / now complete / fully complete / signed off` 等自然写法也认。
- **英文否定 / 未完成 / 计划排除**：`not / never / failed / failure / error / broken / unresolved / pending / todo / still need / need to / not yet / plan / will / would / going to / next / later / if / should / maybe / might / must / hope / in progress / remaining / tomorrow / soon` 等；英文否定缩写（`don't / isn't / hasn't / won't …`，含弯撇号）统一识别；`undone / redone / unfinished / uncompleted / preapproved` 等更长单词不因子串误命中。
- **英文问句**：句末 `?`，或句首助动词 / 疑问词（`should / would / could / can / will / is / are / was / were / do / does / did / have / has / had / why / how / what / when / where / which / who / whom / whose / whether`，按词边界、忽略大小写，允许前置引号 / 括号 / 列表符号）。
- **英文切句**：按英文句号 `.` 切句（仅当句号后可接收尾引号 / 括号再跟空白或行尾），保护 `v1.2`、`Node.js`、`dist/client.js`、`e.g.`、`i.e.`、`etc.`、`vs.`、`Mr.`、`Dr.` 等缩写/版本号/路径，不误切；中文句末标点、`! ? ;` 与换行继续切。中英混排各按各的标点。
- **共有实词线索**：`contentCluesOf` 的拉丁线索改从去停用词后的文本取；`CUE_STOP_WORDS` / `stripCueStopWords` 补英文停用词（`the / a / an / is / are / was / were / be / and / or / to / of / in / on / for / with / by / from / that / this / it …`），英文按词边界、大小写不敏感抹除（不伤路径 / 文件名 / 更长单词），中文仍按子串抹除；`MILESTONE_GENERIC_CLUES` 补 `all / finished / completed / complete / ready / checks / check / verified / validated / validation / acceptance / implemented / fixed / resolved / merged / released / shipped / deployed / delivered / landed / tested / success / successful / passes` 等泛词。保留中文二元线索与原有中文语义。
- **文案与匹配不变**：软提醒文案 B 与《里程碑未过提醒》逐字不变；不点名、不拼 id；`matchPendingMilestones` 仍返回全部命中项、按 pending 原序、不排序不截断。

---

## 3. 空转口径清理与强制打断

- **空转只保留三层口径**：等待态豁免（主会话有 running 子代理）→ 终态豁免（里程碑全部终态且没有自己能做的活）→ 多窗口燃烧率（长窗 8 个子轮填满、无推进轮占比 > 0.6 且最近 1 轮仍无推进；迟滞阈值 0.3）→ 其余 not-idle。**硬编码层 3 证据式重复已删除**（同一动作→同一观察 4 次 / 同一动作→同一报错 3 次 / 连续自说自话 3 条 / 乒乓 6 个来回及其 `IDLE_V2_LAYER_REPEAT` 与 4/3/3/6 阈值/默认选项全部移除）。
- **推进口径不变**：新里程碑、新写入落地、新派活、新读数、向用户提问、新用户正文等结构信号仍算推进。
- **强制打断前三项继续独立**：工具连续报同一个错 / 循环检测 / 文本重复不受空转清理影响，仍各自按设置页阈值独立工作、仍受同一个总闸管理。
- **空转拦截档位 `detectFrom` 真实生效**：`decideIdleAction` 读取档位的 `detectFrom` —— 连续判空转计数达到 `detectFrom` 才给第一次提示，之后每轮一次提示、提示次数用完后下一轮才停；默认档 `r3-hint2-stop5`：第 1–2 次 continue，第 3/4 次提示，第 5 次停；`r4-hint2-stop6`：第 1–3 次 continue，第 4/5 次提示，第 6 次停；无限档第 3 次起每轮提示不拦截。停下后每 8 轮最多再拦一次的口径保留。
- **删除旧 goal_ask 旁路**：空转里旧的「第 2 轮固定发 ask 卡提示」整套（`IDLE_ASK_CARD_PROMPT` / `IDLE_ASK_CARD_ROUND` / `idleAskCardDue` / `idleAskCardText` / `askCardText` / `noProgressRounds` / `askCardGiven` / `askCardAllowed` / `askCardGivenStates` / `idleNoAdvanceTurnStreak`）全部移除；设置页「空转拦截」那一行说明删掉「第二轮会固定有一个发 ask 卡的提示。」，最终文案为「拦截越早越省 token 但越容易误拦，越晚越少误拦但空转多烧 token，需权衡。」。
- **「待用户决定提醒」独立成类**（见 §4），与空转彻底拆开、互不替代、互不抢槽。

---

## 4. 待用户决定提醒（`goal-ask-followup`，独立注入类，默认开启）

- **定位**：模型在**最终回复**里向用户要决定、但还没用 `goal_ask(action:"ask")` 把问题挂起时，提醒模型把问题挂起；与 `milestone-reminder`（更新 / 未过）、`pending-question`（已挂起问题的陪伴）三套互不替代；不要求目标 active；只在主会话（root）判定，子会话不注入。
- **关键词（中文 + 英文）**：只匹配最终回复正文**末尾 500 个 Unicode 码点**内的句子/短语。中文按高精度请求 / 问句 / 条件承诺式族；英文按词边界、大小写不敏感，覆盖直接回话（`reply / respond / let me know / tell me / get back to me / say the word / your call / up to you`）、请求式（`please confirm/approve/review/decide/choose/pick/reply…`、`can/could/would/will you + 动词`）、条件式（`if you agree/approve/are happy/are okay/that works/looks good/all good … → I'll/we'll/proceed/go ahead/start`）、选择/问句（`A or B? / option 1 or 2? / which … do you want? / should I/we …? / would you like me to …? / does that work?`）、审批按钮（`click Approve & Run / approve the plan`，须有请求上文）；回执 / 已批准 / 无需回复（`your approval was received / already confirmed / no action needed / no reply needed / for your information / FYI`）与普通进度汇报里的 `approved` 不命中。
- **计时与触发（先到者）**：提问后记一条待提醒（每会话一条；新的问句重置起点，`askedTurn / askedStep / dueNextStep` 等落盘 `goal-ask-followup.json`，跨重启保留）：① 紧接的下一 turn（`turn > askedTurn`）结束时置为下一次模型步到期；② 或提问后累计到第 **12** 个模型步（跨 turn 不清零）；两者先到者在之后的下一模型步开头注入一次。
- **抑制 / 清除 / 一次**：用户先回复（含卡片回答 / 自动结算）、本 turn 或待提醒期间模型已调用 `goal_ask(action:"ask")`、当前已有待答问题 ⇒ 清掉待提醒、不注入；每个待提醒只到期一次，发完即清；没有其他事可做就停手等回复，不把目标标成完成。
- **开关与审计**：类名 `goal-ask-followup` 追加在 `INJECTION_TOGGLE_CLASSES` 末尾（总类数 15），`INJECTION_TOGGLE_DEFAULTS['goal-ask-followup'] === true`；设置页「插话开关（事件类）」新增独立一行：label「待用户决定提醒」，hint 逐字为「模型在最终回复里问你要不要拍板、你一直没回复时，会在自动续跑继续时提醒模型用 goal_ask 把问题挂起；挂起后只需提示你到输入框右上方铃铛查看。关掉只是不再提醒，不会自动回答你，也不拦工具。」。关掉只停注入；到点时仍走统一出口写 `injected:false, chars:0` 并清待提醒不重试；重开不补发，新问句才再触发。
- **逐字文案（127 个 Unicode 码点）**：

```
【待用户决定提醒】用户还没回复刚才需要他决定的事项，可能暂时不在电脑前。请用 goal_ask(action:"ask") 把刚才的问题挂起；挂起后正文不用再重复完整问题，只提示用户在输入框右上方的铃铛查看。没有其他事可做就停手等回复，别把目标标成完成。
```

---

## 5. 其余用户意图关键词的双语补齐

- **目标完成确认（`completionConfirmationVerdict`）**：保留中文既有词与「否定优先」；`COMPLETION_REJECT_MARKERS` / `COMPLETION_APPROVE_MARKERS` 补常用英文：肯定如 `done / completed / finished / finish it / ship it / go ahead / approved / looks good / all good / sounds good / lgtm / confirmed / good to go …`；否定如 `not yet / not done / wait / hold on / keep going / continue / still broken / still not fixed / pending / unfinished / redo / more to do / needs work …`；英文否定缩写统一先判否定，所以 `not done` 绝不被 `done` 先命中；英文按词边界（`undone / uncompleted / preapproved` 不误命中），大小写不敏感；中文仍按子串匹配。
- **纯应答（`PURE_ACK_TEXTS` / `isPureAck`）**：保留既有项与「去标点后长度 < 2 即豁免」口径；补常见英文纯应答：`got it / sure / alright / all right / sounds good / looks good / continue / go ahead / go on / keep going / understood / I see / noted / cool / great / nice / perfect / fine / yep / yeah / yup / nope / thanks a lot / thank you very much …`；名单与输入做同一归一（去标点/空白 + 小写）后**整句精确匹配**（带后续要求的句子不算纯应答）。
- **明确无需处理（`NO_ACTION_PHRASES` / `hasNoActionDeclaration`）**：保留中文短语与「正文里有 `?` 或 `？` 就不算无需处理」口径；补英文：`no action needed / no action required / no changes needed / no changes required / nothing to do / nothing needs to be done / for your information / FYI / just an FYI / no follow-up needed / no follow-up required / no response needed / no reply needed / informational only / not actionable …`；英文按词边界、大小写不敏感，`nothing to do with …` 习语不算；保留采集时就地判定 `bodyNoAction`。
- **用户不满 / 驳回快速预筛（`judgeUserReject`）**：不改主语义判定，仅 `explicit / vague` 词表补英文并保持 explicit 优先：明确如 `wrong / not what I wanted / not what I asked for / redo / still not fixed / not fixed / still broken / doesn't work / not working / not yet / not done / you misunderstood …`；含糊如 `how does this work / are you sure / is this right / does this work / seems off / looks odd / not sure / questionable / i guess / hmm …`；英文按词边界、大小写不敏感，排除语境 `nothing wrong / not wrong` 等先判 none；中文旧语义与 `reason` 格式不变。
- **敷衍对账理由（`isLazyAckReason`，低优先软提示）**：整句补 `looks fine / looks good / no change / no changes needed / same as before / unchanged / nothing changed / still accurate / as before / lgtm …`，带具体依据的长句仍不算敷衍。

---

## 6. 关键词语言范围与边界（README 中英文同步声明）

- 以下关键词判定支持**中文和英文**：里程碑完成句 / 否定 / 问句 / 共有线索、待用户决定提醒、目标完成确认、纯应答、明确无需处理、用户不满快速预筛。英文按单词边界与句末标点判定，大小写不敏感；中英混排同样适用。
- **如实边界**：这不是语言识别器；规则是基于关键词 / 句式 / 标点的确定性判定。英文规则以人工构造的正反例单元测试覆盖，**没有与中文同规模的英文线上样本 / 实测数据，不宣称英文准确率**；承诺 / 欠账抽取（`detectPromises`）的完整英文支持**不在本轮范围**；验收员 / 抽取模型等由 LLM 做语义判断的环节不是关键词表，不在「关键词双语」声明内。

---

## 7. 设置页与客户端

- 注入按类开关从 **14 类 → 15 类**（`src/rules.js` 的 `INJECTION_TOGGLE_CLASSES` 与 `src/client.js` 的 `INJECTION_TOGGLE_KEYS` 逐项同序）：末尾新增 `goal-ask-followup`，label / hint 与 §4 逐字一致；服务端 / 客户端 / `dist/client.js` 一致，默认开。
- 「空转拦截」行说明更新为 §3 的最终文案，旧句「第二轮会固定有一个发 ask 卡的提示。」不再出现。
- 里程碑更新提醒、目标创建提醒、待用户决定提醒各自独立开关与独立审计类；关掉续跑提醒不影响其它类。

---

## 8. 证据脚本、测试与文档同步

- `scripts/evidence-0.5.0.mjs` 同步新口径并新增 `[2.5]` 待用户决定提醒检查（共 **16 条**）：
  - `[2.3]`：中文「验收通过」命中 /「未验收通过」不命中；英文完成句 / 验收通过正例与否定 / 计划 / 问句反例、大小写与词边界；状态 v2 无 `pendingReminder`（旧数据带该字段被忽略）且 v1 兼容；运行层实录改为「冷却中命中丢弃 → 到点无新命中不补发 → 新命中才注入一次并更新冷却 → 未过提醒仍一次性」。
  - `[2.4]`：开关末尾为 `goal-ask-followup`（15 类）；新增运行层完成冻结 2-turn 检查（T=3/4 ⇒ 静默到 T+3 起第一个偶数轮，逐字《目标已完成·后续提醒》）。
  - `[2.5]`：`goal-ask-followup` 常量逐字（127 码点）/ 状态文件 / 独立类第 15 位默认开；中文 + 英文代表性正反例；末尾 500 码点窗口；累计 12 步与下一 turn 结束先到先得、只到期一次。
- `test/evidence-script.test.mjs` 同步 16 行读数 / `合计 16 条：16 通过 / 0 未通过`；保留干净检出可跑与变异反证（改坏冷却阈值 / 文案 / 状态等必须让对应项报红）。
- 权威测试文件（对应实现任务维护）：`test/goal-create-reminder-wiring.test.mjs`、`test/milestone-reminder.test.mjs`、`test/milestone-reminder-wiring.test.mjs`、`test/goal-ask-followup.test.mjs`、`test/goal-ask-followup-wiring.test.mjs`、`test/idle-*/sentinel-idle-v2`、`test/goal-confirm-gate.test.mjs`、`test/sentinel-message-state.test.mjs`、`test/sentinel-activity.test.mjs`、`test/shortfall.test.mjs`、`test/client-settings-toggles.test.mjs`、`test/lane-settings-cards.test.mjs` 等。
- README 中英文、CHANGELOG 顶部未发布条目、本需求文档与实现一致；不写未产生的读数、不改版本号、不虚报「全通过」；全量回归 / 证据 / 实测记录由集成与验证关卡留档。

---

## 9. 取代关系（旧文档 → 本轮口径）

| 旧文档位置 | 旧口径 | 本轮口径（本文档） |
| --- | --- | --- |
| requirements-milestone-reminder-acceptance-20261219.md §1.3 / §1.4 / §6 / §7 / §8 | 冷却期命中写 `pendingReminder` 待发、跨重启保留、到期补发；状态 v2 含 `pendingReminder` | 冷却期命中当场丢弃、不写待发、无新命中不补发；状态 v2 彻底移除 `pendingReminder`，旧数据带该字段被忽略丢弃（§2） |
| 同上 §1.1 / §1.2 | 完成词仅中文旧表、线索仅中文为主、没有英文规则 | 中文补「验收通过 / 未验收通过」，英文完成 / 验收 / 否定 / 问句 / 切句 / 停用词 / 泛词补齐（§2.3） |
| requirements-simplify-20261217.md §1.D / §2.4.4 / §4.3 / §5 / §8 等 | 早期「冷却中丢弃」后被上一版改成「落盘待发保留」 | 最终口径回到「冷却中命中当场丢弃、不落盘待发」，并明确取代此前两版（§2.1） |
| 旧版空转口径（层 1–4 含层 3 证据式重复） | 四层：含同一动作→同一观察 4 / 同错 3 / 自说自话 3 / 乒乓 6；「第 2 轮固定 ask 卡提示」；档位 `detectFrom` 未读取 | 三层：等待 / 终态豁免 + 多窗口燃烧率；旧层 3 与 ask 卡旁路删除；强制打断前三项独立；`detectFrom` 真实生效（§3） |
| 旧版目标创建提醒 | 已完成旧目标照旧在双数轮发《目标创建提醒》催 `declare` 新建 | 完成后冻结 2 个 turn，自 T+3 起第一个偶数轮改发《目标已完成·后续提醒》（restart / add / amend），不再催 declare 新建（§1） |
| 旧版 goal_ask 提示（挂在空转第 2 轮固定提示里） | 夹在空转提醒里，由连续第 2 次空转旁路带出 | 独立注入类 `goal-ask-followup`（设置页「待用户决定提醒」），独立开关 / 状态 / 审计；12 累计模型步或下一 turn 结束先到注入一次（§4） |
| 语种审计旧口径 | 多处关键词只认中文 | 明确中英覆盖清单与边界，README 中英文声明（§5 / §6） |
