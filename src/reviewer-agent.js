/**
 * dsh-goal-contract/reviewer-agent
 *
 * 里程碑验收员的「每个会话固定具名子代理」控制器。
 *
 * ── 边界 ────────────────────────────────────────────────────────────────────
 * · **零静态依赖**：本文件不 import 任何包（也不 import 本仓其它模块），只消费调用方
 *   传入的宿主 ctx / service 对象；单测用假 subagents / agentPresets / 事件总线即可跑。
 * · **只管会话生命周期**：找到（或第一次创建）这个父会话固定的 reviewer 子代理、把本轮
 *   输入送进去、等本轮结束并取回最终 assistant 文本。评审提示词拼装与 JSON 结论解析
 *   仍由上层（critic.js / tools.js）负责。
 * · **失败如实降级**：宿主服务缺失、创建失败、冷恢复失败、结果非 completed、外部取消、
 *   身份持久化失败……一律返回 `{ ok:false, degraded:true, error, ... }`；**绝不**改走
 *   `llm.stream` 裸模型、**绝不**在已有固定身份时另起一个新 reviewer 顶替。
 * · **不设自动超时**：模块内没有任何定时器 / deadline / 时长预算；只有调用方传入的
 *   AbortSignal 能让等待中止（用户主动取消透传）。provider 自身的物理上限（例如
 *   stopReason='max-tokens'）如实返回为 degraded，不伪装成完成。
 *
 * ── 宿主契约（按本机安装的 DSH 0.3.0-rc.4 系包源码核对；未做真机 smoke）────
 * 1) 首次创建：`ctx.subagents.startActivation({ provider, label, name, prompt, parent,
 *    signal, delivery:'caller', agentPreset })` → `{ childId, name, messageId, result, dispose }`
 *    （@deepseek-ai/dsh-subagent src/index.ts:260-299；types.ts:37-74）。
 *    - provider 默认 `'spawn'`：@deepseek-ai/dsh-subagent-spawn-in-process 的默认
 *      providerName=spawn，`continuable=true`、`inheritsParentContext=false`、
 *      `capabilities.agentPreset=true`（src/index.ts:24-46）。
 *    - parent 必须是**当前活着的树根 lead Agent**：调用方若是子代理，先用
 *      `subagents.rootOf(caller)` 取树根（src/index.ts:307-309），这样 reviewer 的名字
 *      路径才是顶层 `reviewer`，且每个会话只对应这一个父会话 ID。
 *    - delivery='caller'：首轮结果只经 `activation.result` 返回给调用方，不向父级发
 *      模型可见完成通知（src/types.ts:52-53；manager.ts:1323-1344）。
 * 2) 后续复用（runId 关联轮次）：`ctx.subagents.sendMessage(sender, childId, content, { signal })`
 *    （src/index.ts:384-391；manager.ts:582-598）。目标不驻留时，宿主在运行时子代理树
 *    根下自动**冷恢复同一个 childId**（manager.ts:1370-1404、1426-1492），返回收件箱
 *    messageId；它不返回回复文本。本轮终态通过生命周期事件观察：
 *    - 先订阅 `subagent/start`：`SubagentRunInfo = { runId, provider, parentSessionId, id, local }`
 *      （types.ts:99-117）。只有 `info.id === childId` 且父会话一致、且 runId 未被消费的
 *      start 才被认作**本轮令牌**。
 *    - 再订阅 `subagent/end`：只接受 `info.runId === 本轮 start 的 runId` 且未消费过的
 *      end（types.ts:123-132、161-171；manager.ts:1310-1316）。上一轮 aborted 延迟结算
 *      发出的陈旧 end 的 runId 不同——或本轮尚未见到 start 时 runId 未认领——一律忽略；
 *      已消费 runId 记入 closedRunIds，重复 end 不会再被认领。
 *    - 驻留复用（发送前用 `ctx.get('agents').get(childId)` 判断仍有活实例）：没有新 start，
 *      watcher 仅在 coldRestore===false 时用最近观察到的该 child 的 start.runId 作种子；
 *      若随后仍收到新 start，则以新 start 的 runId 为准。拿不到 agents 服务时
 *      coldRestore===null，只认新 start。
 *    - `lastAssistantMessage` 是该次 activation 期间最后一条非空 assistant 消息的内容块
 *      （assistant-output.ts）。
 * 3) 零工具隔离（fail-closed，三层，缺一不可）：
 *    a. 独立零工具预设：`ctx.agentPresets.register({ id: presetId, name, description,
 *       plugins: [{ id:'tool-registry-native', name:'@deepseek-ai/dsh-tool-registry-native',
 *       config:{ allow: [] } }] })`（@deepseek-ai/dsh-agent-preset-registry src/index.ts:123-143；
 *       定义里只挂宿主原生工具注册表，模型可见名单 allow=[]；创建时传 `agentPreset:presetId`）。
 *       ★ 不能只写 `plugins:[]`：宿主 CUA 对非其配置预设的每个 Agent 都通过
 *       `agent.ctx` 派生子作用域注入 `cua_run_code`（dsh-cua src/tool-registration.ts
 *       installCuaTools），`tools.restrict` 只掩继承工具，掩不住该注入；空插件预设下模型
 *       仍可见 `cua_run_code`，2026-12-20 真机按本模块的显式核验被 fail-closed 拒绝。
 *       原生工具注册表的 allow 为空时，`get`/`getAll` 均不提供任何工具；这是宿主文档
 *       指定的零工具方式（dsh-tool-registry-native README：Empty list offers no tools）。
 *       **旧版宿主（0.2.2-rc.2 系，本机托管 Web）没有这个包**，且旧 CUA 的 sync 只给
 *       composedPreset===其配置预设（默认 ptc）的 Agent 注册工具（dsh-cua 旧版 sync 在
 *       不相等时直接移除并返回），所以自定义预设不会收到任何 CUA 注入；此时用
 *       `plugins:[]` + b 的 restrict 即可，强行引用旧宿主没有的原生注册表包会让预设挂载
 *      失败。控制器按宿主 tools 服务能力面选择：有 `getAll`（新版）用原生注册表空 allow；
 *       只有 `definitions`（旧版）或拿不到 tools 服务则旧版用 `plugins:[]`（拿不到服务按新版
 *       处理，由 c 的 fail-closed 兜底）。
 *    b. 运行时掩码：宿主 `agent/created` 是串行事件，监听器在创建完成前被 await
 *       （@deepseek-ai/dsh-agent src/runtime-types.ts:288-291）。控制器监听该事件，凡
 *       `session.header.agentPreset === presetId` 的子代理（含冷恢复新建的实例），立即在
 *       它的 agent 作用域上调用 `agent.ctx.tools.restrict({ allow: [] })`
 *       （@deepseek-ai/dsh-tools src/index.ts:273-296、`visible()` 305-321：空 allow 掩码
 *       让一切继承工具都不可见；与 a 配合达到零工具）。
 *    c. **显式核验（fail-closed）**：restrict 之后立即读取该 Agent 的可见工具集合：
 *       新版宿主是 `tools.getAll(agent)`（@deepseek-ai/dsh-tools src/index.ts:387-389），
 *       旧版宿主（0.2.2-rc.2）是 `tools.definitions(agent)`；Agent 对象本身就是它的 scope
 *       key。两条路都必须返回空数组；否则 agent/created 监听器**抛错**让宿主创建失败。
 *       `startActivation` 返回后、以及 `sendMessage` 收到本轮 `subagent/start` 时，控制器
 *       还会按 agent/created 捕获到的该 child 最新 Agent 实例再做同一核验：**识别不出它是
 *       我们的专用预设子代理 / 两种可见集合读取接口都取不到 / 可见集合非空 / 根本没捕获
 *       到实例**，都视为「无法证明隔离已生效」——创建路径 dispose + degraded，复用路径
 *       interrupt + degraded。识别失败不再静默放行。
 *    本机 profile 里预设只有 cordis / standard，且带完整工具；所以控制器默认自己在运行时
 *    注册专用预设 `dsh-goal-contract-reviewer`（新版挂原生工具注册表 allow=[]，旧版
 *    plugins:[]）。若部署方已在 bundle 里预置了专用零工具预设，可传
 *    `registerPreset:false, presetId:'<那个 id>'`。此机制依赖宿主提供 `agentPresets` 服务、
 *    `agent/created` 与 `subagent/start` 事件、`tools.restrict` 与可见工具读取接口（getAll
 *    或 definitions）；缺任何一项控制器直接降级，不会退而求其次创建「有工具」的验收员。
 * 4) 真机实测记录（2026-12-20，Windows 桌面宿主 + WSL Ubuntu-22.04 托管 Web，真实模型路线）：
 *    · 桌面首轮 smoke：只用 `plugins: []` 的空预设时，新版宿主 CUA 仍向 reviewer 注入
 *      `cua_run_code`，显式核验 `tools.getAll(agent)` 非空而 fail-closed（两次验收都未评审、
 *      没写入完成）；因此 a 在新版改为挂原生工具注册表 + allow=[]。
 *    · 桌面修复后 smoke：真实会话连续两次 `goal_milestone accept`，第一次创建 `reviewer`
 *      （identity 落盘），第二次复用 / 冷恢复同一 child；两条里程碑都写入完成，验收员
 *      实际产出了可解析的 `verdict:"pass"`。主会话也确实收到了已知的第②项后台完成通知。
 *      随后热重载插件，同一会话再加第三条里程碑并 accept：仍是同一个 childId，
 *      `reviewer-agent.json` 的 createdAt 不变，reviewer 子代理会话第 3 个 turn 仍返回
 *      `verdict:"pass"` —— 跨插件重载冷恢复同一个固定 reviewer 的真机读数。
 *    · 托管 Web（DSH 0.2.2-rc.2 旧版宿主）首轮 smoke 发现三处接口代差：
 *      spawn provider 用 `prepareContinuable()` 方法而不是 `continuable:true` 字段；
 *      tools 服务只有 `definitions(agent)` 没有 `getAll(agent)`；且宿主没有
 *      `dsh-tool-registry-native` 包（旧 CUA 也不会给非 ptc 自定义预设注入工具）。按本节
 *      兼容分支修复后，真实 Web 会话两次 accept 均落完成，验收员同一 child 两个 turn、
 *      `verdict:"pass"`；identity 文件单条记录。未兼容前只按「未评审」欠账，不假通过。
 *    · 仍未在真机覆盖的失败路径：用户主动取消、子代理不可恢复、持久化写入失败等仍由
 *      本文件的假宿主单测覆盖；部署方自备预设（registerPreset:false）是否保留模型所需
 *      行由部署方负责。真机 smoke 不能替代这些失败路径的注入测试。
 * 5) 已知宿主限制（如实告知，不粉饰）：
 *    · **后续每轮一条 lead 完成通知**：`sendMessage` 冷恢复出的 activation 没带 delivery，
 *      宿主 manager.ts:1088 回落到 `'parent'`；所以后续每一轮评审结束时，宿主会按自己的
 *      标准行为向 lead 的收件箱投递一条后台子代理完成通知（manager.ts:1323-1344）。首轮
 *      `delivery:'caller'` 不发。当前公开 API 没有给 `sendMessage` 指定 caller 投递的
 *      入口，本模块无法抑制这条宿主通知；I4 必须知情（见 REVIEWER_AGENT_WIRING_NOTES）。
 *    · **评审调用可能长时间挂起，只能靠用户取消**：模块内没有自动超时/预算/定时器；
 *      review() 只在子代理回合结束、宿主失败或外部 signal abort 时 resolve。I4 必须透传
 *      exec.signal，并在工具回执/等待态里让用户能取消；不能向用户承诺固定时长。
 *    · **固定具名没有自愈路径**：宿主名称不可变更、目录占位不释放（dsh-subagent README
 *      已知限制「名称不可变更」；manager startLocal 预留名称并提交目录），reviewer 一旦
 *      创建，即使其会话损坏/不可恢复，该父会话也不能再建第二个同名 reviewer；控制器按
 *      设计不换人、不新建顶替，所以该父会话的评审会**持续 degraded**（NOT_RESUMABLE /
 *      服务缺失等），直到宿主/用户修复持久化数据或改用新的父会话。I4 应把 error 与
 *      identity.childId/name 按现有「未评审（reviewer-down: 前缀 + degraded:true）」呈现，
 *      并在连续不可恢复时提示「固定验收员当前不可恢复，不会自动换人，请检查宿主子代理/
 *      会话存储或新开会话」；不要自动重置或覆盖持久化映射（删映射只会撞
 *      DUPLICATE_AGENT_NAME，不能自愈）。
 *    · 子代理身份/预设只在进程内注册；插件重载后本控制器会**先重新注册同名零工具预设**，
 *      再按持久化身份冷恢复，因此同一个 childId 仍能恢复。预设 id 必须保持稳定。
 *    · 本控制器假设同一父会话的评审都经它串行发起（内部已按父会话排队），不处理外部
 *      绕过本控制器直接给 reviewer 发消息的并发场景。
 *    · 冷恢复要求宿主持久化服务与会话查询服务可用、子代理原始 provider 不必仍注册
 *      （宿主 README「恢复子级组装」「失败与恢复」）；不可恢复时返回 degraded，不换人。
 *
 * ── 对外 API ────────────────────────────────────────────────────────────────
 * `createReviewerAgentController(options)` → `{ review(request), dispose() }`
 *   options:
 *     - ctx?: 宿主/插件 Cordis 上下文；默认从 `ctx.get('subagents')`、
 *              `ctx.get('agentPresets')` 取服务，用 `ctx.on(...)` 订阅事件。**I4 最低只需
 *              传 `{ ctx, store, logger }`。**
 *     - subagents? / agentPresets? / agents? / events?: 显式覆盖（测试或特殊接线用；
 *              events 需有 `on(name, handler) => off`；agents 默认为 `ctx.get('agents')`，
 *              只用于发送前判断该 child 是否驻留，从而如实给出 coldRestore）。
 *     - store（必填）: `{ load(parentSessionId) => record|null|Promise, save(parentSessionId,
 *              record) => void|Promise }`。持久化映射的唯一来源；插件重载后靠它找回
 *              childId。可用导出的 `reviewerStoreKey(parentSessionId)` 作为 KV 键。
 *     - provider='spawn'、presetId='dsh-goal-contract-reviewer'、
 *       registerPreset=true、label='里程碑验收员'、agentOptions?（仅首次创建时传给
 *       宿主 spawn；之后子代理沿用自己会话里记录的模型）、logger=console、
 *       now=() => ISO 时间。
 *   review({ parent, prompt, signal }):
 *     - parent: 当前活着的调用方 Agent（lead 或同树成员；内部取 rootOf 后的树根）。
 *     - prompt: string 或 ContentBlock[]（I4 把 buildReviewerSystemPrompt +
 *       buildReviewerUserPrompt 的文本拼好放进来）。
 *     - signal?: AbortSignal（用户主动取消）。不传则不可取消、也没有自动超时。
 *     返回（**始终 resolve，不抛**）：
 *       {
 *         ok: boolean,                 // true = 本轮 completed 且身份已持久化、文本可取
 *         degraded: boolean,           // 与 !ok 同义；失败时上层应按「未评审」处理
 *         text: string,                // 本轮最终 assistant 文本（失败时尽量带已有部分）
 *         stopReason: string|null,     // 'completed' | 'error' | 'aborted' | 'max-tokens'
 *                                      //   | 'refusal' | null（没跑到回合）
 *         error: string|null,          // 失败/降级原因（可直接进现有 degraded review 的 reason）
 *         identity: null | {
 *           parentSessionId, childId, name, label, provider, presetId,
 *           created, reused, coldRestore, persisted
 *         },                           // 供上层/UI 展示的固定 reviewer 身份
 *                                      //   coldRestore: true=发送前 agents.get(childId) 无活实例，
 *                                      //     本轮由宿主冷恢复；false=该 child 仍驻留（复用到活实例）；
 *                                      //     null=拿不到 agents 服务，无法判定（只认新 start.runId）。
 *                                      //   created=true 时 coldRestore 恒为 false（本轮新建）。
 *         messageId: string|null,      // 宿主本轮收件箱 messageId
 *         transport: 'create'|'send'|null,
 *         aborted: boolean,            // 是否因外部 signal 中止
 *       }
 *   dispose(): 解绑 `agent/created` / `subagent/start` 守卫并注销本控制器注册的预设（幂等）。
 *     **插件卸载/重载时由 I4 调用**；调用后本控制器再 review 一律返回 degraded。
 *
 * ── 给 I4 的接线说明（运行期事实；同时导出为 REVIEWER_AGENT_WIRING_NOTES）─────────
 * 1. 每个插件加载周期只创建一个 controller；store 必须按 parentSessionId 持久化；每次验收
 *    调 `review({ parent: exec.agent, prompt, signal: exec.signal })`；卸载/重载
 *    `await controller.dispose()`。
 * 2. **每轮一条 lead 完成通知**：首轮 delivery:'caller' 不通知；后续每一轮 sendMessage
 *    冷恢复的 activation 在宿主默认 delivery:'parent'，结束后宿主会向 lead 收件箱投递
 *    一条后台子代理完成通知，本模块/公开 API 无法抑制。I4 不要把「主对话无新增通知」
 *    当成本模块的保证，并应在交付说明/用户可见处披露该运行期事实。
 * 3. **评审调用可能长时间挂起，只能靠用户取消**：无自动超时/时长预算；review() 只在回合
 *    结束、宿主失败或 signal abort 时 resolve。I4 必须透传 exec.signal 并在工具/UI 上提供
 *    取消与等待态，不能承诺固定超时。
 * 4. 固定具名 reviewer 不可恢复时该父会话评审将持续 degraded（无自愈/换人路径）：按现有
 *    未评审口径（degraded:true + error + reviewer-down: 欠账）记账并展示 identity.childId/
 *    name 与原因；不要重置/删除持久化映射，也不要自动换人。
 * 5. 只有 `ok === true`（等价 `!degraded`）的 run.text 才可交 parseReviewerVerdictDetailed
 *    解析；失败 run 的 text 仅作原文摘录。
 * 6. 轮次关联用 subagent/start 的 runId 令牌；陈旧/重复 subagent/end 会被忽略。
 */

