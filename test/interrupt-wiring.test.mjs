/**
 * 「强制打断」**接进运行时**（2026-11-26 交接文档 2.3 · 步 3：接线）。
 *
 * ★ 这一份验的是**接线**，不是判据本身（判据的单测在 interrupt.test.mjs）：
 *   post-execute 记一次调用 → pre-execute 真返回 `{kind:'deny'}` → 文案逐字对得上。
 *   用**假 ctx 收集 handler 直接调** —— 不依赖宿主，CI 里能跑。
 *
 * ★ 两条拍板的口径（本文件逐条守住）：
 *   ① 只读工具：**toolFail 排除、loop 不排除**。
 *      · 「计数照记、只是不据此拦截」——所以只读工具连着失败 10 次也不拦；
 *      · 但 read 同一个参数、同一结果连着来 → **loop 照样拦**（那才是真在原地打转）。
 *   ② `reset()` **不按 turn 清**：追踪器按 sessionId 存，turn 边界清空会把
 *      loop 的「最近 N 次」窗口切碎 → 跨轮次的原地打转抓不到。
 *
 * ★ 为什么主用例（6 次拦 / 5 次不拦）里**每次参数都不同**：
 *   同一参数 + 同一结果会**同时**命中 loop 判据 —— 那样测的就不是 toolFail 了。
 *   「6 次拦 / 5 次不拦」要隔离的正是 toolFail，所以参数必须每次不同。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { apply, interruptDenyText, resetHitInterruptCounters } from '../src/index.js';
// ★ 修 D：直接用判定内核造**两个独立 tracker**（照抄接线那两个实例的分工），
//   这样「一个命中会不会清掉另一个的累计」能被看得一清二楚。
import { createInterruptTracker } from '../src/interrupt.js';

/**
 * 造一个能挂 handler 的假 ctx（本仓别的用例也用这同一套写法）。
 *
 * @param {string} stateDir 插件状态目录（临时目录，测试结束删掉）。
 * @param {object} config 追加的插件配置（比如关掉某个检测器）。
 * @returns {Map<string, Function>} 事件名 → handler。
 */
function makeHarness(stateDir, config = {}) {
    const handlers = new Map();
    // ★ 2026-11-27：三个「强制打断」检测器**默认关闭**（用户拍板「默认不打断」，
    //   见 src/stuck.js 的 DEFAULT_STUCK_CONFIG.interrupt）。
    //   本文件的主题是「勾了之后真的会拦」，所以 harness 默认帮用例把三项**打开**；
    //   要测「关掉就不拦」的对照组，显式传 interrupt: { toolFail: { enabled: false } }
    //   覆盖即可（见「对照组 ②」）——浅合并只覆盖你点名的那个检测器。
    const stuck = { ...(config.stuck ?? {}) };
    const interrupt = {
        toolFail: { enabled: true },
        loop: { enabled: true },
        textRepeat: { enabled: true },
        ...(stuck.interrupt ?? {}),
    };
    const merged = { ...config, stuck: { ...stuck, interrupt } };
    apply({
        logger: { info() {}, warn() {}, debug() {}, error() {} },
        provide: () => {},
        get: () => null,
        inject: (_deps, cb) => cb({
            tools: {
                register: () => () => {},
                guard: () => () => {},
            },
            effect: () => {},
        }),
        on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    }, { stateDir, ...merged });
    return handlers;
}

/**
 * 造一次工具调用（宿主形状：`agent.session.id`）。
 * @param {string} sessionId 会话 id。
 * @param {string} tool 工具名。
 * @param {object} args 工具参数。
 * @param {object} [agent] 覆盖用的 agent（要断言 `agent.cancel` 被调时就传一个带 cancel 的）。
 */
function call(sessionId, tool, args, agent) {
    return { name: tool, args, agent: agent ?? { session: { id: sessionId } } };
}

/**
 * 跑一次 post-execute（工具刚跑完）。
 * @param {Map<string, Function>} handlers 收集到的 handler。
 * @param {object} execution 这次调用。
 * @param {object} result 这次调用的结果。
 */
async function after(handlers, execution, result) {
    const handler = handlers.get('tools/post-execute');
    assert.ok(handler, 'tools/post-execute 必须挂上了（没挂 = 根本记不到调用）');
    return handler(execution, result, async () => undefined);
}

