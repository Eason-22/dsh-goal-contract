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

/**
 * 强制打断的三个检测器（**各自独立、各自可调**）。
 *
 * ★ 为什么做成一个嵌套对象而不是 6 个平铺键（交接文档 2.3 / 2026-11-26 用户拍板「A：三检测器全开」）：
 *   UI 与运行时都只读一个 `interrupt` 字段；以后加第四种检测器**不用再动配置形状**。
 *
 * ★ 顺序 = 展示顺序：工具连续失败 → 循环检测 → 文本重复。
 */
export const INTERRUPT_KINDS = Object.freeze(['toolFail', 'loop', 'textRepeat']);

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
    // ★ 强制打断（交接文档 2.3，2026-11-26 用户拍板「A：三检测器全开」）：
    //   三个检测器**各自独立、各自可调** —— 工具连续失败 6 次 / 循环 3 次 / 文本重复 30 次
    //   （文本重复有独立上限 MAX_TEXT_REPEAT_THRESHOLD = 100；另两个仍受 MAX_STUCK_THRESHOLD = 10 约束）。
    //   ★ 嵌套成一个对象（不是 6 个平铺键）：UI 与运行时只读 `interrupt` 一个字段，
    //     以后加第四种检测器不用再动形状。
    //   ★ 各检测器对象**深冻结**：默认值不许被谁就地改坏（改动一律走 normalizeStuckConfig 的深拷贝）。
    interrupt: Object.freeze({
        // ★★★ 2026-11-27：三个「强制打断」检测器**默认全部关闭**。
        //   原因：它们在正常干活时也会命中（反复跑同一条命令、反复贴表格、
        //   复述同一件事），命中就真的停掉这一轮，用户体感是「会话静默停止」。
        //   ★ 三个开关各自独立：在界面上逐个打开即可定位到底是哪一种在误判。
        //   ★ 只有显式 true 才算开（与下面 normalize 的口径一致）。
        // ★★★ 2026-11-28：三个检测器**默认全开**（用户 2026-11-26 拍板「A 三检测器全开」）。
        //   2026-11-27 曾改成默认全关，理由是「三种判据误报率不一样，逐个打开才能定位误杀」；
        //   用户 2026-11-28 明确要求按原拍板执行，故改回全开。
        //   误杀时的定位手段仍在：设置页可以**逐个单独关**（关掉其余两个，看是不是它）。
        toolFail: Object.freeze({ enabled: true, max: 6 }),
        loop: Object.freeze({ enabled: true, max: 3 }),
        textRepeat: Object.freeze({ enabled: true, max: 30 }),
    }),
});

/**
 * 阈值上限：防止把它配成一个大数，等于把闸关掉。
 *
 * ★ 2026-11-06 用户拍板：**最小 1、最大 10**，默认 2。
 *   设置页会按 Config schema 的 `.min(1).max(10)` 渲染成带范围的输入框。
 */
export const MAX_STUCK_THRESHOLD = 10;

/**
 * 文本重复的独立上限。
 *
 * ★ 2026-11-27 用户定为 30；★ 2026-11-28 用户把界面下拉改成 15/30/50/75/100 五档离散值
 *   → 上限跟着抬到 **100**（否则界面选 50/75/100 会被这里钳掉：界面选对了也存不进去）。
 *   默认值仍是 30（DEFAULT_STUCK_CONFIG.interrupt.textRepeat.max = 30）。
 *
 * ★ 为什么不复用 MAX_STUCK_THRESHOLD：那个常量管三件事——「连续 N 轮没进展」的 threshold、
 *   同一回合重试的 sameTurnMax、以及文本重复的 max。把文本重复抬到 30 时如果直接抬它，
 *   会把轮次判定的上限也一起放宽（用户没要求、也不该要求）。
 *   实测数据（docs/repeat-detection-measured.md）：1501 个真实文本块里，
 *   阈值 10 只命中过 1 次（还是人为构造），阈值 30 命中 0 —— 30 不会造成误报压力。
 */
export const MAX_TEXT_REPEAT_THRESHOLD = 100;

/** 阈值下限（与 Config schema 的 `.min(1)` 保持一致）。 */
export const MIN_STUCK_THRESHOLD = 1;

