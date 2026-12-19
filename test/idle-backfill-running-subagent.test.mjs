/**
 * ★★ t18（2026-12-19）：空转等待态覆盖「被打断补记」路径。
 *
 * 病根（t17 修）：上一轮被用户打断（宿主没发 turn-stopping）⇒ 下一用户消息到来时
 * 先补记上一轮（runtime.onUserMessage → backfillInterruptedTurn → api.onTurnEnd({interrupted:true})）。
 * 旧接线只在正常 turn-stopping 时读取「正在运行的子代理数」；补记那条路径没传 runningSubagents
 * ⇒ onTurnEnd 按 0 处理 ⇒ 子代理明明在跑，补记回合仍可能被判空转、收到空转提醒。
 *
 * 本文件用**真的 apply() 插件入口**（假宿主 ctx 只给最小面 + 宿主形状的 subagents/agents 服务）
 * 钉住：running 数确实从读取层经真实 agent/pre-step 接线走到 runtime.onTurnEnd，不是测试手传 context。
 *
 * ★★ 2026-12-19（方案模块 3.1/3.2/3.3）：旧层3 已删 + detectFrom 生效 ⇒
 *   上一轮用「8 次失败的同一工具调用」攒满长窗（全部无推进轮），补记时由层4 多窗口燃烧率判空转；
 *   默认档 detectFrom=3 ⇒ 第一次判空转只 continue（不注入提示），但 verdict 已从 waiting 变为 idle。
 *
 * 覆盖：
 *   a. 补记 + 运行中子代理>0（上一轮攒满 8 个无推进轮）⇒ 层1 waiting/continue、无 idle 提示；
 *   b. 同场景 running=0 ⇒ 仍照常命中层4 空转（verdict=idle/layer4、continue、不冒充等待）；
 *   c. 正常收尾 running>0 仍等待；非树根成员读回 null 不采用（补记也照常判空转）；
 *   d. 补记读取抛错/服务缺失/超时 ⇒ fail-open 不冒充等待，仍照常判空转；超时不拖垮 pre-step；
 *   e. 补记回合的「未处理的消息」等合法提醒不被等待态压制；
 *   f. 懒读取对照：无 pending 的普通 pre-step 不做子代理查询；正常收尾查一次；之后普通 pre-step 不再查；
 *   g. 旧调用形状 runtime.onUserMessage(payload)（不传 context）向后兼容、不抛错、不冒充等待；
 *   h. 多会话隔离：同一插件实例下 A（running=2）补记等待、C（读取抛错）不继承 A 的数仍判空转、
 *      B（running=0）补记仍判空转；各自树根/后代/审计/状态互不串、互不清。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { apply } from '../src/index.js';
import {
    getIdleEnabled,
    getIdleRhythmProfile,
    setIdleEnabled,
    setIdleRhythmProfile,
} from '../src/idle-guard.js';
import { createDetectRuntime } from '../src/detect-runtime.js';

const RHYTHM = 'r3-hint2-stop5';
const quiet = { debug() {}, info() {}, warn() {}, error() {} };

/** 真人说的话。 */
const humanMessage = (text) => ({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] });
/** 宿主形状的会话句柄（agent 带 id 与会话 id —— 与 readRunningSubagents 的真机取法一致）。 */
const sessionOf = (sessionId) => ({ agent: { id: sessionId, session: { id: sessionId } } });
/** 这一轮 pre-step 返回的注入正文列表。 */
const textsOf = (decision) => (decision?.messages ?? []).map((one) => String(one?.content?.[0]?.text ?? ''));
/** 空转提醒（与其它注入区分）。 */
const idleHintsOf = (texts) => texts.filter((text) => text.startsWith('【空转提醒】'));
/** 未处理消息提醒。 */
const unhandledOf = (texts) => texts.filter((text) => text.startsWith('【未处理的消息】'));

/**
 * 在「空转拦截开 + 默认节奏档」下跑用例，结束后恢复全局设置
 * （idle-guard 的开关/档位是模块级状态，其它测试会读它 —— 与 t245 用例同一套做法）。
 *
 * @param {() => Promise<void>} fn
 */
async function withIdleDefaults(fn) {
    const beforeEnabled = getIdleEnabled();
    const beforeRhythm = getIdleRhythmProfile();
    setIdleEnabled(true);
    setIdleRhythmProfile(RHYTHM);
    try {
        return await fn();
    } finally {
        setIdleEnabled(beforeEnabled);
        setIdleRhythmProfile(beforeRhythm.id);
    }
}

