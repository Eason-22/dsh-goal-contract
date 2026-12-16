/**
 * 「目标」选项卡的**服务端只读状态路由**。
 *
 * 面板（客户端）要看当前会话的目标契约与变更台账，就得有一条从浏览器回到
 * 宿主的只读通道。本文件就是那条通道：
 *
 *   GET  /api/dsh-goal-contract/state?sessionId=<会话 id>
 *   POST /api/dsh-goal-contract/state        （请求体 JSON：{ sessionId }）
 *   → 200 { ok, sessionId, contract, revision, entries, goalStatus, … }
 *
 * ★ **两种入口，一份逻辑**（2026-11-05）：
 *   客户端原来用 GET + 查询串，桌面版取数却是 403；而同 profile 里**已跑通**的
 *   dsh-context 用的是 **POST + JSON 请求体**（相对路径 `api/dsh-context/detail`，
 *   没有查询字符串）—— 那条在桌面版完全正常。于是这里也照抄那种写法：
 *   客户端改用 POST + 请求体，路由**同时**保留 GET（托管模式 / 外部调用 / 老测试
 *   都还在用），两种方式**汇到同一段校验与返回逻辑**（不复制两份）。
 *
 * 三条硬规矩：
 *
 * 1. **只读**：这条路由只读账本，**没有**任何写操作 —— 契约只能由
 *    模型侧的 goal / goal 改，用户点按钮不会改契约。
 * 2. **只认请求方自己的会话**：请求里必须带**显式的** sessionId，而且它必须是
 *    宿主认识的会话，否则一律 403。
 *    ★ 以前这里是「sessionId == 当前会话」，而「当前会话」是个**全局可变**的字段
 *      （最近一次跑工具的会话）——别的会话一跑工具它就被覆盖 → 面板可能拿到
 *      别人的数据，响应里的 sessionId 却是请求方自己的（真机实测的跨会话串数据）。
 *      现在没有全局「当前会话」这道门：身份由请求里的 sessionId 自带，
 *      宿主只负责确认「这个会话我认识」+「回的数据确实是这个会话的」。
 * 3. **不泄漏**：拒绝时不回任何契约内容，只回一个错误码；回之前还会核对
 *    返回的每一条都属于请求的这个会话（账本被写串时当场挡住）。
 *
 * 注册方式照抄工作区里已装的插件（dsh-goal-local 的 lib/routes.js）：
 * `ctx.inject(['webServer'], …)` → `webServer.register({ kind, path, handler })`，
 * handler 自己按 `url.pathname` 分派。
 *
 * @module dsh-goal-contract/state-route
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    DEBT_KINDS,
    DEBT_SETTLE_ACTIONS,
    GOAL_STATES,
    // ★★ T3（回包瘦身）：面板默认只看**最近**这么多条账本条目。
    //   ★ 这个数字的**唯一真相**在 ledger.js（那里还有「可见水位」那套口径共用它）
    //     —— 本文件**不另写一份字面量**（两份真相必然漂）。
    //   ★★★ t10 把口径钉死（**别再误解**）：200 是**计数上限**，**不是体积上限**，
    //     更不等于「回包 0.3MB」。实测形状（2026-12-12，真实账本 1256 条）：
    //       · 空 entries 时的回包底噪约 **0.19MB**（contract / queue / debts / blocks / card …）；
    //       · 本仓真实条目**平均约 4.5KB、最长约 56KB**（accept / milestone / amend 带整份契约快照）；
    //       · ⇒ 最近 200 条 ≈ 0.9MB 条目 + 0.19MB 底噪 ≈ **1.05MB**（仍比全量 5.43MB 好 5.1×）。
    //     想把体积再压下去只有两条路：**降条数**（`entryLimit`，跨会话差异大，单一固定值难兼顾）
    //     或**条目瘦身**（去掉大字段）—— 改这个常量的注释/名字都不算，别拿「200 条」当体积承诺。
    PANEL_ENTRY_LIMIT,
    completionRequestOf,
    reduceGoalState,
    serviceOf,
} from './ledger.js';
// ★★ T3：把面板条数上限**再导出**一份（面板/测试/别的模块都从这里取，
//   免得各自去 import ledger.js —— 一份真相，几十个入口）。
export { PANEL_ENTRY_LIMIT };
// ★★ 「目标执行文档」的下发（面板顶栏那两个按钮的数据源）。
//   changelog-store.js **不依赖** state-route.js（单向依赖，不会成环）。
import { EXEC_DOC_FILE_NAME, goalDirPath, readExecDoc } from './changelog-store.js';
// ★★ t84：目标卡与未完结（新想法）事项（面板只读展示，数据源就是账本里的 card / queue 条目）。
import { reduceGoalCard, reduceGoalQueue } from './ledger.js';
// ★★ t83：验收「条目 + 里程碑」两层的口径（面板勾选也要按里程碑来）。
import { acceptanceItems, findMilestone } from './ledger.js';
// ★★ t12（t8 审查 B1）：验收完成度按**全量 entries** 算 —— 复用 ledger 里那把尺
//   （与客户端 `formatAcceptanceCounts` 同一口径，不另写一套）。
import { reduceAcceptanceState } from './ledger.js';
// ★★ v5（P3-3）：注入清理的口径（纯函数在 rules.js；rules.js 不 import 本文件 ⇒ 不成环）。
import { INJECTION_TOGGLE_CLASSES, INJECTION_TOGGLE_DEFAULTS, normalizeInjectionAudit } from './rules.js';

import {
    DEBT_PAYLOAD_KINDS,
    // ★★ t41（t19 审查 F4）：`DEBT_WAIVE_REASON_MIN` 这个导入**从来没用过**
    //   （豁免理由那几个字的下限是 tools.js 那一侧在管）⇒ 删掉死导入
    //   （debts.js 那份常量本身留着 —— 那是别人的文件，本单不动它）。
    buildBlockNotices,
    debtSeverity,
    formatDebtAge,
} from './debts.js';
// ★★ 2026-11-26：强制打断的三个检测器（**各自独立、各自可调**）。
//   ★ 这里**直接 import 服务端那一份清单**（不另写一份字符串）：
//     以后加第四种检测器，只改 src/stuck.js 一处，路由这边自动跟着变。
import {
    DEFAULT_STUCK_CONFIG,
    INTERRUPT_KINDS,
    MAX_STUCK_THRESHOLD,
    MAX_TEXT_REPEAT_THRESHOLD,
    MIN_STUCK_THRESHOLD,
} from './stuck.js';
// ★★ 2026-12-06：空转哨兵的「节奏档位」（设置页那个下拉框）。
//   ★ 这一份配置**哨兵自己**读写（src/idle-guard.js）—— 判定与节奏都在那一个文件里，
//     不经过 index.js（少一处耦合，改档位不用动主文件）。
//   ★ 无循环依赖：idle-guard.js → sessionlog.js →（只用 node 内置模块）。
import {
    IDLE_DEFAULT_RHYTHM_ID,
    IDLE_RHYTHM_PROFILES,
    readIdleEnabled,
    readIdleRhythmProfile,
    writeIdleEnabled,
    writeIdleRhythmProfile,
} from './idle-guard.js';
// ★★★ t31：新检测器的**模式名**只从运行层取一份（不在本文件再写一份字面量）。
//   `detect-runtime.js` 不 import 本文件 ⇒ 不成环。
import { DETECT_MODE_ACTIVE, DETECT_MODE_LEGACY, DETECT_STATE_DIR_NAME } from './detect-runtime.js';

// ════════════════════════════════════════════════════════════════════════════
// ★★ t4：审批卡片的服务端接线（载荷带出「待拍板」+ 两种选择的写回）
// ════════════════════════════════════════════════════════════════════════════

/**
 * 插件自己的服务名（**这里必须自己写一份**）。
 *
 * ★ 为什么不能从 index.js import 过来：index.js → state-route.js 是**单向依赖**
 *   （反过来 import 会成环，模块加载直接炸）。所以这里写一份，并用例会断言
 *   它与 index.js 的 `SERVICE_NAME` **逐字相同**（漂了就红）。
 */
export const GOAL_CONTRACT_SERVICE_NAME = 'goalContract';

/** 审批卡片的两个选择（**只有两个**；没有「就放过这一次」）。 */
export const APPROVAL_CHOICE_ALLOW = 'add-to-contract';
export const APPROVAL_CHOICE_DENY = 'not-allowed';
/** 面板写回用的操作名。 */
export const APPROVAL_DECISION_OP = 'approval-allow';

/**
 * ★★ 待答问题的答案写回：面板在「待答问题清单」点提交后发过来的那个 op。
 *
 * ★ 请求体：{ op, sessionId, callId, answers: [{ id, selected?, custom? }] }
 *   —— `callId` 是那次提问的调用 id（面板从投影的 pending 里拿），
 *   `answers[].id` 对回每一条原问题（跟 ask 里的问题 id 同一个）。
 */
export const GOAL_ASK_ANSWER_OP = 'goal-ask-answer';

/** 答案通道没接上（服务端没有那个回调）—— 不许静默成功。 */
export const ANSWER_CHANNEL_MISSING_ERROR = '答案通道没接上';

/**
 * 会话级「同步目标」开关的文件名（与账本、人话附注同在插件状态目录下）。
 *
 * ★ 为什么单独一个文件、而不是塞进账本：
 *   账本是 **append-only 的审计证据**（目标变更与进展），
 *   而「这个会话要不要同步到原生目标」是**界面状态**，不是目标本身 ——
 *   它不进账本、不占修订号、不出现在变更台账里。
 *
 * ★ 形状：`{ "<会话 id>": true | false, … }`
 *   —— 键是会话 id，值是**布尔**。没有这个键 = 这个会话**没有显式设置**
 *   → 回退全局默认值（`nativeGoal` 配置）。
 */
export const NATIVE_SYNC_FILE_NAME = 'native-sync.json';

/**
 * 会话开关的写入路由路径。
 *
 * ★ 为什么在 `/api/` 下面（真机实测的 403 根因）：
 *   桌面版的渲染进程跑在自定义协议 `dsh-app://app/` 下，
 *   而宿主的 webServer **只把 `/api/` 下的路径当作应用接口**（其余路径走静态资源，
 *   拿不到应用数据）。所以路由前缀必须是 `/api/…` —— 客户端再按官方插件的写法
 *   用**相对路径** `api/dsh-goal-contract/…` 去 fetch（无前导斜杠），
 *   解析出来正好是 `dsh-app://app/api/dsh-goal-contract/…`。
 *   ★ 老的 `/_dsh/…` 前缀**已经整条废弃**（客户端不再请求它），
 *     保留它只会多出一条谁也不走的死路由。
 */
export const NATIVE_SYNC_ROUTE_PATH = '/api/dsh-goal-contract/native-sync';

/**
 * 写入路由允许的**最大请求体**（字节）。
 *
 * ★ 为什么要上限：请求体完全不可信，不设上限就等于给了一个「往内存里灌
 *   任意大数据」的口子。超了直接 413（Payload Too Large），不解析。
 */
export const NATIVE_SYNC_MAX_BODY_BYTES = 8 * 1024;

/**
 * 二审配置写入路由的路径。
 *
 * ★ 为什么需要它（用户拍板的设计项①）：
 *   二审设置从页签最底部挪到了**顶部常驻卡片**，而且卡片里要**能改**
 *   模型名与轮数 —— 一张只读卡片满足不了「当场调参」。
 *   写路由与会话开关写路由**同一套口径**（POST + 同源判定 + 严查请求体）。
 */
export const CRITIC_CONFIG_ROUTE_PATH = '/api/dsh-goal-contract/critic-config';
/** 轮次控制配置的**写路由**（面板「设置」子页签保存时 POST 它）。 */
export const STUCK_CONFIG_ROUTE_PATH = '/api/dsh-goal-contract/stuck-config';
/**
 * 空转哨兵「节奏档位」的路由（2026-12-06 设置页那个下拉框）。
 *
 * ★ GET = 读当前选中哪一档（面板打开设置页时读一次）。
 * ★ 写 = 走 STUCK_CONFIG_ROUTE_PATH 那个 POST（面板点「保存」时**一起**写），
 *   免得为一个小开关多发一次请求。
 */
export const IDLE_RHYTHM_ROUTE_PATH = '/api/dsh-goal-contract/idle-rhythm';
/**
 * 首次引导「已看过」状态的路由（2026-12-07）。
 *
 * ★ GET  = 读当前状态（面板挂载时读一次；纯只读，**不带 sessionId** —— 这份状态是**机器级**的）。
 * ★ POST = 写「已经看过了」（`{ seen: true, seenAt: <毫秒> }` 落进插件自己的 stateDir）。
 * ★ 口径与二审配置那条写路由**完全一致**（POST + 同源判定）。
 */
export const ONBOARDING_ROUTE_PATH = '/api/dsh-goal-contract/onboarding';

/**
 * **模型清单**只读路由的路径（宿主侧）。
 *
 * ★ 为什么要它：二审模型不该**手填** —— 用户原话「二审模型你需要引用 DSH 的模型列表，
 *   而不是手填」。面板要能列「有哪些服务商 / 哪些模型 / 每个模型支持哪些思考强度」，
 *   数据源就是宿主 `ctx.llm` 服务（listProviders / listModels / resolveModelInfo）。
 *
 * ★ 这是**只读**路由：清单是宿主级配置（不是会话数据），所以**不带 sessionId**。
 */
export const MODEL_CATALOG_ROUTE_PATH = '/api/dsh-goal-contract/model-catalog';

/**
 * **欠账写回**路由的路径（面板勾掉一条 / 新增一条走这里）。
 *
 * ★ 为什么要单独一条而不是塞进 state 路由：
 *   state 路由是**只读**的（它只回契约与台账）；写回是**改服务端状态**，
 *   口径必须更严（POST + 同源判定 + 严查请求体）——
 *   与会话开关 / 二审配置那两条写路由**完全一致**。
 * ★ 同源判定用的是**同一份** isSameOriginRequest（含桌面桥剥掉来源头的兜底
 *   isTrustedLocalRequest）—— 一条都不放宽。
 */
export const DEBTS_ROUTE_PATH = '/api/dsh-goal-contract/debts';
/**
 * 「定位」路由：给某条欠账找当时的上下文（两阶段、确定性）。
 *
 * ★ 面板只发一个**只读**的 GET（不改账本）：服务端按欠账的分维度锚点检索
 *   本会话的事件索引 → 硬过滤 + 加权排序 → 返回候选（带命中维度与建议）。
 */
export const LOCATE_ROUTE_PATH = '/api/dsh-goal-contract/locate';

/**
 * **新检测器（sentinel）** 的状态读取 + 模式切换路由（t31）。
 *
 * ★ GET  = 读当前检测模式与运行读数（面板 / 排障用）。
 * ★ POST = 切检测模式（`{mode:'active'|'legacy'}`）。
 *   **只接受这两个值** —— 别的值一律 400（不许「悄悄换成别的档位」）。
 *
 * ★ 为什么单独一条路由而不是塞进 state 路由：
 *   state 路由是**只读**的（只回契约与台账）；切模式是**改服务端状态**
 *   （而且会改变「谁往会话里注入提醒」），口径必须更严：
 *   POST + 同源判定 + 严查请求体 —— 与会话开关 / 二审配置那几条写路由**完全一致**。
 *
 * ★ 模式写在哪：`<stateDir>/sentinel/config.json`（**新检测器自己的目录**）。
 *   **绝不写老账本目录**（施工总纲 §2 红线：老账本只有老插件写）。
 *   写完之后由 `setSentinelController` 注册进来的回调**热生效**
 *   （不重启宿主，也不 reload 插件）。
 */
export const SENTINEL_ROUTE_PATH = '/api/dsh-goal-contract/sentinel';

/**
 * **按类开关**的写回路由（v5 §5.5 / t19 审查 F5）。
 *
 * ★ GET  = 读当前这张开关表（面板「设置」页那排勾选框的数据源；
 *   面板载荷里已经有一份 `injectionToggles`，这里是**同源**的独立读口）。
 * ★ POST = 写回（`{toggles:{"<class>": false}}`）—— **只认开关表里的类名**。
 *
 * ★ 为什么单独一条路由而不是塞进 state 路由：
 *   state 路由是**只读**的；开关写回是**改服务端状态**，
 *   口径必须更严（POST + 同源判定 + 严查请求体）——
 *   与会话开关 / 二审配置 / 轮次控制配置那几条写路由**完全一致**。
 *
 * ★ 写在哪：`<stateDir>/injection-toggles.json`（**唯一真相**：`readInjectionTogglesFile`
 *   读的就是它 ⇒ 写完**立刻生效**，下一轮注入就按新开关走，不用重启宿主）。
 *
 * ★ **UI 还没做**（面板那一排勾选框归面板单 t37）：
 *   这条路由是**写回通道**（可用）；界面上看得见、点得动，是面板单的事。
 */
export const INJECTION_TOGGLES_ROUTE_PATH = '/api/dsh-goal-contract/injection-toggles';

/**
 * 新检测器的模式名（**唯一真相**：与 `src/detect-runtime.js` 的导出逐字相同）。
 *
 * ★ 为什么不在这里再写一份字符串字面量：
 *   模式名一旦两处各写一份，改一处就漂一处（本仓已经为「两份真相」付过代价）。
 *   `detect-runtime.js` 不 import `state-route.js` ⇒ 这里 import 它**不成环**。
 */
export const SENTINEL_MODE_ACTIVE = DETECT_MODE_ACTIVE;
export const SENTINEL_MODE_LEGACY = DETECT_MODE_LEGACY;
/** 检测模式允许的取值（**只**这两个）。 */
export const SENTINEL_MODES = Object.freeze([SENTINEL_MODE_ACTIVE, SENTINEL_MODE_LEGACY]);
/** 新检测器的状态子目录名（与运行层 `detect-runtime.js` 的常量逐字相同）。 */
export const SENTINEL_STATE_DIR_NAME = DETECT_STATE_DIR_NAME;
/** 新检测器的配置文件（写在 `<stateDir>/sentinel/config.json`，与老账本目录分开）。 */
export const SENTINEL_CONFIG_FILE_NAME = 'config.json';

/**
 * 新检测器所谓「控制器」的注册位（index.js 注册进来，路由调它）。
 *
 * ★ 为什么用**注册**而不是直接 import index.js：
 *   本文件 → index.js 是反向依赖（本仓的单向依赖：index.js → state-route.js），
 *   反向 import 会成环。用一次注册把回调递过去，比两文件互相 import 干净
 *   （与 `setLocksReader` 同一套做法）。
 *
 * @type {{getMode: Function|null, setMode: Function|null, readState: Function|null}}
 */
const sentinelController = { getMode: null, setMode: null, readState: null };

/**
 * 欠账写回请求体允许的**最大字节数**（与会话开关那条同一个上限）。
 */
export const DEBTS_MAX_BODY_BYTES = 8 * 1024;

/**
 * 清单读不到时的**统一口径**（降级形状：200 + 空清单 + error 码，**不抛**）。
 *
 * @returns {{ok: true, providers: never[], error: string}}
 */
export function emptyModelCatalogPayload() {
    return { ok: true, providers: [], error: 'llm-unavailable' };
}

/**
 * 把宿主 llm 服务读出来的清单**规整**成面板能直接用的形状。
 *
 * ★ 形状：`{ providers: [{ id, models: [{ id, name, efforts: [{id, name}], defaultEffort? }] }] }`
 *   —— 与宿主的成员模型清单同形（自己家的代码，照抄不发明）。
 * ★ 读不到 / 形状不对 → 一律降级成**空清单**（error=llm-unavailable），**不抛**。
 *
 * @param {any} catalog 宿主侧读出来的清单。
 * @returns {{ok: true, providers: Array<object>, error?: string}}
 */
export function buildModelCatalogPayload(catalog) {
    if (!catalog || typeof catalog !== 'object' || !Array.isArray(catalog.providers)) {
        return emptyModelCatalogPayload();
    }
    const providers = [];
    for (const provider of catalog.providers) {
        if (!provider || typeof provider !== 'object') continue;
        const providerId = typeof provider.id === 'string' ? provider.id.trim() : '';
        if (providerId === '') continue;
        const models = [];
        for (const model of Array.isArray(provider.models) ? provider.models : []) {
            if (!model || typeof model !== 'object') continue;
            const modelId = typeof model.id === 'string' ? model.id.trim() : '';
            if (modelId === '') continue;
            const efforts = [];
            for (const raw of Array.isArray(model.efforts) ? model.efforts : []) {
                const effortId = typeof raw === 'string'
                    ? raw.trim()
                    : (raw && typeof raw.id === 'string' ? raw.id.trim() : '');
                if (effortId === '') continue;
                const effortName = raw && typeof raw.name === 'string' && raw.name.trim() !== ''
                    ? raw.name.trim()
                    : effortId;
                efforts.push({ id: effortId, name: effortName });
            }
            const modelName = typeof model.name === 'string' && model.name.trim() !== ''
                ? model.name.trim()
                : modelId;
            const entry = { id: modelId, name: modelName, efforts };
            // ★ defaultEffort 只有宿主给了才带（没有 → 面板按「第一项」推断并标注）。
            if (typeof model.defaultEffort === 'string' && model.defaultEffort.trim() !== '') {
                entry.defaultEffort = model.defaultEffort.trim();
            }
            models.push(entry);
        }
        providers.push({ id: providerId, models });
    }
    return { ok: true, providers };
}

/** 二审模型名的最长长度（超了就是乱填，不认）。 */
export const CRITIC_MODEL_MAX_LENGTH = 120;

/** 二审轮数的下限 / 上限（同会话每 N 轮最多复核一次）。 */
export const CRITIC_ROUNDS_MIN = 1;
export const CRITIC_ROUNDS_MAX = 1000;

/** 二审「单次超时」（毫秒）的合法范围。
 *  ★ 上限与 `src/critic.js` 的 `CRITIC_TIMEOUT_MAX_MS` 是同一个值
 *    （状态路由是**独立模块**、不 import critic.js —— 只能各留一份）。
 *  ★ 上限 10 分钟：再大没有意义 —— 单次调用挂住那么久只会把整条会话卡死。 */
export const CRITIC_TIMEOUT_MIN_MS = 1;
export const CRITIC_TIMEOUT_MAX_MS = 600000;

/**
 * 解析二审配置写入路由的请求体（**完全不可信**，逐项严查）。
 *
 * ★ 现在认的字段（**白名单外的字段一律拒绝**）：
 *   `provider` / `model` / `reasoningEffort` / `fallback` / `rounds`
 *   —— `fallback` 本身也是 `{provider, model, reasoningEffort}` 三件套（可省略）。
 *   旧的 `{model, rounds}` 两字段请求体**照样能用**（向后兼容）。
 *
 * ★ `model` 只做**形状**校验（长度 + 控制字符）：它是给模型名用的普通字符串，
 *   **绝不**被拼进任何文件路径或命令。
 *
 * @param {string} raw 请求体原文。
 * @returns {{ok: true, value: object} | {ok: false, error: string, status: number}}
 */
export function parseCriticConfigRequestBody(raw) {
    const text = typeof raw === 'string' ? raw : '';
    if (text.length === 0) {
        return { ok: false, error: 'empty-body', status: 400 };
    }
    if (Buffer.byteLength(text, 'utf8') > NATIVE_SYNC_MAX_BODY_BYTES) {
        return { ok: false, error: 'body-too-large', status: 413 };
    }
    let parsed;
    try {
        parsed = JSON.parse(text);
    } catch {
        return { ok: false, error: 'invalid-json', status: 400 };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, error: 'not-an-object', status: 400 };
    }
    const keys = Object.keys(parsed);
    // ★ 白名单：多一个不认识的字段都拒绝（防止偷偷塞别的字段）。
    //   ★★ t23：`routeExtract`（面板「路由抽取模型」那一路）也在白名单里 ——
    //   它跟二审那组**互不影响**，落在**自己的字段**上。
    const allowed = ['enabled', 'provider', 'model', 'reasoningEffort', 'fallback', 'rounds', 'timeoutMs', 'routeExtract'];
    for (const key of keys) {
        if (!allowed.includes(key)) {
            return { ok: false, error: 'unexpected-fields', status: 400 };
        }
    }
    // ★★ t23：`routeExtract` **可以单独提交** —— 只改它不该被
    //   「必须带 model / rounds」拦下（那一组跟它没关系）。
    const hasRouteExtract = keys.includes('routeExtract');
    const criticBodyMissing = !keys.includes('model') || !keys.includes('rounds');
    // ★ 2026-11-07 二审「总开关」：只传 enabled 时**不要求** model / rounds
    //   （保存函数会沿用当前值）。否则在面板上点一下勾选框就被判 400。
    if (!keys.includes('enabled') && criticBodyMissing && !hasRouteExtract) {
        return { ok: false, error: 'missing-fields', status: 400 };
    }
    const optionalText = (value) => (typeof value === 'string' ? value.trim() : '');
    // ── 路由抽取那一路：形状校验（provider / model 都是**普通字符串**）────────
    //   ★ 只做形状校验（长度 + 控制字符）：它俩**绝不**被拼进任何文件路径或命令。
    let routeExtract = null;
    if (hasRouteExtract) {
        const rawRoute = parsed.routeExtract;
        if (!rawRoute || typeof rawRoute !== 'object' || Array.isArray(rawRoute)) {
            return { ok: false, error: 'invalid-route-extract', status: 400 };
        }
        for (const key of Object.keys(rawRoute)) {
            // ★★ 2026-11-26：抽取模型那一路**也要思考强度**（面板第四个下拉）。
            if (!['provider', 'model', 'reasoningEffort'].includes(key)) {
                return { ok: false, error: 'invalid-route-extract', status: 400 };
            }
        }
        const routeProvider = optionalText(rawRoute.provider);
        const routeModel = optionalText(rawRoute.model);
        if (routeProvider.length > CRITIC_MODEL_MAX_LENGTH || routeModel.length > CRITIC_MODEL_MAX_LENGTH) {
            return { ok: false, error: 'invalid-route-extract', status: 400 };
        }
        if (/[\u0000-\u001f\u007f]/.test(routeProvider) || /[\u0000-\u001f\u007f]/.test(routeModel)) {
            return { ok: false, error: 'invalid-route-extract', status: 400 };
        }
        routeExtract = { provider: routeProvider, model: routeModel };
        // ★★ 2026-11-26：强度 —— **只有客户端真的传了这个键**才带出去
        //   （老请求体没有这个键 → 形状一个字不变，老断言的 deepEqual 照样过）。
        if (rawRoute.reasoningEffort !== undefined) {
            const routeEffort = optionalText(rawRoute.reasoningEffort);
            if (routeEffort.length > CRITIC_MODEL_MAX_LENGTH) {
                return { ok: false, error: 'invalid-route-extract', status: 400 };
            }
            routeExtract.reasoningEffort = routeEffort;
        }
    }
    // ★★ t23：只带 `routeExtract`（没带二审那组）→ 二审那组**原样沿用当前值**
    //   （服务端 updateCriticConfig 的口径：不传就不改）。
    if (!keys.includes('model') && !keys.includes('rounds')) {
        return { ok: true, value: { routeExtract } };
    }
    // ★ 2026-11-07：面板上的「启用二审」勾选框只传 `{enabled}`。
    //   这一支**短路**掉 model / rounds 的必填校验（保存函数会沿用当前值），
    //   否则点一下勾选框就被判 400 —— 真机上实测就是这个现象。
    if (keys.includes('enabled') && !keys.includes('model') && !keys.includes('rounds')) {
        if (typeof parsed.enabled !== 'boolean') {
            return { ok: false, error: 'invalid-enabled', status: 400 };
        }
        return {
            ok: true,
            value: {
                enabled: parsed.enabled,
                ...(routeExtract === null ? {} : { routeExtract }),
            },
        };
    }
    const provider = optionalText(parsed.provider);
    const model = parsed.model;
    if (typeof model !== 'string') {
        return { ok: false, error: 'invalid-model', status: 400 };
    }
    const trimmed = model.trim();
    if (trimmed === '' || trimmed.length > CRITIC_MODEL_MAX_LENGTH) {
        return { ok: false, error: 'invalid-model', status: 400 };
    }
    if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
        return { ok: false, error: 'invalid-model', status: 400 };
    }
    const reasoningEffort = optionalText(parsed.reasoningEffort);
    if (reasoningEffort.length > CRITIC_MODEL_MAX_LENGTH) {
        return { ok: false, error: 'invalid-reasoning-effort', status: 400 };
    }
    const rounds = parsed.rounds;
    if (typeof rounds !== 'number' || !Number.isFinite(rounds)) {
        return { ok: false, error: 'invalid-rounds', status: 400 };
    }
    const whole = Math.floor(rounds);
    if (whole !== rounds || whole < CRITIC_ROUNDS_MIN || whole > CRITIC_ROUNDS_MAX) {
        return { ok: false, error: 'invalid-rounds', status: 400 };
    }
    // ★ 二审的**单次超时**（毫秒）—— 面板上那个「超时」输入框（2026-12-04 加）。
    //   ★ **可选**：不带这个键 = 沿用现值；带了但不是正数 / 超过上限 ⇒ 400 拒收
    //     （不许悄悄存一个怪值 —— 那会让二审等一个离谱的时间）。
    let timeoutMs = null;
    if (parsed.timeoutMs !== undefined) {
        const rawTimeout = parsed.timeoutMs;
        if (typeof rawTimeout !== 'number' || !Number.isFinite(rawTimeout)
            || rawTimeout < CRITIC_TIMEOUT_MIN_MS || rawTimeout > CRITIC_TIMEOUT_MAX_MS) {
            return { ok: false, error: 'invalid-timeout', status: 400 };
        }
        timeoutMs = Math.floor(rawTimeout);
    }
    // ★ 兜底路线：三件套，可省略（省略 = 不单独配兜底）。
    let fallback = null;
    if (parsed.fallback !== undefined && parsed.fallback !== null) {
        const rawFallback = parsed.fallback;
        if (typeof rawFallback !== 'object' || Array.isArray(rawFallback)) {
            return { ok: false, error: 'invalid-fallback', status: 400 };
        }
        for (const key of Object.keys(rawFallback)) {
            if (!['provider', 'model', 'reasoningEffort'].includes(key)) {
                return { ok: false, error: 'invalid-fallback', status: 400 };
            }
        }
        fallback = {
            provider: optionalText(rawFallback.provider),
            model: optionalText(rawFallback.model),
            reasoningEffort: optionalText(rawFallback.reasoningEffort),
        };
    }
    return {
        ok: true,
        value: {
            provider,
            model: trimmed,
            reasoningEffort,
            fallback,
            rounds: whole,
            // ★ 二审的单次超时（毫秒）：**「带了才带出去」**（没带 = 沿用现值）。
            ...(timeoutMs === null ? {} : { timeoutMs }),
            // ★ 完整保存时也把开关带上（面板可能一次改完所有字段）。
            ...(typeof parsed.enabled === 'boolean' ? { enabled: parsed.enabled } : {}),
            // ★★ t23：路由抽取那一路**单独**一个字段（不覆盖二审那组）。
            ...(routeExtract === null ? {} : { routeExtract }),
        },
    };
}

/**
 * 会话开关文件的完整路径（`<stateDir>/native-sync.json`）。
 *
 * @param {string} [stateDir] 插件状态目录。
 * @returns {string} 空目录 → 空串（= 没有地方放）。
 */
export function nativeSyncPath(stateDir) {
    const dir = typeof stateDir === 'string' ? stateDir.trim() : '';
    if (dir === '') return '';
       return path.join(dir, NATIVE_SYNC_FILE_NAME);
}

/**
 * 读会话开关文件（**容错**：任何读不到 / 解析不了的情况都只降级，绝不抛）。
 *
 * 降级口径（全都只降级，**一条都不报错**）：
 *   - 文件不存在 → 没有显式设置（回退全局默认，正常起步，不吵）；
 *   - 读失败 / JSON 坏了 / 顶层不是对象 → 没有显式设置 + 一行 warn；
 *   - 某个值不是布尔 → **只跳过这一条**（别的照常）+ 一行 warn（不许静默）。
 *
 * @param {string} file 开关文件路径（空串 → 直接返回空表）。
 * @param {{logger?: any}} [options]
 * @returns {Record<string, boolean>} 会话 id → 布尔（只含布尔值）。
 */
export function readNativeSyncStore(file, { logger = console } = {}) {
    const target = typeof file === 'string' ? file.trim() : '';
    if (target === '') return {};
    let text = '';
    try {
        text = fs.readFileSync(target, 'utf8');
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空对象（降级）
        if (error?.code !== 'ENOENT') {
            logger?.warn?.(
                `[dsh-goal-contract] 会话同步开关读不出来（按没有显式设置处理）: ${target} — ${error?.message ?? error}`,
            );
        }
        return {};
    }
    let parsed;
    try {
        parsed = JSON.parse(text);
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空对象（降级）
        logger?.warn?.(
            `[dsh-goal-contract] 会话同步开关 JSON 解析失败（按没有显式设置处理）: ${target} — ${error?.message ?? error}`,
        );
        return {};
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        logger?.warn?.(`[dsh-goal-contract] 会话同步开关格式不对（按没有显式设置处理）: ${target}`);
        return {};
    }
    const out = {};
    let skipped = 0;
    const entries = [];
    for (const [key, value] of Object.entries(parsed)) {
        // ★ 键来自文件（可能被手改）→ 原型链上的键一律挡掉，
        //   其余用 Object.fromEntries 建表（自有属性，不触发 setter）。
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
            skipped += 1;
            continue;
        }
        if (typeof value !== 'boolean') {
            skipped += 1;
            continue;
        }
        entries.push([key, value]);
    }
    Object.assign(out, Object.fromEntries(entries));
    if (skipped > 0) {
        logger?.warn?.(
            `[dsh-goal-contract] 会话同步开关里有 ${skipped} 条值不是布尔（已跳过这 ${skipped} 条，其余照常）: ${target}`,
        );
    }
    return out;
}

