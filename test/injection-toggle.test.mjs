/**
 * v5（0.5.0）/ t41：**按类开关 + 注入审计**（t19 审查 F1 / F2 / F3 / F5 / F6 的回归）。
 *
 * ★ 这一单钉住的行为（施工总纲 §5.4 / §5.5）：
 *   ① **每个注入点都在注入前查开关**：关掉某一类 ⇒ 该类**不注入**，
 *      但审计里**仍然有一行**（`injected:false` / `chars:0`）——「关掉了也要看得见」。
 *   ② **注入条数与审计行数一一对应**：注了几条就有几行 `injected:true`（不多不少）。
 *   ③ **状态行只在会话第一轮**：契约在第 5 轮才声明 ⇒ **不补发**状态行。
 *   ④ **开关有写回通道**：`POST /api/dsh-goal-contract/injection-toggles`
 *      ⇒ 写进 `<stateDir>/injection-toggles.json` ⇒ 下一轮注入立刻按新开关走。
 *      （**面板上的勾选框还没做** —— 那是面板单 t37 的活；这里只保证写回通道可用。）
 *   ⑤ **审计类名与开关类名一一对应**：审计里出现的类都关得掉；开关表里的类都真的接在注入点上。
 *
 * ★ 图谱闸：测试文件里**不写命名函数**（箭头函数挂在 const 上）——
 *   建图器认不出名字 ⇒ 图谱里不新增 fn_added。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { apply, injectWithAudit } from '../src/index.js';
import { INJECTION_TOGGLE_CLASSES, injectionClassOfDetectKind } from '../src/rules.js';
import {
    INJECTION_TOGGLES_ROUTE_PATH,
    createStateRouteHandler,
    flushBoundedAppends,
    readInjectionTogglesFile,
} from '../src/state-route.js';

// ★ 本文件全程静音插件自己的诊断打印（[PROJ-PROBE] 那几行走 console.warn）。
console.log = () => {};
console.warn = () => {};

const SESSION = 'session-injection-toggle-0001';

/** t19 F1 点名的六个「以前是死开关」的类（这一单逐个钉住）。 */
const SIX_DEAD_SWITCHES = Object.freeze([
    'repeat-correction',
    'repeat-soft',
    'idle-guard',
    'round-control',
    'subagent-interrupt',
    'recall',
]);

/** 起一个真插件（apply）。 */
const boot = async () => {
    const dir = fs.mkdtempSync(join(tmpdir(), 'dsh-inj-toggle-'));
    const handlers = new Map();
    const ctx = {
        logger: { info() {}, warn() {}, debug() {}, error() {} },
        provide: () => {},
        reflect: { get: () => undefined },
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
        /** 这一轮里**注入**进去的消息正文（系统来源的那些）。 */
        injected: (decision) => (Array.isArray(decision?.messages) ? decision.messages : [])
            .filter((message) => message?.source?.kind === 'system')
            .map((message) => (Array.isArray(message?.content)
                ? message.content.map((part) => String(part?.text ?? '')).join('')
                : String(message?.content ?? ''))),
        /** 审计文件（原始行）。
         *
         * ★★ t62：注入审计改成**非阻塞追加**（异步 + 封顶轮转）⇒ 写完的那一刻文件里还看不到，
         *   必须先把挂起的追加 flush 掉再读。这不是用例的权宜，而是新口径本身：
         *   写侧不阻塞事件循环，读侧（面板）本来就是「下一次读时看到」。
         */
        auditLines: async () => {
            await flushBoundedAppends();
            const file = join(dir, 'injections.jsonl');
            if (!fs.existsSync(file)) return [];
            return fs.readFileSync(file, 'utf8')
                .split('\n')
                .map((line) => line.trim())
                .filter((line) => line !== '')
                .map((line) => JSON.parse(line));
        },
        /** 写一份按类开关（模拟设置页存下来的那张表）。 */
        writeToggles: (toggles) => {
            fs.writeFileSync(
                join(dir, 'injection-toggles.json'),
                JSON.stringify(toggles),
                'utf8',
            );
        },
        cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
    };
};

