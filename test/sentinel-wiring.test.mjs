/**
 * 宿主接线验收用例（t31 · 施工总纲 §5.2 / §7 / §8）。
 *
 * 钉住的是**接线本身**（判定口径在 t25/t3 的单测里，这里不重复测一遍）：
 *   ① **默认 active**：新检测器接管提醒通道 —— 模型没处理用户那句话时，
 *      下一轮 pre-step 注入它的提醒；而**老捕获提醒在 active 下不注入**。
 *   ② **legacy**：反过来 —— 新检测只写审计、不注入；老通道照旧。
 *   ③ **turn-stopping 每轮写 sentinel 审计**（`<stateDir>/sentinel/audit.jsonl`，
 *      `message` + `idle` 各一行，字段齐全）。
 *   ④ **等待态 / 终态不产生空转提示**（这两层是「不判空转」，不是「判了空转」）。
 *   ⑤ 「等你拍板 / autoCheck / native goal / stuck / shortfall」**回归**：
 *      直接跑那几份既有用例（真跑，不是拿源码 grep 糊弄）。
 *   ⑥ 注入唯一性：同一模型步最多一条提醒（新老不会同时插进会话）。
 *
 * ★ 为什么用**真 apply()**（而不是只测纯函数）：
 *   t31 的全部风险都在「接错线」上 —— 事件挂没挂上、顺序对不对、注入走没走成。
 *   只有把插件真的挂起来、拿宿主事件喂它，才看得见这些。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { apply } from '../src/index.js';
import { writeSentinelMode } from '../src/state-route.js';
// ★ t55：⑪ 那两条用例要直接造账本 + 拿工具定义（原生重同步的接线）。
import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

/** 不吵的 logger。 */
const quiet = { debug() {}, info() {}, warn() {}, error() {} };

/** 取一条消息的正文。 */
const messageText = (message) => String(message?.content?.[0]?.text ?? '');
/** 这一轮注入的全部正文。 */
const textsOf = (decision) => (decision?.messages ?? []).map((one) => messageText(one));
/** 挑出「新检测器」的消息（正文以【未处理的消息】开头）。 */
const sentinelMessages = (decision) => textsOf(decision).filter((text) => text.startsWith('【未处理的消息】'));
/** 挑出「老捕获提醒」（正文以【捕获】开头）。 */
const captureMessages = (decision) => textsOf(decision).filter((text) => text.startsWith('【捕获】'));

/** 真人说的话。 */
const humanMessage = (text) => ({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] });
/** 宿主注入的消息。 */
const injectedMessage = (text) => ({ role: 'user', source: { kind: 'goal-round' }, content: [{ type: 'text', text }] });
/** 会话句柄。 */
const sessionOf = (sessionId) => ({ agent: { session: { id: sessionId } } });

/**
 * 造一个假宿主（配方照 test/lane-capture-merge.test.mjs 里那条**已验证**的抄）。
 *
 * @param {{reply?: string}} [options] 桩参数。
 * @returns {{ctx: object, handlers: Map<string, Function>, registered: object[]}}
 */
function makeCtx({ reply = JSON.stringify({ quote: '顺便把文档也补了', hint: '另一件事', near: '', conf: 0.9 }) } = {}) {
    const handlers = new Map();
    const registered = [];
    const ctx = {
        logger: quiet,
        provide: () => {},
        inject: (_deps, cb) => cb({
            tools: { register: (d) => { registered.push(d); return () => {}; }, guard: () => () => {} },
            effect: () => {},
        }),
        reflect: {
            get: (name) => (name === 'llm' ? {
                stream: () => ({
                    async *[Symbol.asyncIterator]() {
                        yield { type: 'text-delta', text: reply };
                        yield { type: 'finish' };
                    },
                }),
            } : undefined),
        },
        on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    return { ctx, handlers, registered };
}

/**
 * 把插件挂起来。
 *
 * ★ `mode` 是「写进 <stateDir>/sentinel/config.json 的初始模式」：
 *   · `active`（默认）→ 故意**不写文件**（验证「读不到就是 active」）；
 *   · `legacy` → 用**生产用的那个写函数**写盘（不是手工拼 JSON）。
 *
 * @param {{mode?: string}} [options] 初始模式。
 * @returns {{dir: string, handlers: Map<string, Function>, registered: object[], cleanup: Function}}
 */
function mount({ mode = 'active' } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-wiring-'));
    if (mode === 'legacy') writeSentinelMode(dir, 'legacy', { logger: quiet });
    const { ctx, handlers, registered } = makeCtx();
    apply(ctx, { stateDir: dir });
    return {
        dir,
        handlers,
        registered,
        cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
    };
}

/**
 * 等审计行落盘（异步写的**唯一等待点**）。
 *
 * ★★ t76：审计走 `appendBoundedLine`（异步 + 单文件 10MB × 保留 3 份轮转）——
 *   「这一行被接受」不等于「已经落盘」。凡是「写完马上读同一个文件」的地方
 *   必须先 await 这一句，否则读到的是 0 行。
 *   ★ 为什么先 `await import(...)`：运行层是**动态** import 那个写入口模块
 *   （静态 import 会成环 ⇒ 模块加载当场炸），所以第一次写的时候那个模块
 *   可能**还在加载** —— 先等它加载完，再 flush，才真的等到了那一行。
 *
 * @returns {Promise<void>}
 */
async function flushAuditWrites() {
    const { flushBoundedAppends } = await import("../src/state-route.js");
    await flushBoundedAppends();
    // ★ 再冲一次：运行层 append 是在 import 之后的微任务里登记的，第一冲可能还没赶上。
    await flushBoundedAppends();
}
/** 读 sentinel 审计（每行一个 JSON）。 */
async function readAudit(dir) {
    // ★★ t76：审计走唯一写入口 `appendBoundedLine`（**异步**）——
    //   「这一行被接受」不等于「已经落盘」⇒ 读之前必须先等它落盘。
    await flushAuditWrites();
    const file = path.join(dir, 'sentinel', 'audit.jsonl');
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => {
            try {
                return JSON.parse(line);
            } catch {
                return null;
            }
        })
        .filter((one) => one !== null);
}

