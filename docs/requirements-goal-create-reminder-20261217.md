# 「目标创建提醒 + 去掉系统提示段」实施契约（定稿）

> **已废止（2026-12-17 22:26 用户拍板，rev2）**：本文件中「旧文案 181 字 + 出现真实交付动作才提醒」的口径已被取代。现行口径：**只在主会话仍无目标且轮到双数轮（第 2、4、6…轮）时注入一次新文案（210 字，条件式：已确认实施方案要落地才建目标；讨论方案 / 查资料 / 改文档这类小活不用建）**；不再看交付证据。以 README 与 `src/goal-create-reminder.js`、`test/goal-create-reminder*.test.mjs` 为准；下文只作历史存档。

| 项 | 值 |
| --- | --- |
| 文档性质 | requirements / 可直接执行的中文实施契约（定稿） |
| 作者 | implementer-4（需求/契约负责人，任务 t1） |
| 日期 | 2026-12-17 |
| 工作树 | `plugins/dsh-goal-contract/.agents/worktrees/dsh-c180627a-d7f8` |
| 分支 / 基线 | `dsh-c180627a-d7f8` / `783043d`（0.5.3 + 上一轮简化目标契约与里程碑更新提醒） |
| 本任务唯一写区 | `docs/requirements-goal-create-reminder-20261217.md`（仅新增这一份文档；旧契约 `docs/requirements-simplify-20261217.md` 不改） |
| 下游执行者 | A = implementer-1；B = implementer-2；C = implementer-3；共享收口 = implementer-4 |
| 不在本契约范围 | 改版本号、commit、push、发版、改 profile、碰主检出、真机重载（真机验收由队长在集成重载后做） |

> 本契约把用户 2026-12-17 的三条拍板钉成**可观察行为 + 精确接口 + 唯一写区**。实现时若现行代码与本契约冲突，以本契约为准；若要变更口径，先由队长修订本契约，不允许实现者各自另定口径。本契约**没有未决的用户口径**；下文的实现细节（文案 label/hint、reason、状态字段、兜底 turn 键等）均已定稿，照做即可。

---

## 1. 用户硬口径（不得改口径）

### 1.1 新增「目标创建提醒」的节奏（第一条拍板）

1. 第一次提醒：主会话（root）本身或其子会话出现**首个真实交付动作**、且 root 仍无目标时，在**下一个主会话模型步**（root 的下一次 `agent/pre-step`）检查并注入一次。
2. 第一次提醒出现之后，只要本会话目标依旧没创建：**后面每个新 turn 提醒一次**（每 turn 至多一次）；**不再按模型步数冷却、不设 24 步阈值、不设 4 turn 冷却、步数不作为再次提醒的门槛**。
3. 同一 turn 内多步**绝不重复**提醒。
4. 直到模型创建目标为止（注入前查目标账本：已有目标就停止 / 不注入，见 §2.3）。
5. **若载荷里的 turn 缺失，兜底绝不能退化为「每个模型步都提醒」**（兜底口径见 §2.2.3；拿不到可靠的新 turn 证据就不注入）。
6. 不自动创建目标、不阻断工具调用 / turn；只提醒主会话，子代理会话不被注入（§2.3 / §2.1.4）。

### 1.2 文案（第二条拍板）

必须**逐字**使用用户在 2026-12-17 给出的版本（含全部中文标点、括号、冒号、空格）：逐字文本见 §2.9；代码里是 `GOAL_CREATE_REMINDER_TEXT`，不允许改写、拼接变量、加前后缀、换行或加粗。`chars` 按该常量码点数计算。

### 1.3 去掉系统提示段（第三条拍板）

插件**不再**把「Goals and milestones」系统提示段挂到宿主的 systemPrompt 服务（即 `src/tools.js` 里的 `GOAL_SYSTEM_PROMPT_SECTION_*` 常量、`registerGoalSystemPromptSection`、`registerGoalTools` 内的调用、相关过期注释全部清除，不保留重复的静态系统提示）。测试、README、evidence 同步；并加**防复活守卫**。**注意：四条工具 description 仍有工具说明，不在本次移除范围，一个字都不改**（§2.7）。

### 1.4 实现写区固定划分（并发不重叠）

- **A（implementer-1）**：核心模块 `src/goal-create-reminder.js` + `src/index.js` 接线 + `src/rules.js` 类清单 / 默认 / 旧 `noGoalReminderText` / `noGoalWork` 死残留清理 + 相关测试（含新增 `test/goal-create-reminder.test.mjs`、`test/goal-create-reminder-wiring.test.mjs`）。
- **B（implementer-2）**：**仅**系统提示段移除（`src/tools.js` + `system-prompt-goals-milestones` / 新移除守卫 / `goal-change-gate` / `tool-descriptions` / `universality` 等测试）。
- **C（implementer-3）**：客户端设置页镜像 / 标签 / `dist/client.js` 重建 + `README.md`、`README.en.md` + `test/client-settings-toggles.test.mjs`。
- **共享收口（implementer-4，在 A/B/C 落盘后做）**：`test/index.js`、`test/mechanism-guards.test.mjs`、`scripts/evidence-0.5.0.mjs`、`test/evidence-script.test.mjs`。
- 每个文件唯一归属，完整清单见 §3；固定新测试文件名：`test/goal-create-reminder.test.mjs`、`test/goal-create-reminder-wiring.test.mjs`（A），`test/system-prompt-section-removed.test.mjs`（B）。C 不新增测试文件，只扩 `test/client-settings-toggles.test.mjs`。

### 1.5 测试 / 验证 / 真机验收

- 每路给定可重跑 verify 命令（§4）；必写用例矩阵（§4.3）逐条是可观察行为，并含**反证 / 判别力**用例（旧行为或坏实现必红）。
- 全量 `node --test test/` **0 fail** 是合入前硬门槛；语法检查、`node src/client.js` 幂等、源码守卫全过。
- 真机验收由**队长在集成重载后**做，清单见 §6；本契约与实现阶段不重载。

### 1.6 版本 / 提交 / 数据边界

- 不 push、不抬版本号（`package.json` 版本仍 `0.5.3`）、不改 `CHANGELOG.md`、不改 profile、不碰主检出、不 commit（t1 只写本契约；实现阶段由队长安排收口）。
- **临时验收 / 旧数据不动**：测试只用 `os.tmpdir()` 下自建临时目录并在 `finally` 清理；不读不改不删用户旧 `data/`、旧账本、旧 `stateDir` 数据；真机验收不清理旧数据目录。
- 不改 `src/milestone-reminder.js` 的既有冷却行为与 `test/milestone-reminder.test.mjs` 的既有断言（只由 A 调整 `test/milestone-reminder-wiring.test.mjs` 中「类清单位置」的 2 行，见 §3.1）。

---

## 2. 精确契约

### 2.1 通用触发证据（不依赖任何第三方插件）

#### 2.1.1 证据来源与时序

- **唯一来源**：成功完成的工具调用结果（现有 `ctx.on('tools/result', (execution, result) => …)` 处理器的成功分支，`result?.isError !== true`）。失败 / 被拒的调用（`isError === true`）**不算证据**。
- **不得新开同一事件的第二个监听器**：本仓注释明确「`ctx.on` 在本机/测试宿主可能是覆盖式注册」。证据记录必须**嵌入现有 `tools/result` 回调**的成功分支（`failCounter.reset(...)` / `goalUpdateTips` 附近、`return;` 之前）；不得另写 `ctx.on('tools/result', …)` 或 `ctx.on('tools/post-execute', …)` 去抢事件（会顶掉既有处理器）。
- 只读取「工具名 + 参数 + `actionFromExecution(execution)` + 当前会话可信工作区根（`sessionRoots.get(sessionId) ?? ''`）」，**不读工具输出正文 / 助手回复 / 推理过程**，不调 LLM，不看任何 AgentTeams 事件。
- 判定成功后：把**归属的 root 会话**的 `deliverySeen` 置 `true`、`evidenceAt = Date.now()`（若原本已是 `true` 不重复写盘），立即落盘（失败只 debug，不阻断工具结果）。证据只在内存 / 状态文件里留布尔与时间戳，不留参数全文。
- 判定函数出错一律 fail-open（只 debug，不影响工具结果与 turn）。

#### 2.1.2 一次成功调用是不是「真实交付动作」：纯判定 `isGoalCreateDeliveryEvidence`

纯模块导出函数（§2.4），签名：

```js
export function isGoalCreateDeliveryEvidence({ tool, args, action, tmpDir, workspaceRoot } = {}) // -> boolean
```

入参：`tool` 工具名；`args` 参数对象（`toolCallArgs(execution)` 的结果）；`action` = `actionFromExecution(execution)`；`tmpDir` 默认 `os.tmpdir()`；`workspaceRoot` 当前会话可信工作区根（取不到为空串）。**调用方只在 `result?.isError !== true` 时调用它**（函数自身不重复看 result）。判定按以下顺序，全部为确定性规则、坏输入不抛错（返回 `false`）：

1. `name = String(tool ?? '').trim()`；空 → `false`。
2. **不是交付动作的调用先排除**（返回 `false`）：
   - 本插件自己的工具 / 协调 / 提问类：`isCoordinationTool(name) === true`（覆盖 `OWN_TOOL_NAMES` 四工具：`goal_lifecycle` / `goal_milestone` / `goal_note` / `goal_ask`，以及 `send_message` / `claim_task` / `update_task` / `status` / `ask_user_question` 等协调类）。
   - 派活类：`isDispatchTool(name) === true` 或 `isUserRequestedDispatchTool(name) === true`（`subagent` / `subagent_fork` / `workflow` / `*_send_message` / `*_create_task` / `*_add_member` / `*_claim_task` / `*_update_task` 等；派活本身不是交付，子会话自己的工具调用会另行归到 root）。
   - **桌面控制族**：`ROUTE_DESKTOP_TOOL_PREFIXES`（`cua_driver`、`cua_`、`computer_control`、`computer_use`、`desktop_control`）任一为前缀 → `false`。它们读 / 写意图无法从名称与参数稳定判定，宁可不以它为证据；**只读 `run_code` 会话（含 `cua_run_code`）因此不会触发**。
   - **`run_code` 家族**：工具名匹配 `/(^|[._-])run_code$/iu`（如 `run_code`、`cua_run_code`、`xxx_run_code`）→ `false`。理由同上：通用脚本运行器从代码文本判只读不可靠，整族不作为交付证据。
   - 计划 / 记意图类：`isPlanIntentTool(name) === true`（如有）→ `false`。
3. **命令类**（`isCommandTool(name) === true`，且未被第 2 步排除）：
   - 取命令文本 `command = commandTextOf(action ?? { tool: name }, args ?? {})`（字符串 trim）；空 → `false`（判不了只读就不算证据）。
   - `isReadOnlyShellCommand(command) === true` → `false`（纯只读命令不算；与既有只读尺子**同一套**，不另写白名单）。
   - `isTempOnlyShellCommand(command, { tmpDir, workspaceRoot }) === true` → `false`（临时目录脚本口径见 §2.1.3）。
   - 其余 → `true`（非只读命令：写文件、装包、git 写类、改状态、`node -e` 写盘内联代码、运行仓库内脚本等）。
4. **非命令类**：
   - 若 `isRouteBlockingTool(name, action ?? { tool: name }, args ?? {}) !== true` → `false`（只读工具 / 认不出的工具默认不触发；`read` / `glob` / `grep` / `list` / `web_search` / `web_fetch` / `read_image` / `codekg_*` / `session_search` 等都在这里被挡）。
   - 若 `isWriteToolName(name) === true` 或 `action?.kind === 'write'`：取写入目标路径 `targetPath`（按顺序取 `args` 里第一个非空字符串键：`file_path`、`filePath`、`path`、`filepath`、`filename`、`file`、`target`、`destination`、`to`）。把 `targetPath` 归一为绝对路径：本身绝对则原样；相对且 `workspaceRoot !== ''` 则 `path.resolve(workspaceRoot, targetPath)`；取不到 / 值为空按「未知路径」。**归一后落在系统临时目录（`isUnderSystemTempDir(abs, { tmpDir }) === true`）→ `false`**；其余（工作区文件 / 非临时目录 / 未知路径的写类工具如 `apply_patch`）→ `true`。
   - 其余非命令非写类：`isMutatingAction(action ?? { tool: name }) !== true` → `false`；否则 → `true`（外部改状态类，如 `plugin_manager`、`mnemon_runtime_memory`、`mnemon_remember`、`mnemon_document_manage` / `create`、`mnemon_memory_body_*`、`schedule_create|update|delete`、`vault_run|apply|delete`、`continuum_restart|cancel_restart|handoff|park_goal|recover_now`、`terminal_*` 等，按既有 `isMutatingAction` / `isManageTool` 唯一尺子）。
5. 任何一步抛错 / 入参畸形 → `false`（每个 catch 必须 `// degrade: <≥8 字理由>`）。

`isTempOnlyShellCommand(command, { tmpDir, workspaceRoot })`（同模块内部函数，可不导出；若导出必须被 `src/index.js` 生产引用或被 index 调用，否则不导出）：

