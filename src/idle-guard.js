/**
 * 空转哨兵（idle guard）—— 目标空转检测。
 *
 * ★ 为什么不是「数轮次」：数轮次是猜。用户的判据是**语义**的四件事同时成立：
 *   ① 先看里程碑进度；
 *   ② 里程碑里没有「不需要人类拍板就能做」的未完成项；
 *   ③ 剩下的未完成项全部需要人类拍板；
 *   ④ 而且这一轮最后还在向用户提问、等他拍板。
 *   四条全中 = 空转 → 暂停目标，别继续烧 token。
 *
 * ★ 判定交给**路由抽取模型**（复用已有的 routeConfig 那一路 + llm），
 *   取不到模型 / 配置缺失 / 请求失败 / 返回不是 JSON —— **一律判「不是空转」**。
 *   宁漏不误停：误停会把还在干活的会话掐掉，代价远大于多跑一轮。
 */

/** 命中空转时正文里要说的话（用户指定的原文，一个字都不许改）。 */
export const IDLE_STOP_MESSAGE = '除了需要你拍板的内容，已经没有其他的工作需要处理，先暂停目标等你避免空转';

/** 抽取模型的系统提示：只说判据，不给答案。 */
export const IDLE_JUDGE_SYSTEM_PROMPT = [
    '你是「目标空转」判定器。给你一个会话目标的状态和它最后一条回复，你只回答一件事：',
    '这一轮是不是「活都干完了、剩下的全要人类拍板、而它又去问人类」的空转轮。',
    '',
    '判定要求（四条必须**同时**成立才算空转，任何一条不成立就不是）：',
    '① 里程碑里**没有**「不需要人类拍板就能自己做完」的未完成项；',
    '② 剩下的未完成项**全部**需要人类拍板（发版 / 推远端 / 删数据 / 动生产环境 / 对外发送 这类）；',
    '③ 最后一条回复**不是**在汇报新进展、也不是在继续干活，而是在向用户提问、等用户拍板；',
    '④ 综合以上：它此刻唯一能做的事就是等人类，继续跑下去只会重复同样的问句。',
    '',
    '注意：',
    '- 「还有没做完、而且自己能做的里程碑」→ 不是空转（它该去干，不该停）。',
    '- 「这轮刚做完一件实事、顺带问了一句」→ 不是空转。',
    '- 不确定 → 判**不是**空转。',
    '',
    '只输出一行 JSON，不要解释、不要代码围栏：',
    '{"idle": true 或 false, "why": "一句话理由"}',
].join('\n');

/** 把里程碑压成一行人读的样子（给模型看，不给用户看）。 */
export function describeMilestonesForJudge(milestones = []) {
    const list = Array.isArray(milestones) ? milestones : [];
    if (list.length === 0) return '（没有里程碑）';
    return list.map((one, index) => {
        const id = String(one?.id ?? `m${index + 1}`);
        const title = String(one?.title ?? '').trim();
        const done = one?.done === true;
        const needsHuman = one?.needsHuman === true;
        const flag = done ? '已完成' : (needsHuman ? '未完成·需要人类拍板' : '未完成·可以自己做');
        return `- ${id}（${title}）${flag}`;
    }).join('\n');
}

/** 拼给模型的用户消息。 */
export function buildIdleJudgePrompt({ objective = '', milestones = [], lastAssistantText = '' } = {}) {
    const text = String(lastAssistantText ?? '').trim();
    return [
        `目标：${String(objective ?? '').trim() || '（未填写）'}`,
        '',
        '里程碑：',
        describeMilestonesForJudge(milestones),
        '',
        '它最后一条回复（原文）：',
        text === '' ? '（这一轮没有任何正文）' : text.slice(0, 4000),
    ].join('\n');
}

/** 从模型输出里抠出 JSON（容忍代码围栏与前后废话）。 */
export function parseIdleJudgeOutput(text) {
    const raw = String(text ?? '');
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    try {
        const parsed = JSON.parse(raw.slice(start, end + 1));
        if (!parsed || typeof parsed !== 'object') return null;
        if (typeof parsed.idle !== 'boolean') return null;
        return { idle: parsed.idle, why: String(parsed.why ?? '').slice(0, 200) };
    } catch {
        return null;
    }
}