/**
 * 造一个假宿主：只给 apply() 最小面 + 宿主形状的 subagents / agents 两个服务。
 *
 * ★ subagents.rootOf(agent) 返回树根；listDescendants(rootId) 递归列出后代；
 *   agents.get(id).status === 'running' 才算在跑 —— 与宿主真实形状一致（见 readRunningSubagents）。
 *
 * ★ `trees`（可选）：按树根分别给出 `{entries, statuses}` —— 用于同一插件实例里
 *   同时管理多个会话（每个会话各自一棵宿主形状的子代理树）。不传时沿用单一
 *   `entries / statuses / rootId`（既有用例行为不变）。
 *
 * @param {object} [options]
 * @returns {{ctx: object, handlers: Map<string, Function>, calls: object, dir: string, cleanup: Function}}
 */
function mountHost({
    entries = [],
    statuses = {},
    rootId = 'root-1',
    trees = null,
    throws = false,
    noService = false,
    delayMs = 0,
} = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-backfill-rs-'));
    const handlers = new Map();
    /** 本假宿主自己起的延迟定时器（cleanup 时清掉，避免超时赢家之后还白等残余延迟）。 */
    const pendingTimers = new Set();
    const calls = {
        rootOf: 0,
        listDescendants: 0,
        agentsGet: 0,
        // 观测读数：rootOf 收到的 agent.id 列表、listDescendants 收到的树根列表。
        rootOfAgents: [],
        descendantRoots: [],
    };
    const services = {};
    if (!noService) {
        services.subagents = {
            rootOf: (agent) => {
                calls.rootOf += 1;
                calls.rootOfAgents.push(String(agent?.id ?? ''));
                if (trees !== null) return { id: String(agent?.id ?? '') };
                return { id: rootId };
            },
            listDescendants: async (treeRoot) => {
                calls.listDescendants += 1;
                calls.descendantRoots.push(String(treeRoot ?? ''));
                const spec = trees !== null
                    ? (trees[String(treeRoot ?? '')] ?? { entries: [], statuses: {} })
                    : { entries, statuses, throws, delayMs };
                const waitMs = Number(spec.delayMs ?? 0);
                if (waitMs > 0) {
                    await new Promise((resolve) => {
                        // ★ 这是**测试自己**的假宿主延迟，必须保持 ref（不能用 unref）：
                        //   · 生产 withSentinelTimeout 的 3000ms 哨兵定时器是 unref 的（不吊住宿主进程）；
                        //   · 如果测试的延迟 timer 也 unref，Linux/WSL 上测试进程可能只剩 unref 定时器 ⇒
                        //     事件循环提前判定「没有活跃句柄」：Promise 还悬着测试就被取消
                        //     （'Promise resolution is still pending but the event loop has already resolved'），
                        //     或在别的活跃句柄下计时读数被扭曲（Windows 的宿主/运行器句柄掩盖了这个 bug）。
                        //   保持 ref 让「3600ms 延迟」真的在事件循环里排队；timeout 赢家（≤3000ms）之后
                        //   由 host.cleanup() 清掉这个残余延迟 timer，不额外拖长测试/进程。
                        const timer = setTimeout(() => {
                            pendingTimers.delete(timer);
                            resolve();
                        }, waitMs);
                        pendingTimers.add(timer);
                    });
                }
                if (spec.throws === true) throw new Error('listDescendants 挂了');
                return spec.entries ?? [];
            },
        };
        services.agents = {
            get: (id) => {
                calls.agentsGet += 1;
                let status;
                if (trees !== null) {
                    for (const one of Object.values(trees)) {
                        if (one?.statuses && Object.prototype.hasOwnProperty.call(one.statuses, id)) {
                            status = one.statuses[id];
                            break;
                        }
                    }
                } else {
                    status = statuses[id];
                }
                return status ? { id, status } : null;
            },
        };
    }
    const ctx = {
        logger: quiet,
        provide: () => {},
        inject: (_deps, cb) => cb({
            tools: { register: () => () => {}, guard: () => () => {} },
            effect: () => {},
        }),
        on: (event, handler) => { handlers.set(event, handler); return () => {}; },
        reflect: { get: (name) => services[name] ?? null },
        get: (name) => services[name] ?? null,
    };
    apply(ctx, { stateDir: dir });
    return {
        ctx,
        handlers,
        calls,
        dir,
        cleanup: () => {
            for (const timer of pendingTimers) clearTimeout(timer);
            pendingTimers.clear();
            fs.rmSync(dir, { recursive: true, force: true });
        },
    };
}

/**
 * 等审计真的落盘并读回所有行（t76：审计走异步 appendBoundedLine，必须先 flush）。
 * @param {string} dir 插件状态目录。
 * @returns {Promise<any[]>}
 */
async function readAudit(dir) {
    const { flushBoundedAppends } = await import('../src/state-route.js');
    await flushBoundedAppends();
    await flushBoundedAppends();
    const file = path.join(dir, 'sentinel', 'audit.jsonl');
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => JSON.parse(line));
}

/** 最后一次「纯空转行」审计（kind === 'idle'）。 */
const lastIdleAudit = (audit) => audit.filter((line) => line.kind === 'idle').at(-1);