/**
 * 跑一次 pre-execute（工具还没跑）。
 * @param {Map<string, Function>} handlers 收集到的 handler。
 * @param {object} execution 这次调用。
 */
async function before(handlers, execution) {
    const handler = handlers.get('tools/pre-execute');
    assert.ok(handler, 'tools/pre-execute 必须挂上了（没挂 = 拦不住）');
    return handler(execution, async () => undefined);
}

/** 同一个错（新口径：同一工具连续同一个归一化报错才累计）。 */
const SAME_FAIL = 'EACCES: permission denied, open "C:/data/out.txt"';

/** 失败结果（宿主形状：{content, isError, error}）。不传 message ⇒ 用同一个错。 */
const failed = (message = SAME_FAIL) => ({
    content: [{ type: 'text', text: `Error: ${message}` }],
    isError: true,
    error: { message },
});

/** 成功结果（宿主形状：{content, isError}）。 */
const succeeded = (text) => ({ content: [{ type: 'text', text }], isError: false });

/**
 * 「被强制打断拦下了吗」——只认**这一条**闸，不认别的闸。
 * @param {any} result pre-execute 的返回值。
 */
function interruptedBy(result) {
    // ★ 2026-11-27：拒绝文案的标题行在升级中改成了「轮次控制 · 已拦截这一步」
    //   （旧的是「轮次控制已拦截」），断言跟着改，否则功能明明工作也会红。
    return result?.kind === 'deny' && String(result?.reason ?? '').includes('轮次控制 · 已拦截这一步');
}

// ★★★ t150：占用看板整套已删除 —— 原来这里每例前后清一次隐式占用表
//   （那个清空入口随机制一起删了）。本文件测的是失败计数 → 拦截，与占用表无关。