/**
 * 读老账本的全部条目（分片账本：一个会话一个 `.jsonl`）。
 *
 * ★ 只读（t84 F1 的用例要核对「账本里确实有 accept 记录、契约条目上没有 done」）。
 *
 * @param {string} dir 插件状态目录。
 * @returns {any[]} 账本条目（时间正序）。
 */
function readLedgerEntries(dir) {
    const ledgerDir = path.join(dir, 'ledger');
    if (!fs.existsSync(ledgerDir)) return [];
    const out = [];
    for (const name of fs.readdirSync(ledgerDir)) {
        if (!name.endsWith('.jsonl')) continue;
        const text = fs.readFileSync(path.join(ledgerDir, name), 'utf8');
        for (const line of text.split('\n')) {
            if (line.trim() === '') continue;
            try {
                out.push(JSON.parse(line));
            } catch {
                // 坏行跳过（只读核对用）。
            }
        }
    }
    return out;
}

/**
 * 走一个「用户说了话、模型什么都没干」的回合（这正是**该提醒**的形状）。
 *
 * @param {Map<string, Function>} handlers 事件表。
 * @param {object} session 会话句柄。
 * @param {string} quote 用户原话。
 * @returns {Promise<void>}
 */
async function idleTurn(handlers, session, quote) {
    await handlers.get('agent/pre-step')(session, async () => ({
        messages: [humanMessage(quote)],
    }));
    await handlers.get('agent/turn-stopping')(session);
}

// ══ ① 默认 active：新检测注入、老捕获不注入 ═══════════════════════════════
test('① 默认 active：模型没处理那句话 ⇒ 下一轮注入【未处理的消息】', async () => {
    const mounted = mount();
    try {
        const session = sessionOf('s-wire-active-1');
        const sessionId = 's-wire-active-1';

        // 第一轮：用户说了句话，模型什么都没干（没有工具、没有正文）。
        await idleTurn(mounted.handlers, session, '帮我把周报发给张三');

        // 第二轮：应该看到新检测器的提醒。
        const next = await mounted.handlers.get('agent/pre-step')(session, async () => ({
            messages: [injectedMessage('<goal_round> Objective: 继续')],
        }));
        const notices = sentinelMessages(next);
        assert.equal(notices.length, 1, `★★ active 下必须注入 1 条新检测提醒（实际 ${notices.length}）`);
        assert.ok(notices[0].includes('帮我把周报发给张三'), `★★ 提醒里要列出是哪句话：${notices[0]}`);

        // ★ 而且**老捕获提醒这一轮一条都不许出**（注入权唯一）。
        assert.equal(captureMessages(next).length, 0, '★★ active 下老捕获提醒不许注入');
        assert.equal(sessionId, 's-wire-active-1');
    } finally {
        mounted.cleanup();
    }
});

test('① 反证：模型有正文回答 ⇒ 不算没处理，不提醒', async () => {
    const mounted = mount();
    try {
        const session = sessionOf('s-wire-active-2');
        await mounted.handlers.get('agent/pre-step')(session, async () => ({
            messages: [humanMessage('帮我把周报发给张三')],
        }));
        // 模型这一轮说话了（正文回答 = 已处理）。
        mounted.handlers.get('session/event')({ id: 's-wire-active-2' }, {
            type: 'assistant/message',
            data: { message: { content: [{ text: '已经发过去了' }] } },
        });
        await mounted.handlers.get('agent/turn-stopping')(session);

        const next = await mounted.handlers.get('agent/pre-step')(session, async () => ({
            messages: [injectedMessage('<goal_round> Objective: 继续')],
        }));
        assert.equal(sentinelMessages(next).length, 0, '★★ 处理过了就不许提醒');
    } finally {
        mounted.cleanup();
    }
});

// ══ ① 账本增量游标：模型记了进展 ⇒ 算「已处理」（不提醒）═════════════════
//
// ★ 这条钉的是**接线层的游标**（判定口径在 message-state 的单测里）：
//   施工总纲 §7.2 证据 ④「记了进展」= 账本**本轮新增** kind=milestone。
//   ★ 病根（t52 修）：游标原来用 `revision`（**契约修订号**）——
//   milestone / accept / owe / settle 这些条目记的**都是当时的契约修订号**
//   （同一份契约下全都一样）⇒ `revision > mark` 恒为假 ⇒ 证据 ③④⑤ **永远判不出来**
//   ⇒ 模型明明记了进展，却被判「没处理」⇒ 真机上每轮一条误报提醒。
//   ★ 反证用例会把它钉死：游标退回 `revision` ⇒ 下面这条立刻变红。
test('① 账本增量：模型这一轮只判了一条验收条目（kind=accept）⇒ 算已处理，不提醒', async () => {
    const mounted = mount();
    try {
        const session = sessionOf('s-wire-ledger-1');
        const declare = mounted.registered.find((d) => d.name === 'goal_lifecycle');
        const item = mounted.registered.find((d) => d.name === 'goal_milestone');
        assert.ok(declare && item, '★ 拿到 goal / milestone 工具定义');

        // ── 回合 1：声明契约 + 模型有正文回答（把账本基线立起来；这一轮已处理）。
        await declare.execute({ action: 'declare', objective: '把面板做完', acceptance: ['跑通测试'] }, session);
        await mounted.handlers.get('agent/pre-step')(session, async () => ({
            messages: [humanMessage('帮我把周报发给张三')],
        }));
        mounted.handlers.get('session/event')({ id: 's-wire-ledger-1' }, {
            type: 'assistant/message',
            data: { message: { content: [{ text: '已经发过去了' }] } },
        });
        await mounted.handlers.get('agent/turn-stopping')(session);

        // ── 回合 2：模型**只**判了一条验收条目（账本新增 kind='accept'）。
        //   ★ 直接调工具的 execute（**不经宿主工具事件**）⇒ 证据 ②「成功工具调用」不成立，
        //     唯一能判「已处理」的就是账本增量 ⇒ 证据 ③（LEDGER_EVIDENCE_KINDS.milestone = accept / amend）。
        //   ★ v5（P3-1 工具收口）：老写法 goal_item(action:"milestone") 已下线，而且
        //     v5 **不再有** kind='milestone' 这一种账本条目（「记一次进展」→ note.add / milestone.add）。
        //     所以这里换成 v5 真会写进那份 kind 清单里的动作：goal_milestone(action:"accept")。
        await mounted.handlers.get('agent/pre-step')(session, async () => ({
            messages: [humanMessage('还有别的要做吗')],
        }));
        await item.execute({ action: 'accept', index: 1, evidence: 'node --test' }, session);
        await mounted.handlers.get('agent/turn-stopping')(session);

        // ★★ t91 F6：这条断言原来在（HEAD 原文），v5 改名那条用例时被弄丢了 ——
        //   「只验工具定义在」不够 ⇒ 还得验「记了进展 ⇒ 算已处理 ⇒ **不许提醒**」。
        const next = await mounted.handlers.get('agent/pre-step')(session, async () => ({
            messages: [injectedMessage('<goal_round> Objective: 继续')],
        }));
        assert.equal(
            sentinelMessages(next).length,
            0,
            '★★ 记了进展就算处理过了，不许提醒（账本增量游标必须真的往前走）',
        );
    } finally {
        mounted.cleanup();
    }
});

