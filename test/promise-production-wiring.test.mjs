/**
 * ★★★ t233：**助手侧精度闸接进生产入口**（index.js）+ 端到端复算 + 改回旧检测器必红。
 *
 * ── 这份文件在钉什么 ────────────────────────────────────────────────────────
 * 背景：t230 只在 `src/debts.js` 加了 `detectAssistantPromises`（精度闸版），
 *   **生产入口没接** —— `src/index.js` 助手那一本仍是 `detectPromises(replyBody)`。
 *   船长用真机账本 31 条原话独立复算：助手侧仍误抓 13/31、真承诺 10 条只抓 7 条
 *   ⇒ t230 在真机上等于没生效（单测绿只证明新函数本身对）。
 *
 * 本文件用两条判据把「真机生效」钉死：
 *   ① **源码级守卫**：生产入口助手那一本必须走 `detectAssistantPromises`，
 *      诊断计数同口径，用户那一本一个字不动；给一份「被改回旧检测器」的变异源码，
 *      守卫必须当场报红（证明它不是摆设）。
 *   ② **端到端复算**（真实捕获链路：`apply` → `session/event`(assistant/message)
 *      → `agent/turn-stopping`）：
 *      · 31 条真机误抓原话 ⇒ 错误捕获 ≤2 条；
 *      · 10 条真承诺 ⇒ ≥9 条；
 *      · 同样 31 条原话走**用户那一本** ⇒ 命中数仍是 13（**零变化**）。
 *
 * ★ 语料来源：`test/fixtures/t230-real-misfires.json`（t230 从真机账本取的 31 条，
 *   原话一字未改）。10 条真承诺与 `test/promise-assistant-precision.test.mjs` 同一份
 *   （那里是函数级读数，这里是生产入口读数；两处口径必须一致）。
 */
import '../src/ledger.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { apply } from '../src/index.js';
import {
    PROMISE_BOOK_ASSISTANT,
    detectPromises,
    judgePromiseCapture,
    pickPromiseClause,
} from '../src/debts.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/promise-production-wiring.test.mjs' });

const FIXTURE = JSON.parse(
    fs.readFileSync(new URL('./fixtures/t230-real-misfires.json', import.meta.url), 'utf8'),
);

/** ★ 31 条真实误抓（真机账本 open 欠账原话；见夹具 provenance）。 */
const REAL_MISFIRES = FIXTURE.items;

/** ★ 10 条真承诺（与 test/promise-assistant-precision.test.mjs 同一份语料）。 */
const REAL_PROMISES = [
    '我稍后把合并结果发你',
    '明天我再跑一轮压力测试',
    '接下来我会补三条用例',
    '等你回来我把清单贴出来',
    '我会在收尾前把草稿清掉',
    '等我改完把读数发你',
    '回头我把面板截图给你',
    '待会儿我把日志抓出来',
    '下周我把这块补上',
    '等他回话我就合并',
];

/**
 * ★★★ t237：验证方 t235 用的 **5 条召回样本**（原话照抄，含句末标点）。
 *
 * ★ 为什么单列：t234 修好的是**函数级**召回（带句末标点直接喂 detect/judge）；
 *   生产链路还会经过「句末标点被剥 → G1」与「用户侧 pickPromiseClause 重切」两道，
 *   所以函数级 5/5 对生产链路不算数 —— 这里钉的是**端到端**读数。
 */
const RECALL_SAMPLES = [
    '明天之前我把表发你。',
    '回头我把这块修掉。',
    '明天我查一下日志。',
    '等测试跑通了，我再合并。',
    '之后你只要点一下，我明天把清单发你。',
];

/**
 * ★ t237 回归基线：**旧接线**（t233 之前：detectPromises → pickPromiseClause → judge(assistant)）
 *   对这 5 条样本能抓到几条。
 *
 * ★ 用「旧检测器 + 用户侧重切 + 同一个 judge」复刻，不另造规则：
 *   它是**对照读数**，不是生产路径 —— 断言的是「新接线不许比它少抓」。
 */
const oldWiringCaptured = (text) => detectPromises(text)
    .map((one) => pickPromiseClause(one))
    .filter((one) => judgePromiseCapture(one, { context: text, book: PROMISE_BOOK_ASSISTANT }).passed);

// ══ ① 源码级守卫 ═══════════════════════════════════════════════════════════
//
// ★ 不跑 import、直接读源码：生产入口是 `apply()` 里那一大段事件处理器，
//   它没有可单独调用的导出——「有没有接上」只能从源码接线看。
//   ★ 为了证明守卫**真的会红**，下面用同一份 audit 跑一份「被改回旧检测器」的变异源码。

const INDEX_SOURCE = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');