/** 一次 pre-step（带宿主 decision 回调）。 */
async function preStep(host, sessionId, turn, quote) {
    const pre = host.handlers.get('agent/pre-step');
    assert.equal(typeof pre, 'function', 'agent/pre-step 必须注册');
    return pre(
        { ...sessionOf(sessionId), turn, messages: [], step: 1 },
        async () => ({ messages: [humanMessage(quote)] }),
    );
}

/**
 * 开一个「上一轮被打断」的回合：用户发话 → 8 次失败的同一工具调用 → **不发 turn-stopping**。
 *
 * ★★ 2026-12-19：旧层3（4/3/3/6）已删。这里用 8 次失败调用 = 8 个「无推进轮」
 *   （长窗 8 轮填满、燃烧率 1、最近 1 轮仍无推进）⇒ 无等待豁免时由**层4 多窗口燃烧率**
 *   判空转（等待态下仍被层1 豁免）。这使「等待豁免」仍可判别。
 */
async function openInterruptedTurnWithRepeatedCalls(host, sessionId, { failed = true } = {}) {
    await preStep(host, sessionId, 1, '先做这个任务');
    const onResult = host.handlers.get('tools/result');
    assert.equal(typeof onResult, 'function', 'tools/result 必须注册（工具结果从这里进采集层）');
    const execution = { name: 'ops_read', args: { path: 'a.txt' }, agent: { id: sessionId, session: { id: sessionId } } };
    for (let i = 0; i < 8; i += 1) {
        onResult(execution, failed
            ? { content: '同样的报错', isError: true }
            : { content: '文件内容：42 行', isError: false });
    }
}

/* ══════════════════════════════════════════════════════════════════════════
 * a. 核心：补记 + 运行中子代理 > 0 ⇒ 第1层等待、无空转提示
 * ══════════════════════════════════════════════════════════════════════════ */

test('★★★ a. 真实 pre-step 补记 + 运行中子代理>0：补记回合命中第1层等待、不注入空转提醒、审计 waiting/layer1/continue', async () => {
    await withIdleDefaults(async () => {
        const host = mountHost({
            entries: [{ id: 'sub-1', kind: 'child' }],
            statuses: { 'sub-1': 'running' },
        });
        try {
            const sid = 'root-1';
            // ★ 等待态用例：上一轮用成功工具调用（已处理用户消息 ⇒ 不应另有未处理消息提醒）；
            //   等待豁免与这些调用是否成功无关（有 running 子代理 ⇒ 层1 waiting）。
            await openInterruptedTurnWithRepeatedCalls(host, sid, { failed: false });
            assert.equal(host.calls.listDescendants, 0, '开回合本身不应查询子代理（首轮无 pending ⇒ 懒读取）');
            assert.equal(host.calls.rootOf, 0, '开回合本身不调用 subagents.rootOf');

            // 下一条用户消息到来 ⇒ 上一轮没结算 ⇒ 走补记路径。
            const decision = await preStep(host, sid, 2, '算了先做别的');
            const texts = textsOf(decision);
            assert.equal(idleHintsOf(texts).length, 0, '★ 子代理还在跑 ⇒ 补记回合不得注入任何空转提醒：' + JSON.stringify(texts));
            assert.equal(unhandledOf(texts).length, 0, '这个场景上一轮有成功工具调用 ⇒ 不应另有未处理消息提醒');
            assert.ok(texts.includes('算了先做别的'), '新用户消息必须原样保留');

            // 证实 running 数不是测试手传：经真实插件接线读到了宿主服务。
            assert.equal(host.calls.listDescendants, 1, '★ 确实走懒读取：补记时机读了一次宿主子代理树');
            assert.ok(host.calls.rootOf >= 1, '必须先经 subagents.rootOf 确认树根');
            assert.ok(host.calls.agentsGet >= 1, '必须经 agents.get 读取后代实时状态');

            const audit = await readAudit(host.dir);
            const idle = lastIdleAudit(audit);
            assert.ok(idle, '补记必须写出 idle 审计行');
            assert.equal(idle.interrupted, true, '这一行是被打断回合的补记');
            assert.equal(idle.verdict, 'waiting', '★ 补记回合命中第1层等待态');
            assert.equal(idle.layer, 1, '★ 判定层必须是 1（等待态）');
            assert.equal(idle.action, 'continue', '★ 等待态不提示、不拦截（action=continue）');
            assert.deepEqual(idle.evidence, ['还有 1 个子代理正在跑'], '★ 证据来自宿主运行态：只数 running 的后代');
            assert.notEqual(idle.injected, true, '等待态不得标记为已注入');
            assert.ok(!String(idle.reason ?? '').includes('已注入'), '等待态理由不应写已注入：' + idle.reason);
        } finally {
            host.cleanup();
        }
    });
});