/**
 * 归一化「强制打断」的三个检测器（**每个各自独立、各自可调**）。
 *
 * ★ 口径（与总开关 `enabled` 同一套，别搞出第二套规则）：
 *   · `enabled`：**只有显式 false** 才算关；undefined / 缺值 / 老配置一律当**开**。
 *   · `max`：必须是 MIN~MAX 之间的整数；非法**回默认**（不是压到上限）并记一条说明。
 *   · `interrupt` 整个缺省 / 不是对象 → 三个检测器全部走默认（**老配置不炸**）。
 *
 * ★ 绝不抛错：任何非法输入都只是「回默认 + 记说明」。
 *
 * @param {unknown} raw 原始 `interrupt` 值（来自插件配置）。
 * @param {string[]} notes 说明收集器（就地追加）。
 * @returns {{ toolFail: {enabled: boolean, max: number}, loop: {enabled: boolean, max: number}, textRepeat: {enabled: boolean, max: number} }}
 *          **全新对象（深拷贝）**：调用方改了也不会污染 DEFAULT_STUCK_CONFIG。
 */
function normalizeInterruptConfig(raw, notes) {
    const defaults = DEFAULT_STUCK_CONFIG.interrupt;
    const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
    const source = isPlainObject(raw) ? raw : {};
    if (raw !== undefined && raw !== null && !isPlainObject(raw)) {
        notes.push(`interrupt=${JSON.stringify(raw)} 不是对象，已用默认`);
    }

    /** @type {{ [key: string]: { enabled: boolean, max: number } }} */
    const out = {};
    for (const kind of INTERRUPT_KINDS) {
        const def = defaults[kind];
        const rawKind = source[kind];
        const kindSource = isPlainObject(rawKind) ? rawKind : {};
        if (rawKind !== undefined && rawKind !== null && !isPlainObject(rawKind)) {
            notes.push(`interrupt.${kind}=${JSON.stringify(rawKind)} 不是对象，已用默认`);
        }

        // ★ 只有**显式 false** 才算关（undefined / 缺值一律当开，与总开关同口径）。
        // ★ 2026-11-27：只有**显式 true** 才算开（默认值本来就是 false）。
        //   原来写 `!== false`，等于「不填就算开」，与新的默认关口径相反。
        const enabled = kindSource.enabled === undefined

            ? def.enabled

            : kindSource.enabled !== false;

        // ★ max 必须是 MIN~MAX 的整数：非法**回默认**并说明（不是压到上限）。
        const rawMax = kindSource.max;
        let max = def.max;
        if (rawMax !== undefined) {
            const numeric = typeof rawMax === 'number'
                ? rawMax
                : (typeof rawMax === 'string' && rawMax.trim() !== '' ? Number(rawMax) : NaN);
            // ★ 文本重复用独立上限（100），其余两类仍用 MAX_STUCK_THRESHOLD（10）
            const upper = kind === 'textRepeat' ? MAX_TEXT_REPEAT_THRESHOLD : MAX_STUCK_THRESHOLD;
            if (Number.isInteger(numeric) && numeric >= MIN_STUCK_THRESHOLD && numeric <= upper) {
                max = numeric;
            } else {
                notes.push(`interrupt.${kind}.max=${JSON.stringify(rawMax)} 不是 ${MIN_STUCK_THRESHOLD}~${upper} 的整数，已用默认 ${def.max}`);
            }
        }

        out[kind] = { enabled, max };
    }
    return out;
}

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

    // ★ 强制打断的三个检测器（各自独立可调）：缺省 / 老配置一律走默认；
    //   非法值回默认 + 记说明，**绝不抛错**。
    const interrupt = normalizeInterruptConfig(source.interrupt, notes);

    return {
        enabled,
        threshold,
        action,
        sameTurnMax,
        sameTurnAction,
        // ★ 新增（2026-11-26）：三个检测器的生效值。**深拷贝** —— 调用方改了也不影响
        //   DEFAULT_STUCK_CONFIG（默认值是全局共享的，污染它等于污染所有后续调用）。
        interrupt,
        note: notes.join('；'),
        // ★ 逐条说明（数组）：`note`（字符串，老调用方在用）一个都不动；
        //   数组给 UI / 运行时遍历用（每条对应一个被回退的字段）。
        notes: [...notes],
    };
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
            + '**查到的结论必须写进账本**（用 goal_note（action:"add"）记一条：text 写查到的结论，cue 至少给一个线索——关键词 / 里程碑 / 路径），否则不算调研过。';
    }
    if (action === 'research-docs') {
        // ★ 2026-11-07 新增动作（同回合内判据专用，用户拍板要这个措辞）：
        //   光写「查文档」模型会随便翻两页交差，所以把三件事写死。
        return `${head}按当前配置：**立刻停下改代码，先把「宿主到底有什么」查清楚**——三件事都做：`
            + '① 用 `skill` 工具看官方技能文档（`cordis-plugin-development` / `cordis-composition-reference` 等）；'
            + '② 用 `cordis_inspect_*` 看**宿主实际有什么**（服务列表、事件签名、Slot 树、配置 schema）—— 这比读代码准；'
            + '③ 找**同类官方插件**看同一个 API 怎么用（它们能跑，说明那样写是对的）。'
            + '**查到的结论必须写进账本**（goal_note（action:"add"）记一条：text 写查到的结论，cue 至少给一个线索——关键词 / 里程碑 / 路径），否则不算查过。';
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
            + '**查到的结论必须写进账本**（goal_note（action:"add"）+ cue 至少给一个线索：关键词 / 里程碑 / 路径），否则不算调研过。';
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
/**
 * ★★★ t79：旧的「工具签名重复」判据。
 *
 * ★ 自 t79 起**不再驱动拦截**（evidence 留档，函数本体保留）——
 *   现在**只有 detectStuck 一条判据**（工具连续失败）。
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

/* ══════════════════════════════════════════════════════════════════════════
 * 车道 B：强制打断的三个检测器（2026-11-26，docs/plan-turn-control.md §C）
 *
 * ★ 边界（这张单最重要的一条）：这三个函数**只做判定**。
 *   不接线、不发消息、不读全局状态、不改任何既有行为 —— 接线（接到
 *   tools/pre-execute → deny）是**另一张单**的事。
 *   在那之前，它们只是被单测把判据钉死的纯函数。
 *
 * ★ 三个检测器各自独立、各自可调（接线那一步：命中任一就拦这一条调用）：
 *   · detectLoop       —— 工具调用「参数+结果」指纹连续没新东西 / 来回摆动
 *   · detectTextRepeat —— 一段输出按固定周期或块重复
 *   · detectUserReject —— 用户驳回分档（明确 vs 模糊）
 * ══════════════════════════════════════════════════════════════════════════ */

/** 循环检测的默认阈值：同一个「参数+结果」指纹连续出现几次就算命中。 */
export const DEFAULT_LOOP_THRESHOLD = 3;

/** 文本重复的默认阈值：同一个重复单元出现几次才算命中。 */
export const DEFAULT_TEXT_REPEAT_THRESHOLD = 6;

/** 实义字符（字母 / 汉字 / 数字）——用来判断重复单元是不是「真有内容」。 */
const MEANINGFUL_CHAR_RE = /[\p{L}\p{N}]/u;

/**
 * 阈值归一化：既允许直接传数字，也允许传 `{ threshold }` 对象。
 *
 * ★ 非法值一律退回默认（**绝不抛错** —— 检测器不该把调用方搞崩）。
 *
 * @param {unknown} options 阈值参数（数字或 `{ threshold }`）。
 * @param {number} fallback 非法时用的默认值。
 * @param {number} min 合法下限。
 * @returns {number} 归一化后的阈值。
 */
function normalizeThreshold(options, fallback, min) {
    const raw = typeof options === 'number'
        ? options
        : (options && typeof options === 'object' ? options.threshold : undefined);
    const n = Number(raw);
    if (!Number.isFinite(n) || n < min) return fallback;
    return Math.floor(n);
}

/**
 * 把工具参数变成稳定字符串（键排序 → 参数顺序不同也算同一次调用）。
 *
 * @param {unknown} value 原始参数。
 * @param {number} [depth] 递归深度上限（防循环引用打爆栈）。
 * @returns {string}
 */
function stableArgs(value, depth = 0) {
    if (value === null || value === undefined) return '';
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
    if (depth >= 6) return '…';
    if (Array.isArray(value)) return `[${value.map((item) => stableArgs(item, depth + 1)).join(',')}]`;
    if (typeof value === 'object') {
        try {
            const keys = Object.keys(value).sort();
            return `{${keys.map((k) => `${JSON.stringify(k)}:${stableArgs(value[k], depth + 1)}`).join(',')}}`;
        } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            return '[object]';
        }
    }
    return String(value);
}