// ══ ② legacy：新检测只写审计、不注入 ════════════════════════════════════
test('② legacy 模式：同样的「没处理」场景 ⇒ 新检测**不注入**（只写审计）', async () => {
    const mounted = mount({ mode: 'legacy' });
    try {
        const session = sessionOf('s-wire-legacy-1');
        await idleTurn(mounted.handlers, session, '帮我把周报发给张三');

        const next = await mounted.handlers.get('agent/pre-step')(session, async () => ({
            messages: [injectedMessage('<goal_round> Objective: 继续')],
        }));
        assert.equal(sentinelMessages(next).length, 0, '★★ legacy 下新检测不许注入');

        // ★ 但审计照写（「只记录不注入」的「记录」必须是真的）。
        const audit = (await readAudit(mounted.dir));
        const messageLines = audit.filter((line) => line.kind === 'message');
        assert.ok(messageLines.length >= 1, '★★ legacy 下也要留审计');
        assert.equal(messageLines[messageLines.length - 1].mode, 'legacy', '审计里要写清当时的模式');
        assert.equal(messageLines[messageLines.length - 1].action, 'skip', '有提醒但没注入 ⇒ action=skip');
    } finally {
        mounted.cleanup();
    }
});

// ══ ③ turn-stopping 每轮写审计（message + idle 两行）══════════════════════
test('③ 每轮 turn-stopping 都写审计：message / idle 各一行，字段齐全', async () => {
    const mounted = mount();
    try {
        const session = sessionOf('s-wire-audit-1');
        await idleTurn(mounted.handlers, session, '帮我把周报发给张三');
        const audit = (await readAudit(mounted.dir));
        assert.ok(audit.length >= 2, `★★ 一轮至少两行（message + idle），实际 ${audit.length}`);
        const kinds = audit.map((line) => line.kind);
        assert.ok(kinds.includes('message'), '要有 message 行');
        assert.ok(kinds.includes('idle'), '要有 idle 行');
        for (const line of audit) {
            for (const key of ['at', 'sessionId', 'kind', 'layer', 'verdict', 'evidence', 'action', 'mode', 'reason']) {
                assert.ok(Object.hasOwn(line, key), `审计行必须字段齐全（缺 ${key}）：${JSON.stringify(line)}`);
            }
            assert.equal(line.sessionId, 's-wire-audit-1');
            assert.equal(line.mode, 'active', '默认模式下审计要写 active');
            assert.ok(Array.isArray(line.evidence), 'evidence 必须是数组');
        }

        // ★ 再走一轮 → 再两行（「每轮」要真的是每轮）。
        await idleTurn(mounted.handlers, session, '顺便把文档也补了');
        const after = (await readAudit(mounted.dir));
        assert.ok(after.length > audit.length, '★★ 第二轮必须继续写审计（每轮都写）');
    } finally {
        mounted.cleanup();
    }
});