/**
 * 写会话开关文件（**原子写**：先写临时文件再改名 —— 免得写到一半掉电留下半个 JSON）。
 *
 * @param {string} file 开关文件路径（空串 → 写不了，返回 false）。
 * @param {Record<string, boolean>} store 会话 id → 布尔。
 * @param {{logger?: any}} [options]
 * @returns {boolean} 是否写成功。
 */
export function writeNativeSyncStore(file, store, { logger = console } = {}) {
    const target = typeof file === 'string' ? file.trim() : '';
    if (target === '') return false;
    // ★ 键来自**不可信的请求体**（会话 id 由客户端给）→ 用 Object.fromEntries 建表：
    //   它创建的是**自有属性**，不会触发 setter，也就不会污染原型。
    //   原型链上的键（__proto__ / constructor / prototype）显式挡掉。
    const entries = [];
    if (store && typeof store === 'object' && !Array.isArray(store)) {
        for (const [key, value] of Object.entries(store)) {
            if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
            if (typeof value === 'boolean') entries.push([key, value]);
        }
    }
    const payload = Object.fromEntries(entries);
    try {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        const tmp = `${target}.tmp`;
        fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
        fs.renameSync(tmp, target);
        return true;
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
        logger?.warn?.(
            `[dsh-goal-contract] 会话同步开关写不进去（按没写成功处理）: ${target} — ${error?.message ?? error}`,
        );
        return false;
    }
}

/**
 * 造一个会话开关存储（**读 + 写 + 串行化**）。
 *
 * ★ 优先级口径（面板与同步引擎都用它）：
 *   - 这个会话**有**显式设置 → 用它（`source: 'session'`）；
 *   - 这个会话**没有**显式设置 → 回退全局默认（`source: 'default'`）。
 *
 * ★ 写是**串行**的：同一会话快速连点两次时，写入排队执行，
 *   最终状态以**最后一次**为准（幂等：写同一个值两次结果一样）。
 *
 * @param {{stateDir?: string, logger?: any, defaultEnabled?: boolean, available?: boolean|(() => boolean)}} deps
 *   `available`：原生 goals 服务「现在能不能用」——**布尔，或返回布尔的函数**。
 *   ★ 给函数时**每次读都重新求值**：服务可能晚于本插件挂载才注册
 *     （真机实测缺陷 D）——挂载那一刻算一次就定死，会让按钮永远「无法同步」。
 * @returns {{
 *   isAvailable: () => boolean,
 *   available: boolean,
 *   defaultEnabled: boolean,
 *   get: (sessionId: string) => {enabled: boolean, source: 'session'|'default'},
 *   set: (sessionId: string, enabled: boolean) => Promise<{enabled: boolean, source: 'session'|'default'}>,
 *   snapshot: () => Record<string, boolean>,
 * }}
 */
export function createNativeSyncStore({
    stateDir = '',
    logger = console,
    defaultEnabled = false,
    available = true,
} = {}) {
    const file = nativeSyncPath(stateDir);
    /** 内存里的表（启动时从文件读一次；写成功才更新）。 */
    let table = readNativeSyncStore(file, { logger });
    /** 写队列：保证同一时刻只有一个写在进行（连点两次 → 排队 → 最后一次为准）。 */
    let queue = Promise.resolve();

    /**
     * 「原生目标服务现在能不能用」—— **每次调用时实时求值**。
     *
     * ★ 为什么不能是「挂载时算一次就定死」（真机实测缺陷 D）：
     *   插件 `apply` 那一刻 goals 服务**还没注册** → 那时算出来的
     *   `available` 永远是 false → 面板按钮永远显示「无法同步」→
     *   整个原生目标同步功能等于不可用（而宿主服务其实好好地在那儿）。
     *   所以这里保留的是「**怎么算**」（函数），每次真要用的时候再算一次。
     *   `ctx.reflect.get` 是同步廉价调用，每次请求算一次不费什么。
     *
     * @returns {boolean}
     */
    const isAvailable = () => {
        try {
            if (typeof available === 'function') return available() === true;
            return available === true;
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
            logger?.warn?.(
                `[dsh-goal-contract] 原生目标可用性判定失败（按不可用处理）: ${error?.message ?? error}`,
            );
            return false;
        }
    };

    /**
     * 读一个会话的开关状态。
     *
     * @param {string} sessionId 会话 id。
     * @returns {{enabled: boolean, source: 'session'|'default'}}
     */
    const get = (sessionId) => {
        const key = typeof sessionId === 'string' ? sessionId.trim() : '';
        if (key !== '' && Object.prototype.hasOwnProperty.call(table, key)) {
            return { enabled: table[key] === true, source: 'session' };
        }
        return { enabled: defaultEnabled === true, source: 'default' };
    };

    /**
     * 写一个会话的开关状态（**串行**；返回写完之后的状态）。
     *
     * @param {string} sessionId 会话 id。
     * @param {boolean} enabled 目标状态。
     * @returns {Promise<{enabled: boolean, source: 'session'|'default'}>}
     */
    const set = (sessionId, enabled) => {
        const key = typeof sessionId === 'string' ? sessionId.trim() : '';
        const value = enabled === true;
        queue = queue.then(() => {
            if (key === '') return;
            const next = { ...table, [key]: value };
            if (writeNativeSyncStore(file, next, { logger })) {
                table = next;
            }
        }).catch((error) => {
            logger?.warn?.(
                `[dsh-goal-contract] 会话同步开关写入队列出错（按没写成功处理）: ${error?.message ?? error}`,
            );
        });
        return queue.then(() => get(key));
    };

    return {
        /**
         * 实时判定：原生目标服务**现在**能不能用（每次读都重新算）。
         * @returns {boolean}
         */
        isAvailable,
        /**
         * 兼容老用法的读法：`store.available` 读到的就是**当下**的判定值。
         *
         * ★ 用 **getter** 而不是普通字段：普通字段会把值**定格在挂载那一刻** ——
         *   那正是真机踩过的坑（服务后来才注册 → available 永久 false）。
         *
         * @returns {boolean}
         */
        get available() {
            return isAvailable();
        },
        defaultEnabled: defaultEnabled === true,
        get,
        set,
        snapshot: () => ({ ...table }),
    };
}

/**
 * 取「原生目标服务现在能不能用」（**实时**；读不到就当不可用）。
 *
 * ★ 优先用 store 的 `isAvailable()`（动态判定）；老式 store（只有静态
 *   `available` 字段）就退回读那个字段 —— 两种都认，不破坏既有用法。
 *
 * @param {any} syncStore 会话开关存储。
 * @param {any} [logger]
 * @returns {boolean}
 */
export function readSyncAvailability(syncStore, logger = console) {
    if (!syncStore) return false;
    try {
        if (typeof syncStore.isAvailable === 'function') return syncStore.isAvailable() === true;
        return syncStore.available !== false;
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
        logger?.warn?.(
            `[dsh-goal-contract] 原生目标可用性读取失败（按不可用处理）: ${error?.message ?? error}`,
        );
        return false;
    }
}

/**
 * 判定「这个来源是不是桌面版 DSH 自己的渲染进程」（**纯函数**，可单测）。
 *
 * ★ 为什么需要它（真机实测的 403）：
 *   桌面版的渲染进程跑在自定义协议 `dsh-app://app/` 下。宿主把 `dsh-app://app/…`
 *   转发成 `http://127.0.0.1:PORT/…` 时，会**删掉 origin 头**（只留 referer）。
 *   于是写路由收到的请求长这样：host=`127.0.0.1:PORT`、referer=`dsh-app://app/…`
 *   —— referer 的 host 是 `app`，跟 host 头对不上 → 被同源校验判成跨源 → 403。
 *   不认这个来源的话，桌面版里「同步目标」按钮**永远写不进去**。
 *
 * ★ 为什么只认 `dsh-app://app`（判定口径，别放宽）：
 *   - 协议必须是 `dsh-app:` —— 这是 Electron 侧注册的自定义协议，
 *     **只有 DSH 自己的渲染进程能产生**这种来源；
 *   - host 必须是 `app` —— `dsh-app://evil` 这类一律**不认**（拒绝）；
 *   - 端口也算在内：只认**完全等于** `app` 的 host，带端口的（`dsh-app://app:123`）不认。
 *
 * ★ 残余风险（如实说，不吹成「绝对安全」）：
 *   本机上**任意进程**若自己伪造这个 header 来调这条路由，仍然能调通 ——
 *   但这跟「本机进程本来就能读本机文件」是**同一威胁等级**，不构成新的越权面。
 *   真正挡在外面的攻击面（别的网站跨源发请求、别的进程发普通 HTTP）仍然被挡住。
 *
 * @param {any} value Origin / Referer 头的原始值（任意类型都安全）。
 * @returns {boolean} 是桌面渲染进程来源 → true。
 */
export function isTrustedDshAppSource(value) {
    const text = typeof value === 'string' ? value.trim() : '';
    if (text === '') return false;
    let parsed;
    try {
        parsed = new URL(text);
    } catch {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
        return false;
    }
    return parsed.protocol === 'dsh-app:' && parsed.host === 'app';
}

/**
 * 判定 Host 头是不是**本机回环地址**（纯函数，可单测）。
 *
 * ★ 判定口径（只认这三种，别放宽）：
 *   - `127.0.0.1`（IPv4 回环）
 *   - `localhost`（本机名）
 *   - `[::1]`（IPv6 回环；WHATWG URL 的 hostname 对 IPv6 保留方括号）
 *   端口随便带（`127.0.0.1:55794` / `localhost:55794` / `[::1]:55794` 都认）。
 *   ★ `0.0.0.0` / 局域网 IP / 机器名**都不认** —— 那不是回环。
 *   ★ Host 头**缺失**一律不认（不许因为缺头就放行）。
 *
 * @param {any} host Host 头的原始值（任意类型都安全）。
 * @returns {boolean} 是回环地址 → true。
 */
export function isLoopbackHost(host) {
    const text = typeof host === 'string' ? host.trim() : '';
    if (text === '') return false;
    let hostname = '';
    try {
        // ★ 用 URL 解析而不是自己切端口：IPv6 的方括号、缺端口、非法值都能正确处理
        //   （自己切端口切错就会把 `127.0.0.1.evil.com` 之类的当成回环）。
        hostname = new URL(`http://${text}`).hostname.toLowerCase();
    } catch {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
        return false;
    }
    return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]';
}

/**
 * 取请求的**路径**（去掉查询串；完整 URL 也认）。
 *
 * @param {any} req 宿主给的请求对象。
 * @returns {string} 路径（取不到 → 空串）。
 */
function requestPathOf(req) {
    const raw = typeof req?.url === 'string' ? req.url.trim() : '';
    if (raw === '') {
        const fallback = typeof req?.path === 'string' ? req.path.trim() : '';
        return fallback;
    }
    // 有些服务器给的是**完整 URL**（代理转发时可能这样）→ 取它的 pathname。
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
        try {
            return new URL(raw).pathname;
        } catch {
     // degrade: 读不到 ⇒ 这一格退成空串（降级）
            return '';
        }
    }
    const cut = raw.search(/[?#]/);
    return cut === -1 ? raw : raw.slice(0, cut);
}

/**
 * 原生目标同步结果的**机器码**（写路由响应里的 `syncStatus`）。
 *
 * ★ 为什么要机器码 + 人话两套：
 *   面板按机器码决定**状态**（成功 / 跳过 / 降级），
 *   人话（`syncMessage`）是**给人看的**那句原因 —— 「还没声明目标，无法同步」。
 *   两者一起回，面板不许自己猜「到底成没成」。
 */
export const NATIVE_SYNC_STATUSES = Object.freeze([
    'created',
    'edited',
    'edited-resumed',
    'skipped',
    'degraded',
    'disabled',
]);

/** 同步结果的**人话**（各状态的大类说明）。 */
export const NATIVE_SYNC_MESSAGES = Object.freeze({
    created: '已同步到原生目标',
    edited: '已同步到原生目标（目标文本已更新）',
    'edited-resumed': '已同步到原生目标（目标文本已更新并恢复驱动）',
    skipped: '未同步到原生目标',
    degraded: '原生目标联动降级',
    disabled: '已关闭同步（不删除、不暂停已有原生目标）',
});

/**
 * 跳过 / 降级的**具体原因** → 人话。
 *
 * ★ 这里是「如实说原因」的唯一口径：面板不许自己编理由，
 *   服务端把真实原因翻成一句大白话一起回。
 */
export const NATIVE_SYNC_REASON_MESSAGES = Object.freeze({
    'no-contract': '还没声明目标，无法同步',
    'empty-objective': '目标内容是空的，无法同步',
    'not-root-agent': '子代理会话不建原生目标',
    'same-objective': '原生目标已经是这个目标了',
    'disabled': '同步开关已关闭',
    'switch-off': '已关闭同步（不删除、不暂停已有原生目标）',
    'sync-unavailable': '原生目标同步通道不可用',
    'no-native-goal': '原生目标不存在',
    'native-goal-complete': '原生目标已完成，已重新建一个',
    'native-goal-stopped': '原生目标已暂停或阻塞，已更新并恢复',
    'objective-changed': '目标文本变了，已更新原生目标',
});

/** 人话里带上的原始原因最长多少字（防把超长错误文本塞进按钮）。 */
const NATIVE_SYNC_REASON_MAX_LENGTH = 120;

/**
 * 把一次同步结果说成一句人话（**纯函数**，可单测）。
 *
 * ★ 口径：
 *   - `skipped` → 说**具体**原因（「还没声明目标，无法同步」），不许只说「没同步」；
 *   - `degraded` → 「原生目标联动降级：<原因>」；
 *   - 认不出的状态 → 当成降级（**不许**默默当成成功）。
 *
 * @param {string} status 机器码（created / edited / edited-resumed / skipped / degraded …）。
 * @param {string} reason 具体原因（机器码或原始错误文本）。
 * @returns {{status: string, reason: string, message: string}}
 */
export function describeNativeSyncOutcome(status, reason) {
    let code = typeof status === 'string' ? status.trim() : '';
    const why = typeof reason === 'string' ? reason.trim().slice(0, NATIVE_SYNC_REASON_MAX_LENGTH) : '';
    if (!NATIVE_SYNC_STATUSES.includes(code)) {
        // 认不出的状态 → 按降级处理（不许默默当成「已同步」）。
        code = 'degraded';
    }
    const base = NATIVE_SYNC_MESSAGES[code] ?? NATIVE_SYNC_MESSAGES.skipped;
    const known = NATIVE_SYNC_REASON_MESSAGES[why] ?? '';
    let message = base;
    if (code === 'skipped') {
        message = known !== '' ? known : (why !== '' ? `${base}（${why}）` : base);
    } else if (code === 'degraded') {
        const detail = known !== '' ? known : why;
        message = detail !== '' ? `${base}：${detail}` : base;
    }
    return { status: code, reason: why, message };
}

/**
 * 判定「这是不是一次本机可信调用」（**纯函数**，可单测）。
 *
 * ★ 为什么需要它（真机实测的 403）：
 *   桌面版的桥把请求转给宿主时，**origin 与 referer 会被一起剥掉** ——
 *   写路由收到的请求长这样：host=`127.0.0.1:55794`、两个来源头**都没有**。
 *   以前的口径是「两个头都缺失 → 拒绝」，于是桌面版点「同步目标」**永远 403**
 *   （按钮变成「⚠ 无法同步」）。
 *
 * ★ 判定口径（两个条件**都要**成立）：
 *   ① **Host 头是本机回环地址**（127.0.0.1 / localhost / [::1]，端口随便）；
 *   ② **路径在本插件自己的前缀下**（`/api/dsh-goal-contract`）。
 *
 * ★ 为什么这不等于「谁都能写」（残余风险如实说，不吹成「绝对安全」）：
 *   回环地址**只有本机能连上**（外网根本到不了），路径又限定在本插件自己的
 *   接口下 —— 能同时满足这两条的，只可能是**本机上的进程**。而本机进程本来
 *   就能直接读本机的账本文件（那是**同一威胁等级**，不构成新的越权面）。
 *   真正挡在外面的攻击面（别的网站跨源发请求）**仍然被挡住**：浏览器发起的
 *   跨源请求**一定带 Origin**（POST 更是必带），带来源头的请求走的是
 *   「同源判定」那条路，**不会**落到这条本机兜底上。
 *
 * ★ Host 头**缺失**时一律不认（不许因为缺头就放行）。
 *
 * @param {any} req 宿主给的请求对象。
 * @returns {boolean} 是本机可信调用 → true。
 */
export function isTrustedLocalRequest(req) {
    const headers = req?.headers ?? {};
    const host = String(headers.host ?? '').trim();
    if (host === '') return false;
    if (!isLoopbackHost(host)) return false;
    const path = requestPathOf(req);
    if (path === '') return false;
    return path === STATE_ROUTE_PREFIX || path.startsWith(`${STATE_ROUTE_PREFIX}/`);
}

/**
 * 同源校验（**缺失不放行**，只认三种可信来源）。
 *
 * ★ 为什么这么严：这条路由能**改服务端状态**（会话开关 / 二审配置），
 *   跨源的表单/脚本能提交就等于「别人的网页能替你开同步」。
 *   浏览器的同源策略本来就会带上 Origin，但**缺失时要当可疑处理**。
 *
 * ★ 三种可信来源：
 *   ① **同源**（origin / referer 的 host 与 Host 头一致）—— 托管模式的浏览器。
 *   ② **桌面渲染进程来源**（`dsh-app://app`）—— 只有 DSH 自己的渲染进程能产生；
 *      判定细节与残余风险见 `isTrustedDshAppSource` 的注释。
 *   ③ **本机可信调用**（两个来源头**都缺失**，且 Host 是回环地址 + 路径在
 *      `/api/dsh-goal-contract` 下）—— 桌面版的桥把来源头**全剥掉**时走这条；
 *      判定细节见 `isTrustedLocalRequest` 的注释。
 *   ★ **带外部来源头的一律拒绝**：③ 只兜「两个头都没有」的情况，
 *     别的网站发来的跨源请求（必带 Origin）仍然被挡住。
 *
 * @param {any} req 宿主给的请求对象。
 * @returns {boolean} 同源 / 受信任来源 → true；其余 → false。
 */
export function isSameOriginRequest(req) {
    const headers = req?.headers ?? {};
    const host = String(headers.host ?? '').trim();
    if (host === '') return false;
    const origin = String(headers.origin ?? '').trim();
    const referer = String(headers.referer ?? '').trim();
    const seen = [origin, referer].filter((value) => value !== '');
    // ★ 两个头都没有 → 没有可验证的来源 → 只能问「是不是本机可信调用」。
    //   桌面版的桥会把 origin 与 referer **都剥掉**（真机实测的 403 根因）；
    //   本机回环 + 我们自己的路径 → 放行，其余仍然拒绝。
    if (seen.length === 0) return isTrustedLocalRequest(req);
    let allSameOrigin = true;
    for (const value of seen) {
        let parsed;
        try {
            parsed = new URL(value);
        } catch {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
            return false;
        }
        if (parsed.host !== host) {
            allSameOrigin = false;
            break;
        }
    }
    // ★ 原行为：一个都没跨源 → 同源放行（托管模式的浏览器走的就是这条）。
    if (allSameOrigin) return true;
    // ★ 不是同源 → 再看是不是桌面渲染进程自己发的（只有它能产生 dsh-app://app）。
    //   ★ 外部来源（别的网站）到这里一律拒绝 —— 本机兜底只管「两个头都缺失」。
    return isTrustedDshAppSource(origin) || isTrustedDshAppSource(referer);
}

/**
 * 解析写入路由的请求体（**完全不可信**，逐项严查）。
 *
 * ★ 只接受：JSON **对象** 且**恰好**含 `{ sessionId: 非空字符串, enabled: 布尔 }`。
 *   多余字段、类型不符、非法 JSON、超大体积 → 一律 4xx。
 * ★ sessionId **只做格式校验**（不查「这个会话存不存在」）：
 *   拿不到 agent 服务时没法查，而为一个查不出来的理由拒绝合法请求是错的。
 *   它**绝不会**被拼进任何文件路径（只是 JSON 的一个键）。
 *
 * @param {string} raw 请求体原文。
 * @returns {{ok: true, value: {sessionId: string, enabled: boolean}} | {ok: false, error: string, status: number}}
 */
export function parseNativeSyncRequestBody(raw) {
    const text = typeof raw === 'string' ? raw : '';
    if (text.length === 0) {
        return { ok: false, error: 'empty-body', status: 400 };
    }
    if (Buffer.byteLength(text, 'utf8') > NATIVE_SYNC_MAX_BODY_BYTES) {
        return { ok: false, error: 'body-too-large', status: 413 };
    }
    let parsed;
    try {
        parsed = JSON.parse(text);
    } catch {
        return { ok: false, error: 'invalid-json', status: 400 };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, error: 'not-an-object', status: 400 };
    }
    const keys = Object.keys(parsed);
    // ★ 恰好两个字段：多一个都拒绝（防止偷偷塞别的字段）。
    if (keys.length !== 2 || !keys.includes('sessionId') || !keys.includes('enabled')) {
        return { ok: false, error: 'unexpected-fields', status: 400 };
    }
    const sessionId = parsed.sessionId;
    if (typeof sessionId !== 'string' || sessionId.trim() === '') {
        return { ok: false, error: 'invalid-session-id', status: 400 };
    }
    if (sessionId.length > 200 || /[\u0000-\u001f\u007f]/.test(sessionId)) {
        return { ok: false, error: 'invalid-session-id', status: 400 };
    }
    if (typeof parsed.enabled !== 'boolean') {
        return { ok: false, error: 'invalid-enabled', status: 400 };
    }
    return { ok: true, value: { sessionId: sessionId.trim(), enabled: parsed.enabled } };
}

/**
 * 读请求体（**容错 + 有上限**）。
 *
 * ★ 宿主的请求对象可能是：已经带了 `body` 的字符串 / Buffer，或者一个流。
 *   三种都要认；读不出来就当空体（调用方按 400 处理）。
 * ★ 超过上限就**立刻停读**（不再累积）—— 不给「超大请求体」留内存的口子。
 *
 * @param {any} req 宿主给的请求对象。
 * @returns {Promise<string>} 请求体原文（读不到 → 空串）。
 */
export async function readRequestBody(req) {
    const direct = req?.body;
    if (typeof direct === 'string') return direct;
    if (direct && typeof direct !== 'string') {
        if (typeof Buffer !== 'undefined' && Buffer.isBuffer(direct)) return direct.toString('utf8');
        if (typeof Uint8Array !== 'undefined' && direct instanceof Uint8Array) {
            return Buffer.from(direct).toString('utf8');
        }
    }
    if (typeof req?.on !== 'function') return '';
    return new Promise((resolve) => {
        let text = '';
        let over = false;
        const finish = () => {
            try { req.removeListener?.('data', onData); } catch {/* degrade: 读不到 ⇒ 这一格按兜底值继续（降级） */ }
            try { req.removeListener?.('end', onEnd); } catch {/* degrade: 读不到 ⇒ 这一格按兜底值继续（降级） */ }
            try { req.removeListener?.('error', onEnd); } catch {/* degrade: 读不到 ⇒ 这一格按兜底值继续（降级） */ }
            resolve(text);
        };
        const onData = (chunk) => {
            if (over) return;
            text += typeof chunk === 'string' ? chunk : String(chunk ?? '');
            if (Buffer.byteLength(text, 'utf8') > NATIVE_SYNC_MAX_BODY_BYTES) {
                over = true;
                finish();
            }
        };
        const onEnd = () => finish();
        req.on('data', onData);
        req.on('end', onEnd);
        req.on('error', onEnd);
    });
}

/**
 * 路由前缀（webServer 注册用）。
 *
 * ★ 必须是 `/api/` 开头（真机实测的 403 根因）：
 *   桌面版渲染进程的页面协议是 `dsh-app://app/`，宿主的 webServer 只把
 *   `/api/` 下的路径当作应用接口；`/_dsh/…` 那种自定义前缀取不到数据。
 *   客户端按官方插件的写法用**相对路径** `api/dsh-goal-contract/…`（无前导斜杠）
 *   去 fetch，解析出来正好是 `dsh-app://app/api/dsh-goal-contract/…`。
 */
/**
 * ★★ t52：写锁状态（面板要显示「谁持有哪把锁 / 谁在排队」）。
 *
 * ★ 局限如实说：只有 write / edit 这类带 file_path 的工具会被拦；
 *   在 bash / pwsh 里跑脚本改文件绕得过锁（没有物理强制层）。
 */
export const LOCKS_ROUTE_PATH = '/api/dsh-goal-contract/locks';

/**
 * ★★ t52：锁状态路由的 payload（纯函数，方便用例直接断言）。
 *
 * @param {any} store 锁仓（`createLockStore()` 的产物）。
 * @param {(store: any) => {holds: object[], pending: object[], shellBypassNote: string}} readStatus 读状态（tools.js 的 lockStatus）。
 * @returns {{ok: boolean, holds: object[], pending: object[], shellBypassNote: string}} 面板数据。
 */
export function buildLocksPayload(store, readStatus) {
    if (typeof readStatus !== 'function') {
        // ★★ t54：没注册读取器时也**必须给全字段**（面板读 `.activeHolds` 不许拿到 undefined）。
        return {
            ok: true, activeHolds: [], waiting: [], holds: [], pending: [],
            sweepCount: 0, sweepReleased: 0, shellBypassNote: '',
        };
    }
    const status = readStatus(store) ?? {};
    const holds = Array.isArray(status.holds) ? status.holds : [];
    const pending = Array.isArray(status.pending) ? status.pending : [];
    return {
        ok: true,
        // ★★ t53：面板/路由统一用这两个名字（`activeHolds` / `waiting`），
        //   旧名字保留是为了 t52 已写好的字段不丢。
        activeHolds: holds,
        waiting: pending,
        holds,
        pending,
        // ★★ t54：把安全阀的运行读数一起透出去（面板能看、用例能断言它不是死代码）。
        sweepCount: Number.isFinite(Number(status.sweepCount)) ? Number(status.sweepCount) : 0,
        sweepReleased: Number.isFinite(Number(status.sweepReleased)) ? Number(status.sweepReleased) : 0,
        shellBypassNote: typeof status.shellBypassNote === 'string' ? status.shellBypassNote : '',
    };
}

/**
 * ★★ t54：谁把「锁状态读取器」装进来（`index.js` 在 apply 时调一次）。
 *
 * ★ 为什么要这么绕：路由分发链在**本文件**，而锁仓活在 `index.js` 里（进程内）；
 *   用一次注册把读取器递进来，比让两个文件互相 import 干净。
 */
let locksReader = null;

/**
 * ★★ t54：注册锁状态读取器（返回 `{ holds, pending, shellBypassNote, sweepCount… }`）。
 *
 * @param {Function|null} reader 读取器。
 * @returns {void}
 */
export function setLocksReader(reader) {
    locksReader = typeof reader === 'function' ? reader : null;
}

/**
 * ★★ t31：注册新检测器的**控制器**（`index.js` 在 apply 时调一次）。
 *
 * ★ 为什么用注册而不是 import：本文件 → index.js 是反向依赖（会成环）。
 *   与 `setLocksReader` 同一套做法：**路由在路由层，检测器在 index.js**，
 *   用一次注册把三条回调递过来。
 *
 * @param {{getMode?: Function, setMode?: Function, readState?: Function}} [controller] 控制器。
 * @returns {void}
 */
export function setSentinelController(controller) {
    const source = controller && typeof controller === 'object' ? controller : {};
    sentinelController.getMode = typeof source.getMode === 'function' ? source.getMode : null;
    sentinelController.setMode = typeof source.setMode === 'function' ? source.setMode : null;
    sentinelController.readState = typeof source.readState === 'function' ? source.readState : null;
}

/**
 * ★★ t31：新检测器配置文件的完整路径（`<stateDir>/sentinel/config.json`）。
 *
 * ★ 只落在**新检测器自己的目录**里 —— 老账本目录（`<stateDir>/ledger/`）一个字节都不碰。
 *
 * @param {string} [stateDir] 插件状态目录。
 * @returns {string} 路径；stateDir 为空时返回空串（没有地方放）。
 */
export function sentinelConfigPath(stateDir) {
    const dir = typeof stateDir === 'string' ? stateDir.trim() : '';
    if (dir === '') return '';
    return path.join(dir, SENTINEL_STATE_DIR_NAME, SENTINEL_CONFIG_FILE_NAME);
}

/**
 * ★★ t31：读**磁盘上**的检测模式（**默认 active** —— 用户 2026-12-08 拍板）。
 *
 * ★ 读不出来 / 值不合法 ⇒ 一律当 `active`（**绝不因为一个坏文件把检测器关掉**：
 *   施工总纲 §2 红线「只有用户本人能关」）。坏文件只 warn 一句，不抛。
 *
 * @param {string} [stateDir] 插件状态目录。
 * @param {{logger?: any}} [options] 可选 logger。
 * @returns {string} `active` / `legacy`。
 */
export function readSentinelMode(stateDir, { logger = console } = {}) {
    const file = sentinelConfigPath(stateDir);
    if (file === '') return SENTINEL_MODE_ACTIVE;
    try {
        const text = fs.readFileSync(file, 'utf8');
        const parsed = JSON.parse(text);
        const mode = String(parsed?.mode ?? '').trim().toLowerCase();
        if (SENTINEL_MODES.includes(mode)) return mode;
        if (mode !== '') {
            logger?.warn?.(`[dsh-goal-contract] 检测模式文件里的值不认识（${mode}）⇒ 按 active 处理`);
        }
    } catch (error) {
     // degrade: ★ 文件不存在是**正常**的（第一次装 / 从来没切过）—— 静默按默认值处理。
        // ★ 文件不存在是**正常**的（第一次装 / 从来没切过）—— 静默按默认值处理。
        if (error?.code !== 'ENOENT') {
            logger?.warn?.(`[dsh-goal-contract] 检测模式读不出来（按 active 处理）: ${error?.message ?? error}`);
        }
    }
    return SENTINEL_MODE_ACTIVE;
}

/**
 * ★★ t31：把检测模式**写盘**（`<stateDir>/sentinel/config.json`）。
 *
 * ★ 写失败**如实返回 null**（调用方回 500 + 中文原因）—— 不许假装写成功。
 * ★ 原子写：先写临时文件再改名（Windows 上 rename 偶尔失败 → 退回直写）。
 *
 * @param {string} [stateDir] 插件状态目录。
 * @param {string} mode 要写的模式（调用方已校验过是 active / legacy）。
 * @param {{logger?: any, now?: Function}} [options] 可选 logger / 时钟。
 * @returns {{mode: string, writtenAt: number, file: string}|null} 写成功返回写入内容；失败 null。
 */
export function writeSentinelMode(stateDir, mode, { logger = console, now = Date.now } = {}) {
    const file = sentinelConfigPath(stateDir);
    const next = String(mode ?? '').trim().toLowerCase();
    if (file === '' || !SENTINEL_MODES.includes(next)) return null;
    const payload = JSON.stringify({ mode: next, updatedAt: Number(now()) || 0 }, null, 2);
    try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
        logger?.warn?.(`[dsh-goal-contract] 检测模式写不进去（建目录失败）: ${error?.message ?? error}`);
        return null;
    }
    const temporary = `${file}.tmp`;
    try {
        fs.writeFileSync(temporary, payload, 'utf8');
        fs.renameSync(temporary, file);
        return { mode: next, writtenAt: Number(now()) || 0, file };
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
        try {
            fs.unlinkSync(temporary);
        } catch {
     // degrade: 临时文件删不掉不算事
            // 临时文件删不掉不算事
        }
        // 退回直写（Windows 上 rename 到已存在的文件偶尔会失败）。
        try {
            fs.writeFileSync(file, payload, 'utf8');
            return { mode: next, writtenAt: Number(now()) || 0, file };
        } catch (directError) {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
            logger?.warn?.(`[dsh-goal-contract] 检测模式写不进去: ${directError?.message ?? directError}`);
            return null;
        }
    }
}

/**
 * ★★ t31：读一次新检测器的状态（**只读**，给路由的 GET 与排障用）。
 *
 * ★ 口径：模式以**控制器（内存里正在跑的那一份）**为准，磁盘上的只作对照 ——
 *   两者不一致说明「文件写了但没热生效」，这本身就是排障要看的东西。
 *
 * @param {string} [stateDir] 插件状态目录。
 * @param {{logger?: any}} [options] 可选 logger。
 * @returns {{mode: string, inMemory: string, onDisk: string, consistent: boolean, state: object, available: boolean}} 状态。
 */
export function readSentinelState(stateDir, { logger = console } = {}) {
    const onDisk = readSentinelMode(stateDir, { logger });
    let inMemory = '';
    let state = {};
    let available = false;
    try {
        const read = sentinelController.readState;
        if (typeof read === 'function') {
            const snapshot = read();
            if (snapshot && typeof snapshot === 'object') {
                state = { ...snapshot };
                inMemory = String(snapshot.mode ?? '').trim().toLowerCase();
                available = true;
            }
        }
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        logger?.warn?.(`[dsh-goal-contract] 新检测器状态读取失败（按未就绪处理）: ${error?.message ?? error}`);
    }
    if (inMemory === '') {
        // 控制器还没注册（插件没挂上）⇒ 报告磁盘上的值，并标明「未就绪」。
        const fallback = typeof sentinelController.getMode === 'function' ? sentinelController.getMode() : '';
        inMemory = String(fallback ?? '').trim().toLowerCase();
    }
    const mode = SENTINEL_MODES.includes(inMemory) ? inMemory : onDisk;
    return {
        mode,
        inMemory,
        onDisk,
        consistent: inMemory === '' ? false : inMemory === onDisk,
        state,
        available,
    };
}

/**
 * ★★ t54：取一次锁状态 payload（面板与用例都走这里，口径唯一）。
 *
 * @returns {{ok: boolean, activeHolds: object[], waiting: object[], holds: object[], pending: object[], shellBypassNote: string}} payload。
 */
export function readLocksPayload() {
    return buildLocksPayload(null, locksReader);
}

export const STATE_ROUTE_PREFIX = '/api/dsh-goal-contract';