/**
 * 一条工具调用的**指纹**：工具名 + 参数 + **结果**。
 *
 * ★ 结果**必须**在里面：同一条命令跑两次但输出变了 = 有进展，**不算循环**。
 *   这是交接文档的技术要求第 1 条；漏了它，这个检测器就只会抓「参数一样」。
 *
 * @param {{tool?: unknown, args?: unknown, resultText?: unknown}} entry 一条调用记录。
 * @returns {string}
 */
function loopFingerprint(entry) {
    const tool = String(entry?.tool ?? '');
    const args = stableArgs(entry?.args);
    const result = entry?.resultText === null || entry?.resultText === undefined
        ? ''
        : String(entry.resultText);
    return `${tool}\u0000${args}\u0000${result}`;
}

/**
 * 证据里用的一行摘要（工具名 + 参数摘要，截断）。
 *
 * @param {{tool?: unknown, args?: unknown}} entry 一条调用记录。
 * @returns {string}
 */
function describeEntry(entry) {
    const tool = String(entry?.tool ?? '').trim() || '(未知名工具)';
    const args = stableArgs(entry?.args);
    const brief = args.length > 60 ? `${args.slice(0, 60)}…` : args;
    return brief === '' ? tool : `${tool}(${brief})`;
}

/**
 * 判「循环」：同一个动作反复做，而且**结果也没变**。
 *
 * ★ 两条判据（命中任一）：
 *   ① **repeat** —— 「参数+结果」指纹连续出现 ≥ threshold 次，一点新东西都没有；
 *   ② **oscillate** —— 来回摆动 A→B→A→B（默认 threshold=3 → 连续**两个来回**就命中）。
 *
 * ★ 阈值参数化，默认 3（`detectLoop(history)` 或 `detectLoop(history, { threshold: 4 })`
 *   或 `detectLoop(history, 4)` 都认）。摆动需要的来回次数 = `max(2, ceil(threshold / 2))`，
 *   所以默认阈值下就是「两个来回」，阈值调大只会更严、不会更松。
 *
 * ★ 指纹**包含结果**（见 loopFingerprint）：同命令两次但输出变了 = 有进展，不算循环。
 *
 * @param {Array<{tool?: unknown, args?: unknown, resultText?: unknown, isError?: unknown, at?: unknown}>} history
 *        本轮工具调用历史（**顺序即时间序**）。
 * @param {{threshold?: number} | number} [options] 阈值。
 * @returns {{hit: boolean, kind: 'repeat' | 'oscillate' | '', evidence: string}}
 */