- 把命令文本里的环境变量临时目录写法（`$env:TEMP`、`$env:TMP`、`%TEMP%`、`%TMP%`、`$TMPDIR`、`${TMPDIR}`，大小写不敏感）替换为 `tmpDir`（用 `/` 连接）；
- 提取所有**绝对路径样式的 token**：Windows 盘符 `[A-Za-z]:[\\/]…`、UNC `\\\\…`、POSIX 以 `/` 开头（排除 URL 的 `://` 与 `//` 注释样）；按空白与 `"'`;|&<>()` 切词；
- 没有任何绝对路径 token → `false`（不能证明是临时目录脚本，仍按非只读命令算证据，例如 `node -e "fs.writeFileSync('src/a.js','x')"`）；
- 有 token 且**每一个**都满足 `isUnderSystemTempDir(token, { tmpDir }) === true`，且（`workspaceRoot === ''` 或不含落在/等于 `workspaceRoot` 下的 token）→ `true`（临时目录临时脚本，不算证据）；
- 否则 → `false`（含工作区 / 磁盘其它位置输出或同时混合临时与非临时路径 → 仍算证据）。

**正例（必须 `true`）**：

| tool | args / action 要点 | 说明 |
| --- | --- | --- |
| `write` | `{ file_path: "C:\\work\\proj\\src\\a.js" }`（非系统 tmp 的绝对路径；`action.kind='write'`） | 改工作区文件 |
| `edit` | `{ file_path: "C:\\work\\proj\\README.md" }` | 改工作区文件 |
| `write` | `{ file_path: "docs/a.md" }`（相对路径，`workspaceRoot` 非 tmp 或为空） | 工作区相对文件算交付 |
| `apply_patch` | 无可识别路径（`isWriteToolName` true，走 isRouteBlockingTool true） | 未知路径的写类工具按写算 |
| `pwsh` | `{ command: "Set-Content -Path docs/a.md -Value hi" }` / `git commit -m x` / `pnpm add x` / `node -e "require('fs').writeFileSync('src/a.js','x')"` | 非只读命令 |
| `pwsh` | `{ command: "node \"<tmpDir>/verify.mjs\" && Set-Content -Path C:\\work\\proj\\out.txt -Value x" }` | 含工作区输出的混合命令不算临时脚本 |
| `plugin_manager` / `mnemon_runtime_memory` / `schedule_create` / `vault_apply` 等 | 任意合法参数 | 对外改状态（`isMutatingAction` true） |

**反例（必须 `false`）**：

| 场景 | 输入 | 说明 |
| --- | --- | --- |
| 纯只读调研 | `read` / `glob` / `grep` / `list` / `read_image` / `web_search` / `web_fetch` / `codekg_query` / `session_search` 任一，成功结果 | 只读工具不触发；含昨天 94 步 / 4 轮只读 `run_code` 的会话 |
| 只读命令 | `pwsh { command: "Get-ChildItem" }`、`git status`、`Get-Content a.md`、`node -e "console.log(require('fs').readFileSync('a.md','utf8'))"`（只读内联） | 复用 `isReadOnlyShellCommand` 判只读 |
| run_code 家族 | `cua_run_code { code: "…任意代码…" }`、`run_code { code: "…" }`（即使代码里有写盘语句） | 整族不作为交付证据（保守，防只读 run_code 误报） |
| 桌面控制族 | `cua_getState`、`cua_getCapabilities`、`cua_click`、`computer_control_*` 等 | 读 / 写不可稳定判定，整族不触发 |
| 临时目录写文件 | `write { file_path: "<tmpDir>/verify-abc.mjs" }`、`edit { file_path: "<tmpDir>/sub/x.txt" }` | 系统临时目录里的临时脚本不算交付 |
| 临时目录跑脚本 | `pwsh { command: "node \"<tmpDir>/verify-abc.mjs\"" }`、`pwsh -File "<tmpDir>/check.ps1"`、`Set-Content -Path "<tmpDir>/out.txt" -Value x` | 所有绝对路径都在 tmpDir 且不含工作区路径 → 不算 |
| 本插件自己的工具 | `goal_lifecycle` / `goal_milestone` / `goal_note` / `goal_ask` 任意成功调用（含 declare / accept / note add） | 管理目标不是交付动作；不因其成功而触发 |
| 协调 / 派活 | `subagent`、`subagent_fork`、`workflow`、`send_message`、`ask_user_question`、`claim_task`、`update_task`、`agent_teams_create_task`、`agent_teams_update_task`、`agent_teams_send_message`、`intake_*` | 协调、派活不是自己动手交付；也不依赖 AgentTeams 事件 |
| 普通问答 / 未落地讨论 | 只有助手文本 / `assistant/message` / `turn-stopping`，没有任何成功且符合上表的工具结果 | 没有证据，永不触发 |
| 失败 / 被拒 | `write` 成功走不过 `isError` 检查（`isError:true`）或工具被闸拒绝 | 只有成功结果才算证据 |
| 未知工具 | 既非写 / 命令 / manage，也不在可识别副作用内（例如某只读新工具） | 默认不触发（宁可漏，不可误） |

#### 2.1.3 临时目录临时脚本口径

- 系统临时目录 = `os.tmpdir()`（运行时可注入 `tmpDir` 以测试）；严格在目录里面才算（复用 `src/notes.js` 的 `isUnderSystemTempDir`，不另写路径谓词）。
- 写类工具：目标路径（归一为绝对后）在系统临时目录里 → 不算证据。相对路径按 `workspaceRoot` 归一（工作区不在系统临时目录时算证据）。
- 命令类：只有「全部绝对路径 token 都在系统临时目录且没有工作区路径」的命令才算临时脚本（不算证据）；`node -e` 内联写盘、无绝对路径的命令按非只读证据算。
- 系统临时目录之外的临时物（工作区 `docs/` 临时文档、工作区里的脚本）照常算证据。

#### 2.1.4 root / 子会话归属（只提醒主会话）

- **归属目标 = root 会话**。在 `tools/result` 成功分支里对执行会话 `S = sessionIdOf(execution)` 求 `root = goalCreateReminderRootOf(S)`（`src/index.js` 内闭包函数，复用现有 `describeSession` / `agents` 服务与 `SESSION_LINEAGE_MAX_DEPTH`）：
  ```js
  // 伪代码（写进 src/index.js；A 实现）
  const goalCreateReminderRootOf = (sessionId) => {
    let current = String(sessionId ?? '').trim();
    if (current === '') return '';
    const seen = new Set();
    for (let hop = 0; hop <= SESSION_LINEAGE_MAX_DEPTH; hop += 1) {
      if (seen.has(current)) return '';            // 成环 ⇒ 不猜
      seen.add(current);
      const info = describeSession(current);        // 现有：{role:'root'|'member'|'unknown', parentId,...}
      if (info.role === 'root') return current;     // 找到主会话
      if (info.role !== 'member' || info.parentId === '' || info.parentId === current) return '';
      current = info.parentId;                      // member ⇒ 沿 parentId 继续上溯（支持嵌套子代理）
    }
    return '';                                      // 超过深度上限 ⇒ 不猜
  };
  ```
- **root 未知 ⇒ 保守不注入**：`S` 的 `describeSession` 返回 `unknown`（`agents` 服务缺失、会话不在宿主表、取不到父子关系、成环、超深度）→ 丢弃证据（不记任何 state，不写审计，不注入）。`member` 但 `parentId === ''` 同上。
- **子会话证据归属 root**：`S` 是 member（`header.origin === 'subagent'` 或 `delegationDepth > 0` 或 `parentSession` 非空，按现有 `describeSession` 判定）→ 证据记到 root 的 state 条目（`sessions[root]`）；**不**给子会话建条目。嵌套子代理逐级上溯到 root；中间任一层 `unknown` 即丢弃。
- **只注入主会话**：`agent/pre-step` 里先做 `describeSession(sessionId).role === 'root'` 检查；member / unknown 会话的 pre-step **整段跳过**（不读 state、不注入、不写审计、不改 state）。子代理会话永远看不到该提醒；它的交付动作只让 root 的下一步被提醒一次。
- 归属判定出错只 debug（`// degrade:`），不抛错；不因归属失败而影响工具结果 / turn。

### 2.2 首次提醒、每新 turn 一次、同 turn 不重复、turn 缺失兜底

#### 2.2.1 turn 键 `goalCreateReminderTurnKey({ turn, humanMark } = {})`

- **权威信号**：`payload?.turn`（宿主 `agent/pre-step` 的回合号）。若 `turn !== null && turn !== undefined && String(turn).trim() !== ''` 且 `Number(turn)` 有限且 `> 0` → 返回 `` `turn:${Number(turn)}` ``（与 humanMark 无关）。
- **缺失兜底**：`payload.turn` 缺失 / 非数 / `<= 0` → 改用**当前这一步里最后一条真人 user 消息的稳定标识** `humanMark = userTurnMark(decision.messages)`（现有导出，同一用户回合内稳定、用户再发话才变；自动排除宿主注入的续轮消息）。`humanMark` 非空（trim 后）→ 返回 `` `human:${humanMark.trim()}` ``。
- **两者都没有**（例如自动续轮且宿主没给 `turn`、上下文里没有真人消息）→ 返回空串 `''`。空串 ⇒ 不注入、不写审计、不改 state（**绝不能用 `currentTurns` / `turnCounters` 的每步自增计数、也不能用 `event.data.step` 当 turn 键**——那样会退化为每个模型步都提醒）。
- 返回串截断到前 200 个 UTF-16 码元（`String(...).slice(0, 200)`），`normalizeGoalCreateReminderState` 用同一规则截断，保证比较稳定。坏输入 / 抛错 → `''`（`// degrade:`）。

#### 2.2.2 是否到期 `goalCreateReminderDue({ goalExists, deliverySeen, turnKey, lastInjectedTurnKey, lastSuppressedTurnKey } = {})`

当且仅当全部成立返回 `true`：

1. `goalExists !== true`（已有目标 → 永不到期；见 §2.3）；
2. `deliverySeen === true`（还没出现真实交付证据 → 不提醒）；
3. `turnKey` 是非空字符串（trim 后非空）；
4. `turnKey !== lastInjectedTurnKey`（同一 turn 已经实际注入过 → 不再注入）；
5. `turnKey !== lastSuppressedTurnKey`（同一 turn 已因开关关闭评估并审计过 → 不再重复评估/审计）。

- **没有任何步数 / 步差 / 冷却时长参数或条件**：函数签名不含 `step` / `currentStep` / `lastInjectedStep` / `lastInjectedTurn`；即便调用方多传这些键也必须被忽略。步数不作为再次提醒的门槛。
- 真值表：

| goalExists | deliverySeen | turnKey | lastInjectedTurnKey | lastSuppressedTurnKey | 到期？ |
| --- | --- | --- | --- | --- | --- |
| false | true | `turn:2` | `turn:1` | `` | **true**（新 turn，无需新证据、不看步数） |
| false | true | `turn:1` | `turn:1` | `` | false（同 turn 已注入） |
| false | true | `turn:1` | `` | `turn:1` | false（同 turn 已因开关关评估过） |
| false | true | `turn:2` | `` | `turn:1` | **true**（新 turn；上次只是被开关关掉，不算实际注入） |
| false | true | `turn:1` | `` | `` | **true**（首次提醒） |
| false | false | `turn:2` | `` | `` | false（尚无证据） |
| false | true | `''` | `` | `` | false（turn 未知 ⇒ 保守不注入） |
| true | true | `turn:9` | `` | `` | false（已有目标） |
| false | true | `human:id:u-2` | `human:id:u-1` | `` | **true**（turn 缺失时的真人消息兜底：新 turn） |
| false | true | `human:id:u-1` | `human:id:u-1` | `` | false（同一真人消息，同 turn 多步） |
| 任意 | 任意 | 任意 + 额外传 `step: 1`/`currentStep: 1`/`lastInjectedStep: 100` | — | — | 结果只由上表 5 条决定，步数键一律忽略 |

#### 2.2.3 turn 缺失兜底（硬要求）

- `payload.turn` 缺失时**只能**用 `human:<userTurnMark>` 作为新 turn 的判据；同一条真人消息（同 id / 同标识）跨多个模型步保持不变 ⇒ 只提醒一次。
- 没有任何真人消息标识时 `turnKey === ''` ⇒ `goalCreateReminderDue` 恒 `false`：**N 个模型步都不注入、不写审计**。绝不退化为每个模型步都提醒。
- `currentTurns` / `turnCounters` 的兜底计数仍留给其它既有注入点用，**本提醒不得用它们当 turn 键**。

#### 2.2.4 状态机（每 root 会话独立；无冷却、无排队）

- **首次**：证据记录成功 → `deliverySeen=true, evidenceAt>0`（落盘）。root 的**下一个** `agent/pre-step`：
  - 读 root 账本：有目标 → 清 `deliverySeen=false, evidenceAt=0` 落盘，不注入、不写审计（§2.3）；
  - 无目标 → `goalCreateReminderDue` 用当前 `turnKey` 判真 → 走统一注入出口 `injectWithAudit`（§2.5）。
- **首次之后、目标仍不存在**：以后每个新 turn 的 root `agent/pre-step` 都 `due=true`（`turnKey` 与上次不同即可），**不要求新证据、不按步数、不设 24 步阈值、不设 turn 冷却**；同一 turn 内多步 `due=false`（`turnKey === lastInjectedTurnKey`）。
- **不排队 / 不留候选槽**：本提醒**没有**候选 Map / 队列 / 冷却计时。证据只是把 `deliverySeen` 置真的持久开关；提醒由「当前是 root + 无目标 + `deliverySeen` + 当前 turn 未评估过」**即时推导**。同一 turn 内再多证据不会追加一条，也不会把额外提醒攒到下一 turn（下一 turn 的提醒本来就是每新 turn 一次的固有节奏）。
- **实际注入才更新实际注入态**：`injectWithAudit` 返回 `injected === true` → `lastInjectedTurnKey = turnKey`、`lastInjectedAt = Date.now()`、落盘。返回 `injected === false`（开关关）→ **不更新** `lastInjectedTurnKey` / `lastInjectedAt`；只写 `lastSuppressedTurnKey = turnKey` 并落盘（每 turn 至多一次 `injected:false` 审计；下一 turn 若仍关着，再审计一行 false；重新打开后的下一个新 turn 恢复注入）。
- **turn 键变化不会逐 turn 无限累积**：每次只覆盖 `lastInjectedTurnKey` / `lastSuppressedTurnKey`（各存一个串）。

### 2.3 注入前查目标账本（已有目标就停止）

- root 的 `agent/pre-step` 里，在 `deliverySeen === true` 且 root 身份成立时，必须 `await ledger.read(rootSessionId)` 并用仓库唯一尺子 `contractIsEmpty(contract)` 判定：
  - `!contractIsEmpty(contract)` ⇒ **已有目标**：不调用 `injectWithAudit`，**不写任何 `goal-create-reminder` 审计行**；若 state 条目 `deliverySeen === true` 则清零 `deliverySeen=false, evidenceAt=0` 并落盘（表示已停止；`lastInjected*` 不动）。此后任何新 turn / 新证据都因 `deliverySeen !== true` 或 `goalExists` 不再提醒。
  - `contractIsEmpty(contract)`（含 `null` / 空契约）⇒ 仍无目标，按 §2.2 判到期。
- **目标检查以 root 账本为准**：子会话自己的账本无关；子会话声明目标不豁免 root 的提醒（除非 root 账本也有目标）。
- `ledger.read` 抛错 / 读失败：**本步不注入、不写该提醒审计、不清 state**（无法确认是否已有目标 → 保守）；只 debug（catch 里 `// degrade:`）。下一步重试。
- 目标在提醒后创建：下一次 root `agent/pre-step`（无论是否新 turn）读账本发现目标 → 走上面的清零 / 不注入 / 不写审计；同一 turn 剩余模型步也不再提醒（`deliverySeen` 已清或 goalExists 判定）。
- 已有目标时：不阻断任何工具、不创建 / 不修改账本、不写 note、不写欠账、不调 `goal_milestone(action:"accept")`。

### 2.4 纯模块 `src/goal-create-reminder.js`（A 新增）

- 纯函数模块：确定性、零文件 IO（只允许 Node 的 `os` / `path` 用于路径 / tmpDir 默认值）、不改入参、坏输入不抛错（返回 `false` / `''` / 干净空状态）。**不** import `index.js`，不 import `tools.js` / `client.js` / `ledger.js`；允许 import `./rules.js` 与 `./notes.js` 的既有纯函数（`rules.js` / `notes.js` 不得反向 import 本模块，防成环）。所有 catch 必须就地 `// degrade: <理由 ≥8 字>`。
- **导出清单（唯一，不得多也不得少；每个导出都必须在 `src/index.js` 生产代码中被 import 且实际调用，见 §4.4 mechanism-guards 预判）**：