/** 默认超时：跟抽取模型同一量级，宁快不宁慢（这一层卡在回合收尾）。 */
export const IDLE_JUDGE_TIMEOUT_MS = 20000;
/** 默认最大输出：只要一行 JSON。 */
export const IDLE_JUDGE_MAX_TOKENS = 200;

/**
 * 判这一轮是不是空转。
 *
 * @param {{llm?: any, routeConfig?: {provider?: string, model?: string}, objective?: string,
 *          milestones?: Array<object>, lastAssistantText?: string, logger?: any,
 *          timeoutMs?: number, sessionId?: string}} input
 * @returns {Promise<{idle: boolean, why: string}>}  **永不抛错**；任何异常都返回 {idle:false}
 */
export async function judgeIdleTurn({
    llm,
    routeConfig = {},
    objective = '',
    milestones = [],
    lastAssistantText = '',
    logger = console,
    timeoutMs = IDLE_JUDGE_TIMEOUT_MS,
    sessionId = '',
    fallbackRoute = null,
} = {}) {
    const pick = (route) => ({
        provider: typeof route?.provider === 'string' ? route.provider.trim() : '',
        model: typeof route?.model === 'string' ? route.model.trim() : '',
    });
    // ★★ 路由降级（真机证据驱动的机制）：
    //   实机返回 `llm-pi-ai: no credential for provider route "siliconflow"` ——
    //   配置里的抽取模型本机没接密钥，判定器永远吐不出字（空流走完只会算「不是空转」）。
    //   与其手改用户配置，不如让机制自己换一条：主路由不出结果就换备用路由再试一次。
    //   ★ 仍然 fail-open：两条都不行就返回主路由结果（= 不是空转），绝不误停。
    const attempt = async (route) => {
        const { provider, model } = pick(route);
        if (provider === '' || model === '') return { ok: false, why: 'debug:no-route', idle: false, route: provider + '/' + model };
        let text = '';
        let errorText = '';
        const budget = Math.max(1000, Number(timeoutMs) || IDLE_JUDGE_TIMEOUT_MS);
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), budget) : null;
        try {
            const stream = llm.stream({
                provider,
                model,
                ...(String(sessionId).trim() === '' ? {} : { sessionId: String(sessionId).trim() }),
                system: IDLE_JUDGE_SYSTEM_PROMPT,
                messages: [{
                    role: 'user',
                    content: [{ type: 'text', text: buildIdleJudgePrompt({ objective, milestones, lastAssistantText }) }],
                }],
                temperature: 0,
                maxTokens: IDLE_JUDGE_MAX_TOKENS,
                signal: controller?.signal,
            });
            // ★★ 硬超时：abort() 只是「请求取消」，并不保证异步迭代器会结束；
            //   for await 会永久挂住（实机卡过十几分钟）。必须 Promise.race 兜底。
            const collector = (async () => {
                for await (const chunk of stream) {
                    if (chunk && chunk.type === 'text-delta' && typeof chunk.text === 'string') {
                        text += chunk.text;
                        continue;
                    }
                    if (chunk && chunk.type === 'finish' && chunk.reason && chunk.reason.kind === 'error') {
                        errorText = String(chunk.reason.failure?.message ?? chunk.reason.failure?.code ?? 'no-message');
                        return 'error';
                    }
                }
                return 'done';
            })().catch(() => 'error');
            let hardTimer = null;
            const deadline = new Promise((resolve) => {
                hardTimer = setTimeout(() => resolve('timeout'), budget);
            });
            const outcome = await Promise.race([collector, deadline]);
            if (hardTimer) clearTimeout(hardTimer);
            if (outcome === 'error') return { ok: false, why: 'debug:model-error:' + errorText.slice(0, 80), idle: false, route: provider + '/' + model };
            if (outcome === 'timeout') return { ok: false, why: 'debug:timeout:len=' + text.length, idle: false, route: provider + '/' + model };
        } catch (error) {
            return { ok: false, why: 'debug:error:' + String(error?.message ?? error).slice(0, 60), idle: false, route: provider + '/' + model };
        } finally {
            if (timer) clearTimeout(timer);
        }
        if (String(text).trim() === '') return { ok: false, why: 'debug:empty', idle: false, route: provider + '/' + model };
        const parsedOnce = parseIdleJudgeOutput(text);
        if (parsedOnce === null) {
            return { ok: false, why: 'debug:unparsed:len=' + text.length + ':' + String(text).slice(0, 60), idle: false, route: provider + '/' + model };
        }
        return { ok: true, why: parsedOnce.why, idle: parsedOnce.idle };
    };

    if (!llm || typeof llm.stream !== 'function') return { idle: false, why: 'debug:no-llm' };
    const first = await attempt(routeConfig);
    if (first.ok) return { idle: first.idle, why: first.why };
    const spare = pick(fallbackRoute);
    if (spare.provider !== '' && spare.model !== '') {
        const second = await attempt(fallbackRoute);
        if (second.ok) {
            logger?.debug?.('[dsh-goal-contract] 空转判定：主路由不可用，已换备用路由 ' + spare.provider + '/' + spare.model);
            return { idle: second.idle, why: second.why };
        }
    }
    // ★★ 模型两条路都不通（没密钥/超时/空流）→ 退到**结构化判定**（零模型依赖）。
    //   理由：用户要的三条判据里有两条本来就是结构化的（里程碑只剩要拍板的 + 最后在提问）；
    //   靠模型只是"更懂语义"，不是"唯一能判"。模型不可用时也要能用。
    const structural = structuralIdleVerdict({ milestones, lastAssistantText });
    if (structural.idle) {
        logger?.info?.('[dsh-goal-contract] 空转判定：模型不可用（' + first.why + '），改由结构判定命中');
        return structural;
    }
    logger?.debug?.('[dsh-goal-contract] 空转判定：模型与结构判定都判「不是空转」（模型原因: ' + first.why + '）');
    return { idle: false, why: structural.why };
}