// ★★ 2026-11-29：接宿主自己的「请求闸」。
//   宿主的 ConnectionService 提供 requestRejection(request)：Host/Origin 围栏 + 浏览器登录，
//   返回 undefined（放行）/ 403 / 401（拒）。我们的状态路由以前从它旁边穿过去了，
//   所以浏览器里任何一个网页都能直接读到目标/欠账状态（目录仓把这一点写进了市场条目）。
//   宿主没有这个 API 时 source 返回 undefined，行为与以前完全一致。
//   写法照 dshmarket（它做过同一件事），不自己发明第二套鉴权。
//
// ★ 注意这条闸在**桌面版走不到**：desktop profile 没有装 @deepseek-ai/dsh-host-webserver，
//   registerStateRoute 里的 inject(['webServer']) 会一直 pending，路由从来没挂上去
//   （宿主日志里是 missing: ['webServer']，直接 curl 那条路径拿到的是「路由不存在」的 400）。
//   它服务的是**有 webServer 的部署**（dsh web / 托管实例）——那才是浏览器里别的网页能打到的场景。
//   桌面版不受影响，是因为根本没这条路，不是因为这道闸在工作。
let requestGateSource = () => undefined;

/** 换掉请求闸的来源；返回上一份（与 dshmarket 的 setRequestGateSource 同契约）。 */
export function setStateRouteRequestGate(source) {
    const previous = requestGateSource;
    requestGateSource = typeof source === 'function' ? source : () => undefined;
    return previous;
}

/**
 * 首次引导「已看过」状态的文件名（写在插件状态目录）。
 *
 * ★ 为什么必须是**插件自己的文件**（而不是宿主会话事件）：
 *   宿主只认 `KNOWN_SESSION_EVENT_TYPES` —— 仓库外插件往会话日志写**自定义事件类型**，
 *   会让**整个会话下次打不开**（本仓 2026-12-06 实测：12 个会话因此报废）。
 *   ⇒ 这份状态只落插件自己的 stateDir 文件，一个字节都不进会话日志。
 */
export const ONBOARDING_FILE_NAME = 'onboarding.json';

/**
 * 首次引导状态的完整路径（`<stateDir>/onboarding.json`）。
 *
 * @param {string} [stateDir] 插件状态目录（不给或给空串 → 空串 = 没有地方放）。
 * @returns {string}
 */
export function onboardingPath(stateDir) {
    const dir = typeof stateDir === 'string' ? stateDir.trim() : '';
    if (dir === '') return '';
    return path.join(dir, ONBOARDING_FILE_NAME);
}

/**
 * 「这个文件**确实**不存在吗」（**只判存在性，不读内容**）。
 *
 * ★★ task-175 为什么要单独一个函数：
 *   Windows 把「路径不是目录」（ENOTDIR）也映射成 **ENOENT** ⇒ 老口径只看
 *   `error.code !== 'ENOENT'`，于是**真·读失败被当成了「文件不存在」** ⇒
 *   读异常**完全静默**（实测 warns=0），而且与「真·首次安装」分不开。
 *   ⇒ 这里改成**再查一次父目录**：父目录确实是个目录（或压根不存在）
 *     ⇒ 文件就是没有（真·首次安装，静默起步）；父目录存在但**不是目录**
 *     ⇒ 路径本身不可用 ⇒ 那是**真·读失败**（要 warn、要按「不弹」处理）。
 *
 * @param {string} file 完整文件路径。
 * @param {any} error 读文件抛出来的错误。
 * @returns {boolean} true = 文件确实不存在（正常起步）；false = 真·读失败。
 */
function isOnboardingFileMissing(file, error) {
    // ★ 别的错码（EACCES / EISDIR / EPERM …）一律是真·读失败。
    if (error?.code !== 'ENOENT') return false;
    try {
        const stat = fs.statSync(path.dirname(file));
        // ★ 父目录在、而且确实是目录 ⇒ 文件真的没有。
        return stat.isDirectory();
    } catch (statError) {
     // degrade: ★ 父目录也不在 ⇒ 文件当然也不在（真·首次安装，插件还没建过目录）。
        // ★ 父目录也不在 ⇒ 文件当然也不在（真·首次安装，插件还没建过目录）。
        if (statError?.code === 'ENOENT') return true;
        // ★ 父目录探不到（权限 / 路径不是目录 …）⇒ 按真·读失败处理（要 warn）。
        return false;
    }
}

/**
 * 读「首次引导有没有看过」（**容错**：任何异常都只降级，**绝不抛**）。
 *
 * ★ 降级口径（一条都不许抛错）：
 *   - 状态目录为空 → 视为「没看过」（+ 一条 warn，**标记读失败**）；
 *   - 文件确实不存在 → 视为「没看过」（**正常起步，不吵**，**不算读失败**）；
 *   - 读失败 / JSON 坏了 / 顶层不是对象 → 视为「没看过」（+ 一条 warn，**标记读失败**）；
 *   - `seen` 不是 true → 视为「没看过」。
 *
 * ★★ task-175：**「读失败」与「文件不存在」必须能分开**。
 *   返回值多一个 `readFailed` 标志：**读失败 ⇒ 明确标记 ⇒ 「该不该弹」一律 false**
 *   （异常时不要骚扰用户）；**只有「文件确实不存在」才走静默起步那一支**。
 *
 * @param {string} [stateDir] 插件状态目录。
 * @param {{logger?: any}} [options]
 * @returns {{seen: boolean, seenAt: number, readFailed: boolean}}（**永远不会抛错**）
 */
export function readOnboardingStateDetailed(stateDir, { logger = console } = {}) {
    const file = onboardingPath(stateDir);
    if (file === '') {
        logger?.warn?.('[dsh-goal-contract] 没有插件状态目录，首次引导状态读不出来（按没看过处理）');
        return { seen: false, seenAt: 0, readFailed: true };
    }
    let text = '';
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch (error) {
     // degrade: ★ 文件确实不存在 ⇒ 真·首次安装 ⇒ 静默起步（不吵、也不算读失败）。
        // ★ 文件确实不存在 ⇒ 真·首次安装 ⇒ 静默起步（不吵、也不算读失败）。
        if (isOnboardingFileMissing(file, error)) {
            return { seen: false, seenAt: 0, readFailed: false };
        }
        logger?.warn?.(
            `[dsh-goal-contract] 首次引导状态读不出来（按没看过处理）: ${file} — ${error?.message ?? error}`,
        );
        return { seen: false, seenAt: 0, readFailed: true };
    }
    let parsed = null;
    try {
        parsed = JSON.parse(text);
    } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        logger?.warn?.(`[dsh-goal-contract] 首次引导状态 JSON 坏了（按没看过处理）: ${file}`);
        return { seen: false, seenAt: 0, readFailed: true };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        logger?.warn?.(`[dsh-goal-contract] 首次引导状态不是对象（按没看过处理）: ${file}`);
        return { seen: false, seenAt: 0, readFailed: true };
    }
    if (parsed.seen !== true) return { seen: false, seenAt: 0, readFailed: false };
    const seenAt = Number(parsed.seenAt);
    return {
        seen: true,
        seenAt: Number.isFinite(seenAt) && seenAt > 0 ? seenAt : 0,
        readFailed: false,
    };
}

/**
 * 读「首次引导有没有看过」（**形状不变**：只有 `seen` 与 `seenAt`）。
 *
 * ★ 为什么要分两个函数（task-175）：老口径下「读失败」与「文件不存在」
 *   返回的是**同一个** `{seen:false, seenAt:0}` ⇒ 上层分不出「该弹」还是「不该弹」。
 *   ⇒ 详细口径（带 `readFailed`）走 {@link readOnboardingStateDetailed}；
 *   这里这个**保持老形状不变**（别的地方按两键用）。
 *
 * @param {string} [stateDir] 插件状态目录。
 * @param {{logger?: any}} [options]
 * @returns {{seen: boolean, seenAt: number}}（**永远不会抛错**）
 */
export function readOnboardingState(stateDir, { logger = console } = {}) {
    const state = readOnboardingStateDetailed(stateDir, { logger });
    return { seen: state.seen === true, seenAt: state.seenAt };
}

/**
 * 写「首次引导已经看过」（**幂等**：重复写不报错、**不改第一次的 seenAt**）。
 *
 * ★ 幂等口径：已经 `seen: true` ⇒ **原样返回、连文件都不重写** ⇒ `seenAt` 永远是第一次那次的。
 * ★ 写盘：先写临时文件再改名（**原子写**，与 critic-config.json 同一口径）。
 * ★ 写不进去 ⇒ **返回 null + 一条 warn**（绝不抛错 —— 引导状态写不进去不是致命错误）。
 *
 * @param {string} [stateDir] 插件状态目录。
 * @param {{logger?: any}} [options]
 * @returns {{seen: true, seenAt: number}|null} 成功（或本来就是 seen）⇒ 那份状态；失败 ⇒ null。
 */
export function writeOnboardingSeen(stateDir, { logger = console } = {}) {
    const file = onboardingPath(stateDir);
    if (file === '') {
        logger?.warn?.('[dsh-goal-contract] 没有插件状态目录，首次引导状态写不进去');
        return null;
    }
    // ★ 幂等：已经看过 ⇒ 原样返回，**不重写**（seenAt 保持第一次那次的值）。
    const current = readOnboardingState(stateDir, { logger });
    if (current.seen === true) return { seen: true, seenAt: current.seenAt };
    const payload = { seen: true, seenAt: Date.now() };
    try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const tmp = `${file}.tmp`;
        fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
        fs.renameSync(tmp, file);
        return payload;
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
        logger?.warn?.(
            `[dsh-goal-contract] 首次引导状态写不进去: ${file} — ${error?.message ?? error}`,
        );
        return null;
    }
}

/**
 * 净化「该不该弹引导」这份载荷（形状不对就当「不弹」）。
 *
 * ★ 形状永远是 `{ shouldShow: boolean, seen: boolean, seenAt: number }` ——
 *   客户端读它不用做类型判断。
 *
 * @param {any} value 原始载荷。
 * @returns {{shouldShow: boolean, seen: boolean, seenAt: number}}
 */
export function normalizeOnboardingPayload(value) {
    const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const seenAt = Number(source.seenAt);
    return {
        shouldShow: source.shouldShow === true,
        seen: source.seen === true,
        seenAt: Number.isFinite(seenAt) && seenAt > 0 ? seenAt : 0,
    };
}

/**
 * 净化「二审为什么没评审」这份载荷（形状不对就当「没这回事」）。
 *
 * ★ 原因**只有四个取值**：`disabled` / `unavailable` / `timeout` / `invalid-output`；
 *   正常评审过就是 `null`（= 这次审过了，不是「没评审」）。
 *
 * @param {any} value 原始载荷。
 * @returns {{reason: string|null, at: number}}
 */
export function normalizeCriticUnreviewedPayload(value) {
    const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const raw = source.reason;
    const allowed = ['disabled', 'unavailable', 'timeout', 'invalid-output'];
    const reason = typeof raw === 'string' && allowed.includes(raw) ? raw : null;
    const at = Number(source.at);
    return {
        reason,
        at: Number.isFinite(at) && at > 0 ? at : 0,
    };
}

/** 状态路由的完整路径。 */
export const STATE_ROUTE_PATH = '/api/dsh-goal-contract/state';

/**
 * 人话附注的文件名（与账本同在插件状态目录下）。
 *
 * ★ 为什么老记录要靠这个文件补人话：
 *   账本是 **append-only** 的 —— 已经写进去的条目不能改写（那是审计证据）。
 *   而「人话」是**后来才加**的需求：早期记下的那十几条没有这一句。
 *   所以老记录的人话走**旁挂的附注文件**：账本原文一个字不动，
 *   面板按记录的**时刻**（`entry.at`）去附注文件里取人话，取不到就显示原文。
 */
export const PLAIN_NOTES_FILE_NAME = 'plain-notes.json';

/**
 * ★★ v5（0.5.0）/ P2-2：**召回设置**文件的文件名（`<stateDir>/note-recall.json`）。
 *
 * ★ 这个文件里**只放开关**（到点召回默认关、轮询间隔）——
 *   **surfaced 的唯一真相在账本里**（note 事件，append-only），
 *   本文件**不做** surfaced 的旁路表（两份真相迟早打架）。
 *
 * @type {string}
 */
export const NOTE_RECALL_FILE_NAME = 'note-recall.json';

/**
 * 召回设置文件的完整路径（`<stateDir>/note-recall.json`）。
 *
 * @param {string} [stateDir] 状态目录（不给或给空串就返回空串 = 没有设置）。
 * @returns {string}
 */
export function noteRecallPath(stateDir) {
    const dir = typeof stateDir === 'string' ? stateDir.trim() : '';
    if (dir === '') return '';
    return path.join(dir, NOTE_RECALL_FILE_NAME);
}

/**
 * 读召回设置（**容错**：读不到 / JSON 坏了 / 形状不对 ⇒ 默认设置，绝不抛）。
 *
 * @param {string} file 召回设置文件路径（空串 ⇒ 默认设置）。
 * @param {{logger?: any}} [options]
 * @returns {{due: {enabled: boolean, intervalMs: number}}}
 */
export function readNoteRecallState(file, { logger = console } = {}) {
    const target = typeof file === 'string' ? file.trim() : '';
    const empty = { due: { enabled: false, intervalMs: 60000 } };
    if (target === '') return empty;
    let text = '';
    try {
        text = fs.readFileSync(target, 'utf8');
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        if (error?.code !== 'ENOENT') {
            logger?.warn?.(
                `[dsh-goal-contract] 召回设置读不出来（按默认处理）: ${target} — ${error?.message ?? error}`,
            );
        }
        return empty;
    }
    let parsed;
    try {
        parsed = JSON.parse(text);
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        logger?.warn?.(
            `[dsh-goal-contract] 召回设置 JSON 解析失败（按默认处理）: ${target} — ${error?.message ?? error}`,
        );
        return empty;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty;
    const due = parsed.due && typeof parsed.due === 'object' && !Array.isArray(parsed.due) ? parsed.due : {};
    return {
        // ★ **默认关**：到点召回是定时检查，不装没必要的常驻任务 ⇒ 用户不开就不查。
        due: {
            enabled: due.enabled === true,
            intervalMs: Number.isFinite(Number(due.intervalMs)) && Number(due.intervalMs) > 0
                ? Number(due.intervalMs)
                : 60000,
        },
    };
}

/**
 * 面板载荷里的**召回记录**（从账本的 note 事件归约出来）。
 *
 * ★ 真相只有一份：**账本里的 note 事件**（`event='surface'` 的那些 = 召回流水）。
 *   面板读的就是它 ⇒ 面板看到的召回历史与账本里的完全一致。
 *
 * @param {any[]} entries 账本条目。
 * @param {string} sessionId 会话 id。
 * @param {number} [limit] 最多给几条（默认 20）。
 * @returns {any[]}
 */
export function buildRecallsPayload(entries, sessionId, limit = 20) {
    const list = Array.isArray(entries) ? entries : [];
    const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
    const size = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.floor(Number(limit)) : 20;
    const records = [];
    for (const entry of list) {
        if (!entry || typeof entry !== 'object') continue;
        if (String(entry.kind ?? '') !== 'note') continue;
        const note = entry.note && typeof entry.note === 'object' ? entry.note : null;
        if (!note) continue;
        if (String(note.event ?? 'add') !== 'surface') continue;
        const owner = String(entry.goalId ?? '');
        if (sid !== '' && owner !== '' && owner !== sid) continue;
        const surfaced = Array.isArray(note.surfaced) ? note.surfaced : [];
        const last = surfaced.length > 0 ? surfaced[surfaced.length - 1] : null;
        records.push({
            at: Number(entry.at) || 0,
            cue: String(last?.cue ?? ''),
            noteId: String(note.id ?? ''),
            text: String(note.text ?? ''),
            turn: Number(last?.turn) || 0,
        });
    }
    return records.slice(-size);
}

/**
 * 人话附注文件的完整路径（`<stateDir>/plain-notes.json`）。
 *
 * @param {string} [stateDir] 插件状态目录（不给或给空串就返回空串 = 没有附注）。
 * @returns {string}
 */

/**
 * ★★ v5（P3-3）：**注入审计日志**的文件名（<stateDir>/injections.jsonl）。
 *
 * @type {string}
 */
export const INJECTION_AUDIT_LOG_NAME = 'injections.jsonl';

/**
 * ★★ v5（P3-3）：**按类开关**的文件名（<stateDir>/injection-toggles.json）。
 *
 * @type {string}
 */
export const INJECTION_TOGGLE_FILE_NAME = 'injection-toggles.json';

/**
 * 注入审计日志的完整路径。
 * @param {string} [stateDir] 状态目录。
 * @returns {string}
 */
export function injectionAuditLogPath(stateDir) {
    const dir = typeof stateDir === 'string' ? stateDir.trim() : '';
    if (dir === '') return '';
    return path.join(dir, INJECTION_AUDIT_LOG_NAME);
}

// ═══════════════════════════════════════════════════════════════════════════
// 日志封顶 + 轮转（**唯一写入口**）
//
// ★★ t62：本仓的追加型日志（`injections.jsonl` 注入审计、`proj-probe.log` 投影探针、
//   发布失败诊断）以前各写各的：`appendFileSync` 同步写、**没有任何上限** ——
//   真机上跑几天就能把磁盘写满（injections.jsonl 每轮一行、探针每个事件一行）。
//   ⇒ 收口成**这一个** helper：单文件封顶 10MB、保留 3 份、超限轮转、**异步追加**。
//   ★ 为什么必须只有一处：上限/份数/轮转顺序散成三份实现，就一定会有一份漏改
//     （本仓已经因为「一处口径两种写法」返工过多次）。
//   ★ 读侧不动：`readInjectionAuditFile(stateDir, 200)` 的 200 行口径照旧
//     （读侧封顶管「一次读多少行」，写侧封顶管「文件能长多大」，两件事互不替代）。
// ═══════════════════════════════════════════════════════════════════════════

/** 单个日志文件封顶（字节）：超过就轮转。 */
export const LOG_MAX_BYTES = 10 * 1024 * 1024;

/** 轮转保留份数（`.1` / `.2` / `.3`；再老的丢掉）。 */
export const LOG_KEEP_FILES = 3;

/** 投影探针日志文件名。 */
export const PROJ_PROBE_LOG_NAME = 'proj-probe.log';

/**
 * 投影探针日志的完整路径（**跟着 stateDir 走**，不再写死某个用户的目录）。
 *
 * ★ 以前 projection.js 里写死 `C:/Users/Administrator/.dsh/storages/...` ——
 *   换个用户/换个 stateDir 就写不进去，而且把某个人的家目录焊进了代码。
 *
 * @param {string} stateDir 状态目录（空串 ⇒ 返回空串，调用方据此跳过写）。
 * @returns {string} 完整路径。
 */
export function projProbeLogPath(stateDir) {
    const dir = typeof stateDir === 'string' ? stateDir.trim() : '';
    if (dir === '') return '';
    return path.join(dir, PROJ_PROBE_LOG_NAME);
}

/**
 * 每个文件一条**串行链**：同一个文件的追加/轮转必须按调用顺序执行。
 *
 * ★ 为什么必须串行：`stat` 判大小 → 可能 `rename` 轮转 → `append`，三步不是原子的；
 *   两个事件并发跑同一条链，就会「A 刚 rename 完、B 还往旧 inode 追加」⇒ 丢行。
 */
const boundedAppendChains = new Map();

/**
 * 把 `.1`/`.2`/`.3` 往后挪一格、当前文件变成 `.1`（最老的那份被覆盖丢掉）。
 *
 * ★★ t98：**历史遗留的超大文件直接丢弃**，不保留成 `.1` 占着轮转位。
 *   背景：封顶轮转装上之前的历史文件可能已经很大（实测探针日志 169MB、
 *   空闲审计 14MB、挂载失败日志 14MB）—— 按老逻辑它第一次轮转只是被改名成 `.1`，
 *   要等后面再轮转 3 次（约 30MB 新写入）才会被删掉 ⇒ 一个 169MB 的垃圾文件能挂好几天。
 *   现在：轮转时若「正在写的那个文件」本身就超过上限 ⇒ **直接删掉**（历史遗留的垃圾不留），
 *   正常文件（≤ 上限）保持原行为（1 份在写 + `keep` 份保留）。
 *
 * @param {string} file 当前日志文件。
 * @param {number} keep 保留份数。
 * @param {number} maxBytes 单文件封顶（用来判断「当前文件是不是历史超大文件」）。
 * @returns {Promise<void>}
 */
async function rotateLogFile(file, keep, maxBytes) {
    const fsp = fs.promises;
    // ★ 先看「当前文件」本身是不是历史超大文件（> 上限）。
    let currentTooBig = false;
    try {
        const stat = await fsp.stat(file);
        currentTooBig = Number.isFinite(Number(stat.size))
            && Number(stat.size) > Number(maxBytes);
    } catch {
     // degrade: 文件不存在 ⇒ 走正常轮转路径（没有 .1 可挪）。
        // 文件不存在 ⇒ 走正常轮转路径（没有 .1 可挪）。
        currentTooBig = false;
    }
    // 从最老的一份开始往后挪：`.{keep-1}` → `.{keep}` … `file` → `.1`
    for (let index = keep; index >= 1; index -= 1) {
        const from = index === 1 ? file : `${file}.${index - 1}`;
        const to = `${file}.${index}`;
        try {
            if (index === 1 && currentTooBig) {
                // ★★ 历史超大文件：直接删（别让它占着 `.1` 的位挂好几天）。
                await fsp.unlink(file);
                continue;
            }
            // Node 在 Windows 上用 MOVEFILE_REPLACE_EXISTING ⇒ 目标存在也覆盖，不会 EEXIST。
            await fsp.rename(from, to);
        } catch {
     // degrade: 这一份本来就不存在（第一次轮转时很常见）—— 跳过，不是错误。
            // 这一份本来就不存在（第一次轮转时很常见）—— 跳过，不是错误。
        }
    }
}

/**
 * 真正干活的写：建目录 → 判大小 → 需要就轮转 → 异步追加。
 *
 * @param {string} file 目标文件。
 * @param {string} text 要追加的文本（调用方负责带换行）。
 * @param {number} maxBytes 单文件封顶。
 * @param {number} keep 保留份数。
 * @returns {Promise<boolean>} 写成功与否（失败不抛，调用方是诊断/审计路径）。
 */
async function writeBoundedLine(file, text, maxBytes, keep) {
    try {
        const fsp = fs.promises;
        await fsp.mkdir(path.dirname(file), { recursive: true });
        let size = 0;
        try {
            size = (await fsp.stat(file)).size;
        } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            size = 0; // 文件还不存在 ⇒ 当 0 处理
        }
        const incoming = Buffer.byteLength(text, 'utf8');
        // ★ 判据是「**写完**会不会超」而不是「现在已经超」——
        //   只判后者的话，最后那一条会把文件顶过上限，之后每次写都要轮转一次。
        if (size > 0 && size + incoming > maxBytes) {
            // ★ t98：把上限也传进去 —— 轮转时若当前文件**本身就超上限**（历史遗留），
            //   直接删掉它（不留成 `.1` 占位），别让 169MB 的垃圾挂好几天。
            await rotateLogFile(file, keep, maxBytes);
        }
        await fsp.appendFile(file, text, 'utf8');
        return true;
    } catch {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
        return false;
    }
}

/**
 * **非阻塞**追加一行到有上限的日志文件（本仓所有追加型日志的唯一写入口）。
 *
 * ★ 为什么是「非阻塞」：以前每个事件都 `appendFileSync` —— 同步写盘会卡住事件循环，
 *   探针/审计这种**纯诊断**路径不该拖慢真实功能。
 * ★ 返回 `true` 只表示「这一行**被接受**了」，不表示已经落盘（落盘是异步的）。
 *   要确认落盘（测试、进程退出前）用 {@link flushBoundedAppends}。
 * ★ 写失败一律静默：诊断/审计写不进去不许连累这一轮。
 *
 * @param {string} file 目标文件（空串 ⇒ 不写，返回 false）。
 * @param {string} line 要追加的一行（**不含**换行，函数自己补）。
 * @param {{maxBytes?: number, keep?: number}} [options] 覆盖默认封顶/份数（测试用）。
 * @returns {boolean} 是否被接受。
 */
export function appendBoundedLine(file, line, options = {}) {
    const target = typeof file === 'string' ? file.trim() : '';
    if (target === '') return false;
    const text = typeof line === 'string' ? line : String(line ?? '');
    if (text === '') return false;
    const maxBytes = Number.isFinite(Number(options?.maxBytes)) && Number(options.maxBytes) > 0
        ? Math.floor(Number(options.maxBytes))
        : LOG_MAX_BYTES;
    const keep = Number.isFinite(Number(options?.keep)) && Number(options.keep) >= 0
        ? Math.floor(Number(options.keep))
        : LOG_KEEP_FILES;
    const prev = boundedAppendChains.get(target) ?? Promise.resolve();
    const next = prev
        .then(() => writeBoundedLine(target, `${text}\n`, maxBytes, keep))
        .catch(() => false);
    boundedAppendChains.set(target, next);
    // ★★★ t198：这一行**已经交出去了、但文件里还看不到** ⇒ 记在内存里（按文件记）。
    //   追加是异步的 ⇒「写完马上读」会读到 0 条；读侧（{@link readDiagnosticFileSync}）
    //   把这几行补上 ⇒ 读到的仍是**刚刚写的那一条**。
    //   ★ 记账放在**唯一写入口**这里 ⇒ 任何走这个入口的追加都会被记到（不漏）。
    const pendingList = pendingDiagnosticLines.get(target) ?? [];
    pendingList.push(text);
    pendingDiagnosticLines.set(target, pendingList);
    // 链跑完就把它从表里摘掉（否则 Map 会随着不同文件无限长）。
    void next.finally(() => {
        if (boundedAppendChains.get(target) === next) boundedAppendChains.delete(target);
        // 这一行真正落盘之后就从「还没落盘」里划掉。
        const current = pendingDiagnosticLines.get(target);
        if (!current) return;
        const index = current.indexOf(text);
        if (index >= 0) current.splice(index, 1);
        if (current.length === 0) pendingDiagnosticLines.delete(target);
    });
    return true;
}

/**
 * 等所有挂起的追加/轮转都落盘（测试、进程收尾用）。
 *
 * @returns {Promise<void>}
 */
export async function flushBoundedAppends() {
    // 链在跑的过程中可能又追加了新的，所以循环到「表里真的空了」为止。
    for (let round = 0; round < 10; round += 1) {
        const pending = [...boundedAppendChains.values()];
        if (pending.length === 0) return;
        await Promise.all(pending.map((one) => one.catch(() => false)));
    }
}

/**
 * ★★★ t198：**还没落盘的追加**（按文件记着「已经交出去了、但文件里还看不到」的那些行）。
 *
 * ★ 为什么它住在**唯一写入口**（{@link appendBoundedLine}）旁边：
 *   追加是异步的 ⇒「写完马上读」会读到 0 条（真机踩过：刚写完就查判定记录，读到 0 条）。
 *   记账放在写入口 ⇒ **任何**走这个入口的追加都会被记到（不漏、不靠调用方自觉）。
 */
const pendingDiagnosticLines = new Map();

/**
 * 这个文件「还没落盘」的那几行（按追加顺序）。
 *
 * @param {string} file 文件路径。
 * @returns {string[]} 还没落盘的行（没有 ⇒ 空数组）。
 */
export function pendingDiagnosticLinesOf(file) {
    const target = typeof file === 'string' ? file.trim() : '';
    if (target === '') return [];
    return [...(pendingDiagnosticLines.get(target) ?? [])];
}

/**
 * ★★★ t198：**读诊断 / 审计文件的唯一入口**（有界 + 看得见还没落盘的那几行）。
 *
 * ★ 为什么必须有这个入口（机制五）：
 *   追加型日志（apply-error.log / route-gate.jsonl / guard-decisions.jsonl /
 *   injections.jsonl …）的写是**异步**的 ⇒ 直接 `readFileSync` 会**读到 0 条**，
 *   或者读到**上一次**的内容 —— 诊断信息当场失真（这正是「写完马上读」的老坑）。
 *   ⇒ 读这些文件**必须**走这里：
 *     ① **有界**：最多读 `maxBytes`（默认 {@link LOG_MAX_BYTES}），不把大文件读进内存；
 *     ② **补齐**：把「还没落盘」的那几行接在后面（读到的仍是刚刚写的那一条）；
 *     ③ **容错**：文件不存在 / 读不动 ⇒ 空串（不抛）。
 *
 * @param {string} file 文件路径。
 * @param {{maxBytes?: number}} [options] 上限。
 * @returns {string} 文件内容（+ 还没落盘的那几行）。
 */
export function readDiagnosticFileSync(file, options = {}) {
    const target = typeof file === 'string' ? file.trim() : '';
    if (target === '') return '';
    const maxBytes = Number.isFinite(Number(options?.maxBytes)) && Number(options.maxBytes) > 0
        ? Math.floor(Number(options.maxBytes))
        : LOG_MAX_BYTES;
    let text = '';
    try {
        const stat = fs.statSync(target);
        const size = Number(stat.size);
        if (Number.isFinite(size) && size > 0) {
            // ★ 有界：文件比上限大 ⇒ 只读**尾部**那一段（诊断日志要看的是最近的）。
            const from = size > maxBytes ? size - maxBytes : 0;
            const fd = fs.openSync(target, 'r');
            try {
                const window = size - from;
                const buf = Buffer.alloc(window);
                readRangeAt(fd, buf, 0, window, from);
                text = buf.toString('utf8');
            } finally {
                fs.closeSync(fd);
            }
        }
    } catch {
        // degrade: 读不到 ⇒ 空串（没有文件 = 还没有记录，正常起步）。
        text = '';
    }
    // ★ 补上还没落盘的那几行（读到的仍是刚刚写的那一条）。
    const pending = pendingDiagnosticLinesOf(target);
    if (pending.length === 0) return text;
    return `${text}${text === '' ? '' : ''}${pending.map((one) => `${one}\n`).join('')}`;
}


/**
 * 读**按类开关**（容错：读不到 / 形状不对 ⇒ 默认值）。
 *
 * ★ 默认值 = v5 §5.1 处置表（保留项 true）；删除项**不出现在文件里**。
 *
 * @param {string} [stateDir] 状态目录。
 * @returns {Record<string, boolean>}
 */
export function readInjectionTogglesFile(stateDir) {
    const dir = typeof stateDir === 'string' ? stateDir.trim() : '';
    if (dir === '') return { ...INJECTION_TOGGLE_DEFAULTS };
    try {
        const parsed = JSON.parse(fs.readFileSync(path.join(dir, INJECTION_TOGGLE_FILE_NAME), 'utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return { ...INJECTION_TOGGLE_DEFAULTS };
        }
        const out = { ...INJECTION_TOGGLE_DEFAULTS };
        for (const key of INJECTION_TOGGLE_CLASSES) {
            if (parsed[key] === false) out[key] = false;
        }
        return out;
    } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        return { ...INJECTION_TOGGLE_DEFAULTS };
    }
}

/**
 * 写**按类开关**（写失败只返回 false，绝不抛）。
 *
 * ★★★ 这是**开关的唯一写入口**（t19 审查 F5：以前 `writeInjectionToggles` 挂在
 *   src/index.js 里、**零调用点** ⇒ 开关文件永远写不出来 ⇒ 8 个开关全是死开关）。
 *   现在它住在**读它的那一侧**（state-route.js，与 {@link readInjectionTogglesFile} 同一份文件）
 *   ⇒ 读与写**不可能对不上**（同一份真相）。
 *   ★ src/index.js 的 `writeInjectionToggles` 转投到这里（保持对外的函数名不变）。
 *
 * ★ 口径：**只认开关表里的类名**（`INJECTION_TOGGLE_CLASSES`）——
 *   别的键（删除项 / 乱写的）一律忽略；值只认 `false`（关掉）与其它（开着）。
 *   ★ 写的是**整张表**（缺的键按默认值 true 补齐）⇒ 文件里的内容永远是**完整**的一张表。
 *
 * @param {string} [stateDir] 状态目录。
 * @param {Record<string, boolean>} [toggles] 开关表（要写进去的那些）。
 * @returns {boolean} 写成功没有。
 */
export function writeInjectionTogglesFile(stateDir, toggles) {
    const dir = typeof stateDir === 'string' ? stateDir.trim() : '';
    if (dir === '') return false;
    const out = { ...INJECTION_TOGGLE_DEFAULTS };
    const table = toggles && typeof toggles === 'object' && !Array.isArray(toggles) ? toggles : {};
    for (const key of INJECTION_TOGGLE_CLASSES) {
        if (table[key] === false) out[key] = false;
    }
    try {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(
            path.join(dir, INJECTION_TOGGLE_FILE_NAME),
            `${JSON.stringify(out, null, 2)}\n`,
            'utf8',
        );
        return true;
    } catch {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
        return false;
    }
}

/**
 * 规整一份**开关写回请求**（只认开关表里的类名；其余键忽略）。
 *
 * @param {any} body 请求体（可以是 `{toggles:{…}}` 或直接的 `{…}`）。
 * @returns {{ok: boolean, error?: string, toggles?: Record<string, boolean>}}
 */
export function parseInjectionTogglesRequestBody(body) {
    const raw = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const source = raw.toggles && typeof raw.toggles === 'object' && !Array.isArray(raw.toggles)
        ? raw.toggles
        : raw;
    const out = {};
    let known = 0;
    for (const key of INJECTION_TOGGLE_CLASSES) {
        if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
        known += 1;
        out[key] = source[key] !== false;
    }
    if (known === 0) {
        return { ok: false, error: 'no-known-injection-class' };
    }
    return { ok: true, toggles: out };
}

/**
 * 注入审计读侧的**尾部窗口上限**（字节）。
 *
 * ★ 为什么要有这个上限（t77）：真机上 `injections.jsonl` 已经到 **1.7 亿字节**级，
 *   以前每次开面板都 `readFileSync` 把**整份**文件读进内存再 `slice(-200)` ——
 *   内存占用与文件大小成正比，又慢又拖累宿主。
 *   现在只读文件末尾这一小段 ⇒ **内存占用与文件大小无关**。
 *
 * 1MB 够 200 行（一行几百字节 ⇒ 能装下几千行），读侧口径仍是「最近 200 行」。
 *
 * @type {number}
 */
