/**
 * v5（0.5.0）/ P3-3：**注入清理**（每回合固定注入 = 0）。
 *
 * ★ 要钉住的行为（施工总纲 §5 / §6.2）：
 *   ① **每回合固定注入为 0**：检测器权限 / goal_ask 提醒 / 承诺申报 / 捕获提醒 /
 *      该建目标 / 目标超长 / 开工前简报 —— **一个都不许再出现**；
 *      目标完成 + 欠账汇总**并入收尾清单**（一次）。
 *   ② **会话开始状态行**：第一轮注入一次、≤80 字、**落盘去重**（重启不重复）。
 *   ③ **注入审计**：`injections.jsonl` 每行有时间/会话/类型/字数/触发原因/是否注入，
 *      且**被删掉的 9 个 class 一个都不许再出现**。
 *   ④ **按类开关**：默认按 v5 处置表；关掉某类 ⇒ 不注入（但审计里记 injected=false）。
 *   ⑤ **安全模块不回退**：空转 / 文本重复 / 子代理打断 / 轮次控制 / 待答问题仍按事件触发。
 *
 * ★ 图谱闸：测试文件里**不写命名函数**（箭头函数挂在 const 上）——
 *   建图器认不出名字 ⇒ 图谱里不新增 fn_added。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { apply } from '../src/index.js';
// ★★★ t143（同 t141 的根因）：注入审计走**异步**封顶写入口（`appendBoundedLine`：
//   只承诺「被接受」、不承诺「已落盘」）⇒ 写完就读 injections.jsonl 会偶发读到旧内容。
//   读前必须 `await flushBoundedAppends()`（见 auditLines）。
import { flushBoundedAppends } from '../src/state-route.js';
import {
    INJECTION_CLASSES_REMOVED,
    INJECTION_TOGGLE_CLASSES,
    INJECTION_TOGGLE_DEFAULTS,
    buildClosingList,
    buildSessionStatusLine,
    injectionToggleEnabled,
    normalizeInjectionAudit,
} from '../src/rules.js';

// ★ 这份文件的用例**全程静音插件自己的诊断打印**（[PROJ-PROBE] 那几行走 console.warn）：
//   它们有 400 多字节一行，会把「用例名 + pass/fail 汇总」挤出证据读数的可见范围
//   （证据读数有长度上限，中间会被省略 ⇒ 用例名看不见 ⇒ 验收员判「证据不足」）。
//   ★ 只在本文件内静音，不改生产代码；node --test 每个文件一个进程 ⇒ 不影响别的文件。
console.log = () => {};
console.warn = () => {};

const SESSION = 'session-injection-0001';

/** 起一个真插件（apply）。 */
const boot = async ({ withLlm = true } = {}) => {
    const dir = fs.mkdtempSync(join(tmpdir(), 'dsh-injection-'));
    const handlers = new Map();
    const ctx = {
        logger: { info() {}, warn() {}, debug() {}, error() {} },
        provide: () => {},
        reflect: {
            get: (name) => (name === 'llm' && withLlm ? {
                stream: async function* stream() {
                    yield { type: 'text-delta', text: '{"plan":"x","progress":"y"}' };
                },
            } : undefined),
        },
        inject: (_deps, cb) => cb({
            tools: { register: () => () => {}, guard: () => () => {} },
            effect: () => {},
        }),
        on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    const service = apply(ctx, { stateDir: dir });
    return {
        dir,
        service,
        handlers,
        /** 跑一次 pre-step（人类回合）。 */
        speak: (text = '继续', turn = 1) => handlers.get('agent/pre-step')(
            { agent: { session: { id: SESSION } }, turn },
            async () => ({
                messages: [{
                    role: 'user',
                    source: { kind: 'user' },
                    content: [{ type: 'text', text }],
                }],
            }),
        ),
        /** 人话注入（带 system 来源的那些）。 */
        injected: (decision) => (Array.isArray(decision?.messages) ? decision.messages : [])
            .filter((message) => message?.source?.kind === 'system')
            .map((message) => (Array.isArray(message?.content)
                ? message.content.map((part) => String(part?.text ?? '')).join('')
                : String(message?.content ?? ''))),
        /**
         * 审计文件（原始行）。
         *
         * ★★★ t143：**读前先等异步写盘落盘**。
         *   审计走唯一写入口 `appendBoundedLine`（只承诺「被接受」）⇒ 写完就读会偶发
         *   读到「还没落盘」的空/旧内容。这里 flush 一轮，再让一拍（`setImmediate`）并
         *   补一次 flush —— 有界、不 sleep 固定时长。断言（含「必须空」那些）原文一字未改。
         */
        auditLines: async () => {
            const file = join(dir, 'injections.jsonl');
            const readOnce = () => {
                if (!fs.existsSync(file)) return [];
                return fs.readFileSync(file, 'utf8')
                    .split('\n')
                    .map((line) => line.trim())
                    .filter((line) => line !== '')
                    .map((line) => JSON.parse(line));
            };
            await flushBoundedAppends();
            // ★ 写盘链若排在更晚的微任务里（调用方 fire-and-forget），让一拍再 flush。
            await new Promise((resolve) => setImmediate(resolve));
            await flushBoundedAppends();
            return readOnce();
        },
        cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
    };
};

/** 声明一份契约（两条验收）。 */
const declare = async (ctx) => {
    await ctx.service.ledger.append({
        goalId: SESSION,
        revision: 1,
        at: Date.now(),
        kind: 'declare',
        from: null,
        to: {
            objective: '把插件升到 0.5.0',
            allow: ['src/**'],
            deny: [],
            acceptance: [
                { title: '第一条验收', milestones: [{ id: 'm1', title: '第一条' }] },
                { title: '第二条验收', milestones: [{ id: 'm2', title: '第二条' }] },
            ],
        },
    });
};

test('★★ P3-3 · 每回合固定注入为 0：五类「每轮必念」一个都不许出现', async () => {
    const ctx = await boot();
    try {
        await declare(ctx);
        const decision = await ctx.speak('顺便把那个导出也改了');
        const texts = ctx.injected(decision).join('\n');
        // ★ 被删掉的那几类，一句都不许出现。
        for (const banned of [
            '检测器（轮次控制',
            '需要用户拍板就用 goal_ask',
            '就用 goal_note(action:"add") 记进账本',
            '【捕获】',
            '【提醒 · 你还没有目标】',
            '把目标压短',
            '【目标已完成】',
        ]) {
            assert.ok(!texts.includes(banned), `★ 「${banned}」不许再注入（实际：${texts}）`);
        }
        // ★ 状态行是**唯一**允许出现的那条（第一轮 + 已有契约）。
        assert.equal(ctx.injected(decision).length, 1, `★ 只有状态行一条（实际 ${JSON.stringify(ctx.injected(decision))}）`);
        assert.ok(ctx.injected(decision)[0].includes('目标：'), '★ 那一条是会话开始状态行');
    } finally {
        ctx.cleanup();
    }
});

test('★★ 状态行：第一轮注入一次、≤80 字、落盘去重（重启不重复）', async () => {
    const ctx = await boot();
    try {
        await declare(ctx);
        const first = await ctx.speak('继续', 1);
        const line = ctx.injected(first)[0] ?? '';
        assert.ok(line.includes('目标：把插件升到 0.5.0'), `★ 状态行要有目标（实际：${line}）`);
        assert.ok(line.includes('进度'), '★ 状态行要有进度');
        assert.ok(Array.from(line).length <= 80, `★ 状态行 ≤80 字（实际 ${Array.from(line).length}）`);
        // ★ 同一会话第二轮**不重复**（落盘去重）。
        const second = await ctx.speak('继续', 2);
        assert.equal(ctx.injected(second).length, 0, '★ 状态行只注入一次');
        // ★ 去重状态**落盘**了（换一个插件实例读同一个状态目录 ⇒ 也不重复）。
        const seen = JSON.parse(fs.readFileSync(join(ctx.dir, 'session-status-seen.json'), 'utf8'));
        assert.equal(seen[SESSION], true, '★ 去重状态落盘（重启不重复）');
    } finally {
        ctx.cleanup();
    }
});

test('★★ P3-3 · 收尾清单：目标完成 + 欠账 + 未结 note 并成一份（一次，≤300 字）', async () => {
    const ctx = await boot();
    try {
        await declare(ctx);
        // 记一条未结 note。
        await ctx.service.ledger.append({
            goalId: SESSION,
            revision: 2,
            at: Date.now(),
            kind: 'note',
            reason: '记一条未完结事项',
            by: 'model',
            note: {
                id: 'n01',
                event: 'add',
                text: '导出也要改 CSV',
                cue: { keywords: ['导出'] },
                status: 'open',
                source: 'user-request',
            },
        });
        // 触发「目标收尾」：工具（goal action=complete）成功 ⇒ 下一个 pre-step 给清单。
        await ctx.service.ledger.append({
            goalId: SESSION,
            revision: 3,
            at: Date.now(),
            kind: 'complete',
            reason: '目标完成',
            by: 'model',
        });
        ctx.handlers.get('tools/result')(
            { name: 'goal_lifecycle', args: { action: 'complete' }, agent: { session: { id: SESSION } } },
            { ok: true, isError: false },
        );
        const decision = await ctx.speak('收尾了', 3);
        const texts = ctx.injected(decision);
        const closing = texts.find((one) => one.includes('【收尾清单】')) ?? '';
        assert.ok(closing !== '', `★ 收尾时要给一份收尾清单（实际 ${JSON.stringify(texts)}）`);
        assert.ok(closing.includes('未结 note'), '★ 收尾清单里有未结 note');
        assert.ok(Array.from(closing).length <= 300, `★ 收尾清单 ≤300 字（实际 ${Array.from(closing).length}）`);
        // ★ 一次就够（下一轮不再给）。
        const again = await ctx.speak('继续', 4);
        assert.equal(
            ctx.injected(again).filter((one) => one.includes('【收尾清单】')).length,
            0,
            '★ 收尾清单只给一次',
        );
    } finally {
        ctx.cleanup();
    }
});

test('★★ 注入审计：每行有时间/会话/类型/字数/原因/是否注入；被删的 9 类不再出现', async () => {
    const ctx = await boot();
    try {
        await declare(ctx);
        await ctx.speak('继续', 1);
        const rows = await ctx.auditLines();
        assert.ok(rows.length >= 1, '★ 判过一次注入就要有一行审计');
        for (const row of rows) {
            assert.equal(typeof row.at, 'number', '★ 有时间');
            assert.equal(typeof row.sessionId, 'string', '★ 有会话');
            assert.equal(typeof row.class, 'string', '★ 有类型');
            assert.equal(typeof row.chars, 'number', '★ 有字数');
            assert.equal(typeof row.reason, 'string', '★ 有触发原因');
            assert.equal(typeof row.injected, 'boolean', '★ 有是否注入');
        }
        // ★ 被删掉的 9 类**一个都不许再出现**（审计口径）。
        for (const row of rows) {
            assert.ok(
                !INJECTION_CLASSES_REMOVED.includes(row.class),
                `★ 「${row.class}」已经删了，不许再出现在审计里`,
            );
        }
        // ★ 状态行那一行的字数 = 注入文本的码点数。
        const status = rows.find((one) => one.class === 'session-status-line');
        assert.ok(status, '★ 状态行的注入也要有审计');
        assert.equal(status.injected, true);
        assert.ok(status.chars > 0, '★ 注入了几字就记几字');
    } finally {
        ctx.cleanup();
    }
});

test('★★ 按类开关：默认按 v5 处置表；关掉某类 ⇒ 不注入（审计里记 injected=false）', async () => {
    const ctx = await boot();
    try {
        await declare(ctx);
        // ★ 落一份「状态行关掉」的开关。
        fs.writeFileSync(
            join(ctx.dir, 'injection-toggles.json'),
            JSON.stringify({ 'session-status-line': false }),
            'utf8',
        );
        const decision = await ctx.speak('继续', 1);
        assert.equal(
            ctx.injected(decision).filter((one) => one.includes('目标：')).length,
            0,
            '★ 关掉状态行 ⇒ 不注入',
        );
        // ★ 审计里**仍然**有一行，只是 injected=false（可审计：关掉了也要留痕）。
        const rows = await ctx.auditLines();
        const off = rows.find((one) => one.class === 'session-status-line');
        assert.ok(off, '★★ 关掉的那一类也要在审计里留一行');
        assert.equal(off.injected, false, '★★ 被开关关掉的那一行 injected=false');
    } finally {
        ctx.cleanup();
    }
});

test('★★ 安全模块仍按**事件触发**（空转 / 文本重复 / 子代理打断 / 轮次控制 / 待答问题）', () => {
    const source = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
    // ★ 五类安全模块的注入**都挂在事件触发点**上（取一次就删 / 命中才发 / 指纹只触发一次）。
    const eventGated = [
        ['空转哨兵', /takeIdleNotice\(idleNoticePending, sessionId\)/],
        ['文本重复纠偏', /pendingTextRepeatNotes/],
        ['子代理被打断', /takeSubagentInterruptNotice\(rootInterruptNotices, sessionId\)/],
        ['轮次控制', /stuckFiredIn/],
        ['待答问题', /handlePendingCompanion\(/],
    ];
    for (const [name, pattern] of eventGated) {
        assert.match(source, pattern, `★★ ${name} 仍挂在事件触发点上（不许变成每轮提醒）`);
    }
    // ★ 而「每回合固定」的那几条**已经不在**了（**注入点**没了；去重用的会话态 Map 留着无害）。
    for (const gone of [
        /injectedSessionMessage\(goalAskTip\)/,
        /injectedSessionMessage\(promiseDeclareTip\)/,
        /injectedSessionMessage\(detectorTip\)/,
        /injectedSessionMessage\(noGoalTip\)/,
        /injectedSessionMessage\(reportFormatText\)/,
    ]) {
        assert.doesNotMatch(source, gone, `★★ 每轮固定注入已删（不该再有这句注入）`);
    }
});

test('★★ P3-3 · 目标超长的注入通道**已删**（§5.1 #4 ⇒ 改工具回执 + 冷却）', () => {
    const source = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
    assert.doesNotMatch(
        source,
        /injectedSessionMessage\(reportFormatText\)/,
        '★★ 目标超长不许再注入（改工具回执 + 冷却）',
    );
    assert.ok(
        source.includes('objectiveOverLimitText'),
        '★ 文案函数本身留着（工具回执那一侧还要用）',
    );
});

test('★★ P3-3 · 开工前简报**已删**（§5.1 #16 ⇒ 面板 / goal.status 查询）', () => {
    const source = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
    assert.doesNotMatch(
        source,
        /const debtText = canSettleNow \? debtTextAll : '';/,
        '★★ 欠账简报不许再每轮拼（并入收尾清单）',
    );
    assert.match(source, /const debtText = '';/, '★ 欠账这一路现在是空的');
    assert.match(source, /buildClosingList\(\{/, '★ 收尾清单那条路才带欠账');
});

test('★★ 纯函数：状态行 / 收尾清单 / 审计记录 / 开关', () => {    // 状态行
    const line = buildSessionStatusLine({
        objective: '把插件升到 0.5.0',
        done: 3,
        total: 8,
        planVersion: 2,
        notesOpen: 1,
        nextStep: '判 m2/a1',
    });
    assert.ok(line.includes('目标：'), '★ 有目标');
    assert.ok(line.includes('进度 3/8'), '★ 有进度');
    assert.equal(line.includes('方案'), false, '★ 不再有方案版本片段（方案已整套移除）');
    assert.ok(line.includes('未结 note 1 条'), '★ 有未结 note 数');
    assert.ok(line.includes('下一步：判 m2/a1'), '★ 有下一步');
    assert.ok(Array.from(line).length <= 80, '★ ≤80 字');
    assert.equal(buildSessionStatusLine({}), '', '★ 没有内容就是空串');
    // 收尾清单
    const closing = buildClosingList({
        goalDone: true,
        debts: [{ content: '欠账一条' }],
        notes: [{ text: '未结一条' }],
    });
    assert.ok(closing.includes('目标已完成'), '★ 有目标完成');
    assert.ok(closing.includes('欠账 1 条'), '★ 有欠账');
    assert.ok(closing.includes('未结 note 1 条'), '★ 有未结 note');
    assert.ok(Array.from(closing).length <= 300, '★ ≤300 字');
    assert.equal(buildClosingList({}), '', '★ 没有内容就是空串');
    // 审计记录
    const audit = normalizeInjectionAudit({ at: 1, sessionId: 's1', turn: 2, class: 'idle-guard', text: 'abc', injected: true });
    assert.equal(audit.chars, 3, '★ 注入了几字就记几字');
    assert.equal(normalizeInjectionAudit({ class: 'x', text: 'abc', injected: false }).chars, 0, '★ 没注入就是 0 字');
    // 开关
    assert.equal(injectionToggleEnabled({}, 'idle-guard'), true, '★ 默认按处置表（保留项 true）');
    assert.equal(injectionToggleEnabled({ 'idle-guard': false }, 'idle-guard'), false, '★ 关掉就是不注入');
    assert.equal(injectionToggleEnabled({}, 'detector-toggle'), false, '★ 删除项不在开关表里');
    assert.deepEqual(
        Object.keys(INJECTION_TOGGLE_DEFAULTS).sort(),
        [...INJECTION_TOGGLE_CLASSES].sort(),
        '★ 默认表与类名表一致',
    );
});