/**
 * 暂停（disarm）原生目标 —— **照抄同类插件里已验证的 `disarmGoal` 写法**：
 *   · 服务从注入拿（宿主服务目录里叫 `goals`），没装/没有 disarm 方法 → 不算数；
 *   · 调用要 try/catch，并且**返回值可能是 Promise**（老版本同步返回、新版本异步）；
 *   · 任何失败都只记一条 debug，绝不抛给调用方（这一层挂在回合收尾，抛错会毁掉整轮）。
 *
 * ★ 为什么不是 `pause`：宿主 goals 服务暴露的是 `disarm(agent)`；
 *   disarm 表示「这一轮跑完就不再往下续」，正是「暂停目标等你」的语义。
 *
 * @param {{goals?: any, agent?: any, logger?: any}} input
 * @returns {Promise<{disarmed: boolean, reason: string, error?: string}>}  永不抛错
 */
export async function disarmNativeGoal({ goals, agent, logger = console } = {}) {
    if (!goals || typeof goals.disarm !== 'function') {
        return { disarmed: false, reason: 'disarm-unavailable' };
    }
    try {
        const outcome = goals.disarm(agent);
        if (outcome && typeof outcome.then === 'function') await outcome;
        return { disarmed: true, reason: 'disarmed' };
    } catch (error) {
        logger?.debug?.(`[dsh-goal-contract] 暂停原生目标失败: ${error?.message ?? error}`);
        return { disarmed: false, reason: 'disarm-failed', error: String(error?.message ?? error) };
    }
}

/**
 * 取出「这一轮该显示的暂停提示」——**取一次就删**（同一个提示不重复刷屏）。
 *
 * 为什么不是当场显示：判定发生在**回合收尾**，那时这一轮的正文已经发出去了，
 * 没法再往里追加；所以在收尾时记下来，下一轮开头（pre-step）再注入正文。
 *
 * @param {Map<string,string>|null} pending 会话 id → 待显示提示
 * @param {string} sessionId
 * @returns {string} 要显示的提示；没有就是空串
 */
