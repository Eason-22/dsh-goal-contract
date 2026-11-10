/**
 * 轮次控制：同一个问题连续 N 轮没修好 → 强制按配置执行一个动作。
 *
 * ★ 为什么要有这个东西（2026-11-06 的真实教训）：
 *   AGENTS.md 第 9 条早就写了「同一个问题试两轮没结果就查资料」，
 *   但那条规矩**只靠模型自觉**——我在第 ⑥ 条上连续试了 18 轮才去调研，
 *   期间一直在「换个参数再试一次」，正是这条规矩要防的行为。
 *
 *   所以把它做成机制：**同一问题的指纹连续达到阈值 → 插件强制介入**，
 *   而不是等模型自己想起来。
 *
 * ★ 「同一个问题」怎么判定（这是本文件最关键的设计取舍）：
 *   用「工具名 + 归一化后的错误摘要」做**指纹**。
 *     · 工具名：区分「改 A 坏了」和「改 B 坏了」；
 *     · 错误摘要：把数字、路径、行号、时间戳归一化掉，
 *       否则「第 5 行报错」和「第 9 行报错」会被当成两个问题。
 *   **不做语义级判断**（「这是不是同一个 bug」）——那需要模型自己说，又回到自觉了。
 *   宁可漏判（换个说法就漏），也不要误判（把不同问题算成一个）。
 *
 * ★ 「轮」怎么算：由调用方传入的 `turn`（宿主的回合号）。同一个 turn 内的多次失败
 *   只算一轮里的多次尝试，不推进「轮数」——否则一轮里连试三次就触发了。
 */

/** 三种可选动作（配置项的下拉值）。 */
export const STUCK_ACTIONS = Object.freeze([
    // 只要求停下来汇报，不强制调研（最轻）
    'report-only',
    // 只要求去调研，不要求汇报（中等）
    'research',
    // 先调研、再汇报（最重，默认）
    'research-after',
]);

/**
 * 同一轮内同一指纹最多忍几次（**2026-11-07 新增**）。
 *
 * ★ 为什么要有这条（用户原话）：「记得要覆盖子代理，因为我昨天就遇到过一个子代理
 *   自己一直重试了几十次，耗时 1 小时」。
 *
 *   查清的事实：机制上**本来就覆盖子代理**（每个 agent 有自己的 sessionId，独立计数，
 *   `agent/pre-step` 也都会触发）。真正漏的是**判据口径**：
 *   原来的「跨轮」判据会把**同一轮内的重复失败合并成一条**（见 detectStuck 的 perTurn 去重），
 *   于是「一轮里原地重试 30 次」只算 1 条，streak 永远到不了阈值 —— 一小时就这么烧掉了。
 *
 *   6 次是根据「同一个错误连着 6 遍还不变」判断：正常调试换思路很少连撞 6 次同一指纹。
 */
export const DEFAULT_STUCK_MAX_SAME_TURN = 6;

/** 同回合内判据可选的动作（**只有 2 个**，2026-11-07 用户拍板）。 */
export const SAME_TURN_ACTIONS = Object.freeze([
    // 停下汇报：说清试过什么、结果如何、怀疑什么方向
    'report-only',
    // 查 DSH 文档 / 工具列表（新动作）：先把「宿主到底有什么」查清楚再动手
    'research-docs',
]);

/** 默认配置：开启、3 轮、调研后汇报；同回合内 6 次、查文档。 */
export const DEFAULT_STUCK_CONFIG = Object.freeze({
    // ★ 2026-11-07 用户要的**总开关**：「这个设置搞个总开关，也就是要不要用这个轮次控制功能」。
    //   关掉 = 整套轮次控制不动作（不记指纹、不注入提示），但配置值仍保留在面板上。
    enabled: true,
    // ★ 2026-11-07 用户拍板：默认从 2 改成 **3** —— 子代理内部跑 2 个 turn 很常见，2 太敏感。
    threshold: 3,
    action: 'research-after',
    // ★ 同回合内判据（专治「一个子代理在一轮里原地重试几十次」）：默认 6 次就停。
    sameTurnMax: DEFAULT_STUCK_MAX_SAME_TURN,
    // ★ 同回合内的动作只有 2 个可选，默认「查 DSH 文档 / 工具列表」。
    sameTurnAction: 'research-docs',
});