export function detectLoop(history, options = {}) {
    const threshold = normalizeThreshold(options, DEFAULT_LOOP_THRESHOLD, 2);
    const list = (Array.isArray(history) ? history : []).filter((e) => e && typeof e === 'object');
    const nothing = { hit: false, kind: '', evidence: '' };
    if (list.length === 0) return nothing;

    const prints = list.map((entry) => loopFingerprint(entry));

    // ① 「参数+结果」指纹连续 N 次一模一样 —— 一点新东西都没有 = 原地打转
    let bestStart = -1;
    let bestLen = 0;
    let i = 0;
    while (i < prints.length) {
        let j = i;
        while (j + 1 < prints.length && prints[j + 1] === prints[i]) j += 1;
        const len = j - i + 1;
        if (len > bestLen) { bestLen = len; bestStart = i; }
        i = j + 1;
    }
    if (bestLen >= threshold) {
        return {
            hit: true,
            kind: 'repeat',
            evidence: `连续 ${bestLen} 次「参数+结果」完全一样（第 ${bestStart + 1}–${bestStart + bestLen} 条）：${describeEntry(list[bestStart])}`,
        };
    }

    // ② 来回摆动：A→B→A→B（默认阈值 3 → 连续两个来回）
    const roundTrips = Math.max(2, Math.ceil(threshold / 2));
    const span = roundTrips * 2;
    for (let k = 0; k + span <= prints.length; k += 1) {
        if (prints[k] === prints[k + 1]) continue; // A≠B 才算摆动
        let ok = true;
        for (let m = 1; m < span; m += 1) {
            const expect = (m % 2 === 0) ? prints[k] : prints[k + 1];
            if (prints[k + m] !== expect) { ok = false; break; }
        }
        if (ok) {
            return {
                hit: true,
                kind: 'oscillate',
                evidence: `来回摆动 ${roundTrips} 个来回 A→B→A→B（第 ${k + 1}–${k + span} 条）：${describeEntry(list[k])} ⇄ ${describeEntry(list[k + 1])}`,
            };
        }
    }
    return nothing;
}