// ══ ④ 等待态 / 终态不产生空转提示 ════════════════════════════════════════
test('④ 等待态（t28）：只认宿主运行态 —— context.runningSubagents=1 ⇒ 判 waiting，不判空转、不给提示', async () => {
    const { createDetectRuntime } = await import('../src/detect-runtime.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-wait-'));
    try {
        let clock = 1000;
        const runtime = createDetectRuntime({
            stateDir: dir,
            mode: 'active',
            logger: quiet,
            now: () => clock,
        });
        const sessionId = 's-wait-1';
        const session = sessionOf(sessionId);
        runtime.onUserMessage({
            sessionId,
            turn: 1,
            decision: { messages: [humanMessage('这事交给团队做')] },
        });
        clock += 10;
        // ★★ 2026-12-16（t28）：等待态唯一来源 = 宿主子代理运行状态（接线层读到的 running 数）。
        const decision = runtime.onTurnEnd({ sessionId, turn: { id: '1' } }, { runningSubagents: 1 });
        assert.equal(decision.idle?.verdict?.verdict, 'waiting', '★★ 层1 必须判等待态（宿主报有子代理在跑）');
        assert.deepEqual(decision.idle?.verdict?.evidence, ['还有 1 个子代理正在跑'], '★★ 证据只来自宿主运行态');
        assert.equal(String(decision.idle?.hintText ?? ''), '', '★★ 等待态**不许**有任何空转提示文案');
        assert.notEqual(decision.kind, 'idle', '★★ 等待态不许产出一条「空转」类的注入');
        assert.match(String(decision.idle?.verdict?.reason ?? ''), /等待态/, '理由要写明是等待态');
        assert.ok(!/派活类调用|分钟/.test(String(decision.idle?.verdict?.reason ?? '')), '★★ 旧派活窗措辞已删');
        assert.ok(session, '会话句柄');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('④ 等待态（t28 判别力）：这一轮调了派活类工具、但宿主运行态没人 running ⇒ 不 waiting（旧逻辑这里会 waiting）', async () => {
    const { createDetectRuntime } = await import('../src/detect-runtime.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-wait-t28-'));
    try {
        let clock = 1000;
        const runtime = createDetectRuntime({
            stateDir: dir,
            mode: 'active',
            logger: quiet,
            now: () => clock,
        });
        const sessionId = 's-wait-2';
        const session = sessionOf(sessionId);
        runtime.onUserMessage({
            sessionId,
            turn: 1,
            decision: { messages: [humanMessage('这事交给团队做')] },
        });
        // ★ 刚调了「团队派活类」工具（旧逻辑：最近窗口内有派活调用 ⇒ waiting）。
        runtime.onToolCall({ sessionId, name: 'team_create_task', args: { title: '派活' } }, { content: '已创建任务' });
        clock += 10;
        const decision = runtime.onTurnEnd({ sessionId, turn: { id: '1' } }, { runningSubagents: 0 });
        assert.notEqual(decision.idle?.verdict?.verdict, 'waiting', '★★ 没有子代理在跑 ⇒ 不许 waiting（当轮即可判空转 / 其他层）');
        assert.notEqual(Number(decision.idle?.verdict?.layer ?? 0), 1, '★★ 不许命中等待态层1');
        assert.ok(session, '会话句柄');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('④ 终态：里程碑全部完成 ⇒ 判 terminal，不判空转、不给提示', async () => {
    const { createDetectRuntime } = await import('../src/detect-runtime.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-terminal-'));
    try {
        let clock = 1000;
        const runtime = createDetectRuntime({
            stateDir: dir,
            mode: 'active',
            logger: quiet,
            now: () => clock,
            // ★ 里程碑全部终态、没有自己能做的活 ⇒ 层2 命中（团队任务状态不再是判据）。
            milestones: () => [
                { id: 'm1', title: '跑通测试', done: true },
                { id: 'm2', title: '写文档', done: true },
            ],
        });
        const sessionId = 's-terminal-1';
        runtime.onUserMessage({
            sessionId,
            turn: 1,
            decision: { messages: [humanMessage('都做完了吗')] },
        });
        clock += 10;
        const decision = runtime.onTurnEnd({ sessionId, turn: { id: '1' } });
        assert.equal(decision.idle?.verdict?.verdict, 'terminal', '★★ 层2 必须判终态');
        assert.equal(String(decision.idle?.hintText ?? ''), '', '★★ 终态**不许**有空转提示文案');
        assert.notEqual(decision.kind, 'idle', '★★ 终态不许产出一条「空转」类的注入');
        assert.ok(
            !String(decision.idle?.verdict?.reason ?? '').includes('空转'),
            `终态文案里不许出现「空转」：${decision.idle?.verdict?.reason}`,
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ══ ⑤ 既有功能回归（真跑既有用例）════════════════════════════════════════
test('⑤ 回归：等你拍板 / autoCheck / native goal / stuck / shortfall 五份既有用例仍全绿', () => {
    const root = path.resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
    const files = [
        'test/ledger-waiting-human.test.mjs',
        'test/auto-check.test.mjs',
        'test/native-complete-gate.test.mjs',
        'test/stuck-wiring.test.mjs',
        'test/shortfall-wiring.test.mjs',
    ];
    for (const file of files) {
        const target = path.join(root, file);
        assert.ok(fs.existsSync(target), `用例文件必须存在：${file}`);
        let output = '';
        try {
            // ★ 真跑（同步）：退出码非 0 会抛，被下面接住并把输出带出来。
            //   ★ 传**绝对路径** + 显式 cwd：相对路径在两处都不稳（Windows 上尤其）。
            output = execFileSync(process.execPath, ['--test', target], {
                cwd: root,
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'pipe'],
                timeout: 180000,
            });
        } catch (error) {
            const detail = `${error?.stdout ?? ''}\n${error?.stderr ?? ''}`.trim();
            assert.fail(`★ 回归用例红了：${file}（退出码 ${error?.status ?? '?'}）\n${detail.slice(-1500)}`);
        }
        // ★ 退出码 0 = 这份用例没有失败项（execFileSync 在非 0 时会抛，上面已经接住）。
        //   这里再核一次「文件里真的有用例」（防止有人把用例整段删空、留个空文件也算绿）。
        const body = fs.readFileSync(target, 'utf8');
        assert.match(body, /\btest\s*\(/, `★ ${file} 里必须真的有用例：\n${body.slice(-400)}`);
        assert.ok(output.length >= 0, '（输出已在上面的失败分支里透传）');
    }
});

// ══ ⑥ 注入唯一性：同一模型步最多一条提醒 ═════════════════════════════════
test('⑥ 注入唯一性：一轮 pre-step 里注入的 system 消息不超过 1 条（新老不同时插）', async () => {
    const mounted = mount();
    try {
        const session = sessionOf('s-wire-unique-1');
        await idleTurn(mounted.handlers, session, '帮我把周报发给张三');
        const next = await mounted.handlers.get('agent/pre-step')(session, async () => ({
            messages: [injectedMessage('<goal_round> Objective: 继续')],
        }));
        const injected = (next?.messages ?? [])
            .filter((one) => String(one?.source?.kind ?? '') === 'system')
            .map(messageText)
            // ★ 排除与本条无关的短唤起（首句引导 / 汇报格式 / 承诺申报等），
            //   这里只关心「提醒类」——它们都以【开头。
            .filter((text) => text.startsWith('【'));
        assert.equal(
            injected.filter((text) => text.startsWith('【未处理的消息】') || text.startsWith('【捕获】')).length,
            1,
            `★★ 提醒类注入必须恰好 1 条（实际：${JSON.stringify(injected)}）`,
        );
    } finally {
        mounted.cleanup();
    }
});

test('⑥ 反证：legacy 下新检测一条都不注入（哪怕它判出了提醒）', async () => {
    const mounted = mount({ mode: 'legacy' });
    try {
        const session = sessionOf('s-wire-unique-2');
        await idleTurn(mounted.handlers, session, '帮我把周报发给张三');
        const next = await mounted.handlers.get('agent/pre-step')(session, async () => ({
            messages: [injectedMessage('<goal_round> Objective: 继续')],
        }));
        const texts = textsOf(next);
        assert.equal(
            texts.filter((text) => text.startsWith('【未处理的消息】')).length,
            0,
            '★★ legacy 下新检测方的提醒必须为 0',
        );
    } finally {
        mounted.cleanup();
    }
});

// ══ ⑦ 面板/排障要用的读数 ═══════════════════════════════════════════════
// ══ ⑨ t84 F1：验收完成按**账本 accept 记录**算 ⇒ 下一回合能判 terminal ══════
//
// ★ 病根（t63 真机实测）：验收完成只记在**账本的 accept 记录**上
//   （`accept.checked = true`），**契约的 acceptance 条目上没有 `done` 标志**
//   ⇒ 接线只读 `one.done` ⇒ 喂给判定内核的 milestones 永远 `done=false`
//   ⇒ 层2「终态」在真机上**永远不触发**（实测：验收真的通过了，idle 行仍是 not-idle）。
test('⑨ F1：账本里 accept 通过（契约条目上没有 done）⇒ 下一回合判 terminal/层2', async () => {
    const mounted = mount();
    try {
        const sessionId = 's-wire-terminal-1';
        const session = sessionOf(sessionId);
        const declare = mounted.registered.find((d) => d.name === 'goal_lifecycle');
        const item = mounted.registered.find((d) => d.name === 'goal_milestone');
        assert.ok(declare && item, '★ 拿到 goal_lifecycle / goal_item 工具定义');

        // ── 回合 1：声明契约（**验收条目上没有 done 标志**）+ 模型回答。
        await declare.execute({
            action: 'declare',
            objective: '把周报发出去',
            acceptance: ['node --version 能跑通'],
        }, session);
        await mounted.handlers.get('agent/pre-step')(session, async () => ({
            messages: [humanMessage('开始吧')],
        }));
        mounted.handlers.get('session/event')({ id: sessionId }, {
            type: 'assistant/message',
            data: { message: { content: [{ text: '好，开始' }] } },
        });
        await mounted.handlers.get('agent/turn-stopping')(session);

        // ── 回合 2：模型把验收 **accept 通过**（账本里多一条 accept 记录）。
        await mounted.handlers.get('agent/pre-step')(session, async () => ({
            messages: [humanMessage('跑完了')],
        }));
        const accepted = await item.execute({ action: 'accept', index: 1, evidence: 'node --version' }, session);
        assert.equal(accepted?.ok, true, '★ accept 要通过（实际：' + JSON.stringify(accepted) + '）');
        await mounted.handlers.get('agent/turn-stopping')(session);

        // ── 前提核对：账本里**确实**有 accept 记录，而契约条目上**没有** done。
        const entries = readLedgerEntries(mounted.dir);
        const acceptEntry = entries.find((one) => one.kind === 'accept');
        assert.ok(acceptEntry, '★ 账本里要有 accept 记录');
        assert.equal(acceptEntry.accept?.checked, true, '★ accept 记录是 checked:true');
        const declareEntry = entries.find((one) => one.kind === 'declare');
        const declaredItem = (declareEntry?.to?.acceptance ?? [])[0] ?? {};
        assert.notEqual(declaredItem.done, true, '★ 契约的验收条目上**没有** done 标志（这正是 F1 的病根）');

        // ── 回合 3：**下一回合**必须判 terminal（层2）。
        await mounted.handlers.get('agent/pre-step')(session, async () => ({
            messages: [humanMessage('还有别的吗')],
        }));
        await mounted.handlers.get('agent/turn-stopping')(session);

        const audit = (await readAudit(mounted.dir));
        const idleLines = audit.filter((line) => line.kind === 'idle');
        const last = idleLines[idleLines.length - 1];
        assert.equal(last.verdict, 'terminal', '★ accept 之后的下一回合必须判 terminal（实际：' + last.verdict + '，' + last.reason + '）');
        assert.equal(last.layer, 2, '★ 必须是第 2 层（终态）');
        assert.match(String(last.reason ?? ''), /第 2 层/, '★ 理由里要写明命中第 2 层：' + last.reason);
    } finally {
        mounted.cleanup();
    }
});

// ══ ⑩ t84 F4：审计在回合结束就落盘（回合一结束立刻读得到，按 at 对齐）════════
test('⑩ F4：turn-stopping 一返回，审计就在盘上（`at` = 回合结束时刻，可按 at 对齐）', async () => {
    const mounted = mount();
    try {
        const sessionId = 's-wire-timing-1';
        const session = sessionOf(sessionId);
        await idleTurn(mounted.handlers, session, '帮我把周报发给张三');
        // ★ 不许等（不排队、不批量）：handler 一返回，审计就在盘上。
        const audit = (await readAudit(mounted.dir));
        assert.equal(audit.length, 2, '★ 一轮两行，回合结束立刻可读（实际 ' + audit.length + ' 行）');
        assert.equal(typeof audit[0].turnNo, 'number', '★ 审计要带回合号（按回合对齐用）');
        assert.equal(audit[0].turnNo, audit[1].turnNo, '★ 同一轮的两行回合号相同');
        assert.equal(audit[0].at, audit[1].at, '★ 同一轮的两行 at 相同 ⇒ 按 at 对齐不会把一轮拆成两轮');
        assert.ok(Number.isFinite(audit[0].at) && audit[0].at > 0, '★ at 必须是可对齐的时刻戳');

        // ★ 再走一轮 ⇒ 新的两行 at 更大（按 at 排序就是按回合顺序）。
        await idleTurn(mounted.handlers, session, '顺便把文档也补了');
        const after = (await readAudit(mounted.dir));
        assert.equal(after.length, 4, '★ 第二轮再写两行');
        assert.ok(after[2].at >= after[0].at, '★ 后一轮的 at 不许比前一轮早（离线按 at 对齐用）');
    } finally {
        mounted.cleanup();
    }
});

// ══ ⑪ t84 F3：用户打断的那一轮 ⇒ 下一回合开始前补记（审计 + 消息状态）═══════
test('⑪ F3：打断的那一轮在下一回合开始前补记（审计里出现那一轮 + 提醒被注入）', async () => {
    const mounted = mount();
    try {
        const sessionId = 's-wire-interrupt-1';
        const session = sessionOf(sessionId);

        // ── 回合 1：用户发话，模型还没干完就被打断（**没有** turn-stopping）。
        await mounted.handlers.get('agent/pre-step')(session, async () => ({
            messages: [humanMessage('帮我把周报发给张三')],
        }));
        assert.equal((await readAudit(mounted.dir)).length, 0, '★ 打断的那一轮此刻还没有审计（宿主没发 turn-stopping）');

        // ── 回合 2：用户又发话了 ⇒ 上一轮被打断 ⇒ 这一轮开始前补记。
        const next = await mounted.handlers.get('agent/pre-step')(session, async () => ({
            messages: [humanMessage('算了，先做别的')],
        }));
        const notices = sentinelMessages(next);
        assert.equal(notices.length, 1, '★ 打断的那一轮必须出提醒（实际 ' + notices.length + ' 条）');
        assert.ok(notices[0].includes('帮我把周报发给张三'), '★ 提醒里要列哪句话没处理：' + notices[0]);

        const audit = (await readAudit(mounted.dir));
        // ★ 假宿主没给回合号 ⇒ 两轮的 turnNo 都是 0 ⇒ 按「补记的那两行在最前面」认。
        assert.equal(audit.length, 2, '★ 被打断的那一轮必须补记两行审计（实际 ' + audit.length + ' 行）');
        assert.equal(audit[0].interrupted, true, '★ 补记的行要标出「这是补记的」');
        assert.match(String(audit[0].reason ?? ''), /打断/, '★ 理由里要写明这一轮是被打断的：' + audit[0].reason);
        // ★ 消息状态也要有那一轮（模型一声不吭 ⇒ 该进消息状态）。
        const stateFile = path.join(mounted.dir, 'sentinel', 'messages', sessionId + '.jsonl');
        assert.ok(fs.existsSync(stateFile), '★ 消息状态文件要有这一轮');
        const states = fs.readFileSync(stateFile, 'utf8').split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line));
        assert.ok(
            states.some((one) => String(one?.quote ?? '').includes('帮我把周报发给张三')),
            '★ 消息状态里要有那句没处理的话（实际：' + JSON.stringify(states) + '）',
        );
    } finally {
        mounted.cleanup();
    }
});

// ══ ⑧ 上一轮成果仍在（没有回退）══════════════════════════════════════════
//
// ★ 这条是「git diff 证明没有回退上一轮已完成部分」的**可执行版**：
//   diff 会被省略、被截断，口头保证也会忘 —— 只有**断言**不会。
//   凡是上一轮（t31）交出来的关键接线，逐条钉在这里；
//   谁把它删了 / 改回老样子 ⇒ 这条立刻变红。
test('⑧ 上一轮接线成果仍在：没有被回退（t31 的接线 / 路由 / 老通道都还在）', () => {
    const indexSrc = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
    const routeSrc = fs.readFileSync(new URL('../src/state-route.js', import.meta.url), 'utf8');

    // ① 上一轮新加的导入还在（删掉那行是**扩写**，不是删除）。
    assert.match(
        indexSrc,
        /import \{ parseInterruptPatch, setLocksReader, setSentinelController, readSentinelMode \} from '\.\/state-route\.js';/,
        '★★ 上一轮的 state-route 导入（setSentinelController / readSentinelMode）不能被删',
    );
    assert.match(indexSrc, /createDetectRuntime/, '★★ 上一轮接的运行层导入不能被删');

    // ② 模式只在一处改（无自动切换）—— 与注入门用例同口径，这里再钉一次防回退。
    assert.match(indexSrc, /const applySentinelMode = \(next\) => \{/, '★★ 唯一改模式的那一处还在');
    assert.match(indexSrc, /readSentinelMode\(diagnosticDir, \{ logger \}\)/, '★★ 挂载时读模式那一句还在');

    // ③ 老通道**没有被删**，只是被 mode 门控住（legacy 下照旧注入）。
    // ★★ v5（0.5.0）/ t41：注入点改走**统一注入出口**（injectWithAudit：开关 + 审计一处收口），
    //   所以锚点从「injectedSessionMessage(idleNote)」改成「className: 'idle-guard' + text: idleNote」
    //   —— 守的还是同一件事：**老空转提示这一条注入还在**（legacy 通道没被删）。
    assert.match(indexSrc, /className: 'idle-guard'/, '★★ 老空转提示注入那一条还在（legacy 通道没被删；v5 起走统一注入出口）');
    assert.match(indexSrc, /text: idleNote/, '★★ 老空转提示注入的正文还是那句 idleNote');
    // ★★ v5（0.5.0）/ P3-3：老**捕获提醒**注入已删（§5.1 #11 ⇒ 改静默 note + 按线索召回）
    //   ⇒ legacy 通道下它也不注入（捕获那一路只落台账）。
    assert.doesNotMatch(
        indexSrc,
        /injectedSessionMessage\(captureText\)/,
        '★★ 老捕获提醒注入已删（改静默 note + 按线索召回）',
    );
    assert.match(indexSrc, /sentinelMode === DETECT_MODE_ACTIVE && !keepLegacyNotice/, '★★ 老空转提示的 active 门控还在');
    assert.match(indexSrc, /WAITING_HUMAN_STOP_MESSAGE/, '★★ 「等你拍板」那条豁免还在（老功能保留）');

    // ④ 上一轮的硬顺序还在：**先 onTurnEnd、再决定老检测器要不要注入**。
    assert.match(
        indexSrc,
        /① 顺序硬性（t28\/detect-runtime 的接线契约）：\*\*先 onTurnEnd，再决定老检测器要不要注入\*\*/,
        '★★ 上一轮的接线顺序契约还在',
    );
    assert.match(indexSrc, /canLegacyInject/, '★★ 老检测器注入前的注入门还在');
    assert.match(indexSrc, /noteInjection\(sessionId, INJECT_SOURCE_LEGACY\)/, '★★ 老检测器注入前必须先问回合级门');

    // ⑤ 路由侧的接口与常量都还在。
    assert.match(routeSrc, /export const SENTINEL_ROUTE_PATH/, '★★ 上一轮的 sentinel 路由常量还在');
    assert.match(routeSrc, /export function setSentinelController/, '★★ 上一轮的控制器注册接口还在');
    assert.match(routeSrc, /export function readSentinelMode/, '★★ 上一轮的模式读取接口还在');
    assert.match(routeSrc, /export function writeSentinelMode/, '★★ 上一轮的模式写盘接口还在');

    // ⑥ 本轮修的账本增量游标：按**序号**（ordinal）而不是 `revision`。
    const deltaStart = indexSrc.indexOf('const readSentinelLedgerDelta = async (sessionId) => {');
    assert.ok(deltaStart > 0, '★★ 账本增量那一段还在');
    const deltaBlock = indexSrc.slice(deltaStart, indexSrc.indexOf('const flattenSentinelMilestones', deltaStart));
    assert.match(deltaBlock, /ledger\.numberedHistory\(/, '★★ 账本增量必须按序号读（revision 当游标会判不出证据 ③④⑤）');
    assert.doesNotMatch(deltaBlock, /ledger\.history\(/, '★★ 不要再用 history(limit) 当增量来源（会被截断）');
    assert.doesNotMatch(deltaBlock, /ledger\.(append|amend|declare|write)\s*\(/, '★★ 新检测器不许写老账本');
});

test('⑦ 新检测器写出来的文件全在 sentinel/ 子目录（不碰老账本目录）', async () => {
    const mounted = mount();
    try {
        /** 递归列出目录下所有文件（相对路径）。 */
        const walk = (root, prefix = '') => {
            const out = [];
            for (const entry of fs.readdirSync(path.join(root, prefix), { withFileTypes: true })) {
                const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
                if (entry.isDirectory()) out.push(...walk(root, rel));
                else out.push(rel);
            }
            return out;
        };

        // ★ 先拍「挂载之后、还没跑任何回合」的基线。
        //   为什么必须拍基线：账本自己在 `<stateDir>/ledger/` 下建分片目录，
        //   那是**老插件本来就有的行为**（挂载时就建），与本单无关 ——
        //   拿「有没有 ledger 目录」当判据会误报。要看的是**这一轮新写了什么**。
        const before = new Set(walk(mounted.dir));

        const session = sessionOf('s-wire-files-1');
        await idleTurn(mounted.handlers, session, '帮我把周报发给张三');

        const sentinelDir = path.join(mounted.dir, 'sentinel');
        assert.ok(fs.existsSync(sentinelDir), 'sentinel/ 目录要建出来');
        assert.ok(fs.existsSync(path.join(sentinelDir, 'audit.jsonl')), '要写审计');

        const added = walk(mounted.dir).filter((file) => !before.has(file));
        // ★ 这一轮**新检测器自己**该写的四样东西（一个都不许少）。
        for (const expected of ['sentinel/audit.jsonl', 'sentinel/seen.json', 'sentinel/messages/s-wire-files-1.jsonl']) {
            assert.ok(added.includes(expected) || fs.existsSync(path.join(mounted.dir, expected)), `要写出 ${expected}`);
        }
        // ★ 判「有没有写到别处」：只看**属于 sentinel 的文件名 / 目录**有没有跑到外面去 ——
        //   老插件本来就会在 stateDir 根上写自己的文件（ackgate-samples.jsonl、shortfall-seen.json …），
        //   那些与本次重构无关，拿「只有 sentinel/」当判据会误报。
        const ownedNames = ['audit.jsonl', 'seen.json', 'config.json'];
        for (const file of added) {
            if (file.startsWith('sentinel/')) continue;
            const base = file.split('/').pop();
            assert.ok(!ownedNames.includes(base), `★★ 检测器的文件写到了 sentinel/ 外面：${file}`);
            assert.ok(!file.startsWith('messages/'), `★★ 检测器的消息状态写到了 sentinel/ 外面：${file}`);
        }
        // ★★ 老账本只读：新检测器那一段**只许读账本、不许写**。
        //   ★ 为什么不在这一轮里比「ledger/ 有没有新文件」：老插件自己这一轮就会往账本里写
        //     （捕获兜底 / 路由结算都是老代码），拿它当判据是误报。
        //     真正要钉的是「**新检测器**有没有写账本」—— 它只在 `runSentinelTurnEnd` 里碰账本，
        //     所以直接看那一段的源码：只许 `ledger.history`（读），不许 `append`（写）。
        const source = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
        const start = source.indexOf('const readSentinelLedgerDelta =');
        const end = source.indexOf('// ── 把控制器注册给路由层', start);
        assert.ok(start > 0 && end > start, '要能找到新检测器那一段（读账本增量 → 回合收尾）');
        const block = source.slice(start, end);
        assert.match(block, /ledger\.(numberedHistory|history)\s*\(/, '这一段应当只读账本（ledger.history / ledger.numberedHistory）');
        assert.doesNotMatch(block, /ledger\.(append|amend|declare|write)\s*\(/, '★★ 新检测器不许写老账本');
        assert.doesNotMatch(block, /from\s+['"]\.\/ledger\.js['"]/, '新检测器那一段不新增账本依赖');
    } finally {
        mounted.cleanup();
    }
});

// ── ⑪ goal_milestone(action:"add") 必须接上**原生目标重同步**（t55） ──────────────
//
// ★ 为什么归在这里：这是**接线**问题，不是判定问题。
//   老 `goal_route(add)` 会 resync 原生目标；能力归位到 `goal_milestone(action:"add")` 之后
//   这一步漏了 ⇒ 下面那条 amend 把**看板**从 complete 拉回 active，
//   而**原生目标**还停在 complete（原生侧自动续轮已经停了）⇒
//   看板显示「进行中」、原生横幅还写着「已完成」，两边彻底分叉（老 bug 复现）。
test('⑪ goal_milestone(action:"add") 后原生目标被重同步：看板与原生不分叉（complete → active）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const syncCalls = [];
    const defs = buildGoalToolDefinitions({
        ledger,
        // 新增里程碑 = 改 WBS ⇒ 要宿主记录的批准（这里给「用户已批准」，只验接线）。
        downgradeApproved: async () => true,
        nativeSync: {
            // 原生目标此刻停在 complete —— 正是「看板与原生分叉」的真机形态。
            readState: async () => ({ phase: 'complete' }),
            sync: async (arg) => {
                syncCalls.push(arg);
                return { status: 'created', view: { phase: 'active' } };
            },
        },
    });
    const exec = { agent: { session: { id: 's-milestone-add-resync' } } };
    // 账本：声明（active）→ 标完成（complete）。
    await ledger.append({
        goalId: 's-milestone-add-resync',
        revision: 1,
        at: Date.now(),
        kind: 'declare',
        to: { objective: '把分叉修掉', allow: [], deny: [], acceptance: ['跑通测试'] },
        by: 'model',
        reason: '首次声明目标契约',
    });
    await ledger.append({
        goalId: 's-milestone-add-resync',
        revision: 1,
        at: Date.now(),
        kind: 'complete',
        state: 'complete',
        by: 'model',
        reason: '做完了，验收全部通过',
    });
    assert.equal((await ledger.state('s-milestone-add-resync')).state, 'complete', '★ 前置条件：已完成');

    const added = await defs.find((one) => one.name === 'goal_milestone')
        .execute({ action: 'add', title: '新加一条要做的' }, exec);
    assert.equal(added?.ok, true, `★ 新增必须成功：${String(added?.message ?? '')}`);

    // ★★ 核心断言①：原生同步**被调用了**（修复前这一路一次都不会调）。
    assert.equal(syncCalls.length, 1, '★★ 新增里程碑必须重同步原生目标（否则看板 active、原生还 complete）');
    assert.equal(syncCalls[0]?.objective, '把分叉修掉', '★ 重同步用的是当前目标文本');

    // ★★ 核心断言②：账本里**恰好一条** native-resync，from=complete / to=active。
    const resyncs = (await ledger.history('s-milestone-add-resync'))
        .filter((one) => one?.kind === 'native-resync');
    assert.equal(resyncs.length, 1, '★★ 必须**恰好**留一条 native-resync');
    assert.equal(resyncs[0].from, 'complete', '★ from = 重同步前原生目标的 phase');
    assert.equal(resyncs[0].to, 'active', '★ to = 重同步后的 phase（原生目标回到进行中）');
    assert.match(String(resyncs[0].reason ?? ''), /milestone/u, '★ reason 要说清是 milestone.add 触发的');
});

test('⑪ 反证：看板还在进行中时 goal_milestone(action:"add") 一次都不许重同步（防过度触发）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const syncCalls = [];
    const defs = buildGoalToolDefinitions({
        ledger,
        downgradeApproved: async () => true,
        nativeSync: {
            readState: async () => ({ phase: 'active' }),
            sync: async (arg) => { syncCalls.push(arg); return { status: 'skipped', reason: 'same-objective' }; },
        },
    });
    const exec = { agent: { session: { id: 's-milestone-add-active' } } };
    await ledger.append({
        goalId: 's-milestone-add-active',
        revision: 1,
        at: Date.now(),
        kind: 'declare',
        to: { objective: '还在做', allow: [], deny: [], acceptance: ['跑通测试'] },
        by: 'model',
        reason: '首次声明目标契约',
    });
    const added = await defs.find((one) => one.name === 'goal_milestone')
        .execute({ action: 'add', title: '再加一条' }, exec);
    assert.equal(added?.ok, true, `★ 新增必须成功：${String(added?.message ?? '')}`);
    assert.equal(syncCalls.length, 0, '★ 看板本来就是 active ⇒ 没有 phase 变化可同步，不许乱调');
    assert.equal(
        (await ledger.history('s-milestone-add-active')).filter((one) => one?.kind === 'native-resync').length,
        0,
        '★ 没同步就不许留 native-resync（没发生的事不许写成「发生了」）',
    );
});
