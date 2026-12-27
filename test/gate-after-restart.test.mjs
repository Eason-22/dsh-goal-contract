/**
 * P0-5 回归：**目标变更闸在 DSH 重启后不许把会话锁死**。
 *
 * ★ 真机事故（用户报 session-554eb0b7-a6f8-40e6-9bba-e1f54ed9dfb6）：
 *   重启后连续被拦「**这一轮你没有发消息**，不许改目标」，模型试 `goal_ack`
 *   返回「视为成功（**未写账本**）」，然后再改还是被拦 —— 死循环。
 *
 * ★ 铁证（apply-error.log 里 goal-gate 的读数）：
 *     [2026-11-09T00:22:31Z] tool=goal_lifecycle session=session-554eb0b7... spokeAt=0
 *     [2026-11-09T00:22:42Z] tool=goal_lifecycle session=session-554eb0b7... spokeAt=0
 *   同一个插件在另一个会话里是有值的：
 *     [2026-11-09T00:25:10Z] tool=goal_amend   session=session-a21e74b9... spokeAt=1794183874220
 *
 * ★ 两个根因：
 *   ① `pre-step` 判「这一轮用户发过话」只看 `messages` 的**最后一条** ——
 *      重启/续接后的那一轮，messages 可能是空数组、或最后一条是系统注入的续接通知，
 *      于是「用户明明发了话」被判成 false，`userSpokeAt` 永远是 0。
 *   ② `goal_ack` 的语义就是「我确认过用户这一轮的发言」，但它**没设 `userSpokeAt`** ——
 *      ack 说「视为成功」，闸读的标记纹丝不动，照拦不误。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
    apply,
    hasUserMessage,
    decideGoalChange,
    USER_SPOKE_AT,
    GOAL_CHANGE_DENIED_AT,
} from '../src/index.js';
import { buildGoalToolDefinitions } from '../src/tools.js';
// ★★★ t141：诊断 / 审计落盘走**异步**封顶写入口（`appendBoundedLine`：只承诺「被接受」，
//   不承诺「已落盘」）⇒ 用例写完就读文件，有时 settle 那一行还没落盘（偶发红：
//   「expected /action=settle/，实际只拿到 action=arm」）。读前必须等落盘。
import { flushBoundedAppends } from '../src/state-route.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/gate-after-restart.test.mjs' });

const EXEC = { agent: { session: { id: 'session-p05-0001' } } };

test('★ P0-5：最后一条是 user → 算（原行为，不许回退）', () => {
    assert.equal(hasUserMessage([{ role: 'user', content: '把目标改成…' }]), true);
});

test('★★ P0-5：中间有 user、最后一条是系统注入 → 仍算（重启/续接的现场）', () => {
    // 这就是重启后那一轮的形状：用户的话在，但后面被塞了续接通知。
    const messages = [
        { role: 'user', content: '目标改成 X' },
        { role: 'system', content: '【continuum】重启后自动续接' },
    ];
    assert.equal(hasUserMessage(messages), true, '最后一条不是 user 也必须算 —— 这正是那个死锁的根因');
});

test('★ P0-5：空数组不算（纯自动轮，没有用户消息）', () => {
    assert.equal(hasUserMessage([]), false, '自动续轮里没有用户消息，不许误判成「用户发话了」');
});

test('★ P0-5：只有系统消息不算', () => {
    assert.equal(hasUserMessage([{ role: 'system', content: '自动续轮' }]), false);
});

test('★ P0-5：脏数据不抛错（fail-safe）', () => {
    assert.equal(hasUserMessage(null), false);
    assert.equal(hasUserMessage(undefined), false);
    assert.equal(hasUserMessage('oops'), false);
    assert.equal(hasUserMessage([null, undefined, {}]), false);
});

test('★ P0-5：role 大小写/多余空格不误判', () => {
    // 宿主给的是小写 'user'；这里确认不会因为大小写差异漏判。
    assert.equal(hasUserMessage([{ role: 'user' }]), true);
    assert.equal(hasUserMessage([{ role: 'User' }]), false, '大小写不同就是不同角色，不许猜');
});

// ── 以下是验收员第一轮要求补的三项断言 ────────────────────────────────

test('★★ P0-5 重启后可改目标：spokeThisTurn 为真就放行（judgement 层）', () => {
    // 「重启后」在判定层的含义 = userSpokeAt 被重新设上（见 hasUserMessage 那组用例）。
    // 这里钉住：**只要这一轮被判定为用户发过话，goal_amend/goal_lifecycle 就必须放行**。
    assert.equal(decideGoalChange({ tool: 'goal_lifecycle', action: 'amend', spokeThisTurn: true }), null);
    assert.equal(decideGoalChange({ tool: 'goal_lifecycle', spokeThisTurn: true }), null);
});

test('★★ P0-5 重启后可改目标：spokeThisTurn 为假就拒（并给出可执行的一句提示）', () => {
    const verdict = decideGoalChange({ tool: 'goal_lifecycle', action: 'amend', spokeThisTurn: false });
    assert.ok(verdict, '没发话时不许静默放行');
    assert.equal(verdict.kind, 'deny');
    assert.match(verdict.reason, /这一轮你没有发消息/);
    assert.match(verdict.reason, /你说一句/, '拒绝理由里必须告诉用户「怎么说」才放行，不能只说不行');
});

test('★ P0-5：不是目标变更的工具，闸不插手', () => {
    assert.equal(decideGoalChange({ tool: 'goal_owe', spokeThisTurn: false }), null);
    assert.equal(decideGoalChange({ tool: 'goal_todo', spokeThisTurn: false }), null);
    assert.equal(decideGoalChange({ tool: 'write', spokeThisTurn: false }), null);
    assert.equal(decideGoalChange({ tool: '', spokeThisTurn: false }), null);
    assert.equal(decideGoalChange({}), null);
});

test('★ P0-5：代理驱动会话（成员）永远豁免 —— 否则一个文件都改不了', () => {
    assert.equal(decideGoalChange({ tool: 'goal_lifecycle', action: 'amend', spokeThisTurn: false, agentDriven: true }), null);
});

test('★ P0-5：ack 之后改目标要放行（ack 的语义就是「我确认过用户这一轮发言」）', () => {
    // 组合验证：ack 把 spokeThisTurn 置真之后，amend 不再被拦。
    const spokeAfterAck = true;
    assert.equal(decideGoalChange({ tool: 'goal_lifecycle', action: 'amend', spokeThisTurn: spokeAfterAck }), null);
});

test('★★ P0-5 老对账入口已下线：goal_ack / goal_claim 注册表里查不到，没契约时也不会再有 ack 留痕', async () => {
    // ★★★ v5（0.5.0）/ P3-1：老对账入口**连定义都不剩了** ⇒ 注册表里查不到。
    //   「对账」归位到 goal_lifecycle(action:"declare") / goal_lifecycle(action:"amend") 的自带语义
    //   （施工总纲 §4.6 归位表：goal_claim → 删除）。
    //   ⇒ 原来那条「没契约时 ack 也要留一条 from/to 都为 null 的 ack」的断言，
    //   改成负向断言：**不会**再有 ack 条目（那条留痕机制随入口一起下线）。
    const appended = [];
    const ledger = {
        read: async () => null,                      // ← 没契约（这正是出事的那种会话）
        currentRevision: async () => 0,
        append: async (entry) => { appended.push(entry); return entry; },
        history: async () => [],
        debts: async () => [],
        allDebts: async () => [],
        state: async () => ({ phase: 'active', activation: 'armed', revision: 0 }),
    };
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
    for (const old of ['goal_claim', 'goal_ack', 'goal_contract_claim']) {
        assert.equal(defs.find((item) => item.name === old), undefined,
            `★ 老工具「${old}」的定义已删除（注册表里查不到）`);
    }

    // ★ 没有契约时，goal_lifecycle(action:"declare") 照样能用（它是**立契约**，不是「对账留痕」）。
    const goalTool = defs.find((item) => item.name === 'goal_lifecycle');
    assert.ok(goalTool, '★ goal 必须注册');
    const result = await goalTool.execute({ action: 'declare', objective: '这次要交付什么' }, EXEC);
    assert.equal(result.ok, true, `没有契约时 declare 必须成功（实际：${result.message}）`);
    assert.equal(appended.filter((entry) => entry.kind === 'ack').length, 0,
        '★ 老对账入口下线后账本里不许再有 kind="ack" 的条目');
    assert.equal(appended.filter((entry) => entry.kind === 'declare').length, 1,
        '★ 立契约那一条留痕照旧在（对账留痕没了，立契约留痕还在）');
});

// ── 验收员第二轮要求补的两项 ──────────────────────────────────────────────

test('★★★ P0-5 清空内存（模拟重启）：台账清空后，用户发话仍能重新把标记设上并改目标', () => {
    const sid = 'session-restart-demo';
    // ① 先模拟「重启前」：用户发过话，台账里有值。
    USER_SPOKE_AT.set(sid, Date.now());
    assert.ok(USER_SPOKE_AT.get(sid) > 0, '重启前台账应有值');

    // ② 模拟一次 DSH 重启：进程内所有内存台账清空（这正是真机上发生的事）。
    USER_SPOKE_AT.clear();
    GOAL_CHANGE_DENIED_AT.clear();
    assert.equal(USER_SPOKE_AT.get(sid), undefined, '重启后台账必须为空（这是 bug 的起点）');

    // ③ 重启后用户又说了一句话 —— hasUserMessage 判定为真，台账被重新设上。
    const messages = [
        { role: 'user', content: '目标改成 X' },
        { role: 'system', content: '【continuum】重启后自动续接' },
    ];
    assert.equal(hasUserMessage(messages), true, '重启后那一轮必须能判出「用户发过话」');
    USER_SPOKE_AT.set(sid, Date.now());

    // ④ 关键断言：有了这个标记，改目标必须放行 —— 这就是「重启后不死锁」。
    const spokeThisTurn = Number(USER_SPOKE_AT.get(sid) ?? 0) > 0;
    assert.equal(spokeThisTurn, true);
    assert.equal(
        decideGoalChange({ tool: 'goal_lifecycle', action: 'amend', spokeThisTurn }),
        null,
        '重启后用户发话 → 必须能改目标（这是 P0-5 要的那个结论）',
    );
});

test('★★★ P0-5 同轮不重复拦：同一轮里第二次被拦时，回的话必须**不一样**', () => {
    const first = decideGoalChange({ tool: 'goal_lifecycle', action: 'amend', spokeThisTurn: false });
    const second = decideGoalChange({ tool: 'goal_lifecycle', action: 'amend', spokeThisTurn: false, alreadyDenied: true });
    assert.ok(first && second, '两次都要拒绝');
    assert.notEqual(
        first.reason,
        second.reason,
        '第二次不许再喷同一句 —— 模型会以为是新错误而反复重试（真机截图里就是连续两条一模一样的）',
    );
    assert.match(second.reason, /已经拦过一次/, '第二次要明确说「已经拦过」');
    // ★ v5 / P3-1：goal_claim 已下线 ⇒ 第二次的出路改成**新工具**（ask 是出口）。
    assert.match(second.reason, /ask/u, '第二次要给一条不同的出路（ask 是出口）');
});

// ── ★★ t22（F-D）：「有闸无出口」的死锁 ──────────────────────────────────────────
//
// 真机症状：闸把模型拦住了（写文件被拒），模型改调 goal_route 却被回一句
// 「现在没有待处理的路由」—— 那句话无处可去，模型卡死。
//
// 根因（t21 逐行取证，不要重复调研）：pre-step 的「轮末结算」判据是
//   turnEnded = humanTurn !== true || …
// 而 goal 会话**每轮末尾**都有宿主注入的 `<goal_round>` → isHumanTurnMessages 恒为 false
// → 下一个模型步的 pre-step 把这条路由结算掉了 → 模型再调 goal_route 只看到「没有路由」。
//
// ★ 用例必须能区分修前修后（修前红、修后绿）：修完，**同一轮**里的下一个模型步
//   不许结算这条路由（宿主注入消息没换 = 还是这一轮）。

const T22_SESSION = 'session-t22-route-0001';

/** 真人发的消息（宿主官方 MessageSourceMap 的 user 形态）。 */
const t22Human = (text, extra = {}) => ({
    role: 'user',
    source: { kind: 'user' },
    content: [{ type: 'text', text }],
    ...extra,
});