/**
 * 文本里最短的周期（KMP 前缀函数，O(n)）。
 *
 * @param {string} text 文本。
 * @returns {number} 周期长度（= 文本长度表示没有周期）。
 */
function smallestPeriod(text) {
    const n = text.length;
    const pi = new Array(n).fill(0);
    for (let i = 1; i < n; i += 1) {
        let j = pi[i - 1];
        while (j > 0 && text[i] !== text[j]) j = pi[j - 1];
        if (text[i] === text[j]) j += 1;
        pi[i] = j;
    }
    return n - pi[n - 1];
}

/**
 * text 是否以 p 为周期（末尾允许只重复半个单元）。
 *
 * @param {string} text 文本。
 * @param {number} p 周期长度。
 * @returns {boolean}
 */
function isPeriodic(text, p) {
    if (p <= 0 || p > text.length) return false;
    for (let i = p; i < text.length; i += 1) {
        if (text[i] !== text[i % p]) return false;
    }
    return true;
}

/**
 * 「整段文本周期性重复」的候选（周期及其倍数）。
 *
 * @param {string} text 文本。
 * @returns {Array<{unit: string, times: number}>}
 */
function charPeriodCandidates(text) {
    const out = [];
    const n = text.length;
    if (n < 2) return out;
    const p0 = smallestPeriod(text);
    if (p0 >= n || !isPeriodic(text, p0)) return out;
    for (let p = p0; p * 2 <= n; p += p0) {
        if (!isPeriodic(text, p)) continue;
        out.push({ unit: text.slice(0, p), times: Math.ceil(n / p) });
    }
    return out;
}

/**
 * 连续 size 行块是否完全一样。
 *
 * @param {string[]} lines 行数组。
 * @param {number} a 第一个块的起始行。
 * @param {number} b 第二个块的起始行。
 * @param {number} size 块大小（行数）。
 * @returns {boolean}
 */
function sameBlock(lines, a, b, size) {
    for (let k = 0; k < size; k += 1) {
        if (lines[a + k] !== lines[b + k]) return false;
    }
    return true;
}

/**
 * 「前面一段引言、后面整块重复」的候选（按行块找**连续**重复）。
 *
 * ★ 只看**连续**出现 —— 分散出现不算「输出在原地重复」。
 *
 * @param {string} text 文本。
 * @returns {Array<{unit: string, times: number}>}
 */
function blockCandidates(text) {
    const out = [];
    const lines = text.split(/\r?\n/);
    const L = lines.length;
    if (L < 2 || L > 2000) return out;
    const maxBlock = Math.min(4, Math.floor(L / 2));
    for (let size = 1; size <= maxBlock; size += 1) {
        for (let start = 0; start + size <= L; start += 1) {
            let times = 1;
            while (start + (times + 1) * size <= L && sameBlock(lines, start, start + times * size, size)) {
                times += 1;
            }
            if (times >= 2) {
                out.push({ unit: lines.slice(start, start + size).join('\n'), times });
            }
        }
    }
    return out;
}

/**
 * 防误判：这个重复单元是不是「真的有内容」。
 *
 * ★ 交接文档的技术要求第 3 条，两道闸都要过：
 *   ① 至少 2 个**不同**字符 —— 否则 `------`、`||||` 这种分隔线天天误报；
 *   ② 至少 30% 是**实义字符**（字母 / 汉字 / 数字）—— 否则 markdown 表格行
 *      `| a | b |`（2 个实义字 / 8 个字符 = 25%）会被误判成「在重复」。
 *
 * @param {string} unit 候选重复单元。
 * @returns {boolean}
 */
function isRealContent(unit) {
    const trimmed = String(unit ?? '').trim();
    if (trimmed.length === 0) return false;
    if (new Set(trimmed.split('')).size < 2) return false;
    let meaningful = 0;
    for (const ch of trimmed) {
        if (MEANINGFUL_CHAR_RE.test(ch)) meaningful += 1;
    }
    return meaningful / trimmed.length >= 0.3;
}