```js
/** 注入类名（唯一；与 rules.js 的 INJECTION_TOGGLE_CLASSES、client 镜像同名）。 */
export const GOAL_CREATE_REMINDER_CLASS = 'goal-create-reminder';
/** 状态文件名（落在 <stateDir> 下）。 */
export const GOAL_CREATE_REMINDER_STATE_FILE = 'goal-create-reminder.json';
/** 逐字注入文案（§2.9；唯一一份，不得运行时拼接 / 改写 / 加前后缀）。 */
export const GOAL_CREATE_REMINDER_TEXT = '…（逐字见 §2.9，不是省略号）…';

/** 本轮 turn 键：优先 turn:<宿主回合号>；缺失时 human:<真人消息标识>；都无 → ''。规则见 §2.2.1。 */
export function goalCreateReminderTurnKey({ turn, humanMark } = {}) // -> string

/** 是否到期：§2.2.2 的五条 AND；没有 step/冷却参数。 */
export function goalCreateReminderDue({ goalExists, deliverySeen, turnKey, lastInjectedTurnKey, lastSuppressedTurnKey } = {}) // -> boolean

/** 规整落盘状态（§2.4.1）；坏形状回落 {version:1, sessions:{}}。 */
export function normalizeGoalCreateReminderState(raw) // -> {version:1, sessions: Record<rootSessionId, entry>}

/** 一次成功调用是不是真实交付证据（§2.1.2）。 */
export function isGoalCreateDeliveryEvidence({ tool, args, action, tmpDir, workspaceRoot } = {}) // -> boolean
```

- **不导出** `GOAL_CREATE_REMINDER_STATE_VERSION`、`…HEADLINE`、`isTempOnlyShellCommand` 等诊断性名字（测试直接断言 `normalizeGoalCreateReminderState(null).version === 1` 与文案常量前缀即可）；若实现需要额外 helper 保持为模块内私有（`function`/`const` 不 export）。**禁止**任何 `*_MIN_STEPS` / `*_COOLDOWN*` / `*_MIN_TURNS` 之类的导出或逻辑；模块内也不出现按步数冷却判断。
- import 建议（A 以实际使用为准、确保全部用到，不留死导入）：`actionFromExecution` 不必在本模块调用（`action` 由 index 传入）；需要 `isCommandTool`、`isWriteToolName`、`isCoordinationTool`、`isDispatchTool`、`isUserRequestedDispatchTool`、`isPlanIntentTool`、`isRouteBlockingTool`、`isReadOnlyShellCommand`、`commandTextOf`、`isMutatingAction`、`ROUTE_DESKTOP_TOOL_PREFIXES`（全部来自 `./rules.js`，若某名字未导出请 A 只在 `rules.js` 补导出或改用已导出等价物，不改判定口径）；`isUnderSystemTempDir` 来自 `./notes.js`。

#### 2.4.1 状态文件 `<stateDir>/goal-create-reminder.json`

形状（version 固定 `1`；`<stateDir>` 即 `diagnosticDir` / 配置 `stateDir`，与 `milestone-reminder.json` 同目录）：

```json
{
  "version": 1,
  "sessions": {
    "<rootSessionId>": {
      "deliverySeen": true,
      "evidenceAt": 1790000000000,
      "lastInjectedTurnKey": "turn:3",
      "lastInjectedAt": 1790000001000,
      "lastSuppressedTurnKey": ""
    }
  }
}
```

- `sessions` 的键**只**是 root 会话 id（子会话不建条目）。每项白名单 5 键：
  - `deliverySeen`: 严格 `raw.deliverySeen === true` 才算 `true`，否则 `false`；
  - `evidenceAt`: 非负有限数，否则 `0`；
  - `lastInjectedTurnKey`: 字符串 trim、截前 200 码元，否则 `''`；
  - `lastInjectedAt`: 非负有限数，否则 `0`；
  - `lastSuppressedTurnKey`: 同 `lastInjectedTurnKey` 规则。
- `normalizeGoalCreateReminderState(raw)`：非对象 / 数组 / `sessions` 非普通对象 → `{version:1, sessions:{}}`；跳过空键与 `__proto__` / `constructor` / `prototype`；坏条目丢弃；未知字段丢弃；用 `Object.defineProperty`（自有可枚举）写入防原型污染；绝不改入参、绝不抛错（catch `// degrade:`）。
- 读：文件不存在 / JSON 损坏 / 读失败 → 按空状态 `{version:1,sessions:{}}` 降级（ENOENT 不刷日志，其余只 debug）；写：`mkdirSync(recursive)` + `JSON.stringify(normalized, null, 2) + '\n'`；写失败只 debug，不阻断本轮（内存态继续工作）。
- 运行态放 `apply()` 闭包（`let goalCreateReminderState = null;` + `goalCreateReminderSessionStateOf(id)` 与 `lookupGoalCreateReminderSession(id)`），**不得**做模块级全局 Map（避免测试 / 多次 apply 串状态）。
- 预置状态文件测试：同 stateDir 重新 `apply` 后从文件读回续算（`deliverySeen` 仍在、`lastInjectedTurnKey` 相同 ⇒ 同一 turn 不重复；新 turn 照常提醒）。
- **不要为没有证据的会话建条目 / 写文件**：仅 `deliverySeen=true` 的 root 才会让 pre-step 进入判定；证据记录才首次创建条目。全新会话只跑 pre-step（无成功交付证据）后状态文件不应存在 / 不被写。

### 2.5 运行层接线 `src/index.js`（A）

#### 2.5.1 顶部 import 与状态读写 / 归属 helper

- `import { GOAL_CREATE_REMINDER_CLASS, GOAL_CREATE_REMINDER_STATE_FILE, GOAL_CREATE_REMINDER_TEXT, goalCreateReminderDue, goalCreateReminderTurnKey, isGoalCreateDeliveryEvidence, normalizeGoalCreateReminderState } from './goal-create-reminder.js';`
- 模块级（`apply` 外，照抄 `milestoneReminderStatePath` / `readMilestoneReminderState` / `writeMilestoneReminderState` 的形态，函数名换成 goal-create）：
  - `function goalCreateReminderStatePath(stateDir) { return path.join(resolveStateDir(stateDir), GOAL_CREATE_REMINDER_STATE_FILE); }`
  - `function readGoalCreateReminderState(stateDir, { logger = console } = {}) { … normalizeGoalCreateReminderState(parsed) … catch → degrade + normalize(null) }`
  - `function writeGoalCreateReminderState(stateDir, state, { logger = console } = {}) { … normalizeGoalCreateReminderState(state) + fs.writeFileSync … catch → degrade debug 返回 false }`
- `apply` 闭包内（紧邻里程碑更新提醒运行态 `const milestoneFinalReply = new Map();` / `let milestoneReminderState = null;` 之后，现有 `let goalCreateReminderState = null;` 所在的那一片）：
  - `let goalCreateReminderState = null;`
  - `const goalCreateReminderSessionStateOf = (sessionId) => { … 惰性 readGoalCreateReminderState(diagnosticDir,{logger})；hasOwnProperty 取条目；没有则 defineProperty 写 {deliverySeen:false,evidenceAt:0,lastInjectedTurnKey:'',lastInjectedAt:0,lastSuppressedTurnKey:''}；返回条目 }`
  - `const lookupGoalCreateReminderSession = (sessionId) => { … 惰性读；own property 且为普通对象才返回，不创建不落盘 }`
  - `const goalCreateReminderRootOf = (sessionId) => { … §2.1.4 伪代码；describeSession 为同闭包既有函数，SESSION_LINEAGE_MAX_DEPTH 为既有常量 … }`
- 既有 `describeSession` / `SESSION_LINEAGE_MAX_DEPTH` / `sessionRoots` / `userTurnMark` / `contractIsEmpty` / `ledger` / `injectWithAudit` / `injectionToggleEnabled` 一律复用，不另写第二套。

#### 2.5.2 证据记录（嵌入现有 `tools/result` 成功分支）

在 `ctx.on('tools/result', (execution, result) => { … if (result?.isError !== true) { … })` 的成功分支里（`failCounter.reset(sessionId, tool)`、`goalUpdateTips` 附近，`return;` 之前；**不要**新建监听器）加入（整段 try/catch fail-open）：

```js
try {
    const deliveryArgs = argsOfExecution(execution);
    const deliveryAction = actionFromExecution(execution);
    if (isGoalCreateDeliveryEvidence({
        tool,
        args: deliveryArgs,
        action: deliveryAction,
        tmpDir: os.tmpdir(),
        workspaceRoot: sessionRoots.get(sessionId) ?? '',
    })) {
        const deliveryRoot = goalCreateReminderRootOf(sessionId);
        if (deliveryRoot !== '') {
            const deliveryEntry = goalCreateReminderSessionStateOf(deliveryRoot);
            if (deliveryEntry.deliverySeen !== true) {
                deliveryEntry.deliverySeen = true;
                deliveryEntry.evidenceAt = Date.now();
                writeGoalCreateReminderState(diagnosticDir, goalCreateReminderState, { logger });
            }
        }
    }
} catch (error) {
    // degrade: 目标创建提醒证据记录失败只记调试日志，不阻断工具结果
    logger.debug?.(`[${name}] 目标创建提醒证据记录失败（不影响本次调用）: ${error?.message ?? error}`);
}
```

- 只在成功分支：失败 / `isError === true` 不记。
- 不消费 / 不改变 `result`；不阻断、不改回执。
- 记录首次证据时写盘一次；后续证据不重复写盘。写失败只 debug（内存 `deliverySeen` 已 true，本进程仍能提醒）。
- 对每个 root 的 `evidenceAt` 取首次时间（已有 `deliverySeen === true` 不覆盖）。

#### 2.5.3 pre-step 注入（放在里程碑更新提醒块之后、`turnEndTips` 之前）

在 `agent/pre-step` 主处理器里、`injectionToggles` / `injectionContext` 已算好、里程碑提醒块之后（约 `src/index.js` 12325 之后、`// ── ★★ 回合末提醒` 之前）插入一段（整段 try/catch fail-open；`turn` 用 `injectionContext.turn` 写审计，turn 键另由 `goalCreateReminderTurnKey({ turn: payload?.turn, humanMark: userTurnMark(decision.messages) })` 算）：

```js
// ── ★★ 2026-12-17：目标创建提醒（出现真实交付动作且仍无目标；首次后每个新 turn 一次直到建目标）
//   ★ 只提醒主会话（root）；子会话 pre-step 整段跳过。
//   ★ 不按步数冷却：turn 键来自宿主 payload.turn，缺失时退回真人消息标识；都无 → '' 不注入。
//   ★ 注入前查 root 目标账本：已有目标 → 清零 deliverySeen、不注入、不写该类审计。
//   ★ 开关 / 审计只走统一出口 injectWithAudit；开关关 → injected:false, chars:0 且不更新实际注入态。
try {
    const selfLineage = describeSession(sessionId);
    if (selfLineage.role === 'root') {
        const goalReminderEntry = lookupGoalCreateReminderSession(sessionId);
        if (goalReminderEntry && goalReminderEntry.deliverySeen === true) {
            const goalReminderTurnKey = goalCreateReminderTurnKey({
                turn: payload?.turn,
                humanMark: userTurnMark(decision.messages),
            });
            let goalExistsForReminder = false;
            let goalLedgerReadable = true;
            try {
                const goalReminderContract = await ledger.read(sessionId);
                goalExistsForReminder = !contractIsEmpty(goalReminderContract);
            } catch (error) {
                // degrade: 读 root 目标账本失败时本步保守不提醒，下一步重试
                goalLedgerReadable = false;
                logger.debug?.(`[${name}] 目标创建提醒读目标账本失败（本步不提醒）: ${error?.message ?? error}`);
            }
            if (goalLedgerReadable && goalExistsForReminder) {
                goalReminderEntry.deliverySeen = false;
                goalReminderEntry.evidenceAt = 0;
                writeGoalCreateReminderState(diagnosticDir, goalCreateReminderState, { logger });
            } else if (goalLedgerReadable && goalCreateReminderDue({
                goalExists: false,
                deliverySeen: goalReminderEntry.deliverySeen,
                turnKey: goalReminderTurnKey,
                lastInjectedTurnKey: goalReminderEntry.lastInjectedTurnKey,
                lastSuppressedTurnKey: goalReminderEntry.lastSuppressedTurnKey,
            })) {
                const goalReminderOut = injectWithAudit(decision, {
                    stateDir: diagnosticDir,
                    sessionId,
                    turn: injectionContext.turn,
                    toggles: injectionToggles,
                    className: GOAL_CREATE_REMINDER_CLASS,
                    text: GOAL_CREATE_REMINDER_TEXT,
                    reason: GOAL_CREATE_REMINDER_REASON,
                });
                decision = goalReminderOut.decision;
                if (goalReminderOut.injected) {
                    goalReminderEntry.lastInjectedTurnKey = goalReminderTurnKey;
                    goalReminderEntry.lastInjectedAt = Date.now();
                } else {
                    // 开关关掉（injected:false）：不更新实际注入态，只记本 turn 已评估，防同一 turn 重复审计。
                    goalReminderEntry.lastSuppressedTurnKey = goalReminderTurnKey;
                }
                writeGoalCreateReminderState(diagnosticDir, goalCreateReminderState, { logger });
                logger.info?.(`[${name}] 目标创建提醒${goalReminderOut.injected ? '已注入' : '未注入（开关关或形状不合法）'}（turnKey=${goalReminderTurnKey}）`);
            }
        }
    }
} catch (error) {
    // degrade: 目标创建提醒处理失败只记调试日志，不阻断本轮
    logger.debug?.(`[${name}] 目标创建提醒处理失败（不影响这一轮）: ${error?.message ?? error}`);
}
```

- `GOAL_CREATE_REMINDER_REASON` 固定字符串（写在 `src/index.js` 模块级或 apply 内常量）：`已出现真实交付动作且本会话仍无目标（每个新 turn 提醒一次，直到创建目标）`。
  - 注入成功审计行：`{ at, sessionId: root, turn: injectionContext.turn, class: 'goal-create-reminder', chars: Array.from(GOAL_CREATE_REMINDER_TEXT).length, reason: GOAL_CREATE_REMINDER_REASON, injected: true }`。
  - 开关关闭审计行：`injected:false, chars:0`，`reason` 由 `injectWithAudit` 自动追加为 `已出现真实交付动作且本会话仍无目标（每个新 turn 提醒一次，直到创建目标）；该类注入被设置页开关关掉`（沿用既有机制，不自己写审计）。
- 不写任何额外审计行：无证据 / 非 root / root 未知 / turn 键为空 / 同 turn 已注入或已抑制 / 已有目标 / 账本读失败 → **不产生** `goal-create-reminder` 审计行。
- 注入消息只由 `injectWithAudit` 追加（`injectedSessionMessage` 生成稳定 id、`source.kind='system'`）；不自己碰 `decision.messages`。
- 整段 fail-open；不调用 `goal_lifecycle` / 不改账本 / 不写 note / 不写欠账 / 不取消或阻断工具与 turn。