export const REVIEWER_AGENT_NAME = 'reviewer';
export const REVIEWER_AGENT_LABEL = '里程碑验收员';
export const REVIEWER_PROVIDER_NAME = 'spawn';
export const REVIEWER_PRESET_ID = 'dsh-goal-contract-reviewer';
export const REVIEWER_STORE_PREFIX = 'goal-contract/reviewer-agent/';

/**
 * 验收员专用预设的内容：只挂一个宿主原生工具注册表，并把可见工具白名单设为空。
 *
 * ★ 2026-12-20 真机实测发现：plugins:[] 并不等于模型看不到工具。宿主 CUA 对非其配置
 *   预设的每个 Agent 都会注入程序入口 cua_run_code（dsh-cua src/tool-registration.ts
 *   installCuaTools：用 agent.ctx 派生子作用域注册，tools.restrict 掩不住它）。
 *   宿主原生注册表的 allow 是空名单（dsh-tool-registry-native README：Empty list offers
 *   no tools；get/getAll 都走同一过滤），且它成为本子代理的最近根，模型既看不到也调不了
 *   任何工具，包括宿主后注入的 CUA。不得改回 plugins:[]。
 */
const REVIEWER_NATIVE_TOOL_REGISTRY = '@deepseek-ai/dsh-tool-registry-native';