/** 助手那一本：候选收集必须是 detectAssistantPromises(replyBody)。 */
const ASSISTANT_BOOK_LINE = /\[PROMISE_BOOK_ASSISTANT\]:\s*replyBody === ''\s*\?\s*\[\]\s*:\s*detectAssistantPromises\(replyBody\)/u;
/** 用户那一本：一个字不动（仍是 detectPromises(userTurnText)）。 */
const USER_BOOK_LINE = /\[PROMISE_BOOK_USER\]:\s*userTurnText === ''\s*\?\s*\[\]\s*:\s*detectPromises\(userTurnText\)/u;
/** 诊断计数：必须与助手侧捕获同口径。 */
const DIAG_LINE = /diag\.captured = detectAssistantPromises\(replyBody\)\.length/u;

/**
 * 去掉整行注释 / JSDoc 行，只留**代码**。
 *
 * ★ 为什么：守卫要抓的是「生产入口又调用了旧检测器」这个**代码事实**；
 *   而 t233 专门在注释里写明「为什么不能再用 detectPromises(replyBody)」——
 *   注释里的字面量不是调用，不该让守卫误报。
 */
const codeOnly = (source) => source
    .split('\n')
    .filter((line) => !/^\s*(?:\/\/|\*|\/\*)/u.test(line))
    .join('\n');

/**
 * 审计生产入口的接线（只看代码行）。
 *
 * @param {string} source `src/index.js` 全文。
 * @returns {string[]} 违规清单（空数组 = 接线正确）。
 */
const auditProductionWiring = (source) => {
    const code = codeOnly(source);
    const problems = [];
    // ★ 旧检测器**一次都不许再吃 replyBody**（助手本 + 诊断都算）。
    if (/detectPromises\(\s*replyBody\s*\)/u.test(code)) {
        problems.push('生产入口又直接调用了旧检测器 detectPromises(replyBody)（助手那一本会退回旧口径）');
    }
    if (!ASSISTANT_BOOK_LINE.test(code)) {
        problems.push('助手那一本的候选收集不再走 detectAssistantPromises(replyBody)');
    }
    if (!DIAG_LINE.test(code)) {
        problems.push('诊断计数 diag.captured 不再与助手侧捕获同口径');
    }
    if (!USER_BOOK_LINE.test(code)) {
        problems.push('用户那一本不再是 detectPromises(userTurnText)（用户侧口径被动了）');
    }
    if (!/^\s*detectAssistantPromises,\s*$/mu.test(code)) {
        problems.push('没有从 ./debts.js 导入 detectAssistantPromises');
    }
    return problems;
};

test('★★★ t233：生产入口守卫 —— 助手那一本走精度闸版检测器、诊断同口径、用户本不动', () => {
    assert.deepEqual(
        auditProductionWiring(INDEX_SOURCE),
        [],
        '★★ 生产入口接线不对：t230 的精度闸必须在真机入口生效（见上面逐条违规）',
    );
    // ★ 反向断言：旧检测器不许再碰 replyBody（同一条判据的另一半；注释里的解释不算）。
    assert.equal(
        codeOnly(INDEX_SOURCE).includes('detectPromises(replyBody)'),
        false,
        '★★ 代码里不许再出现 detectPromises(replyBody)',
    );
});

test('★★★ t233：守卫改坏必红 —— 把助手那一本改回旧检测器，audit 必须报红', () => {
    // ★ 前提：当前接线是对的（否则先修接线；这条测的是「守卫会不会抓坏」）。
    assert.equal(
        auditProductionWiring(INDEX_SOURCE).length,
        0,
        '★ 变异测试的前提是生产入口当前接线正确 —— 先让上一条守卫变绿',
    );
    // ★ 变异 ①：候选收集退回旧检测器（正是 t230 之后的真机状态）。
    const reverted = INDEX_SOURCE.replace(
        'detectAssistantPromises(replyBody)',
        'detectPromises(replyBody)',
    );
    assert.notEqual(reverted, INDEX_SOURCE, '★ 变异必须真的改到源码（否则这条守卫测的是空气）');
    const revertedProblems = auditProductionWiring(reverted);
    assert.ok(revertedProblems.length > 0, '★★ 改回旧检测器后守卫必须报红（它现在没红 = 守卫是摆设）');
    assert.ok(
        revertedProblems.some((one) => one.includes('detectPromises(replyBody)')),
        '★★ 报红信息必须点名「旧检测器 detectPromises(replyBody)」',
    );

    // ★ 变异 ②：用户那一本被顺手改掉（用户侧零变化是硬约束，守卫也要红）。
    const userChanged = INDEX_SOURCE.replace(
        'detectPromises(userTurnText)',
        'detectAssistantPromises(userTurnText)',
    );
    assert.notEqual(userChanged, INDEX_SOURCE);
    assert.ok(
        auditProductionWiring(userChanged).some((one) => one.includes('用户那一本')),
        '★★ 用户那一本被改掉时守卫必须报红',
    );
});