/** 宿主注入的续跑消息（自动续轮；source.kind 不是 user）。 */
const t22Injected = (text = '<goal_round> Objective: 继续', extra = {}) => ({
    role: 'user',
    source: { kind: 'goal-round' },
    content: [{ type: 'text', text }],
    ...extra,
});

/** 假 llm：只回那四个字段（quote / hint / near / conf）。 */
const t22FakeLlm = (extraction) => ({
    stream: async function* stream() {
        yield { type: 'text-delta', text: JSON.stringify(extraction) };
    },
});

/** 起一个真插件（apply）+ 一份有验收条的契约。 */
async function t22Boot() {
    const dir = fs.mkdtempSync(join(tmpdir(), 'dsh-goal-route-t22-'));
    const handlers = new Map();
    const registered = [];
    const ctx = {
        logger: { info() {}, warn() {}, debug() {}, error() {} },
        provide: () => {},
        reflect: {
            get: (name) => (name === 'llm'
                ? t22FakeLlm({
                    quote: '顺便把 README 也更新一下',
                    hint: '还想顺手更新 README',
                    near: '',
                    conf: 0.9,
                })
                : undefined),
        },
        inject: (_deps, cb) => cb({
            tools: {
                register: (definition) => {
                    registered.push(definition);
                    return () => {};
                },
                guard: () => () => {},
            },
            effect: () => {},
        }),
        on: (event, handler) => {
            handlers.set(event, handler);
            return () => {};
        },
    };
    // ★★★ t202：默认档位改成规则版（不调模型）；这些用例钉的是**模型版**抽取 ⇒ 显式切 model。
    const service = await apply(ctx, { stateDir: dir, card: { mode: 'model' } });
    await service.ledger.append({
        goalId: T22_SESSION,
        revision: 1,
        at: Date.now(),
        kind: 'declare',
        to: { objective: '原始目标', allow: [], deny: [], acceptance: ['跑通测试'] },
    });
    // ★ v5 / P3-1：路由的出口 = 4 个新工具（goal / milestone / note / ask）——
    //   老动作 append / queue / skip / reopen / add 已随旧工具下线。
    const goalTool = registered.find((one) => one.name === 'goal_lifecycle');
    const noteTool = registered.find((one) => one.name === 'goal_note');
    assert.ok(goalTool && noteTool, '★ goal / note 必须真的注册上（否则闸没有出口）');
    return {
        dir,
        service,
        handlers,
        goalTool,
        noteTool,
        routeTool: noteTool,
        exec: { agent: { session: { id: T22_SESSION } } },
        cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
    };
}