export const INJECTION_AUDIT_READ_MAX_BYTES = 1024 * 1024;

/**
 * 注入审计读侧的**总读取量硬上限**（字节）。
 *
 * ★ 为什么要有第二个上限（t95）：「按需扩窗」（尾部那一行比窗口还长时把窗口翻倍）
 *   必须有**天花板**，否则「按需」会退化成「整文件读」—— 那正是 t77 要消灭的事。
 *   ⇒ 8MB 够装下一条超长审计行（真机上一条正常记录只有一百来字节），
 *     又不会让读侧变成「整文件读」。
 *
 * ★ 扩窗时的**探测字节**（判断窗口起点是不是行首的那 1 个字节）也算进这个上限
 *   ⇒ 实际读到的总字节数**永远不超过**这个数。
 *
 * @type {number}
 */
export const INJECTION_AUDIT_READ_HARD_MAX_BYTES = 8 * 1024 * 1024;

/**
 * 扩窗时给「探测字节」预留的位置（字节）。
 *
 * ★ 扩窗最多翻 4 次（1MB → 2MB → 4MB → 8MB），每次多读 1 个探测字节 ⇒ 预留 8 字节足够，
 *   且保证「窗口 + 探测字节」**不越过** {@link INJECTION_AUDIT_READ_HARD_MAX_BYTES}。
 *
 * @type {number}
 */
const INJECTION_AUDIT_PROBE_RESERVE = 8;

/**
 * 尾部窗口的**切片口径**（纯函数；读层与用例共用同一份 ⇒ 不许出现两套写法）。
 *
 * ★ 为什么抽成纯函数（t95）：以前这段逻辑**内联**在读层里，于是
 *   「窗口起点落在行中间 ⇒ 那半行被丢弃」这条语义**没有任何钉子**：
 *   现有用例的断言（「那半行不在返回里」）在「读层显式丢弃」与
 *   「解析层解析失败跳过」两种实现下**结果完全相同** ⇒ 钉不住。
 *   抽成纯函数后，「丢多少字节 / 是不是丢了半行」就成了**可单测的返回值**，
 *   两条独立用例（丢半行 / 完整行照常返回）各钉一条。
 *
 * @param {number|null} probeByte 窗口起点**前一个**字节（`null` ⇒ 窗口就是文件开头，没有前一个字节）。
 * @param {string} windowText 窗口文本（**不含**那个探测字节）。
 * @returns {{text: string, droppedHalfLine: boolean, droppedBytes: number}} 切片结果：
 *   · `text` —— 切片后剩下的文本（只有**完整行**）；
 *   · `droppedHalfLine` —— 是不是丢掉了半行（`true` ⇒ 读层**显式**丢的，不是解析层跳过的）；
 *   · `droppedBytes` —— 丢了多少字节（半行 + 它的换行符）。
 */
export function sliceAuditTailWindow(probeByte, windowText) {
    const text = typeof windowText === 'string' ? windowText : String(windowText ?? '');
    const prev = probeByte === null || probeByte === undefined ? null : Number(probeByte);
    // ① 没有前一个字节（窗口从文件开头开始）**或**前一个字节就是换行
    //   ⇒ 窗口起点正好在行首 ⇒ 第一行**完整** ⇒ 一行都不丢。
    if (prev === null || prev === 10) {
        return { text, droppedHalfLine: false, droppedBytes: 0 };
    }
    // ② 窗口起点落在**行中间** ⇒ 丢掉那半行（连同它的换行符）。
    //   留着它只会让解析层多解析失败一次 —— 但**必须由读层显式丢**（可区分、可钉）。
    const nl = text.indexOf('\n');
    if (nl < 0) {
        // 窗口里连一个换行都没有 ⇒ 整个窗口都是那半行 ⇒ 全丢。
        return { text: '', droppedHalfLine: true, droppedBytes: Buffer.byteLength(text, 'utf8') };
    }
    const dropped = text.slice(0, nl + 1);
    return {
        text: text.slice(nl + 1),
        droppedHalfLine: true,
        droppedBytes: Buffer.byteLength(dropped, 'utf8'),
    };
}

/**
 * 读一个文件的**尾部窗口**（总读取量不超过 {@link INJECTION_AUDIT_READ_HARD_MAX_BYTES}）。
 *
 * ★ 返回的**要么是完整行，要么什么都没有**（**不会返回半行**）：
 *   - 窗口起点落在行中间 ⇒ 那半行**丢弃**（它本来就解析不出来）；
 *   - 窗口起点正好是行首 ⇒ 那一行**保留**（为此多读 1 个字节判断这一点 ——
 *     少这一判断就会平白丢掉一条完整记录）。
 *
 * ★★ **尾部那一行比整个窗口还长时 ⇒ 按需扩窗**（t95）：
 *   以前这里是「窗口内找不到换行 ⇒ 直接返回空数组」——
 *   那条超长记录**整条静默消失**（老口径整文件读是读得到的 ⇒ 属静默数据丢失）。
 *   现在改成：窗口里凑不出**一条完整行**时把窗口**翻倍**（1MB → 2MB → 4MB → 8MB），
 *   一直扩到能读出那条记录为止；总读取量有**硬上限**
 *   （{@link INJECTION_AUDIT_READ_HARD_MAX_BYTES}，含探测字节）⇒ 「按需」不会退化成「整读」。
 *   扩到上限仍读不出 ⇒ 那一行**确实太长** ⇒ 返回 `truncated: true`（**显式**，不许静默丢）。
 *
 * @param {string} file 文件路径（读不到就抛；调用方负责降级）。
 * @returns {{text: string, droppedHalfLine: boolean, droppedBytes: number, truncated: boolean}} 窗口结果。
 */
function readInjectionAuditTail(file) {
    const stat = fs.statSync(file);
    const size = Number(stat.size);
    if (!Number.isFinite(size) || size <= 0) {
        return { text: '', droppedHalfLine: false, droppedBytes: 0, truncated: false };
    }
    const fd = fs.openSync(file, 'r');
    try {
        let window = Math.min(size, INJECTION_AUDIT_READ_MAX_BYTES);
        let from = size - window;
        let buf = Buffer.alloc(window);
        readRangeAt(fd, buf, 0, window, from);
        let probe = from > 0 ? readByteAt(fd, from - 1) : null;
        for (;;) {
            const sliced = sliceAuditTailWindow(probe, buf.toString('utf8'));
            if (sliced.text !== '') {
                return { ...sliced, truncated: false };
            }
            if (window >= size) {
                // 整个文件都在窗口里（且没有前一个字节）⇒ 最后一行是完整的（EOF 结束它）。
                return { text: buf.toString('utf8'), droppedHalfLine: false, droppedBytes: 0, truncated: false };
            }
            // ★ 扩窗（翻倍），但**总读取量不许越过硬上限**。
            const next = Math.min(
                window * 2,
                size,
                INJECTION_AUDIT_READ_HARD_MAX_BYTES - INJECTION_AUDIT_PROBE_RESERVE,
            );
            if (next <= window) {
                // 扩到硬上限仍凑不出一条完整行 ⇒ 尾部那一行**确实太长** ⇒ 显式标记截断。
                return { text: '', droppedHalfLine: true, droppedBytes: buf.length, truncated: true };
            }
            // ★ 只补读**新增**的那一段（不重读）⇒ 总读取量 = 最终窗口大小，不会翻倍累加。
            const delta = next - window;
            const head = Buffer.alloc(delta);
            readRangeAt(fd, head, 0, delta, from - delta);
            buf = Buffer.concat([head, buf]);
            from -= delta;
            window = next;
            probe = from > 0 ? readByteAt(fd, from - 1) : null;
        }
    } finally {
        fs.closeSync(fd);
    }
}

/**
 * 从文件描述符读一段（**读满为止**；`fs.readSync` 可能只读到一部分）。
 *
 * @param {number} fd 文件描述符。
 * @param {Buffer} buf 目标缓冲。
 * @param {number} offset 写进 buf 的起始下标。
 * @param {number} length 要读多少字节。
 * @param {number} position 从文件的哪个位置开始读。
 * @returns {number} 实际读到的字节数。
 */
function readRangeAt(fd, buf, offset, length, position) {
    let got = 0;
    while (got < length) {
        const n = fs.readSync(fd, buf, offset + got, length - got, position + got);
        if (n <= 0) break;
        got += n;
    }
    return got;
}

/**
 * 从文件描述符读**一个**字节（判断窗口起点是不是行首用）。
 *
 * @param {number} fd 文件描述符。
 * @param {number} position 字节位置。
 * @returns {number|null} 那个字节的值（读不到 ⇒ `null`）。
 */
function readByteAt(fd, position) {
    const one = Buffer.alloc(1);
    const got = readRangeAt(fd, one, 0, 1, position);
    return got === 1 ? one[0] : null;
}

/**
 * 「尾部那一行被截断了」的**标记行**（读侧塞进返回数组的最后一条）。
 *
 * ★ 为什么要有它（t95）：尾部那一行长到连 8MB 上限都读不下时，
 *   老口径（整文件读）能读到它、新口径读不到 ⇒ 差别就是**这条记录有没有**。
 *   以前读侧返回空数组 ⇒ 调用方分不清「这行被丢了」与「这行本来没有」。
 *   现在塞一条**带 `truncated: true` 标记**的行 ⇒ 分得清了。
 *
 * @type {Readonly<Record<string, any>>}
 */
export const INJECTION_AUDIT_TRUNCATED_ROW = Object.freeze({
    at: 0,
    sessionId: '',
    turn: 0,
    class: 'truncated',
    chars: 0,
    reason: '（尾部这一行太长，读取上限内读不出完整内容 —— 这条记录**被截断了**，不是没有这条记录）',
    injected: false,
    truncated: true,
});

/**
 * 读**注入审计**（容错：读不到 / 行坏了 ⇒ 跳过那一行）。
 *
 * ★ t77：**只读文件尾部的一段**（总读取量不超过
 *   {@link INJECTION_AUDIT_READ_HARD_MAX_BYTES}），
 *   不再整份 `readFileSync` 读进内存 —— 审计文件真机上有 1.7 亿字节级。
 *   降级口径一个字没变：读不到 ⇒ 空数组；行坏了 / 空行 ⇒ 跳过那一行。
 *
 * ★★ **`limit` 是上限，不是承诺**：
 *   - 窗口里凑不出那么多完整行时（文件小、或大行把窗口吃掉了），
 *     返回的条数**可能少于 `limit`** —— 只返回窗口里真实存在的完整行；
 *   - `0` / 负数 / 非数字 / `null` / `undefined` / `NaN` ⇒ **一律回落 200**
 *     （t95 船长裁定：0 与负数「返回全部」是没有意义的行为）；
 *   - 小数**向下取整**（`3.7` ⇒ 3）。
 *
 * ★★★ t95：**尾部那一行被截断时**（长到连 8MB 上限都读不下），
 *   返回数组的**最后一条**是 {@link INJECTION_AUDIT_TRUNCATED_ROW}
 *   （带 `truncated: true` 标记）⇒ 调用方分得清
 *   「这行被丢了」与「这行本来没有」。
 *
 * @param {string} [stateDir] 状态目录。
 * @param {number} [limit] **最多**读回多少行（默认 200；从尾部取；见上面「是上限不是承诺」）。
 * @returns {any[]} 记录数组（按时间正序；可能少于 `limit`，也可能是空数组）。
 */
export function readInjectionAuditFile(stateDir, limit = 200) {
    const file = injectionAuditLogPath(stateDir);
    if (file === '') return [];
    let tail = { text: '', droppedHalfLine: false, droppedBytes: 0, truncated: false };
    try {
        tail = readInjectionAuditTail(file);
    } catch {
     // degrade: 读不到 ⇒ 这一格退成空数组（降级）
        return [];
    }
    // ★★★ t198：注入审计的写也是**异步**的 ⇒「刚写完就查」读不到那几行。
    //   把「还没落盘」的那几行补上（统一口径：{@link readDiagnosticFileSync}）。
    const pendingRows = pendingDiagnosticLinesOf(file);
    if (pendingRows.length > 0) {
        tail = { ...tail, text: `${tail.text}${pendingRows.map((one) => `${one}\n`).join('')}` };
    }
    // ★ t95：**非法 limit 一律回落 200**（船长裁定）。
    //   `0` / 负数 / 非数字 / `null` / `undefined` / `NaN` 都走这一条 ——
    //   「返回全部」（老口径 `rows.slice(-0)`）是没有意义的行为。
    const size = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.floor(Number(limit)) : 200;
    const rows = [];
    for (const line of tail.text.split(String.fromCharCode(10))) {
        const trimmed = line.trim();
        if (trimmed === '') continue;
        try {
            rows.push(normalizeInjectionAudit(JSON.parse(trimmed)));
        } catch {
     // degrade: 坏行跳过（审计文件不该因为一行坏了就读不出来）。
            // 坏行跳过（审计文件不该因为一行坏了就读不出来）。
        }
    }
    const picked = rows.slice(-size);
    // ★ t95：尾部那一行**被截断**（长到 8MB 上限都读不下）⇒ 显式标记一条，
    //   让调用方分得清「这行被丢了」与「这行本来没有」。
    if (tail.truncated) {
        picked.push({ ...INJECTION_AUDIT_TRUNCATED_ROW });
    }
    return picked;
}
export function plainNotesPath(stateDir) {
    const dir = typeof stateDir === 'string' ? stateDir.trim() : '';
    if (dir === '') return '';
    return path.join(dir, PLAIN_NOTES_FILE_NAME);
}

/**
 * 读人话附注文件（**容错**：任何读不到 / 解析不了的情况都只降级，绝不抛）。
 *
 * 文件形状：`{ "<entry.at 的毫秒时间戳>": "人话一句", ... }`
 * —— 键是记录时刻的**毫秒时间戳字符串**（`String(entry.at)`），不是修订号：
 *   修订号会重复（`ack` 沿用当时的修订号），按修订号做键会把不同记录的人话串在一起。
 *
 * 降级口径（全都只降级，**一条都不报错**）：
 *   - 文件不存在 → 没有附注（正常起步，不吵）；
 *   - 读失败 / JSON 坏了 / 顶层不是对象 → 没有附注 + 一行 warn；
 *   - 某个值不是字符串 → **只跳过这一条**（别的照常）+ 一行 warn（不许静默）；
 *   - 某个值是空串 → 当这条没有（静默跳过）。
 *
 * @param {string} file 附注文件路径（空串 → 直接返回空表）。
 * @param {{logger?: any}} [options]
 * @returns {Record<string, string>} 键 → 人话（只含字符串值）。
 */
export function readPlainNotes(file, { logger = console } = {}) {
    const target = typeof file === 'string' ? file.trim() : '';
    if (target === '') return {};
    let text = '';
    try {
        text = fs.readFileSync(target, 'utf8');
    } catch (error) {
     // degrade: 文件不存在 → 还没有附注（正常起步，不吵）；读不出来 → warn 一行。
        // 文件不存在 → 还没有附注（正常起步，不吵）；读不出来 → warn 一行。
        if (error?.code !== 'ENOENT') {
            logger?.warn?.(
                `[dsh-goal-contract] 人话附注读不出来（按没有附注处理）: ${target} — ${error?.message ?? error}`,
            );
        }
        return {};
    }
    let parsed;
    try {
        parsed = JSON.parse(text);
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空对象（降级）
        logger?.warn?.(
            `[dsh-goal-contract] 人话附注 JSON 解析失败（按没有附注处理）: ${target} — ${error?.message ?? error}`,
        );
        return {};
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        logger?.warn?.(`[dsh-goal-contract] 人话附注格式不对（按没有附注处理）: ${target}`);
        return {};
    }
    const out = {};
    let skipped = 0;
    for (const [key, value] of Object.entries(parsed)) {
        // 值不是字符串 → 跳过**这一条**（别的照常），并留一行 warn：
        // 附注文件写坏了不能静默 —— 本插件的老规矩是「失败要看得见」。
        if (typeof value !== 'string') {
            skipped += 1;
            continue;
        }
        const text2 = value.trim();
        if (text2 === '') continue;
        out[key] = text2;
    }
    if (skipped > 0) {
        logger?.warn?.(
            `[dsh-goal-contract] 人话附注里有 ${skipped} 条值不是字符串（已跳过这 ${skipped} 条，其余照常）: ${target}`,
        );
    }
    return out;
}

/**
 * 把人话附注合并进台账条目（**只加 `plain` 字段，别的字段一个字不动**）。
 *
 * 优先级：**条目自带的人话 > 附注文件里的人话**。
 * 附注的键是记录时刻：`String(entry.at ?? '')`，匹配不上就**这条没有人话**
 * （面板回退显示技术原文并标注「技术原文」）。
 *
 * @param {any[]} entries 台账条目。
 * @param {Record<string, string>|null|undefined} notes 附注表。
 * @returns {any[]} 合并后的条目（原来没有就原样返回，不新建数组）。
 */
export function mergePlainNotes(entries, notes) {
    const list = Array.isArray(entries) ? entries : [];
    if (!notes || typeof notes !== 'object' || Array.isArray(notes)) return list;
    const keys = Object.keys(notes);
    if (keys.length === 0) return list;
    return list.map((entry) => {
        if (!entry || typeof entry !== 'object') return entry;
        // 条目自带的人话优先（模型当场写的那句比附注更新）。
        const own = typeof entry.plain === 'string' ? entry.plain.trim() : '';
        if (own !== '') return entry;
        const key = String(entry.at ?? '');
        if (key === '') return entry;
        const note = notes[key];
        if (typeof note !== 'string') return entry;
        const text = note.trim();
        if (text === '') return entry;
        return { ...entry, plain: text };
    });
}

/**
 * 从请求里解析要查的会话 id（**只认查询参数里显式带来的那个**）。
 *
 * ★ 为什么不再回退到「当前会话」：
 *   「当前会话」以前是一个**全局可变**的字段（= 最近一次跑工具的那个会话）——
 *   别的会话一跑工具它就被覆盖 → 面板可能拿到**别人的**数据，而响应里的 sessionId
 *   却是请求方自己的（真机实测：本会话 id 查回来的却是另一个会话的目标契约）。
 *   现在：**没有显式 sessionId = 没有身份 = 不给数据**（403）。
 *
 * @param {URL|{searchParams?: {get: (k: string) => string|null}}} url
 * @returns {string} 会话 id（空串 = 请求里没带）。
 */
export function resolveRouteSessionId(url) {
    const fromQuery = typeof url?.searchParams?.get === 'function'
        ? url.searchParams.get('sessionId')
        : null;
    return typeof fromQuery === 'string' ? fromQuery.trim() : '';
}

/**
 * 状态路由 POST 请求体允许的**最大字节数**。
 *
 * ★ 与会话开关写路由同一个上限（8KB）：请求体完全不可信，
 *   不设上限等于开了一个「往内存里灌任意大数据」的口子。超了直接 413，不解析。
 */
export const STATE_MAX_BODY_BYTES = 8 * 1024;

/**
 * 对齐诊断读数的**字段**（客户端与服务端按这份契约读）。
 *
 * ★ 这份读数是**客户端量出来的**（输入框宽度 / 本行宽度 / 实际生效的上限 …），
 *   队长靠它在两个会话里各读一次，核对「按钮左边缘 = 输入框左边缘」。
 */
export const ALIGN_READOUT_FIELDS = Object.freeze([
    'editorLeft',
    'editorWidth',
    'rowLeft',
    'rowWidth',
    'appliedMaxWidth',
    'matchedSelector',
    'ok',
]);

/**
 * 归一化一份对齐诊断读数（**纯函数**；不可信输入逐项严查）。
 *
 * ★ 为什么服务端也要归一化：这份读数来自**请求体**（完全不可信）——
 *   逐项只认约定好的那几个字段与类型：数字只认**有限数**、布尔只认 true/false、
 *   字符串一律截断到 80 / 40 字；多出来的键一个都不带。
 *   回给请求方的也只是这份**净化过**的读数（它本来也是请求方自己发来的）。
 *
 * @param {any} input 请求体里的 align（可能没有 / 形状不对）。
 * @returns {{editorLeft: number|null, editorWidth: number|null, rowLeft: number|null, rowWidth: number|null, appliedMaxWidth: number|null, matchedSelector: string, ok: boolean, reason: string}|null}
 */
export function normalizeAlignReadout(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
    const num = (value) => {
        if (typeof value !== 'number' || !Number.isFinite(value)) return null;
        return Math.round(value);
    };
    return {
        editorLeft: num(input.editorLeft),
        editorWidth: num(input.editorWidth),
        rowLeft: num(input.rowLeft),
        rowWidth: num(input.rowWidth),
        appliedMaxWidth: num(input.appliedMaxWidth),
        matchedSelector: typeof input.matchedSelector === 'string' ? input.matchedSelector.slice(0, 80) : '',
        ok: input.ok === true,
        reason: typeof input.reason === 'string' ? input.reason.slice(0, 40) : '',
    };
}

/**
 * 面板状态回包的**硬上限**（条）。
 *
 * ★ 为什么有硬上限：请求体里的 `entryLimit` 完全不可信，
 *   `entryLimit: 0`（全量）也不能变成「把整个账本吐出去」的口子
 *   —— 一份 5MB 的回包会把面板拖垮。
 *   所以全量也**最多回这么多条**；真被截了就如实标 `entriesTruncated: true`。
 */
export const PANEL_ENTRY_MAX_LIMIT = 5000;

/**
 * 把请求里的 `entryLimit` 归一成「回几条」（**纯函数**；非法值不抛，只回落默认）。
 *
 * ★ 口径（T3 与面板的契约）：
 *   - **缺省**（undefined / null）→ `PANEL_ENTRY_LIMIT`（默认最近 N 条）；
 *   - **0** → 全量（但受 `PANEL_ENTRY_MAX_LIMIT` 硬上限约束）；
 *   - **1..5000 的整数** → 就回这么多条（取**最后**这么多条，最新的在末尾）；
 *   - **负数 / 非数字 / NaN / Infinity / 非整数** → **回落默认**（不许抛、也不许当 0 当全量）；
 *   - **大于 5000** → 截到 `PANEL_ENTRY_MAX_LIMIT`（超上限按上限算，不回落默认 ——
 *     它是「要更多」，不是「说不清要多少」）。
 *
 * @param {any} value 请求里带来的原始值。
 * @returns {number} 归一后的条数（0 = 全量）。
 */
export function normalizeEntryLimit(value) {
    if (value === undefined || value === null) return PANEL_ENTRY_LIMIT;
    if (typeof value !== 'number' || !Number.isFinite(value)) return PANEL_ENTRY_LIMIT;
    if (value === 0) return 0;
    if (!Number.isInteger(value) || value < 0) return PANEL_ENTRY_LIMIT;
    if (value > PANEL_ENTRY_MAX_LIMIT) return PANEL_ENTRY_MAX_LIMIT;
    return value;
}

/**
 * 从 GET 查询串里取 `entryLimit`（**纯函数**；取不到 / 非法 → 回落默认）。
 *
 * ★ GET 是老入口（托管模式 / 外部调用 / 老测试都还在用），
 *   所以两种入口的条数口径必须**一致** —— 客户端想「加载全部」时，
 *   走 GET 也能表达（`?entryLimit=0`）。
 *
 * @param {URL|{searchParams?: {get: (k: string) => string|null}}} url
 * @returns {number} 归一后的条数（0 = 全量）。
 */
export function resolveRouteEntryLimit(url) {
    const raw = typeof url?.searchParams?.get === 'function'
        ? url.searchParams.get('entryLimit')
        : null;
    if (raw === null || raw === undefined || String(raw).trim() === '') return PANEL_ENTRY_LIMIT;
    const num = Number(String(raw).trim());
    if (!Number.isFinite(num)) return PANEL_ENTRY_LIMIT;
    return normalizeEntryLimit(num);
}

/**
 * 按条数上限裁剪台账条目（**纯函数**；取**最后** N 条 —— 最新的在末尾）。
 *
 * ★ 为什么取「最后」而不是「最前」：账本是 append-only 的，
 *   **末尾才是最新** —— 面板要看的永远是最近发生的事。
 * ★★ t10：这里裁的是**条数**，不是体积 —— 同样 200 条，条目越大回包越大
 *   （实测形状见 `PANEL_ENTRY_LIMIT` 那段注释）。**别把 200 条当 0.3MB 用**。
 *
 * @param {any[]} entries 全量条目。
 * @param {number} limit 归一后的条数（0 = 全量；上限 `PANEL_ENTRY_MAX_LIMIT`）。
 * @returns {{entries: any[], total: number, truncated: boolean}}
 *   `entries` = 裁剪后的数组；`total` = 全量条数；`truncated` = 是不是真的裁掉了。
 */
export function trimEntriesToLimit(entries, limit) {
    const list = Array.isArray(entries) ? entries : [];
    const total = list.length;
    const normalized = normalizeEntryLimit(limit);
    if (normalized === 0) {
        // ★ 全量：仍然受硬上限约束（超了如实说「裁掉了」）。
        const capped = total > PANEL_ENTRY_MAX_LIMIT ? list.slice(-PANEL_ENTRY_MAX_LIMIT) : list;
        return { entries: capped, total, truncated: capped.length !== total };
    }
    const capped = total > normalized ? list.slice(-normalized) : list;
    return { entries: capped, total, truncated: capped.length !== total };
}

/**
 * 验收完成度（**按全量 entries 算**；回包裁剪之后**唯一**可信的那份读数）。
 *
 * ★★ 为什么必须有它（t8 审查 B1，真回归）：
 *   T1/T3 把回包 `entries` 裁成**最近 200 条**，而「验收完成度」原来**只在客户端**
 *   拿 `entries` 归约 —— 长会话（>200 条）里**早期的 `kind==='accept'` 记录被裁掉**
 *   ⇒ 面板 / 横幅 / 进度条三处一起少算（真机：12/12 会显示成 11/12）。
 *   ⇒ 这里按**全量**算一次，随回包下发；客户端有它就用它（字段缺失时退回本地归约，
 *     老服务端 / 老投影照旧）。
 *
 * ★ 口径（**不许另写一套**）：直接复用 `ledger.js` 的 {@link reduceAcceptanceState} ——
 *   它和客户端 `formatAcceptanceCounts` 是同一把尺：
 *   ① 已结案的验收条**不计**（分子分母都不算）；
 *   ② 一条验收算「已完成」= 整条勾上 **或** 它下面的里程碑全做完；
 *   ③ 点级只数**契约里声明的里程碑**（客户端的 `auto` 子项是显示层，契约里根本没有）。
 *
 * ★★ t14（B2，blocker）：**还要下发逐条勾选态** `rows` ——
 *   只下发合计数字时，面板那棵树仍然只能拿**截断后**的 entries 归约 ⇒
 *   真机现象「数字 12/12、树上勾选 0」。数据量很小（几十条），随回包一起发。
 *   `rows[i].index` = **契约里的验收条下标（0 基）**，`rows[i].children[j]` 里
 *   `index` = **该条下面里程碑的下标（0 基，按契约顺序）** ——
 *   与客户端 `formatAcceptanceProgressView` 的 `rows[].index` / `children` 顺序**逐位对齐**
 *   （客户端据此直接覆盖勾选态，不做第二套归约）。
 *   ★ 客户端那侧的 `auto` 子项（纯文字验收条自动包出来的「验收点」）服务端**没有对应物**
 *     —— 它跟着父项的 `checked` 走，所以这里不出现 `auto` 字段。
 *
 * @param {any[]} entries **全量**账本条目（时间正序）。
 * @param {any} contract 当前契约（`contract.acceptance` 那份）。
 * @returns {{doneItems: number, totalItems: number, doneMilestones: number, totalMilestones: number, rows: Array<{index: number, checked: boolean, explicit: boolean, closed: boolean, children: Array<{index: number, checked: boolean}>}>}}
 */
export function buildAcceptanceProgress(entries, contract) {
    const acceptance = contract && typeof contract === 'object' && !Array.isArray(contract)
        ? contract.acceptance
        : null;
    const acc = reduceAcceptanceState(Array.isArray(entries) ? entries : [], acceptance);
    const items = Array.isArray(acc?.items) ? acc.items : [];
    return {
        doneItems: Number(acc?.done ?? 0),
        totalItems: Number(acc?.total ?? 0),
        doneMilestones: Number(acc?.milestoneDone ?? 0),
        totalMilestones: Number(acc?.milestoneTotal ?? 0),
        // ★★ B2：逐条勾选态（紧凑；几十条，不是几百条）。
        //   ★ `closed` 也带上：客户端要按「已结案」把整条从「进行中」里剔掉
        //     （与服务端 `done/total` 同一把尺，否则树与计数又会各说各话）。
        //   ★★ t15 复审 B2b：父项的 `checked` 必须与客户端树**同一把尺** ——
        //     「整条被勾上 **或** 它下面的里程碑全做完」（客户端
        //     `formatAcceptanceProgressView` 就是这么算父项的）。
        //     只发 `item.checked`（显式勾选）会让「里程碑逐条勾完」的条目在树上不勾，
        //     计数 1/1、树 0/1 —— 又是两把尺。
        //   ★ `explicit` 单独带上：**写回翻转**要用「父项自己那条 accept 记录」的显式态，
        //     不能用聚合后的 `checked`（否则「只是里程碑全做完」时点一下会写出反直觉记录）。
        rows: items.map((item, index) => {
            const milestones = (Array.isArray(item?.milestones) ? item.milestones : []).map((one, at) => ({
                index: at,
                checked: one?.checked === true,
            }));
            const explicit = item?.checked === true;
            const allMilestonesDone = milestones.length > 0
                && milestones.every((one) => one.checked === true);
            return {
                // ★ 0 基（与客户端 `formatAcceptanceProgressView` 的 `row.index` 对齐）。
                index: Number.isFinite(Number(item?.index)) ? Number(item.index) - 1 : index,
                checked: explicit || allMilestonesDone,
                explicit,
                closed: item?.closed === true,
                children: milestones,
            };
        }),
    };
}

/**
 * 解析状态路由的 POST 请求体（**完全不可信**，逐项严查）。
 *
 * ★ 只接受：JSON **对象** 且含 `{ sessionId: 非空字符串 }`。
 *   body 不是 JSON / 不是对象 / 太大 → 4xx + **明确的错误码**；
 *   缺 sessionId → 与 GET 分支**完全一样**的 `session-id-required`（403）；
 *   sessionId 不是非空字符串 → `invalid-session-id`（400）。
 *   客户端要把这个错误码显示出来 —— 它是「万一还不对」时的定位依据。
 *
 * ★ 多余字段**照收不误**（只用 sessionId）：GET 分支本来也忽略多余的查询参数，
 *   两种入口的口径必须**一致** —— POST 不比 GET 更严，也**不比 GET 更松**
 *   （会话归属、账本归属的校验在后面是**同一份**代码，不按方法分叉）。
 *
 * ★ sessionId 只做**格式**校验（长度 + 控制字符）：它只当 JSON 的一个键用，
 *   绝不拼进任何文件路径；「这个会话宿主认不认识」由后面的 isKnownSession 负责。
 *
 * @param {string} raw 请求体原文。
 * @returns {{ok: true, value: {sessionId: string, align: any, entryLimit: number}} | {ok: false, error: string, status: number}}
 */
export function parseStateRequestBody(raw) {
    const text = typeof raw === 'string' ? raw : '';
    if (text.trim() === '') {
        return { ok: false, error: 'empty-body', status: 400 };
    }
    if (Buffer.byteLength(text, 'utf8') > STATE_MAX_BODY_BYTES) {
        return { ok: false, error: 'body-too-large', status: 413 };
    }
    let parsed;
    try {
        parsed = JSON.parse(text);
    } catch {
        return { ok: false, error: 'invalid-json', status: 400 };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, error: 'not-an-object', status: 400 };
    }
    if (!Object.prototype.hasOwnProperty.call(parsed, 'sessionId')) {
        // ★ 与 GET 分支**同一个错误码、同一个状态码**（没有身份 = 不给数据）。
        return { ok: false, error: 'session-id-required', status: 403 };
    }
    const sessionId = parsed.sessionId;
    if (typeof sessionId !== 'string' || sessionId.trim() === '') {
        return { ok: false, error: 'invalid-session-id', status: 400 };
    }
    if (sessionId.length > 200 || /[\u0000-\u001f\u007f]/.test(sessionId)) {
        return { ok: false, error: 'invalid-session-id', status: 400 };
    }
    return {
        ok: true,
        value: {
            sessionId: sessionId.trim(),
            align: normalizeAlignReadout(parsed.align),
            // ★★ T3：回包条数上限（**可选**；缺省 = 默认最近 N 条）。
            //   0 = 全量（服务端另有硬上限）；非法值在 normalizeEntryLimit 里回落默认
            //   —— 这里**绝不抛**（一个坏字段不许把整条状态路由打穿）。
            entryLimit: normalizeEntryLimit(parsed.entryLimit),
        },
    };
}

/**
 * 解析**欠账写回**的请求体（**完全不可信**，逐项严查）。
 *
 * ★ 只接受两种形状（**字段必须恰好**，多一个都拒）：
 *   - `op: 'add'`    → `{ sessionId, op, type, content, evidence, dueHint? }`
 *   - `op: 'settle'` → `{ sessionId, op, id, how }`
 * ★ `type` / `how` 都在**白名单**里（白名单外的值一律拒收）。
 * ★ `evidence` 必须是非空字符串（**证据必填** —— 没有可核对的位置就不许记）。
 * ★ sessionId 只做**格式**校验（长度 + 控制字符）：它只当 JSON 的一个键用，
 *   绝不拼进任何文件路径；「这个会话宿主认不认识」由 isKnownSession 负责。
 *
 * @param {string} raw 请求体原文。
 * @returns {{ok: true, value: object} | {ok: false, error: string, status: number}}
 */