/* ══════════════════════════════════════════════════════════════════════════
 * b. 对照：补记 running=0 ⇒ 仍照常判空转（层4 多窗口燃烧率），不是无条件等待
 * ══════════════════════════════════════════════════════════════════════════ */

test('★★★ b. 对照：同一补记场景 but 子代理全部 inactive（running=0）⇒ 仍命中层4 空转（首次判空转按 detectFrom 不提示）', async () => {
    await withIdleDefaults(async () => {
        const host = mountHost({
            entries: [{ id: 'sub-1', kind: 'child' }],
            statuses: { 'sub-1': 'inactive' },
        });
        try {
            const sid = 'root-1';
            await openInterruptedTurnWithRepeatedCalls(host, sid);
            const decision = await preStep(host, sid, 2, '算了先做别的');
            const texts = textsOf(decision);
            const hints = idleHintsOf(texts);
            assert.equal(hints.length, 0, '★ 这是第 1 次判空转（未到 detectFrom=3）⇒ 不注入提示：' + JSON.stringify(texts));
            assert.equal(host.calls.listDescendants, 1, '补记时仍读取了宿主运行态（读到 0）');

            const idle = lastIdleAudit(await readAudit(host.dir));
            assert.ok(idle);
            assert.equal(idle.interrupted, true);
            assert.equal(idle.verdict, 'idle', '★ running=0 ⇒ 照常判空转，不是无条件等待');
            assert.equal(idle.layer, 4, '★ 命中层4「多窗口燃烧率」（旧层3 已删）');
            assert.equal(idle.action, 'continue', '★ 默认档 detectFrom=3：第 1 次判空转只 continue');
            assert.ok(JSON.stringify(idle.evidence).includes('燃烧率'), '★ 证据是层4 燃烧率：' + JSON.stringify(idle.evidence));
            assert.ok(!JSON.stringify(idle.evidence).includes('同一动作'), '★ 不得出现旧层3 证据');
        } finally {
            host.cleanup();
        }
    });
});

/* ══════════════════════════════════════════════════════════════════════════
 * c. 正常收尾 running>0 仍等待；非树根成员不采用该来源
 * ══════════════════════════════════════════════════════════════════════════ */

test('★★★ c1. 正常回合收尾（agent/turn-stopping）running>0：仍判等待、不注入空转提示', async () => {
    await withIdleDefaults(async () => {
        const host = mountHost({
            entries: [{ id: 'sub-1', kind: 'child' }],
            statuses: { 'sub-1': 'running' },
        });
        try {
            const sid = 'root-1';
            // ★ 等待态用例：成功工具调用（已处理用户消息）；有 running 子代理 ⇒ 层1 waiting。
            await openInterruptedTurnWithRepeatedCalls(host, sid, { failed: false });
            const stop = host.handlers.get('agent/turn-stopping');
            assert.equal(typeof stop, 'function', 'agent/turn-stopping 必须注册');
            await stop({ ...sessionOf(sid), turn: { id: 'turn-1' } });
            assert.equal(host.calls.listDescendants, 1, '正常收尾同样读取一次宿主运行态');

            const audit = await readAudit(host.dir);
            const idle = lastIdleAudit(audit);
            assert.ok(idle, '正常收尾写出 idle 审计行');
            assert.notEqual(idle.interrupted, true, '正常收尾不是补记');
            assert.equal(idle.verdict, 'waiting', '★ 正常收尾有 running 子代理仍等待');
            assert.equal(idle.layer, 1);
            assert.equal(idle.action, 'continue');
            assert.deepEqual(idle.evidence, ['还有 1 个子代理正在跑']);

            // 下一轮普通 pre-step（上一轮已正常结算）不注入空转提醒。
            const next = await preStep(host, sid, 2, '下一步做别的');
            assert.equal(idleHintsOf(textsOf(next)).length, 0, '等待态没有遗留空转提醒给下一轮');
        } finally {
            host.cleanup();
        }
    });
});

test('★★★ c2. 非树根成员（成员/子代理会话）不采用该来源：补记时即使自己+兄弟在跑也照常判空转（层4、非 waiting）', async () => {
    await withIdleDefaults(async () => {
        const host = mountHost({
            rootId: 'root-1',
            entries: [{ id: 'member-1', kind: 'child' }, { id: 'sibling-1', kind: 'child' }],
            statuses: { 'member-1': 'running', 'sibling-1': 'running' },
        });
        try {
            const sid = 'member-1';
            await openInterruptedTurnWithRepeatedCalls(host, sid);
            const decision = await preStep(host, sid, 2, '算了先做别的');
            const texts = textsOf(decision);
            assert.equal(idleHintsOf(texts).length, 0, '★ 首次判空转未到 detectFrom=3 ⇒ 暂不提示：' + JSON.stringify(texts));
            assert.equal(host.calls.rootOf, 1, '树根判定确实被调用（读回 null 后不采用）');
            assert.equal(host.calls.listDescendants, 0, '★ 非树根不采用时不再列后代');

            const idle = lastIdleAudit(await readAudit(host.dir));
            assert.ok(idle);
            assert.equal(idle.interrupted, true);
            assert.equal(idle.verdict, 'idle', '★ 非树根成员补记照常判空转，不是 waiting');
            assert.equal(idle.layer, 4, '★ 命中层4（旧层3 已删）');
            assert.equal(idle.action, 'continue', '★ 第 1 次判空转只 continue（detectFrom=3）');
        } finally {
            host.cleanup();
        }
    });
});