### 2.6 独立开关 / 设置页 / 审计口径

- `src/rules.js` 的 `INJECTION_TOGGLE_CLASSES` **末尾追加**（在 `'milestone-reminder'` 之后）：`'goal-create-reminder'`；`INJECTION_TOGGLE_DEFAULTS` 自动生成全 `true` ⇒ 默认开启。既有类名与顺序一律不动（最终顺序末三项：`'pending-question'`, `'milestone-reminder'`, `'goal-create-reminder'`）。
- `src/client.js`：
  - `INJECTION_TOGGLE_KEYS` 末尾追加 `'goal-create-reminder'`，与服务端 `INJECTION_TOGGLE_CLASSES` **逐项相等**。
  - `INJECTION_TOGGLE_CARDS` 的 `'event'` 卡（标题 `插话开关（事件类）`）`rows` 末尾追加一行，**逐字**：
    ```js
    Object.freeze({
        key: 'goal-create-reminder',
        label: '目标创建提醒',
        hint: '你已经动手干活、这个会话却还没有目标时，提醒你创建目标、里程碑及对应验收。关掉只是不再提醒；不会自动建目标，也不会拦工具。',
    }),
    ```
  - 保存仍走现有 `POST api/dsh-goal-contract/injection-toggles`（`buildInjectionTogglesRequestInit`），写回只带被改的类；`readInjectionTogglesFile` 自动按 `INJECTION_TOGGLE_CLASSES` 白名单接受新键，不需要另开路由。
- 审计：沿用 `normalizeInjectionAudit` 形状 `{at,sessionId,turn,class,chars,reason,injected}`；`class` 固定 `'goal-create-reminder'`；关掉仍然写 `injected:false, chars:0`（不实际注入、不更新 `lastInjectedTurnKey` / `lastInjectedAt`）；整段判定只经 `injectWithAudit`，异步落盘测试读取前 `await flushBoundedAppends()`（既有导出，来自 `src/state-route.js`）。
- 设置页其它卡 / 其它开关与判定 / 自动勾选均不受影响；关掉只停提醒，不改变证据采集与状态（`deliverySeen` 仍记）。

### 2.7 系统提示段整段移除（B：`src/tools.js`）

**删除清单（全部从 `src/tools.js` 清掉，连名字一起删）**：

1. 常量 `GOAL_SYSTEM_PROMPT_SECTION_NAME`（值 `'dsh-goal-contract:goals-and-milestones'`）、`GOAL_SYSTEM_PROMPT_SECTION_ORDER`（`121`）、`GOAL_SYSTEM_PROMPT_SECTION_TEXT`（以 `## Goals and milestones` 开头的整段英文稿）。
2. 函数 `registerGoalSystemPromptSection(ctx, { logger })`（含 `ctx.inject(['systemPrompt'], …)`、`systemPrompt.section(...)`、`sctx.effect(...)` 等整段）。
3. `registerGoalTools` 内的调用 `registerGoalSystemPromptSection(ctx, { logger });` 及紧邻的过时注释（「把…挂进 DSH 系统提示（每轮都在场）」）。
4. 其它指向该段的过期注释：`src/tools.js` 顶部导入区注释（约 195 行「DSH 系统提示段『Goals and milestones』…」）、`src/tools.js` 约 12365 行「（见 registerGoalSystemPromptSection：每轮都在场…）」等——全文件搜 `systemPrompt|Goals and milestones|goals-and-milestones|GOAL_SYSTEM_PROMPT|registerGoalSystemPromptSection` 归零。
5. **不删**：四条工具 description（及 `buildGoalToolDefinitions` / `GOAL_TOOL_NAMES` / `registerGoalTools` 的注册逻辑）；`rules.js` 的 `MILESTONE_PLAN_SYNC_REQUIREMENT` 常量（`routeGatePrompt` 仍在用）；任何工具的其它说明 / 参数 / 回执。

**防复活守卫**（`test/system-prompt-section-removed.test.mjs`，B 新增；并更新相关旧测试）：

- 静态：`src/tools.js` 不再导出上述 4 个名字（`import * as tools` 检查 `Object.hasOwn` 为 false）；扫描 `src/**/*.js`（递归、数量现算并打印）中 `Goals and milestones`、`goals-and-milestones`、`GOAL_SYSTEM_PROMPT_SECTION`、`registerGoalSystemPromptSection`、`systemPrompt` 命中数 === 0。同一扫描函数对合成文本 `## Goals and milestones` / `systemPrompt.section(...)` 必须报 ≥1（证明守卫有判别力，不是恒空）。
- 行为：构造带 `systemPrompt.section(spec)` 记录器的假 ctx（`inject` 按依赖分发、`tools.register` 记录注册项），执行真实注册路径（`registerGoalTools(ctx, { ledger: createLedger(memoryLedgerPort(), { logger: SILENT }) })` 或 `apply` 二者之一，按现有可用的最小依赖）；断言 `section` 被调用 **0 次**、`inject` 的依赖列表里**没有** `'systemPrompt'`；同时 4 个工具仍全部注册、`goal_milestone` 描述仍逐字以 `Manage milestones and acceptance items:` 开头并含 `do not check one you have not finished` 等（工具说明保留）。
- 工具 description 不回归：`test/tool-descriptions.test.mjs` 保留全部「四条主描述逐字等于确认稿 / ≤1100 码点 / 无中文 / 无威胁句式…」断言；只删除 `GOAL_SYSTEM_PROMPT_SECTION_TEXT` 的 import 与两处（约 201-204、336-340 行）对系统提示段的断言（不要改成导入别处、也不要把句子搬进 description）。
- `test/goal-change-gate.test.mjs`：删除 `GOAL_SYSTEM_PROMPT_SECTION_TEXT` import（约 1092 行）与 `routeBoot` 里的假 `systemPrompt` 服务 / `ctx.sections`（约 1166 行附近）；约 2542 行测试保留 `desc` 的那些断言（`desc.includes(MILESTONE_PLAN_SYNC_REQUIREMENT) === false`、`desc.startsWith('Manage milestones and acceptance items:')`），删除其中对 `GOAL_SYSTEM_PROMPT_SECTION_TEXT` 的 3 条断言与注释里的「内容并入系统提示段」旧口径；约 2587 行测试保留普通回合零注入与工具可见描述（registered `goal_milestone` 描述断言），删除 `section` 查找 / order / interpolate / text 断言，改为断言真实注册路径里没有 `dsh-goal-contract:goals-and-milestones` 段且 `ctx.sections.length === 0`（若保留假 systemPrompt 记录器）；旧中文常量不进描述那条断言保留。
- `test/universality.test.mjs`：`ALLOWED_SERVICES` 删除 `'systemPrompt'` 及其注释；`SERVICE_EVIDENCE` 删除 `systemPrompt` 整条登记（它已不再被使用，不留 `unused:true` 的孤儿）；并因 A 改 `src/index.js` 导致的行号漂移，在 A 落盘后重跑本测试并把所有指向被改文件（尤其 `src/index.js`）的 `usedIn: 'src/…:<行号>'` 行号校准到真实使用行（断言要求该行含服务名）。
- `test/system-prompt-goals-milestones.test.mjs` **整文件删除**（旧设计的验收用例不保留、不改名沿用；新鲜把守由新守卫承担）。
- 旧契约的 `docs/requirements-simplify-20261217.md` 不改；`CHANGELOG.md`、`docs/releases/**`、`docs/measurements/**` 等历史记录不改（历史如实留档）。

### 2.8 旧残留清理（A：`src/rules.js` + `src/index.js`）

1. `src/rules.js` 删除死函数 `noGoalReminderText()`（约 4912-4936 行连同其 JSDoc / 历史注释）；全仓 `src/` 中 `noGoalReminderText` 零命中。
2. `src/index.js`：
   - 删除 `const noGoalWork = new Map();`（约 7561 行）及把它说成「仍由…使用 / 仍是活路径」的过时注释（约 7559-7564、7568 行）；调整保留说明使其只列仍活着的 Map（`turnEndTips` / `routeHandledKeys` / `settledRoutes` 等）。
   - 删除 `runPreExecute` 里 t33 的整段「无契约会话的『你还没有目标』提醒」标记逻辑（约 13436-13461 行：`const noGoalSession…` 到 `if (!contract) noGoalWork.set(...)` 的 try 块；它只写不读，是死残留）。**不得**删掉其后的目标变更闸 / 降级闸 / 写锁 / 写入路径记录等任何活逻辑。
   - 清理仍把旧 `noGoalTip` / 旧提醒描述成活路径的过期注释（如约 11835-11836 行）；`src/` 中 `noGoalWork`、`noGoalTip` 零命中（`noGoalReminderText` 同上）。
3. `test/mechanism-guards.test.mjs` 的 `ZERO_REFERENCE_WHITELIST['src/rules.js']` 删除 `['noGoalReminderText', '规则面留下的文案（清理归「旧死代码」单）']` 一条（由共享 implementer-4 做；A 不改这个文件）。删掉函数后若白名单仍留 → 失效白名单条目红。
4. 旧工具 / 其它 `noGoal*`（如 `SYNC_NO_GOAL_HINT`、`firstGoalGuideText`、状态路由的「还没有目标契约」文案）**不是**本次死残留，保留不动。

### 2.9 注入文案（逐字，唯一权威）

代码常量 `GOAL_CREATE_REMINDER_TEXT` 的完整值（不换行、不改任何字符；含全角标点与内部空格）：

```
【目标创建提醒】检测到你已经开始动手干活了，但这个会话还没有目标、里程碑及对应验收，这会导致用户无法知道你后续的工作细节和进度。请主动调用 goal_lifecycle({ action: "declare", objective: "这次要做成什么", milestones: [{ title: "做完能看见的结果" }] }) 建好目标、里程碑及对应验收。
```

- 测试必须用独立字面量逐码点比较（不拿源码常量自查自己），并可附 `Array.from(GOAL_CREATE_REMINDER_TEXT).length` 与审计 `chars` 相等断言。
- `GOAL_CREATE_REMINDER_TEXT` 不含前后换行 / 空格；`injectWithAudit` 内部 `chars = Array.from(text).length` 即真实注入字数；开关关闭时审计 `chars: 0`。

---

## 3. 写区表（每个文件唯一归属，互不重叠）

> 规则：实现者**只许写本表归属给自己的路径**；新增文件必须在表内（新测试文件名固定见下）。不在表里的文件不得改。共享收口文件在 A/B/C 完成前任何人不得动。

### 3.1 A —— implementer-1（核心模块 + 接线 + 规则清理 + 相关测试）

| 路径 | 动作 | 说明 |
| --- | --- | --- |
| `src/goal-create-reminder.js` | **新增** | 纯模块：§2.4 三个常量 + 四个函数；导出清单不得增减；无 step 冷却逻辑 |
| `src/index.js` | 改 | 顶部 import；模块级状态路径/读写函数；apply 闭包 `goalCreateReminderState` / `goalCreateReminderSessionStateOf` / `lookupGoalCreateReminderSession` / `goalCreateReminderRootOf`；现有 `tools/result` 成功分支嵌入证据记录；pre-step 在里程碑提醒块后嵌入注入块；删 `noGoalWork` 与其死标记块 / 过期注释（§2.8） |
| `src/rules.js` | 改 | `INJECTION_TOGGLE_CLASSES` 末尾追加 `'goal-create-reminder'`（在 `'milestone-reminder'` 后）；删 `noGoalReminderText` 与其 JSDoc（§2.8）；其它不动（`MILESTONE_PLAN_SYNC_REQUIREMENT` 保留） |
| `test/goal-create-reminder.test.mjs` | **新增** | 纯模块测试：常量/逐字文案、turn 键（有 turn / 缺失退化 / 都无→''）、due 真值表（无 step 门槛、同 turn 不重复、无需新证据）、state normalize（坏形状/原型键/截断/默认）、`isGoalCreateDeliveryEvidence` 正反例矩阵（§2.1.2 + §2.1.3）、坏输入不抛错、源码守卫（模块无 `MIN_STEPS`/`COOLDOWN`/`MIN_TURNS` 导出、无 `agent_teams`/第三方插件名依赖） |
| `test/goal-create-reminder-wiring.test.mjs` | **新增** | 运行层测试 T-GC1…T-GC15（§4.3）：假 agents 服务建 root / member / nested / unknown；状态文件形状与重启续算；默认开/关开关审计；首次/同 turn 多次/新 turn 延续/不按步数；已有目标停止；纯只读 / temp-only / run_code 不触发；子会话证据归 root 且子会话不注入；turn 缺失兜底；无自动建目标/不阻断；错误路径降级 |
| `test/milestone-reminder-wiring.test.mjs` | 改（仅 2 行断言） | 约 168-169 行：`milestone-reminder` 不再是末尾（末尾是新类 `goal-create-reminder`）——改为断言 `milestone-reminder` 紧跟 `pending-question` 且新类紧跟在 `milestone-reminder` 之后（或至少 `indexOf('milestone-reminder') === indexOf('pending-question') + 1` 且 `INJECTION_TOGGLE_CLASSES[length-1] === 'goal-create-reminder'`）；其余冷却 / 行为断言一个字不改 |

A **不得**改：`src/tools.js`、`src/client.js`、`dist/client.js`、`src/milestone-reminder.js`、`README*.md`、`scripts/**`、`test/index.js`、`test/mechanism-guards.test.mjs`、`test/evidence-script.test.mjs`、`test/system-prompt-*.mjs`、`test/goal-change-gate.test.mjs`、`test/tool-descriptions.test.mjs`、`test/universality.test.mjs`、`test/client-settings-toggles.test.mjs`，以及未列出的测试（若定向/全量发现未列测试被类清单变化影响，先报告队长，不越界改）。

### 3.2 B —— implementer-2（仅系统提示段移除）

| 路径 | 动作 | 说明 |
| --- | --- | --- |
| `src/tools.js` | 改 | §2.7 删除清单：3 个常量、`registerGoalSystemPromptSection`、调用、全部过期注释；**四条工具 description 与注册逻辑不动** |
| `test/system-prompt-section-removed.test.mjs` | **新增** | 防复活守卫：导出不存在、src 扫描零命中且报扫描文件数/命中数 + 合成文本正对照；真实注册路径 section 调用 0 次 / 无 systemPrompt 依赖 / 4 工具仍注册且 description 保留 |
| `test/system-prompt-goals-milestones.test.mjs` | **删除** | 旧段专用验收用例整文件删（不保留旧名） |
| `test/goal-change-gate.test.mjs` | 改 | 删 `GOAL_SYSTEM_PROMPT_SECTION_TEXT` import、假 systemPrompt / `sections` 接线与两处测试里的系统提示段断言（约 1092、1166、2542、2587 行附近）；保留工具描述 / 零固定注入 / 其余全部用例与断言；不删无关用例 |
| `test/tool-descriptions.test.mjs` | 改 | 删 `GOAL_SYSTEM_PROMPT_SECTION_TEXT` import 与约 200-204、336-340 两处系统提示段断言；保留「四条主描述逐字等于确认稿」等所有断言 |
| `test/universality.test.mjs` | 改 | 删 `systemPrompt` 白名单与 `SERVICE_EVIDENCE` 条目；A 落盘 `src/index.js` 后校准 `usedIn` 行号（至少所有指向 `src/index.js` 的条目；若当前行的行号因 A 改动漂移，按真实行号更新；确保该行含服务名） |