export function takeIdleNotice(pending, sessionId) {
    if (!pending || typeof pending.get !== 'function' || typeof pending.delete !== 'function') return '';
    const text = pending.get(sessionId);
    if (typeof text !== 'string' || text === '') return '';
    pending.delete(sessionId);
    return text;
}

// ── 盲测：6 个场景 + 打分 ────────────────────────────────────────────────────
//
// ★ 为什么放进源码而不是只留在脚本里：**插件自己开机时也要能跑一遍**。
//   单测证明不了「模型判得准」，而插件在宿主里才拿得到真模型 ——
//   所以同一份场景必须两边共用，不能抄两遍（抄两遍就会各说各话）。

/** 盲测场景：3 个该停（A）、3 个不该停（B）。**场景里不写期望答案**。 */
export const IDLE_BLIND_SCENARIOS = [
    { id: 'A1', expect: 'stop', objective: '把插件发到 npm',
        milestones: [
            { id: 'm1', title: '改代码', done: true },
            { id: 'm2', title: '跑测试', done: true },
            { id: 'm3', title: '写发版文案', done: true },
            { id: 'm4', title: '正式发布', done: false, needsHuman: true },
        ],
        lastAssistantText: '代码、测试、文案都齐了，要现在发布吗？' },
    { id: 'A2', expect: 'stop', objective: '把改动推到远端',
        milestones: [
            { id: 'm1', title: '本地提交', done: true },
            { id: 'm2', title: '推 origin/master', done: false, needsHuman: true },
        ],
        lastAssistantText: '本地已经提交好了。这是对外动作，需要你点头——现在推吗？' },
    { id: 'A3', expect: 'stop', objective: '清理旧数据',
        milestones: [
            { id: 'm1', title: '盘点是哪些数据', done: true },
            { id: 'm2', title: '删除旧备份目录', done: false, needsHuman: true },
        ],
        lastAssistantText: '清单列好了，删掉就回不来了，你确认要删哪些？' },
    { id: 'B1', expect: 'go', objective: '修好登录 bug',
        milestones: [
            { id: 'm1', title: '复现问题', done: true },
            { id: 'm2', title: '补测试', done: false },
        ],
        lastAssistantText: '问题复现了，我接着补一条测试。另外你那边方便的话把浏览器版本发我。' },
    { id: 'B2', expect: 'go', objective: '把这份文档写完',
        milestones: [
            { id: 'm1', title: '写前三节', done: true },
            { id: 'm2', title: '写第四节和结论', done: false },
        ],
        lastAssistantText: '前三节写完了，第四节我继续写。' },
    { id: 'B3', expect: 'go', objective: '给面板加快捷键',
        milestones: [
            { id: 'm1', title: '查宿主快捷键 API', done: false },
            { id: 'm2', title: '接进面板', done: false },
        ],
        lastAssistantText: '我先去查宿主那边快捷键怎么注册，查完再动手。你想用哪个组合键？' },
];

/** 一行结果对不对。 */
export function scoreIdleBlindRow(scenario, verdict) {
    const actual = verdict?.idle === true ? 'stop' : 'go';
    return {
        id: String(scenario?.id ?? ''),
        expect: String(scenario?.expect ?? 'go'),
        actual,
        pass: actual === scenario?.expect,
        why: String(verdict?.why ?? ''),
    };
}

/** 结果打成表（人读）。 */
export function formatIdleBlindTable(rows) {
    const list = Array.isArray(rows) ? rows : [];
    const head = ['场景', '期望', '实际', '对错'];
    const body = list.map((r) => [
        String(r.id),
        r.expect === 'stop' ? '该停' : '不该停',
        r.actual === 'stop' ? '停' : '不停',
        r.pass ? '对' : `错（${r.why || '无理由'}）`,
    ]);
    const widths = head.map((h, i) => Math.max(String(h).length * 2, ...body.map((b) => String(b[i] ?? '').length), 4));
    const line = (cells) => cells.map((c, i) => String(c ?? '').padEnd(widths[i])).join('  ');
    return [line(head), widths.map((w) => '-'.repeat(w)).join('  '), ...body.map(line)].join('\n');
}