// ══ ② 端到端：真实捕获链路（apply → 事件 → turn-stopping） ════════════════
//
// ★ 假宿主配方照 test/promise-two-books.test.mjs（那里已验证过：这是**生产链路**，
//   不是把检测器单独拎出来测）。
// ★ 这里**不给 llm**：承诺改写那步拿不到模型就退回原句 ⇒ 捕获到的 content 里
//   能直接找到原话（断言可以做在「抓到没抓到」上，不用猜改写结果）。

const makeCtx = () => {
    const handlers = new Map();
    const ctx = {
        logger: { info() {}, warn() {}, debug() {}, error() {} },
        provide: () => {},
        inject: (_deps, cb) => cb({
            tools: { register: () => () => {}, guard: () => () => {} },
            effect: () => {},
        }),
        reflect: { get: () => undefined },
        on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    return { ctx, handlers };
};

const setup = (dir) => {
    const { ctx, handlers } = makeCtx();
    const service = apply(ctx, { stateDir: dir });
    return { service, handlers };
};

/** 宿主推 `agent/pre-step`：这一轮用户说了什么。 */
const feedUserText = async (handlers, sessionId, text) => {
    await handlers.get('agent/pre-step')(
        { agent: { session: { id: sessionId } } },
        async () => ({ messages: [{ role: 'user', source: { kind: 'user' }, id: 'h1', content: [{ type: 'text', text }] }] }),
    );
};

/** 宿主推 `assistant/message`：这一轮助手说了什么（只给正文块）。 */
const feedAssistantText = (handlers, sessionId, text) => {
    handlers.get('session/event')({ id: sessionId }, {
        type: 'assistant/message',
        data: { message: { content: [{ type: 'text', text }] } },
    });
};

/** 宿主推 `agent/turn-stopping`：这一轮结束 ⇒ 生产入口在这里跑捕获。 */
const endTurn = async (handlers, sessionId) => {
    await handlers.get('agent/turn-stopping')({ agent: { session: { id: sessionId } } });
};

/**
 * 这个会话**真的落进账本**的承诺记录（新口径：note；source 区分两本）。
 *
 * @returns {Promise<string[]>} 捕获到的正文（含（共享）/（无期限）标记，按原样返回）。
 */
const promiseTextsOf = async (service, sessionId) => {
    const notes = await service.notes.list(sessionId);
    return notes
        .filter((one) => one && (one.source === 'user-request' || one.source === 'model-promise'))
        .map((one) => String(one.text ?? ''));
};

const withTempStateDir = async (prefix, run) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    try {
        return await run(dir);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
};

test('★★★ t233：31 条真实误抓 —— 生产入口（助手那一本）错误捕获 ≤2 条', async (t) => {
    await withTempStateDir('dsh-t233-misfires-', async (dir) => {
        const { service, handlers } = setup(dir);
        const stillCaught = [];
        for (const item of REAL_MISFIRES) {
            const sid = `s-t233-misfire-${item.id}`;
            feedAssistantText(handlers, sid, item.text);
            await endTurn(handlers, sid);
            const captured = await promiseTextsOf(service, sid);
            if (captured.length > 0) stillCaught.push({ id: item.id, text: item.text, captured });
        }
        t.diagnostic(`[t233 e2e] 31 条真实误抓 → 生产入口仍捕获 ${stillCaught.length} 条`);
        for (const one of stillCaught) t.diagnostic(`[t233 e2e] 仍捕获 ${one.id}：${one.text}`);
        assert.ok(
            stillCaught.length <= 2,
            `★★ 生产入口（助手那一本）错误捕获必须 ≤2 条，实际 ${stillCaught.length} 条：`
            + JSON.stringify(stillCaught.map((one) => ({ id: one.id, text: one.text }))),
        );
    });
});

test('★★★ t233：10 条真承诺 —— 生产入口（助手那一本）至少抓到 9 条', async (t) => {
    await withTempStateDir('dsh-t233-promises-', async (dir) => {
        const { service, handlers } = setup(dir);
        const missed = [];
        for (const [index, text] of REAL_PROMISES.entries()) {
            const sid = `s-t233-promise-${index}`;
            feedAssistantText(handlers, sid, text);
            await endTurn(handlers, sid);
            const captured = await promiseTextsOf(service, sid);
            if (captured.length === 0) missed.push(text);
        }
        t.diagnostic(`[t233 e2e] 10 条真承诺 → 生产入口捕获 ${REAL_PROMISES.length - missed.length} 条；漏抓：${JSON.stringify(missed)}`);
        assert.ok(
            REAL_PROMISES.length - missed.length >= 9,
            `★★ 生产入口（助手那一本）10 条真承诺至少抓 9 条，实际 ${REAL_PROMISES.length - missed.length} 条；漏抓：${JSON.stringify(missed)}`,
        );
    });
});

test('★★★ t233：用户那一本零变化 —— 同样 31 条原话，生产入口命中数仍是 13', async (t) => {
    await withTempStateDir('dsh-t233-user-book-', async (dir) => {
        const { service, handlers } = setup(dir);
        let hits = 0;
        for (const item of REAL_MISFIRES) {
            const sid = `s-t233-user-${item.id}`;
            await feedUserText(handlers, sid, item.text);
            await endTurn(handlers, sid);
            const captured = await promiseTextsOf(service, sid);
            if (captured.length > 0) hits += 1;
        }
        t.diagnostic(`[t233 e2e] 用户那一本（31 条原话）→ 命中 ${hits} 条`);
        assert.equal(
            hits,
            13,
            `★★ 用户那一本必须与改动前完全一致（t230 冻结读数 13/31），实际 ${hits}/31`,
        );
    });
});

// ══ ③ t237：生产链路召回回归（3/5 → 5/5） ═════════════════════════════════
//
// ★ 病根（验证方 t235 复现）：函数级 5/5 全过，但生产链路只 3/5 ——
//   ① 「等测试跑通了，我再合并。」：候选被 detectAssistantPromises 剥掉句末标点，
//      进 G1 后被判「逗号分句 + 无句末标点」= 半句 ⇒ 丢；
//   ② 「之后你只要点一下，我明天把清单发你。」：生产仍用**用户侧** pickPromiseClause
//      按逗号重切成「之后你只要点一下」⇒ 承诺那半句被切掉 ⇒ 丢。
//   而且是**回归**：旧接线把②抓成「我明天把清单发你」，换新接线后 0 条。

test('★★★ t237：5 条召回样本 —— 生产链路（apply→session/event→turn-stopping）全抓到（5/5）', async (t) => {
    await withTempStateDir('dsh-t237-recall-', async (dir) => {
        const { service, handlers } = setup(dir);
        const missed = [];
        for (const [index, text] of RECALL_SAMPLES.entries()) {
            const sid = `s-t237-recall-${index}`;
            feedAssistantText(handlers, sid, text);
            await endTurn(handlers, sid);
            const captured = await promiseTextsOf(service, sid);
            if (captured.length === 0) missed.push(text);
        }
        t.diagnostic(
            `[t237 e2e] 5 条召回样本 → 生产链路抓到 ${RECALL_SAMPLES.length - missed.length}/5；漏抓：${JSON.stringify(missed)}`,
        );
        assert.deepEqual(
            missed,
            [],
            `★★ 生产链路召回回归：这些真承诺没抓到（函数级绿不算数，必须是端到端）——${JSON.stringify(missed)}`,
        );
    });
});

test('★★★ t237：端到端回归断言 —— 新接线不许比旧接线少抓（旧接线对②抓 1 条）', async (t) => {
    await withTempStateDir('dsh-t237-regress-', async (dir) => {
        const { service, handlers } = setup(dir);
        const rows = [];
        for (const [index, text] of RECALL_SAMPLES.entries()) {
            const oldHits = oldWiringCaptured(text);
            const sid = `s-t237-regress-${index}`;
            feedAssistantText(handlers, sid, text);
            await endTurn(handlers, sid);
            const newHits = await promiseTextsOf(service, sid);
            rows.push({ text, old: oldHits.length, neo: newHits.length });
            assert.ok(
                newHits.length >= oldHits.length,
                `★★ 新接线比旧接线少抓：「${text}」旧 ${oldHits.length} 条（${JSON.stringify(oldHits)}），`
                + `新 ${newHits.length} 条（${JSON.stringify(newHits)}）`,
            );
        }
        t.diagnostic(`[t237 e2e] 新旧接线对照：${JSON.stringify(rows)}`);
        // ★ 回归基线单独钉死：这条旧接线确实抓到 1 条，新接线必须 ≥1。
        const target = rows.find((one) => one.text.startsWith('之后你只要点一下'));
        assert.ok(target, '★ 对照表里必须有「之后你只要点一下…」这条回归样本');
        assert.equal(target.old, 1, '★ 旧接线对这条确实抓到 1 条（回归基线）');
        assert.ok(target.neo >= 1, `★★ 新接线对这条必须 ≥1 条，实际 ${target.neo} 条`);
    });
});