B **不得**改：任何其它 `src/*`、`README*.md`、`test/index.js`、`test/mechanism-guards.test.mjs`、`scripts/evidence-0.5.0.mjs`、`test/evidence-script.test.mjs`、`test/client-settings-toggles.test.mjs` 及未列出的测试。B 若发现 `test/tools.test.mjs` 等引用已删常量，先报告队长（预期只有本表列出的文件引用）。

### 3.3 C —— implementer-3（客户端设置页 + 构建产物 + README 两文）

| 路径 | 动作 | 说明 |
| --- | --- | --- |
| `src/client.js` | 改 | `INJECTION_TOGGLE_KEYS` 末尾追加 `'goal-create-reminder'`；`INJECTION_TOGGLE_CARDS` 的 `'event'` 卡 `rows` 末尾追加 §2.6 的逐字一行 `{key:'goal-create-reminder', label:'目标创建提醒', hint:'…'}`；其它 UI 不动 |
| `dist/client.js` | 由 `node src/client.js` 生成 | 禁止手改；执行 `node src/client.js` 重建并保留产物（第二遍哈希不变） |
| `test/client-settings-toggles.test.mjs` | 改 | 原「里程碑更新提醒」用例（约 495-580 行）更新位置断言：`milestone-reminder` 紧跟 `pending-question`（末尾不再是它），`goal-create-reminder` 在末尾且紧跟 `milestone-reminder`；新增/并入「目标创建提醒」开关用例：event 卡有 `injection-toggle-row-goal-create-reminder`、label `目标创建提醒`、hint 逐字（§2.6）、默认 checked；取消勾选保存 → POST body 精确 `{"toggles":{"goal-create-reminder":false}}` → 读回 false → 再次渲染显示关；`readInjectionTogglesFile` 接受该类 false 且其它全默认 true；`INJECTION_TOGGLE_KEYS` 与 `INJECTION_TOGGLE_CLASSES` 逐项相等；`INJECTION_TOGGLE_CARDS` 每类恰好一个开关不变 |
| `README.md` | 改 | 中文同步（事实以 §2.1–§2.6 为准）：注入策略表加「目标创建提醒」行；新增「### 目标创建提醒（`goal-create-reminder`，默认开启，可在设置关闭）」小节；「默认关 / 默认留空的项」表加一行；工具说明仍保留 / 旧系统提示段不再注册一句；核对无「Goals and milestones 系统提示段仍在」的旧表述（当前两文均未提该段，不新增该主张） |
| `README.en.md` | 改 | 同事实英文版：injection policy 表加 `Goal-creation reminder` 行、新增 `### Goal-creation reminder (\`goal-create-reminder\`, on by default, can be turned off in Settings)` 小节、默认项表加行；与中文版事实一致（文案 label 仍写中文 `目标创建提醒` 作为 UI 可见名） |

C **不得**改：`src/` 中除 `src/client.js` 外的任何源码、手改 `dist/client.js`、`scripts/**`、`test/index.js`、`test/goal-create-reminder*.mjs`、B 的测试、README 以外的文档、`package.json` / `CHANGELOG.md` / `locale/**`。

### 3.4 共享收口 —— implementer-4（A/B/C 落盘后）

| 路径 | 动作 | 说明 |
| --- | --- | --- |
| `test/index.js` | 改 | 加 `import './goal-create-reminder.test.mjs';`、`import './goal-create-reminder-wiring.test.mjs';`；把 `import './system-prompt-goals-milestones.test.mjs';` 替换为 `import './system-prompt-section-removed.test.mjs';`；注释同步；保持垫片自检每份 `*.test.mjs` 都被引用（若目录里出现别的未引用新测试也一并登记，但先确认归属） |
| `test/mechanism-guards.test.mjs` | 改 | 删 `ZERO_REFERENCE_WHITELIST['src/rules.js']` 的 `noGoalReminderText` 条目；运行确认无其它失效 / 新增白名单条目需要变更（新模块导出全部被 `src/index.js` 生产引用 ⇒ 不加 `TEST_ONLY_WHITELIST`；如出现新增零引用/仅测试引用，报告队长退回 A 修，不擅自扩容白名单） |
| `scripts/evidence-0.5.0.mjs` | 改 | 新增检查 `[2.4] 目标创建提醒（逐字文案 + 通用交付证据 + 每个新 turn 一次直到建目标 + 不再挂 Goals and milestones 系统提示段）` 并加入 `CHECKS` 第 3 项之后（[2.3] 之后）；导入 `../src/goal-create-reminder.js` 的 `GOAL_CREATE_REMINDER_TEXT`、`isGoalCreateDeliveryEvidence`、`goalCreateReminderDue`、`goalCreateReminderTurnKey`、`normalizeGoalCreateReminderState` 与 `../src/rules.js` 的 `INJECTION_TOGGLE_CLASSES`/`INJECTION_TOGGLE_DEFAULTS`；读数全部现算；文件头/尾部注释「14 条」改「15 条」 |
| `test/evidence-script.test.mjs` | 改 | 全部 `14` 行 / `合计 14 条：14 通过 / 0 未通过` 断言改 `15`（4 个用例里逐处）；新增 [2.4] 独立反证（见 §4.3 T-S3） |

共享 **不得**改：`src/**`、其它测试（除上面 4 个文件）、`README*.md`、`package.json`、`CHANGELOG.md`、历史 docs。发现问题退回对应实现者 / 报告队长。

### 3.5 其他 / 不在任何实现写区

- `docs/requirements-goal-create-reminder-20261217.md`：implementer-4 本次 t1 唯一新增（定稿）。
- `docs/requirements-simplify-20261217.md`：不改。
- `package.json`、`CHANGELOG.md`、`locale/**`、`.github/**`、`tools/**`、`docs/**`（除本契约）、profile、主检出、`data/**`：任何实现者不改。
- 未在 3.1–3.4 列出的测试：不归任何实现者写；若跑出受影响，报告队长改派 / 修订契约后再动。

---

## 4. 测试与验证命令

### 4.1 各写区 verify 命令（在 worktree 根目录，PowerShell）

**A**：

```powershell
node --check src/goal-create-reminder.js
node --check src/index.js
node --check src/rules.js
node --test test/goal-create-reminder.test.mjs test/goal-create-reminder-wiring.test.mjs test/milestone-reminder-wiring.test.mjs test/milestone-reminder.test.mjs test/injection-toggle.test.mjs test/injection-zero.test.mjs test/no-circular-import.test.mjs test/error-path-policy.test.mjs
node -e "const fs=require('fs'),p=require('path');const bad=/noGoalReminderText|noGoalWork|noGoalTip/;const hits=[];for(const f of fs.readdirSync('src',{recursive:true}).filter(x=>x.endsWith('.js'))){const s=fs.readFileSync(p.join('src',f),'utf8');if(bad.test(s))hits.push(f)}if(hits.length){console.error(hits);process.exit(1)}console.log('noGoal residue clean')"
```

**B**：

```powershell
node --check src/tools.js
node --test test/system-prompt-section-removed.test.mjs test/goal-change-gate.test.mjs test/tool-descriptions.test.mjs test/universality.test.mjs test/tools.test.mjs test/tool-registry.test.mjs test/output-schema-drift.test.mjs
node -e "const fs=require('fs'),p=require('path');const bad=/Goals and milestones|goals-and-milestones|GOAL_SYSTEM_PROMPT_SECTION|registerGoalSystemPromptSection|systemPrompt/;const hits=[];const files=fs.readdirSync('src',{recursive:true}).filter(x=>x.endsWith('.js'));for(const f of files){const s=fs.readFileSync(p.join('src',f),'utf8');if(bad.test(s))hits.push(f)}if(hits.length){console.error(hits);process.exit(1)}console.log('systemPrompt residue clean; scanned',files.length,'files')"
```

**C**：

```powershell
node --check src/client.js
node src/client.js
$h1 = (Get-FileHash dist/client.js -Algorithm SHA256).Hash
node src/client.js
$h2 = (Get-FileHash dist/client.js -Algorithm SHA256).Hash
if ($h1 -ne $h2) { throw 'dist/client.js 构建不幂等' }
node --check dist/client.js
node --test test/client-settings-toggles.test.mjs test/client-boot.test.mjs test/client-v5-panel.test.mjs test/panel.test.mjs test/lane-settings-cards.test.mjs test/client-two-cols-changes.test.mjs
node scripts/check-readme-consistency.mjs
```

**共享（implementer-4）**：

```powershell
node --check scripts/evidence-0.5.0.mjs
node --test test/mechanism-guards.test.mjs test/evidence-script.test.mjs test/error-path-policy.test.mjs test/index.js
node scripts/evidence-0.5.0.mjs
# 期望：打印 [1.1]…[5.2] 共 15 行、全部 ✔、末行「合计 15 条：15 通过 / 0 未通过」、退出码 0
node --test test/
# 硬门槛：全量通过，0 fail
git status --porcelain
```

### 4.2 通用最终复核（队长 / 共享）

```powershell
# 1) 全量测试（硬门槛 0 fail）
node --test test/
# 2) 所有改动源码 + 产物语法
@('src/goal-create-reminder.js','src/index.js','src/rules.js','src/tools.js','src/client.js','dist/client.js','scripts/evidence-0.5.0.mjs') | ForEach-Object { node --check $_; if ($LASTEXITCODE -ne 0) { exit 1 } }
# 3) 系统提示段零残留（src 递归扫描，不依赖 git 跟踪）
node -e "const fs=require('fs'),p=require('path');const bad=/Goals and milestones|goals-and-milestones|GOAL_SYSTEM_PROMPT_SECTION|registerGoalSystemPromptSection|systemPrompt/;const hits=[];for(const f of fs.readdirSync('src',{recursive:true}).filter(x=>x.endsWith('.js'))){if(bad.test(fs.readFileSync(p.join('src',f),'utf8')))hits.push(f)}if(hits.length){console.error(hits);process.exit(1)}console.log('systemPrompt residue clean')"
# 4) 旧死残留零命中
node -e "const fs=require('fs'),p=require('path');const bad=/noGoalReminderText|noGoalWork|noGoalTip/;const hits=[];for(const f of fs.readdirSync('src',{recursive:true}).filter(x=>x.endsWith('.js'))){if(bad.test(fs.readFileSync(p.join('src',f),'utf8')))hits.push(f)}if(hits.length){console.error(hits);process.exit(1)}console.log('noGoal residue clean')"
# 5) 版本 / CHANGELOG / profile 未动
git diff --stat -- package.json CHANGELOG.md locale cordis.patch.yml
# 期望：空
# 6) 新测试文件均已登记且存在
node --test test/index.js
```

### 4.3 必须存在的用例矩阵（可观察行为；含反证 / 判别力）

> 「反证」= 若实现回退到旧行为或写成坏实现，该用例必须变红。所有测试文件内部可自行加辅助，但断言必须真实覆盖下列行为。

#### A —— `test/goal-create-reminder.test.mjs`（纯模块）

| 编号 | 用例（必须断言的可观察行为） |
| --- | --- |
| T-GC-U1 | 常量：`GOAL_CREATE_REMINDER_CLASS === 'goal-create-reminder'`；`GOAL_CREATE_REMINDER_STATE_FILE === 'goal-create-reminder.json'`；`GOAL_CREATE_REMINDER_TEXT` **逐码点等于**测试内独立写的 §2.9 文案（含全角标点 / 空格 / 工具示例括号）；前缀为 `【目标创建提醒】`；不含换行。**判别力**：把测试文案任一标点或空格改掉必须不等（独立字面量比较）。 |
| T-GC-U2 | `goalCreateReminderTurnKey`：`{turn:3,humanMark:'id:x'}` → `'turn:3'`；`{turn:'3'}` → `'turn:3'`；`{turn:0,humanMark:'id:u-1'}` / `{turn:null,humanMark:'id:u-1'}` / `{turn:undefined,humanMark:'id:u-1'}` / `{turn:'abc',humanMark:'id:u-1'}` → `'human:id:u-1'`；`{turn:undefined,humanMark:'   '}` / `{}` / `undefined` → `''`；没有 turn 时同一 humanMark 多次调用返回值恒等（同 turn 多步稳定）；换 humanMark 值必变。 |
| T-GC-U3 | `goalCreateReminderDue` 真值表（§2.2.2 全部行）：首次（无 last*）true；同 turn 已注入 false；同 turn 已抑制 false；新 turn 无需新证据 true；`deliverySeen:false` false；`goalExists:true` false；`turnKey:''` false；`lastInjectedTurnKey` 相同 false、不同 true；`lastSuppressedTurnKey` 相同 false、不同 true；**额外传 `step`/`currentStep`/`lastInjectedStep`/`stepSeq` 等任意值结果不变**（无步数门槛）。**反证（旧 24 步/4 turn 冷却必红）**：上次注入 turn 1 后 turn 2（差 1）且任意小步数必须 true；turn 1 后 turn 5 必须 true。 |
| T-GC-U4 | `normalizeGoalCreateReminderState`：`null`/数组/字符串/`{sessions:[]}` → `{version:1,sessions:{}}`；合法条目保留 5 键并正确类型；`deliverySeen:'true'`/1 → false；负数 / NaN / Infinity 数值 → 0；`lastInjectedTurnKey` 非字符串 → `''`、超 200 码元截断；`__proto__`/`constructor`/`prototype`/空键丢弃且不污染原型；未知字段丢弃；不改入参；坏值不抛。 |
| T-GC-U5 | `isGoalCreateDeliveryEvidence` 正例全过（§2.1.2 表）：`write`/`edit` 工作区文件（绝对非 tmp 与相对路径）true；`apply_patch`（无可识别路径）true；非只读 `pwsh`（`Set-Content` / `git commit` / `pnpm add` / `node -e` 写盘内联）true；混合临时+工作区命令 true；`plugin_manager` / `mnemon_runtime_memory` 等 manage 工具 true。 |
| T-GC-U6 | 反例全不过：`read`/`glob`/`grep`/`list`/`web_search`/`web_fetch`/`read_image`/`codekg_query`/`session_search` false；`pwsh` 只读命令（`Get-ChildItem`/`git status`/`node -e console.log(readFileSync(...))`）false；`cua_run_code` / `run_code` 任意代码 false；`cua_getState`/`cua_click`/`computer_control_*` false；`write`/`edit` 目标在 `<tmpDir>`（含子目录，用真实 `os.tmpdir()` + `path.join`）false；`pwsh` 仅运行/写 `<tmpDir>` 脚本或文件（含 `$env:TEMP\\…` 等价写法）false；`goal_lifecycle`/`goal_milestone`/`goal_note`/`goal_ask` 成功调用 false；`subagent`/`send_message`/`ask_user_question`/`claim_task`/`update_task`/`agent_teams_create_task`/`agent_teams_update_task`/`agent_teams_send_message`/`intake_*` false；未知工具 false；空 tool / 坏 args / `undefined` 入参 false 且不抛。 |
| T-GC-U7 | 临时脚本判别力反证：`node "<tmpDir>/verify.mjs"` false 但 `node "<tmpDir>/verify.mjs" && Set-Content -Path "<workspace>/a.txt" -Value x` true；`node -e "fs.writeFileSync('src/a.js','x')"`（无绝对路径）true；`<tmpDir>` 内相对子路径 / 真实 `os.tmpdir()` 值不写死；`workspaceRoot` 恰在 `<tmpDir>` 外时混合判断正确。 |
| T-GC-U8 | 无冷却 / 无第三方依赖守卫（源码级）：`import * as mod from '../src/goal-create-reminder.js'` 的导出键集合**恰为** {`GOAL_CREATE_REMINDER_CLASS`,`GOAL_CREATE_REMINDER_STATE_FILE`,`GOAL_CREATE_REMINDER_TEXT`,`goalCreateReminderTurnKey`,`goalCreateReminderDue`,`normalizeGoalCreateReminderState`,`isGoalCreateDeliveryEvidence`}；模块源码不匹配 `/MIN_STEPS|MIN_TURNS|COOLDOWN/`（区分大小写导出 / 常量名）且不匹配 `agent_teams|agent-teams|AgentTeams`；不 import `index.js`/`tools.js`/`client.js`（只允许 `rules.js`/`notes.js`/node 内置）。 |

