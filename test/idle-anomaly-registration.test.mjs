/**
 * 2026-12-07：把「空转拦截（已停下）」这条异常提醒**登记进归类白名单**，
 * 并补上验收员挑出的那条测试缺口（红条：归属为空的老数据仍然显示）。
 *
 * ★ 为什么要有这个文件：独立验收核出 —— 记录写进了账本、红条也读得到（走账本原始条目那条路），
 *   但**归约那一步不认这个 check** ⇒ 面板「异常提醒」分组与 goal_debts 里都读不到它。
 *   这几条断言把「必须登记」钉死：以后谁把这一行删掉，整仓测试立刻变红。
 *
 * ★ 本文件**不写命名辅助函数**（本仓约定：测试里的辅助函数也会被图谱闸算成未授权的 fn_added）
 *   —— 一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    IDLE_INTERRUPT_CHECK_ID,
    isAnomalyDebt,
    reduceDebts,
    splitDebts,
    AUTO_CHECK_LABELS,
} from '../src/debts.js';
import { IDLE_INTERRUPT_CHECK_ID as INDEX_IDLE_ID } from '../src/index.js';
import { interruptRecordsForSession } from '../src/client.js';

test('★ 空转那条的 check id：两处常量必须永远相等（写入侧 index.js / 归类侧 debts.js）', () => {
    assert.equal(IDLE_INTERRUPT_CHECK_ID, 'idle-interrupted', '★ 归类侧常量值不许改（与前端红条白名单约定一致）');
    assert.equal(INDEX_IDLE_ID, IDLE_INTERRUPT_CHECK_ID, '★★ 写入侧与归类侧必须是同一个值 —— 不一致就等于没登记');
});

test('★ isAnomalyDebt：空转那条（类型留空 + check 是它）必须被认成异常提醒', () => {
    assert.equal(
        isAnomalyDebt({ type: '', check: IDLE_INTERRUPT_CHECK_ID, content: '空转被拦截（这一轮已经停下来了）' }),
        true,
        '★★ 不登记的话，这条既不算异常提醒、又因类型留空被整条丢掉',
    );
});

test('★ reduceDebts：空转那条不许在归约层被丢掉，必须归成 anomaly', () => {
    const reduced = reduceDebts([
        { kind: 'owe', at: 1, debt: { id: 'd-idle', type: '', check: IDLE_INTERRUPT_CHECK_ID, content: '空转被拦截', evidence: 'idle-guard', status: 'open' } },
    ]);
    const one = reduced.find((debt) => debt && debt.id === 'd-idle');
    assert.ok(one, '★★ 归约后必须还找得到它（以前 type===空 ⇒ 整条 continue 掉）');
    assert.equal(one.type, 'anomaly', '★★ 必须归成异常提醒（不是欠账）');
});

test('★ splitDebts：空转那条要进「异常提醒」那一组（面板那个分组才看得到）', () => {
    const reduced = reduceDebts([
        { kind: 'owe', at: 1, debt: { id: 'd-idle', type: '', check: IDLE_INTERRUPT_CHECK_ID, content: '空转被拦截', evidence: 'idle-guard', status: 'open' } },
    ]);
    const split = splitDebts(reduced);
    assert.equal(
        Array.isArray(split.anomalies) ? split.anomalies.length : -1,
        1,
        '★★ 面板「异常提醒」分组里必须有一条',
    );
});

test('★ AUTO_CHECK_LABELS：空转那条要有一句人话标签（面板上看得懂）', () => {
    const label = AUTO_CHECK_LABELS[IDLE_INTERRUPT_CHECK_ID];
    assert.equal(typeof label, 'string', '★★ 标签必须是字符串');
    assert.ok(label.trim() !== '', '★★ 标签不许是空串');
});

test('★★ 红条：归属为空的老数据**仍然显示**（验收员挑出的缺口：以前没有任何测试钉住它）', () => {
    const kept = interruptRecordsForSession(
        [{ id: 'old-1', check: 'loop-interrupted', content: '老数据', at: 1, status: 'open', sessionId: '' }],
        'sess-main',
    );
    assert.equal(kept.length, 1, '★★ 读不到归属时**不许把告警吞掉**（宁可多显示一条，也不能让用户以为没被拦过）');
    assert.equal(kept[0].id, 'old-1');
});

test('★ 红条：别的会话（子代理）的记录仍然被丢掉（用户口径：只通知主代理，不弹前端）', () => {
    const kept = interruptRecordsForSession(
        [{ id: 'sub-1', check: 'loop-interrupted', content: '子代理那条', at: 2, status: 'open', sessionId: 'sess-sub' }],
        'sess-main',
    );
    assert.equal(kept.length, 0, '★ 子代理的打断不许出现在用户红条上');
});

// ── t76〈诊断日志封顶〉：sentinel 审计写失败 ⇒ 判定照常（诊断路径不许连累判定逻辑）──────────────

test('★★ t76〈诊断日志封顶〉：sentinel 审计写不进去（审计文件被占成目录）⇒ 不抛、判定照常返回', async () => {
    const { createDetectRuntime } = await import('../src/detect-runtime.js');
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-t76-audit-'));
    try {
        // ★ 让审计**写不进去**：把审计文件占成一个目录（追加会 EISDIR）。
        fs.mkdirSync(path.join(dir, 'sentinel', 'audit.jsonl'), { recursive: true });
        const runtime = createDetectRuntime({
            stateDir: dir,
            mode: 'active',
            idleEnabled: false,
            logger: { debug() {}, info() {}, warn() {}, error() {} },
        });
        runtime.onUserMessage({ sessionId: 's-t76-1', turn: 1, decision: { messages: [{ role: 'user', content: '帮我把周报发给张三' }] } });
        const decision = runtime.onTurnEnd({ sessionId: 's-t76-1', turn: { id: '1' } });
        assert.ok(decision && typeof decision === 'object', '★★ 审计写失败也要照常返回判定（不许抛）');
        assert.equal(decision.sessionId, 's-t76-1', '★★ 判定对象照常');
        assert.equal(decision.injected, true, '★★ 审计写失败不许影响 sentinel 判定（消息提醒那条路照常注入）');
        assert.ok(String(decision.text ?? '').includes('周报'), '★★ 注入文本照常');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ t76〈诊断日志封顶〉：sentinel 审计写不进去 ⇒ 连跑两回合只报 1 条 warn（不许每回合刷屏）', async () => {
    const { createDetectRuntime } = await import('../src/detect-runtime.js');
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const warns = [];
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-t76-warn-once-'));
    try {
        // ★ 让审计**写不进去**：把 sentinel 目录占成一个文件（建目录必然失败）。
        fs.writeFileSync(path.join(dir, 'sentinel'), 'not a directory', 'utf8');
        const runtime = createDetectRuntime({
            stateDir: dir,
            mode: 'active',
            idleEnabled: false,
            logger: { debug() {}, info() {}, warn(...args) { warns.push(args.join(' ')); }, error() {} },
        });
        // ★ 连跑两回合（一回合要写两行审计 ⇒ 不加闸的话每回合刷 2 条）。
        for (const turn of [1, 2]) {
            runtime.onUserMessage({
                sessionId: 's-t76-warn-1',
                turn,
                decision: { messages: [{ role: 'user', content: '帮我把周报发给张三' }] },
            });
            runtime.onTurnEnd({ sessionId: 's-t76-warn-1', turn: { id: String(turn) } });
        }
        const auditWarns = warns.filter((text) => text.includes('审计写失败'));
        assert.equal(auditWarns.length, 1, '★★ 连跑两回合只报 1 条审计 warn（不许每回合刷屏）：' + warns.join(' | '));
        assert.ok(auditWarns[0].includes('不抛'), '★ warn 要说清不抛、不影响判定');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ t96：写入口模块不可用 ⇒ detect-runtime 连跑两回合只报 1 条 warn（注入式，不走 mkdir 那条路）', async () => {
    const { createDetectRuntime } = await import('../src/detect-runtime.js');
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const warns = [];
    let broken = true;
    let loads = 0;
    // ★ 注入一个**加载失败**的写入口模块（目录是好的 ⇒ 走的是链式 catch 那条路，不是 mkdir 那条）。
    const loader = () => {
        loads += 1;
        if (broken) return Promise.reject(new Error('写入口模块不可用'));
        return import('../src/' + 'state-' + 'route.js');
    };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-t96-audit-'));
    try {
        const runtime = createDetectRuntime({
            stateDir: dir,
            mode: 'active',
            idleEnabled: false,
            logger: { debug() {}, info() {}, warn(...args) { warns.push(args.join(' ')); }, error() {} },
            logModuleLoader: loader,
        });
        // ★ 连跑两回合（一回合两行审计 ⇒ 没有闸的话每回合 2 条）。
        for (const turn of [1, 2]) {
            runtime.onUserMessage({
                sessionId: 's-t96-1',
                turn,
                decision: { messages: [{ role: 'user', content: '帮我把周报发给张三' }] },
            });
            runtime.onTurnEnd({ sessionId: 's-t96-1', turn: { id: String(turn) } });
            await runtime.flushAudit();
        }
        const auditWarns = warns.filter((text) => text.includes('审计写失败'));
        assert.equal(auditWarns.length, 1, '★★ 写入口模块不可用 ⇒ 连跑两回合只报 1 条 warn：' + warns.join(' | '));
        assert.ok(loads >= 2, '★★ 失败后第二次调用必须重新加载（缓存要置回 null）：loads=' + loads);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ t76〈诊断日志封顶〉：sentinel 审计走唯一写入口（appendBoundedLine），不再无上限追加', async () => {
    const fs = await import('node:fs');
    const source = fs.readFileSync(new URL('../src/detect-runtime.js', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /appendFileSync/, '★★ 审计不许再用无上限的同步追加');
    assert.match(source, /appendBoundedLine/, '★★ 必须走 state-route.js 的唯一写入口');
    const { LOG_MAX_BYTES, LOG_KEEP_FILES } = await import('../src/state-route.js');
    assert.equal(LOG_MAX_BYTES, 10 * 1024 * 1024, '★★ 单文件封顶 10MB');
    assert.equal(LOG_KEEP_FILES, 3, '★★ 轮转保留 3 份');
});