export function parseDebtRequestBody(raw) {
    const text = typeof raw === 'string' ? raw : '';
    if (text.trim() === '') {
        return { ok: false, error: 'empty-body', status: 400 };
    }
    if (Buffer.byteLength(text, 'utf8') > DEBTS_MAX_BODY_BYTES) {
        return { ok: false, error: 'body-too-large', status: 413 };
    }
    let parsed;
    try {
        parsed = JSON.parse(text);
    } catch {
        return { ok: false, error: 'invalid-json', status: 400 };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, error: 'not-an-object', status: 400 };
    }
    const sessionId = parsed.sessionId;
    if (typeof sessionId !== 'string' || sessionId.trim() === '') {
        return { ok: false, error: 'invalid-session-id', status: 400 };
    }
    if (sessionId.length > 200 || /[\u0000-\u001f\u007f]/.test(sessionId)) {
        return { ok: false, error: 'invalid-session-id', status: 400 };
    }
    const op = parsed.op;
    if (op !== 'add' && op !== 'settle') {
        return { ok: false, error: 'invalid-op', status: 400 };
    }
    const keys = Object.keys(parsed);
    if (op === 'add') {
        const allowed = ['sessionId', 'op', 'type', 'content', 'evidence', 'dueHint'];
        const extra = keys.filter((key) => !allowed.includes(key));
        if (extra.length > 0) {
            return { ok: false, error: 'unexpected-fields', status: 400 };
        }
        if (!DEBT_KINDS.includes(parsed.type)) {
            return { ok: false, error: 'invalid-type', status: 400 };
        }
        const content = typeof parsed.content === 'string' ? parsed.content.trim() : '';
        if (content === '') {
            return { ok: false, error: 'invalid-content', status: 400 };
        }
        const evidence = typeof parsed.evidence === 'string' ? parsed.evidence.trim() : '';
        if (evidence === '') {
            // ★ 证据必填：没有可核对的位置就不许记（与模型侧 note 同一把尺）。
            return { ok: false, error: 'evidence-required', status: 400 };
        }
        const dueHint = typeof parsed.dueHint === 'string' ? parsed.dueHint.trim() : '';
        return {
            ok: true,
            value: {
                sessionId: sessionId.trim(),
                op,
                type: parsed.type,
                content,
                evidence,
                dueHint,
            },
        };
    }
    const allowed = ['sessionId', 'op', 'id', 'how', 'why'];
    const extra = keys.filter((key) => !allowed.includes(key));
    if (extra.length > 0) {
        return { ok: false, error: 'unexpected-fields', status: 400 };
    }
    const id = typeof parsed.id === 'string' ? parsed.id.trim() : '';
    if (id === '') {
        return { ok: false, error: 'invalid-debt-id', status: 400 };
    }
    if (!DEBT_SETTLE_ACTIONS.includes(parsed.how)) {
        return { ok: false, error: 'invalid-how', status: 400 };
    }
    // ★ 豁免（waive）的理由：**面板这边可以留空**（用户自己点的豁免，
    //   没写理由就是没写 —— **不许自动填一句假理由**冒充用户的话）；
    //   模型侧（note）仍然必须写清理由，那条校验在 tools.js 里。
    const why = typeof parsed.why === 'string' ? parsed.why.trim() : '';
    return { ok: true, value: { sessionId: sessionId.trim(), op, id, how: parsed.how, why } };
}

/**
 * 把欠账清单整理成面板能直接用的形状（**逐项严查**，形状不对就跳过那一条）。
 *
 * ★ 为什么服务端也要整理：欠账是从**账本**归约出来的（可信），
 *   但面板拿到的是 JSON —— 这一层保证「面板看到的字段**全部**是已知字段」，
 *   顺带把「欠了多久」与「严重度」算好（超 24h 标黄 / 超 72h 标红）。
 *
 * @param {any[]} debts 归约后的欠账清单。
 * @param {number} [now] 当前时刻。
 * @returns {Array<object>}
 */
/**
 * ★★★ t80：把「轮次流水」折成面板要的展示数据（**不新增工具名**，走既有 state 路由）。
 *
 * 只给展示需要的字段，不把整条账本丢给前端。
 * 连续未进展计数与判定同口径（尾部连续 effectiveOutcome ∈ no-progress/blocked/failed）。
 *
 * @param {Array<object>} entries 该会话的账本条目。
 * @param {number} [limit] 最多给几轮（默认 20）。
 * @returns {{total: number, streak: number, rounds: Array<object>}}
 */
export function buildRoundsPayload(entries, limit = 20) {
    const size = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.floor(Number(limit)) : 20;
    const all = (Array.isArray(entries) ? entries : []).filter((entry) => String(entry?.kind ?? '') === 'round');
    const STALL = new Set(['no-progress', 'blocked', 'failed']);
    let streak = 0;
    for (let i = all.length - 1; i >= 0; i -= 1) {
        const outcome = String(all[i]?.effectiveOutcome ?? all[i]?.outcome ?? '');
        if (!STALL.has(outcome)) break;
        streak += 1;
    }
    const rounds = all.slice(-size).map((entry) => ({
        at: Number(entry?.at) || 0,
        intent: String(entry?.intent ?? ''),
        outcome: String(entry?.outcome ?? ''),
        effectiveOutcome: String(entry?.effectiveOutcome ?? entry?.outcome ?? ''),
        suspicious: entry?.suspicious === true,
        blocker: String(entry?.blocker ?? ''),
    }));
    return { total: all.length, streak, rounds };
}

export function buildDebtsPayload(
debts, now = Date.now()) {
    const list = Array.isArray(debts) ? debts : [];
    const out = [];
    for (const debt of list) {
        if (!debt || typeof debt !== 'object' || Array.isArray(debt)) continue;
        const id = typeof debt.id === 'string' ? debt.id.trim() : '';
        const type = typeof debt.type === 'string' ? debt.type : '';
        // ★ 放行「四类欠账 ∪ 异常提醒」（白名单过滤**仍在**：不认识的类型照旧丢掉）。
        //   ★ 为什么不是 DEBT_KINDS：异常提醒的类型是 'anomaly'（**不在**那四类里），
        //     照旧按 DEBT_KINDS 过滤的话它会被整条 continue 掉 ——
        //     面板那个「异常提醒」分组因此从上线起一直是空的（2026-12-02 task-34）。
        //   ★ 异常提醒**仍然不是欠账**：不进「还有 N 条没清」（服务端 openDebts 那一层滤）。
        if (id === '' || !DEBT_PAYLOAD_KINDS.includes(type)) continue;
        const at = Number(debt.at) || 0;
        out.push({
            id,
            type,
            sessionId: typeof debt.sessionId === 'string' ? debt.sessionId : '',
            content: typeof debt.content === 'string' ? debt.content : '',
            evidence: typeof debt.evidence === 'string' ? debt.evidence : '',
            dueHint: typeof debt.dueHint === 'string' ? debt.dueHint : '',
            status: debt.status === 'done' ? 'done' : (debt.status === 'doing' ? 'doing' : 'open'),
            at,
            // ★ 面板据此上色：>24h 标黄（warn）、>72h 标红（error）。
            severity: debtSeverity(debt, now),
            ageText: formatDebtAge(Math.max(0, Number(now) - at)),
            source: typeof debt.source === 'string' ? debt.source : 'model',
            check: typeof debt.check === 'string' ? debt.check : '',
            // ★ **结清留痕**（面板「已完结」区要显示：结清时间 / 谁结清的 / 原因）。
            //   已清的条目**也在**载荷里（服务端不做显示决策）—— 面板按 status 分区。
            settledAt: Number.isFinite(Number(debt.settledAt)) ? Number(debt.settledAt) : 0,
            settleHow: typeof debt.settleHow === 'string' ? debt.settleHow : '',
            settledBy: typeof debt.settledBy === 'string' ? debt.settledBy : '',
            settleReason: typeof debt.settleReason === 'string' ? debt.settleReason : '',
            // ★ 检索锚点（面板行内显示「会话 · 关键词 · 时间窗」；主代理拿它去搜原文）。
            anchor: buildAnchorPayload(debt.anchor),
        });
    }
    return out;
}

/**
 * 把锚点整理成面板 / 工具能直接用的形状（**逐项严查**：多一个字段都不给）。
 *
 * @param {any} anchor 锚点。
 * @returns {{sessionId: string, keywords: string[], timeFrom: number, timeTo: number, seq: number}}
 */
function buildAnchorPayload(anchor) {
    const source = anchor && typeof anchor === 'object' && !Array.isArray(anchor) ? anchor : {};
    const hints = (list, max) => {
        const out = [];
        for (const item of (Array.isArray(list) ? list : [])) {
            const text = typeof item === 'string' ? item.trim() : '';
            if (text === '') continue;
            const short = text.slice(0, 40);
            if (!out.includes(short)) out.push(short);
            if (out.length >= max) break;
        }
        return out;
    };
    const types = [];
    for (const item of (Array.isArray(source.eventTypes) ? source.eventTypes : [])) {
        const text = typeof item === 'string' ? item.trim() : '';
        if (text === '' || types.includes(text)) continue;
        types.push(text);
    }
    const seq = Number(source.seq);
    return {
        sessionId: typeof source.sessionId === 'string' ? source.sessionId : '',
        timeFrom: Number.isFinite(Number(source.timeFrom)) ? Number(source.timeFrom) : 0,
        timeTo: Number.isFinite(Number(source.timeTo)) ? Number(source.timeTo) : 0,
        eventTypes: types,
        toolName: typeof source.toolName === 'string' ? source.toolName : '',
        targetHints: hints(source.targetHints, 4),
        errorClass: typeof source.errorClass === 'string' ? source.errorClass : '',
        textHints: hints(source.textHints, 3),
        seq: Number.isFinite(seq) && seq > 0 ? Math.floor(seq) : 0,
    };
}

/**
 * 把**被豁免的**欠账整理成面板能直接显示的形状（**逐项严查**）。
 *
 * ★ 为什么单列一份：豁免过的欠账**不算未清**（不再阻塞完成 / 归档），
 *   但它**必须看得见** —— 谁豁免的、什么时候、为什么，一样都不能少；
 *   模型自己豁免的还要标成「待你确认」，不许和用户豁免混在一起。
 *   （豁免 ≠ 删除：账本里那条记录一直在，reopen 能回到未清。）
 *
 * @param {any[]} debts 归约后的欠账清单（含已清 / 已豁免的）。
 * @param {number} [now] 当前时刻。
 * @returns {Array<object>}
 */
export function buildWaivedDebtsPayload(debts, now = Date.now()) {
    const list = Array.isArray(debts) ? debts : [];
    const out = [];
    for (const debt of list) {
        if (!debt || typeof debt !== 'object' || Array.isArray(debt)) continue;
        const id = typeof debt.id === 'string' ? debt.id.trim() : '';
        const type = typeof debt.type === 'string' ? debt.type : '';
        // ★ 同一份放行名单（与上面那个 builder 口径一致，见 DEBT_PAYLOAD_KINDS）：
        //   「四类欠账 ∪ 异常提醒」。异常提醒的类型是 'anomaly'，不在四类里 ——
        //   照旧按 DEBT_KINDS 过滤的话它会被整条 continue 掉。
        if (id === '' || !DEBT_PAYLOAD_KINDS.includes(type)) continue;
        // ★ 只有**豁免**的（settleHow === 'waive'）才进这一份；普通清掉的仍不显示。
        if (debt.settleHow !== 'waive') continue;
        const waivedAt = Number(debt.waivedAt) || 0;
        const waivedBy = typeof debt.waivedBy === 'string' ? debt.waivedBy : '';
        out.push({
            id,
            type,
            sessionId: typeof debt.sessionId === 'string' ? debt.sessionId : '',
            content: typeof debt.content === 'string' ? debt.content : '',
            evidence: typeof debt.evidence === 'string' ? debt.evidence : '',
            waivedBy,
            // ★ 模型自己豁免的 → 待用户确认（不许和用户豁免混在一起）。
            waivePending: debt.waivePending === true,
            waivedAt,
            waivedAtText: waivedAt > 0 ? formatDebtAge(Math.max(0, Number(now) - waivedAt)) : '',
            // ★ 理由**可以是空的**（用户没写就是没写 —— 不许自动填一句假理由）。
            waiveReason: typeof debt.waiveReason === 'string' ? debt.waiveReason : '',
        });
    }
    return out;
}

/**
 * 组装状态响应体。
 *
 * ★ 人话附注在这里合并进 `entries[].plain`：
 *   台账原文（reason / to）**一个字不动** —— 那是审计证据；
 *   面板拿到 plain 就显示人话，没有 plain 就显示原文并标注「技术原文」。
 *
 * ★ `critic` 是二审的**已解析**状态（enabled / provider / model / …）：
 *   面板底部那行只读状态行从它取值 —— 面板仍是**纯只读消费者**，
 *   它自己不碰配置，也不给宿主写通道。
 *
 * @param {{sessionId: string, contract: object|null, revision: number, entries: any[], plainNotes?: Record<string, string>|null, critic?: any, nativeGoal?: any, nativeSync?: any, sources?: any, goalStatus?: any, align?: any}} input
 * @returns {{ok: true, sessionId: string, contract: object|null, revision: number, entries: any[], critic: object|null, nativeGoal: object|null, nativeSync: object|null, goalStatus: object, sources: object, align: object|null}}
 */
/**
 * 把「来源信息」整理成面板能直接用的表（**逐项严查**，形状不对就当「来源未知」）。
 *
 * ★ 形状：`{ "<会话 id>": { role, label, parentLabel }, … }`
 *   - `role`：`root`（主代理）/ `member`（子代理）/ `unknown`（拿不到，不许瞎猜）；
 *   - `label`：这个会话的显示名；
 *   - `parentLabel`：它**属于**哪个主代理（子代理才有；拿不到就是空串）。
 *
 * ★ 为什么要用 `Object.fromEntries` 建表：键来自会话 id（外部输入），
 *   自有属性不会触发 setter，也就不会污染原型；原型链上的键显式挡掉。
 *
 * @param {any} sources 原始来源信息（可能是 null / 数组 / 形状不对）。
 * @returns {Record<string, {role: string, label: string, parentLabel: string}>}
 */
export function buildSources(sources) {
    if (!sources || typeof sources !== 'object' || Array.isArray(sources)) return {};
    const entries = [];
    for (const [key, value] of Object.entries(sources)) {
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
        const id = String(key ?? '').trim();
        if (id === '') continue;
        if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
        const role = value.role === 'root' || value.role === 'member' ? value.role : 'unknown';
        entries.push([id, {
            role,
            label: typeof value.label === 'string' ? value.label : '',
            parentLabel: typeof value.parentLabel === 'string' ? value.parentLabel : '',
        }]);
    }
    return Object.fromEntries(entries);
}

/**
 * 看板目标的**状态**（面板顶部徽标的数据源）。
 *
 * ★ 两边都在（**不覆盖账本**）：
 *   - `boardState`：账本归约出来的状态（**权威** —— 看板自己记的）；
 *   - `nativeState`：原生目标（goals 服务）那边的 phase。
 *   面板能看出「这个状态是从哪边来的」（`source`），也能看出两边**不一致**。
 *
 * ★ 反向同步的判定（用户原话：「如果目标是完结了呢？也应该同步过来才对吧？」）：
 *   原生目标的 phase 变成 `complete` / `paused` / `blocked` 时，
 *   **看板显示的状态要跟着变**（不许继续显示「驱动已开」）。
 *   但账本里的记录**一个字都不改** —— 只改显示。
 *
 * @param {any} input
 *   `boardState`：账本归约出来的状态（active / complete / paused）。
 *   `nativeState`：原生目标的 phase（active / paused / blocked / complete / ''）。
 *   `at` / `reason` / `by`：账本里那条状态事件的时刻 / 原因 / 来源。
 * @returns {{state: string, boardState: string, nativeState: string, at: number|null, reason: string, by: string, source: 'ledger'|'native'}}
 */
export function buildGoalStatus(input) {
    const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    // ★★ 2026-11-25（用户报障：session-0f49fc3a「又完全没建目标和里程碑」）：
    //   **没有契约 ≠ 进行中。** 旧代码在 boardState 不是合法状态值时兜底成 'active'，
    //   而「一条 declare/amend 都没有」的会话正好就是这种情况（130 条台账全是
    //   action/brief/capture-sample，reduceGoalState 一个都不认）⇒ 面板显示「进行中」。
    //   ⇒ reduceGoalState 现在多返回一个 started：没见过 declare/amend 就是 false。
    //     started === false 时 state 固定为 'none'（**不是** GOAL_STATES 里的值，
    //     它表示「还没有目标」，不该混进账本白名单）。
    const notStarted = source.started === false;
    const boardState = notStarted
        ? 'none'
        : (GOAL_STATES.includes(source.boardState) ? source.boardState : 'active');
    const nativeState = ['active', 'paused', 'blocked', 'complete'].includes(source.nativeState)
        ? source.nativeState
        : '';
    let state = boardState;
    let origin = 'ledger';
    // ★ 反向同步：原生侧说了「结束 / 停住」→ 看板跟着显示。
    //   账本已经是「已完成」时**以账本为准**（它是权威记录）。
    //   ★ 但 none 态不参与：连目标都没有，谈不上「已完成 / 已暂停」。
    if (state !== 'complete' && state !== 'none') {
        if (nativeState === 'complete') {
            state = 'complete';
            origin = 'native';
        } else if (nativeState === 'paused' || nativeState === 'blocked') {
            state = 'paused';
            origin = 'native';
        }
    }
    const rawAt = source.at;
    const at = rawAt === null || rawAt === undefined
        ? null
        : (Number.isFinite(Number(rawAt)) ? Number(rawAt) : null);
    const reason = typeof source.reason === 'string' ? source.reason : '';
    const by = typeof source.by === 'string' && source.by.trim() !== '' ? source.by : 'unknown';
    return { state, boardState, nativeState, at, reason, by, source: origin };
}

/**
 * 插件根目录（**插件自己的**目录 —— 目标文档就落在 `<插件目录>/data/<目标id>/`）。
 *
 * ★ 从 `import.meta.url` 推（`src/state-route.js` 的上一级就是插件根）——
 *   与 `src/tools.js` 里 `PLUGIN_ROOT` **同一套算法**（写文档与读文档必须是同一个目录）。
 */
const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 目标执行文档的最大字节数（512KB）：超了截断，免得一个巨型文档把状态接口撑爆。 */
const EXEC_DOC_MAX_BYTES = 512 * 1024;

/** 文档太长时末尾补的这一行（面板上要能看出「这是截断过的」）。 */
export const EXEC_DOC_TRUNCATED_NOTICE = '（内容过长已截断）';

/**
 * 组装「目标执行文档」的下发内容（面板顶栏那两个按钮的数据源）。
 *
 * ★★ **读不到是常态，不是异常**：
 *   没有文档 / 插件根目录缺失 / 目标 id 不合法 / 读盘失败 ——
 *   一律返回 `{ exists: false, content: '', path: <预期的绝对路径> }`，**绝不抛错**。
 *   （抛错会把整个状态接口带崩 → 面板整块空白 —— 本仓已经吃过一次这种亏。）
 *
 * @param {string} goalId 目标 id（就是会话 id —— 与 `goalIdOf` 同一口径）。
 * @param {string} [pluginRoot] 插件根目录（不给就用本插件自己的目录）。
 * @returns {{exists: boolean, content: string, path: string}}
 */
export function buildExecDocPayload(goalId, pluginRoot = PLUGIN_ROOT) {
    const dir = goalDirPath(pluginRoot, goalId);
    const expectedPath = dir === '' ? '' : path.join(dir, EXEC_DOC_FILE_NAME);
    let raw = null;
    try {
        raw = readExecDoc(goalId, pluginRoot);
    } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        raw = null; // readExecDoc 自己不抛；这里只是双保险（绝不把异常穿出去）
    }
    if (typeof raw !== 'string') {
        return { exists: false, content: '', path: expectedPath };
    }
    let content = raw;
    try {
        const bytes = Buffer.byteLength(raw, 'utf8');
        if (bytes > EXEC_DOC_MAX_BYTES) {
            let cut = Buffer.from(raw, 'utf8').subarray(0, EXEC_DOC_MAX_BYTES).toString('utf8');
            // 截断可能把一个多字节字符劈成两半 → 尾巴那个替换字符去掉（不然面板上会出现「」）。
            if (cut.endsWith('\uFFFD')) cut = cut.slice(0, -1);
            content = `${cut}\n${EXEC_DOC_TRUNCATED_NOTICE}`;
        }
    } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        content = raw; // 量长度失败就原样下发（不许因为量长度把文档丢了）
    }
    return { exists: true, content, path: expectedPath };
}

/**
 * 把「目标执行文档」这一段整理成**面板能直接用**的形状。
 *
 * ★ 调用方显式给了 `execDoc` 就用给的（测试与将来的别的数据源都能塞进来）；
 *   没给 → 按会话 id 从磁盘读（读不到就是「没有」，不抛错）。
 *
 * @param {any} explicit 调用方给的 execDoc（可以是 null / undefined / 形状不对）。
 * @param {string} sessionId 会话 id（= 目标 id）。
 * @param {string} [pluginRoot] 插件根目录。
 * @returns {{exists: boolean, content: string, path: string}}
 */
export function normalizeExecDocPayload(explicit, sessionId, pluginRoot = PLUGIN_ROOT) {
    if (explicit !== null && typeof explicit === 'object' && !Array.isArray(explicit)) {
        return {
            exists: explicit.exists === true,
            content: typeof explicit.content === 'string' ? explicit.content : '',
            path: typeof explicit.path === 'string' ? explicit.path : '',
        };
    }
    try {
        return buildExecDocPayload(typeof sessionId === 'string' ? sessionId : '', pluginRoot);
    } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        return { exists: false, content: '', path: '' };
    }
}

/**
 * 解析面板送来的「强制打断」三个检测器（**逐项校验：非法的就忽略那一项**）。
 *
 * ★ 口径（与其它字段同一套「没送就沿用现值」）：
 *   · `enabled`：**只认布尔**（`'false'` / `0` / `null` 一律不算）；
 *   · `max`：**必须是 1~10 的整数**（超范围 / 小数 / 空串 → 忽略这一项，沿用现值）；
 *   · 面板**没送**某个检测器 → 沿用当前值（当前值也没有 → 用默认值 6 / 3 / 6）；
 *   · **绝不抛错**：整个 `interrupt` 不是对象 → 三个检测器全部沿用现值。
 *
 * ★ 为什么**返回三个**检测器（而不是只返回面板送来的那几个）：
 *   存下去的是**整份** interrupt —— 少一个键就等于把那一项悄悄清空
 *   （用户配的「循环检测 5 次」会被一次无关的保存抹成默认）。
 *
 * @param {unknown} rawInterrupt 面板送来的 `interrupt` 值。
 * @param {unknown} currentInterrupt 当前生效的 `interrupt` 值（可为 null）。
 * @returns {{ [key: string]: { enabled: boolean, max: number } }} 三个检测器的生效值。
 */
export function parseInterruptPatch(rawInterrupt, currentInterrupt = null) {
    const defaults = DEFAULT_STUCK_CONFIG.interrupt;
    const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
    const raw = isPlainObject(rawInterrupt) ? rawInterrupt : {};
    const current = isPlainObject(currentInterrupt) ? currentInterrupt : {};
    const out = {};
    for (const kind of INTERRUPT_KINDS) {
        const def = defaults[kind] ?? { enabled: true, max: 1 };
        const currentOne = isPlainObject(current[kind]) ? current[kind] : {};
        const rawOne = isPlainObject(raw[kind]) ? raw[kind] : null;
        // ★ 基准 = 当前值（当前值也没有 → 用默认值）。
        const currentEnabled = currentOne.enabled === undefined ? def.enabled !== false : currentOne.enabled !== false;
        const currentMax = Number(currentOne.max);
        // ★ 2026-11-28：上限**按 kind 取** —— 文本重复走 MAX_TEXT_REPEAT_THRESHOLD(100)，
        //   其余两类仍走 MAX_STUCK_THRESHOLD(10)（照抄 src/stuck.js 的写法，两边口径一致）。
        //   ★ 漏了这条分支的后果：界面下拉能选 15/50/75/100，存进去却被钳掉回落默认值
        //     （改了等于没改 —— 界面选对了、存进去是错的）。
        const upper = kind === 'textRepeat' ? MAX_TEXT_REPEAT_THRESHOLD : MAX_STUCK_THRESHOLD;
        const baseMax = Number.isInteger(currentMax)
            && currentMax >= MIN_STUCK_THRESHOLD && currentMax <= upper
            ? currentMax
            : Number(def.max);
        const next = { enabled: currentEnabled, max: baseMax };
        if (rawOne !== null) {
            // ★ 面板送了的这一项才覆盖；**非法的忽略这一项**（不报错、不影响别的检测器）。
            if (typeof rawOne.enabled === 'boolean') next.enabled = rawOne.enabled;
            const rawMax = typeof rawOne.max === 'number'
                ? rawOne.max
                : (typeof rawOne.max === 'string' && rawOne.max.trim() !== '' ? Number(rawOne.max) : NaN);
            if (Number.isInteger(rawMax)
                && rawMax >= MIN_STUCK_THRESHOLD && rawMax <= upper) {
                next.max = rawMax;
            }
        }
        out[kind] = next;
    }
    return out;
}

/**
 * 取「待答问题」的标题（面板/摘要用）。
 *
 * ★ 规则与 src/projection.js 的 `pendingTitleOf` **逐字一致**：
 *   取第一条有正文的那个问题的 `question`；没有正文就退到它的 `header`；
 *   再没有就是空串。**不取时间、不取顺序号** ⇒ 同一个状态永远算出同一个标题。
 *
 * ★ 为什么这里**再写一份**（而不是从 projection.js import）：
 *   依赖方向是 `projection.js → state-route.js`（投影要用 buildStatePayload），
 *   反过来 import 就成了**环** —— 本仓有 test/no-circular-import.test.mjs 守着，
 *   环一回来当场变红。所以这份是**镜像**：改投影那边时这两处要一起改。
 *
 * @param {unknown} questions 问题数组。
 * @returns {string} 标题（可能是空串）。
 */
function pendingTitleOf(questions) {
    if (!Array.isArray(questions)) return '';
    for (const one of questions) {
        if (!one || typeof one !== 'object') continue;
        if (typeof one.question === 'string' && one.question !== '') return one.question;
        if (typeof one.header === 'string' && one.header !== '') return one.header;
    }
    return '';
}

/**
 * 把「待答问题清单」归一成面板要用的形状（**纯函数**）。
 *
 * ★ 形状与 src/projection.js 的 `pendingSummaryOf` 一致（客户端
 *   `formatPendingQuestionsView` 按这个形状读）：每条 `{ callId, status, title, questions }`。
 * ★ **一个字的时间都不带**（`at` / `ageText` 之类一律不许进来）：
 *   带派生时间的话每次读都不一样 ⇒ 客户端会一直重渲染。
 * ★ 题目数组是**原样副本**（一字不改、不裁剪、不补键）—— 答题界面靠它画题。
 *
 * @param {unknown} raw 待答清单（数组；也认 `{ pending: [...] }` 这种已归一过的形状）。
 * @returns {{pendingCount: number, pending: Array<{callId: string, status: string, title: string, questions: any[]}>}}
 */
function buildPendingQuestionsPayload(raw) {
    const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.pending) ? raw.pending : []);
    const pending = [];
    for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const questions = Array.isArray(item.questions) ? item.questions.slice() : [];
        pending.push({
            callId: String(item.callId ?? ''),
            status: String(item.status ?? 'pending'),
            title: pendingTitleOf(questions),
            questions,
        });
    }
    return { pendingCount: pending.length, pending };
}