#### A —— `test/goal-create-reminder-wiring.test.mjs`（运行层）

测试 harness 约定：`makectx(agentsTable)` 的 `ctx.reflect.get(name)` 在 `name === 'agents'` 时返回 `{ get: (id) => agentsTable.get(id) }`（也可给 `ctx.get`），agent 形状 `{ id, session: { header: { id, version:4, createdAt:0, isSeeded:false, delegationDepth:0 } } }`；子代理 header 加 `{ origin:'subagent', parentSession:<父>, delegationDepth:1 }`；无 agents 服务时 `reflect.get` 返回 undefined。工具调用模拟：`handlers.get('tools/result')({ name, args, agent:{ session:{ id } } }, { content:'ok', isError:false })`；失败用 `isError:true`。pre-step 模拟：`handlers.get('agent/pre-step')({ agent:{ session:{ id } }, turn? }, async () => ({ messages: [ { role:'user', id:'u-<n>', source:{kind:'user'}, content:[{type:'text',text:'继续'}] } ] }))`；无 turn 的用例不传 `turn` 且可自定义 messages（含无真人消息的空 / 仅宿主注入消息）。审计读取前 `await flushBoundedAppends()` 再解析 `<dir>/injections.jsonl`。工作区路径用**不在系统临时目录**的真实路径（如 `path.resolve(process.cwd(), 'src', 'probe.js')`）；临时路径用 `path.join(os.tmpdir(), …)` 且 `finally` 清理临时 stateDir。

| 编号 | 用例（必须断言的可观察行为） |
| --- | --- |
| T-GC1 | 规则层：`INJECTION_TOGGLE_CLASSES` 里 `goal-create-reminder` 唯一、在末尾、紧跟 `milestone-reminder`；`INJECTION_TOGGLE_DEFAULTS['goal-create-reminder'] === true`；既有全部类仍在且默认 true。`rules.js` 不再导出 `noGoalReminderText`（`import * as rules` 检查）；旧 `noGoalWork` 不在 `src/index.js`（源码扫描）。 |
| T-GC2 | 首次端到端：root 会话无目标；成功 `write`（工作区路径）→ `tools/result` 正常返回（不阻断）；下一个 root pre-step（turn 1）注入**恰好一条**该类消息，文本逐字 === `GOAL_CREATE_REMINDER_TEXT`，`source.kind === 'system'` 且有稳定 id；decision 原有消息仍在；账本无新 declare/accept/note/owe 记录（不自动建目标/不改账本）；审计恰一行 `{class:'goal-create-reminder', injected:true, sessionId:root, turn:1, chars:Array.from(TEXT).length, reason:'已出现真实交付动作且本会话仍无目标（每个新 turn 提醒一次，直到创建目标）'}`；state 文件 `{version:1, sessions:{[root]:{deliverySeen:true,evidenceAt>0,lastInjectedTurnKey:'turn:1',lastInjectedAt>0,lastSuppressedTurnKey:''}}}`。 |
| T-GC3 | 同 turn 多步不重复：T-GC2 后同一 turn 1 再调 pre-step 3 次（含换 step / 换注入 id 无关）→ 均不出现第二条第该文案消息、该 class 审计仍 1 行；state `lastInjectedTurnKey` 仍 `turn:1`。**反证（每步都提醒的坏实现必红）**。 |
| T-GC4 | 每新 turn 一次直到建目标（不按步数）：T-GC2 后**不再产生任何新工具证据**，连续对 turn 2、3、4、5、6 各调一次 pre-step（`payload.turn` 递增；不带任何 step 或每次 step 最小 / 相同）→ 每个新 turn 都注入一条逐字文案且审计 +1；每个新 turn 内再调一次 → 不增加。**反证**（旧「只提醒一次」或 24 步 / 4 turn 冷却必红：turn 2 与 turn 1 相差仅 1 turn、无 24 步也注入）。 |
| T-GC5 | 已有目标不注入且不写审计：场景 (a) root 账本先有契约 → 成功工作区 write → pre-step（新 turn，甚至多 turn）→ 0 条该类消息、0 行 `goal-create-reminder` 审计、账本不变；(b) root 先无目标，出现证据并在 turn 1 注入后，向 root 账本 append declare（真实契约）→ turn 2 pre-step → 0 新消息、0 新审计行、state `deliverySeen === false`（state 文件同步清零）；turn 3 仍无。 |
| T-GC6 | 纯只读 / 普通问答 / 未落地讨论不触发：root 无目标；依次喂成功 `read`、`grep`、`glob`、`web_search`、`web_fetch`、`codekg_query`、只读 `pwsh`（`Get-ChildItem` / `git status` / `node -e "console.log(require('fs').readFileSync('a','utf8'))"`）、`cua_run_code`（只读代码）结果；期间穿插 assistant/message 文本与 turn-stopping；在 turn 1..4 调 pre-step → 始终 0 条该文案消息、0 行该类审计；state 文件不存在（不为无证据会话建条目）。 |
| T-GC7 | 临时目录临时脚本不触发（对照）：root 无目标；成功 `write {file_path: path.join(os.tmpdir(),'verify-x.mjs')}`、`edit` 子目录、`pwsh {command:'node "'+tmp+'"'}`、`pwsh {command:'Set-Content -Path "'+tmpOut+'" -Value x'}` → pre-step 多 turn 0 注入 / 0 审计；随后同一 root 成功 `write {file_path: path.resolve(process.cwd(),'src','probe.js')}` → 下一个 pre-step 立即注入 1 条（同一 root 内对照证明差别来自路径而非其它条件）。 |
| T-GC8 | 子会话证据归属 root、子会话不被注入：agents: R=root header `{delegationDepth:0}`；S=member header `{origin:'subagent', parentSession:R, delegationDepth:1}`。R 无目标；S 执行成功工作区 `write` → S 的 pre-step（turn 1、turn 2）0 注入、0 行 `goal-create-reminder` 审计（state 里无 `sessions[S]`）；R 的 turn 1 pre-step 注入 1 条（文本逐字），R 的 turn 2 再注入 1 条；审计 sessionId 均为 R。嵌套：S2 的 header parentSession=S（delegationDepth 1）→ S2 的成功 `edit` 证据仍归 R（R 新 turn 提醒；S/S2 从不被注入）。**反证**：把子会话当 root 或只认 root 自己工具的证据的实现，在此用例必红。 |
| T-GC9 | root 未知保守不注入：场景 (a) 无 agents 服务（`reflect.get` 返回 undefined）：root 成功工作区 write 后多次 pre-step → 0 注入、0 审计；(b) S 是 member 但 parentSession 指向不存在的会话 / 空 / 成环 → S 的成功 write 不产生 R 或 S 的提醒，S pre-step 0 注入；(c) 预置 state 文件 `sessions[R].deliverySeen=true` 但 agents 服务没有 R / R 的 role unknown → R 的 pre-step 0 注入、0 审计、state 不被改写为注入。 |
| T-GC10 | turn 缺失兜底（硬要求，反证必红）：root 无目标、evidence 已记（deliverySeen true）。(a) 不带 `payload.turn`、decision 含真人消息 `id:'u-1'` → 第一次 pre-step 注入 1 条（`lastInjectedTurnKey === 'human:id:u-1'`）；同一 messages 再调 2 次（模拟同 turn 多个模型步）→ 仍只有 1 条、1 行审计；换真人消息 `id:'u-2'` → 再注入 1 条（`lastInjectedTurnKey === 'human:id:u-2'`）；同一 u-2 再调 → 不再注入。(b) 不带 `payload.turn`、messages 只有宿主注入消息（如 `{role:'user', source:{kind:'goal'}, content:...}`）或空数组 → 连续调用 pre-step 5 次 → **0 条注入、0 行该类审计**（绝不退化为每步提醒）；state 的 `lastInjectedTurnKey` 不变。(c) 无 `id` 的真人消息（只有 role/source user）走 `userTurnMark` 的 `count:n` 兜底：同消息列表多次 pre-step 只注入 1 次；新增一条真人消息后新 turn 再注入 1 次。 |
| T-GC11 | 状态持久化 / 重启续算 / 损坏降级：T-GC2 后读 state 文件形状逐键符合 §2.4.1；用**同一 dir 重新 `apply`**（新实例、无内存态）：同一 turn 1 再 pre-step → 不重复提醒（`lastInjectedTurnKey` 跨实例生效）；turn 2 pre-step（无新证据）→ 照常提醒 1 条（`deliverySeen` 续算）；文件写坏（`{not json`）→ apply + pre-step 不抛、不误注入；写入合法 JSON 但带原型键 / 坏字段 → normalize 清洗。 |
| T-GC12 | 开关关闭仍审计、不更新实际注入态、恢复后继续：写 `<dir>/injection-toggles.json` `{"goal-create-reminder":false}`；root 无目标有证据，turn 1 pre-step → 无该类文案消息；审计恰 1 行 `{class:'goal-create-reminder', injected:false, chars:0, reason: 含'该类注入被设置页开关关掉'且含固定 reason 前缀}`；同 turn 1 再 pre-step 2 次 → 不追加审计行（每 turn 至多一次）；state：`deliverySeen` 仍 true、`lastInjectedTurnKey` 仍 `''`（或保持上次实际注入值）、`lastInjectedAt` 不变、`lastSuppressedTurnKey === 'turn:1'`；turn 2 仍关 → 再 1 行 false（`lastSuppressedTurnKey==='turn:2'`）；turn 3 前写回 `true` → turn 3 pre-step 注入逐字文案 1 次、审计变 `injected:true`、`lastInjectedTurnKey==='turn:3'`、`lastSuppressedTurnKey` 仍为上一抑制 turn；同 turn 3 若原先处于 turn 2 关闭后当 turn 打开等边界按 §2.2.4。**反证**：开关关掉仍注入 / 关掉不写审计 / 关掉更新了 lastInjectedTurnKey 让重开后少提醒，均必红。 |
| T-GC13 | 错误路径 fail-open：`agents.get` 抛错 → 成功 write 的 tools/result 不抛、不记证据；`ledger.read` 抛错（临时 monkey-patch service.ledger.read）→ pre-step 不抛、不注入、不写该类审计、不清 `deliverySeen`；恢复 read 后下一 turn 正常提醒；state 文件路径不可写 / 目录异常时写失败不阻断注入与 decision 返回（仅 debug）。每个新 catch 必须 `// degrade:`（error-path-policy 扫）。 |
| T-GC14 | 无自动目标 / 无阻断 / 不影响其它：T-GC2 前后账本 history 条目种类与数量不变（无 declare/accept/note/owe）；`tools/result` 回调返回 undefined（不抛），pre-step decision 仍返回且该提醒仅一条 system 消息；同一次 `apply` 同时配好一个已有 active 目标 + 命中项的场景（若需要）里程碑更新提醒的既有测试保持绿；`goal-create-reminder` 的注入不写 `milestone-reminder.json`、不改其 state。 |
| T-GC15 | 第三方无关：不在任何测试里提供 AgentTeams 工具 / 事件，纯 `write` 成功结果即可让提醒工作（T-GC2 已证）；`agent_teams_update_task` 等成功结果不触发（T-GC-U6）；`src/goal-create-reminder.js` 与新 index 接线块不得出现按 `agent_teams` / 某插件名硬编码的触发条件（T-GC-U8 源码断言）。 |

#### B —— `test/system-prompt-section-removed.test.mjs` + 既有测试更新

| 编号 | 用例（必须断言的可观察行为） |
| --- | --- |
| T-SP1 | `src/tools.js` 不再导出 `GOAL_SYSTEM_PROMPT_SECTION_NAME` / `GOAL_SYSTEM_PROMPT_SECTION_ORDER` / `GOAL_SYSTEM_PROMPT_SECTION_TEXT` / `registerGoalSystemPromptSection`（namespace import 检查 `'name' in tools === false` / `Object.hasOwn` false）。 |
| T-SP2 | 递归扫描 `src/**/*.js`（`fs.readdirSync(SRC,{recursive:true})` 或 listJsFiles；打印扫描文件数实际值）中禁止词 `Goals and milestones`、`goals-and-milestones`、`GOAL_SYSTEM_PROMPT_SECTION`、`registerGoalSystemPromptSection`、`systemPrompt` 命中总数为 0；**同扫描函数**对合成文本 `'## Goals and milestones\n\nsystemPrompt.section(...)'` 命中 ≥1（正对照，防恒空守卫）。 |
| T-SP3 | 真实注册路径行为：假 ctx 带 `inject(deps, cb)`（记录所有 deps，按 `tools` 分发 `tools.register` 记录 definitions；不提供 `systemPrompt` 到工具注册的依赖分支、但假 ctx 上放一个 `systemPrompt.section` 记录器以便抓任何调用）；调用 `registerGoalTools(ctx, { ledger: createLedger(memoryLedgerPort(), { logger: SILENT }) })`（或 `apply` 最小 ctx）→ `section` 调用次数 === 0、`inject` 调用过的 deps 不含 `'systemPrompt'`；注册出的工具恰 4 个；`goal_milestone` description 逐字以 `Manage milestones and acceptance items:` 开头且含 `do not check one you have not finished`；`goal_lifecycle` / `goal_note` / `goal_ask` description 非空。 |
| T-SP4 | `test/tool-descriptions.test.mjs` 更新后仍全绿：四条主描述逐字等于确认稿 / ≤1100 码点 / 无中文 / 无威胁 / 旧中文段不在描述里 等既有断言全部保留并通过；文件内不再出现 `GOAL_SYSTEM_PROMPT_SECTION_TEXT`。 |
| T-SP5 | `test/goal-change-gate.test.mjs` 更新后全绿：删掉系统提示段相关 import / 假服务 / 断言，保留工具描述 / 零固定注入 / 全部既有行为；文件内不再引用 `GOAL_SYSTEM_PROMPT_SECTION_TEXT` 或 `goals-and-milestones`。 |
| T-SP6 | `test/universality.test.mjs` 更新后全绿：源码里不再扫描到 `systemPrompt` 服务（ALLOWED_SERVICES / SERVICE_EVIDENCE 同步移除）；所有 `usedIn` 行号校准（该行含服务名）；**判别力**：既有「白名单外服务出现即红」反证用例仍绿。 |