/**
 * 判「文本重复」：一段输出按固定周期 / 块反复出现同一段内容。
 *
 * ★ 阈值参数化，默认 6 次（`detectTextRepeat(text)` 或 `detectTextRepeat(text, 3)`
 *   或 `detectTextRepeat(text, { threshold: 3 })` 都认）。
 *
 * ★ 防误判（isRealContent）：markdown 表格线 `------`、表格行 `| a | b |`
 *   **不算**重复 —— 前者只有 1 个不同字符，后者实义字符只占 25%。
 *
 * ★ 选哪个单元：所有「出现次数 ≥ 阈值 且过了防误判」的候选里，取**出现次数最多**的
 *   那个（次数一样时取更长的单元）。也就是说「同一段话重复了 8 次」报 8 次，
 *   不会因为整段文本还有个更长的周期而把次数报小。
 *
 * @param {string} text 一段输出文本。
 * @param {{threshold?: number} | number} [options] 阈值。
 * @returns {{hit: boolean, unit: string, times: number}}
 */
export function detectTextRepeat(text, options = {}) {
    const threshold = normalizeThreshold(options, DEFAULT_TEXT_REPEAT_THRESHOLD, 2);
    const source = typeof text === 'string' ? text : String(text ?? '');
    const nothing = { hit: false, unit: '', times: 0 };
    if (source.trim().length === 0) return nothing;

    const candidates = [...charPeriodCandidates(source), ...blockCandidates(source)];
    const usable = candidates.filter((c) => c.times >= threshold && isRealContent(c.unit));
    if (usable.length === 0) return nothing;

    usable.sort((a, b) => (b.times - a.times) || (b.unit.length - a.unit.length));
    const best = usable[0];
    return { hit: true, unit: best.unit.trim(), times: best.times };
}

/** 明确驳回（高置信）：用户直接说「这不对 / 重做」。 */
const REJECT_SURE_PHRASES = Object.freeze([
    '不对', '错了', '重做', '重来', '还是不行', '不是我要的', '你没做到',
    '没有做到', '没做到', '不是这个', '方向不对', '搞错了', '弄错了', '完全不对',
]);

/** 模糊（低置信）：语气不明确，只能再问一次确认。 */
const REJECT_VAGUE_PHRASES = Object.freeze([
    '这样行吗', '这样可以么', '行不行', '对不对', '好像不太对', '不太对劲',
    '是不是可以', '你觉得呢', '有点问题', '嗯...',
]);

/**
 * 归一化用户原话：统一省略号、压掉空白影响。
 *
 * @param {unknown} text 用户原话。
 * @returns {string}
 */
function normalizeRejectText(text) {
    return String(text ?? '')
        .toLowerCase()
        .replace(/…/g, '...')
        .replace(/\s+/g, ' ');
}

/**
 * 判「用户驳回」，并分两档。
 *
 * ★ 明确（高置信）→ `{ hit: true, level: 'sure' }`：如「不对」「错了」「重做」
 *   「还是不行」「不是我要的」「你没做到」。
 * ★ 模糊（低置信）→ `{ hit: true, level: 'vague' }`：如「嗯…」「这样行吗」「好像不太对」。
 * ★ 其余 → `{ hit: false, level: '' }`。
 *
 * ★ 纯关键词 / 短语匹配，**不调用模型**（这是判定层，语义判断是上一层的事）。
 *
 * @param {string} text 用户发来的那句话。
 * @returns {{hit: boolean, level: 'sure' | 'vague' | ''}}
 */
export function detectUserReject(text) {
    const normalized = normalizeRejectText(text);
    if (normalized.trim().length === 0) return { hit: false, level: '' };
    const compact = normalized.replace(/\s+/g, '');
    // 「对不对」是反问、不是驳回 → 先把它遮住，别让「不对」把它当成明确驳回
    const masked = compact.replace(/对不对/g, '？？');

    // ① 明确驳回（高置信）
    for (const phrase of REJECT_SURE_PHRASES) {
        if (masked.includes(phrase)) return { hit: true, level: 'sure' };
    }
    // ② 模糊（低置信）
    for (const phrase of REJECT_VAGUE_PHRASES) {
        if (compact.includes(phrase)) return { hit: true, level: 'vague' };
    }
    return { hit: false, level: '' };
}