/**
 * 阈值上限：防止把它配成一个大数，等于把闸关掉。
 *
 * ★ 2026-11-06 用户拍板：**最小 1、最大 10**，默认 2。
 *   设置页会按 Config schema 的 `.min(1).max(10)` 渲染成带范围的输入框。
 */
export const MAX_STUCK_THRESHOLD = 10;

/** 阈值下限（与 Config schema 的 `.min(1)` 保持一致）。 */
export const MIN_STUCK_THRESHOLD = 1;

/**
 * 校验并归一化配置。任何非法值都退回默认，**绝不抛错**
 * （一个配置写错不该让整个插件装不上）。
 *
 * @param {unknown} raw 来自插件配置的原始值。
 * @returns {{ threshold: number, action: string, note: string }}
 *          `note` 说明哪一项被退回了默认（空串表示全部合法）。
 */
export function normalizeStuckConfig(raw) {
    const notes = [];
    const source = raw && typeof raw === 'object' ? raw : {};

    let threshold = Number(source.threshold);
    if (!Number.isInteger(threshold) || threshold < MIN_STUCK_THRESHOLD) {
        if (source.threshold !== undefined) notes.push(`threshold=${JSON.stringify(source.threshold)} 不是 ≥${MIN_STUCK_THRESHOLD} 的整数，已用默认 ${DEFAULT_STUCK_CONFIG.threshold}`);
        threshold = DEFAULT_STUCK_CONFIG.threshold;
    } else if (threshold > MAX_STUCK_THRESHOLD) {
        notes.push(`threshold=${threshold} 超过上限 ${MAX_STUCK_THRESHOLD}，已按上限处理`);
        threshold = MAX_STUCK_THRESHOLD;
    }

    let action = typeof source.action === 'string' ? source.action.trim() : '';
    if (!STUCK_ACTIONS.includes(action)) {
        if (source.action !== undefined) notes.push(`action=${JSON.stringify(source.action)} 不在 ${STUCK_ACTIONS.join(' / ')} 里，已用默认 ${DEFAULT_STUCK_CONFIG.action}`);
        action = DEFAULT_STUCK_CONFIG.action;
    }

    // ★ 总开关（2026-11-07 用户要求）：只有**显式 false** 才算关；
    //   undefined / 缺字段 / 老配置一律当**开**（默认值与 DEFAULT_STUCK_CONFIG 一致）。
    const enabled = source.enabled === undefined
        ? DEFAULT_STUCK_CONFIG.enabled
        : source.enabled !== false;

    // ★ 同回合内判据（2026-11-07）：次数 + 动作，两个都独立可配。
    let sameTurnMax = Number(source.sameTurnMax);
    if (!Number.isInteger(sameTurnMax) || sameTurnMax < 2) {
        if (source.sameTurnMax !== undefined) {
            notes.push(`sameTurnMax=${JSON.stringify(source.sameTurnMax)} 不是 ≥2 的整数，已用默认 ${DEFAULT_STUCK_CONFIG.sameTurnMax}`);
        }
        sameTurnMax = DEFAULT_STUCK_CONFIG.sameTurnMax;
    } else if (sameTurnMax > MAX_STUCK_THRESHOLD) {
        notes.push(`sameTurnMax=${sameTurnMax} 超过上限 ${MAX_STUCK_THRESHOLD}，已按上限处理`);
        sameTurnMax = MAX_STUCK_THRESHOLD;
    }
    let sameTurnAction = typeof source.sameTurnAction === 'string' ? source.sameTurnAction.trim() : '';
    if (!SAME_TURN_ACTIONS.includes(sameTurnAction)) {
        if (source.sameTurnAction !== undefined) {
            notes.push(`sameTurnAction=${JSON.stringify(source.sameTurnAction)} 不在可选范围内`);
        }
        sameTurnAction = DEFAULT_STUCK_CONFIG.sameTurnAction;
    }

    return { enabled, threshold, action, sameTurnMax, sameTurnAction, note: notes.join('；') };
}