function reviewerPresetPlugins(useNativeAllowlist) {
    // 旧版宿主（0.2.2-rc.2 系，托管 web）没有 @deepseek-ai/dsh-tool-registry-native：
    // 它的 CUA 只给等于其配置预设（默认 ptc）的 Agent 注册工具，自定义预设不注入任何工具；
    // 此时 plugins:[] + restrict({allow:[]}) 就是真正的零工具。强行挂原生注册表会令旧宿主
    // 预设挂载失败（register 只把失败记进 roster，等到创建才炸）。新版宿主必须用原生注册表。
    if (!useNativeAllowlist) return [];
    return [{
        id: 'tool-registry-native',
        name: REVIEWER_NATIVE_TOOL_REGISTRY,
        config: { allow: [] },
    }];
}

/**
 * 面向 I4 接线的运行期事实与约束（不只是模块文件头说明；I4 可直接读取/展示/写进集成文档）。
 * 其中「每轮一条 lead 完成通知」与「可能长时间挂起、只能靠用户取消」是宿主当前行为，
 * 不是可调开关。
 */
export const REVIEWER_AGENT_WIRING_NOTES = Object.freeze([
    'I4 接线：每个插件加载周期只创建一个 controller；store 必须按 parentSessionId 持久化；每次验收调 review({ parent: exec.agent, prompt, signal: exec.signal })；插件卸载/重载 await controller.dispose()。',
    '运行期事实①「每轮一条 lead 完成通知」：首轮 delivery=caller 不发通知；后续每轮 sendMessage 冷恢复的 activation 在宿主默认 delivery=parent，回合结束后宿主会向 lead 收件箱投递一条后台子代理完成通知，当前公开 API 无法抑制。不要把「主对话零新增通知」当成本模块的保证，并应在交付/用户可见说明中披露。',
    '运行期事实②「评审调用可能长时间挂起，只能靠用户取消」：控制器没有自动超时/时长预算/定时器；review() 只在子代理回合结束、宿主失败或外部 signal abort 时 resolve。I4 必须透传 exec.signal，并在工具回执/UI 上提供等待态与取消入口，不能向用户承诺固定时长。',
    '固定具名的 reviewer 一旦不可恢复，该父会话的评审会持续 degraded（没有自愈/换人路径，也不会新建第二个同名 reviewer）：I4 应按现有「未评审」口径（degraded:true + error + reviewer-down: 欠账前缀）记账，并在面板/提示中展示 identity.childId/name 与原因；连续不可恢复时提示用户检查宿主子代理/会话存储或新开会话，不要自动重置/删除持久化映射或换人。',
    '只有 run.ok===true 且 run.degraded===false 时 run.text 才可交 parseReviewerVerdictDetailed 解析；失败 run 的 text 只能作为原文摘录，不能当有效结论。',
    '轮次关联：后续每轮以 subagent/start 的 runId 为本轮令牌，subagent/end 只在同 runId（且未消费过）时认领；陈旧/重复 end 被忽略。identity.coldRestore 区分冷恢复(true)/驻留复用(false)/无法判定(null)。',
]);