export function buildStatePayload({ sessionId, contract, revision, entries, plainNotes, recalls, injectionToggles, injectionAudit, critic, stuck, nativeGoal, nativeSync, sources, goalStatus, align, debts, now, goalChangePending, goalGateDebug, contractStale, approvalPending, execDoc, pluginRoot, pending, onboarding, criticUnreviewed, visibleEntries, entryTotal, entriesTruncated, entryLimit } = {}) {
    // ★★★ T3（回包瘦身）：**派生字段一律按全量算**，只有 `entries` 字段被裁剪。
    //   `allEntries` = 全量条目（派生字段的数据源）；
    //   `visibleEntries` = 调用方裁好的那一份（回给面板的那一份）。
    //   ★ 为什么必须分开：轮次流水 / 目标卡 / 未完结清单 / 拦截留痕 / 召回记录
    //     都是**从全量历史归约**出来的 —— 拿裁剪后的 200 条去算，
    //     面板会少算轮次、丢掉老的目标卡（这是本单最容易踩的坑）。
    const allEntries = Array.isArray(entries) ? entries : [];
    // ★ 回包里的 `entries`：调用方传了裁剪后那一份就用它（没有就回全量 —— 老行为）。
    let visible = Array.isArray(visibleEntries) ? visibleEntries : allEntries;
    // ★ 调用方没给裁剪结果、但给了 `entryLimit` → 这里自己裁（纯函数，方便单测）。
    if (!Array.isArray(visibleEntries) && entryLimit !== undefined) {
        visible = trimEntriesToLimit(allEntries, entryLimit).entries;
    }
    // ★ 每条欠账都带上**它属于哪个会话**（`ledger.debts()` 归约出来的欠账不带这一列）：
    //   面板要按会话写回（勾掉 / 豁免 / 撤销豁免）—— 少了这一列，客户端拿到的
    //   会话 id 是空串 → 写回函数提前 return → 「点了没反应」且界面毫无提示。
    const owned = (Array.isArray(debts) ? debts : []).map((debt) => {
        if (!debt || typeof debt !== 'object') return debt;
        const own = typeof debt.sessionId === 'string' ? debt.sessionId : '';
        if (own !== '') return debt;
        return { ...debt, sessionId: typeof sessionId === 'string' ? sessionId : '' };
    });
    return {
        ok: true,
        sessionId: typeof sessionId === 'string' ? sessionId : '',
        contract: contract ?? null,
        revision: Number.isFinite(Number(revision)) ? Number(revision) : 0,
        // ★ 回给面板的条目（**可以是被裁过的最近 N 条**）。
        entries: mergePlainNotes(Array.isArray(visible) ? visible : [], plainNotes),
        // ★★★ T3：全量条数 + 「是不是裁过」（面板据此显示「只给了最近 N 条，共 M 条」）。
        //   ★ 缺省兜底：`entryTotal` = 全量条数、`entriesTruncated` = 「没裁过」。
        entryTotal: Number.isFinite(Number(entryTotal)) ? Number(entryTotal) : allEntries.length,
        // ★★★ t12（t8 审查 B1）：**验收完成度按全量算**（`entries` 被裁也不影响）。
        //   ★ 客户端（横幅 / 面板 / 进度条）有它就用它；字段缺失 ⇒ 退回本地归约（老服务端）。
        //   ★ 与「派生字段一律按全量算」这条口径一致 —— 它不是从 visible 归约出来的。
        acceptanceProgress: buildAcceptanceProgress(allEntries, contract),
        entriesTruncated: typeof entriesTruncated === 'boolean'
            ? entriesTruncated
            : (Array.isArray(visible) ? visible.length !== allEntries.length : false),
        // ★★ v5（P2-2）：召回记录（按线索召回的流水；没有就是空数组）。
        //   ★ **入参加一个字段必须同时写进返回值** —— 只加入参不写返回，字段就永远到不了面板。
        recalls: Array.isArray(recalls) ? recalls : [],
        // ★★ v5（P3-3）：**按类开关**（设置页读它；默认按 v5 处置表）。
        injectionToggles: injectionToggles && typeof injectionToggles === 'object' && !Array.isArray(injectionToggles)
            ? { ...injectionToggles }
            : {},
        // ★★ v5（P3-3）：**注入审计**（最近若干条；面板「注入记录」读它）。
        injectionAudit: Array.isArray(injectionAudit) ? injectionAudit : [],
        // ★ 欠账清单（面板「欠账清单」子页的数据源）：已清的**也在**里面，
        //   由面板决定只显示未清的那些（服务端不做显示决策）。
        debts: buildDebtsPayload(owned, Number.isFinite(Number(now)) ? Number(now) : Date.now()),
        // ★★★ t80：轮次流水（面板「轮次」区的数据源，不新增工具名）。
        //   ★★★ T3：按**全量**条目算（不是裁剪后那一份）。
        rounds: buildRoundsPayload(allEntries),
        // ★★ t84：自动目标卡（最后一张，模型抽的四字段 + 代码算的 objective/doing/done/next）。
        //   没有卡就是 null（面板显示「还没生成」）。
        //   ★★★ T3：按**全量**条目算（裁剪后那 200 条里可能根本没有卡条目）。
        card: reduceGoalCard(allEntries),
        // ★★ t84：未完结（新想法）事项（按 id 取最后一条状态；已处理的不再显示）。
        //   ★★★ T3：按**全量**条目算。
        queue: reduceGoalQueue(allEntries),
        // ★ 被豁免的欠账**单列一份**（谁豁免的 / 什么时候 / 为什么；模型豁免的标「待你确认」）。
        waived: buildWaivedDebtsPayload(owned, Number.isFinite(Number(now)) ? Number(now) : Date.now()),
        // ★ 「两个出口被拦」的留痕（归档被拦 / 标完成被拒）：面板上要看得见。
        //   ★★★ T3：按**全量**条目算。
        blocks: buildBlockNotices(allEntries),
        // 二审状态：形状不对就当「没有」（面板据此显示占位，不崩）。
        critic: critic && typeof critic === 'object' && !Array.isArray(critic)
            ? { ...critic }
            : null,
        // ★ 轮次控制配置（「设置」子页签那张卡片读它）：形状不对就当「没有」。
        //   注意：**入参加一个字段必须同时写进返回值** —— 只加入参不写返回，
        //   字段就永远到不了面板（本仓 2026-11-06 踩过：「字段加了、接口一直没有」）。
        stuck: stuck && typeof stuck === 'object' && !Array.isArray(stuck)
            ? { ...stuck }
            : null,
        // 原生目标（goals 服务）的状态：没有就是 null（面板整段不渲染，不是显示空值）。
        // ★★ 2026-11-23（用户报障「目标已完成，横幅按钮还写已同步 · 推进中」）：
        //   goals 服务那边的原生目标状态键叫 **`phase`**（tools.js readState 的形状：
        //   { phase, activation, roundsStarted, revision, objective, maxGoalRounds, id }），
        //   而**客户端按钮读的是 `state` / `status`**（client.js formatSyncButtonState）——
        //   两边键名对不上 ⇒ 真机上「原生目标已收尾（phase=complete）」这个事实
        //   **根本传不到按钮判定**（nativeDone / nativePaused 恒为 false），
        //   按钮只剩账本状态可看 ⇒ 账本在 complete 之后被 amend 重开时就一直写「推进中」。
        //   ⇒ 这里把 phase **同时以 `state` 的名字**带出去（两个键都在：
        //   读 phase 的老消费者一点不受影响，读 state/status 的也能拿到真值）。
        nativeGoal: nativeGoal && typeof nativeGoal === 'object' && !Array.isArray(nativeGoal)
            ? {
                ...nativeGoal,
                state: typeof nativeGoal.state === 'string'
                    ? nativeGoal.state
                    : (typeof nativeGoal.phase === 'string' ? nativeGoal.phase : ''),
            }
            : null,
        // 会话级同步开关：按钮三态的数据源（enabled / source / available）。
        nativeSync: nativeSync && typeof nativeSync === 'object' && !Array.isArray(nativeSync)
            ? { ...nativeSync }
            : null,
        // ★ 看板目标状态（进行中 / 已完成 / 已暂停）：账本归约 + 原生侧反向同步。
        goalStatus: buildGoalStatus(goalStatus),
        // ★★★ t32 中-4：「申请完成、等你确认」的**服务端全量权威标志**（布尔）。
        //   ★ 从**全量** allEntries（按全量账本归约，不受面板只回最近 200 条的裁剪影响）算，
        //     与 ledger.completionRequestOf 同一把尺（最新一条完成申请是 pending ⇒ true）。
        //   ★ 客户端（按钮 awaiting 态 / 面板「等你确认完成」那句）优先读它；
        //     老服务端没这个字段时客户端才退回扫 entries（可能被裁剪）。
        completionPending: completionRequestOf(allEntries).pending === true,
        // ★ 来源信息（会话 id → { role, label, parentLabel }）：
        //   面板据此把**主代理 / 子代理分层**显示（子代理缩进 + 标注「属于：xxx」）。
        sources: buildSources(sources),
        // ★ 对齐诊断读数（客户端量出来的）：净化后回给面板 ——
        //   队长在两个会话里各读一次就能核对「按钮左边缘 = 输入框左边缘」。
        align: normalizeAlignReadout(align),
        // ★ 目标变更闸：待我点头的变更 + 诊断读数。
        //   ★ 这两个字段**必须在这里显式写出来**：路由是把它们当**入参**传进来的，
        //     而本函数只拷贝白名单字段 —— 少这一行，参数就进了函数、没进响应
        //     （2026-11-06 就是这样：字段「加了」，接口却一直没有，白查了三轮）。
        goalChangePending: goalChangePending ?? null,
        goalGateDebug: goalGateDebug ?? null,
        // ★★ t4：审批卡片的「待拍板」条目（**面板按这个字段名读**）：
        //   没有待拍板 → null（面板就不显示那张卡）。
        approvalPending: approvalPending ?? null,
        // ★★ 待答问题清单（客户端「还有 N 个问题」的那两个键：pendingCount + pending）。
        //   数据来自新回调 `listPendingQuestions(sessionId)`（路由那边取，这里只收数据）。
        //   ★ **只有显式传了 pending 才带这两个键** ——
        //     投影那条路（src/projection.js 的 readGoalContractState）**故意不传**：
        //     它的载荷一个字都不许变（投影的 wire 视图在「没有待答问题」时直接把载荷
        //     当视图返回；载荷里多了这两个键，客户端就会误判「这份数据说得了待答的事」
        //     ⇒ 面板挂载时那条兜底取数的路会被跳过 ⇒ 真机上「还有 N 个问题」出不来）。
        ...(pending === undefined ? {} : buildPendingQuestionsPayload(pending)),
        // ★★ 首次引导「该不该弹」（客户端那一次性的引导卡读它）。
        //   判据由**服务端**算（见 src/index.js 的 onboardingState 回调）：
        //   ① `onboarding.json` 不存在 / `seen` 不为 true；
        //   ② 且抽取模型那一路**从没被用户单独配过**（critic-config.json 里没有 routeExtract）。
        //   两个条件都满足才是 true。
        //   ★ 与 pending **同一口径**：**只有显式传了才带这两个键** ——
        //     投影那条路（src/projection.js 的 readGoalContractState）**故意不传**：
        //     它的载荷一个字都不许变。
        ...(onboarding === undefined ? {} : { onboarding: normalizeOnboardingPayload(onboarding) }),
        // ★★ 二审「最近一次为什么没评审」（前端要看得见，否则用户以为审过了）。
        //   `reason` 只有四个取值：disabled / unavailable / timeout / invalid-output；
        //   正常评审过就是 null。形状永远是 `{ reason, at }`。
        ...(criticUnreviewed === undefined ? {} : { criticUnreviewed: normalizeCriticUnreviewedPayload(criticUnreviewed) }),
        // ★ 契约保鲜（第⑦条）：用户发过话但还没对账 → 面板亮红。
        //   判据来自账本里的自动欠账（kind=owe、source=auto、内容含「契约对账」），
        //   所以它是**纯数据推导**，不依赖内存状态（重启后仍在）。
        // ★ 契约保鲜（第⑦条）：显式传了就用传的，否则从 debts 推 ——
        //   「有未清的【契约对账】自动欠账」= 用户发过话但还没对账 = 契约可能过期。
        //   ★ 推导放在这个纯函数里而不是调用处：调用处推的话这里测不到（我第一次就放错了）。
        contractStale: contractStale ?? ((Array.isArray(debts) ? debts : []).some((d) => String(d?.status ?? '') !== 'done'
            && String(d?.content ?? '').includes('用户发过话，但没有对目标契约做对账')) ? 'pending' : null),
        // ★★ 「目标执行文档」（面板顶栏「目标执行文档」按钮的数据源）。
        //   ★ 形状永远是 `{ exists, content, path }` —— **读不到不是异常**，
        //     读不到就返回 `{ exists: false, content: '', path: <预期路径> }`。
        //   ★ 为什么必须由服务端下发：面板跑在浏览器里，**读不了磁盘**。
        execDoc: normalizeExecDocPayload(execDoc, sessionId, pluginRoot),
    };
}

/**
 * 建一个只读状态路由的 handler（纯逻辑，容易单测）。
 *
 * @param {{ledger: any, isKnownSession?: (sessionId: string) => boolean|Promise<boolean>, logger?: any, stateDir?: string, plainNotes?: Record<string, string>|(() => Record<string, string>), critic?: any, nativeGoalState?: (sessionId: string, objective: string) => any, onNativeMismatch?: (info: any) => void}} deps
 *   `stateDir`：插件状态目录（人话附注 `<stateDir>/plain-notes.json` 在这里）。
 *   `plainNotes`：直接给附注表，或给一个取附注表的函数（测试用；抛错也只降级）。
 *   `nativeGoalState`：取原生目标当前状态的函数（**只读**；抛错只降级）。
 *   `onNativeMismatch`：反向不一致时的回调（用来留痕；抛错只降级）。
 *   `syncNativeGoal`：**真正建/改原生目标**的函数（`sync({agentId, objective})`）——
 *     开关打开时写路由会调它，让原生目标横幅**当场**出现。
 * @returns {(req: any, res: any) => Promise<any>}
 */