#### C —— `test/client-settings-toggles.test.mjs`（更新）与 README

| 编号 | 用例（必须断言的可观察行为） |
| --- | --- |
| T-CL1 | 镜像清单 `INJECTION_TOGGLE_KEYS` 与 `INJECTION_TOGGLE_CLASSES` 逐项相等；末尾是 `'goal-create-reminder'`，它紧跟 `'milestone-reminder'`，`'milestone-reminder'` 紧跟 `'pending-question'`。 |
| T-CL2 | `INJECTION_TOGGLE_CARDS` 的 event 卡含 `injection-toggle-row-goal-create-reminder`；渲染出的行文本含中文名 `目标创建提醒` 与逐字 hint（§2.6）；默认勾选（`props.checked === true`）；每类恰好一个开关（既有遍历断言仍过）。 |
| T-CL3 | 取消勾选并保存：`buildInjectionTogglesRequestInit({'goal-create-reminder': false})` body 精确 `{"toggles":{"goal-create-reminder":false}}`；模拟保存流程后服务端回包该类 false、再次渲染显示关；其它类不受影响。 |
| T-CL4 | `readInjectionTogglesFile(dir)` 对只写 `{"goal-create-reminder":false}` 的文件返回该类 false、其余全默认 true；`src/client.js` 与 `dist/client.js` 都含新类 key / label / hint 且产物由 `node src/client.js` 生成（哈希幂等）。 |
| T-CL5 | README 两文同步检查（人工/脚本均可）：两张注入策略表都有目标创建提醒行；两文都有新小节（中文标题逐字 `### 目标创建提醒（\`goal-create-reminder\`，默认开启，可在设置关闭）`）；默认项表都有该行；两份 README 不再新增任何「Goals and milestones 系统提示段仍然挂载」的主张；`node scripts/check-readme-consistency.mjs` 通过。 |

#### 共享 —— `scripts/evidence-0.5.0.mjs` / `test/evidence-script.test.mjs` / `test/mechanism-guards.test.mjs` / `test/index.js`

| 编号 | 用例（必须断言的可观察行为） |
| --- | --- |
| T-S1 | `test/index.js` 引用新增的 `goal-create-reminder.test.mjs`、`goal-create-reminder-wiring.test.mjs`、`system-prompt-section-removed.test.mjs`；不再引用已删除的 `system-prompt-goals-milestones.test.mjs`；垫片自检绿（磁盘上每份 `*.test.mjs` 都登记）。 |
| T-S2 | `test/mechanism-guards.test.mjs`：机制一① / ② 全绿；`noGoalReminderText` 白名单条目已删且无失效条目；新模块导出全部在生产代码有引用（不在任何白名单里）；`scanZeroReferenceExports` 报告计数为现算值。 |
| T-S3 | `scripts/evidence-0.5.0.mjs` 打印 15 行读数（`[1.1]`…`[5.2]`，其中 `[2.4]` 为新检查），全 ✔、末行 `合计 15 条：15 通过 / 0 未通过`、exit 0；`test/evidence-script.test.mjs` 的 4 个既有用例（行数 / 汇总 / 干净检出 / 既有反证）更新为 15 并保持绿；**新增 [2.4] 独立反证**（在临时副本上）：① 往 `src/tools.js` 追加 `// Goals and milestones` 或 `registerGoalSystemPromptSection` → `[2.4]` 行变 ✘ 且 exit 非 0；② 改坏 `src/goal-create-reminder.js` 的文案（改一个标点）或把 `goalCreateReminderDue` 改成同 turn 也返回 true → `[2.4]` 行变 ✘ 且 exit 非 0；恢复后 15/15、exit 0。 |
| T-S4 | `node scripts/evidence-0.5.0.mjs` 的 `[2.4]` 读数覆盖：`GOAL_CREATE_REMINDER_TEXT` 逐字（含 `【目标创建提醒】` 与 `goal_lifecycle({ action: "declare"`）、`isGoalCreateDeliveryEvidence` 正例（工作区 write / 非只读命令 / manage）与反例（只读 `read` / `web_fetch` / `cua_run_code` / tmpdir write / tmp-only 命令 / `goal_lifecycle`）、`goalCreateReminderTurnKey` 缺失 turn 退化与都无→''、`goalCreateReminderDue` 首次 true / 同 turn false / 新 turn true（无新证据）/ 有目标 false、`INJECTION_TOGGLE_CLASSES` 末尾为 `goal-create-reminder` 且 default true、src 扫描 `Goals and milestones|GOAL_SYSTEM_PROMPT_SECTION|registerGoalSystemPromptSection|systemPrompt` 命中 0（打印扫描文件数）；读数全部由实际调用现算。 |

### 4.4 error-path 表态 & mechanism-guards 白名单变化预判

- **error-path 表态**：`src/goal-create-reminder.js` 与 `src/index.js` 新增的每个 `catch` 块体内必须就地写 `// degrade: <理由 ≥8 字>`（或 fail-closed 形态）；禁止空 catch / 静默吞 / `.catch(() => null)` 无表态。`await ledger.read` 等裸 await 必须落在带 catch 的 try 内（`scanBareLedgerAwaits` 扫描）。新增 `.catch(...)` 一律给 degrade 标记或具名处理器；否则 `test/error-path-policy.test.mjs` 红。
- **mechanism-guards 白名单变化预判**：
  1. `ZERO_REFERENCE_WHITELIST['src/rules.js']` 的 `['noGoalReminderText', …]` **必须删除**（共享改 `test/mechanism-guards.test.mjs`）；不删 ⇒ 失效白名单条目红。
  2. `src/goal-create-reminder.js` 的 7 个导出**全部**必须被 `src/index.js` import 且实际使用（每个名字在生产代码至少出现 2 次：import 列表 + 使用点）；不新增 `ZERO_REFERENCE_WHITELIST` / `TEST_ONLY_WHITELIST` 条目。注意扫描器的调用点宇宙来自 `git ls-files`（新测试 / 新模块未跟踪时不算调用点），所以**不能**依赖测试文件里的引用来让新导出过闸。
  3. 不新增模块级可变缓存（`goalCreateReminderState` 等只在 `apply` 闭包内），不触发幽灵分支扫描；不新增直接读审计文件的代码（审计只经 `injectWithAudit` / `appendBoundedLine`）。
  4. B 删除 `registerGoalSystemPromptSection` 等不涉及导出白名单；如 `tools.js` 其它导出引用数不变，无白名单改动。
  5. 预计 mechanism-guards 的 `WHITELIST_ROWS` 总数减 1（`noGoalReminderText`）；`TEST_ONLY_ROWS` 不变。若实现后出现额外条目需求，先报告队长，不放宽白名单。

---

## 5. 验收对照（客观证据）

| 验收项 | 契约要求 | 可观察证据 / 命令 | 负责 | 状态 |
| --- | --- | --- | --- | --- |
| ACC-GC1 | 文案逐字（含中文标点 / 空格），只提醒不自动建目标、不阻断 | T-GC-U1、T-GC2、T-GC14 通过；`GOAL_CREATE_REMINDER_TEXT` 独立字面量比对；账本无新增；tools/result / pre-step 正常返回 | A | 待实现 |
| ACC-GC2 | 通用真实交付证据：改工作区文件 / 非只读命令 / 对外改状态触发；纯只读（含只读 run_code 会话）、临时目录临时脚本、普通问答、未落地讨论、AgentTeams 协调不触发；不依赖第三方 | T-GC-U5/U6/U7/U8、T-GC6、T-GC7、T-GC15 通过；无 `agent_teams` 硬依赖 | A | 待实现 |
| ACC-GC3 | 首次：出现首个证据后下一个主会话模型步检查并注入 | T-GC2 通过（turn 1 pre-step 注入 1 条） | A | 待实现 |
| ACC-GC4 | 首次后每个新 turn 提醒一次（同 turn 至多一次、不按步数冷却、不设 24 步阈值、无需新证据直到建目标） | T-GC-U3（含旧冷却反证）、T-GC3、T-GC4、T-GC11 通过；模块无 `MIN_STEPS/COOLDOWN` | A | 待实现 |
| ACC-GC5 | turn 缺失兜底不退化为每模步提醒 | T-GC-U2、T-GC10（无 turn 同 human 消息多步只 1 次；无 human 标识 N 步 0 次）通过 | A | 待实现 |
| ACC-GC6 | 注入前查目标账本：已有目标停止 / 不注入 / 不写该类审计；目标创建后停止 | T-GC5 通过（先有目标、先提醒后 declare 两场景，0 新提醒 0 新审计；state 清零） | A | 待实现 |
| ACC-GC7 | root-only 与子会话证据归属：只主会话被注入；子会话（含嵌套）动作归 root；root 未知保守不注入 | T-GC8、T-GC9 通过 | A | 待实现 |
| ACC-GC8 | 独立开关（goal-create-reminder 默认开、末尾追加）+ 设置页标签 / hint + 统一出口审计（关掉 injected:false、chars:0、不更新实际注入态）+ 状态文件持久化 | T-GC1、T-GC11、T-GC12、T-CL1…T-CL4 通过；`injections.jsonl` 读数；state 文件形状 | A（rules/index）+ C（client/dist） | 待实现 |
| ACC-SP1 | 「Goals and milestones」系统提示段整段移除：常量 / 注册函数 / 调用 / 过期注释清干净，不挂宿主 systemPrompt，防复活守卫；工具 description 仍保留 | T-SP1…T-SP6 通过；`node --test test/` 全量绿；src 扫描 systemPrompt 零命中；真实注册路径 section 调用 0 次；四条工具描述逐字断言仍绿 | B | 待实现 |
| ACC-CL1 | 客户端镜像 / dist 重建 / README 两文同步新功能与口径（工具说明保留、无旧系统提示段复活主张） | T-CL1…T-CL5 通过；dist 幂等；README 检查 | C | 待实现 |
| ACC-SH1 | 共享收口：新测试登记、mechanism-guards 白名单清旧、evidence 脚本 15 条（含 [2.4]）与独立反证、全量 0 fail | T-S1…T-S4 通过；`node scripts/evidence-0.5.0.mjs` exit 0；`node --test test/` 0 fail | 共享（implementer-4） | 待实现 |
| ACC-W1 | 写区无重叠、无越界、无版本 / CHANGELOG / profile / 旧数据改动、不 commit / push | §3 写区表核对；各实现阶段 `git status --porcelain` 仅各自表内文件；`git diff --stat -- package.json CHANGELOG.md locale cordis.patch.yml` 为空；`data/`、旧 stateDir 未动 | 全 + 队长 | 待集成核 |
| ACC-LIVE | 真机验收 | **集成 / 队长重载后**按 §6 清单做并留读数 / 截图 / 会话日志证据；本契约与实现阶段不重载 | 队长（C 配合设置页） | 待集成 |

**本任务 t1 的 ACC**：仅新增本契约文档；`git status --porcelain` 只出现 `?? docs/requirements-goal-create-reminder-20261217.md`；`git diff --stat` 为空；`git log --oneline -1` 仍 `783043d`；任务 verify 命令（`node -e` 检查 `【目标创建提醒】` / `每个新 turn` / `Goals and milestones`）通过。

---

## 6. 真机验收清单（队长在集成重载后做）

前置：A/B/C/共享落盘并通过 §4.2 全量 0 fail；队长确认宿主加载的是软链（对称规则照旧）；重载后核对宿主 `index.js` 哈希 / 日志等宿主侧证据；**不 push、不抬版本、不改 CHANGELOG/profile、不删旧数据**。真机验收用一次性会话 / 临时工作区路径（在工作区里建一个临时验证文件可接受，结束后按队长口径清理；**不得**动旧账本、旧 `data/`、旧 `stateDir` 的既有文件）。

1. **系统提示段已消失**：打开新会话，读宿主会话日志（`session.v4.jsonl.zstd` 或等价）里模型实际收到的 system prompt：不含 `## Goals and milestones` / `Goals and milestones`；工具表仍有 4 个工具且描述不变（`goal_milestone` 描述仍以 `Manage milestones and acceptance items:` 开头，以确认稿为准）。截图 / 日志读数留档。
2. **首次提醒**：新主会话不建目标，让模型做一件会改工作区文件（或跑非只读命令）的活；首个成功交付工具后观察下一个模型步：上下文出现逐字 `【目标创建提醒】…`（核对整段与 §2.9 一字不差，含 `goal_lifecycle({ action: "declare", objective: "这次要做成什么", milestones: [{ title: "做完能看见的结果" }] })`）；`injections.jsonl` 出现一行 `class:"goal-create-reminder", injected:true, chars:181`（= §2.9 文案码点数，实测请以 `Array.from(GOAL_CREATE_REMINDER_TEXT).length` 为准）、`turn` 为该步 turn；账本无自动 declare。
3. **同 turn 多步不重复 / 每个新 turn 一次直到建目标**：让模型在同一个用户回合里连续多步（若模型未被提醒后立刻建目标，则明确不建目标继续干活）→ 同一 turn 只出现 1 条；用户再发新话（新 turn，不产生新证据）→ 再出现 1 条；连续 3–4 个新 turn 每 turn 恰好 1 条（无 24 步冷却等待）；期间 `injections.jsonl` 每 turn 至多一行 `injected:true`。随后让模型调用 `goal_lifecycle(action:"declare")` 建目标 → 下一个新 turn 起不再出现该提醒、无该类新审计行；目标状态正常。
4. **已有目标不提醒**：在已有目标的会话继续让它改文件 / 跑命令 → 不出现该提醒；`injections.jsonl` 无该类行；state 里该会话 `deliverySeen:false`（或无条目）。
5. **纯只读不触发**：新无目标会话只做纯只读调研（多次 `read` / `grep` / `git status` / `web_search` / `run_code` 只读检查）跨多个 turn → 始终不出现提醒、`injections.jsonl` 无 `goal-create-reminder` 行。
6. **临时脚本不触发**：新无目标会话只写 / 只运行 `%TEMP%` 下的临时验证脚本（且不改工作区文件）→ 不出现提醒；同一会话再改一个工作区文件后下一个模型步出现提醒（对照）。
7. **子会话归属**：主会话（root）无目标，让 root 通过 `subagent` 之类的派活让子会话真正改一个工作区文件：子会话自己的上下文不出现该提醒；root 的下一个模型步出现 1 条；`injections.jsonl` 的 `sessionId` 是 root 的 session id；state 键是 root。
8. **设置页**：打开「设置」→「插话开关（事件类）」卡看到新行 `目标创建提醒`（默认勾选），提示文案与 §2.6 逐字一致；取消勾选并保存 → 请求只带 `{"toggles":{"goal-create-reminder":false}}`、读回关闭、其它开关不变；在有证据的无目标会话的新 turn：无提醒消息，但 `injections.jsonl` 有 1 行 `class:"goal-create-reminder", injected:false, chars:0`（同一 turn 不重复行）；重新打开后下一个新 turn 恢复提醒 1 条。截图 / 无障碍树读数留档。
9. **状态文件**：`<stateDir>/goal-create-reminder.json` 形状符合 §2.4.1（`version:1`, sessions 键为 root id，5 键）；重启插件（重载）后同 turn 不重复、新 turn 继续提醒、无需新证据。
10. **无回归**：里程碑更新提醒既有行为（完成句 + 未勾项 + 24 步/4 turn 冷却）真机或全量测试不回归；四条工具 description 逐字未变；面板 / 设置页其它功能正常；无自动勾选 / 无自动建目标 / 工具照常执行未被阻断。