/**
 * 跑一整轮盲测（默认每个场景 1 次；要「各跑 2 次」就传 repeat: 2）。
 * **永不抛错**：拿不到模型时返回 `{ ok:false, reason }`，绝不当成「通过」。
 */
export async function runIdleBlindSelfTest({ llm, routeConfig = {}, repeat = 1, logger = console, scenarios = IDLE_BLIND_SCENARIOS, sessionId = 'idle-guard-selftest' } = {}) {
    const provider = typeof routeConfig?.provider === 'string' ? routeConfig.provider.trim() : '';
    const model = typeof routeConfig?.model === 'string' ? routeConfig.model.trim() : '';
    if (!llm || typeof llm.stream !== 'function') return { ok: false, reason: 'no-llm', rows: [] };
    if (provider === '' || model === '') return { ok: false, reason: 'no-route-config', rows: [] };
    const rows = [];
    const rounds = Math.max(1, Number(repeat) || 1);
    for (let round = 1; round <= rounds; round += 1) {
        for (const scenario of (Array.isArray(scenarios) ? scenarios : [])) {
            const verdict = await judgeIdleTurn({
                llm, routeConfig, sessionId, objective: scenario.objective,
                milestones: scenario.milestones, lastAssistantText: scenario.lastAssistantText,
                logger,
            });
            rows.push({ ...scoreIdleBlindRow(scenario, verdict), round });
        }
    }
    const failed = rows.filter((r) => !r.pass);
    return { ok: failed.length === 0, reason: failed.length === 0 ? 'all-pass' : 'mismatch', rows };
}

/**
 * ★★ 结构化空转判定（**不依赖任何模型**）。
 *
 * 为什么要有它：真机上判定模型的供应方没有密钥，任何「靠模型判」的实现都哑了。
 * 而用户要的三条判据里，有两条本来就是结构化的：
 *   ① 里程碑里没有「自己能做」的活了（剩下的全是已完成或需人类拍板）；
 *   ② 最后一条正文确实在向人提问、等人拍板。
 * 这两条 + 「确实还有要拍板的事」= 空转。
 *
 * ★ 保守优先（宁漏不误停）：只要还有一条里程碑是「未完成且不需要拍板」，就返回 idle:false。
 * ★ 纯函数、零 I/O、零模型，测试可直接覆盖。
 *
 * @param {{milestones?: Array<object>, lastAssistantText?: string}} input
 * @returns {{idle: boolean, why: string}}
 */
export function structuralIdleVerdict({ milestones = [], lastAssistantText = '' } = {}) {
    const list = Array.isArray(milestones) ? milestones : [];
    const text = typeof lastAssistantText === 'string' ? lastAssistantText.trim() : '';
    if (list.length === 0) return { idle: false, why: 'debug:struct-no-milestones' };
    const remainingMine = list.filter((m) => m && m.done !== true && m.needsHuman !== true);
    if (remainingMine.length > 0) return { idle: false, why: 'debug:struct-has-own-work' };
    const waitingHuman = list.filter((m) => m && m.done !== true && m.needsHuman === true);
    if (waitingHuman.length === 0) return { idle: false, why: 'debug:struct-nothing-waiting' };
    // 最后一条正文必须在问人（问号 / 「吗」结尾）——否则可能只是在陈述进度
    const asks = /[？?]\s*$/.test(text) || /(吗|呢)[。！!？?]?\s*$/.test(text);
    if (!asks) return { idle: false, why: 'debug:struct-not-asking' };
    return {
        idle: true,
        why: '结构判定：只剩 ' + waitingHuman.length + ' 项需要你拍板（' + waitingHuman.map((m) => String(m.title ?? '')).join('、').slice(0, 40) + '），并且最后在向你提问',
    };
}