export function reviewerStoreKey(parentSessionId) {
    return `${REVIEWER_STORE_PREFIX}${String(parentSessionId)}`;
}

/**
 * 简单的内存存储（单测 / 临时会话用）。持久化由 I4 传入自己的 store 实现。
 * @returns {{load:(id:string)=>object|null, save:(id:string,record:object)=>void, delete:(id:string)=>void, snapshot:()=>Record<string,object>}}
 */
export function createMemoryReviewerStore() {
    const records = new Map();
    return {
        load(parentSessionId) {
            const record = records.get(parentSessionId);
            return record === undefined ? null : { ...record };
        },
        save(parentSessionId, record) {
            records.set(parentSessionId, { ...record });
        },
        delete(parentSessionId) {
            records.delete(parentSessionId);
        },
        snapshot() {
            return Object.fromEntries([...records].map(([id, record]) => [id, { ...record }]));
        },
    };
}

function errorMessageOf(error) {
    if (error instanceof Error) return error.message || error.name;
    if (typeof error === 'string') return error;
    try {
        return JSON.stringify(error);
    } catch (nested) {
        // degrade: 错误对象无法序列化时退回 String，不让降级理由自己抛错
        void nested;
        return String(error);
    }
}

function textOfBlocks(value) {
    if (typeof value === 'string') return value;
    if (Array.isArray(value)) {
        return value
            .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
            .map((block) => block.text)
            .join('');
    }
    if (value && typeof value === 'object' && value.type === 'text' && typeof value.text === 'string') {
        return value.text;
    }
    return '';
}

function normalizePromptBlocks(prompt) {
    if (typeof prompt === 'string') {
        return prompt === '' ? [] : [{ type: 'text', text: prompt }];
    }
    if (Array.isArray(prompt)) {
        return prompt
            .filter((block) => block && typeof block === 'object')
            .map((block) => ({ ...block }));
    }
    return [];
}

function degradeResult(error, identity = null, extra = {}) {
    return {
        ok: false,
        degraded: true,
        text: typeof extra.text === 'string' ? extra.text : '',
        stopReason: typeof extra.stopReason === 'string' ? extra.stopReason : null,
        error: String(error),
        identity,
        messageId: typeof extra.messageId === 'string' ? extra.messageId : null,
        transport: typeof extra.transport === 'string' ? extra.transport : null,
        aborted: extra.aborted === true,
    };
}

function completeResult({ text, identity, messageId, transport }) {
    return {
        ok: true,
        degraded: false,
        text,
        stopReason: 'completed',
        error: null,
        identity,
        messageId,
        transport,
        aborted: false,
    };
}

function identityOf(record, flags) {
    return {
        parentSessionId: record.parentSessionId,
        childId: record.childId,
        name: record.name,
        label: record.label,
        provider: record.provider,
        presetId: record.presetId ?? null,
        created: flags.created === true,
        reused: flags.reused === true,
        coldRestore: flags.coldRestore === true ? true : flags.coldRestore === false ? false : null,
        persisted: flags.persisted === true,
    };
}

function normalizeStoredRecord(raw, parentSessionId) {
    if (raw === null || raw === undefined) return { ok: true, record: null };
    if (typeof raw !== 'object' || Array.isArray(raw)) {
        return { ok: false, error: '已保存的验收员身份记录不是对象，无法确认固定 reviewer（不会新建顶替）' };
    }
    const childId = typeof raw.childId === 'string' ? raw.childId.trim() : '';
    if (childId === '') {
        return { ok: false, error: '已保存的验收员身份记录缺少 childId，无法恢复固定 reviewer（不会新建顶替）' };
    }
    const name = typeof raw.name === 'string' && raw.name.trim() !== '' ? raw.name.trim() : REVIEWER_AGENT_NAME;
    if (name !== REVIEWER_AGENT_NAME) {
        return { ok: false, error: `已保存的验收员身份名称为 "${name}"，不是固定具名 "${REVIEWER_AGENT_NAME}"（不会新建顶替）` };
    }
    const recordParent = typeof raw.parentSessionId === 'string' && raw.parentSessionId.trim() !== ''
        ? raw.parentSessionId.trim()
        : parentSessionId;
    if (recordParent !== parentSessionId) {
        return { ok: false, error: '已保存的验收员身份属于另一个父会话，拒绝错配（不会新建顶替）' };
    }
    return {
        ok: true,
        record: {
            parentSessionId,
            childId,
            name,
            label: typeof raw.label === 'string' && raw.label.trim() !== '' ? raw.label.trim() : REVIEWER_AGENT_LABEL,
            provider: typeof raw.provider === 'string' && raw.provider.trim() !== '' ? raw.provider.trim() : REVIEWER_PROVIDER_NAME,
            presetId: typeof raw.presetId === 'string' && raw.presetId.trim() !== '' ? raw.presetId.trim() : REVIEWER_PRESET_ID,
            createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
        },
    };
}

function raceWithAbort(promise, signal, onAbort) {
    if (signal.aborted) {
        onAbort?.();
        return Promise.resolve({ aborted: true });
    }
    return new Promise((resolve) => {
        let settled = false;
        const finish = (outcome) => {
            if (settled) return;
            settled = true;
            signal.removeEventListener('abort', handleAbort);
            resolve(outcome);
        };
        const handleAbort = () => {
            onAbort?.();
            finish({ aborted: true });
        };
        signal.addEventListener('abort', handleAbort, { once: true });
        Promise.resolve(promise).then(
            (value) => finish({ value }),
            (error) => finish({ error }),
        );
    });
}

/**
 * 观察一轮 sendMessage 的终态：订阅 subagent/start 取得本轮 runId 令牌，subagent/end 只在
 * 同 child、同父会话、同 runId 且未被消费时认领。陈旧/重复 end（例如上一轮 aborted 延迟
 * 结算发出的）一律忽略。驻留复用（coldRestore===false）没有新 start，才用 seedRunId 作种子；
 * 一旦来了新 start，仍以新 start 的 runId 为准。
 */