/* ══════════════════════════════════════════════════════════════════════════
 * d. 读取异常 / 服务缺失 / 超时 ⇒ fail-open 不冒充等待
 * ══════════════════════════════════════════════════════════════════════════ */

test('★★★ d. 补记时读取抛错 / 服务缺失 / 超时 ⇒ fail-open 不冒充等待，仍照常判空转（层4）；超时不拖垮 pre-step', async () => {
    await withIdleDefaults(async () => {
        const cases = [
            { tag: '抛错', options: { throws: true }, listCalls: 1 },
            { tag: '服务缺失', options: { noService: true }, listCalls: 0 },
            { tag: '超时(延迟超过 3000ms)', options: { entries: [{ id: 'sub-1', kind: 'child' }], statuses: { 'sub-1': 'running' }, delayMs: 3600 }, listCalls: 1 },
        ];
        for (const one of cases) {
            const host = mountHost(one.options);
            try {
                const sid = 'root-1';
                await openInterruptedTurnWithRepeatedCalls(host, sid);
                // ★ 用**单调时钟** performance.now() 量这次 await 的真实耗时（墙钟 Date.now 在
                //   WSL2/虚拟化环境可能被宿主时钟同步跳变，不能拿来判「是否真的等到了上限」）。
                const t0 = performance.now();
                const decision = await preStep(host, sid, 2, '算了先做别的');
                const tookMs = Math.round(performance.now() - t0);
                const texts = textsOf(decision);
                assert.equal(idleHintsOf(texts).length, 0, `${one.tag}：首次判空转未到 detectFrom=3 ⇒ 暂不提示（不是被等待压制的）`);
                assert.equal(host.calls.listDescendants, one.listCalls, `${one.tag}：读取路径调用次数符合预期`);
                if (one.tag.startsWith('超时')) {
                    assert.ok(tookMs >= 2500, `超时分支至少等到近 3000ms 上限才放行（实际 ${tookMs}ms）`);
                    assert.ok(tookMs < 8000, `超时不得把 pre-step 拖死（实际 ${tookMs}ms）`);
                }
                const idle = lastIdleAudit(await readAudit(host.dir));
                assert.ok(idle, `${one.tag}：仍写出 idle 审计行`);
                assert.equal(idle.interrupted, true);
                assert.equal(idle.verdict, 'idle', `${one.tag}：fail-open ⇒ 不判 waiting`);
                assert.equal(idle.layer, 4, `${one.tag}：命中层4 多窗口燃烧率（旧层3 已删）`);
                assert.equal(idle.action, 'continue', `${one.tag}：第 1 次判空转只 continue（detectFrom=3）`);
            } finally {
                host.cleanup();
            }
        }
    });
});

/* ══════════════════════════════════════════════════════════════════════════
 * e. 未处理消息提醒不被等待态压制
 * ══════════════════════════════════════════════════════════════════════════ */

test('★★★ e. 补记回合 running>0：idle 走等待态，但「未处理的消息」合法提醒仍照常注入', async () => {
    await withIdleDefaults(async () => {
        const host = mountHost({
            entries: [{ id: 'sub-1', kind: 'child' }],
            statuses: { 'sub-1': 'running' },
        });
        try {
            const sid = 'root-1';
            // 上一轮：用户发话，模型什么也没干就被打断（没有工具、没有正文）⇒ 未处理消息提醒该出。
            await preStep(host, sid, 1, '帮我把周报发给张三');
            // 下一用户消息到来 ⇒ 补记上一轮（同时子代理 running ⇒ 空转判定等待态）。
            const decision = await preStep(host, sid, 2, '算了，先做别的');
            const texts = textsOf(decision);
            assert.equal(idleHintsOf(texts).length, 0, '等待态本身不注入空转提醒：' + JSON.stringify(texts));
            assert.equal(unhandledOf(texts).length, 1, '★ 合法「未处理的消息」提醒照常注入，不被等待态压制：' + JSON.stringify(texts));
            assert.ok(unhandledOf(texts)[0].includes('帮我把周报发给张三'), '提醒里要列出被打断那一轮没处理的原话');

            const audit = await readAudit(host.dir);
            const message = audit.filter((line) => line.kind === 'message').at(-1);
            assert.ok(message, '要有 message 审计行');
            assert.equal(message.verdict, 'reminder', '消息生命周期仍判需要提醒');
            assert.equal(message.action, 'inject', '提醒照常注入');
            assert.equal(message.interrupted, true, '这也是补记回合的消息行');
            const idle = lastIdleAudit(audit);
            assert.ok(idle, '也要有 idle 审计行');
            assert.equal(idle.interrupted, true);
            assert.equal(idle.verdict, 'waiting', '★ 空转那一侧仍是第1层等待');
            assert.equal(idle.layer, 1);
            assert.equal(idle.action, 'continue');
        } finally {
            host.cleanup();
        }
    });
});