test('★★★ 接线 ①：同一工具连续 6 次同一个错 → pre-execute 真返回 deny（勾了就会拦）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gc-interrupt-6-'));
    try {
        const handlers = makeHarness(dir);
        const session = 'sess-interrupt-6';
        // ★ 参数每次都不同 → 只有 toolFail 判据可能命中（「6 次拦 / 5 次不拦」测的是它本身）。
        for (let i = 1; i <= 6; i += 1) {
            const execution = call(session, 'write', { file_path: path.join(dir, `f${i}.txt`) });
            await after(handlers, execution, failed());
        }
        const result = await before(handlers, call(session, 'write', { file_path: path.join(dir, 'f7.txt') }));
        assert.equal(result?.kind, 'deny', '同一个错连续 6 次之后必须被拦（否则「勾了强制打断」是摆设）');
        assert.ok(interruptedBy(result), '拒绝理由必须带「轮次控制已拦截」');
        assert.ok(String(result.reason).includes('同一工具连续 6 次报同一个错'), '理由必须写清是「同一个错连续 6 次」触发的');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ 对照组 ①：只失败 5 次 → **不拦**（差一次就不该拦）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gc-interrupt-5-'));
    try {
        const handlers = makeHarness(dir);
        const session = 'sess-interrupt-5';
        for (let i = 1; i <= 5; i += 1) {
            const execution = call(session, 'write', { file_path: path.join(dir, `f${i}.txt`) });
            await after(handlers, execution, failed());
        }
        const result = await before(handlers, call(session, 'write', { file_path: path.join(dir, 'f6.txt') }));
        assert.equal(interruptedBy(result), false, `不该拦（实际返回：${JSON.stringify(result)}）`);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ 对照组 ②：interrupt.toolFail.enabled=false → 同一个错连 6 次也**不拦**（开关真的管用）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gc-interrupt-off-'));
    try {
        const handlers = makeHarness(dir, { stuck: { interrupt: { toolFail: { enabled: false } } } });
        const session = 'sess-interrupt-off';
        for (let i = 1; i <= 6; i += 1) {
            const execution = call(session, 'write', { file_path: path.join(dir, `f${i}.txt`) });
            await after(handlers, execution, failed());
        }
        const result = await before(handlers, call(session, 'write', { file_path: path.join(dir, 'f7.txt') }));
        assert.equal(interruptedBy(result), false, `检测器关了就不该拦（实际返回：${JSON.stringify(result)}）`);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ 对照组 ③：只读工具（read）连失败 10 次 → **不拦**（toolFail 白名单生效）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gc-interrupt-ro-'));
    try {
        const handlers = makeHarness(dir);
        const session = 'sess-interrupt-readonly';
        // ★ 每次参数不同 → loop 也不会命中，这里隔离的就是 toolFail 的白名单。
        for (let i = 1; i <= 10; i += 1) {
            const execution = call(session, 'read', { file_path: path.join(dir, `missing-${i}.txt`) });
            await after(handlers, execution, failed('ENOENT: no such file or directory'));
        }
        const result = await before(handlers, call(session, 'read', { file_path: path.join(dir, 'missing-11.txt') }));
        assert.equal(interruptedBy(result), false, `只读工具不该被 toolFail 拦（实际返回：${JSON.stringify(result)}）`);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ 对照组 ④：read 同一参数、同一结果连着来 → **loop 照样拦**（loop 不受白名单影响）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gc-interrupt-loop-'));
    try {
        const handlers = makeHarness(dir);
        const session = 'sess-interrupt-loop';
        const execution = call(session, 'read', { file_path: path.join(dir, 'same.txt') });
        for (let i = 1; i <= 5; i += 1) {
            await after(handlers, execution, failed('读不到：路径不存在'));
        }
        const result = await before(handlers, execution);
        assert.equal(result?.kind, 'deny', '同一参数 + 同一结果连着来 = 原地打转，必须被 loop 拦下');
        assert.ok(interruptedBy(result), '拒绝理由必须带「轮次控制已拦截」');
        assert.ok(String(result.reason).includes('没有新输出'), '理由必须写清是「同一动作没新输出」触发的');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ 对照组 ⑤：同一参数但**结果每次不同** → **不拦**（有进展就不该拦）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gc-interrupt-progress-'));
    try {
        const handlers = makeHarness(dir);
        const session = 'sess-interrupt-progress';
        const execution = call(session, 'read', { file_path: path.join(dir, 'growing.txt') });
        for (let i = 1; i <= 5; i += 1) {
            await after(handlers, execution, succeeded(`第 ${i} 段内容`));
        }
        const result = await before(handlers, execution);
        assert.equal(interruptedBy(result), false, `结果在变 = 有进展，不该拦（实际返回：${JSON.stringify(result)}）`);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ 决定 ②：turn 边界**不许**清空追踪器（跨轮次的原地打转要抓得到）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gc-interrupt-turn-'));
    try {
        const handlers = makeHarness(dir);
        const session = 'sess-interrupt-turn';
        const execution = call(session, 'write', { file_path: path.join(dir, 'a.txt') });
        for (let i = 1; i <= 6; i += 1) {
            await after(handlers, execution, failed());
        }
        // 模拟一个回合结束（宿主发 agent/turn-stopping）。
        const stop = handlers.get('agent/turn-stopping');
        if (stop) {
            try {
                await stop({ agent: { session: { id: session } } });
            } catch {
                // 回合结束钩子自己的失败与本用例无关（它不碰追踪器）。
            }
        }
        const result = await before(handlers, call(session, 'write', { file_path: path.join(dir, 'b.txt') }));
        assert.equal(result?.kind, 'deny', 'turn 边界清空计数 → 跨轮次的原地打转就抓不到了（这是拍板的反面）');
        assert.ok(interruptedBy(result), '拒绝理由必须带「轮次控制已拦截」');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ── ★★★ 修 A2（2026-12-08，用户拍板「要真打断」）：命中 → **真停这一轮** ──────────
//
// ★ 背景：以前命中只 `return {kind:'deny'}` ⇒ 模型换个参数再试 ⇒ 「强制打断」名不副实。
// ★ 现在命中会调宿主的 `agent.cancel`（cause 与 options **两段式**）把这一轮真的停掉。
// ★ 这几条只验「停轮」这一件事；deny 的形状由上面那几条守着。

test('★★★ 修 A2：同一个错连续 6 次命中 → agent.cancel 真被调一次（真停轮）+ 仍然 deny', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gc-interrupt-stop-'));
    try {
        const handlers = makeHarness(dir);
        const session = 'sess-interrupt-stop';
        const calls = [];
        const agent = { session: { id: session }, cancel: (...args) => { calls.push(args); } };
        for (let i = 1; i <= 6; i += 1) {
            const execution = call(session, 'write', { file_path: path.join(dir, `f${i}.txt`) }, agent);
            await after(handlers, execution, failed());
        }
        const result = await before(handlers, call(session, 'write', { file_path: path.join(dir, 'f7.txt') }, agent));
        assert.equal(result?.kind, 'deny', '这次危险调用仍然必须被拒（不许改成放行）');
        assert.equal(calls.length, 1, `命中后必须真停这一轮：agent.cancel 恰好被调 1 次（实际 ${calls.length} 次）`);
        const cause = calls[0]?.[0];
        const options = calls[0]?.[1];
        assert.equal(cause?.kind, 'hook', '停轮原因必须是 hook（插件自己判的停，不是用户按了停止键）');
        assert.match(String(cause?.reason ?? ''), /forced-interrupt-toolFail/, '停轮原因要写清是哪个检测器命中的');
        assert.equal(options?.keepInbox, true, 'keepInbox 必须在**第二个参数**里（用户排队的话不许被丢掉）');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ 修 A2：loop 命中 → 同样真停这一轮（停轮原因里写明是 loop）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gc-interrupt-stop-loop-'));
    try {
        const handlers = makeHarness(dir);
        const session = 'sess-interrupt-stop-loop';
        const calls = [];
        const agent = { session: { id: session }, cancel: (...args) => { calls.push(args); } };
        const execution = call(session, 'read', { file_path: path.join(dir, 'same.txt') }, agent);
        for (let i = 0; i < 5; i += 1) {
            await after(handlers, execution, failed('读不到：路径不存在'));
        }
        const result = await before(handlers, execution);
        assert.equal(result?.kind, 'deny', '原地打转必须被 loop 拦下');
        assert.equal(calls.length, 1, `loop 命中也必须真停这一轮（实际 ${calls.length} 次）`);
        assert.match(String(calls[0]?.[0]?.reason ?? ''), /forced-interrupt-loop/, '停轮原因要写清是 loop 命中的');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ 修 A2：拿不到可取消的 agent → 只拒这一次调用，**不许崩**', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gc-interrupt-nostop-'));
    try {
        const handlers = makeHarness(dir);
        const session = 'sess-interrupt-nostop';
        // agent 上**没有** cancel（退化形状）⇒ 停轮跳过，但 deny 照旧返回、闸不许崩。
        for (let i = 1; i <= 6; i += 1) {
            const execution = call(session, 'write', { file_path: path.join(dir, `f${i}.txt`) });
            await after(handlers, execution, failed());
        }
        const result = await before(handlers, call(session, 'write', { file_path: path.join(dir, 'f7.txt') }));
        assert.equal(result?.kind, 'deny', '拿不到 agent 也必须照常拒（不许放行这次危险调用）');
        assert.ok(interruptedBy(result), '拒绝理由必须带「轮次控制 · 已拦截这一步」');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ 修 A2 对照组：没命中 → **不许**调 agent.cancel（不许误停正常轮次）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gc-interrupt-nostop-guard-'));
    try {
        const handlers = makeHarness(dir);
        const session = 'sess-interrupt-nostop-guard';
        const calls = [];
        const agent = { session: { id: session }, cancel: (...args) => { calls.push(args); } };
        for (let i = 1; i <= 5; i += 1) {
            const execution = call(session, 'write', { file_path: path.join(dir, `f${i}.txt`) }, agent);
            await after(handlers, execution, failed());
        }
        const result = await before(handlers, call(session, 'write', { file_path: path.join(dir, 'f6.txt') }, agent));
        assert.equal(interruptedBy(result), false, `不该拦（实际返回：${JSON.stringify(result)}）`);
        assert.equal(calls.length, 0, `没命中就不许停轮（实际调了 ${calls.length} 次）`);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ 文案逐字：interruptDenyText 的两种原因行 + 三条出路一个字都不许改', () => {
    const toolFail = interruptDenyText({ kind: 'toolFail', count: 6 });
    // ★ 2026-12-08（修 A2，用户拍板「要真打断」）：命中后**这一轮真的停了**
    //   ⇒ 原来那句「**被拦的只是这一次工具调用，会话没有停**，你可以继续往下做」
    //   变成了假话，文案必须改成「这一轮已经停了」。
    //   ★ 这份文案会落在会话的 tool/result 里 ⇒ **下一轮的模型看得见** ⇒ 必须说真话。
    assert.equal(toolFail, [
        '【轮次控制 · 已拦截这一步】',
        '原因：同一工具连续 6 次报同一个错',
        '',
        '★ 请注意：**这一轮已经停了**（不只是这一次调用被拒）——工具体没有执行。',
        '  这条拦截是「轮次控制」的强制打断出的（这一项在设置页的「轮次控制」卡里，由用户本人管理）。',
        '',
        '不允许「换参数再试一次」——同一个思路做 N 次没成，第 N+1 次也不会成。',
        '下一轮请只做这三件事之一：',
        '  ① 向用户汇报：试过哪几种、各自结果、你现在怀疑什么',
        '  ② 查资料（官方文档 / 同类插件 / 代码图谱）后交叉对比',
        '  ③ 用 goal_note（action:"add"）记一条拖到下一轮的尾巴（写明为什么这轮做不了）',
        '',
        '★ 如果你想按原来的方式继续（用户已确认这不是死循环）：',
        '  · 用户回一句「继续」即可 —— 那是**新的一轮**，计数已清零，同样的调用会放行；',
        '',
        '★ 关闭检测器**不是模型能自行决定的事**：',
        '  · 只有用户本人能在设置页把它关掉；',
        '  · 如果你认为这是误拦，只能向用户说明情况、请他决定，',
        '    不得自行用任何方式（改设置 / 改配置文件 / 绕过工具）关掉或削弱它。',
    ].join('\n'));

    const loop = interruptDenyText({ kind: 'loop', count: 3 });
    assert.equal(loop, [
        '【轮次控制 · 已拦截这一步】',
        '原因：同一动作连续 3 次没有新输出',
        '',
        '★ 请注意：**这一轮已经停了**（不只是这一次调用被拒）——工具体没有执行。',
        '  这条拦截是「轮次控制」的强制打断出的（这一项在设置页的「轮次控制」卡里，由用户本人管理）。',
        '',
        '不允许「换参数再试一次」——同一个思路做 N 次没成，第 N+1 次也不会成。',
        '下一轮请只做这三件事之一：',
        '  ① 向用户汇报：试过哪几种、各自结果、你现在怀疑什么',
        '  ② 查资料（官方文档 / 同类插件 / 代码图谱）后交叉对比',
        '  ③ 用 goal_note（action:"add"）记一条拖到下一轮的尾巴（写明为什么这轮做不了）',
        '',
        '★ 如果你想按原来的方式继续（用户已确认这不是死循环）：',
        '  · 用户回一句「继续」即可 —— 那是**新的一轮**，计数已清零，同样的调用会放行；',
        '',
        '★ 关闭检测器**不是模型能自行决定的事**：',
        '  · 只有用户本人能在设置页把它关掉；',
        '  · 如果你认为这是误拦，只能向用户说明情况、请他决定，',
        '    不得自行用任何方式（改设置 / 改配置文件 / 绕过工具）关掉或削弱它。',
    ].join('\n'));
});

test('★★★ 回归（2026-11-27 事故）：被拦的调用同一参数反复来 → **不许永久锁死**', async () => {
    // 事故现象：某个工具被强制打断拦下 1 次之后，**第 4 次起永久拦、再也不放行**，
    // 表现为「所有会话都提示【轮次控制已拦截】然后动不了」。
    // 真因有两层，这条用例把**最坏路径**钉死：
    //   ① 被拦的调用会以 `isError=true` 回到 post-execute，而拒绝文案是恒定的
    //      → 「参数相同 + 结果相同」把 loop 判据（默认 3 次）喂满；
    //   ② `reset()` 没有任何调用点 → 计数跨轮永不归零，锁死无法自愈。
    // 修法：拦截分支里立刻清零本会话计数（拦一次、重新起算）。
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'interrupt-lockout-'));
    try {
        const handlers = makeHarness(dir);
        const exec = call('s-lockout', 'ops_bash', { command: 'git status' });
        // ★ 拒绝文案本身就是恒定文本 —— 这里就用它当「结果」，复刻事故现场。
        const deniedResult = {
            content: [{ type: 'text', text: interruptDenyText({ kind: 'loop', count: 3 }) }],
            isError: true,
        };
        let denied = 0;
        for (let i = 0; i < 12; i += 1) {
            const verdict = await before(handlers, exec);
            if (interruptedBy(verdict)) denied += 1;
            await after(handlers, exec, deniedResult);
        }
        assert.ok(denied >= 1, '拦截功能必须还在（12 次一次都没拦 = 把闸废掉了，那是修过头）');
        // ★ 界线为什么是 4：两种实现的实测读数差得很远，判据必须卡在中间。
        //   · 修复前（不清零）：第 4 次起一直拦到末尾 → 12 次里被拦 **9** 次；
        //   · 修复后（拦下即清零）：拦 → 放 → 放 的节奏 → 12 次里被拦 **3** 次。
        //   ★ 这里最初写的是 `< 12`，回退实现去验证时**它照样通过**（9 < 12），
        //     等于一条空转测试 —— 记在这里，别再犯。
        assert.ok(
            denied <= 4,
            `被永久锁死：12 次里被拦 ${denied} 次。修复前是 9 次（第 4 次起一直拦），修复后应为 3 次左右`,
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ 源码守卫：接线三件套都在 index.js 里（防止只改测试、没改实现）', async () => {
    // ★ 用 fileURLToPath，不要用 new URL(...).pathname：pathname 在 Windows 上长 /C:/...，
    //   以前靠 replace(/^\//,'') 削掉开头斜杠；同样的写法在 Linux 上会把 /home/runner/... 削成
    //   相对路径，拼出的 src/index.js 直接 ENOENT（CI 就在这儿红，本地 Windows 复现不出来）。
    const here = path.dirname(fileURLToPath(import.meta.url));
    const index = fs.readFileSync(path.join(here, '..', 'src', 'index.js'), 'utf8');
    assert.match(index, /ctx\.on\('tools\/post-execute'/, '必须有 tools/post-execute 钩子（记录调用）');
    assert.match(index, /interruptDenyText/, '必须导出并使用 interruptDenyText（文案）');
    assert.match(index, /interruptTrackers/, '必须有按会话存的追踪器表');
    // ★ 追踪器**不许**在 turn 边界被 reset（决定 ②）。
    const badLines = index.split(/\r?\n/).filter(
        (line) => /interruptTracker/.test(line) && /\.reset\s*\(/.test(line),
    );
    assert.equal(badLines.length, 0, `追踪器不许被 reset：${badLines.join(' | ')}`);
    // ★★ 2026-11-27 解封：**拦截生效时必须清零**，否则「拦一次」会变成永久拦死。
    //   这两条**不冲突**，别把下面两条当成上面那条的反例：
    //     · turn 边界**不清**（跨轮的原地打转要抓得到 —— 决定 ② 仍然有效）；
    //     · 但**拦下这一条之后必须清**（被拦的调用会以 isError 回到 post-execute，
    //       拒绝文案又恒定 → 不清就会把 loop 判据喂满、此后再也放不出来）。
    assert.match(index, /trackers\?\.fail\?\.reset\?\.\(\)/, '拦截分支必须清零 fail 计数（否则会永久锁死）');
    assert.match(index, /trackers\?\.loop\?\.reset\?\.\(\)/, '拦截分支必须清零 loop 历史（否则会永久锁死）');
    // ★★ 修 A2（2026-12-08）：命中后必须**真停这一轮**（源码守卫：别把 cancel 又删回去）。
    //   形状照抄宿主契约（@deepseek-ai/dsh-agent/src/runtime-types.ts）：
    //   `cancel(cause: AgentCancelCause, options?: CancelOptions)`，
    //   keepInbox 在**第二个参数**里（塞进 cause 会被宿主忽略 ⇒ 用户排队的话被丢掉）。
    assert.match(index, /agent\.cancel\(/, '必须有 agent.cancel 调用（命中后要真停这一轮，不是只拒一次调用）');
    assert.match(index, /kind: 'hook'/, '停轮原因必须是 hook（插件自己判的停，不是用户按了停止键）');
    assert.match(index, /keepInbox: true/, 'keepInbox 必须为 true（用户排队的话不许被丢掉）');
    // ★ 拒绝文案不许再说「会话没有停」——命中后这一轮是真的停了，
    //   而这份文案会落在会话的 tool/result 里 ⇒ **下一轮的模型看得见** ⇒ 必须说真话。
    const denyTextAt = index.indexOf('export function interruptDenyText');
    assert.ok(denyTextAt > 0, '必须找得到 interruptDenyText');
    const denyText = index.slice(denyTextAt, denyTextAt + 2400);
    assert.ok(!denyText.includes('会话没有停'), '拒绝文案不许再说「会话没有停」——命中后这一轮是真的停了');
});

// ── ★★★ 修 D（2026-12-08）：三个检测器**各自独立** —— 命中一个只清自己的累计 ──────────
//
// ★ 背景（用户 2026-12-08 原话）：「这三个强制打断或互相降级到对方那里去，而不是分别判断的吗？」
// ★ 现状（已核实）：命中分支里**无条件**清了两个 tracker（fail + loop）⇒
//   工具失败命中把循环的窗口也抹了、循环命中把工具失败的连续次数也抹了
//   ⇒ 另一个**永远攒不到阈值**（例：工具失败已 5/6，循环命中一次 → 工具失败归零）。
// ★ 修法：按 kind **只清命中的那一个**（口径见 src/index.js 的 resetHitInterruptCounters）。

/**
 * 造一对**独立**追踪器（照抄 src/index.js 里 interruptTrackerOf 的接线）。
 *
 * ★ 为什么是**两个实例**：判定内核（src/interrupt.js）里没有只读白名单，
 *   所以接线侧用两个实例分开 ——
 *   · fail 实例的 failStreak 是 **toolFail** 的尺子；
 *   · loop 实例的 history 是 **loop** 的尺子；
 *   两个实例**记同一份数据**、判定时各取各的 kind。
 * ★ 这对 tracker 就是「工具失败 / 循环」这两个检测器的全部状态 ——
 *   用它直接构造场景，才能看清「命中一个会不会把另一个的累计也抹掉」。
 *
 * @param {number} [toolFailMax] 工具连续失败的阈值。
 * @param {number} [loopMax] 循环检测的阈值。
 */
function makeTrackerPair(toolFailMax = 6, loopMax = 3) {
    const config = { toolFail: { max: toolFailMax }, loop: { max: loopMax } };
    const fail = createInterruptTracker(config);
    const loop = createInterruptTracker(config);
    /** 两个实例记**同一份数据**（与接线里的 recordInterruptCall 一致）。 */
    const recordBoth = (entry) => { fail.record(entry); loop.record(entry); };
    return { fail, loop, recordBoth };
}

test('★★★ 修 D ①（端到端）：循环命中 → 工具失败的累计**不许被清掉**（差一次就必须还在）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gc-interrupt-isolate-loop-'));
    try {
        const handlers = makeHarness(dir);
        const session = 'sess-interrupt-isolate-loop';
        // ① 先把「工具连续失败」攒到 5/6（参数每次都不同 → 不会顺带命中 loop）。
        for (let i = 1; i <= 5; i += 1) {
            const execution = call(session, 'write', { file_path: path.join(dir, `f${i}.txt`) });
            await after(handlers, execution, failed());
        }
        // ② 再用「同一参数 + 同一结果」的 read 连着来 3 次 → 把 loop 的窗口喂满。
        //   （read 是只读工具 → toolFail 白名单排除它，这里隔离出来的就是 loop。）
        const readExec = call(session, 'read', { file_path: path.join(dir, 'same.txt') });
        for (let i = 0; i < 3; i += 1) {
            await after(handlers, readExec, failed('读不到：路径不存在'));
        }
        // 第 4 次同样的 read → 命中 loop（原地打转）。
        const loopVerdict = await before(handlers, readExec);
        assert.ok(interruptedBy(loopVerdict), `第 4 次同样的 read 必须被 loop 拦下（实际：${JSON.stringify(loopVerdict)}）`);
        assert.ok(String(loopVerdict?.reason ?? '').includes('没有新输出'), '必须是 loop 命中（不是 toolFail）');
        // ③ ★★ 关键：loop 命中**不许**把工具失败那 5/6 抹掉 ⇒ 再失败 1 次就该命中 toolFail。
        //    （改之前：loop 命中顺手清了 fail ⇒ 这里累计归零 ⇒ 永远差着一次、永远攒不到 6。）
        const sixth = call(session, 'write', { file_path: path.join(dir, 'f6.txt') });
        const stillAllowed = await before(handlers, sixth);
        assert.equal(interruptedBy(stillAllowed), false, `还差一次（5/6）就不该拦（实际：${JSON.stringify(stillAllowed)}）`);
        await after(handlers, sixth, failed());
        const toolFailVerdict = await before(handlers, call(session, 'write', { file_path: path.join(dir, 'f7.txt') }));
        assert.ok(interruptedBy(toolFailVerdict), '循环命中后，工具失败的累计必须还在（5/6 + 这次 = 6/6 ⇒ 该命中）');
        assert.ok(String(toolFailVerdict?.reason ?? '').includes('同一工具连续 6 次报同一个错'), '必须是 toolFail 命中（循环的账不许被清掉）');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ 修 D ②：工具失败命中 → 循环的窗口**不许被清掉**（两个独立 tracker 直接构造）', () => {
    const { fail, loop, recordBoth } = makeTrackerPair();
    // ① 工具失败攒到 6/6（fail 实例的 failStreak 到 6）。
    for (let i = 1; i <= 6; i += 1) {
        recordBoth({ toolName: 'write', args: { file_path: `f${i}.txt` }, isError: true, errorText: SAME_FAIL, resultText: '失败输出' });
    }
    // ② loop 的尺子：最近 3 次「参数 + 结果」完全一样（loop 实例的 history）。
    for (let i = 0; i < 3; i += 1) {
        recordBoth({ toolName: 'read', args: { file_path: 'same.txt' }, isError: false, resultText: '同样的内容' });
    }
    const toolFailVerdict = fail.judge({ toolName: 'write', args: { file_path: 'f7.txt' } });
    assert.equal(toolFailVerdict?.kind, 'toolFail', '工具失败必须先命中（否则这条用例测的不是它）');

    // ★ 命中之后**只清命中的那一个**。
    const cleared = resetHitInterruptCounters({ fail, loop }, 'toolFail');
    assert.equal(cleared, 'toolFail', '只许清 toolFail 那一个');

    // ★★ 关键断言：循环的窗口**没被清** ⇒ 同样的 read 立刻还是命中 loop。
    const loopVerdict = loop.judge({ toolName: 'read', args: { file_path: 'same.txt' } });
    assert.equal(loopVerdict?.kind, 'loop', '工具失败命中不许把 loop 的累计抹掉（循环的窗口必须还在）');

    // ★ 对照组（防上面那条断言空转）：清 loop 那一个时，窗口确实会被清 ⇒ 同样的 read 不再命中。
    assert.equal(resetHitInterruptCounters({ fail, loop }, 'loop'), 'loop', '只许清 loop 那一个');
    assert.equal(loop.judge({ toolName: 'read', args: { file_path: 'same.txt' } }), null, 'loop 自己的窗口必须真的被清掉（否则上一条断言就是空转）');
});

test('★★★ 修 D ③（反向）：循环命中 → 工具失败的连续次数**不许被清掉**（两个独立 tracker 直接构造）', () => {
    const { fail, loop, recordBoth } = makeTrackerPair();
    // ① 工具失败攒到 5/6（差一次就命中）。
    for (let i = 1; i <= 5; i += 1) {
        recordBoth({ toolName: 'write', args: { file_path: `f${i}.txt` }, isError: true, errorText: SAME_FAIL, resultText: '失败输出' });
    }
    // ② loop 的窗口喂满（最近 3 次一样）。
    for (let i = 0; i < 3; i += 1) {
        recordBoth({ toolName: 'read', args: { file_path: 'same.txt' }, isError: false, resultText: '同样的内容' });
    }
    const loopVerdict = loop.judge({ toolName: 'read', args: { file_path: 'same.txt' } });
    assert.equal(loopVerdict?.kind, 'loop', 'loop 必须先命中（否则这条用例测的不是它）');

    const cleared = resetHitInterruptCounters({ fail, loop }, 'loop');
    assert.equal(cleared, 'loop', '只许清 loop 那一个');

    // ★★ 关键断言：工具失败那 5/6 **没被清** ⇒ 再失败 1 次就命中。
    fail.record({ toolName: 'write', args: { file_path: 'f6.txt' }, isError: true, errorText: SAME_FAIL, resultText: '失败输出' });
    const toolFailVerdict = fail.judge({ toolName: 'write', args: { file_path: 'f7.txt' } });
    assert.equal(toolFailVerdict?.kind, 'toolFail', '循环命中不许把工具失败的累计抹掉（5/6 + 这次 = 6/6 ⇒ 该命中）');

    // ★ 对照组（防上面那条断言空转）：清 fail 那一个时，工具失败的计数确实会归零
    //   （拦一次、重新起算 —— 这条语义不许被这次修复改掉）。
    assert.equal(resetHitInterruptCounters({ fail, loop }, 'toolFail'), 'toolFail', '只许清 toolFail 那一个');
    assert.equal(fail.judge({ toolName: 'write', args: { file_path: 'f8.txt' } }), null, 'toolFail 自己的计数必须真的被清掉（否则上一条断言就是空转）');
});