function createChildEndWatcher(events, options) {
    const {
        childId, parentSessionId, signal, coldRestore, seedRunId, closedRunIds, verify,
    } = options;
    let settle;
    const promise = new Promise((resolve) => { settle = resolve; });
    let done = false;
    let currentRunId = null;
    let sawStart = false;
    const offs = [];
    const finish = (outcome) => {
        if (done) return;
        done = true;
        for (const off of offs) {
            try {
                if (typeof off === 'function') off();
            } catch (error) {
                // degrade: 解绑 subagent/start|end 监听失败不影响已经拿到的本轮结果
                void error;
            }
        }
        signal.removeEventListener('abort', onAbort);
        settle(outcome);
    };
    const onAbort = () => finish({ aborted: true, runId: currentRunId });
    const cancel = () => {
        if (sawStart && currentRunId !== null) closedRunIds.add(currentRunId);
        finish({ cancelled: true, runId: currentRunId });
    };
    if (signal.aborted) {
        finish({ aborted: true, runId: null });
        return { promise, cancel };
    }
    const matches = (info) => Boolean(info) && typeof info === 'object'
        && info.id === childId
        && (info.parentSessionId === undefined || info.parentSessionId === parentSessionId);
    const onStart = (info) => {
        if (!matches(info)) return;
        const runId = typeof info.runId === 'string' ? info.runId : '';
        if (runId === '' || closedRunIds.has(runId)) return;
        sawStart = true;
        currentRunId = runId;
        if (typeof verify === 'function') {
            const problem = verify();
            if (problem !== null) {
                closedRunIds.add(runId);
                finish({ isolationError: problem, runId });
            }
        }
    };
    const onEnd = (info) => {
        if (!matches(info)) return;
        const runId = typeof info.runId === 'string' ? info.runId : '';
        if (runId === '' || closedRunIds.has(runId)) return;
        // 还没认领本轮 start（runId===null），或 end 不是本轮 runId：都是陈旧/非本轮的，忽略。
        if (currentRunId === null || runId !== currentRunId) return;
        closedRunIds.add(runId);
        finish({ value: info, runId });
    };
    if (coldRestore === false && typeof seedRunId === 'string' && seedRunId !== ''
        && !closedRunIds.has(seedRunId)) {
        // 驻留复用：该 child 的 activation 仍在跑，没有新 start，沿用最近观察到的本次 runId。
        currentRunId = seedRunId;
    }
    for (const [eventName, handler] of [['subagent/start', onStart], ['subagent/end', onEnd]]) {
        const off = events.on(eventName, handler);
        if (typeof off === 'function') offs.push(off);
    }
    signal.addEventListener('abort', onAbort, { once: true });
    return { promise, cancel };
}

/**
 * 创建固定具名验收员子代理控制器（每个控制器实例对应一次插件加载）。
 * 详细契约见文件头注释。
 * @param {object} options 见文件头。
 * @returns {{review:Function, dispose:Function}}
 */