export function createStateRouteHandler({
    ledger,
    isKnownSession,
    logger = console,
    stateDir = '',
    plainNotes = null,
    critic = null,
    // ★ 轮次控制配置（面板「设置」子页签读它）：可以是函数（每次请求取最新值）。
    stuck = null,
    nativeGoalState = null,
    onNativeMismatch = null,
    // ★ 目标变更闸（2026-11-06）：面板读「有没有在等我点头的变更」。
    //   ★ 宿主的 `{kind:'ask'}` 在本机会话（审批策略 never）会被**确定性判成 rejected**，
    //     用户看不到卡片 —— 所以这件事走插件自己的话术。
    //   ★★★ t159（F14）：那条「点面板按钮 → 记一条许可」的写侧**已按 §16 删除**（连名字一起）——
    //     面板按钮 2026-11-24 就撤了，一个发送方都没有；放行只走「用户在对话里发话」。
    goalChangePending = null,
    // ★★ t4：审批卡片的两条通道（读「待拍板」条目 / 写回用户的两种选择）。
    //   ★ 这两个回调由 registerStateRoute 从**插件自己的服务**上接过来
    //     （服务是 t2 挂在 ctx 上的那个 goalContract 服务；这里不 import index.js —— 那是单向依赖）。
    //   approvalPending：`(sessionId) => 待拍板条目 | null`（面板载荷的 approvalPending 字段）。
    //   allowApprovalDecision：`(sessionId, choice) => {ok, pending, …}`（记录这次拍板）。
    approvalPending = null,
    allowApprovalDecision = null,
    // ★★ 待答问题的答案写回（t5）：把答案用 agent.steer 送回模型。
    //   签名：`(sessionId, callId, answers) => {ok: boolean, error?: string}`
    //   —— **不抛**（抛出来会打穿路由）；失败一律回 {ok:false, error:'<中文原因>'}。
    answerGoalQuestion = null,
    // ★★ 待答问题清单（**只读**，面板「还有 N 个问题」的那两个键的数据源）。
    //   签名：`(sessionId) => Array<{callId, status, questions}>`（也可以是 Promise）。
    //   ★ **不抛**：抛出来会打穿整条状态路由 —— 读不到就当「没有待答问题」
    //     （路由照常回 200 + `pendingCount: 0` / `pending: []`）。
    listPendingQuestions = null,
    // ★ 闸的诊断读数（只读）：真机上判断「自动续轮算不算用户发话」靠它。
    goalGateDebug = null,
    syncStore = null,
    syncNativeGoal = null,
    describeSession = null,
    listRelatedSessions = null,
    updateCriticConfig = null,
    // ★ 写轮次控制配置（面板「设置」页保存时调它）：成功返回改完后的状态，失败返回 null。
    updateStuckConfig = null,
    // ★ 读模型清单的函数（宿主侧惰性解析 ctx.llm 后调它）。
    //   读不到 / 抛错 → 路由回 200 + 空清单 + error=llm-unavailable（**不抛**）。
    modelCatalog = null,
    // ★ 欠账写回的处理函数（面板勾掉 / 新增）。
    //   签名：`(action) => Promise<{ok: boolean, error?: string, debts?: any[], debtId?: string}>`
    //   —— action = `{sessionId, op: 'add'|'settle', …}`（字段已由 parseDebtRequestBody 严查过）。
    applyDebtAction = null,
    // ★ 读**所有会话**的欠账（左侧栏那页用）。
    //   签名：`() => Promise<Array<object>>`（每条带 sessionId）。
    listAllDebts = null,
    // ★ 「定位」：按欠账的分维度锚点检索这个会话的事件。
    //   签名：`(input) => Promise<{ok: boolean, error?: string, candidates: Array<object>}>`
    //   （input = {sessionId, debtId}；只读，不改账本）。
    locateDebt = null,
    // ★★ 首次引导「该不该弹」（只读）：载荷里的 `onboarding` 键的数据源。
    //   签名：`() => { shouldShow: boolean, seen: boolean, seenAt: number }`（也可以是 Promise）。
    //   ★ **不抛**：抛出来会打穿整条状态路由 —— 读不到就当「不弹」。
    onboardingState = null,
    // ★★ 二审「最近一次为什么没评审」（只读）：载荷里的 `criticUnreviewed` 键的数据源。
    //   签名：`() => { reason: string|null, at: number }`（也可以是 Promise）。
    //   ★ **不抛**：读不到就当「没有未评审」（= 正常评审过）。
    criticUnreviewed = null,
    // ★★ t31：检测模式**热切换之后**的通知（把「状态真变了」走既有投影事件告诉面板）。
    //   签名：`(sessionId, mode) => Promise<void> | void`；**不抛**（失败只降级，不影响切换）。
    onSentinelModeChanged = null,
} = {}) {
    if (!ledger || typeof ledger.read !== 'function') {
        throw new Error('状态路由需要一个账本（ledger）');
    }
    /**
     * 每个会话**最近一次**同步的真实结果（内存里；重启后清空）。
     *
     * ★ 为什么要有它：开关本身只说明「要不要同步」，说明不了「到底成没成」。
     *   用户真机反馈的原话就是这一条 ——「我点了同步目标，它就直接显示已同步，
     *   它不会挂一个 DSH 原生的目标横幅出来」。所以这里把**真实结果**记下来，
     *   状态路由回给面板时一并带上，面板据此显示真实原因（不许假称已同步）。
     *
     * @type {Map<string, {status: string, reason: string, message: string}>}
     */
    const lastSyncOutcomes = new Map();
    /**
     * 取一个会话的**来源信息**（**容错**：取不到就标「来源未知」，绝不瞎猜）。
     *
     * ★ 为什么要有它：面板要把**主代理 / 子代理分层**显示（子代理缩进 +
     *   标注「属于：<主代理>」），就得知道每条台账记录是**哪个会话**写的、
     *   那个会话是主代理还是子代理、它属于谁。
     * ★ 归属信息拿不到（宿主 agents 服务不可用、会话已归档、子代理已结束）
     *   → 一律标 `unknown`，**不许猜**（面板据此显示「来源未知」）。
     *
     * @param {string} sessionId 会话 id。
     * @returns {{role: 'root'|'member'|'unknown', label: string, parentLabel: string}}
     */
    const describeSessionSafe = (sessionId) => {
        const id = typeof sessionId === 'string' ? sessionId.trim() : '';
        const unknown = { role: 'unknown', label: '', parentLabel: '' };
        if (id === '') return unknown;
        try {
            const value = typeof describeSession === 'function' ? describeSession(id) : null;
            if (!value || typeof value !== 'object' || Array.isArray(value)) return unknown;
            const role = value.role === 'root' || value.role === 'member' ? value.role : 'unknown';
            return {
                role,
                label: typeof value.label === 'string' ? value.label : '',
                parentLabel: typeof value.parentLabel === 'string' ? value.parentLabel : '',
            };
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            logger?.warn?.(
                `[dsh-goal-contract] 会话来源信息读取失败（按「来源未知」处理）: ${error?.message ?? error}`,
            );
            return unknown;
        }
    };
    /**
     * 取这个会话的**相关会话**（父会话 / 子会话）—— 面板要把它们分层显示。
     *
     * ★ 取不到就当「没有相关会话」（只显示本会话的记录，不报错）。
     *
     * @param {string} sessionId 会话 id。
     * @returns {string[]} 相关会话 id（去重、去掉自己）。
     */
    const listRelatedSessionsSafe = (sessionId) => {
        const id = typeof sessionId === 'string' ? sessionId.trim() : '';
        if (id === '') return [];
        try {
            if (typeof listRelatedSessions !== 'function') return [];
            const value = listRelatedSessions(id);
            if (!Array.isArray(value)) return [];
            const out = [];
            for (const item of value) {
                const other = typeof item === 'string' ? item.trim() : '';
                if (other === '' || other === id || out.includes(other)) continue;
                out.push(other);
            }
            return out;
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空数组（降级）
            logger?.warn?.(
                `[dsh-goal-contract] 相关会话解析失败（按「没有相关会话」处理）: ${error?.message ?? error}`,
            );
            return [];
        }
    };
    /**
     * 取二审状态（**容错**：任何形状不对 / 取不到都当「没有」）。
     *
     * @returns {object|null}
     */
    const loadCritic = () => {
        try {
            const value = typeof critic === 'function' ? critic() : critic;
            return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
            logger?.warn?.(
                `[dsh-goal-contract] 二审状态读取失败（按没有处理）: ${error?.message ?? error}`,
            );
            return null;
        }
    };
    /**
     * 「首次引导状态**写不进去**」这件事记下来了没有（task-175）。
     *
     * ★ 为什么要有它：写失败 ⇒ 客户端点的「我看过了」**没被记住** ⇒
     *   下一次读载荷还是「没看过」⇒ 客户端会**一直弹**、而且**永远标不掉**
     *   （写都写不进去，标了也没用）⇒ 异常时最该做的是**别弹**。
     * ★ 只在本进程内存里（**不落盘**、不进会话日志）：这是「这一轮的状态」，
     *   不是账本；写成功一次就清掉。
     */
    let onboardingWriteFailed = false;
    /**
     * 读「首次引导该不该弹」（**容错**：读不到就当「不弹」，**绝不抛**）。
     *
     * ★ 抛出来会打穿整条状态路由 —— 引导读不出来不是致命错误。
     * ★★ task-175：**写失败过 ⇒ 载荷里的 `shouldShow` 一律 false**
     *   （否则客户端会一直弹、而且永远标不掉）。
     *
     * @returns {Promise<object|null>}
     */
    const loadOnboarding = async () => {
        try {
            const value = typeof onboardingState === 'function'
                ? await onboardingState()
                : await onboardingState;
            const payload = value && typeof value === 'object' && !Array.isArray(value) ? { ...value } : null;
            if (payload && onboardingWriteFailed === true) {
                return { ...payload, shouldShow: false };
            }
            return payload;
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
            logger?.warn?.(
                `[dsh-goal-contract] 首次引导状态读取失败（按不弹处理）: ${error?.message ?? error}`,
            );
            return null;
        }
    };
    /**
     * 读「二审最近一次为什么没评审」（**容错**：读不到就当「没有未评审」，**绝不抛**）。
     *
     * @returns {Promise<object|null>}
     */
    const loadCriticUnreviewed = async () => {
        try {
            const value = typeof criticUnreviewed === 'function'
                ? await criticUnreviewed()
                : await criticUnreviewed;
            return value && typeof value === 'object' && !Array.isArray(value) ? { ...value } : null;
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
            logger?.warn?.(
                `[dsh-goal-contract] 二审未评审原因读取失败（按没有处理）: ${error?.message ?? error}`,
            );
            return null;
        }
    };
    // ★ 轮次控制配置：与 loadCritic 同一形状（可以是函数，每次请求取最新值）。
    const loadStuck = () => {
        try {
            const value = typeof stuck === 'function' ? stuck() : stuck;
            return value && typeof value === 'object' && !Array.isArray(value) ? { ...value } : null;
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
            logger?.warn?.(
                `[dsh-goal-contract] 轮次控制配置读取失败（按没有处理）: ${error?.message ?? error}`,
            );
            return null;
        }
    };
    /**
     * 取这个会话的**待答问题清单**（**容错**：读不到 / 抛错都当「没有」）。
     *
     * ★ 这一环是**只读旁路**：它挂了不该让整条状态路由 500 ——
     *   面板的其它数据（契约、台账、欠账）还在。所以回调抛错只降级成空清单。
     * ★ 回调没接上（null）也一样：空清单（面板就当「没有待答问题」）。
     *
     * @param {string} sessionId 会话 id。
     * @returns {Promise<any[]>} 待答清单（读不到 → 空数组）。
     */
    const loadPendingQuestions = async (sessionId) => {
        if (typeof listPendingQuestions !== 'function') return [];
        try {
            const value = await listPendingQuestions(sessionId);
            return Array.isArray(value) ? value : [];
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空数组（降级）
            logger?.warn?.(
                `[dsh-goal-contract] 待答问题清单读取失败（按没有处理）: ${error?.message ?? error}`,
            );
            return [];
        }
    };
    /**
     * 取原生目标的当前状态（**只读**；取不到就是 null → 面板整段不渲染）。
     *
     * @param {string} sessionId
     * @param {string} objective 看板契约的 objective（用来做反向比较）。
     * @returns {object|null}
     */
    const loadNativeGoal = (sessionId, objective) => {
        if (typeof nativeGoalState !== 'function') return null;
        try {
            const value = nativeGoalState(sessionId, objective);
            return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
            logger?.warn?.(
                `[dsh-goal-contract] 原生目标状态读取失败（按没有处理）: ${error?.message ?? error}`,
            );
            return null;
        }
    };
    /**
     * 取人话附注（**任何失败都只降级**，绝不让状态路由抛穿）。
     *
     * @returns {Record<string, string>}
     */
    const loadPlainNotes = () => {
        try {
            if (typeof plainNotes === 'function') {
                const loaded = plainNotes();
                return loaded && typeof loaded === 'object' && !Array.isArray(loaded) ? loaded : {};
            }
            if (plainNotes && typeof plainNotes === 'object' && !Array.isArray(plainNotes)) {
                return plainNotes;
            }
            return readPlainNotes(plainNotesPath(stateDir), { logger });
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空对象（降级）
            logger?.warn?.(
                `[dsh-goal-contract] 人话附注读取失败（按没有附注处理）: ${error?.message ?? error}`,
            );
            return {};
        }
    };
    /**
     * 取召回状态（**任何失败都只降级**，绝不让状态路由抛穿）。
     *
     * @returns {{surfaced: Record<string, any[]>, recalls: any[], due: {enabled: boolean, intervalMs: number}}}
     */
    const loadRecallState = () => {
        try {
            return readNoteRecallState(noteRecallPath(stateDir), { logger });
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            logger?.warn?.(
                `[dsh-goal-contract] 召回状态读取失败（按没有召回处理）: ${error?.message ?? error}`,
            );
            return { surfaced: {}, recalls: [], due: { enabled: false, intervalMs: 60000 } };
        }
    };
    /**
     * 开关打开后**真的**去建 / 改原生目标（横幅当场出现）。
     *
     * ★ 三条硬规矩（一条都不许打折）：
     *   1. **账本里没有目标 → 不许造空目标**（跳过，并把「还没声明目标」如实说出去）；
     *   2. **建不成要如实说**（降级也要把原因透出去，不许假称已同步）；
     *   3. **失败不许连累开关写入**（开关照常写成功，HTTP 仍 200）。
     *
     * ★ 判定「建 / 改 / 改并恢复」用 tools.js 里现成的那套（planNativeGoalAction），
     *   这里**不另写一套** —— 两套判定迟早会打架。
     *
     * @param {string} sessionId 会话 id（= 原生目标的 agentId）。
     * @returns {Promise<{status: string, reason: string, message: string}>}
     */
    const syncNativeGoalNow = async (sessionId) => {
        if (typeof syncNativeGoal !== 'function') {
            logger?.warn?.('[dsh-goal-contract] 原生目标同步通道不可用（开关照常写成功，如实回报降级）');
            return describeNativeSyncOutcome('degraded', 'sync-unavailable');
        }
        // ① 从账本读这个会话的目标原文（没有 → 不许造空目标）。
        let objective = '';
        try {
            const contract = await ledger.read(sessionId);
            objective = typeof contract?.objective === 'string' ? contract.objective.trim() : '';
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            logger?.warn?.(
                `[dsh-goal-contract] 读账本里的目标失败（按「还没声明目标」处理）: ${error?.message ?? error}`,
            );
            return describeNativeSyncOutcome('skipped', 'no-contract');
        }
        if (objective === '') {
            return describeNativeSyncOutcome('skipped', 'no-contract');
        }
        // ② 真的去建 / 改原生目标。
        try {
            const result = await syncNativeGoal({ agentId: sessionId, objective });
            return describeNativeSyncOutcome(
                String(result?.status ?? ''),
                String(result?.reason ?? ''),
            );
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            logger?.warn?.(
                `[dsh-goal-contract] 原生目标同步失败（降级，不影响开关写入）: ${error?.message ?? error}`,
            );
            return describeNativeSyncOutcome('degraded', String(error?.message ?? error));
        }
    };
    /**
     * 取会话级同步开关的状态（**容错**：取不到就当「没有开关」）。
     *
     * @param {string} sessionId 会话 id。
     * @param {any} [nativeGoal] 原生目标当前状态（有 → 横幅已经挂着）。
     * @returns {{enabled: boolean, source: 'session'|'default', available: boolean, lastSync: object|null}|null}
     */
    const loadNativeSync = (sessionId, nativeGoal = null, goalState = '') => {
        if (!syncStore || typeof syncStore.get !== 'function') return null;
        try {
            const state = syncStore.get(sessionId);
            const last = lastSyncOutcomes.get(sessionId) ?? null;
            // ★ 只有「**这次没同步成功**且**原生目标确实不在**」才把原因透给面板：
            //   原生目标在 → 横幅已经挂着，不该再用失败理由盖掉「已同步」。
            const failed = last !== null && (last.status === 'skipped' || last.status === 'degraded');
            const goalPresent = nativeGoal !== null
                && typeof nativeGoal === 'object'
                && !Array.isArray(nativeGoal);
            return {
                enabled: state?.enabled === true,
                source: state?.source === 'session' ? 'session' : 'default',
                // ★ 实时判定（服务可能晚于本插件才注册 —— 真机实测缺陷 D）。
                available: readSyncAvailability(syncStore, logger),
                // ★ 最近一次同步的**真实结果**（面板据此显示「已同步」或真实原因）。
                lastSync: failed && !goalPresent ? last : null,
                // ★★ 2026-11-23：**账本里的目标状态**（active / complete / paused）一起下发。
                //   没有它，按钮只能看「链接在不在」→ 目标正常完成也会显示「同步丢了」。
                goalState: typeof goalState === 'string' ? goalState : '',
            };
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
            logger?.warn?.(
                `[dsh-goal-contract] 会话同步开关读取失败（按没有开关处理）: ${error?.message ?? error}`,
            );
            return null;
        }
    };
    /**
     * 欠账写回（面板勾掉一条 / 新增一条）。
     *
     * ★ 三条硬规矩（与会话开关那条写路由**完全一致**）：
     *   ① 只收 POST；
     *   ② 必须同源（isSameOriginRequest —— 含桌面桥剥掉来源头的兜底）；
     *   ③ 请求体逐项严查（parseDebtRequestBody）。
     * ★ 它**只写欠账**，不碰目标契约（契约只能由模型侧 goal / goal 改）。
     *
     * @param {any} req 宿主给的请求对象。
     * @param {any} res 宿主给的响应对象。
     * @param {any} rawBody 请求体原文。
     * @returns {Promise<boolean>} 是否已经处理完（处理完就不再往下走）。
     */
    /**
     * 验收条件的**勾选 / 取消勾选**（面板上的复选框）。
     *
     * ★ **append-only**：只往账本**追加**一条 `accept` 记录，
     *   绝不改写或删除任何历史记录（旧记录永远留着，可回溯）。
     *   当前勾选态由读侧归约（最后一条 `accept` 说了算）。
     *
     * 规矩与会话开关、欠账写回**完全一致**：只收 POST、必须同源、请求体逐项严查。
     *
     * @param {any} req 宿主给的请求对象。
     * @param {any} res 宿主给的响应对象。
     * @param {string} rawBody 请求体原文。
     * @returns {Promise<boolean>} 是否已经处理完。
     */
    const handleAcceptanceWrite = async (req, res, rawBody) => {
        const method = String(req?.method ?? 'GET').toUpperCase();
        if (method !== 'POST') {
            res.statusCode = 405;
            res.setHeader?.('Allow', 'POST');
            res.end(JSON.stringify({ ok: false, error: 'method-not-allowed' }));
            return true;
        }
        if (!isSameOriginRequest(req)) {
            logger?.debug?.('[dsh-goal-contract] 验收勾选路由拒绝：非同源请求');
            res.statusCode = 403;
            res.end(JSON.stringify({ ok: false, error: 'cross-origin' }));
            return true;
        }
        let body = null;
        try {
            body = JSON.parse(rawBody);
        } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            body = null;
        }
        const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : '';
        const index = Number(body?.index);
        if (sessionId === '' || !Number.isFinite(index) || index < 0) {
            res.statusCode = 400;
            res.end(JSON.stringify({
                ok: false,
                error: 'bad-acceptance-request',
                message: '勾选请求不完整（缺会话或验收项序号）',
            }));
            return true;
        }
        // 身份校验：宿主不认识这个会话 → 不给写（与只读路由同一把尺）。
        let knownSession = true;
        if (typeof isKnownSession === 'function') {
            try {
                knownSession = Boolean(await isKnownSession(sessionId));
            } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                logger?.warn?.(`[dsh-goal-contract] 会话判定失败（按「不认识」处理）: ${error?.message ?? error}`);
                knownSession = false;
            }
        }
        if (!knownSession) {
            res.statusCode = 403;
            res.end(JSON.stringify({ ok: false, error: 'session-not-current' }));
            return true;
        }
        // ★★ 2026-11-09 修「勾选写回不生效」（刷新后又变回未勾）：
        //   **服务端按契约取 text，不采信客户端传来的 text**。
        //
        //   以前直接把 body.text 写进账本 —— 而读侧归约（reduceAcceptanceChecks）
        //   要求 `accept.text` 与**当前契约**的 acceptance[index] **逐字一致**
        //   （P0-3a 定的判据，防「amend 之后旧 ✅ 凭空长回来」）。
        //   客户端传的是它自己渲染那一刻手里的文本：可能差一个空格 / 一个标点，
        //   也可能是 amend 之前的旧版本 → 记录写进去了，却永远归约不成「已勾选」，
        //   刷新后又变回未勾（用户在面板上看到的就是「勾选更新不了」）。
        //   现在：账本里的当前契约是**唯一真相**；客户端那个 text 只记日志，不采信。
        let entry = null;
        try {
            const contract = await ledger.read(sessionId);
            // ★★ t83：验收是两层 —— 摊平成条目再取（**旧账本**的 string[] 也吃）。
            const contractAcceptance = acceptanceItems(contract?.acceptance);
            const zeroIndex = Math.floor(index);
            if (zeroIndex >= contractAcceptance.length) {
                res.statusCode = 400;
                res.end(JSON.stringify({
                    ok: false,
                    error: 'acceptance-index-out-of-range',
                    message: `验收项序号越界：这份契约只有 ${contractAcceptance.length} 条验收条目`
                        + `（请求的是第 ${zeroIndex + 1} 条）`,
                }));
                return true;
            }
            const contractText = String(contractAcceptance[zeroIndex]?.title ?? '');
            if (contractText === '') {
                res.statusCode = 400;
                res.end(JSON.stringify({
                    ok: false,
                    error: 'acceptance-text-empty',
                    message: `第 ${zeroIndex + 1} 条验收条目在契约里是空的，勾不了`,
                }));
                return true;
            }
            // ★★ t83：可选的 milestone（id 或序号）—— 勾的是**这条验收下面的某一个里程碑**。
            //   不给 = 勾整条验收（载荷与从前逐字节相同）。
            const milestoneArg = body?.milestone;
            const wantsMilestone = milestoneArg !== undefined && milestoneArg !== null
                && String(milestoneArg).trim() !== '';
            let milestoneFields = {};
            if (wantsMilestone) {
                const found = findMilestone(contractAcceptance[zeroIndex], milestoneArg);
                if (!found.found) {
                    res.statusCode = 400;
                    res.end(JSON.stringify({
                        ok: false,
                        error: 'acceptance-milestone-not-found',
                        message: `第 ${zeroIndex + 1} 条验收下找不到里程碑「${String(milestoneArg)}」`,
                    }));
                    return true;
                }
                milestoneFields = { milestone: found.milestone.id, milestoneText: found.milestone.title };
            }
            if (typeof body?.text === 'string' && body.text !== contractText) {
                logger?.debug?.(
                    '[dsh-goal-contract] 勾选写回：客户端 text 与契约原文不一致（服务端不采信客户端）'
                    + `｜契约=${JSON.stringify(contractText)}｜客户端=${JSON.stringify(body.text)}`,
                );
            }
            entry = await ledger.append({
                kind: 'accept',
                goalId: sessionId,
                revision: await ledger.currentRevision(sessionId),
                reason: body?.checked === true ? '勾选了一个验收条目' : '取消勾选了一个验收条目',
                by: 'user',
                accept: {
                    index: zeroIndex,
                    checked: body?.checked === true,
                    // ★ 写**契约原文**：这样 reduceAcceptanceChecks(entries, 当前契约)
                    //   才能把这一条归约成 checked=true（写客户端的文本就不一定对得上）。
                    text: contractText,
                    ...milestoneFields,
                },
            });
            res.statusCode = 200;
            res.end(JSON.stringify({ ok: true, entry }));
        } catch (error) {
            logger?.warn?.(`[dsh-goal-contract] 验收勾选写不进账本: ${error?.message ?? error}`);
            res.statusCode = 500;
            res.end(JSON.stringify({
                ok: false,
                error: 'acceptance-write-failed',
                message: `勾选没存上：${error?.message ?? error}`,
            }));
        }
        return true;
    };
    /**
     * 审批卡片的写回（面板上那两个按钮：「加到契约，以后都允许」/「不许，让它换办法」）。
     *
     * ★ ★ 两种选择的**结果完全不同**：
     *   - `add-to-contract`：把那**一条**路径写进契约的允许范围（账本追加一条 amend）；
     *   - `not-allowed`：**只记录**（用户点了「不许」），契约一个字不动。
     *
     * ★ ★★ 写进允许范围的**只有那一条路径**：不许顺手把父目录或通配符加进去 ——
     *   一次点击只放宽一点，这是「加到契约」这个设计的全部意义。
     *   所以服务端**不采信客户端说放行哪条**：必须就是「这次被拦的那一条」。
     *
     * @param {any} req 请求。
     * @param {any} res 响应。
     * @param {any} probe 已解析的请求体。
     * @returns {Promise<boolean>} 是否已处理完（true = 已回包）。
     */
    const handleApprovalDecision = async (req, res, probe) => {
        const method = String(req?.method ?? 'GET').toUpperCase();
        if (method !== 'POST') {
            res.statusCode = 405;
            res.end(JSON.stringify({ ok: false, error: 'method-not-allowed' }));
            return true;
        }
        // ★ 同源检查（跟欠账写回、验收勾选同一条规矩）：
        //   这条写回会**放宽契约**（把一条路径加进允许范围）—— 必须是本机面板自己发出来的。
        if (!isSameOriginRequest(req)) {
            logger?.debug?.('[dsh-goal-contract] 审批卡写回拒绝：非同源请求');
            res.statusCode = 403;
            res.end(JSON.stringify({ ok: false, error: 'cross-origin' }));
            return true;
        }
        const sessionId = typeof probe?.sessionId === 'string' ? probe.sessionId.trim() : '';
        if (sessionId === '') {
            res.statusCode = 400;
            res.end(JSON.stringify({ ok: false, error: 'session-id-required' }));
            return true;
        }
        // ★ 宿主不认识这个会话 → 不许替它放宽契约（这条写回会**改**契约，比读更重）。
        if (typeof isKnownSession === 'function') {
            let knownSession = false;
            try {
                knownSession = Boolean(await isKnownSession(sessionId));
            } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                knownSession = false;
            }
            if (!knownSession) {
                res.statusCode = 403;
                res.end(JSON.stringify({ ok: false, error: 'session-unknown' }));
                return true;
            }
        }
        const choice = typeof probe?.choice === 'string' ? probe.choice.trim() : '';
        // ★ **只有两个选择**（没有「就放过这一次」）：认不出来的一律拒。
        if (choice !== APPROVAL_CHOICE_ALLOW && choice !== APPROVAL_CHOICE_DENY) {
            res.statusCode = 400;
            res.end(JSON.stringify({ ok: false, error: 'bad-choice' }));
            return true;
        }
        const entry = typeof probe?.entry === 'string' ? probe.entry.trim() : '';
        // ★ 先验「放行哪一条」，**再**记录拍板 —— 顺序反了的话，
        //   一条写坏的 entry 会把待拍板那条吃掉，用户连重试的机会都没有。
        let pending = null;
        if (choice === APPROVAL_CHOICE_ALLOW) {
            if (entry === '') {
                res.statusCode = 400;
                res.end(JSON.stringify({ ok: false, error: 'entry-required' }));
                return true;
            }
            // ★ 不许带通配符（否则一次点击就把整个目录放开了）。
            if (/[*?]/.test(entry)) {
                res.statusCode = 400;
                res.end(JSON.stringify({
                    ok: false,
                    error: 'entry-has-wildcard',
                    message: '只许放行一条具体路径，不许带通配符',
                }));
                return true;
            }
            pending = typeof approvalPending === 'function' ? (approvalPending(sessionId) ?? null) : null;
            if (!pending) {
                res.statusCode = 404;
                res.end(JSON.stringify({ ok: false, error: 'no-pending' }));
                return true;
            }
            // ★ 服务端**不采信客户端**说放行哪条：必须就是「这次被拦的那一条」。
            const known = String(pending?.target ?? '').trim() === entry
                || `${String(pending?.reason ?? '')}\n${String(pending?.target ?? '')}`.includes(entry);
            if (!known) {
                res.statusCode = 400;
                res.end(JSON.stringify({
                    ok: false,
                    error: 'entry-not-in-pending',
                    message: '只能放行这次被拦的那一条',
                }));
                return true;
            }
        }
        // ★ 记录这次拍板（t2 铺好的那条通道：写账本 + 复用已有的 userApproved 字段）。
        let outcome = null;
        try {
            outcome = typeof allowApprovalDecision === 'function'
                ? await allowApprovalDecision(sessionId, choice)
                : { ok: false, error: 'not-ready' };
        } catch (error) {
            logger?.warn?.(`[dsh-goal-contract] 审批卡拍板没存上: ${error?.message ?? error}`);
            res.statusCode = 500;
            res.end(JSON.stringify({
                ok: false,
                error: 'approval-failed',
                message: `拍板没存上：${error?.message ?? error}`,
            }));
            return true;
        }
        if (outcome?.ok !== true) {
            res.statusCode = 404;
            res.end(JSON.stringify({ ok: false, error: outcome?.error ?? 'no-pending' }));
            return true;
        }
        // ★ 「不许」→ 到此为止：契约一个字不动（只留了拍板记录）。
        if (choice === APPROVAL_CHOICE_DENY) {
            res.statusCode = 200;
            res.end(JSON.stringify({ ok: true, choice, entry: '' }));
            return true;
        }
        // ★ 「加到契约」→ 把那**一条**路径写进契约的允许范围。
        try {
            const current = await ledger.read(sessionId);
            if (!current || typeof current !== 'object') {
                res.statusCode = 400;
                res.end(JSON.stringify({
                    ok: false,
                    error: 'no-contract',
                    message: '这个会话还没有目标契约，没什么可加',
                }));
                return true;
            }
            const currentAllow = Array.isArray(current.allow) ? current.allow.map((one) => String(one)) : [];
            if (!currentAllow.includes(entry)) {
                const at = Date.now();
                await ledger.append({
                    goalId: sessionId,
                    revision: (await ledger.currentRevision(sessionId)) + 1,
                    at,
                    kind: 'amend',
                    state: 'active',
                    from: current,
                    // ★ 只多这一条：原来允许什么还是允许什么，只**加**这一条路径。
                    to: { ...current, allow: [...currentAllow, entry] },
                    reason: `用户在审批卡上点了「加到契约，以后都允许」：放行 ${entry}`,
                    by: 'user',
                    userApproved: {
                        at,
                        question: String(outcome?.pending?.question ?? pending?.question ?? ''),
                    },
                });
            }
            res.statusCode = 200;
            res.end(JSON.stringify({ ok: true, choice, entry }));
        } catch (error) {
            logger?.warn?.(`[dsh-goal-contract] 「加到契约」写不进账本: ${error?.message ?? error}`);
            res.statusCode = 500;
            res.end(JSON.stringify({
                ok: false,
                error: 'approval-write-failed',
                message: `没存上：${error?.message ?? error}`,
            }));
        }
        return true;
    };
    const handleDebtWrite = async (req, res, rawBody) => {
        const method = String(req?.method ?? 'GET').toUpperCase();
        if (method !== 'POST') {
            res.statusCode = 405;
            res.setHeader?.('Allow', 'POST');
            res.end(JSON.stringify({ ok: false, error: 'method-not-allowed' }));
            return true;
        }
        if (!isSameOriginRequest(req)) {
            logger?.debug?.('[dsh-goal-contract] 欠账写入路由拒绝：非同源请求');
            res.statusCode = 403;
            res.end(JSON.stringify({ ok: false, error: 'cross-origin' }));
            return true;
        }
        const parsed = parseDebtRequestBody(rawBody);
        if (!parsed.ok) {
            logger?.debug?.(`[dsh-goal-contract] 欠账写入路由拒绝：${parsed.error}`);
            res.statusCode = parsed.status;
            res.end(JSON.stringify({ ok: false, error: parsed.error }));
            return true;
        }
        if (typeof applyDebtAction !== 'function') {
            res.statusCode = 503;
            res.end(JSON.stringify({ ok: false, error: 'debts-unavailable' }));
            return true;
        }
        // 身份校验：宿主不认识这个会话 → 不给写（与只读路由同一把尺）。
        let knownSession = true;
        if (typeof isKnownSession === 'function') {
            try {
                knownSession = Boolean(await isKnownSession(parsed.value.sessionId));
            } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                logger?.warn?.(`[dsh-goal-contract] 会话判定失败（按「不认识」处理）: ${error?.message ?? error}`);
                knownSession = false;
            }
        }
        if (!knownSession) {
            res.statusCode = 403;
            res.end(JSON.stringify({ ok: false, error: 'session-not-current' }));
            return true;
        }
        try {
            const outcome = await applyDebtAction(parsed.value);
            if (!outcome || outcome.ok !== true) {
                res.statusCode = 400;
                res.end(JSON.stringify({
                    ok: false,
                    error: String(outcome?.error ?? 'debt-write-rejected'),
                }));
                return true;
            }
            res.statusCode = 200;
            res.end(JSON.stringify({
                ok: true,
                sessionId: parsed.value.sessionId,
                debts: Array.isArray(outcome.debts) ? outcome.debts : [],
                debtId: typeof outcome.debtId === 'string' ? outcome.debtId : '',
            }));
            return true;
        } catch (error) {
            logger?.warn?.(`[dsh-goal-contract] 欠账写入失败: ${error?.message ?? error}`);
            res.statusCode = 500;
            res.end(JSON.stringify({ ok: false, error: 'write-failed' }));
            return true;
        }
    };

    return async (req, res) => {
        // ★ 先过宿主自己的请求闸。拿不到闸（老宿主）时行为与以前一致。
        const rejection = requestGateSource()?.(req);
        if (rejection !== undefined) {
            res.statusCode = rejection;
            return res.end(JSON.stringify({ ok: false, error: 'not-admitted' }));
        }
        const host = req?.headers?.host || 'localhost';
        let url;
        try {
            url = new URL(req?.url ?? '/', `http://${host}`);
        } catch {
            res.statusCode = 400;
            return res.end(JSON.stringify({ ok: false, error: 'bad-request' }));
        }
        const pathname = url.pathname.replace(/\/+$/, '') || '/';

        // ── 写入路由：POST /api/dsh-goal-contract/native-sync ──────────────────
        //   改的是「这个会话要不要同步到原生目标」——服务端状态，所以口径最严：
        //   只收 POST、必须同源、请求体恰好两个字段且类型都对。
        if (pathname === NATIVE_SYNC_ROUTE_PATH) {
            const method = String(req?.method ?? 'GET').toUpperCase();
            if (method !== 'POST') {
                res.statusCode = 405;
                res.setHeader?.('Allow', 'POST');
                return res.end(JSON.stringify({ ok: false, error: 'method-not-allowed' }));
            }
            // ★ 同源校验：缺失或不同源 → 一律 403（不做「缺失即放行」）。
            if (!isSameOriginRequest(req)) {
                logger?.debug?.('[dsh-goal-contract] 会话开关写入路由拒绝：非同源请求');
                res.statusCode = 403;
                return res.end(JSON.stringify({ ok: false, error: 'cross-origin' }));
            }
            const body = await readRequestBody(req);
            const parsed = parseNativeSyncRequestBody(body);
            if (!parsed.ok) {
                logger?.debug?.(`[dsh-goal-contract] 会话开关写入路由拒绝：${parsed.error}`);
                res.statusCode = parsed.status;
                return res.end(JSON.stringify({ ok: false, error: parsed.error }));
            }
            if (!syncStore || typeof syncStore.set !== 'function') {
                res.statusCode = 503;
                return res.end(JSON.stringify({ ok: false, error: 'sync-store-unavailable' }));
            }
            try {
                const state = await syncStore.set(parsed.value.sessionId, parsed.value.enabled);
                // ★★★ 开关打开 → **真的**建 / 改原生目标（横幅当场出现）：
                //   用户真机反馈的原话是「我点了同步目标，它就直接显示已同步，
                //   它不会挂一个 DSH 原生的目标横幅出来」—— 以前这里只写了开关，
                //   没有任何人去建目标。现在用**这个会话账本里的 objective** 去调 sync。
                //   开关关闭 → **只关开关**：不删、不暂停已有原生目标（既有口径）。
                const outcome = parsed.value.enabled
                    ? await syncNativeGoalNow(parsed.value.sessionId)
                    : describeNativeSyncOutcome('disabled', 'switch-off');
                lastSyncOutcomes.set(parsed.value.sessionId, outcome);
                res.statusCode = 200;
                return res.end(JSON.stringify({
                    ok: true,
                    sessionId: parsed.value.sessionId,
                    nativeSync: {
                        enabled: state.enabled,
                        source: state.source,
                        // ★ 实时判定（服务可能晚于本插件才注册 —— 真机实测缺陷 D）。
                        available: readSyncAvailability(syncStore, logger),
                    },
                    // ★ 这次同步的**真实结果**（面板据此显示「已同步」或真实原因；
                    //   绝不允许只写了开关就回一句「已同步」）。
                    syncStatus: outcome.status,
                    syncReason: outcome.reason,
                    syncMessage: outcome.message,
                }));
            } catch (error) {
                logger?.warn?.(
                    `[dsh-goal-contract] 会话开关写入失败: ${error?.message ?? error}`,
                );
                res.statusCode = 500;
                return res.end(JSON.stringify({ ok: false, error: 'write-failed' }));
            }
        }

        // ── ★★ t54 写锁状态路由：GET（只读）────────────────────────────────
        //   面板要显示「谁持有哪把锁 / 谁在排队」。数据来源是 index.js 注册进来的读取器；
        //   没注册时返回空数组（**不编数据**）。
        if (pathname === LOCKS_ROUTE_PATH) {
            if (!isSameOriginRequest(req)) {
                logger?.debug?.('[dsh-goal-contract] 写锁状态路由拒绝：非同源请求');
                res.statusCode = 403;
                return res.end(JSON.stringify({ ok: false, error: 'cross-origin' }));
            }
            try {
                res.statusCode = 200;
                return res.end(JSON.stringify(readLocksPayload()));
            } catch (error) {
                logger?.warn?.(`[dsh-goal-contract] 读写锁状态失败: ${error?.message ?? error}`);
                res.statusCode = 500;
                return res.end(JSON.stringify({ ok: false, error: 'locks-unavailable' }));
            }
        }

        // ── 欠账路由：GET（全局读） / POST（写回） ─────────────────────────
        //   GET  → 所有会话的欠账（左侧栏那页用；已清的不由服务端过滤，
        //           由面板自己决定显示哪些 —— 同一份数据两处用，口径一致）。
        //   POST → 勾掉一条 / 新增一条（只写欠账，不动目标契约）。
        if (pathname === DEBTS_ROUTE_PATH) {
            const method = String(req?.method ?? 'GET').toUpperCase();
            if (method === 'GET') {
                if (!isSameOriginRequest(req)) {
                    logger?.debug?.('[dsh-goal-contract] 欠账读取路由拒绝：非同源请求');
                    res.statusCode = 403;
                    return res.end(JSON.stringify({ ok: false, error: 'cross-origin' }));
                }
                try {
                    const listed = typeof listAllDebts === 'function' ? await listAllDebts() : [];
                    return res.end(JSON.stringify({
                        ok: true,
                        debts: buildDebtsPayload(listed),
                        // ★ **被豁免的那一列也一起给**（左侧栏那页要显示「已豁免」分区）。
                        //   形状与页签版那份**完全一样**（同一个 builder）→ 两处口径一致。
                        waived: buildWaivedDebtsPayload(listed),
                    }));
                } catch (error) {
                    logger?.warn?.(`[dsh-goal-contract] 读欠账清单失败: ${error?.message ?? error}`);
                    res.statusCode = 500;
                    return res.end(JSON.stringify({ ok: false, error: 'debts-unavailable' }));
                }
            }
            const body = await readRequestBody(req);
            await handleDebtWrite(req, res, body);
            return undefined;
        }

        // ── 「定位」路由：POST /api/dsh-goal-contract/locate ──────────────────────
        //   请求体：{sessionId, debtId}（**POST + JSON**，与本仓其它路由同一套写法）。
        //   按欠账的**分维度锚点**检索这个会话的事件（硬过滤 + 加权排序，**确定性**）。
        //   ★ 只读：不改账本。
        if (pathname === LOCATE_ROUTE_PATH) {
            const method = String(req?.method ?? 'GET').toUpperCase();
            if (method !== 'POST') {
                res.statusCode = 405;
                res.setHeader?.('Allow', 'POST');
                return res.end(JSON.stringify({ ok: false, error: 'method-not-allowed', candidates: [] }));
            }
            if (!isSameOriginRequest(req)) {
                logger?.debug?.('[dsh-goal-contract] 定位路由拒绝：非同源请求');
                res.statusCode = 403;
                return res.end(JSON.stringify({ ok: false, error: 'cross-origin', candidates: [] }));
            }
            if (typeof locateDebt !== 'function') {
                res.statusCode = 503;
                return res.end(JSON.stringify({ ok: false, error: 'locate-unavailable', candidates: [] }));
            }
            try {
                const body = await readRequestBody(req);
                const input = (body && typeof body === 'object' && !Array.isArray(body)) ? body : {};
                const result = await locateDebt({
                    sessionId: typeof input.sessionId === 'string' ? input.sessionId : '',
                    debtId: typeof input.debtId === 'string' ? input.debtId : '',
                });
                res.statusCode = result?.ok === true ? 200 : 404;
                return res.end(JSON.stringify({
                    ok: result?.ok === true,
                    error: result?.ok === true ? '' : String(result?.error ?? 'locate-failed'),
                    candidates: Array.isArray(result?.candidates) ? result.candidates : [],
                }));
            } catch (error) {
                logger?.warn?.(`[dsh-goal-contract] 定位失败: ${error?.message ?? error}`);
                res.statusCode = 500;
                return res.end(JSON.stringify({ ok: false, error: 'locate-failed', candidates: [] }));
            }
        }

        // ── 只读路由：POST|GET /api/dsh-goal-contract/model-catalog ──────────────
        //   列宿主的**模型清单**（服务商 / 模型 / 每个模型的思考强度）。
        //   ★ 不带 sessionId：清单是宿主级配置，不是会话数据。
        //   ★ 读不到（ctx.llm 不在 / 抛错）→ **200 + 空清单 + error=llm-unavailable**
        //     （**不抛、不 500**）：面板据此显示可读提示并禁用输入。
        if (pathname === MODEL_CATALOG_ROUTE_PATH) {
            const method = String(req?.method ?? 'GET').toUpperCase();
            if (method !== 'GET' && method !== 'POST') {
                res.statusCode = 405;
                res.setHeader?.('Allow', 'GET, POST');
                return res.end(JSON.stringify({ ok: false, error: 'method-not-allowed' }));
            }
            try {
                const catalog = typeof modelCatalog === 'function' ? await modelCatalog() : null;
                res.statusCode = 200;
                return res.end(JSON.stringify(buildModelCatalogPayload(catalog)));
            } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                logger?.warn?.(
                    `[dsh-goal-contract] 读模型清单失败（降级成空清单，不抛）: ${error?.message ?? error}`,
                );
                res.statusCode = 200;
                return res.end(JSON.stringify(emptyModelCatalogPayload()));
            }
        }

        // ── 写入路由：POST /api/dsh-goal-contract/critic-config ────────────────
        //   改的是「二审用哪个模型 / 每 N 轮复核一次」—— 也是服务端状态，
        //   口径与会话开关写路由**完全一致**（POST + 同源判定 + 严查请求体）。
        if (pathname === CRITIC_CONFIG_ROUTE_PATH) {
            const method = String(req?.method ?? 'GET').toUpperCase();
            if (method !== 'POST') {
                res.statusCode = 405;
                res.setHeader?.('Allow', 'POST');
                return res.end(JSON.stringify({ ok: false, error: 'method-not-allowed' }));
            }
            // ★ 同源判定：与同步开关写路由**同一份**逻辑（含桌面桥剥掉来源头的兜底）。
            if (!isSameOriginRequest(req)) {
                logger?.debug?.('[dsh-goal-contract] 二审配置写入路由拒绝：非同源请求');
                res.statusCode = 403;
                return res.end(JSON.stringify({ ok: false, error: 'cross-origin' }));
            }
            const body = await readRequestBody(req);
            const parsed = parseCriticConfigRequestBody(body);
            if (!parsed.ok) {
                logger?.debug?.(`[dsh-goal-contract] 二审配置写入路由拒绝：${parsed.error}`);
                res.statusCode = parsed.status;
                return res.end(JSON.stringify({ ok: false, error: parsed.error }));
            }
            if (typeof updateCriticConfig !== 'function') {
                res.statusCode = 503;
                return res.end(JSON.stringify({ ok: false, error: 'critic-config-unavailable' }));
            }
            try {
                const next = updateCriticConfig(parsed.value);
                if (!next || typeof next !== 'object') {
                    // ★★ t28：把**具体**错误码回给前端（以前一律 'critic-config-rejected'，
                    //   面板只能显示「服务端拒绝了」，用户没法定位）。
                    //   `updateCriticConfig` 失败时返回**错误码字符串**（如 'invalid-params' / 'write-failed'）。
                    const code = typeof next === 'string' && next.trim() !== ''
                        ? next.trim()
                        : 'critic-config-rejected';
                    res.statusCode = code === 'invalid-params' ? 400 : 500;
                    return res.end(JSON.stringify({ ok: false, error: code }));
                }
                res.statusCode = 200;
                return res.end(JSON.stringify({ ok: true, critic: { ...next } }));
            } catch (error) {
                logger?.warn?.(
                    `[dsh-goal-contract] 二审配置写入失败: ${error?.message ?? error}`,
                );
                res.statusCode = 500;
                return res.end(JSON.stringify({ ok: false, error: 'write-failed' }));
            }
        }

        // ── 读取路由：GET /api/dsh-goal-contract/idle-rhythm ────────────────────
        //   空转哨兵的「节奏档位」当前选中哪一档（设置页那个下拉框）。
        //   ★ 与轮次控制那套配置**分开存**：这一份在空转哨兵自己的文件里
        //     （src/idle-guard.js 读写）⇒ 哨兵读的就是同一个文件，改了立刻生效。
        //   ★ 选项清单也由这里发（服务端是唯一出处）⇒ 界面与真实档位不可能对不上。
        if (pathname === IDLE_RHYTHM_ROUTE_PATH) {
            const method = String(req?.method ?? 'GET').toUpperCase();
            if (method !== 'GET') {
                res.statusCode = 405;
                res.setHeader?.('Allow', 'GET');
                return res.end(JSON.stringify({ ok: false, error: 'method-not-allowed' }));
            }
            const options = IDLE_RHYTHM_PROFILES.map((one) => ({ id: one.id, label: one.label }));
            try {
                const current = readIdleRhythmProfile();
                res.statusCode = 200;
                return res.end(JSON.stringify({
                    ok: true,
                    rhythm: current.id,
                    defaultRhythm: IDLE_DEFAULT_RHYTHM_ID,
                    // ★ 空转拦截「自己的开关」当前开不开（默认开；读不到也是开 ⇒ fail-open）。
                    enabled: readIdleEnabled(),
                    options,
                }));
            } catch (error) {
                // ★ 读不到 ⇒ 回默认档（fail-open：面板照样能用，不挡用户）。
                logger?.warn?.(`[dsh-goal-contract] 读空转哨兵节奏失败（回落默认档）: ${error?.message ?? error}`);
                res.statusCode = 200;
                return res.end(JSON.stringify({
                    ok: false,
                    rhythm: IDLE_DEFAULT_RHYTHM_ID,
                    defaultRhythm: IDLE_DEFAULT_RHYTHM_ID,
                    enabled: readIdleEnabled(),
                    options,
                }));
            }
        }

        // ── 写入路由：POST /api/dsh-goal-contract/stuck-config ────────────────
        //   ★ 2026-11-07：轮次控制的两个参数（连续几轮算卡住 / 卡住后做什么）
        //     原来只有 Config schema、面板没有 UI，用户在插件里改不到。
        //     口径与二审写路由**完全一致**（POST + 同源判定 + 严查请求体）。
        if (pathname === STUCK_CONFIG_ROUTE_PATH) {
            const method = String(req?.method ?? 'GET').toUpperCase();
            if (method !== 'POST') {
                res.statusCode = 405;
                res.setHeader?.('Allow', 'POST');
                return res.end(JSON.stringify({ ok: false, error: 'method-not-allowed' }));
            }
            if (!isSameOriginRequest(req)) {
                logger?.debug?.('[dsh-goal-contract] 轮次控制配置写入拒绝：非同源请求');
                res.statusCode = 403;
                return res.end(JSON.stringify({ ok: false, error: 'cross-origin' }));
            }
            const body = await readRequestBody(req);
            let parsedBody;
            try {
                parsedBody = JSON.parse(body);
            } catch {
                res.statusCode = 400;
                return res.end(JSON.stringify({ ok: false, error: 'invalid-json' }));
            }
            if (typeof updateStuckConfig !== 'function') {
                res.statusCode = 503;
                return res.end(JSON.stringify({ ok: false, error: 'stuck-config-unavailable' }));
            }
            try {
                // ★★ 2026-11-07：**这一层最容易漏** —— 面板传了、保存函数也支持，
                //   但路由不转发，字段就凭空消失（今天第三次栽在这里）。
                //   改成「**有值才传**」：缺字段会让保存函数沿用当前值，而不是被 NaN / 空串覆盖。
                const patch = {};
                if (typeof parsedBody?.enabled === 'boolean') patch.enabled = parsedBody.enabled;
                if (Number.isFinite(Number(parsedBody?.threshold))) {
                    patch.threshold = Number(parsedBody.threshold);
                }
                if (typeof parsedBody?.action === 'string') patch.action = parsedBody.action;
                if (Number.isFinite(Number(parsedBody?.sameTurnMax))) {
                    patch.sameTurnMax = Number(parsedBody.sameTurnMax);
                }
                if (typeof parsedBody?.sameTurnAction === 'string') {
                    patch.sameTurnAction = parsedBody.sameTurnAction;
                }
                // ★★ 2026-11-26：轮次控制 · 软提示的阈值（**只提醒，不拦**）。
                //   形状与配置 schema 一致：`{shortfall:{threshold:N}}`。
                //   面板不传这一项 → 服务端沿用现值（与其它字段同一口径）。
                const rawShortfall = parsedBody?.shortfall;
                if (rawShortfall && typeof rawShortfall === 'object' && !Array.isArray(rawShortfall)) {
                    const shortfallThreshold = Number(rawShortfall.threshold);
                    if (Number.isInteger(shortfallThreshold)) {
                        patch.shortfallThreshold = shortfallThreshold;
                    }
                }
                // ★★ 2026-11-26：强制打断的三个检测器（**各自独立、各自可调**）。
                //   形状与配置 schema 一致：`{interrupt:{toolFail:{enabled,max}, ...}}`。
                //   ★ 逐项校验：**非法的项直接忽略**（不报错、不整包丢弃）——
                //     面板没送的检测器**沿用当前值**（与其它字段同一口径）。
                if (parsedBody?.interrupt !== undefined && parsedBody?.interrupt !== null) {
                    patch.interrupt = parseInterruptPatch(parsedBody.interrupt, loadStuck()?.interrupt);
                }
                // ★★ 2026-12-06：空转哨兵的「节奏档位」（设置页那个下拉框）。
                //   ★ 这一份**不走 updateStuckConfig**（那是轮次控制的配置）——
                //     它落在空转哨兵自己的文件里（src/idle-guard.js 读写），
                //     哨兵读的就是同一个文件 ⇒ 改了立刻生效。
                //   ★ 「有值才传」：面板没送这一项 ⇒ 不动它（沿用现值）。
                //   ★ 非法值**直接 400**：宁可报错，也不悄悄换成别的档位
                //     （悄悄换 = 用户以为改了、其实没改）。
                const rawRhythm = typeof parsedBody?.idleRhythm === 'string'
                    ? parsedBody.idleRhythm.trim()
                    : '';
                if (rawRhythm !== '' && !IDLE_RHYTHM_PROFILES.some((one) => one.id === rawRhythm)) {
                    res.statusCode = 400;
                    return res.end(JSON.stringify({ ok: false, error: 'idle-rhythm-rejected' }));
                }
                // ★★ 2026-12-06：空转拦截「自己的开关」（设置页那一行的勾选框）。
                //   **有值才传**：面板没送这一项 ⇒ 不动它（沿用现值，与其它字段同一口径）。
                //   值只有 true / false 两种 ⇒ 不做「非法值兜底」（勾选框不可能给别的）。
                const rawIdleEnabled = typeof parsedBody?.idleEnabled === 'boolean'
                    ? parsedBody.idleEnabled
                    : null;
                const next = updateStuckConfig(patch);
                if (!next || typeof next !== 'object') {
                    // 值不合法（threshold 不是 1~10 的整数 / action 不在三选一里）。
                    res.statusCode = 400;
                    return res.end(JSON.stringify({ ok: false, error: 'stuck-config-rejected' }));
                }
                // ★ 写空转哨兵的节奏档位（**先落盘、再改内存** ⇒ 哨兵下一轮判定就用新节奏）。
                //   ★ **刻意不传 stateDir**：这一份固定放在插件的**默认**状态目录，
                //     因为哨兵自己读它（哨兵拿不到组合层自定义的 stateDir）。
                if (rawRhythm !== '') {
                    const written = writeIdleRhythmProfile(rawRhythm, { logger });
                    if (written === null) {
                        res.statusCode = 500;
                        return res.end(JSON.stringify({ ok: false, error: 'idle-rhythm-write-failed' }));
                    }
                }
                // ★ 写「空转拦截开不开」（勾选框）：**先落盘、再改内存** ⇒ 哨兵下一轮就用新的。
                //   ★ 与节奏**同一个文件**（idle-rhythm.json）⇒ 两个字段一次写齐，互不覆盖。
                if (rawIdleEnabled !== null) {
                    const writtenEnabled = writeIdleEnabled(rawIdleEnabled, { logger });
                    if (writtenEnabled === null) {
                        res.statusCode = 500;
                        return res.end(JSON.stringify({ ok: false, error: 'idle-enabled-write-failed' }));
                    }
                }
                res.statusCode = 200;
                return res.end(JSON.stringify({
                    ok: true,
                    stuck: { ...next },
                    // ★ 回当前生效的节奏档位（面板拿它确认「真的写进去了」）。
                    idleRhythm: readIdleRhythmProfile().id,
                    // ★ 回当前生效的「空转拦截开不开」（同上：确认「真的写进去了」）。
                    idleEnabled: readIdleEnabled(),
                }));
            } catch (error) {
                logger?.warn?.(
                    `[dsh-goal-contract] 轮次控制配置写入失败: ${error?.message ?? error}`,
                );
                res.statusCode = 500;
                return res.end(JSON.stringify({ ok: false, error: 'write-failed' }));
            }
        }

        // ── 首次引导「已看过」：GET / POST /api/dsh-goal-contract/onboarding ───
        //   ★ GET  = 读当前状态（纯只读；**不带 sessionId** —— 这份状态是机器级的）。
        //   ★ POST = 写「已经看过了」（幂等：重复写**不改第一次的 seenAt**）。
        //   ★ 落盘位置 = 插件自己的 stateDir（`onboarding.json`）——
        //     **绝对不往宿主会话日志写自定义事件类型**（宿主只认 KNOWN_SESSION_EVENT_TYPES，
        //     仓库外插件写自定义类型会让会话下次打不开）。
        if (pathname === ONBOARDING_ROUTE_PATH) {
            const method = String(req?.method ?? 'GET').toUpperCase();
            if (method === 'GET') {
                const current = readOnboardingState(stateDir, { logger });
                res.statusCode = 200;
                return res.end(JSON.stringify({
                    ok: true,
                    onboarding: { seen: current.seen, seenAt: current.seenAt },
                }));
            }
            if (method !== 'POST') {
                res.statusCode = 405;
                res.setHeader?.('Allow', 'GET, POST');
                return res.end(JSON.stringify({ ok: false, error: 'method-not-allowed' }));
            }
            // ★ 写路由的同源判定：与二审配置那条**完全一致**（一条都不放宽）。
            if (!isSameOriginRequest(req)) {
                logger?.debug?.('[dsh-goal-contract] 首次引导状态写入拒绝：非同源请求');
                res.statusCode = 403;
                return res.end(JSON.stringify({ ok: false, error: 'cross-origin' }));
            }
            const written = writeOnboardingSeen(stateDir, { logger });
            if (written === null) {
                // ★ 写不进去 ⇒ 如实说写不进去（**不假装成功** —— 面板会以为记住了）。
                // ★★ task-175：记住「写失败过」⇒ 之后载荷里的 `shouldShow` 一律 false
                //   （写都写不进去，客户端再弹也是白弹 —— 点了永远标不掉）。
                onboardingWriteFailed = true;
                res.statusCode = 500;
                return res.end(JSON.stringify({ ok: false, error: 'onboarding-write-failed' }));
            }
            // ★ 写成功 ⇒ 清掉「写失败过」这个标记（状态恢复正常）。
            onboardingWriteFailed = false;
            res.statusCode = 200;
            return res.end(JSON.stringify({
                ok: true,
                onboarding: { seen: true, seenAt: written.seenAt },
            }));
        }

        // ── 新检测器（sentinel）：GET = 读状态 / POST = 切模式（t31）───────────
        //   ★ 施工总纲 §5.2 / §9：**只有用户能关**检测器 ⇒ 这条路由就是那个开关。
        //     「默认 active」写在 `readSentinelMode` 里（读不到一律 active）；
        //     这里**不提供**任何「自动切换」—— 只有人点了 POST 才会改。
        //   ★ 口径与其它写路由完全一致：只收 POST、必须同源、请求体严查。
        //     写盘失败**如实回 500 + 中文原因**（不许假装成功）。
        if (pathname === SENTINEL_ROUTE_PATH) {
            const method = String(req?.method ?? 'GET').toUpperCase();
            if (method === 'GET') {
                const snapshot = readSentinelState(stateDir, { logger });
                res.statusCode = 200;
                return res.end(JSON.stringify({
                    ok: true,
                    sentinel: {
                        mode: snapshot.mode,
                        available: snapshot.available,
                        // ★ 磁盘与内存不一致 = 「写了没热生效」，排障第一眼要看的就是它。
                        consistent: snapshot.consistent,
                        modes: [...SENTINEL_MODES],
                        configFile: sentinelConfigPath(stateDir),
                        state: snapshot.state,
                    },
                }));
            }
            if (method !== 'POST') {
                res.statusCode = 405;
                res.setHeader?.('Allow', 'GET, POST');
                return res.end(JSON.stringify({ ok: false, error: 'method-not-allowed' }));
            }
            if (!isSameOriginRequest(req)) {
                logger?.debug?.('[dsh-goal-contract] 检测模式切换拒绝：非同源请求');
                res.statusCode = 403;
                return res.end(JSON.stringify({ ok: false, error: 'cross-origin' }));
            }
            const body = await readRequestBody(req);
            let parsedBody;
            try {
                parsedBody = JSON.parse(body);
            } catch {
                res.statusCode = 400;
                return res.end(JSON.stringify({ ok: false, error: 'invalid-json' }));
            }
            // ★ 只接受 active / legacy —— 别的值**直接 400**（不许悄悄换成别的档位：
            //   悄悄换 = 用户以为改了、其实没改）。
            const requested = String(parsedBody?.mode ?? '').trim().toLowerCase();
            if (!SENTINEL_MODES.includes(requested)) {
                res.statusCode = 400;
                return res.end(JSON.stringify({
                    ok: false,
                    error: 'mode-rejected',
                    reason: `检测模式只接受 ${SENTINEL_MODES.join(' / ')}（收到「${requested}」）`,
                }));
            }
            // ① 先落盘（重启后仍保持）。
            const written = writeSentinelMode(stateDir, requested, { logger });
            if (written === null) {
                res.statusCode = 500;
                return res.end(JSON.stringify({
                    ok: false,
                    error: 'sentinel-config-write-failed',
                    reason: '检测模式写不进去（状态目录不可写）—— 这次切换没有生效，请检查状态目录权限',
                }));
            }
            // ② 再热生效（不重启宿主、不 reload 插件）。
            let hot = { ok: true, mode: requested };
            try {
                const apply = sentinelController.setMode;
                if (typeof apply === 'function') {
                    const outcome = apply(requested);
                    if (outcome && typeof outcome === 'object' && outcome.ok === false) {
                        hot = { ok: false, mode: requested, error: String(outcome.error ?? 'hot-apply-failed') };
                    }
                } else {
                    // 控制器没注册（插件还没挂上）⇒ 文件写了、下次启动生效（如实说）。
                    hot = { ok: true, mode: requested, deferred: true };
                }
            } catch (error) {
                logger?.warn?.(`[dsh-goal-contract] 检测模式热切换失败（文件已写入，重启后生效）: ${error?.message ?? error}`);
                hot = { ok: false, mode: requested, error: String(error?.message ?? error) };
            }
            // ③ 状态真变了 ⇒ 走既有投影事件通知面板（不轮询）。
            //   ★ 只有调用方给了 sessionId 才发布（这条路由是机器级状态，可能没有当前会话）。
            const sessionId = String(parsedBody?.sessionId ?? '').trim();
            if (sessionId !== '' && typeof onSentinelModeChanged === 'function') {
                try {
                    await onSentinelModeChanged(sessionId, requested);
                } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                    logger?.debug?.(`[dsh-goal-contract] 检测模式变更事件发布失败（不影响切换）: ${error?.message ?? error}`);
                }
            }
            res.statusCode = 200;
            return res.end(JSON.stringify({
                ok: true,
                sentinel: {
                    mode: requested,
                    previous: String(sentinelController.getMode?.() ?? '').trim().toLowerCase(),
                    hotApplied: hot.ok === true && hot.deferred !== true,
                    deferred: hot.deferred === true,
                    configFile: written.file,
                    writtenAt: written.writtenAt,
                },
            }));
        }

        // ── ★★ v5（P3-3）/ t41：按类开关的**写回**通道 ──────────────────────
        //   ★ 这是「关掉某类 ⇒ 该类注入不再产生」的**唯一写入口**（t19 审查 F5：
        //     以前写开关的函数零调用点 ⇒ 8 个开关全是死的）。
        //   ★ 口径与其它写路由**完全一致**：POST + 同源 + 严查请求体（只认开关表里的类名）。
        //   ★ 写完**立刻生效**（读的就是同一个文件）⇒ 下一轮注入就按新开关走。
        if (pathname === INJECTION_TOGGLES_ROUTE_PATH) {
            const method = String(req?.method ?? 'GET').toUpperCase();
            if (method === 'GET') {
                res.statusCode = 200;
                return res.end(JSON.stringify({
                    ok: true,
                    injectionToggles: readInjectionTogglesFile(stateDir),
                }));
            }
            if (method !== 'POST') {
                res.statusCode = 405;
                res.setHeader?.('Allow', 'GET, POST');
                return res.end(JSON.stringify({ ok: false, error: 'method-not-allowed' }));
            }
            if (!isSameOriginRequest(req)) {
                logger?.debug?.('[dsh-goal-contract] 注入开关写入拒绝：非同源请求');
                res.statusCode = 403;
                return res.end(JSON.stringify({ ok: false, error: 'cross-origin' }));
            }
            const body = await readRequestBody(req);
            let parsedBody;
            try {
                parsedBody = JSON.parse(body);
            } catch {
                res.statusCode = 400;
                return res.end(JSON.stringify({ ok: false, error: 'invalid-json' }));
            }
            const parsed = parseInjectionTogglesRequestBody(parsedBody);
            if (!parsed.ok) {
                res.statusCode = 400;
                return res.end(JSON.stringify({
                    ok: false,
                    error: parsed.error,
                    reason: `请求体里没有一个已知的注入类名（合法的类：${INJECTION_TOGGLE_CLASSES.join(' / ')}）`,
                }));
            }
            // ★ 写**整张表**（缺的键按默认 true 补齐）—— 文件里永远是完整的一张表。
            const written = writeInjectionTogglesFile(stateDir, parsed.toggles);
            if (!written) {
                res.statusCode = 500;
                return res.end(JSON.stringify({
                    ok: false,
                    error: 'injection-toggles-write-failed',
                    reason: '注入开关写不进去（状态目录不可写）—— 这次没有生效，请检查状态目录权限',
                }));
            }
            res.statusCode = 200;
            return res.end(JSON.stringify({
                ok: true,
                injectionToggles: readInjectionTogglesFile(stateDir),
            }));
        }

        if (pathname !== STATE_ROUTE_PATH) {
            res.statusCode = 404;
            return res.end(JSON.stringify({ ok: false, error: 'not-found' }));
        }
        const method = String(req?.method ?? 'GET').toUpperCase();
        // ★ 只读路由，但**两个入口**：GET（查询串）与 POST（JSON 请求体）。
        //   两者都只读账本、都不改任何服务端状态。
        if (method !== 'GET' && method !== 'POST') {
            res.statusCode = 405;
            res.setHeader?.('Allow', 'GET, POST');
            return res.end(JSON.stringify({ ok: false, error: 'method-not-allowed' }));
        }

        // ★ 会话 id：GET 从**查询参数**读，POST 从**请求体**读；
        //   读完就汇到**同一个** `wanted` ——
        //   下面的校验（宿主认不认识这个会话）与返回（账本归属核对）**只有一份**，
        //   **不按方法分叉**（复制两份 = 迟早两边口径不一样）。
        let wanted = '';
        // ★ 对齐诊断读数（客户端量出来的）：**净化后**回进响应（payload.align）——
        //   队长在两个会话里各读一次就能核对「按钮左边缘 = 输入框左边缘」。
        //   GET 入口没有读数（null）→ 面板那一格显示「还没量到」。
        let alignReadout = null;
        // ★★★ T3：回包条数上限（默认最近 `PANEL_ENTRY_LIMIT` 条；0 = 全量）。
        //   GET 从查询串读、POST 从请求体读 —— 两种入口**同一套口径**。
        let requestedEntryLimit = PANEL_ENTRY_LIMIT;
        if (method === 'POST') {
            const body = await readRequestBody(req);
            // ★ 面板**也可以**直接把欠账写回这条 state 路由（请求体里带 `op`）——
            //   这时走**同一套**写入逻辑（POST + 同源判定 + 严查请求体）。
            //   没带 `op` → 还是原来那条只读路径（行为一个字没变）。
            let probe = null;
            try {
                const raw = JSON.parse(body);
                if (raw && typeof raw === 'object' && !Array.isArray(raw) && typeof raw.op === 'string') {
                    probe = raw;
                }
            } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                probe = null;
            }
            if (probe !== null) {
                // ★ 用户在面板上点了「允许改这一版」（目标变更闸的点头通道）。
                //   ★ 为什么不用宿主的 `{kind:'ask'}`：本机会话审批策略是 never，
                //     宿主会把 ask 确定性判成 rejected，用户根本看不到卡。
                //     所以点头这件事由插件自己的面板卡片完成，这里只负责「记下这个点头」。
                if (probe.op === GOAL_ASK_ANSWER_OP) {
                    // ★★ 待答问题的答案 → 送回模型（只走 steer 这一条路）。
                    //   校验：sessionId / callId 非空、answers 是数组、每条 id 非空。
                    const answerSessionId = typeof probe.sessionId === 'string' ? probe.sessionId.trim() : '';
                    const answerCallId = typeof probe.callId === 'string' ? probe.callId.trim() : '';
                    if (answerSessionId === '') {
                        res.statusCode = 400;
                        res.end(JSON.stringify({ ok: false, error: '请求里没有会话 id' }));
                        return undefined;
                    }
                    if (answerCallId === '') {
                        res.statusCode = 400;
                        res.end(JSON.stringify({ ok: false, error: '请求里没有那条提问的 id' }));
                        return undefined;
                    }
                    if (!Array.isArray(probe.answers)) {
                        res.statusCode = 400;
                        res.end(JSON.stringify({ ok: false, error: '答案必须是一个数组' }));
                        return undefined;
                    }
                    for (const one of probe.answers) {
                        const answerId = typeof one?.id === 'string' ? one.id.trim() : '';
                        if (answerId === '') {
                            res.statusCode = 400;
                            res.end(JSON.stringify({ ok: false, error: '有一条答案缺 id（答案要靠它对回原问题）' }));
                            return undefined;
                        }
                    }
                    // ★ 回调没接上 ⇒ **明说**，不许静默成功（面板会以为答案送到了）。
                    if (typeof answerGoalQuestion !== 'function') {
                        res.statusCode = 400;
                        res.end(JSON.stringify({ ok: false, error: ANSWER_CHANNEL_MISSING_ERROR }));
                        return undefined;
                    }
                    let answerOutcome = null;
                    try {
                        answerOutcome = await answerGoalQuestion(answerSessionId, answerCallId, probe.answers);
                    } catch (error) {
                        // ★ 回调抛错 ⇒ **绝不打穿路由**（路由一崩，整条状态路由都没了）。
                        logger?.warn?.('[dsh-goal-contract] 答案写回失败: ' + (error?.message ?? error));
                        res.statusCode = 400;
                        res.end(JSON.stringify({ ok: false, error: '答案发送失败：' + (error?.message ?? error) }));
                        return undefined;
                    }
                    if (!answerOutcome || answerOutcome.ok !== true) {
                        // ★ 那条提问已经不在待答清单里 ⇒ 404（其余失败 ⇒ 400）。
                        const failureStatus = Number(answerOutcome?.status) === 404 ? 404 : 400;
                        res.statusCode = failureStatus;
                        res.end(JSON.stringify({
                            ok: false,
                            error: String(answerOutcome?.error ?? '答案发送失败'),
                        }));
                        return undefined;
                    }
                    res.statusCode = 200;
                    res.end(JSON.stringify({ ok: true }));
                    return undefined;
                }
                // ★★★ t159（F14，§16）：「允许改这一版」那条许可 op 的**服务端分支已删**
                //   （面板按钮 2026-11-24 撤掉后一个发送方都没有，测试却还钉着它）。
                //   闸现在的放行路径只有一条：用户在对话里发话（isHumanApprovalGranted）。
                //   ★ 读侧（goalChangePending）**保留**：面板展示「有没有在等我点头的变更」。
                // ★★ t4：审批卡片的两个选择（面板上那两个按钮）。
                //   形状：{ op:'approval-allow', sessionId, choice:'add-to-contract'|'not-allowed', entry:'<要加进允许范围的路径>' }
                if (probe.op === APPROVAL_DECISION_OP) {
                    await handleApprovalDecision(req, res, probe);
                    return undefined;
                }
                // ★ 验收条件的勾选/取消勾选（**append-only**：只追加，不改历史）。
                if (probe.op === 'acceptance') {
                    await handleAcceptanceWrite(req, res, body);
                    return undefined;
                }
                await handleDebtWrite(req, res, body);
                return undefined;
            }
            const parsed = parseStateRequestBody(body);
            if (!parsed.ok) {
                logger?.debug?.(`[dsh-goal-contract] 状态路由拒绝（POST）：${parsed.error}`);
                res.statusCode = parsed.status;
                return res.end(JSON.stringify({ ok: false, error: parsed.error }));
            }
            wanted = parsed.value.sessionId;
            alignReadout = parsed.value.align ?? null;
            requestedEntryLimit = normalizeEntryLimit(parsed.value.entryLimit);
        } else {
            wanted = resolveRouteSessionId(url);
            requestedEntryLimit = resolveRouteEntryLimit(url);
        }

        // ★ 只认请求里**显式带来**的 sessionId：没有身份 = 不给数据。
        if (wanted === '') {
            logger?.debug?.('[dsh-goal-contract] 状态路由拒绝：请求里没有 sessionId');
            res.statusCode = 403;
            return res.end(JSON.stringify({ ok: false, error: 'session-id-required' }));
        }
        // 宿主不认识这个会话 → 不给数据（也不回任何契约内容）。
        //
        // ★ isKnownSession **允许返回 Promise**（2026-11-05 真机修复）：
        //   会话判定要问**宿主真实会话表**（懒解析 ctx.get('agents')）**和账本**
        //   （账本里有这个会话的条目 = 它用过本插件 = 认识）——
        //   后者是**异步**读，所以判定是异步的。
        //   `await` 一个布尔值原样透传 → 老的**同步**实现（测试里注入的那种）
        //   行为完全不变；判定自己抛错时按「不认识」处理（身份不明时宁可 403）。
        let knownSession = true;
        if (typeof isKnownSession === 'function') {
            try {
                knownSession = Boolean(await isKnownSession(wanted));
            } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                logger?.warn?.(`[dsh-goal-contract] 会话判定失败（按「不认识」处理）: ${error?.message ?? error}`);
                knownSession = false;
            }
        }
        if (!knownSession) {
            logger?.debug?.(`[dsh-goal-contract] 状态路由拒绝：宿主没见过的会话 ${wanted}`);
            res.statusCode = 403;
            return res.end(JSON.stringify({
                ok: false,
                error: 'session-not-current',
                sessionId: wanted,
            }));
        }

        try {
            const contract = await ledger.read(wanted);
            const ownEntries = await ledger.history(wanted);
            const revision = await ledger.currentRevision(wanted);
            // ★ 看板目标状态（账本归约）：最后一条状态事件说了算。
            //   只归约**本会话自己**的条目（相关会话的记录不参与）。
            const boardStatus = reduceGoalState(ownEntries);
            // ★ 相关会话（父会话 / 子会话）：面板要把**主代理与子代理分层**显示，
            //   所以除了本会话自己的记录，还要带上相关会话的记录（各自带自己的 goalId）。
            const related = listRelatedSessionsSafe(wanted);
            const allowed = new Set([wanted, ...related]);
            const entries = Array.isArray(ownEntries) ? [...ownEntries] : [];
            for (const other of related) {
                let otherEntries = [];
                try {
                    otherEntries = await ledger.history(other);
                } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                    logger?.warn?.(
                        `[dsh-goal-contract] 相关会话 ${other} 的台账读不出来（跳过这一段）: ${error?.message ?? error}`,
                    );
                }
                for (const entry of (Array.isArray(otherEntries) ? otherEntries : [])) {
                    if (!entry || typeof entry !== 'object') continue;
                    const owner = typeof entry.goalId === 'string' ? entry.goalId.trim() : '';
                    // ★ 没有归属标记的旧条目：按「存放在哪个 key 下就属于谁」处理。
                    entries.push(owner === '' ? { ...entry, goalId: other } : entry);
                }
            }
            // ★ 同源校验：返回的每一条都必须属于请求的这个会话（或它的相关会话）。
            //   账本被写串时（并发写的中间态、文件被改坏），这里当场挡住，
            //   **不回任何契约内容** —— 宁可 403，也不能把别的会话的目标送出去。
            const foreign = entries.filter((entry) => {
                const owner = typeof entry?.goalId === 'string' ? entry.goalId.trim() : '';
                return owner !== '' && !allowed.has(owner);
            });
            if (foreign.length > 0) {
                logger?.warn?.(
                    `[dsh-goal-contract] 状态路由拒绝：账本里混进了别的会话的条目（${foreign.length} 条），`
                    + '已按串数据处理（不返回任何契约内容）',
                );
                res.statusCode = 403;
                return res.end(JSON.stringify({
                    ok: false,
                    error: 'ledger-mismatch',
                    sessionId: wanted,
                }));
            }
            // ★ 来源信息：每条记录是**哪个会话**写的、那个会话是主代理还是子代理、
            //   它属于谁。拿不到就标「来源未知」（**不许瞎猜**）。
            const sourceIds = new Set([wanted]);
            for (const entry of entries) {
                const owner = typeof entry?.goalId === 'string' ? entry.goalId.trim() : '';
                if (owner !== '') sourceIds.add(owner);
            }
            const sources = Object.fromEntries(
                [...sourceIds].map((id) => [id, describeSessionSafe(id)]),
            );
            // ★★★ T3（回包瘦身）：面板默认只看**最近** `PANEL_ENTRY_LIMIT` 条。
            //   ★ 这里只裁「回给面板的那一份」—— 上面那些按全量算出来的派生字段
            //     （轮次 / 目标卡 / 未完结清单 / 召回记录 / 拦截留痕）**一个字都不改**。
            //   ★ 裁的是**末尾**（最新的在末尾）。
            const trimmed = trimEntriesToLimit(entries, requestedEntryLimit);
            res.statusCode = 200;
            // 原生目标的当前状态（**只读**）。反向不一致 → 标记 + **留痕**（不许静默）。
            const nativeGoal = loadNativeGoal(wanted, contract?.objective ?? '');
            if (nativeGoal && nativeGoal.mismatch === true) {
                try {
                    onNativeMismatch?.({
                        goalId: wanted,
                        native: String(nativeGoal.nativeObjective ?? ''),
                        board: String(nativeGoal.boardObjective ?? ''),
                    });
                } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                    logger?.warn?.(
                        `[dsh-goal-contract] 不一致留痕失败（不影响状态返回）: ${error?.message ?? error}`,
                    );
                }
            }
            // ★ 契约保鲜（第⑦条）用的债务清单：只算一次，debts 与 contractStale 共用。
            const debtsForState = typeof ledger.debts === 'function' ? await ledger.debts(wanted) : [];
            return res.end(JSON.stringify(buildStatePayload({
                sessionId: wanted,
                contract,
                revision,
                // ★★★ T3：`entries` 传**全量**（派生字段按它算），
                //   `visibleEntries` 传**裁剪后**那一份（回给面板的那一份）。
                entries,
                visibleEntries: trimmed.entries,
                entryTotal: trimmed.total,
                entriesTruncated: trimmed.truncated,
                // 人话附注（老记录的人话在这里补上；读不到就降级，不影响台账本身）。
                plainNotes: loadPlainNotes(),
                // ★★ v5（P2-2）：**召回记录**（从**账本的 note 事件**归约出来；面板「召回记录」读它）。
                //   ★ 真相只有一份：账本（append-only）—— 面板看到的召回历史与账本完全一致。
                recalls: buildRecallsPayload(entries, wanted),
                // ★★ v5（P3-3）：注入审计 + 按类开关（设置页的数据源）。
                // ★★ v5（P3-3）：注入审计 + 按类开关（设置页的数据源）。
                injectionToggles: readInjectionTogglesFile(stateDir),
                injectionAudit: readInjectionAuditFile(stateDir, 200),
                critic: loadCritic(),
                    // ★ 轮次控制（「设置」子页签那张卡片读它）。
                    stuck: loadStuck(),
                // ★★ 首次引导「该不该弹」（客户端那一次性的引导卡读 `onboarding.shouldShow`）。
                //   判据在**服务端**算（src/index.js 的 onboardingState 回调）：
                //   ① onboarding.json 不存在 / seen 不为 true；② 抽取模型那一路从没被单独配过。
                onboarding: await loadOnboarding(),
                // ★★ 二审「最近一次为什么没评审」（`reason` 只有四个取值；审过了就是 null）。
                criticUnreviewed: await loadCriticUnreviewed(),
                // 原生目标状态（只读）+ 反向不一致的标记。
                nativeGoal,
                // 会话级同步开关（按钮三态的数据源：enabled / source / available）。
                // ★ **必须传 wanted**（Bug B）：以前这里是 `loadNativeSync()`（无参），
                //   于是永远读的是「全局默认值」—— 写进去的是这个会话，
                //   读回来却是 `source: 'default'`，按钮一直显示「没开」。
                nativeSync: loadNativeSync(wanted, nativeGoal, boardStatus?.state),
                // ★ 看板目标状态：账本归约出来的（权威）+ 原生侧反向同步。
                //   只用**本会话自己**的条目归约（相关会话的记录不参与 ——
                //   别的会话完成目标，不该把本会话标成已完成）。
                goalStatus: buildGoalStatus({
                    boardState: boardStatus.state,
                    // ★★ 2026-11-25：把「有没有声明过目标」一起传进去 —— 没有它，
                    //   上面就只能拿 boardStatus.state 的默认值 'active' 冒充「进行中」。
                    started: boardStatus.started,
                    at: boardStatus.at,
                    reason: boardStatus.reason,
                    by: boardStatus.by,
                    nativeState: nativeGoal?.phase ?? '',
                }),
                // 来源信息（会话 id → { role, label, parentLabel }）：面板据此分层显示。
                sources,
                // ★ 欠账清单（面板第四块卡片的数据源）。
                debts: debtsForState,
                // ★ 对齐诊断读数（客户端量出来的，净化后回传）：面板的诊断区显示它。
                align: alignReadout,
                // ★ 目标变更闸：有没有在等我点头的变更（面板据此显示「允许改这一版」卡片）。
                goalChangePending: typeof goalChangePending === 'function'
                    ? (goalChangePending(wanted) ?? null)
                    : null,
                // ★★ t4：审批卡片：有没有在等我拍板的越界（面板据此显示那张「待你拍板」卡）。
                approvalPending: typeof approvalPending === 'function'
                    ? (approvalPending(wanted) ?? null)
                    : null,
                // ★★ 待答问题清单（面板「还有 N 个问题」的数据源）。
                //   ★ 读不到 / 抛错 → 空清单（**绝不让整条路由 500**）。
                pending: await loadPendingQuestions(wanted),
                // ★ 闸的诊断读数（只读）：`spokeThisTurn` 用来在真机上判断
                //   「自动续轮（goal round）算不算用户发话」——如果它一直是 true，
                //   说明续轮也触发 `agent/inbox/claimed`，闸会被架空，必须改判据。
                goalGateDebug: typeof goalGateDebug === 'function'
                    ? (goalGateDebug(wanted) ?? null)
                    : null,
            })));
        } catch (error) {
            logger?.warn?.(`[dsh-goal-contract] 状态路由读取账本失败: ${error?.message ?? error}`);
            res.statusCode = 500;
            return res.end(JSON.stringify({ ok: false, error: 'ledger-unavailable' }));
        }
    };
}