---

## 7. 实施顺序与依赖

1. **t1 契约定稿（本文件，implementer-4）**：只写 `docs/requirements-goal-create-reminder-20261217.md`；不 commit、不 reload。已完成 / 本次提交。
2. **并行启动三路实现**（由队长按 §3 写区派发 / 认领）：
   - **A（implementer-1）**：先落 `src/rules.js` 类清单追加与 `noGoalReminderText` 删除、`src/goal-create-reminder.js` 纯模块与单测；再改 `src/index.js`（imports → 状态读写 → closure helper → `tools/result` 证据 → pre-step 注入 → 删 `noGoalWork` 残块）；补 wiring 测试；改 `test/milestone-reminder-wiring.test.mjs` 2 行位置断言；跑 A 的 verify。
   - **B（implementer-2）**：可立即删 `src/tools.js` 系统提示段与相关测试、写新移除守卫；`test/universality.test.mjs` 的 `usedIn` 行号需等 A 把 `src/index.js` 改动落盘后再校准并重跑。
   - **C（implementer-3）**：可立即改 `src/client.js` 镜像/卡片 → `node src/client.js` 重建 dist → 改 `test/client-settings-toggles.test.mjs` → 改 README 两文。C 的 `client-settings-toggles` 逐项相等断言依赖 A 的 `src/rules.js` 新类落盘；若并行期间暂红，等 A 落盘后重跑，不得越界改 `src/rules.js`。
3. **共享收口（implementer-4，A/B/C 完成落盘后）**：改 `test/index.js` → `test/mechanism-guards.test.mjs` → `scripts/evidence-0.5.0.mjs` → `test/evidence-script.test.mjs`；跑 §4.1 共享命令 + 全量 `node --test test/` + §4.2 守卫；如发现越界 / 其它测试回归，按 §3 写区退回对应实现者或报告队长，不动别人文件。
4. **队长集成复核**：全量 0 fail、`node scripts/evidence-0.5.0.mjs` 15/15、systemPrompt / noGoal 残留零命中、`git status` 无越界、版本 / CHANGELOG / profile / 旧数据未动；按 §5 逐项核 ACC。
5. **集成后真机验收**（队长重载，§6）：按清单逐项留证据；通过后才向用户汇报。不 commit / 不发版（另单）。

依赖摘要：

- A 的 rules.js 新类 → C 的设置页镜像与 `client-settings-toggles` 断言；A 的新模块导出 → 共享的 `mechanism-guards`（每导出生引）与 `evidence-0.5.0.mjs` 的 `[2.4]`。
- A 的 `src/index.js` 改动 → B 的 `universality.test.mjs` `usedIn` 行号校准（B 最后跑一遍）；A 的 `src/index.js` 行号变化不影响 `evidence-0.5.0.mjs`（它按内容扫描不靠行号）。
- B 删除 `test/system-prompt-goals-milestones.test.mjs`、新增 `test/system-prompt-section-removed.test.mjs` → 共享改 `test/index.js` 引用（共享最后做，避免中间态垫片红）。
- A 新增两份测试文件、B 新增一份 → 共享在 `test/index.js` 统一登记；共享完成前它们可单独 `node --test <file>` 跑，全量 `node --test test/` 在中间态可能因未登记不计入 —— 以共享登记后为准。
- 运行时顺序：A 的 `tools/result` 证据记录（同步）→ A 的 `agent/pre-step`（root 判定 → 账本读 → due 判定 → `injectWithAudit` → 状态更新 / 落盘）→ `injections.jsonl`；与 B/C 的改动运行期无关。

---

## 8. 已知不做 / 历史兼容 / 已知风险

### 8.1 已知不做

1. **不做按步数冷却 / 不设 24 步阈值 / 不设 turn 冷却 / 不做冷却期间排队**：首次后每个新 turn 一次，直到建目标。
2. **不自动创建目标**、不自动 declare / accept / add、不改契约账本、不写 note / 欠账、不阻断工具 / turn、不取消任何调用。
3. **不提醒子代理会话**；不做跨会话聚合；只按 root 会话独立计数 / 状态。
4. **不调模型**判定交付证据；不看助手回复 / reasoning / 工具输出正文来决定是否提醒；不依赖 AgentTeams 事件或任何第三方插件名；不因 `agent_teams_*` 协调工具调用而触发。
5. **不恢复旧 `noGoalReminderText` / `noGoalWork` / `noGoalTip` 机制**；不把「动手了但没目标」的旧提醒重新挂回。
6. **不删 / 不改四条工具 description**；不把旧系统提示段内容搬到其它模型可见面；只移除静态系统提示段。
7. **不动旧契约 `docs/requirements-simplify-20261217.md`、历史 CHANGELOG / docs/releases / measurements / 旧 data / 旧 state**。
8. **不做新语言文案**：提醒文案固定中文逐字稿；`label` / `hint` 为中文，README.en.md 照现有习惯引用中文 UI 标签并做英文事实说明。

### 8.2 已知风险 / 队长注意点

1. **`universality.test.mjs` 行号漂移**：A 在 `src/index.js` 顶部加 import / 改代码会移动既有服务使用位置的行号；B 必须在 A 落盘后重跑并校准 `SERVICE_EVIDENCE.usedIn`（尤其 `agents` / `llm` / `goals` / `sessions` 指向 `src/index.js` 的条目），否则全量红且责任容易误判到 B。建议队长在派发时告知 B 等 A 落盘后再做最后校准。
2. **`ctx.on` 单监听器覆盖风险**：A 切勿新增第二个 `tools/result` / `tools/post-execute` / `agent/pre-step` 监听器；证据记录嵌入既有 `tools/result` 回调，注入嵌入既有 `agent/pre-step` 回调（与里程碑提醒同块附近）。若测试宿主覆盖式注册，双监听会导致既有功能静默失效。
3. **mechanism-guards 的 git 跟踪口径**：新模块 / 新测试未 `git add` 时 `git ls-files` 不计它们；新模块每个导出必须被已跟踪的 `src/index.js` 实际引用（import + 使用 ≥2 次），不要依赖测试引用过闸，也不要加白名单绕过；`noGoalReminderText` 白名单由共享删除，A 删函数时如果只跑自己的测试看到 mechanism-guards 红是预期的（共享随后处理），但全量前必须清。
4. **测试位置断言碰撞**：A 把新类追加在 `INJECTION_TOGGLE_CLASSES` 末尾会打破 `test/milestone-reminder-wiring.test.mjs` 的「milestone-reminder 是末尾」两行断言（A 改）与 `test/client-settings-toggles.test.mjs` 的同类断言（C 改）；`test/injection-zero.test.mjs` 的默认表键与类表比对是自动派生不受影响。
5. **t33 老测试与新提醒的关系**：`test/goal-change-gate.test.mjs` 的 t33 用例（无契约会话动写手后不注入旧「你还没有目标」）里的写路径是 `ctx.dir`（`os.tmpdir()` 下）且无 agents 角色，按本契约不构成交付证据也不会注入新提醒；B 不得为让它绿而放宽断言，保留原断言即可；若它意外变红，说明 A 的临时目录 / root 判定写错，应退回 A 而不是删断言。
6. **保守漏报（有意为之）**：`cua_*` 桌面控制族、`run_code` 家族、`web_*` 只读族、纯网络非 manage 工具、未知工具都不作为交付证据；只靠这些工具交付的会话可能永远不触发提醒。这是为了满足「纯只读调研 / 只读 run_code 会话不误触发」的低误报硬要求；边界写进 README，不留给下一个人猜。证据分类若要扩面须另行修订契约并补反例，不得在实现中悄悄放宽。
7. **turn 缺失时的自动续轮**：`payload.turn` 缺失且当前步骤没有真人消息（自动续轮）时，该步不提醒（`turnKey === ''`），等有真人消息的 turn 或宿主给出 turn 再继续；这是硬要求「不得退化为每步提醒」下的保守选择。
8. **root 判定依赖 `describeSession` / agents 服务**：agents 服务缺失、会话不在宿主表、fork 出来的 header 带 `parentSession` 但 `delegationDepth:0` 等情形按现有 `describeSession` 语义得 `role`（其中 `parentSession !== ''` 会被现有 `describeSessionDeep` 当 member；`tools.js` 的 `rootAgentVerdict` 有另一套口径）。本提醒沿用 `describeSession`，不改它；测试用与 `describeSession` 一致的 header 构造（root 无 `origin`/`parentSession`、`delegationDepth:0`；member 带 `origin:'subagent'` 等）。若真机上发现 fork 主会话被误判 member 导致 root 未知而不提醒，由队长另开单处理，不在本单顺手改 `describeSession`。
9. **`injectWithAudit` 的 `turn` 字段**：审计里的 `turn` 用 `injectionContext.turn`（既有数值，可能来自 `currentTurns` 的每步兜底计数）；**turn 键**另用 `payload.turn` / `humanMark` 计算，二者不要混用（后者决定节奏，前者只进审计字段与既有语义）。测试断言审计 `turn` 等于传入 pre-step 的 `turn`（有 turn 时）。
10. **证据脚本与判据式退出**：共享改 `evidence-script.test.mjs` 时 4 处「14」都要改 15，并保留既有 4 个用例 + 新增 [2.4] 反证；干净检出（临时副本无 `.git` / `.work` / `data`）也必须 15/15 exit 0；新检查的读数要现算，不写死扫描文件数。若 A 的模块导出名字有微调，以本契约 §2.4 为准退回统一。
11. **历史记录不改**：旧 CHANGELOG / docs 里关于「Goals and milestones 系统提示段已添加」的历史条目保留（那是当时的事实）；只确保当前源码 / 测试 / README 不再声称它仍在。

---

## 9. 附录：关键路径速查（实现者可直接按图索骥）

| 位置 | 现状（基线 `783043d`） | 本次改动 |
| --- | --- | --- |
| `src/milestone-reminder.js` | 里程碑更新提醒纯模块（`MILESTONE_REMINDER_CLASS='milestone-reminder'`、24 步 + 4 turn 冷却） | **不动**（新模块 `src/goal-create-reminder.js` 独立，不共用冷却） |
| `src/rules.js` `INJECTION_TOGGLE_CLASSES` | 末尾 `'pending-question', 'milestone-reminder'` | 末尾追加 `'goal-create-reminder'`（A） |
| `src/rules.js` `noGoalReminderText()` | 死函数（仅 whitelist 登记） | 删除（A）；whitelist 条目由共享删 |
| `src/index.js` `const noGoalWork = new Map()` + pre-execute 标记块 | 只写不读的死残留 | 删除（A）；不要动周围活闸 |
| `src/index.js` `tools/result` 成功分支 | 记成功、清零失败计数、`goalUpdateTips`、收尾清单判定 | 嵌入证据记录（A） |
| `src/index.js` `agent/pre-step` 里程碑提醒块之后 | 里程碑提醒 → turnEndTips 清理 | 插入目标创建提醒块（A） |
| `src/index.js` `describeSession` / `SESSION_LINEAGE_MAX_DEPTH` / `sessionRoots` / `userTurnMark` / `contractIsEmpty` / `injectWithAudit` | 既有 | 复用，不另造 |
| `src/tools.js` 约 12807-12884、12950-12952 | `GOAL_SYSTEM_PROMPT_SECTION_*` + `registerGoalSystemPromptSection` + 调用 | 整段删除 + 过期注释清理（B）；四条 description 不动 |
| `src/client.js` `INJECTION_TOGGLE_KEYS` / `INJECTION_TOGGLE_CARDS` | 末尾 `milestone-reminder` | 追加 `goal-create-reminder` 与新行（C）；`dist/client.js` 由 `node src/client.js` 生成 |
| `test/index.js` 约 593 / 608-616 | 引用旧 system prompt 测试；里程碑新测试已登记 | 替换为移除守卫；登记两份新测试（共享） |
| `test/mechanism-guards.test.mjs` 约 124 | `['noGoalReminderText', …]` 白名单 | 删该条（共享） |
| `scripts/evidence-0.5.0.mjs` `CHECKS` 14 条 / `test/evidence-script.test.mjs` 14 断言 | 现行 14 条 | 新增 `[2.4]` 共 15 条 + 反证（共享） |
| `README.md` 约 286-320 / `README.en.md` 约 292-328 | 注入策略表、里程碑提醒小节、默认项表 | 新增目标创建提醒行 / 小节 / 默认项行（C） |
| `test/milestone-reminder-wiring.test.mjs` 约 168-169 | 断言 `milestone-reminder` 是末尾 | 更新为末尾是 `goal-create-reminder`（A，仅此两行） |
| `test/client-settings-toggles.test.mjs` 约 495-580 | 断言 `milestone-reminder` 末尾 + 行 / 写回 | 更新位置并加 `goal-create-reminder` 用例（C） |
| `test/goal-change-gate.test.mjs` 约 1092、1166、2542、2587 / `test/tool-descriptions.test.mjs` 约 34、201、338 / `test/universality.test.mjs` 约 58、168、178 | 系统提示段测试与假服务 | 按 §2.7 / §4.3 T-SP4…SP6 更新（B） |
| `test/system-prompt-goals-milestones.test.mjs` | 旧段验收测试 | 删除；新增 `test/system-prompt-section-removed.test.mjs`（B） |