/**
 * 把一条工具失败归一化成稳定指纹。
 *
 * ★ 归一化的目的是「同一个错误的不同样貌要算同一个」：
 *   行号、数字、十六进制、路径、引号里的可变部分都要抹掉。
 *
 * @param {unknown} toolName 工具名。
 * @param {unknown} reason 失败原因（错误消息 / 拒绝理由）。
 * @returns {string} 形如 `write::t h r o w` 的指纹；信息不足时返回空串（不参与判定）。
 */
export function stuckFingerprint(toolName, reason) {
    const tool = String(toolName ?? '').trim();
    if (tool === '') return '';
    const raw = String(reason ?? '')
        .toLowerCase()
        // 绝对路径（Windows / POSIX）——路径不同不代表问题不同
        .replace(/[a-z]:[\\/][^\s'"]*/gu, '<path>')
        .replace(/\/[^\s'"]*\//gu, '<path>')
        // 行号 / 列号 / 纯数字
        .replace(/\b\d+\b/gu, '<n>')
        // 十六进制 / 哈希
        .replace(/\b[0-9a-f]{8,}\b/gu, '<hex>')
        // 引号里的内容（通常是具体的值）
        .replace(/['"`][^'"`]*['"`]/gu, '<s>')
        .replace(/\s+/gu, ' ')
        .trim()
        .slice(0, 120);
    // 只保留字母，做成一个粗粒度的「错误形状」——这样词序变化也能合并
    const shape = raw.replace(/[^\p{L}]+/gu, '').slice(0, 60);
    return shape === '' ? `${tool}::` : `${tool}::${shape}`;
}

/**
 * 从一串失败记录里找出「连续达到阈值」的那个指纹。
 *
 * ★ 「连续」的口径（重要）：按**轮次**去重后看末尾。
 *   例：记录依次是 A轮1、A轮2、A轮3，阈值 2 → 命中 A（连续 3 轮）。
 *       记录是 A轮1、B轮2、A轮3 → **不命中**（A 中间断过）。
 *   这样「同一个问题」才真的等于「一直没绕过去」。
 *
 * @param {Array<{ fingerprint?: string, turn?: number }>} records 失败记录（按时间正序）。
 * @param {{ threshold?: number }} [options] 阈值。
 * @returns {{ hit: boolean, fingerprint: string, streak: number, turns: number[] }}
 */
export function detectStuck(records, options = {}) {
    const threshold = Number.isInteger(options.threshold) && options.threshold >= 1
        ? options.threshold
        : DEFAULT_STUCK_CONFIG.threshold;
    // ★ 同轮判据的阈值（0 / 非法 = 关掉这条判据）。
    const maxPerTurn = Number.isInteger(options.maxPerTurn) && options.maxPerTurn >= 2
        ? options.maxPerTurn
        : DEFAULT_STUCK_MAX_SAME_TURN;
    const list = Array.isArray(records) ? records : [];
    const nothing = { hit: false, fingerprint: '', streak: 0, turns: [] };

    // 只保留有指纹的记录，并按「轮」聚合：同一轮同一个指纹只记一次
    /** @type {Array<{ fingerprint: string, turn: number }>} */
    const perTurn = [];
    for (const record of list) {
        const fingerprint = String(record?.fingerprint ?? '');
        if (fingerprint === '') continue;
        const turn = Number(record?.turn);
        const t = Number.isFinite(turn) ? turn : -1;
        const last = perTurn[perTurn.length - 1];
        if (last && last.fingerprint === fingerprint && last.turn === t) continue;
        perTurn.push({ fingerprint, turn: t });
    }
    if (perTurn.length === 0) return nothing;

    // ★★ 2026-11-07 同轮判据（专治「一个子代理在一轮里原地重试几十次」）：
    //   上面 perTurn 的 `last.turn === t` 去重是为了算「跨轮连续」，
    //   但副作用是把**同一轮内的重复失败抹平了** —— 一轮里撞 30 次同一错误只算 1 条，
    //   streak 永远到不了阈值。真实代价：用户昨天烧掉 1 小时。
    //   这里按**原始记录**数一次「同一个 (指纹, 轮) 出现了几次」，够数就算卡住。
    if (maxPerTurn > 0 && list.length > 0) {
        const counts = new Map();
        for (const record of list) {
            const fingerprint = String(record?.fingerprint ?? '');
            if (fingerprint === '') continue;
            const turn = Number(record?.turn);
            const t = Number.isFinite(turn) ? turn : -1;
            const key = `${fingerprint}\u0000${t}`;
            counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        const lastRecord = list[list.length - 1];
        const lastFingerprint = String(lastRecord?.fingerprint ?? '');
        if (lastFingerprint !== '') {
            const turn = Number(lastRecord?.turn);
            const t = Number.isFinite(turn) ? turn : -1;
            const same = counts.get(`${lastFingerprint}\u0000${t}`) ?? 0;
            if (same >= maxPerTurn) {
                return {
                    hit: true,
                    fingerprint: lastFingerprint,
                    streak: same,
                    turns: [t],
                    reason: 'same-turn',
                };
            }
        }
    }

    // 末尾连续相同的指纹
    const tail = perTurn[perTurn.length - 1].fingerprint;
    let streak = 0;
    /** @type {number[]} */
    const turns = [];
    for (let i = perTurn.length - 1; i >= 0; i -= 1) {
        if (perTurn[i].fingerprint !== tail) break;
        streak += 1;
        turns.unshift(perTurn[i].turn);
    }
    return { hit: streak >= threshold, fingerprint: tail, streak, turns };
}

/**
 * 三种动作对应的**强制指令**文案。
 *
 * ★ 文案必须写清三件事：① 你现在卡住了（给读数）；② 必须做什么（不是建议）；
 *   ③ 怎么算做完（留痕要求）。只写「请调研」等于没写。
 *
 * @param {string} action 三种动作之一。
 * @param {{ count?: number, toolName?: string, reason?: string }} [detail] 现场读数。
 * @returns {string} 注入到 pre-step 的强制指令；动作非法时返回空串。
 */
export function stuckInstruction(action, detail = {}) {
    const count = Number(detail.count);
    const rounds = Number.isFinite(count) ? count : 0;
    const tool = String(detail.toolName ?? '').trim();
    const where = tool === '' ? '' : `（工具：${tool}）`;
    // ★ 2026-11-07：两种卡住要**说清楚是哪一种**，否则模型看到「连续 6 轮」会以为跨了 6 轮。
    const head = detail.reason === 'same-turn'
        ? `【轮次控制】同一个错误**在同一个回合里**已经连续失败 ${rounds} 次${where}`
            + ' —— 你没有换思路，只是在原地重试。'
        : `【轮次控制】同一个问题已经连续 ${rounds} 轮没有进展${where}。`;

    if (action === 'report-only') {
        return `${head}按当前配置：**立刻停下，向用户汇报**——说清已经试过哪几种办法、每一种的结果、你现在怀疑的方向。`
            + '不许再换参数试一次就当进展。汇报完把结论写进账本再继续。';
    }
    if (action === 'research') {
        // ★ 2026-11-07 用户要求「描述与行为一致，不一致以描述为准」：
        //   描述是「先查资料（至少 3 份），按调研结果交叉对比后自己动手改」，
        //   所以这里必须写明**份数**、**交叉对比**、**然后自己动手改**三件事。
        return `${head}按当前配置：**立刻停下改代码，先去查资料**——本次**至少查 3 份**：`
            + '① 技能文档（cordis-plugin-development 等，看官方 API 说明）；'
            + '② 同类官方插件怎么用同一个 API（它们能跑，说明那样写是对的）；'
            + '③ 代码知识图谱（查真实调用关系，别凭直觉猜上下游）。'
            + '**把这几份的结论交叉对比**：互相矛盾的地方要说明你采信哪一份、为什么；'
            + '然后**按调研结果自己动手改**。'
            + '**查到的结论必须写进账本**（用 goal_owe 记一条，evidence 写你查了哪份文档/哪个文件的哪一行），否则不算调研过。';
    }
    if (action === 'research-docs') {
        // ★ 2026-11-07 新增动作（同回合内判据专用，用户拍板要这个措辞）：
        //   光写「查文档」模型会随便翻两页交差，所以把三件事写死。
        return `${head}按当前配置：**立刻停下改代码，先把「宿主到底有什么」查清楚**——三件事都做：`
            + '① 用 `skill` 工具看官方技能文档（`cordis-plugin-development` / `cordis-composition-reference` 等）；'
            + '② 用 `cordis_inspect_*` 看**宿主实际有什么**（服务列表、事件签名、Slot 树、配置 schema）—— 这比读代码准；'
            + '③ 找**同类官方插件**看同一个 API 怎么用（它们能跑，说明那样写是对的）。'
            + '**查到的结论必须写进账本**（goal_owe 记一条，evidence 写清看了哪份文档/哪个文件的哪一行），否则不算查过。';
    }
    if (action === 'research-after') {
        // ★ 同上：描述是「同上，但先把调研结论汇报给你，再动手」——
        //   所以顺序必须是 查资料 → 交叉对比 → **汇报** → 才动手（不是先改再汇报）。
        return `${head}按当前配置：**先停下，查资料 → 交叉对比 → 汇报 → 再动手**——本次**至少查 3 份**：`
            + '① 技能文档（cordis-plugin-development 等）；'
            + '② 同类官方插件怎么用同一个 API；'
            + '③ 代码知识图谱。'
            + '**交叉对比**（矛盾处说明采信哪一份、为什么），'
            + '**然后先向用户汇报**：查到了什么、原来的判断错在哪、接下来要改什么。'
            + '**汇报完再动手改**（不许先改再汇报）。'
            + '**查到的结论必须写进账本**（goal_owe + evidence 写清查了哪份文档/哪个文件的哪一行），否则不算调研过。';
    }
    return '';
}

/**
 * 判「**同一动作反复重试**」—— 契约第⑩条的第二种判据（2026-11-07 用户批准）。
 *
 * ★ 为什么需要它：原来的判据只看「工具报错」，而真机上大量卡住是「工具都成功、但同一个动作反复做」。
 *   用户实测那个会话（13:00-13:21）里，**同一个工具、同一份参数**调了 3 次，
 *   第 4 次才换签名 —— 这就是「返工 3 次」，但工具一次都没报错。
 *
 * ★ 判据两条，**必须同时满足**（单靠第一条会误报）：
 *   ① 同一个签名在窗口里出现 ≥ threshold 轮（默认 3，跟 AgentLoopGuard 的默认值一致）；
 *   ② **其中至少一轮「只有这一个动作」**（这一轮没干别的，纯粹在重试）。
 *
 *   为什么要第二条：真机数据里那个会话 turn=24 干了 **148 种**工具（在真干活），
 *   如果只看①，turn 23（claim + glob）就已经算「重复 3 次」了 —— 但那时它是正常推进。
 *   真正该拦的是 turn=25：**只有 claim_task 一件事**。
 *
 * ★ 阈值来源：LoopFuse 的 REPEAT（同一 (tool,args) N 次）+ AgentLoopGuard 的默认值（3 次）。
 *   不是拍脑袋。
 *
 * @param {Array<{turn?: number, tools?: string[]}>} actions 账本里的 action 记录（按时间正序）。
 * @param {{threshold?: number, window?: number}} [options]
 * @returns {{hit: boolean, signature?: string, count?: number, thinTurns?: number[]}}
 */
/** ★★★ t79：中断阈值默认值（提醒阈值沿用 DEFAULT_STUCK_CONFIG.threshold = 3）。 */
export const DEFAULT_STUCK_STOP_THRESHOLD = 5;

/** 计入「未进展」的折算结果（核对称 suspicious 的已被折成 no-progress）。 */
const STALL_OUTCOMES = new Set(['no-progress', 'blocked', 'failed']);

/**
 * ★★★ t79：**主判据** —— 同一 intent 连续几轮没进展。
 *
 * 为什么不用 detectRepetition：那个签名是「工具名:参数哈希」，真实干活每轮参数都不同 →
 * 永不重复 → 永不触发（实测连续 6 轮卡同一件事，一次没拦）；偶尔参数真重复，
 * 又被「某轮只调一个工具」挡掉。两个方向都瞎。
 * 「同一件事」只存在于**声明的意图**里 —— 所以数 kind=round 的连续未进展。
 *
 * ★ 两级（用户明确要求，不许做成一级）：
 *   · streak >= remindAt（默认 3） → level='remind'，**只提醒、不拦**；
 *   · streak >= stopAt（默认 5）   → level='stop'，升级为硬性停止。
 *   · 中间出现 progressed → 连续段被打断，自然清零。
 *
 * @param {Array<object>} rounds 账本里 kind=round 的条目（时间正序）。
 * @param {{remindAt?: number, stopAt?: number}} [options] 两级阈值。
 * @returns {{level: string, streak: number, intent: string, remindAt: number, stopAt: number}}
 */
export function judgeRoundStall(rounds, options = {}) {
    const list = (Array.isArray(rounds) ? rounds : []).filter((entry) => entry && typeof entry === 'object');
    const remindAt = Number.isInteger(Number(options.remindAt)) && Number(options.remindAt) >= 1
        ? Number(options.remindAt)
        : DEFAULT_STUCK_CONFIG.threshold;
    const rawStop = Number.isInteger(Number(options.stopAt)) && Number(options.stopAt) >= 1
        ? Number(options.stopAt)
        : DEFAULT_STUCK_STOP_THRESHOLD;
    const stopAt = Math.max(rawStop, remindAt);
    let streak = 0;
    let intent = '';
    for (let i = list.length - 1; i >= 0; i -= 1) {
        const outcome = String(list[i]?.effectiveOutcome ?? list[i]?.outcome ?? '');
        if (!STALL_OUTCOMES.has(outcome)) break;
        streak += 1;
        intent = String(list[i]?.intent ?? '');
    }
    let level = 'none';
    if (streak >= stopAt) level = 'stop';
    else if (streak >= remindAt) level = 'remind';
    return { level, streak, intent, remindAt, stopAt };
}

/**
 * ★★★ t79：旧的「工具签名重复」判据。
 *
 * ★ 自 t79 起**不再驱动拦截**（evidence 留档，函数本体保留）——
 *   主判据已换成 judgeRoundStall（按声明的 intent 连续未进展）。
 */
export function detectRepetition(actions, options = {}) {
    const threshold = Number.isFinite(Number(options.threshold))
        ? Math.max(2, Math.floor(Number(options.threshold)))
        : 3;
    const window = Number.isFinite(Number(options.window))
        ? Math.max(threshold, Math.floor(Number(options.window)))
        : 10;
    const list = (Array.isArray(actions) ? actions : []).slice(-window);

    /** 签名 → 它出现在哪些「条」里（下标）。 */
    const seen = new Map();
    for (let i = 0; i < list.length; i += 1) {
        const tools = Array.isArray(list[i]?.tools) ? list[i].tools : [];
        for (const sig of tools) {
            const arr = seen.get(sig) ?? [];
            arr.push(i);
            seen.set(sig, arr);
        }
    }

    // 找出所有满足两条判据的签名，取「出现次数最多」的那个（最像卡住）
    let best = null;
    for (const [signature, indexes] of seen) {
        if (indexes.length < threshold) continue;
        const thin = indexes.filter((i) => {
            const tools = Array.isArray(list[i]?.tools) ? list[i].tools : [];
            return tools.length === 1;
        });
        if (thin.length === 0) continue;
        if (best === null || indexes.length > best.count) {
            best = {
                signature,
                count: indexes.length,
                thinTurns: thin.map((i) => Number(list[i]?.turn ?? 0)),
            };
        }
    }

    if (best === null) return { hit: false };
    return { hit: true, signature: best.signature, count: best.count, thinTurns: best.thinTurns };
}