/* ══════════════════════════════════════════════════════════════════════════
 * f. 懒读取对照：普通 pre-step 不做无谓子代理查询
 * ══════════════════════════════════════════════════════════════════════════ */

test('★★★ f. 懒读取对照：无 pending 的普通 pre-step 不查子代理；正常收尾查一次；之后普通 pre-step 不再查', async () => {
    await withIdleDefaults(async () => {
        const host = mountHost({
            entries: [{ id: 'sub-1', kind: 'child' }],
            statuses: { 'sub-1': 'running' },
        });
        try {
            const sid = 'root-1';
            // ① 第一个 pre-step：没有待补记的回合 ⇒ 不应查询子代理服务。
            await preStep(host, sid, 1, '先做这个任务');
            assert.equal(host.calls.rootOf, 0, '普通 pre-step（无 pending）不调用 subagents.rootOf');
            assert.equal(host.calls.listDescendants, 0, '普通 pre-step（无 pending）不调用 subagents.listDescendants');

            // ② 正常收尾（turn-stopping）：走与补记同一个读取入口，读一次。
            await host.handlers.get('agent/turn-stopping')({ ...sessionOf(sid), turn: { id: 'turn-1' } });
            assert.equal(host.calls.rootOf, 1, '正常收尾读取一次树根');
            assert.equal(host.calls.listDescendants, 1, '正常收尾读取一次后代列表');

            // ③ 之后又一个普通 pre-step（上一轮已正常结算，没有 pending）⇒ 不再额外查询。
            const afterStop = { rootOf: host.calls.rootOf, listDescendants: host.calls.listDescendants };
            const next = await preStep(host, sid, 2, '下一步做别的');
            assert.equal(host.calls.rootOf, afterStop.rootOf, '无 pending 的后续 pre-step 不再调用 rootOf');
            assert.equal(host.calls.listDescendants, afterStop.listDescendants, '无 pending 的后续 pre-step 不再调用 listDescendants');
            assert.equal(idleHintsOf(textsOf(next)).length, 0, '上一轮等待态没有遗留提醒');
        } finally {
            host.cleanup();
        }
    });
});

/* ══════════════════════════════════════════════════════════════════════════
 * g. 旧调用形状向后兼容
 * ══════════════════════════════════════════════════════════════════════════ */

