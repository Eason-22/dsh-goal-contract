/**
 * sentinel 诊断审计写入失败时的韧性（原 idle-anomaly-registration 的 t76/t96 部分）。
 *
 * 2026-12-19 v4：空转不再写「idle-interrupted / loop-interrupted」异常提醒，旧 idle 异常登记用例随功能退场；
 * 保留的是「诊断日志写失败不许连累判定」：
 *   · 审计文件写不进去（占成目录）⇒ onTurnEnd 不抛，判定照常（仍能产出 v4 空转软提醒）；
 *   · 审计写失败连跑两回合只报 1 条 warn（不刷屏）；
 *   · 写入口模块不可用 ⇒ 同样只报 1 条 warn，缓存置回 null 后重试加载；
 *   · 审计只走 appendBoundedLine 唯一写入口，不再无上限 appendFileSync。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { idleSoftText } from '../src/round-control-soft.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/sentinel-audit-resilience.test.mjs' });

test('★★ t76〈诊断日志封顶〉：sentinel 审计写不进去（审计文件被占成目录）⇒ 不抛，v4 空转判定照常产出软提醒', async () => {
    const { createDetectRuntime } = await import('../src/detect-runtime.js');
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-t76-audit-'));
    try {
        fs.mkdirSync(path.join(dir, 'sentinel', 'audit.jsonl'), { recursive: true });
        const runtime = createDetectRuntime({
            stateDir: dir,
            mode: 'active',
            logger: { debug() {}, info() {}, warn() {}, error() {} },
        });
        // 第 1 回合：用户发话 + 模型有答复（不是空转）。
        runtime.onUserMessage({ sessionId: 's-t76-1', turn: 1, decision: { messages: [{ role: 'user', content: '帮我把周报发给张三' }] } });
        let decision = runtime.onTurnEnd({ sessionId: 's-t76-1', turn: { id: '1' } });
        assert.ok(decision && typeof decision === 'object', '★★ 审计写失败也要照常返回判定（不许抛）');
        assert.equal(decision.sessionId, 's-t76-1', '★★ 判定对象照常');
        assert.equal(decision.text, '', '★ v4 不再有「未处理消息」提醒');
        assert.equal(decision.injected, false);

        // 之后连续无推进回合：即使审计写不进去，判定仍会走到 idle 并只产一次 v4 空转软提醒。
        const emitted = [];
        for (let turn = 2; turn <= 16; turn += 1) {
            runtime.onUserMessage({ sessionId: 's-t76-1', turn, decision: { messages: [] } });
            runtime.onToolCall({ sessionId: 's-t76-1', name: 'ops_grep', args: { pattern: 'x' } }, { content: '同样的报错', isError: true });
            decision = runtime.onTurnEnd({ sessionId: 's-t76-1', turn: { id: String(turn) } });
            assert.ok(decision && typeof decision === 'object', '每回合判定都照常返回');
            if (decision.idleReminder !== '') emitted.push(turn);
            assert.equal(decision.idle?.stop, false, 'v4 空转永不停轮');
            assert.equal(decision.idle?.stopText ?? '', '');
        }
        assert.equal(emitted.length, 1, '★ 连续空转段只产一次软提醒（审计写失败不影响判定）：' + emitted.join(','));
        assert.equal(runtime && typeof runtime.onTurnEnd, 'function');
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
        fs.writeFileSync(path.join(dir, 'sentinel'), 'not a directory', 'utf8');
        const runtime = createDetectRuntime({
            stateDir: dir,
            mode: 'active',
            logger: { debug() {}, info() {}, warn(...args) { warns.push(args.join(' ')); }, error() {} },
        });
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
            logger: { debug() {}, info() {}, warn(...args) { warns.push(args.join(' ')); }, error() {} },
            logModuleLoader: loader,
        });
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