export function createReviewerAgentController(options = {}) {
    const opts = options && typeof options === 'object' ? options : {};
    const ctx = opts.ctx ?? null;
    const store = opts.store;
    if (!store || typeof store.load !== 'function' || typeof store.save !== 'function') {
        throw new Error('reviewer-agent: 必须传入带 load/save 的持久化 store');
    }
    const provider = typeof opts.provider === 'string' && opts.provider.trim() !== ''
        ? opts.provider.trim()
        : REVIEWER_PROVIDER_NAME;
    const presetId = typeof opts.presetId === 'string' && opts.presetId.trim() !== ''
        ? opts.presetId.trim()
        : REVIEWER_PRESET_ID;
    const registerPreset = opts.registerPreset !== false;
    const label = typeof opts.label === 'string' && opts.label.trim() !== '' ? opts.label : REVIEWER_AGENT_LABEL;
    const agentOptions = opts.agentOptions;
    const logger = opts.logger === undefined ? console : opts.logger;
    const now = typeof opts.now === 'function' ? opts.now : () => new Date().toISOString();
    const overrides = {
        subagents: opts.subagents,
        agentPresets: opts.agentPresets,
        agents: opts.agents,
        events: opts.events,
        tools: opts.tools,
    };

    /** @type {Map<string, {record: object, persisted: boolean}>} */
    const cache = new Map();
    /** @type {Map<string, Promise<unknown>>} */
    const queues = new Map();
    /** @type {Map<string, object>} 最新捕获的（子）Agent 实例，用于零工具隔离显式核验 */
    const createdAgents = new Map();
    /** @type {Map<string, string>} 每个 child 最近一次 subagent/start 的 runId（驻留复用种子） */
    const latestRunByChild = new Map();
    /** @type {Set<string>} 已认领 end 或已判定作废的 runId；重复/陈旧 end 不再认领 */
    const closedRunIds = new Set();
    let presetPromise = null;
    let presetDisposer = null;
    let guardRegistered = false;
    /** @type {Array<Function>} */
    const guardOffs = [];
    let disposed = false;

    function resolveService(name, override) {
        if (override !== undefined && override !== null) return override;
        try {
            return ctx && typeof ctx.get === 'function' ? ctx.get(name) : undefined;
        } catch (error) {
            // degrade: 宿主服务查询失败按不可用处理，由调用方如实降级
            logger?.warn?.(`[dsh-goal-contract] 验收员子代理：读取宿主服务 ${name} 失败：${errorMessageOf(error)}`);
            return undefined;
        }
    }

    function resolveEvents() {
        const explicit = overrides.events;
        if (explicit && typeof explicit.on === 'function') return explicit;
        if (ctx && typeof ctx.on === 'function') return ctx;
        return null;
    }

    function isReviewerChild(agent) {
        if (!agent || typeof agent !== 'object') return false;
        const header = agent.session?.header;
        if (header && header.agentPreset === presetId) return true;
        const presets = resolveService('agentPresets', overrides.agentPresets);
        if (presets && typeof presets.presetForSession === 'function' && agent.session) {
            try {
                return presets.presetForSession(agent.session) === presetId;
            } catch (error) {
                // degrade: 读取会话预设失败时按非验收员处理，不误伤其他 Agent
                logger?.warn?.(`[dsh-goal-contract] 验收员子代理：读取预设投影失败：${errorMessageOf(error)}`);
                return false;
            }
        }
        return false;
    }

    function toolsOf(agent) {
        return agent?.ctx?.tools ?? (typeof agent?.ctx?.get === 'function' ? agent.ctx.get('tools') : undefined);
    }

    /**
     * fail-closed 核验：该 Agent 必须能被识别为专用零工具预设的 reviewer 子代理，且
     * tools.getAll(agent)（Agent 对象即其 scope key）的可见工具集合必须为空。
     * @returns {string|null} null=核验通过；字符串=核验失败原因。
     */
    function verifyReviewerIsolation(agent, childId) {
        if (!agent || typeof agent !== 'object') {
            return '未捕获到验收员子代理的 Agent 实例，无法核验零工具隔离';
        }
        if (typeof childId === 'string' && childId !== '' && agent.id !== childId) {
            return `捕获到的实例 id=${String(agent.id)} 与目标 childId=${childId} 不一致，无法核验`;
        }
        if (!isReviewerChild(agent)) {
            return `无法识别该子代理为专用零工具预设 "${presetId}" 的 reviewer，不能证明隔离已生效`;
        }
        const tools = toolsOf(agent);
        if (!tools || (typeof tools.getAll !== 'function' && typeof tools.definitions !== 'function')) {
            return '宿主 tools.getAll / definitions 不可用，无法核验验收员工具可见集合为空';
        }
        let entries;
        try {
            // 新版宿主（桌面试测同款）：getAll(scope)；旧版宿主（托管 web 0.2.2-rc.2）：
            // definitions(scope)。两者都按同一份可见视图（含 restrict 掩码与预设根表格过滤）。
            entries = typeof tools.getAll === 'function' ? tools.getAll(agent) : tools.definitions(agent);
        } catch (error) {
            // degrade: 读取可见工具失败按核验不通过处理（fail-closed）
            return `读取验收员工具可见集合失败：${errorMessageOf(error)}`;
        }
        if (!Array.isArray(entries)) {
            return '工具可见集合读取结果不是数组，无法核验是否为空';
        }
        const names = entries.map((entry) => (entry && typeof entry.name === 'string' ? entry.name : String(entry)));
        if (names.length > 0) {
            return `验收员子代理仍可见工具 [${names.join(', ')}]，拒绝按零工具验收员运行`;
        }
        return null;
    }

    function verifyCapturedChild(childId) {
        return verifyReviewerIsolation(createdAgents.get(childId), childId);
    }

    function onAgentCreated(payload) {
        const agent = payload?.agent;
        if (!agent || typeof agent !== 'object') return;
        const header = agent.session?.header;
        const recognized = isReviewerChild(agent);
        // 记录所有子代理实例（不论是否识别为 reviewer）：若识别失败，后续显式核验仍能发现
        // 它可见工具非空/预设不符并 fail-closed，而不是因为「没认出来」就静默放行。
        if (recognized || header?.origin === 'subagent') {
            if (typeof agent.id === 'string' && agent.id !== '') createdAgents.set(agent.id, agent);
        }
        if (!recognized) return;
        const tools = toolsOf(agent);
        if (!tools || typeof tools.restrict !== 'function') {
            throw new Error('reviewer-agent: 无法保证验收员零工具（宿主 tools.restrict 不可用），拒绝启动该子代理');
        }
        // allow: [] = 掩掉一切继承工具；配合 a 的原生工具注册表空 allow 名单（挡住宿主动态注入的 CUA），双保险。
        tools.restrict({ allow: [] });
        const problem = verifyReviewerIsolation(agent, agent.id);
        if (problem !== null) {
            throw new Error(`reviewer-agent: 零工具隔离核验失败（fail-closed，拒绝启动）：${problem}`);
        }
    }

    function onSubagentStart(info) {
        if (!info || typeof info !== 'object') return;
        if (info.local === false) return;
        if (typeof info.id !== 'string' || info.id === '') return;
        if (typeof info.runId !== 'string' || info.runId === '') return;
        latestRunByChild.set(info.id, info.runId);
    }

    function ensureGuard() {
        if (guardRegistered) return null;
        const events = resolveEvents();
        if (!events || typeof events.on !== 'function') {
            return '宿主事件接口不可用（缺少 ctx.on / events.on），无法给验收员子代理挂零工具守卫';
        }
        for (const [eventName, handler] of [['agent/created', onAgentCreated], ['subagent/start', onSubagentStart]]) {
            const off = events.on(eventName, handler);
            if (typeof off === 'function') guardOffs.push(off);
        }
        guardRegistered = true;
        return null;
    }

    /**
     * 发送前用宿主 agents 服务判断该 child 是否仍驻留：
     * true=有活实例（驻留复用）；false=没有活实例（本轮会冷恢复）；null=拿不到 agents 服务，无法判定。
     */
    function residentBeforeSend(childId) {
        const agents = resolveService('agents', overrides.agents);
        if (!agents || typeof agents.get !== 'function') return null;
        try {
            return Boolean(agents.get(childId));
        } catch (error) {
            // degrade: 驻留判定失败时按未知处理，仍由 runId 新 start 关联轮次
            logger?.warn?.(`[dsh-goal-contract] 验收员子代理：读取活实例失败：${errorMessageOf(error)}`);
            return null;
        }
    }

    function ensurePreset() {
        if (!registerPreset) return Promise.resolve(null);
        if (presetDisposer !== null) return Promise.resolve(null);
        if (presetPromise !== null) return presetPromise;
        const presets = resolveService('agentPresets', overrides.agentPresets);
        if (!presets || typeof presets.register !== 'function') {
            return Promise.reject(new Error('宿主 agentPresets 服务不可用，无法注册零工具验收员预设（不会创建带工具的验收员）'));
        }
        // 零工具隔离的预设内容按宿主代际选择：新版宿主必须有原生工具注册表空 allow 名单
        // （否则 CUA 等宿主动态注入的工具仍可见）；旧版宿主没有该包，自定义预设本身不注入
        // CUA，plugins:[] + restrict({allow:[]}) 即可，挂不存在的包反而会预设挂载失败。
        // 判断用宿主 tools 服务的能力面：新版有 getAll；旧版（0.2.2-rc.2）只有 definitions。
        // 拿不到 tools 服务（极简假宿主）按新版处理，由后续显式核验 fail-closed。
        const hostTools = resolveService('tools', overrides.tools);
        const useNativeAllowlist = !hostTools || typeof hostTools.getAll === 'function';
        const definition = {
            id: presetId,
            name: '里程碑验收员（内部评审）',
            description: 'goal-contract 里程碑评审专用子代理的隔离预设：模型看不到也调不了任何工具，不能写文件、跑命令、操作电脑或对外发送。',
            plugins: reviewerPresetPlugins(useNativeAllowlist),
        };
        presetPromise = Promise.resolve()
            .then(() => presets.register(definition))
            .then((dispose) => {
                presetDisposer = typeof dispose === 'function' ? dispose : () => {};
                presetPromise = null;
                return null;
            }, (error) => {
                presetPromise = null;
                throw new Error(`注册零工具验收员预设 "${presetId}" 失败：${errorMessageOf(error)}`);
            });
        return presetPromise;
    }

    async function readEntry(parentSessionId) {
        const cached = cache.get(parentSessionId);
        if (cached) return { ok: true, entry: cached };
        let raw;
        try {
            raw = await store.load(parentSessionId);
        } catch (error) {
            return { ok: false, error: `读取验收员身份存储失败：${errorMessageOf(error)}` };
        }
        const normalized = normalizeStoredRecord(raw, parentSessionId);
        if (!normalized.ok) return normalized;
        if (normalized.record === null) return { ok: true, entry: null };
        const entry = { record: normalized.record, persisted: true };
        cache.set(parentSessionId, entry);
        return { ok: true, entry };
    }

    async function persistRecord(record) {
        try {
            await store.save(record.parentSessionId, { ...record });
            cache.set(record.parentSessionId, { record: { ...record }, persisted: true });
            return null;
        } catch (error) {
            // degrade: 身份写入失败如实返回原因，本轮与后续都按未持久化处理
            cache.set(record.parentSessionId, { record: { ...record }, persisted: false });
            return `验收员身份未能写入持久化存储：${errorMessageOf(error)}`;
        }
    }

    async function reviewViaCreation(context) {
        const { subagents, parentAgent, parentSessionId, blocks, signal } = context;
        if (typeof subagents.startActivation !== 'function') {
            return degradeResult('宿主 subagents 服务不可用（缺少 startActivation），无法创建固定验收员');
        }
        if (typeof subagents.getProvider === 'function') {
            const providerInfo = subagents.getProvider(provider);
            if (!providerInfo) {
                return degradeResult(`宿主未注册子代理 provider "${provider}"，无法创建验收员（不会改走裸模型）`);
            }
            if (!providerInfo.capabilities || providerInfo.capabilities.agentPreset !== true) {
                return degradeResult(`子代理 provider "${provider}" 不支持独立预设，无法隔离成零工具验收员`);
            }
            // 新版 provider 显式宣告 continuable:true；旧版（0.2.2-rc.2）用
            // prepareContinuable() 方法宣告可继续，没有 continuable 字段。两者本质是同一能力。
            const continuable = providerInfo.continuable === true
                || (providerInfo.continuable !== false && typeof providerInfo.prepareContinuable === 'function');
            if (!continuable) {
                return degradeResult(`子代理 provider "${provider}" 不是可继续的本地后端，无法固定同一 reviewer`);
            }
        }
        if (signal.aborted) {
            return degradeResult('评审已取消', null, { aborted: true, transport: 'create', stopReason: 'aborted' });
        }
        let activation;
        try {
            activation = await subagents.startActivation({
                provider,
                label,
                name: REVIEWER_AGENT_NAME,
                prompt: blocks,
                parent: parentAgent,
                signal,
                delivery: 'caller',
                agentPreset: presetId,
                ...(agentOptions === undefined ? {} : { agentOptions }),
            });
        } catch (error) {
            // degrade: 创建失败如实返回 degraded，绝不改走裸模型或另起其他 agent
            return degradeResult(`启动验收员子代理失败：${errorMessageOf(error)}`, null, { transport: 'create' });
        }
        const childId = typeof activation?.childId === 'string' ? activation.childId : '';
        const actualName = typeof activation?.name === 'string' && activation.name !== '' ? activation.name : REVIEWER_AGENT_NAME;
        const disposeQuietly = (reason) => {
            if (typeof activation?.dispose !== 'function') return;
            void Promise.resolve()
                .then(() => activation.dispose())
                .then(undefined, (error) => {
                    logger?.warn?.(`[dsh-goal-contract] 验收员子代理${reason}时释放失败：${errorMessageOf(error)}`);
                });
        };
        if (childId === '') {
            disposeQuietly('缺少 childId');
            return degradeResult('宿主 startActivation 未返回验收员子代理 childId', null, { transport: 'create' });
        }
        if (actualName !== REVIEWER_AGENT_NAME) {
            disposeQuietly('名称异常');
            return degradeResult(`验收员子代理名称异常（期望 ${REVIEWER_AGENT_NAME}，实际 ${actualName}），拒绝把它当作固定验收员`, null, { transport: 'create' });
        }
        // fail-closed：即使 agent/created 没认出这个子代理（因而没抛错），也必须在落身份/等结果
        // 之前显式核验它确实是专用零工具预设且工具可见集合为空；核验不过就释放并降级。
        const isolationError = verifyCapturedChild(childId);
        if (isolationError !== null) {
            disposeQuietly('零工具隔离核验失败');
            return degradeResult(`验收员子代理零工具隔离核验失败（fail-closed，拒绝运行）：${isolationError}`, null, { transport: 'create' });
        }
        const record = {
            parentSessionId,
            childId,
            name: actualName,
            label,
            provider,
            presetId,
            createdAt: now(),
        };
        // 拿到 childId 立刻落身份：哪怕本轮失败/进程稍后退出，下一次也找同一个 reviewer。
        const saveError = await persistRecord(record);
        const persisted = saveError === null ? true : Boolean(cache.get(parentSessionId)?.persisted);
        const identity = (flags = {}) => identityOf(record, {
            created: true,
            reused: false,
            coldRestore: false,
            persisted,
            ...flags,
        });
        const raced = await raceWithAbort(activation.result, signal, () => disposeQuietly('取消'));
        if (raced.aborted === true) {
            return degradeResult('评审已取消（等待验收员子代理结果时外部取消）', identity(), {
                aborted: true,
                stopReason: 'aborted',
                transport: 'create',
                messageId: typeof activation.messageId === 'string' ? activation.messageId : null,
            });
        }
        if ('error' in raced) {
            return degradeResult(`等待验收员子代理结果失败：${errorMessageOf(raced.error)}`, identity(), {
                transport: 'create',
                messageId: typeof activation.messageId === 'string' ? activation.messageId : null,
            });
        }
        const result = raced.value && typeof raced.value === 'object' ? raced.value : {};
        const text = textOfBlocks(result.output);
        const stopReason = typeof result.stopReason === 'string' ? result.stopReason : 'error';
        const messageId = typeof activation.messageId === 'string' ? activation.messageId : null;
        const problems = [];
        if (stopReason !== 'completed') {
            const diagnostic = typeof result.diagnostic === 'string' && result.diagnostic.trim() !== ''
                ? `；${result.diagnostic.trim()}`
                : '';
            problems.push(`验收员子代理未正常完成（stopReason=${stopReason}${diagnostic}）`);
        }
        if (saveError !== null) problems.push(saveError);
        if (problems.length > 0) {
            return degradeResult(problems.join('；'), identity(), { text, stopReason, transport: 'create', messageId });
        }
        return completeResult({ text, identity: identity(), messageId, transport: 'create' });
    }

    async function reviewViaMessage(context) {
        const { subagents, parentAgent, parentSessionId, record, entryPersisted, blocks, signal } = context;
        let persisted = entryPersisted === true;
        let saveError = null;
        if (!persisted) {
            saveError = await persistRecord(record);
            if (saveError === null) persisted = true;
        }
        const resident = residentBeforeSend(record.childId);
        const coldRestore = resident === null ? null : !resident;
        const seedCandidate = coldRestore === false ? (latestRunByChild.get(record.childId) ?? null) : null;
        const seedRunId = seedCandidate !== null && !closedRunIds.has(seedCandidate) ? seedCandidate : null;
        const identity = () => identityOf(record, { created: false, reused: true, coldRestore, persisted });
        if (typeof subagents.sendMessage !== 'function') {
            return degradeResult('宿主 subagents 服务不提供 sendMessage，无法复用已固定的验收员子代理（不会新建顶替）', identity(), { transport: 'send' });
        }
        if (signal.aborted) {
            return degradeResult('评审已取消', identity(), { aborted: true, stopReason: 'aborted', transport: 'send' });
        }
        const events = resolveEvents();
        if (!events || typeof events.on !== 'function') {
            return degradeResult('宿主事件接口不可用，无法观察验收员本轮结果（不会新建顶替）', identity(), { transport: 'send' });
        }
        if (coldRestore === false && seedRunId === null) {
            // 该 child 仍有活实例（驻留），但本控制器没观察到它的本轮 runId（典型：插件在回合
            // 进行中重载）。没有 runId 令牌就可能认领陈旧 end，也可能永远等不到新 start ——
            // fail-closed：不发送、不猜，让调用方稍后重试（旧回合结束后下一轮会冷恢复发新 start）。
            return degradeResult(
                '验收员子代理当前仍有活实例，但本控制器没有观察到它的本轮 runId（可能是插件在回合进行中重载）；无法用 runId 关联本轮结果，请等该回合结束/取消后重试（不会新建顶替）',
                identity(),
                { transport: 'send' },
            );
        }
        const watcher = createChildEndWatcher(events, {
            childId: record.childId,
            parentSessionId,
            signal,
            coldRestore,
            seedRunId,
            closedRunIds,
            verify: () => verifyCapturedChild(record.childId),
        });
        let messageId = null;
        try {
            messageId = await subagents.sendMessage(parentAgent, record.childId, blocks, { signal });
        } catch (error) {
            // degrade: 冷恢复失败如实返回 degraded 并保留原 childId，绝不新建顶替
            watcher.cancel();
            return degradeResult(
                `冷恢复/继续验收员子代理失败（不会新建第二个 reviewer）：${errorMessageOf(error)}`,
                identity(),
                { transport: 'send', aborted: signal.aborted },
            );
        }
        const acceptedMessageId = typeof messageId === 'string' ? messageId : null;
        const raced = await watcher.promise;
        if (raced.aborted === true) {
            try {
                if (typeof subagents.interrupt === 'function') {
                    subagents.interrupt(record.childId, { kind: 'ancestor', agent: parentAgent });
                }
            } catch (error) {
                // degrade: 中断失败只记日志，返回仍如实标记已取消
                logger?.warn?.(`[dsh-goal-contract] 取消验收员子代理当前回合失败：${errorMessageOf(error)}`);
            }
            return degradeResult('评审已取消（等待验收员子代理结果时外部取消）', identity(), {
                aborted: true,
                stopReason: 'aborted',
                transport: 'send',
                messageId: acceptedMessageId,
            });
        }
        if (typeof raced.isolationError === 'string') {
            try {
                if (typeof subagents.interrupt === 'function') {
                    subagents.interrupt(record.childId, { kind: 'ancestor', agent: parentAgent });
                }
            } catch (error) {
                // degrade: 隔离核验失败后的中断失败只记日志，返回仍为隔离失败降级
                logger?.warn?.(`[dsh-goal-contract] 隔离核验失败后中断验收员子代理失败：${errorMessageOf(error)}`);
            }
            return degradeResult(
                `验收员子代理零工具隔离核验失败（fail-closed，拒绝采用本轮输出）：${raced.isolationError}`,
                identity(),
                { transport: 'send', messageId: acceptedMessageId },
            );
        }
        const info = raced.value && typeof raced.value === 'object' ? raced.value : {};
        const text = textOfBlocks(info.lastAssistantMessage);
        const stopReason = typeof info.stopReason === 'string' ? info.stopReason : 'error';
        const problems = [];
        if (info.local === false) problems.push('验收员子代理不是本地可继续子代理，结果不可信');
        if (stopReason !== 'completed') problems.push(`验收员子代理未正常完成（stopReason=${stopReason}）`);
        if (saveError !== null) problems.push(saveError);
        if (problems.length > 0) {
            return degradeResult(problems.join('；'), identity(), { text, stopReason, transport: 'send', messageId: acceptedMessageId });
        }
        return completeResult({ text, identity: identity(), messageId: acceptedMessageId, transport: 'send' });
    }

    async function reviewCore(request) {
        if (disposed) return degradeResult('验收员子代理控制器已释放（插件已卸载/重载）');
        const req = request && typeof request === 'object' ? request : {};
        const signal = req.signal && typeof req.signal.addEventListener === 'function' && typeof req.signal.aborted === 'boolean'
            ? req.signal
            : new AbortController().signal;
        if (signal.aborted) return degradeResult('评审已取消', null, { aborted: true });
        const blocks = normalizePromptBlocks(req.prompt);
        if (textOfBlocks(blocks).trim() === '') return degradeResult('验收员输入为空，未启动评审');
        const parent = req.parent;
        if (!parent || typeof parent !== 'object' || typeof parent.id !== 'string' || parent.id === '') {
            return degradeResult('缺少活着的调用方 Agent（parent），无法定位父会话');
        }
        const guardError = ensureGuard();
        if (guardError !== null) return degradeResult(guardError);
        const subagents = resolveService('subagents', overrides.subagents);
        let parentAgent = parent;
        if (subagents && typeof subagents.rootOf === 'function') {
            try {
                parentAgent = subagents.rootOf(parent);
            } catch (error) {
                // degrade: 取不到树根时如实降级，不拿非 lead 的 parent 去错绑 reviewer
                return degradeResult(`无法确认验收员所属的父会话树根：${errorMessageOf(error)}`);
            }
        } else if (!subagents) {
            parentAgent = parent;
        }
        if (!parentAgent || typeof parentAgent.id !== 'string' || parentAgent.id === '') {
            return degradeResult('无法确认父会话 ID');
        }
        const parentSessionId = parentAgent.id;
        const loaded = await readEntry(parentSessionId);
        if (!loaded.ok) return degradeResult(loaded.error);
        const entry = loaded.entry;
        const knownResident = entry ? residentBeforeSend(entry.record.childId) : null;
        const knownColdRestore = knownResident === null ? null : !knownResident;
        const knownIdentity = entry
            ? identityOf(entry.record, { created: false, reused: true, coldRestore: knownColdRestore, persisted: entry.persisted })
            : null;
        if (!subagents) {
            return degradeResult('宿主 subagents 服务不可用，无法调用固定验收员（不会改走裸模型或新建其他 agent）', knownIdentity);
        }
        try {
            await ensurePreset();
        } catch (error) {
            // degrade: 零工具预设不可用时如实降级，不创建带工具的验收员
            return degradeResult(errorMessageOf(error), knownIdentity);
        }
        if (entry) {
            return await reviewViaMessage({
                subagents,
                parentAgent,
                parentSessionId,
                record: entry.record,
                entryPersisted: entry.persisted,
                blocks,
                signal,
            });
        }
        return await reviewViaCreation({ subagents, parentAgent, parentSessionId, blocks, signal });
    }

    async function reviewInner(request) {
        try {
            return await reviewCore(request);
        } catch (error) {
            // degrade: 未预期异常一律如实降级，绝不改走裸模型或另起 agent
            return degradeResult(`验收员子代理内部错误：${errorMessageOf(error)}`);
        }
    }

    function review(request) {
        if (disposed) return Promise.resolve(degradeResult('验收员子代理控制器已释放（插件已卸载/重载）'));
        const parent = request?.parent;
        let key = parent && typeof parent.id === 'string' && parent.id !== '' ? parent.id : '__unknown__';
        const subagents = resolveService('subagents', overrides.subagents);
        if (subagents && typeof subagents.rootOf === 'function' && parent && typeof parent === 'object') {
            try {
                const root = subagents.rootOf(parent);
                if (root && typeof root.id === 'string' && root.id !== '') key = root.id;
            } catch (error) {
                // degrade: 队列键取不到树根时退回 parent.id，校验错误由 reviewCore 如实返回
                void error;
            }
        }
        const previous = queues.get(key) ?? Promise.resolve();
        const run = previous.then(() => reviewInner(request), () => reviewInner(request));
        const tail = run.then(() => undefined, () => undefined);
        queues.set(key, tail);
        void tail.then(() => {
            if (queues.get(key) === tail) queues.delete(key);
        });
        return run;
    }

    async function dispose() {
        if (disposed) return;
        disposed = true;
        if (guardRegistered) {
            for (const off of guardOffs.splice(0)) {
                try {
                    if (typeof off === 'function') off();
                } catch (error) {
                    // degrade: 解绑事件守卫失败只记日志，不阻断插件卸载
                    logger?.warn?.(`[dsh-goal-contract] 解绑验收员零工具守卫失败：${errorMessageOf(error)}`);
                }
            }
        }
        guardRegistered = false;
        createdAgents.clear();
        latestRunByChild.clear();
        closedRunIds.clear();
        const disposer = presetDisposer;
        presetDisposer = null;
        presetPromise = null;
        if (registerPreset && typeof disposer === 'function') {
            try {
                await disposer();
            } catch (error) {
                // degrade: 注销验收员预设失败只记日志，宿主卸载时自行回收
                logger?.warn?.(`[dsh-goal-contract] 注销验收员零工具预设失败：${errorMessageOf(error)}`);
            }
        }
        cache.clear();
        queues.clear();
    }

    // 宿主 ctx 支持 effect 时挂一层自动清理：插件卸载/重载即便漏了显式 dispose，也会解绑守卫并
    // 注销自己的零工具预设（否则重载后同名预设注册会撞 Duplicate，冷恢复也会失败）。
    if (ctx && typeof ctx.effect === 'function') {
        try {
            ctx.effect(() => () => dispose(), 'dsh-goal-contract: reviewer agent');
        } catch (error) {
            // degrade: 自动清理挂钩失败只记日志，I4 仍可在卸载时显式调用 dispose
            logger?.warn?.(`[dsh-goal-contract] 验收员子代理自动清理挂钩失败：${errorMessageOf(error)}`);
        }
    }

    return { review, dispose };
}