test('★★★ g. 向后兼容：runtime.onUserMessage(payload) 旧调用（不传 context）不抛错、正常开回合；补记旧调用不冒充等待（命中层4、首次判空转不提示）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-backfill-rs-compat-'));
    const runtime = createDetectRuntime({
        stateDir: dir,
        now: () => 1_700_000_000_000,
        logger: quiet,
        rhythm: RHYTHM,
        idleEnabled: true,
    });
    try {
        // 旧调用形状：第二个参数完全不传。
        const opened = runtime.onUserMessage({
            sessionId: 's1',
            turn: 1,
            decision: { messages: [{ role: 'user', content: '先做这个任务' }] },
        });
        assert.equal(opened, null, '没有待补记回合 ⇒ onUserMessage 旧调用返回 null，不抛错');
        assert.equal(runtime.listTurns('s1').length, 1, '正常开了第一回合');

        // 8 次失败的同一工具调用 = 8 个无推进轮（长窗 8 轮填满、燃烧率 1）⇒ 没有等待豁免时由层4 判空转。
        for (let i = 0; i < 8; i += 1) {
            runtime.onToolCall(
                { sessionId: 's1', name: 'ops_read', args: { path: 'a.txt' } },
                { content: '同样的报错', isError: true },
            );
        }

        const nextPayload = {
            sessionId: 's1',
            turn: 2,
            decision: { messages: [{ role: 'user', content: '算了先做别的' }] },
        };
        // willBackfillInterruptedTurn 是纯只读：问两次都答 true，不消费 pending。
        assert.equal(runtime.willBackfillInterruptedTurn(nextPayload), true, '确实有待补记回合');
        assert.equal(runtime.willBackfillInterruptedTurn(nextPayload), true, '只读询问不消费 pending');

        // 旧形状补记：不传 context ⇒ runningSubagents 缺失 ⇒ 按 0 处理，不冒充等待。
        const backfilled = runtime.onUserMessage(nextPayload);
        assert.ok(backfilled && typeof backfilled === 'object', '旧调用形状仍返回补记判定（不抛错）');
        assert.notEqual(backfilled.idle?.verdict?.verdict, 'waiting', '旧调用没传 runningSubagents ⇒ 不冒充等待');
        assert.equal(backfilled.idle?.verdict?.verdict, 'idle', '旧调用仍照常判空转');
        assert.equal(backfilled.idle?.verdict?.layer, 4, '旧调用命中层4 多窗口燃烧率（旧层3 已删）');
        assert.equal(backfilled.idle?.action, 'continue', '★ 第 1 次判空转只 continue（detectFrom=3）⇒ 暂不提示');
        assert.equal(backfilled.idle?.hintText, '', '首次判空转不产空转提示正文');
        assert.ok(!String(backfilled.text ?? '').includes('【空转提醒】'), '首次判空转未到 detectFrom ⇒ 不注入空转提示（其它合法提醒不算）');
        assert.equal(runtime.listTurns('s1').length, 2, '补记之后新一回合正常打开');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

/* ══════════════════════════════════════════════════════════════════════════
 * h. 专门的多会话隔离回归（同一插件实例，两棵/三棵宿主形状子代理树）
 * ══════════════════════════════════════════════════════════════════════════ */

test('★★★ h. 多会话隔离（同一插件实例）：A running=2 补记判等待；C 读取失败不继承 A 的数；B running=0 补记仍判空转（层4、非 waiting）', async () => {
    await withIdleDefaults(async () => {
        // 同一个真实 apply() 实例下，各会话有各自树根的后代与状态：
        //   root-A：2 个 running 子代理；
        //   root-B：2 个后代但都不在运行（running=0）；
        //   root-C：读取直接抛错（fail-open，不冒充等待）。
        const host = mountHost({
            trees: {
                'root-A': {
                    entries: [{ id: 'sub-a1', kind: 'child' }, { id: 'sub-a2', kind: 'child' }],
                    statuses: { 'sub-a1': 'running', 'sub-a2': 'running' },
                },
                'root-B': {
                    entries: [{ id: 'sub-b1', kind: 'child' }, { id: 'sub-b2', kind: 'child' }],
                    statuses: { 'sub-b1': 'inactive', 'sub-b2': 'completed' },
                },
                'root-C': {
                    entries: [],
                    statuses: {},
                    throws: true,
                },
            },
        });
        try {
            // 三个会话的「被打断回合」都在同一实例里先开着（都还没有 turn-stopping）：
            // 每会话 8 次失败调用（8 个无推进轮）—— 没有等待豁免时每一会话的补记都会命中层4 判空转。
            await openInterruptedTurnWithRepeatedCalls(host, 'root-A');
            await openInterruptedTurnWithRepeatedCalls(host, 'root-B');
            await openInterruptedTurnWithRepeatedCalls(host, 'root-C');
            assert.equal(host.calls.listDescendants, 0, '只开回合、尚无补记 ⇒ 还没查询任何会话的后代');
            assert.equal(host.calls.rootOf, 0, '只开回合、尚无补记 ⇒ 还没调用 rootOf');

            // ① A 先补记：自己树下 2 个 running ⇒ 等待态；此时总数不能溢到别的会话。
            const decisionA = await preStep(host, 'root-A', 2, 'A 先这样');
            const textsA = textsOf(decisionA);
            assert.equal(idleHintsOf(textsA).length, 0, '★ A 有 2 个运行中子代理 ⇒ 补记不得注入空转提醒：' + JSON.stringify(textsA));
            assert.deepEqual(host.calls.rootOfAgents, ['root-A'], 'A 的补记只问 A 自己的树根');
            assert.deepEqual(host.calls.descendantRoots, ['root-A'], 'A 的补记只列 A 自己的后代');

            const auditAfterA = await readAudit(host.dir);
            const idleA1 = auditAfterA.filter((line) => line.kind === 'idle' && line.sessionId === 'root-A');
            assert.equal(idleA1.length, 1, 'A 的补记只写了一条 idle 审计行');
            const idleA = idleA1[0];
            assert.equal(idleA.interrupted, true);
            assert.equal(idleA.verdict, 'waiting', '★ A 补记命中等待态');
            assert.equal(idleA.layer, 1);
            assert.equal(idleA.action, 'continue', '★ A 等待态 action=continue（不提示不拦截）');
            assert.deepEqual(idleA.evidence, ['还有 2 个子代理正在跑'], '★ A 的 evidence 必须是自己的真实 running 数 2');
            assert.equal(auditAfterA.filter((line) => line.kind === 'idle' && line.sessionId === 'root-B').length, 0, 'A 补记不得替 B 结算或写入 B 的审计');

            // ② C 紧接着补记（读取抛错）：不能沿用 A 上一次读到的 2 ⇒ fail-open 照常判空转给提示。
            //   （这一步专抓「读不到时回退到上一次读到的运行数」这类跨会话全局兜底。）
            const decisionC = await preStep(host, 'root-C', 2, 'C 也先这样');
            const hintsC = idleHintsOf(textsOf(decisionC));
            assert.equal(hintsC.length, 0, '★ C 首次判空转未到 detectFrom=3 ⇒ 暂不提示（不是被等待压制）：' + JSON.stringify(textsOf(decisionC)));
            assert.equal(host.calls.listDescendants, 2, 'C 也走了一次自己的读取（抛错）');

            const auditAfterC = await readAudit(host.dir);
            const idleC = auditAfterC.filter((line) => line.kind === 'idle' && line.sessionId === 'root-C').at(-1);
            assert.ok(idleC, 'C 的补记要写 idle 审计行');
            assert.equal(idleC.interrupted, true);
            assert.equal(idleC.verdict, 'idle', '★ C 不能继承 A 的等待态/计数 ⇒ 仍判空转');
            assert.equal(idleC.layer, 4, '★ C 命中自己的层4 多窗口燃烧率证据（旧层3 已删）');
            assert.equal(idleC.action, 'continue', '★ C 第 1 次判空转只 continue（detectFrom=3）');
            assert.ok(JSON.stringify(idleC.evidence).includes('燃烧率'), 'C 的证据是层4 燃烧率：' + JSON.stringify(idleC.evidence));
            assert.ok(!JSON.stringify(idleC.evidence).includes('子代理'), 'C 的层4 证据不得混入 A 的「子代理正在跑」');
            // A 的记录不被 C/B 的补记改写；C 已消耗的 pending 不外溢。
            assert.deepEqual(
                auditAfterC.filter((line) => line.kind === 'idle' && line.sessionId === 'root-A').at(-1),
                idleA,
                '★ 其它会话的补记不得改写 A 已有的等待记录',
            );

            // ③ B 最后补记：自己的后代全都非运行 ⇒ running=0 ⇒ 仍判空转并注入提示，不能被 A 的 2 压制。
            const decisionB = await preStep(host, 'root-B', 2, 'B 也先这样');
            const textsB = textsOf(decisionB);
            const hintsB = idleHintsOf(textsB);
            assert.equal(hintsB.length, 0, '★ B 首次判空转未到 detectFrom=3 ⇒ 暂不提示（不是被 A 的 running=2 压制）：' + JSON.stringify(textsB));

            const auditFinal = await readAudit(host.dir);
            const idleB = auditFinal.filter((line) => line.kind === 'idle' && line.sessionId === 'root-B').at(-1);
            assert.ok(idleB, 'B 的补记要写 idle 审计行（说明 A/C 没有清掉 B 的 pending 状态）');
            assert.equal(idleB.interrupted, true, 'B 确实是走补记判出来的');
            assert.equal(idleB.verdict, 'idle', '★ B 补记照常判空转，不能被 A 的 running=2 带成等待');
            assert.equal(idleB.layer, 4, '★ B 命中层4 多窗口燃烧率（旧层3 已删）');
            assert.equal(idleB.action, 'continue', '★ B 第 1 次判空转只 continue（detectFrom=3）');
            assert.ok(!JSON.stringify(idleB.evidence).includes('子代理'), 'B 的审计证据不得出现 A 的「还有 N 个子代理正在跑」');
            assert.notEqual(idleB.verdict, 'waiting', '★ B 与 A 的等待态互不串');

            // 每个会话的读取都只用自己的树根（没有把 A 的后代列表/数量给 B 或 C）。
            assert.deepEqual(
                host.calls.rootOfAgents,
                ['root-A', 'root-C', 'root-B'],
                '★ 三次补记分别以 root-A / root-C / root-B 自己的 agent 调 subagents.rootOf',
            );
            assert.deepEqual(
                host.calls.descendantRoots,
                ['root-A', 'root-C', 'root-B'],
                '★ 三次补记分别列的是各自树根的后代：没有跨会话共用后代列表',
            );
            assert.ok(host.calls.agentsGet >= 4, 'A 的 2 个后代 + B 的 2 个后代都经 agents.get 读了各自状态');
            assert.equal(
                auditFinal.filter((line) => line.kind === 'idle').length,
                3,
                '三个会话各写一条 idle 补记审计行，不互相覆盖/串写',
            );
            assert.deepEqual(
                auditFinal.filter((line) => line.kind === 'idle' && line.sessionId === 'root-A').at(-1),
                idleA,
                '★ 全部补记结束后 A 的等待记录仍原样保留（互不清对方状态）',
            );
        } finally {
            host.cleanup();
        }
    });
});