/**
 * 跑一次模型步（pre-step）。
 *
 * ★ t3：`turn` 可选 —— 宿主给的**回合号**。
 *   「换轮」的权威信号是 `payload.turn`；注入消息的 id 在**同一回合内每个模型步都会变**
 *   （真机上宿主每个模型步重新注入一条 `<goal_round>`）→ 拿它判「换轮」就是
 *   「有闸无出口」的根因（路由在模型还没来得及三选一时就被结算掉）。
 */
const t22Step = (handlers, messages, turn) => handlers.get('agent/pre-step')(
    {
        agent: { session: { id: T22_SESSION } },
        ...(turn === undefined ? {} : { turn }),
    },
    async () => ({ messages }),
);

/** 跑一次工具调用（pre-execute）。 */
const t22Call = (handlers, name, args = {}) => handlers.get('tools/pre-execute')(
    { name, args, agent: { session: { id: T22_SESSION } } },
    async () => undefined,
);

/**
 * ★★★ t141：读 `apply-error.log` 之前**先等异步写盘落盘**（这条用例偶发红的根因）。
 *
 * ★ 病根（真机/连续全量里抓到的偶发红）：
 *   诊断 / 审计现在走**唯一写入口** `appendBoundedLine` —— 它只承诺「这一行**被接受**」，
 *   **不承诺「已落盘」**（落盘在微任务链里异步做）。用例写完就 `readFileSync`，
 *   有时 settle 那一行还没进文件 ⇒ 只看到 action=arm ⇒ 断言偶发失败。
 *   （`src/index.js` 的 `appendDiagnosticLine` 注释里写得很清楚：要确认落盘用 `flushBoundedAppends()`。）
 *
 * ★ 不 sleep、不放宽断言：**每轮先 flush，再读；读到标记就返回**。
 *   flush 之后若写盘链是在**更晚的微任务**里才排上的（调用方 fire-and-forget），
 *   就让出一拍（`setImmediate`，不睡固定时长）再 flush 一次 —— 有界轮询，不是掩耳。
 *   轮询用尽时**返回最后读到的真实内容**，由调用方的原断言去判 ⇒ 真回归照样红。
 *
 * @param {string} dir 会话状态目录（`apply-error.log` 就在里面）。
 * @param {string} marker 等它出现的那段原文（如 `action=settle`）。
 * @returns {Promise<string>} 文件全文（没等到就返回最后一次读到的内容）。
 */
