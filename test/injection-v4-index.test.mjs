/**
 * injection-v4-index: 2026-12-19 v4 injection rework — index.js wiring + rules.js guards.
 *
 * Covers:
 *  - rules.js: only 6 event toggle classes, internal class round-control allowed,
 *    old classes/removed dead exports gone.
 *  - injectWithAudit: internal class bypasses old toggles and still audits;
 *    retained classes still respect toggles.
 *  - v2 config: legacy 6/5/50/3 migration, partial patch merge, strict invalid rejection,
 *    disk roundtrip version 2, apply/service integration.
 *  - toolFail/loop: post-execute record -> next pre-step soft reminder only, no deny/cancel,
 *    no red anomaly, independent switches, consumed once.
 *  - textRepeat / shortfall: unified class round-control, v4 wording, soft gates.
 *  - cleanup source guards + waiting-human disarm still present.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as RULES from '../src/rules.js';
import {
    apply,
    injectWithAudit,
    buildTextRepeatSoftWarningNote,
    normalizeRoundControlConfig,
    migrateLegacyStuckConfig,
    mergeRoundControlPatch,
    readStuckOverride,
    writeStuckOverride,
    ROUND_CONTROL_DEFAULT_CONFIG,
} from '../src/index.js';
import { flushBoundedAppends } from '../src/state-route.js';
import {
    ROUND_CONTROL_SOFT_CLASS,
    toolFailSoftText,
    loopSoftText,
    idleSoftText,
    textRepeatWarningSoftText,
    textRepeatBrokenSoftText,
} from '../src/round-control-soft.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/injection-v4-index.test.mjs' });

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const INDEX_SRC = fs.readFileSync(path.join(ROOT, 'src', 'index.js'), 'utf8');
const RULES_SRC = fs.readFileSync(path.join(ROOT, 'src', 'rules.js'), 'utf8');

const stripComments = (source) => source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');

const quiet = { info() {}, warn() {}, debug() {}, error() {} };

const makeTempDir = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

const boot = (stateDir, config = {}) => {
    const handlers = new Map();
    let routeHandler = null;
    const ctx = {
        logger: quiet,
        provide: () => {},
        get: () => null,
        reflect: { get: () => undefined },
        inject: (_deps, cb) => cb({
            tools: { register: () => () => {}, guard: () => () => {} },
            webServer: {
                register: (arg) => {
                    if (arg && typeof arg === 'object' && typeof arg.handler === 'function') routeHandler = arg.handler;
                    else if (typeof arg === 'function') routeHandler = arg;
                    return () => {};
                },
            },
            effect: () => {},
        }),
        on: (event, handler) => {
            const list = handlers.get(event) ?? [];
            list.push(handler);
            handlers.set(event, list);
            return () => {};
        },
    };
    const service = apply(ctx, { stateDir, ...config });
    return { handlers, service, routeHandler };
};

const fire = async (handlers, event, ...args) => {
    const list = handlers.get(event) ?? [];
    const out = [];
    for (const handler of list) out.push(await handler(...args));
    return out;
};

const userDecision = () => ({
    messages: [{
        role: 'user',
        source: { kind: 'user' },
        content: [{ type: 'text', text: '继续' }],
    }],
});

const preStep = async (handlers, sessionId, turn = 1) => {
    const payload = { agent: { session: { id: sessionId } }, turn };
    const list = handlers.get('agent/pre-step') ?? [];
    assert.ok(list.length > 0, 'agent/pre-step handler must be registered');
    // The plugin registers one pre-step waterfall handler; its next() supplies the decision.
    return list[0](payload, async () => userDecision());
};

const injectedSystemTexts = (decision) => (Array.isArray(decision?.messages) ? decision.messages : [])
    .filter((message) => message?.source?.kind === 'system')
    .map((message) => (Array.isArray(message?.content)
        ? message.content.map((part) => String(part?.text ?? '')).join('')
        : String(message?.content ?? '')));

const readAuditRows = async (dir) => {
    await flushBoundedAppends();
    const file = path.join(dir, 'injections.jsonl');
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, 'utf8').split('\n').map((line) => line.trim()).filter(Boolean).map((line) => JSON.parse(line));
};

const failedResult = (message) => ({
    content: [{ type: 'text', text: `Error: ${message}` }],
    isError: true,
});

const okResult = (text) => ({
    content: [{ type: 'text', text }],
    isError: false,
});

// ══ 1. rules.js ══════════════════════════════════════════════════════════════
test('rules: only 6 retained event classes + internal round-control; dead exports removed', () => {
    const expected = [
        'subagent-interrupt',
        'recall',
        'closing-list',
        'milestone-reminder',
        'goal-create-reminder',
        'goal-ask-followup',
    ];
    assert.deepEqual([...RULES.INJECTION_TOGGLE_CLASSES], expected);
    assert.deepEqual(Object.keys(RULES.INJECTION_TOGGLE_DEFAULTS).sort(), [...expected].sort());
    for (const key of expected) assert.equal(RULES.INJECTION_TOGGLE_DEFAULTS[key], true);
    assert.deepEqual([...RULES.INJECTION_INTERNAL_CLASSES], ['round-control']);
    assert.equal(RULES.injectionToggleEnabled({}, 'round-control'), true);
    assert.equal(RULES.injectionToggleEnabled({ 'round-control': false }, 'round-control'), true);
    assert.equal(RULES.injectionToggleEnabled({ recall: false }, 'recall'), false);
    assert.equal(RULES.injectionToggleEnabled({}, 'repeat-soft'), false);
    assert.equal(RULES.injectionToggleEnabled({}, 'idle-guard'), false);
    assert.equal(RULES.injectionToggleEnabled({}, 'unknown-class'), false);
    assert.equal(RULES.ABSENCE_WORDING_MIN_ROUNDS, 2);
    for (const gone of [
        'INJECTION_CLASSES_REMOVED',
        'buildSessionStatusLine',
        'SESSION_STATUS_LINE_MAX',
        'injectionClassOfDetectKind',
        'GOAL_ASK_EVERY_TURN_REMINDER',
        'GOAL_ASK_EVERY_TURN_REMINDER_PRESENT',
        'goalAskEveryTurnReminderFor',
    ]) {
        assert.equal(Object.prototype.hasOwnProperty.call(RULES, gone), false, `${gone} must be removed`);
    }
});

// ══ 2. injectWithAudit ═══════════════════════════════════════════════════════
test('injectWithAudit: internal round-control ignores old toggles and still audits; recall respects toggle', async () => {
    const dir = makeTempDir('dsh-v4-inject-');
    try {
        const decision = userDecision();
        const out = injectWithAudit(decision, {
            stateDir: dir,
            sessionId: 's-audit',
            turn: 1,
            toggles: { 'round-control': false, 'repeat-soft': false, recall: false },
            className: 'round-control',
            text: '【轮次控制 · 软提示】test',
            reason: '轮次控制 · 软提示（工具连续同错，事件触发）',
        });
        assert.equal(out.injected, true);
        assert.equal(out.decision.messages.length, 2);
        assert.equal(out.decision.messages[1].content[0].text, '【轮次控制 · 软提示】test');
        const recallOut = injectWithAudit(decision, {
            stateDir: dir,
            sessionId: 's-audit',
            turn: 2,
            toggles: { recall: false },
            className: 'recall',
            text: 'should not inject',
            reason: 'test recall',
        });
        assert.equal(recallOut.injected, false);
        assert.equal(recallOut.decision, decision);
        const rows = await readAuditRows(dir);
        assert.equal(rows.length, 2);
        assert.equal(rows[0].class, 'round-control');
        assert.equal(rows[0].injected, true);
        assert.equal(rows[0].chars, Array.from('【轮次控制 · 软提示】test').length);
        assert.equal(rows[1].class, 'recall');
        assert.equal(rows[1].injected, false);
        assert.equal(rows[1].chars, 0);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ══ 3. v2 config ═════════════════════════════════════════════════════════════
test('config v2: legacy 6/5/50 migrates (shortfall dropped); partial patch merges; invalid rejected; disk version 2; idle-rhythm enabled migrates', () => {
    const legacy = {
        enabled: true,
        threshold: 3,
        action: 'research-after',
        sameTurnMax: 6,
        sameTurnAction: 'research-docs',
        shortfall: { threshold: 3 },
        interrupt: {
            toolFail: { enabled: true, max: 6 },
            loop: { enabled: true, max: 5 },
            textRepeat: { enabled: true, max: 50 },
        },
    };
    const migrated = migrateLegacyStuckConfig(legacy);
    assert.deepEqual(migrated, {
        version: 2,
        soft: {
            toolFail: { enabled: true, max: 6 },
            loop: { enabled: true, max: 5 },
            textRepeat: { enabled: true },
            idle: { enabled: true },
        },
        hard: { textRepeat: { enabled: true, max: 50 } },
    });
    assert.equal(Object.prototype.hasOwnProperty.call(migrated.soft, 'shortfall'), false);
    const merged = mergeRoundControlPatch(migrated, { soft: { loop: { max: 4 }, idle: { enabled: false } } });
    assert.equal(merged.soft.loop.max, 4);
    assert.equal(merged.soft.idle.enabled, false);
    assert.equal(merged.soft.toolFail.max, 6);
    assert.equal(merged.hard.textRepeat.max, 50);
    assert.equal(mergeRoundControlPatch(migrated, { soft: { loop: { max: 9 } } }), null);
    assert.equal(mergeRoundControlPatch(migrated, { hard: { textRepeat: { max: 0 } } }), null);
    assert.equal(mergeRoundControlPatch(migrated, { soft: { toolFail: { enabled: 'yes' } } }), null);
    const ignored = mergeRoundControlPatch(migrated, { enabled: false, interrupt: { loop: { max: 1 } }, soft: { shortfall: { max: 5 } } });
    assert.equal(ignored.soft.loop.max, 5);
    assert.equal(Object.prototype.hasOwnProperty.call(ignored.soft, 'shortfall'), false);
    assert.equal(mergeRoundControlPatch(migrated, { hard: { textRepeat: { max: 101 } } }), null);

    const dir = makeTempDir('dsh-v4-config-');
    try {
        assert.equal(writeStuckOverride(dir, migrated), true);
        const disk = JSON.parse(fs.readFileSync(path.join(dir, 'stuck-config.json'), 'utf8'));
        assert.equal(disk.version, 2);
        assert.equal(disk.soft.toolFail.max, 6);
        assert.equal(disk.soft.loop.max, 5);
        assert.equal(disk.hard.textRepeat.max, 50);
        assert.equal(Object.prototype.hasOwnProperty.call(disk.soft, 'shortfall'), false);
        assert.deepEqual(readStuckOverride(dir), migrated);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }

    const legacyDir = makeTempDir('dsh-v4-config-legacy-');
    try {
        fs.writeFileSync(path.join(legacyDir, 'stuck-config.json'), JSON.stringify(legacy), 'utf8');
        fs.writeFileSync(path.join(legacyDir, 'idle-rhythm.json'), JSON.stringify({ rhythm: 'r4-hint2-stop6', enabled: false }), 'utf8');
        const read = readStuckOverride(legacyDir);
        assert.equal(read.version, 2);
        assert.equal(read.soft.loop.max, 5);
        assert.equal(read.soft.idle.enabled, false);
    } finally {
        fs.rmSync(legacyDir, { recursive: true, force: true });
    }
});

test('apply: legacy stuck-config 6/5/50 loads as v2 via route; POST partial patch preserves values; invalid -> 400', async () => {
    const dir = makeTempDir('dsh-v4-apply-config-');
    try {
        fs.writeFileSync(path.join(dir, 'stuck-config.json'), JSON.stringify({
            enabled: true,
            shortfall: { threshold: 3 },
            interrupt: {
                toolFail: { enabled: true, max: 6 },
                loop: { enabled: true, max: 5 },
                textRepeat: { enabled: true, max: 50 },
            },
        }), 'utf8');
        const { handlers, service, routeHandler } = boot(dir);
        assert.ok(typeof routeHandler === 'function', 'state route handler must be captured');
        assert.equal(service.stuckConfig.version, 2);
        assert.equal(service.stuckConfig.soft.toolFail.max, 6);
        assert.equal(service.stuckConfig.soft.loop.max, 5);
        assert.equal(service.stuckConfig.hard.textRepeat.max, 50);
        assert.equal(Object.prototype.hasOwnProperty.call(service.stuckConfig.soft, 'shortfall'), false);
        const callRoute = async (method, url, body) => {
            let text = '';
            const res = { statusCode: 0, setHeader() {}, end(payload) { text = payload; return this; } };
            await routeHandler({
                method,
                url,
                headers: { host: '127.0.0.1:52063', origin: 'http://127.0.0.1:52063' },
                body: body === undefined ? undefined : JSON.stringify(body),
            }, res);
            return { status: res.statusCode, body: JSON.parse(text) };
        };
        const ok = await callRoute('POST', '/api/dsh-goal-contract/stuck-config', { soft: { toolFail: { enabled: false }, loop: { max: 4 } } });
        assert.equal(ok.status, 200);
        assert.equal(ok.body.ok, true);
        assert.equal(ok.body.stuck.version, 2);
        assert.equal(ok.body.stuck.soft.toolFail.enabled, false);
        assert.equal(ok.body.stuck.soft.loop.max, 4);
        assert.equal(ok.body.stuck.hard.textRepeat.max, 50);
        assert.equal(Object.prototype.hasOwnProperty.call(ok.body.stuck.soft, 'shortfall'), false);
        const disk = JSON.parse(fs.readFileSync(path.join(dir, 'stuck-config.json'), 'utf8'));
        assert.equal(disk.version, 2);
        assert.equal(disk.soft.loop.max, 4);
        assert.equal(Object.prototype.hasOwnProperty.call(disk.soft, 'shortfall'), false);
        const bad = await callRoute('POST', '/api/dsh-goal-contract/stuck-config', { soft: { loop: { max: 99 } } });
        assert.equal(bad.status, 400);
        const empty = await callRoute('POST', '/api/dsh-goal-contract/stuck-config', {});
        assert.equal(empty.status, 200);
        assert.equal(empty.body.stuck.soft.loop.max, 4);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ══ 4. toolFail / loop wiring ═════════════════════════════════════════════════
test('toolFail: 3 same errors -> one soft reminder on next pre-step; no deny/cancel; consumed once; audit class round-control', async () => {
    const dir = makeTempDir('dsh-v4-toolfail-');
    try {
        writeStuckOverride(dir, { soft: { toolFail: { enabled: true, max: 3 }, loop: { enabled: false } } });
        const { handlers, service } = boot(dir);
        const sid = 's-toolfail';
        let cancelled = 0;
        const exec = {
            name: 'write',
            args: { file_path: 'C:/tmp/a.txt' },
            agent: { id: sid, session: { id: sid }, cancel: () => { cancelled += 1; } },
        };
        const fail = failedResult('EACCES: permission denied, open "C:/tmp/a.txt"');
        for (let i = 0; i < 3; i += 1) await fire(handlers, 'tools/post-execute', exec, fail, async () => undefined);

        // pre-execute must not deny or cancel
        const pre = await fire(handlers, 'tools/pre-execute', exec, async () => undefined);
        for (const r of pre) {
            assert.equal(r?.kind === 'deny' && String(r?.reason ?? '').includes('轮次控制'), false);
        }
        assert.equal(cancelled, 0);

        const out = await preStep(handlers, sid, 1);
        const texts = injectedSystemTexts(out);
        assert.deepEqual(texts, [toolFailSoftText({ toolName: 'write', count: 3 })]);
        assert.match(texts[0], /^【轮次控制 · 软提示】/);

        const rows = await readAuditRows(dir);
        const roundRows = rows.filter((row) => row.class === 'round-control');
        assert.equal(roundRows.length, 1);
        assert.equal(roundRows[0].injected, true);
        assert.equal(roundRows[0].reason, '轮次控制 · 软提示（工具连续同错，事件触发）');

        // consumed once: next pre-step has no soft reminder or new audit row
        const out2 = await preStep(handlers, sid, 2);
        assert.deepEqual(injectedSystemTexts(out2), []);
        const rows2 = await readAuditRows(dir);
        assert.equal(rows2.filter((row) => row.class === 'round-control').length, 1);
        // no red anomaly records written for toolFail (no tool-fail-interrupted debt)
        const debts = await service.debts.list(sid);
        assert.equal(debts.some((one) => ['tool-fail-interrupted', 'loop-interrupted'].includes(String(one?.check ?? ''))), false);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('toolFail disabled: record still runs but no reminder/audit; loop is independent and injects next pre-step', async () => {
    const dir = makeTempDir('dsh-v4-loop-');
    try {
        writeStuckOverride(dir, { soft: { toolFail: { enabled: false, max: 3 }, loop: { enabled: true, max: 2 } } });
        const { handlers } = boot(dir);
        const sid = 's-loop';
        for (let i = 0; i < 3; i += 1) {
            const execFail = { name: 'write', args: { file_path: `C:/tmp/b${i}.txt` }, agent: { id: sid, session: { id: sid } } };
            await fire(handlers, 'tools/post-execute', execFail, failedResult('same error'), async () => undefined);
        }
        assert.deepEqual(injectedSystemTexts(await preStep(handlers, sid, 1)), []);
        assert.equal((await readAuditRows(dir)).filter((row) => row.class === 'round-control').length, 0);

        const sid2 = 's-loop-ok';
        const execRead = { name: 'read', args: { file_path: 'C:/tmp/c.txt' }, agent: { id: sid2, session: { id: sid2 } } };
        for (let i = 0; i < 2; i += 1) await fire(handlers, 'tools/post-execute', execRead, okResult('same output'), async () => undefined);
        const out = await preStep(handlers, sid2, 1);
        assert.deepEqual(injectedSystemTexts(out), [loopSoftText({ toolName: 'read', count: 2 })]);
        const rows = await readAuditRows(dir);
        const roundRows = rows.filter((row) => row.class === 'round-control');
        assert.equal(roundRows.length, 1);
        assert.equal(roundRows[0].reason, '轮次控制 · 软提示（循环检测，事件触发）');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('toolFail and loop hitting the same call emits a single toolFail reminder (priority toolFail)', async () => {
    const dir = makeTempDir('dsh-v4-both-');
    try {
        writeStuckOverride(dir, { soft: { toolFail: { enabled: true, max: 3 }, loop: { enabled: true, max: 3 } } });
        const { handlers } = boot(dir);
        const sid = 's-both';
        const exec = { name: 'write', args: { file_path: 'C:/tmp/d.txt' }, agent: { id: sid, session: { id: sid } } };
        for (let i = 0; i < 3; i += 1) await fire(handlers, 'tools/post-execute', exec, failedResult('same'), async () => undefined);
        const out = await preStep(handlers, sid, 1);
        assert.deepEqual(injectedSystemTexts(out), [toolFailSoftText({ toolName: 'write', count: 3 })]);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('shortfall retired: index/rules no longer wire or configure legacy shortfall reminders', () => {
    const clean = stripComments(INDEX_SRC);
    for (const gone of [
        'injectShortfallReminder',
        'injectShortfallModelReminder',
        'createShortfallWiring',
        'shortfallWiringOf',
        'setShortfallWiring',
        'resolveShortfallThreshold',
        'readShortfallSeen',
        'writeShortfallSeen',
        'scheduleShortfallModelJudge',
        'judgeShortfallBatch',
        'selfAcceptReminderText',
        'shortfallNoticeText',
        'shortfallWiring',
        'shortfallThreshold',
        'softShortfallEnabled',
        'soft?.shortfall',
        'soft.shortfall',
    ]) {
        assert.equal(clean.includes(gone), false, `live index code must not contain ${gone}`);
    }
    assert.equal(Object.prototype.hasOwnProperty.call(ROUND_CONTROL_DEFAULT_CONFIG.soft, 'shortfall'), false);
    assert.deepEqual(Object.keys(ROUND_CONTROL_DEFAULT_CONFIG.soft).sort(), ['idle', 'loop', 'textRepeat', 'toolFail']);
    const cleanRules = stripComments(RULES_SRC);
    assert.equal(cleanRules.includes('shortfall'), false);
});

// ══ 5. textRepeat / shortfall ════════════════════════════════════════════════
test('textRepeat: warning/broken text delegate to v4 factories; injection uses unified class, no repeat-* class in src', () => {
    assert.equal(
        buildTextRepeatSoftWarningNote({ count: 5, limit: 10 }),
        textRepeatWarningSoftText({ count: 5, limit: 10 }),
    );
    assert.match(buildTextRepeatSoftWarningNote({ count: 5, limit: 10 }), /^【轮次控制 · 软提示】/);
    assert.match(textRepeatBrokenSoftText({ count: 10 }), /^【轮次控制 · 软提示】/);
    const clean = stripComments(INDEX_SRC);
    assert.equal(clean.includes('repeat-correction'), false);
    assert.equal(clean.includes('repeat-soft'), false);
    assert.equal(clean.includes('buildTextRepeatSoftWarningNote'), true);
    assert.equal(clean.includes('textRepeatBrokenSoftText'), true);
    assert.equal(clean.includes('soft?.textRepeat?.enabled'), true);
});

// ══ 6. cleanup / source guards ═══════════════════════════════════════════════
test('index.js live code retired old injection/stop/stuck/write-lock paths; retained paths remain', () => {
    const clean = stripComments(INDEX_SRC);
    for (const gone of [
        'judgeInterruptCall',
        'stopTurnOnInterrupt',
        'interruptDenyText',
        'noteInterruptAnomaly',
        'handleSentinelIdleStop',
        'WAITING_HUMAN_STOP_MESSAGE',
        'idleNoticePending',
        'takeIdleNotice',
        'IDLE_STOP_MESSAGE',
        'session-status-line',
        'className: \'pending-question\'',
        'className: \'task-notice\'',
        'className: \'idle-guard\'',
        'className: \'detector-notice\'',
        'className: \'unhandled-message\'',
        'pendingBriefs',
        'sweepWriteLocks',
        'createLockStore',
        'acquireWriteLock',
        'writeLocks',
        'detectStuck',
        'stuckInstruction',
        'detectRepetition',
        'LEGACY_SIGNATURE_JUDGE',
        'buildSessionStatusLine',
        'injectionClassOfDetectKind',
        'captureText',
        'promiseTip',
    ]) {
        assert.equal(clean.includes(gone), false, `live code must not contain ${gone}`);
    }
    // retained paths still present
    for (const kept of [
        "className: 'recall'",
        "className: 'closing-list'",
        "className: 'subagent-interrupt'",
        'MILESTONE_REMINDER_CLASS',
        'GOAL_CREATE_REMINDER_CLASS',
        'GOAL_ASK_FOLLOWUP_CLASS',
        'idleSoftText()',
        'pendingIdleSoft',
        'pendingRoundControlSoft',
        'ROUND_CONTROL_SOFT_CLASS',
        'disarmNativeGoal',
    ]) {
        assert.equal(INDEX_SRC.includes(kept), true, `index must still contain ${kept}`);
    }
    // idle: runSentinelTurnEnd only judges & returns wait signals; disarm lives in the turn-stopping
    // settle step (settleNativeGoalWaitPause) so it never runs mid-turn/pre-step.
    const sentinelStart = INDEX_SRC.indexOf('const runSentinelTurnEnd =');
    const sentinelEnd = INDEX_SRC.indexOf('const service = createGoalContractService', sentinelStart);
    assert.ok(sentinelStart > 0 && sentinelEnd > sentinelStart);
    const sentinelBlock = INDEX_SRC.slice(sentinelStart, sentinelEnd);
    assert.equal(sentinelBlock.includes('disarmNativeGoal'), false);
    assert.equal(sentinelBlock.includes('handleSentinelIdleStop'), false);
    assert.equal(sentinelBlock.includes('idleReminder'), true);
    assert.equal(INDEX_SRC.includes('settleNativeGoalWaitPause'), true, '回合收尾走停等判定（纯等待用户时暂停原生目标）');
    assert.equal(INDEX_SRC.includes('pauseNativeGoalForUserWait'), true, '停等动作走统一暂停函数');
    assert.equal(INDEX_SRC.includes('resumeNativeGoalAfterUserReply'), true, '用户回话后恢复原生目标自动续跑');
    // text repeat old side-path gone
    assert.equal(clean.includes('interruptOnTextRepeat'), false);
    assert.equal(clean.includes('detectAssistantTextRepeat'), false);
});

test('rules.js live code has no retired classes or removed dead symbols', () => {
    const clean = stripComments(RULES_SRC);
    for (const gone of [
        'INJECTION_CLASSES_REMOVED',
        'GOAL_ASK_EVERY_TURN_REMINDER',
        'goalAskEveryTurnReminderFor',
        'buildSessionStatusLine',
        'SESSION_STATUS_LINE_MAX',
        'injectionClassOfDetectKind',
        "'repeat-correction'",
        "'repeat-soft'",
        "'idle-guard'",
        "'detector-notice'",
        "'unhandled-message'",
        "'session-status-line'",
        "'pending-question'",
        "'task-notice'",
    ]) {
        assert.equal(clean.includes(gone), false, `rules live code must not contain ${gone}`);
    }
    for (const kept of ['INJECTION_TOGGLE_CLASSES', 'INJECTION_INTERNAL_CLASSES', 'buildClosingList', 'normalizeInjectionAudit']) {
        assert.equal(clean.includes(kept), true);
    }
});