/**
 * 把状态路由挂到宿主的 webServer 上。
 *
 * ★ 必须**等 webServer 就绪再注册**（`ctx.inject(['webServer'], …)`）：
 *   插件挂载那一刻 webServer 往往还没起来。早期版本在 `apply` 里**同步**取
 *   `serviceOf(ctx, 'webServer')`，取不到就 warn 并放弃 → 路由**从未注册**，
 *   面板去取状态时拿到 404（实测：`GET /api/dsh-goal-contract/state` → status 404、
 *   content-type 空、body 空 —— 「目标」页签读不到数据）。
 *   改成 inject 之后：webServer 什么时候就绪，路由就什么时候挂上；
 *   一直没就绪（无头模式）也只是**不挂这条路由**，插件的其它能力照常工作。
 *
 * 注入回调体整体包 try/catch：注入回调一旦抛穿，会把宿主那一整个 fiber 拖垮
 * （真机实测症状：fiberPhase=failed、工具没进工具表）。失败只写诊断 + 一行 warn。
 *
 * @param {any} ctx 宿主上下文。
 * @param {{ledger: any, isKnownSession?: (sessionId: string) => boolean|Promise<boolean>, logger?: any, stateDir?: string, critic?: any, nativeGoalState?: (sessionId: string, objective: string) => any, onNativeMismatch?: (info: any) => void}} deps
 *   `stateDir`：插件状态目录 —— 人话附注 `<stateDir>/plain-notes.json` 在这里。
 * @returns {boolean} 是否**排上了**注册（真正挂上与否取决于 webServer 何时就绪）。
 */
export function registerStateRoute(ctx, {
    ledger,
    isKnownSession,
    logger = console,
    stateDir = '',
    critic = null,
    // ★ 轮次控制配置（面板「设置」子页签读它）：可以是函数（每次请求取最新值）。
    stuck = null,
    nativeGoalState = null,
    onNativeMismatch = null,
    syncStore = null,
    syncNativeGoal = null,
    describeSession = null,
    listRelatedSessions = null,
    updateCriticConfig = null,
    // ★ 写轮次控制配置（面板「设置」页保存时调它）：成功返回改完后的状态，失败返回 null。
    updateStuckConfig = null,
    // ★ 读模型清单的函数（宿主侧惰性解析 ctx.llm 后调它）。
    modelCatalog = null,
    // ★ 欠账写回（面板勾掉 / 新增）。
    applyDebtAction = null,
    // ★★ t5（2026-11-11）：目标变更闸的**点头通道**（面板上的「允许改这一版」按钮）。
    //   ★ 为什么这里必须收：以前 index.js 把这两个回调传进来了，
    //     **registerStateRoute 没收、也没往下传给 createStateRouteHandler** ——
    //     于是面板那条通道整个是死的（POST 一律 400 no-pending）。
    //     面板上也因此**永远看不到**「待点头」那张卡（goalChangePending 恒为 null）。
    //   这两个回调是那条通道的**唯一出入口**：不转发 = 按钮点了没反应。
    goalChangePending = null,
    // ★★★ t159（F14，§16）：那条「面板点头 → 记许可」的回调已随撤销通道一起删除
    //   （名字也不再出现）；下面的注释保留「不转发 = 面板那条路是死的」这条教训。
    // ★★ t5：待答问题的答案写回回调（**必须收下并转发** ——
    //   以前 t5 的那两个回调就是因为「收了没转发」
    //   而让面板那条通道整个是死的：不转发 = 按钮点了没反应）。
    answerGoalQuestion = null,
    // ★★ 待答问题清单（**只读**：面板「还有 N 个问题」的那两个键的数据源）。
    //   ★ **必须收下并转发给 createStateRouteHandler** ——
    //     「收了没转发 = 面板那条路整个是死的」（本仓 2026-11-06 踩过：
    //     `stuck` 收了没往下传 ⇒ 设置页默认值永远是空的）。
    //   签名：`(sessionId) => Array<{callId, status, questions}>`（**不抛**：抛出来只降级）。
    listPendingQuestions = null,
    // ★ 闸的诊断读数（只读，给面板看「这一轮用户发过话没有」）。
    goalGateDebug = null,
    // ★ 读**所有会话**的欠账（左侧栏那页用）。
    listAllDebts = null,
    // ★ 「定位」（面板点「定位」按钮 → 服务端按锚点检索当时的上下文）。
    locateDebt = null,
    // ★★ 首次引导「该不该弹」（只读）：载荷里的 `onboarding` 键的数据源。
    //   ★ **必须收下并转发给 createStateRouteHandler** ——
    //     「收了没转发 = 面板那条路整个是死的」（本仓 2026-11-06 踩过：
    //     `stuck` 收了没往下传 ⇒ 设置页默认值永远是空的）。
    onboardingState = null,
    // ★★ 二审「最近一次为什么没评审」（只读）：载荷里的 `criticUnreviewed` 键的数据源。
    criticUnreviewed = null,
    // ★★ t31：检测模式热切换之后的投影通知（**必须收下并转发** ——
    //   不转发 = 面板不知道模式变了，得等下次自己重新取）。
    //   签名：`(sessionId, mode) => Promise<void> | void`；**不抛**（失败只降级）。
    onSentinelModeChanged = null,
} = {}) {
    // ★★ t4：审批卡片的两条通道 —— 从**插件自己的服务**上取（t2 挂在 ctx 上的那个 goalContract 服务）。
    //   ★ 每次请求时**现取**（不缓存快照）：那三个通道是服务挂上之后才有的，
    //     路由注册早于它们就绪时，缓存下来的会是个半成品。
    //   ★ 服务名这里自己写一份（index.js → state-route.js 是**单向依赖**，反过来 import 会成环）；
    //     用例会断言它与 index.js 的 SERVICE_NAME 逐字相同（漂了就红）。
    const resolveApprovalService = () => {
        try {
            return serviceOf(ctx, GOAL_CONTRACT_SERVICE_NAME);
        } catch {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
            return null;
        }
    };
    const handler = createStateRouteHandler({
        ledger,
        isKnownSession,
        logger,
        stateDir,
        critic,
        // ★★ 2026-11-07：这一行就是「设置页默认值永远空」的**真根因**。
        //   registerStateRoute 收下了 stuck，却没往下传给 createStateRouteHandler →
        //   解构默认值 null → buildStatePayload 吐 stuck: null → 面板拿不到 → 下拉框空。
        //   （中间查了很多层：配置归一化正常、参数也传了、loadStuck 也没错，
        //     唯独这一处漏了。以后加"穿透两层的参数"要连着改三处：收、传、用。）
        stuck,
        nativeGoalState,
        onNativeMismatch,
        syncStore,
        // ★ 真正建 / 改原生目标的函数（开关打开时写路由会调它）。
        syncNativeGoal,
        describeSession,
        listRelatedSessions,
        updateCriticConfig,
        // ★★ t5：把「待点头」的**读侧**真的传下去（不传 = 面板看不到那张卡）。
        //   ★★★ t159（F14）：写侧那条「点头」回调已删（通道没有发送方），不再转发。
        goalChangePending,
        // ★★ t4：把审批卡片那两条通道**真的传下去**（不传 = 面板那张卡永远读不到内容、点了也没反应）。
        approvalPending: (sessionId) => {
            const reader = resolveApprovalService()?.readPendingApproval;
            if (typeof reader !== 'function') return null;
            try {
                return reader(sessionId) ?? null;
            } catch {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
                return null;
            }
        },
        allowApprovalDecision: async (sessionId, choice) => {
            const decide = resolveApprovalService()?.allowApprovalDecision;
            if (typeof decide !== 'function') return { ok: false, error: 'not-ready' };
            return decide(sessionId, choice);
        },
        // ★★ t5：把答案写回回调**真的传下去**（不传 = 面板点提交没有任何反应）。
        answerGoalQuestion,
        // ★★ 待答问题清单回调**真的传下去**（不传 = 载荷里永远没有那两个键，
        //   面板挂载时的兜底取数拿不到数据 ⇒ 真机上「还有 N 个问题」出不来）。
        listPendingQuestions,
        goalGateDebug,
            // ★ 轮次控制配置的写入（「设置」子页签的保存按钮走它）。
            updateStuckConfig,
        modelCatalog,
        applyDebtAction,
        listAllDebts,
        locateDebt,
        // ★★ 首次引导「该不该弹」+ 二审「最近一次为什么没评审」**真的传下去**
        //   （不传 = 载荷里永远没有这两个键 ⇒ 客户端读不到 ⇒ 引导一直弹 / 未评审一直看不见）。
        onboardingState,
        criticUnreviewed,
        // ★★ t31：检测模式热切换后的投影通知**真的传下去**（不传 = 面板要等下次自己重新取）。
        onSentinelModeChanged,
    });
    const inject = ctx?.inject;
    if (typeof inject !== 'function') {
        logger?.warn?.('[dsh-goal-contract] 宿主上下文没有 inject，目标状态路由未排上（面板会提示不可用）');
        return false;
    }
    try {
        inject.call(ctx, ['webServer'], (tctx) => {
            try {
                const server = tctx?.webServer;
                if (!server || typeof server.register !== 'function') {
                    logger?.warn?.('[dsh-goal-contract] 宿主没有 webServer，目标状态路由未挂上（面板会提示不可用）');
                    return;
                }
                // ★ 把宿主自己的请求闸接上：每次请求现读一次（宿主换实现也跟得上）。
                setStateRouteRequestGate(() => {
                    try {
                        // 照 dshmarket/src/index.ts:205 的官方写法：只用 ctx.get，绝不碰 tctx.connection。
                        // ★ 为什么不能碰 tctx.connection：它由兄弟插件 dsh-client-connection 在**它自己的
                        //   fiber** 上 provide，不在本插件的祖先链里 —— 宿主 cordis 代理上一读就抛
                        //   「cannot get property "connection" without inject」。而 `?.` 兜不住
                        //   「属性 getter 内部抛错」，`??` 又让左操作数先求值，于是每次请求都在这里炸，
                        //   宿主 webserver 把 handler 抛错兜底成 400 + 空体（真机实测）。
                        const connection = ctx?.get?.('connection');
                        const gate = connection?.requestRejection;
                        if (typeof gate !== 'function') return undefined;
                        return (request) => {
                            try {
                                const code = gate.call(connection, request);
                                return typeof code === 'number' ? code : undefined;
                            } catch {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
                                return undefined;
                            }
                        };
                    } catch {
     // degrade: 取 connection 本身抛错也不能让请求挂掉；拿不到闸就放行（与无闸版行为一致）。
                        // 取 connection 本身抛错也不能让请求挂掉；拿不到闸就放行（与无闸版行为一致）。
                        return undefined;
                    }
                });
                const unregister = server.register({
                    kind: 'prefix',
                    path: STATE_ROUTE_PREFIX,
                    handler,
                });
                if (typeof unregister === 'function' && typeof tctx?.effect === 'function') {
                    tctx.effect(() => () => {
                        try { unregister(); } catch {/* degrade: 注销失败不影响卸载 */ }
                    }, 'dsh-goal-contract: state route');
                }
                logger?.info?.('[dsh-goal-contract] 目标状态路由已挂上（webServer 就绪）');
            } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                logger?.warn?.(`[dsh-goal-contract] 目标状态路由注册失败: ${error?.message ?? error}`);
            }
        });
        return true;
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
        logger?.warn?.(`[dsh-goal-contract] 目标状态路由排注册失败: ${error?.message ?? error}`);
        return false;
    }
}