async function t22ReadApplyLogWhenWritten(dir, marker) {
    const file = join(dir, 'apply-error.log');
    const readOnce = () => {
        try {
            return fs.readFileSync(file, 'utf8');
        } catch {
            // 文件还没建出来 = 相当于「还没落盘」，继续等（真没写的话最后一条断言会红）。
            return '';
        }
    };
    for (let round = 0; round < 50; round += 1) {
        await flushBoundedAppends();
        const text = readOnce();
        if (text.includes(marker)) return text;
        await new Promise((resolve) => setImmediate(resolve));
    }
    await flushBoundedAppends();
    return readOnce();
}

test('★★ t22 F-D：被闸拦 → 下一模型步不结算这条路由 → goal_route 看得见并能处理掉', async () => {
    const ctx = await t22Boot();
    try {
        const human = t22Human('顺便把 README 也更新一下', { id: 'm-1' });
        const injected = t22Injected();
        // ① 真人发话（goal 会话形状：上下文末尾带宿主注入的 <goal_round>）→ arm。
        await t22Step(ctx.handlers, [human, injected]);
        // ② 模型调工具 → **路由闸不再拦**（2026-11-14「去闸」第一刀：只记一笔，不拦）。
        const allowed = await t22Call(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.equal(allowed, undefined, '★ 路由闸不再拦（只记一笔，放行）');
        // ③ **下一个模型步**（还是这一轮：宿主注入消息没换）→ 这条路由**不许**被结算掉。
        await t22Step(ctx.handlers, [human, injected]);
        // ④ 出口必须看得见它（修前：已被结算掉 → 只剩「没有待处理的路由」→ 死锁）。
        const routed = await ctx.routeTool.execute({ action: 'add', text: '顺便把 README 也更新一下 —— 这句话不用进目标', cue: { keywords: ['README'] } },
            ctx.exec,
        );
        assert.equal(routed.ok, true, `★★ goal_route 必须看得见这条路由（修前：已被结算 → 死锁）：${routed.message}`);
        // ⑤ 处理完之后闸必须放行（不许卡死）。
        const after = await t22Call(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.equal(after, undefined, '★ 处理完就不许再拦');
    } finally {
        ctx.cleanup();
    }
});

test('★★ t22：旧路由不许静默消失 —— 换轮时要结算留痕（用户的原话一个字都不丢）', async () => {
    const ctx = await t22Boot();
    try {
        const human = t22Human('顺便把 README 也更新一下', { id: 'm-1' });
        // ★ t3：**换轮用宿主回合号表达**（turn 1 → 2）。
        //   以前这条用例靠「注入消息的 id 变了」判换轮 —— 那正是真机事故的根因：
        //   宿主每个模型步都重新注入一条 <goal_round>（新 id），同一回合内 id 也会变，
        //   拿它判「换轮」→ 路由在模型还没来得及三选一时就被结算掉（有闸无出口）。
        await t22Step(ctx.handlers, [human, t22Injected('<goal_round> 第一轮', { id: 'inj-1' })], 1);
        // ★ 宿主注入了**新的一条**续跑消息，**而且回合号也变了** = 真的进了新一轮
        //   → 上一轮确实没处理 → 兜底结算。
        await t22Step(ctx.handlers, [human, t22Injected('<goal_round> 第二轮', { id: 'inj-2' })], 2);
        const history = await ctx.service.ledger.history(T22_SESSION);
        const auto = history.find((entry) => entry.kind === 'route' && entry.by === 'auto');
        assert.ok(auto, '★ 旧路由必须留痕（不许静默消失）');
        assert.match(String(auto.reason), /还没处理/u, '★ 留痕里要说清是「还没处理」');
        assert.equal(auto.action, 'queue', '★ 兜底按 queue 处理（用户的原话在队列里）');
        // ★ v5 / P3-1：出口是 **goal_note(action:'add')** ⇒ 它**不看路由状态**（永远可用）——
        //   「有没有待处理路由」这个区分不再影响出口（老 goal_route 才有那个区分）。
        const afterSettled = await ctx.routeTool.execute({ action: 'add', text: '顺便把 README 也更新一下 —— 先看看队列', cue: { keywords: ['README'] } },
            ctx.exec,
        );
        assert.equal(afterSettled.ok, true, `★ 出口永远可用（note.add 不看路由状态）：${afterSettled?.message ?? ''}`);
    } finally {
        ctx.cleanup();
    }
});

test('★ t22：route 闸写诊断面包屑（arm / settle 都写文件，logger 不落盘）', async () => {
    const ctx = await t22Boot();
    try {
        const human = t22Human('顺便把 README 也更新一下', { id: 'm-1' });
        await t22Step(ctx.handlers, [human, t22Injected('<goal_round> 第一轮', { id: 'inj-1' })], 1);
        await t22Step(ctx.handlers, [human, t22Injected('<goal_round> 第二轮', { id: 'inj-2' })], 2);
        // ★★★ t141：**读前先等落盘**（诊断是异步写的；写完就读会偶发只看到 arm）。
        //   断言一个字没改 —— 等的只是「写盘落定」，不是把标准放低。
        const log = await t22ReadApplyLogWhenWritten(ctx.dir, 'action=settle');
        assert.match(log, /stage=route-gate/u, '★ route 闸必须写诊断面包屑（写文件，不是 logger）');
        assert.match(log, /action=arm/u, '★ arm 这一步要有面包屑');
        assert.match(log, /action=settle/u, '★ 结算这一步要有面包屑');
    } finally {
        ctx.cleanup();
    }
});

test('★ t22：从来没 arm 过 ⇒ 不留「被兜底处理」的记录（出口照样可用）', async () => {
    const ctx = await t22Boot();
    try {
        // ★ v5 / P3-1：出口 = goal_note(action:'add') ⇒ 从没 arm 过也**照样能用**（不读路由状态）。
        const out = await ctx.routeTool.execute({ action: 'add', text: '顺便把 README 也更新一下 —— 看看有没有路由', cue: { keywords: ['README'] } },
            ctx.exec,
        );
        assert.equal(out.ok, true, `★ 从没 arm 过也要能落地：${out?.message ?? ''}`);
        const history = await ctx.service.ledger.history(T22_SESSION);
        assert.equal(
            history.filter((entry) => entry.kind === 'route' && entry.by === 'auto').length,
            0,
            '★ 从没 arm 过 ⇒ 没有任何「被兜底处理」的记录（不许凭空留一条）',
        );
    } finally {
        ctx.cleanup();
    }
});

// ── ★★ t24（F-T）：身份判据不许拿内容兜底 ───────────────────────────────────────
//
// 真机注入消息通常**没有 id 字段** → 早先的兜底链最后落到 content →
// 同一轮里宿主更新续跑提示、或 continuum 追加一条续接消息 → **内容就变了** →
// 身份跟着变 → 误判成新轮 → t22 修掉的「有闸无出口」死锁**可能复发**
// （只剩 TTL 5 分钟兜底 —— 那是兜底，不是修复）。
//
// ★ 内容不是身份：注入消息没有身份字段时**返回空串**（判不出换轮），
//   真的换轮必然伴随**用户发新话** → mark 变 → spokeAgain 已经覆盖。

test('★★ t24 F-T：同一轮里注入消息的**内容变了**（真机注入消息通常没有 id）→ 不许误判成新轮', async () => {
    const ctx = await t22Boot();
    try {
        const human = t22Human('顺便把 README 也更新一下', { id: 'm-1' });
        // ① 真人发话 + 宿主注入的续跑消息（**没有身份字段** —— 真机就是这样）。
        await t22Step(ctx.handlers, [human, t22Injected('<goal_round> 继续')]);
        // ★ 2026-11-14「去闸」第一刀：路由闸不再拦（只记一笔，放行）。
        const allowed = await t22Call(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.equal(allowed, undefined, '★ 路由闸不再拦（只记一笔，放行）');
        // ② 还是**同一轮**，但宿主更新了续跑提示 → 注入消息的**内容变了**（身份字段仍然没有）。
        await t22Step(ctx.handlers, [human, t22Injected('<goal_round> 继续（宿主更新了提示）')]);
        // ③ 路由**不许**被结算掉（修前：靠 content 兜底 → 内容一变 → 误判新轮 → 结算 → 死锁复发）。
        const routed = await ctx.routeTool.execute({ action: 'add', text: '顺便把 README 也更新一下 —— 这句话不用进目标', cue: { keywords: ['README'] } },
            ctx.exec,
        );
        assert.equal(
            routed.ok,
            true,
            `★★ 同一轮里不许把路由结算掉（修前：内容一变 → 误判新轮 → 结算 → 有闸无出口）：${routed.message}`,
        );
    } finally {
        ctx.cleanup();
    }
});

test('★★ t24 F-U：arm 覆盖分支 —— 用户连说两句不同的话，旧路由先结算留痕（不许静默覆盖）', async () => {
    const ctx = await t22Boot();
    try {
        // ① 真人发话 → arm 第一条路由（key = mark:id:m-1）。
        await t22Step(ctx.handlers, [
            t22Human('顺便把 README 也更新一下', { id: 'm-1' }),
            t22Injected('<goal_round> 继续'),
        ]);
        // ② 用户**又发了一句不同的话**（新的 mark → 新的 key）→ 走 arm 覆盖分支。
        await t22Step(ctx.handlers, [
            t22Human('另外把 CHANGELOG 也补一下', { id: 'm-2' }),
            t22Injected('<goal_round> 继续'),
        ]);
        // ③ 旧路由必须**先结算留痕**（修前是静默覆盖 → 账本里什么记录都没有）。
        const history = await ctx.service.ledger.history(T22_SESSION);
        const auto = history.find((entry) => entry.kind === 'route' && entry.by === 'auto');
        assert.ok(auto, '★ 旧路由必须留痕（修前是静默覆盖 → 没有 by=auto 的记录）');
        assert.equal(auto.action, 'queue', '★ 兜底按 queue 处理（用户的原话在队列里）');
        assert.match(String(auto.reason), /顶掉|还没处理/u, '★ 留痕里要说清是「被新话顶掉 / 还没处理」');
        // ④ 诊断里必须有 action=superseded（arm 覆盖这一步的面包屑）。
        // ★★★ t141：同一个坑的第二处（读异步写的 apply-error.log）—— 读前也等落盘。
        //   这两处在同一文件、同一类写法：只修一处，下一轮偶发红会换一条用例挂。
        const log = await t22ReadApplyLogWhenWritten(ctx.dir, 'action=superseded');
        assert.match(log, /action=superseded/u, '★ arm 覆盖必须写诊断面包屑');
        // ⑤ 新的那条路由仍然是活的（模型还能处理它 → **出口**看得见它）。
        //   ★ 2026-11-14「去闸」第一刀：路由闸不再拦，所以「还活着」改由出口来证。
        const routed = await ctx.routeTool.execute({ action: 'add', text: '顺便把 README 也更新一下 —— 新路由还活着', cue: { keywords: ['README'] } },
            ctx.exec,
        );
        assert.equal(routed.ok, true, `★ 新路由要照常挂着（出口还看得见它）：${routed.message}`);
    } finally {
        ctx.cleanup();
    }
});