/** 声明一份契约（两条验收）。 */
const declare = async (ctx, revision = 1) => {
    await ctx.service.ledger.append({
        goalId: SESSION,
        revision,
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

/** 记一条带关键词线索的未完结事项（召回的原料）。 */
const addNote = async (ctx, revision = 2) => {
    await ctx.service.ledger.append({
        goalId: SESSION,
        revision,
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
};

// ── ① 每类一条：关掉 ⇒ 该类注入为 0，审计里有一行 injected:false ──────────────

for (const className of SIX_DEAD_SWITCHES) {
    test(`★★ t19-F1 · 按类开关：关掉「${className}」⇒ 该类注入为 0，审计里有一行 injected:false`, async () => {
        const dir = fs.mkdtempSync(join(tmpdir(), 'dsh-inj-toggle-1-'));
        try {
            // ★ 设置页存下来的那张表：只关这一类。
            fs.writeFileSync(
                join(dir, 'injection-toggles.json'),
                JSON.stringify({ [className]: false }),
                'utf8',
            );
            const toggles = readInjectionTogglesFile(dir);
            assert.equal(toggles[className], false, `★ ${className} 确实被关掉了`);

            const decision = {
                messages: [{ role: 'user', content: [{ type: 'text', text: '你好' }] }],
            };
            // ★ 走**生产用的那个出口**（不是另写一份模拟）。
            const out = injectWithAudit(decision, {
                stateDir: dir,
                sessionId: SESSION,
                turn: 3,
                toggles,
                className,
                text: '这一条本来会被注入进上下文',
                reason: '回归用例',
            });
            assert.equal(out.injected, false, `★ 关掉 ${className} ⇒ 不注入`);
            assert.equal(out.decision.messages.length, 1, '★ 上下文一条都没多（没塞进任何东西）');

            // ★ 审计里**仍然**有一行，只是 injected=false（可审计：关掉了也要留痕）。
            // ★★ t62：写侧改成非阻塞追加 ⇒ 读之前先 flush 掉挂起的写。
            await flushBoundedAppends();
            const rows = fs.existsSync(join(dir, 'injections.jsonl'))
                ? fs.readFileSync(join(dir, 'injections.jsonl'), 'utf8')
                    .split('\n').map((line) => line.trim()).filter((line) => line !== '')
                    .map((line) => JSON.parse(line))
                : [];
            const row = rows.find((one) => one.class === className);
            assert.ok(row, `★★ ${className} 被关掉 ⇒ 审计里也要有一行`);
            assert.equal(row.injected, false, '★★ 被关掉的那一行 injected=false');
            assert.equal(row.chars, 0, '★★ 没注入 ⇒ 字数记 0');
            assert.equal(row.sessionId, SESSION, '★ 审计带会话 id');
            assert.equal(row.turn, 3, '★ 审计带轮次');
            assert.ok(String(row.reason).includes('开关'), '★ 原因里说清「是被开关关掉的」');

            // ★ **接线双证**：这个类名真的接在生产注入点上（不是凭空一个类名）。
            const src = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
            assert.ok(
                src.includes(`className: '${className}'`),
                `★★ ${className} 必须真的接在生产注入点上（否则这个开关是死的）`,
            );
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
}

// ── ② 对照组：开关开着 ⇒ 真的注入 + 审计 injected=true ────────────────────────

test('★★ t19-F1 · 对照组：开关开着 ⇒ 那一类照常注入，审计里 injected=true', async () => {
    const dir = fs.mkdtempSync(join(tmpdir(), 'dsh-inj-toggle-2-'));
    try {
        const decision = {
            messages: [{ role: 'user', content: [{ type: 'text', text: '你好' }] }],
        };
        const out = injectWithAudit(decision, {
            stateDir: dir,
            sessionId: SESSION,
            turn: 1,
            toggles: readInjectionTogglesFile(dir),
            className: 'recall',
            text: '这一条会被注入进上下文',
            reason: '对照组',
        });
        assert.equal(out.injected, true, '★ 开着就该注入');
        assert.equal(out.decision.messages.length, 2, '★ 上下文多了一条');
        // ★★ t62：写侧非阻塞 ⇒ 读之前先 flush。
        await flushBoundedAppends();
        const rows = fs.readFileSync(join(dir, 'injections.jsonl'), 'utf8')
            .split('\n').map((line) => line.trim()).filter((line) => line !== '')
            .map((line) => JSON.parse(line));
        const row = rows.find((one) => one.class === 'recall');
        assert.equal(row.injected, true, '★ 审计 injected=true');
        assert.ok(row.chars > 0, '★ 注了几字就记几字');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ── ③ 端到端：recall 关掉 ⇒ 真链路（note + 用户话命中）也不注入 ───────────────

test('★★ t19-F1 · 端到端：recall 关掉 ⇒ 关键词命中也不召回（真链路）', async () => {
    const ctx = await boot();
    try {
        await declare(ctx);
        await addNote(ctx);
        ctx.writeToggles({ recall: false });
        const decision = await ctx.speak('导出那块也要改', 1);
        const texts = ctx.injected(decision);
        assert.equal(
            texts.filter((one) => one.includes('导出也要改 CSV')).length,
            0,
            `★ 关掉 recall ⇒ 召回文案不许进上下文（实际 ${JSON.stringify(texts)}）`,
        );
        const off = (await ctx.auditLines()).find((one) => one.class === 'recall');
        assert.ok(off, '★★ 关掉的那一类也要在审计里留一行');
        assert.equal(off.injected, false, '★★ 被开关关掉的那一行 injected=false');
    } finally {
        ctx.cleanup();
    }
});

test('★★ 对照组：recall 开着 ⇒ 关键词命中就召回（真链路）', async () => {
    const ctx = await boot();
    try {
        await declare(ctx);
        await addNote(ctx);
        const decision = await ctx.speak('导出那块也要改', 1);
        const texts = ctx.injected(decision);
        assert.ok(
            texts.some((one) => one.includes('导出也要改 CSV')),
            `★ 开着就该召回（实际 ${JSON.stringify(texts)}）`,
        );
        const on = (await ctx.auditLines()).find((one) => one.class === 'recall');
        assert.ok(on, '★ 召回也要有审计');
        assert.equal(on.injected, true, '★ 注入成功就是 injected=true');
    } finally {
        ctx.cleanup();
    }
});

// ── ④ 端到端：idle-guard 关掉 ⇒ 空转提示也不注入 ────────────────────────────

test('★★ t19-F1 · 端到端：idle-guard 关掉 ⇒ 空转提示也不注入（真链路）', async () => {
    const ctx = await boot();
    try {
        await declare(ctx);
        ctx.writeToggles({ 'idle-guard': false });
        // ★ 空转哨兵的**测试入口**（生产同一条通道）：放一个请求文件 ⇒ 命中就注入。
        fs.writeFileSync(
            join(ctx.dir, 'idle-notice-inject.request'),
            JSON.stringify({ sessionId: SESSION }),
            'utf8',
        );
        const decision = await ctx.speak('继续', 1);
        const texts = ctx.injected(decision);
        assert.equal(
            texts.filter((one) => one.includes('暂停')).length,
            0,
            `★ 关掉 idle-guard ⇒ 空转提示不许进上下文（实际 ${JSON.stringify(texts)}）`,
        );
        const off = (await ctx.auditLines()).find((one) => one.class === 'idle-guard');
        assert.ok(off, '★★ 关掉的那一类也要在审计里留一行');
        assert.equal(off.injected, false, '★★ 被开关关掉的那一行 injected=false');
    } finally {
        ctx.cleanup();
    }
});

// ── ⑤ 注入条数与审计行数一一对应 ────────────────────────────────────────────

test('★★ t19-F2 · 注入条数与审计行数一一对应（不多不少）', async () => {
    const ctx = await boot();
    try {
        await declare(ctx);
        await addNote(ctx);
        // 第 1 轮：状态行（已有契约 ⇒ 第一轮）。
        const first = await ctx.speak('导出那块也要改', 1);
        // 第 2 轮：召回 + 空转提示（都走注入出口）。
        fs.writeFileSync(
            join(ctx.dir, 'idle-notice-inject.request'),
            JSON.stringify({ sessionId: SESSION }),
            'utf8',
        );
        const second = await ctx.speak('继续', 2);
        const injectedCount = ctx.injected(first).length + ctx.injected(second).length;
        const auditTrue = (await ctx.auditLines()).filter((one) => one.injected === true).length;
        assert.equal(
            injectedCount,
            auditTrue,
            `★★ 注入了几条，审计里就该有几行 injected=true（注入 ${injectedCount} 条 / 审计 ${auditTrue} 行）`,
        );
        assert.ok(injectedCount >= 2, `★ 这一轮至少注入了两条（实际 ${injectedCount}）`);
        // ★ 审计里每一行都有 class / chars / reason（§5.4 的字段）。
        for (const row of (await ctx.auditLines())) {
            assert.equal(typeof row.class, 'string');
            assert.equal(typeof row.chars, 'number');
            assert.equal(typeof row.reason, 'string');
            assert.equal(typeof row.injected, 'boolean');
        }
    } finally {
        ctx.cleanup();
    }
});

// ── ⑥ 状态行只在会话第一轮（契约第 5 轮才声明 ⇒ 不补发）────────────────────

test('★★ t19-F3 · 状态行只在会话第一轮：契约在第 5 轮才声明 ⇒ 不注入', async () => {
    const ctx = await boot();
    try {
        // 第 1 轮：还没有契约 ⇒ 不注入（状态行要「已有契约」）。
        const before = await ctx.speak('先聊聊', 1);
        assert.equal(
            ctx.injected(before).filter((one) => one.includes('目标：')).length,
            0,
            '★ 第 1 轮没有契约 ⇒ 不许注入状态行',
        );
        // 第 2 轮：还是没契约。
        await ctx.speak('再聊聊', 2);
        // 第 5 轮才声明契约 —— **中段会话**。
        await declare(ctx);
        const fifth = await ctx.speak('开工了', 5);
        assert.equal(
            ctx.injected(fifth).filter((one) => one.includes('目标：')).length,
            0,
            `★★ 契约在第 5 轮才声明 ⇒ 不许补发「会话开始」状态行（实际 ${JSON.stringify(ctx.injected(fifth))}）`,
        );
    } finally {
        ctx.cleanup();
    }
});

test('★★ t19-F3 · 对照组：契约在第一轮就有 ⇒ 状态行照常注入一次', async () => {
    const ctx = await boot();
    try {
        await declare(ctx);
        const first = await ctx.speak('开工了', 1);
        assert.equal(
            ctx.injected(first).filter((one) => one.includes('目标：')).length,
            1,
            '★ 第一轮就有契约 ⇒ 状态行照常注入',
        );
    } finally {
        ctx.cleanup();
    }
});

// ── ⑦ 开关的写回通道（t19-F5：以前零调用点 ⇒ 8 个开关全是死的）──────────────

test('★★ t19-F5 · 写回通道：POST /injection-toggles ⇒ 开关表真的写进盘上，下一轮立刻按它走', async () => {
    const ctx = await boot();
    try {
        await declare(ctx);
        await addNote(ctx);
        // ★ 路由 handler（与服务端同款口径：POST + 同源 + 严查请求体）。
        const handler = createStateRouteHandler({
            ledger: ctx.service.ledger,
            stateDir: ctx.dir,
            logger: { info() {}, warn() {}, debug() {}, error() {} },
        });
        const res = { statusCode: 0, body: '', end(payload) { this.body = payload; return this; } };
        await handler({
            method: 'POST',
            url: INJECTION_TOGGLES_ROUTE_PATH,
            headers: { host: 'localhost', origin: 'http://localhost' },
            body: JSON.stringify({ toggles: { recall: false } }),
        }, res);
        assert.equal(res.statusCode, 200, `★ 写回要成功（实际 ${res.statusCode}：${res.body}）`);
        const parsed = JSON.parse(res.body);
        assert.equal(parsed.ok, true, '★ 回执 ok=true');
        assert.equal(parsed.injectionToggles.recall, false, '★ 回执里带着新开关表');

        // ★ 盘上真的写进去了（读的就是同一个文件）。
        const onDisk = JSON.parse(fs.readFileSync(join(ctx.dir, 'injection-toggles.json'), 'utf8'));
        assert.equal(onDisk.recall, false, '★★ 开关表真的写进盘上了');
        assert.equal(onDisk.idle_guard, undefined, '★ 没提到的类按默认值 true');

        // ★ **下一轮立刻按新开关走**：召回不再进上下文。
        const decision = await ctx.speak('导出那块也要改', 1);
        assert.equal(
            ctx.injected(decision).filter((one) => one.includes('导出也要改 CSV')).length,
            0,
            '★★ 写回之后，下一轮注入立刻按新开关走（不用重启宿主）',
        );
    } finally {
        ctx.cleanup();
    }
});

test('★★ t19-F5 · 写回通道：GET 读回同一张表；非同源请求一律拒绝', async () => {
    const ctx = await boot();
    try {
        const handler = createStateRouteHandler({
            ledger: ctx.service.ledger,
            stateDir: ctx.dir,
            logger: { info() {}, warn() {}, debug() {}, error() {} },
        });
        // ① GET：读回当前这张表。
        const read = { statusCode: 0, body: '', end(payload) { this.body = payload; return this; } };
        await handler({
            method: 'GET',
            url: INJECTION_TOGGLES_ROUTE_PATH,
            headers: { host: 'localhost' },
        }, read);
        assert.equal(read.statusCode, 200, '★ GET 要能读');
        const table = JSON.parse(read.body).injectionToggles;
        for (const one of INJECTION_TOGGLE_CLASSES) {
            assert.equal(table[one], true, `★ 默认表里每一类都在（${one}）`);
        }
        // ② 非同源 ⇒ 403（口径与其它写路由一致）。
        const denied = { statusCode: 0, body: '', end(payload) { this.body = payload; return this; } };
        await handler({
            method: 'POST',
            url: INJECTION_TOGGLES_ROUTE_PATH,
            headers: { host: 'localhost', origin: 'http://evil.example' },
            body: JSON.stringify({ toggles: { recall: false } }),
        }, denied);
        assert.equal(denied.statusCode, 403, '★ 非同源请求一律拒绝');
        // ③ 请求体里没有一个已知类名 ⇒ 400（不许「悄悄什么都不改」）。
        const bad = { statusCode: 0, body: '', end(payload) { this.body = payload; return this; } };
        await handler({
            method: 'POST',
            url: INJECTION_TOGGLES_ROUTE_PATH,
            headers: { host: 'localhost', origin: 'http://localhost' },
            body: JSON.stringify({ toggles: { 'detector-toggle': false } }),
        }, bad);
        assert.equal(bad.statusCode, 400, '★ 不认识的类名一律 400');
    } finally {
        ctx.cleanup();
    }
});

// ── ⑧ 审计类名与开关类名一一对应（t19-F6）──────────────────────────────────

test('★★ t19-F6 · 审计类名与开关类名一一对应（审计里出现的类都关得掉）', async () => {
    const ctx = await boot();
    try {
        await declare(ctx);
        await addNote(ctx);
        fs.writeFileSync(
            join(ctx.dir, 'idle-notice-inject.request'),
            JSON.stringify({ sessionId: SESSION }),
            'utf8',
        );
        await ctx.speak('导出那块也要改', 1);
        const classes = [...new Set((await ctx.auditLines()).map((one) => one.class))];
        assert.ok(classes.length > 0, '★ 这一轮至少留下一行审计');
        for (const one of classes) {
            assert.ok(
                INJECTION_TOGGLE_CLASSES.includes(one),
                `★★ 审计里的类「${one}」必须在开关表里（否则它关不掉）`,
            );
        }
        // ★ 反过来：开关表里的**每一类**都真的接在生产注入点上（不是空开关）。
        //   ★ 两条口径都算「接上了」：
        //     ① `className: '<类>'` —— 直接把类名写在注入点上；
        //     ② `'<类>'` 出现在 rules.js 里 —— 由纯函数算出来
        //        （新检测器那两类就是 `injectionClassOfDetectKind` 算的：kind=message ⇒ unhandled-message）。
        const src = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
        const rules = fs.readFileSync(new URL('../src/rules.js', import.meta.url), 'utf8');
        for (const one of INJECTION_TOGGLE_CLASSES) {
            assert.ok(
                src.includes(`className: '${one}'`) || rules.includes(`'${one}'`),
                `★★ 开关表里的「${one}」必须真的接在生产注入点上（否则是死开关）`,
            );
        }
    } finally {
        ctx.cleanup();
    }
});

// ── ⑨ 死导入守卫（t19 审查 F4 / AC4）───────────────────────────────────────
//
// ★ 这条盯的是「注入清理那一刀砍下去以后，剩下的那些没人用的 import」：
//   每删一条注入通道，就有一批只服务于它的 import 变成死的（t19 抓到的正是这个）。
//   死 import 不会报错、不会告警 —— 它只是**让人以为那条路还在**。
//
// ★ 判据（照仓里死代码排查的文本层口径）：**除 import 语句本身以外，零引用**。
//   注释里提到的名字**不算**引用（那只是说明，不是调用）。
const stripComments = (text) => {
    let out = '';
    let i = 0;
    let prev = '';
    const n = text.length;
    // ★ 一个 `/` 到底是除号还是正则字面量的开头 —— 看它前面那个非空白字符。
    const regexPos = () => prev === '' || '(,=:[!&|?{};+-*%~^<>'.includes(prev);
    while (i < n) {
        const c = text[i];
        if (c === '/' && text[i + 1] === '/') {
            while (i < n && text[i] !== '\n') i += 1;
            continue;
        }
        if (c === '/' && text[i + 1] === '*') {
            i += 2;
            while (i < n && !(text[i] === '*' && text[i + 1] === '/')) i += 1;
            i += 2;
            continue;
        }
        if (c === '"' || c === "'") {
            const quote = c;
            i += 1;
            while (i < n) {
                if (text[i] === '\\') { i += 2; continue; }
                if (text[i] === quote) { i += 1; break; }
                i += 1;
            }
            out += '"X"';
            prev = '"';
            continue;
        }
        if (c === '`') {
            out += '`';
            i += 1;
            while (i < n) {
                if (text[i] === '\\') { out += 'XX'; i += 2; continue; }
                if (text[i] === '`') { out += '`'; i += 1; break; }
                out += text[i];
                i += 1;
            }
            prev = '`';
            continue;
        }
        if (c === '/' && regexPos()) {
            i += 1;
            let inClass = false;
            while (i < n) {
                if (text[i] === '\\') { i += 2; continue; }
                if (text[i] === '[') inClass = true;
                else if (text[i] === ']') inClass = false;
                else if (text[i] === '/' && !inClass) { i += 1; break; }
                else if (text[i] === '\n') break;
                i += 1;
            }
            while (i < n && /[a-z]/.test(text[i])) i += 1;
            out += 'RE';
            prev = ')';
            continue;
        }
        out += c;
        prev = c;
        i += 1;
    }
    return out;
};

/** 一份源码里的**死 import** 名字清单（除 import 语句以外零引用的那些）。 */
const deadImportsOf = (source) => {
    const code = stripComments(source);
    const found = [];
    const importRe = /import\s*\{([\s\S]*?)\}\s*from\s*['"][^'"]*['"]\s*;?/g;
    let match = importRe.exec(code);
    while (match) {
        const rest = code.slice(0, match.index) + code.slice(match.index + match[0].length);
        for (const raw of match[1].split(',')) {
            const one = raw.trim();
            if (one === '' || one.startsWith('//') || one.startsWith('*') || one.startsWith('/*')) continue;
            const local = one.split(/\s+as\s+/).pop().trim();
            if (local === '') continue;
            const hits = rest.match(new RegExp(`\\b${local}\\b`, 'g')) || [];
            if (hits.length === 0) found.push(local);
        }
        match = importRe.exec(code);
    }
    return found;
};

/** 一份源码里的**死局部常量**名字清单（声明之后再没人用过的那些）。 */
const deadLocalConstsOf = (source) => {
    const code = stripComments(source);
    const found = [];
    const declRe = /(^|\n)\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/g;
    let match = declRe.exec(code);
    while (match) {
        const name = match[2];
        const rest = code.slice(0, match.index) + code.slice(match.index + match[0].length);
        const hits = rest.match(new RegExp(`\\b${name}\\b`, 'g')) || [];
        if (hits.length === 0) found.push(name);
        match = declRe.exec(code);
    }
    return found;
};

for (const file of ['index.js', 'rules.js', 'state-route.js']) {
    test(`★★ t19-F4 · ${file} 里没有死导入（删了就不许再挂回来）`, () => {
        const source = fs.readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
        const dead = deadImportsOf(source);
        assert.deepEqual(
            dead,
            [],
            `★★ ${file} 里有死导入（import 了但全文件再没引用过）⇒ 删掉它，或把用它的代码接回去`,
        );
    });
}

test('★★ t19-F4 · src/index.js 里没有死常量（每回合固定注入删掉后留下的那些 Map 一并清掉）', () => {
    const source = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
    const dead = deadLocalConstsOf(source);
    assert.deepEqual(
        dead,
        [],
        `★★ src/index.js 里有死常量（声明了但再没人用）⇒ 删掉它，或把用它的代码接回去`,
    );
});

test('★★ t19-F4 · 文案函数**留在 rules.js**（注入通道删了 ≠ 文案函数也删）', () => {
    const rules = fs.readFileSync(new URL('../src/rules.js', import.meta.url), 'utf8');
    // ★ v5 §5.1 #6「goal_ask 提醒」那条每回合注入删了 ⇒ index.js 不再 import 它；
    //   但**文案函数本身**留在 rules.js（工具回执 / 单元测试还要用）。
    assert.ok(
        rules.includes('export function goalAskEveryTurnReminderFor'),
        '★★ goalAskEveryTurnReminderFor 必须留在 rules.js（不许跟着注入通道一起删）',
    );
    // ★ 目标超长的文案函数同理（报告格式那条注入删了，文案留给工具回执）。
    assert.ok(
        rules.includes('goalAskEveryTurnReminderFor') || rules.includes('GOAL_ASK_EVERY_TURN_REMINDER'),
        '★★ ask 短唤起的文案必须还在 rules.js',
    );
});

// ── ⑩ 新检测器（sentinel）的提醒**单独成类**（t19 审查 F6 / AC6）────────────────
//
// ★ 这条盯的是「谁在说话」：以前 sentinel 借用 `repeat-soft`（真·文本重复软提醒的类），
//   于是审计里分不清是「文本重复」还是「新检测器」，开关也关不到它
//   （关 repeat-soft 会把真正的软提醒一起关掉）。
//   ⇒ 现在两类分开：kind=message ⇒ unhandled-message；kind=idle ⇒ detector-notice。

test('★★ t19-F6 · 新检测器的两类提醒**各有各的类**（不再借用 repeat-soft）', () => {
    assert.equal(injectionClassOfDetectKind('message'), 'unhandled-message', '★ 「没处理用户说的话」⇒ unhandled-message');
    assert.equal(injectionClassOfDetectKind('idle'), 'detector-notice', '★ 「你空转了」⇒ detector-notice');
    assert.equal(
        injectionClassOfDetectKind('认不出来的类型'),
        'detector-notice',
        '★ 认不出的 kind ⇒ 归 detector-notice（不许落到别人的类里）',
    );
    for (const one of ['message', 'idle', '']) {
        assert.notEqual(
            injectionClassOfDetectKind(one),
            'repeat-soft',
            '★★ 新检测器不许再借用 repeat-soft（那是真·文本重复软提醒的类）',
        );
    }
    // ★ 这两个类都必须在开关表里（否则关不掉）。
    for (const one of ['unhandled-message', 'detector-notice']) {
        assert.ok(INJECTION_TOGGLE_CLASSES.includes(one), `★★ 「${one}」必须在按类开关的名单里`);
    }
});

test('★★ t19-F6 · 源码级：sentinel 的注入点**按 kind 算类名**（不是写死的 repeat-soft）', () => {
    const src = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
    assert.ok(
        src.includes('injectionClassOfDetectKind(sentinelKind)'),
        '★★ sentinel 注入点必须按 kind 算类名（kind=message ⇒ unhandled-message）',
    );
    assert.ok(
        src.includes('const sentinelClass = injectionClassOfDetectKind(sentinelKind);'),
        '★★ sentinel 的类名必须由 kind 算出来（kind=message ⇒ unhandled-message）',
    );
    assert.ok(
        src.includes('className: sentinelClass,'),
        '★★ sentinel 注入点必须用算出来的那个类名',
    );
    const repeatSoftSites = (src.match(/className: 'repeat-soft'/g) || []).length;
    assert.equal(
        repeatSoftSites,
        1,
        '★★ `className: \'repeat-soft\'` 只许出现一次（真·文本重复软提醒那一处）——'
        + 'sentinel 不许再借用它',
    );
});

test('★★ t19-F6 · 「未处理消息」这一类**关得掉**（关掉 ⇒ 不注入 + 审计 injected:false）', async () => {
    const dir = fs.mkdtempSync(join(tmpdir(), 'dsh-inj-unhandled-'));
    try {
        fs.writeFileSync(
            join(dir, 'injection-toggles.json'),
            JSON.stringify({ 'unhandled-message': false }),
            'utf8',
        );
        const toggles = readInjectionTogglesFile(dir);
        assert.equal(toggles['unhandled-message'], false, '★ 这一类确实被关掉了');
        const decision = {
            messages: [{ role: 'user', content: [{ type: 'text', text: '你好' }] }],
        };
        const out = injectWithAudit(decision, {
            stateDir: dir,
            sessionId: SESSION,
            turn: 2,
            toggles,
            className: injectionClassOfDetectKind('message'),
            text: '你这一轮没处理用户说的话',
            reason: '新检测器命中（kind=message，事件触发）',
        });
        assert.equal(out.injected, false, '★ 关掉 ⇒ 不注入');
        assert.equal(out.decision.messages.length, 1, '★ 上下文一条都没多');
        // ★★ t62：写侧非阻塞 ⇒ 读之前先 flush。
        await flushBoundedAppends();
        const rows = fs.readFileSync(join(dir, 'injections.jsonl'), 'utf8')
            .split('\n').map((line) => line.trim()).filter((line) => line !== '')
            .map((line) => JSON.parse(line));
        const row = rows.find((one) => one.class === 'unhandled-message');
        assert.ok(row, '★★ 关掉的那一类也要在审计里留一行');
        assert.equal(row.injected, false, '★★ 被关掉的那一行 injected=false');
        assert.equal(row.chars, 0, '★★ 没注入 ⇒ 字数记 0');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
