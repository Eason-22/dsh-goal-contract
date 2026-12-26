/**
 * 目标创建提醒（goal-create-reminder）—— 纯逻辑模块测试（2026-12-17 rev2 口径）。
 *
 * 钉住用户修订后的口径：
 *   · 文案逐码点等于用户定稿（210 码点）：条件式（已确认实施方案才建目标；讨论/查资料/小活不建）；
 *   · turn 键只认宿主给出的正整数字 turn；缺失 / 非整数 / 非正数 → ''（不猜奇偶 → 不注入）；
 *   · 到期只看：没有正在推进的目标（advancingGoalExists 显式 false）+ turn 为正偶数 + 该 turn 未处理（不注入 / 不抑制）；
 *     不看有没有动过手 / 交付证据 / 步数 / 冷却；
 *   · 状态白名单 3 键（旧版 deliverySeen / evidenceAt 一律丢弃）、坏形状与原型键降级；
 *   · 模块零本地依赖、不再导出交付证据判定。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as mod from '../src/goal-create-reminder.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/goal-create-reminder.test.mjs' });

// 独立字面量：逐字照用户 2026-12-17 定稿抄写，不从源码常量取值。
const EXPECTED_TEXT = '【目标创建提醒】如果你和用户已经确认了实施方案，且接下来是要落地并验收的多步任务，请先调用 goal_lifecycle({ action: "declare", objective: "这次要做成什么", milestones: [{ title: "做完能看见的结果" }] }) 建好目标、里程碑及对应验收，再动手；如果还在讨论方案、只是查资料或回答提问，或者只是简单改个文档这类小活，不用创建目标，忽略本条即可。';

// ── U1 常量与逐字文案 ────────────────────────────────────────────────────────

test('U1 常量：类名 / 状态文件名 / 文案逐码点等于独立字面量（210 码点）', () => {
    assert.equal(mod.GOAL_CREATE_REMINDER_CLASS, 'goal-create-reminder');
    assert.equal(mod.GOAL_CREATE_REMINDER_STATE_FILE, 'goal-create-reminder.json');
    assert.equal(mod.GOAL_CREATE_REMINDER_TEXT, EXPECTED_TEXT, '文案必须逐字一致（含标点 / 括号 / 空格，不拼接不改写）');
    assert.equal(Array.from(mod.GOAL_CREATE_REMINDER_TEXT).length, 210, '文案码点数 = 210');
    assert.ok(mod.GOAL_CREATE_REMINDER_TEXT.startsWith('【目标创建提醒】'));
    assert.equal(/\r|\n/u.test(mod.GOAL_CREATE_REMINDER_TEXT), false, '文案不含换行');
    // 语义钉住：不再用旧版催促句；明确包含「确认了实施方案」与「简单改个文档」两类分界。
    assert.equal(mod.GOAL_CREATE_REMINDER_TEXT.includes('检测到你已经开始动手干活了'), false, '不得保留旧催促句');
    assert.ok(mod.GOAL_CREATE_REMINDER_TEXT.includes('已经确认了实施方案'));
    assert.ok(mod.GOAL_CREATE_REMINDER_TEXT.includes('简单改个文档这类小活，不用创建目标'));
    // 判别力：改掉任一标点 / 空格，比较必须失败。
    assert.notEqual(mod.GOAL_CREATE_REMINDER_TEXT, EXPECTED_TEXT.replace('，', ','));
    assert.notEqual(mod.GOAL_CREATE_REMINDER_TEXT, EXPECTED_TEXT.replace('】如果', '】 如果'));
});

// ── U2 turn 键 ───────────────────────────────────────────────────────────────

test('U2 goalCreateReminderTurnKey：只认正整数字 turn；其余一律空串（不用 humanMark 兜底）', () => {
    assert.equal(mod.goalCreateReminderTurnKey({ turn: 3, humanMark: 'id:x' }), 'turn:3');
    assert.equal(mod.goalCreateReminderTurnKey({ turn: '3' }), 'turn:3');
    assert.equal(mod.goalCreateReminderTurnKey({ turn: ' 4 ' }), 'turn:4');
    assert.equal(mod.goalCreateReminderTurnKey({ turn: 2 }), 'turn:2');
    for (const badTurn of [0, -1, -2, 1.5, 2.5, null, undefined, 'abc', '', '   ', NaN, Infinity, -Infinity, true, false, [], [2], {}]) {
        assert.equal(
            mod.goalCreateReminderTurnKey({ turn: badTurn, humanMark: 'id:u-1' }),
            '',
            `turn=${String(badTurn)} 必须为空串（不再退真人消息标识）`,
        );
    }
    assert.equal(mod.goalCreateReminderTurnKey({ humanMark: 'id:u-1' }), '');
    assert.equal(mod.goalCreateReminderTurnKey({}), '');
    assert.equal(mod.goalCreateReminderTurnKey(), '');
    assert.equal(mod.goalCreateReminderTurnKey(null), '');
    assert.equal(mod.goalCreateReminderTurnKey(undefined), '');
});

// ── U3 到期真值表 ───────────────────────────────────────────────────────────

test('U3 goalCreateReminderDue：没有正在推进的目标（advancingGoalExists=false）+ 正偶数 turn + 该 turn 未处理；奇数 / 标志未知 / 无证据字段影响', () => {
    const due = (input) => mod.goalCreateReminderDue(input);
    // 双数轮且没有正在推进的目标（advancingGoalExists=false）、该 turn 未处理 → true（无需任何交付证据）。
    assert.equal(due({ advancingGoalExists: false, turnKey: 'turn:2', lastInjectedTurnKey: '', lastSuppressedTurnKey: '' }), true);
    assert.equal(due({ advancingGoalExists: false, turnKey: 'turn:2' }), true);
    // 已注入 / 已抑制同一个 turn → false。
    assert.equal(due({ advancingGoalExists: false, turnKey: 'turn:2', lastInjectedTurnKey: 'turn:2', lastSuppressedTurnKey: '' }), false);
    assert.equal(due({ advancingGoalExists: false, turnKey: 'turn:2', lastInjectedTurnKey: '', lastSuppressedTurnKey: 'turn:2' }), false);
    // 新的偶数 turn：即使上次是注入 / 抑制 / 旧 turn，也到期。
    assert.equal(due({ advancingGoalExists: false, turnKey: 'turn:4', lastInjectedTurnKey: 'turn:2', lastSuppressedTurnKey: '' }), true);
    assert.equal(due({ advancingGoalExists: false, turnKey: 'turn:4', lastInjectedTurnKey: '', lastSuppressedTurnKey: 'turn:2' }), true);
    // 奇数轮永不注入（1、3、5、99）。
    for (const odd of ['turn:1', 'turn:3', 'turn:5', 'turn:99']) {
        assert.equal(due({ advancingGoalExists: false, turnKey: odd, lastInjectedTurnKey: '', lastSuppressedTurnKey: '' }), false, odd);
        assert.equal(due({ advancingGoalExists: false, turnKey: odd, lastInjectedTurnKey: 'turn:2', lastSuppressedTurnKey: '' }), false, odd);
    }
    // 有正在推进的目标 / 标志未知（undefined、非 false）→ 永不注入。
    assert.equal(due({ advancingGoalExists: true, turnKey: 'turn:2', lastInjectedTurnKey: '', lastSuppressedTurnKey: '' }), false);
    assert.equal(due({ advancingGoalExists: undefined, turnKey: 'turn:2', lastInjectedTurnKey: '', lastSuppressedTurnKey: '' }), false);
    assert.equal(due({ advancingGoalExists: null, turnKey: 'turn:2', lastInjectedTurnKey: '', lastSuppressedTurnKey: '' }), false);
    assert.equal(due({ advancingGoalExists: 0, turnKey: 'turn:2', lastInjectedTurnKey: '', lastSuppressedTurnKey: '' }), false);
    // 非正偶数 turn 键 → false。
    for (const badKey of ['', '   ', null, undefined, 'turn:0', 'turn:-2', 'turn:2.5', 'turn:abc', 'human:id:u-2']) {
        assert.equal(due({ advancingGoalExists: false, turnKey: badKey, lastInjectedTurnKey: '', lastSuppressedTurnKey: '' }), false, String(badKey));
    }
    // 步数 / 冷却 / 证据类额外字段一律不影响结果。
    const noise = { step: 1, currentStep: 1, lastInjectedStep: 999, stepSeq: 1, currentTurn: 1, lastInjectedTurn: 999, deliverySeen: false, evidenceAt: 0 };
    assert.equal(due({ advancingGoalExists: false, turnKey: 'turn:2', lastInjectedTurnKey: '', lastSuppressedTurnKey: '', ...noise }), true);
    assert.equal(due({ advancingGoalExists: false, turnKey: 'turn:1', lastInjectedTurnKey: '', lastSuppressedTurnKey: '', ...noise }), false);
    // 反证：坏实现若按旧逻辑要 deliverySeen=true 才放行 → 上面第一条就红了。
    assert.equal(due({ advancingGoalExists: false, turnKey: 'turn:2', deliverySeen: false }), true, '不再要求交付证据');
    // 坏输入不抛。
    assert.equal(due(), false);
    assert.equal(due(null), false);
    assert.equal(due(undefined), false);
    assert.equal(due('turn:2'), false);
    assert.equal(due([]), false);
});

// ── U4 状态规整 ─────────────────────────────────────────────────────────────

test('U4 normalizeGoalCreateReminderState：坏形状降级 / 白名单 3 键 / 丢弃旧版交付证据字段 / 原型键 / 截断', () => {
    const empty = { version: 1, sessions: {} };
    for (const bad of [null, undefined, [], 'x', 42, true, {}, { sessions: [] }, { sessions: 'x' }, { sessions: null }, () => {}]) {
        assert.deepEqual(mod.normalizeGoalCreateReminderState(bad), empty, `坏形状 ${String(bad)} 应降级为空状态`);
    }
    const raw = {
        version: 99,
        extra: true,
        sessions: {
            s1: {
                deliverySeen: true,
                evidenceAt: 1234,
                lastInjectedTurnKey: '  turn:3  ',
                lastInjectedAt: 5678,
                lastSuppressedTurnKey: 'turn:2',
                unknownField: 'drop-me',
            },
            s2: { lastInjectedTurnKey: 7, lastInjectedAt: NaN, lastSuppressedTurnKey: ['x'] },
            s3: { lastInjectedTurnKey: null, lastInjectedAt: -1, lastSuppressedTurnKey: 'ok' },
            badEntry: null,
            badEntry2: [],
            '': { lastInjectedTurnKey: 'turn:2' },
        },
    };
    const rawSnapshot = JSON.stringify(raw);
    const normalized = mod.normalizeGoalCreateReminderState(raw);
    assert.equal(JSON.stringify(raw), rawSnapshot, '不得改入参');
    assert.equal(normalized.version, 1);
    assert.deepEqual(Object.keys(normalized.sessions).sort(), ['s1', 's2', 's3']);
    assert.deepEqual(normalized.sessions.s1, {
        lastInjectedTurnKey: 'turn:3',
        lastInjectedAt: 5678,
        lastSuppressedTurnKey: 'turn:2',
    });
    assert.deepEqual(Object.keys(normalized.sessions.s1).sort(), ['lastInjectedAt', 'lastInjectedTurnKey', 'lastSuppressedTurnKey']);
    assert.equal(Object.hasOwn(normalized.sessions.s1, 'deliverySeen'), false, '旧字段 deliverySeen 必须丢弃');
    assert.equal(Object.hasOwn(normalized.sessions.s1, 'evidenceAt'), false, '旧字段 evidenceAt 必须丢弃');
    assert.deepEqual(normalized.sessions.s2, { lastInjectedTurnKey: '', lastInjectedAt: 0, lastSuppressedTurnKey: '' });
    assert.deepEqual(normalized.sessions.s3, { lastInjectedTurnKey: '', lastInjectedAt: 0, lastSuppressedTurnKey: 'ok' });
    // 截断前 200 码元。
    const long = mod.normalizeGoalCreateReminderState({
        sessions: { s: { lastInjectedTurnKey: `turn:${'y'.repeat(400)}`, lastSuppressedTurnKey: `z${'w'.repeat(400)}` } },
    });
    assert.equal(long.sessions.s.lastInjectedTurnKey.length, 200);
    assert.equal(long.sessions.s.lastSuppressedTurnKey.length, 200);

    // 原型污染键：丢弃且不污染 Object.prototype。
    const polluted = JSON.parse('{"version":1,"sessions":{"__proto__":{"lastInjectedTurnKey":"turn:2","polluted":true},"constructor":{"lastInjectedTurnKey":"turn:2"},"prototype":{"lastInjectedTurnKey":"turn:2"},"":{"lastInjectedTurnKey":"turn:2"},"ok":{"lastInjectedTurnKey":"turn:2"}}}');
    const cleaned = mod.normalizeGoalCreateReminderState(polluted);
    assert.deepEqual(Object.keys(cleaned.sessions), ['ok']);
    assert.equal(Object.hasOwn(cleaned.sessions, '__proto__'), false);
    assert.equal(Object.hasOwn(cleaned.sessions, 'constructor'), false);
    assert.equal(Object.hasOwn(cleaned.sessions, 'prototype'), false);
    assert.equal(Object.getPrototypeOf(cleaned.sessions), Object.prototype);
    assert.equal(({}).polluted, undefined);

    // 坏值抛错也不穿出。
    const throwing = { sessions: { bad: { get lastInjectedTurnKey() { throw new Error('boom'); } } } };
    assert.deepEqual(mod.normalizeGoalCreateReminderState(throwing), empty);
});

// ── U5 导出 / 依赖 / 无旧机制源码守卫 ───────────────────────────────────────

test('U5 源码守卫：导出集合固定、零本地依赖、无交付证据旧机制 / 无冷却命名 / 无 AgentTeams 依赖', () => {
    assert.deepEqual(Object.keys(mod).sort(), [
        'GOAL_CREATE_REMINDER_CLASS',
        'GOAL_CREATE_REMINDER_STATE_FILE',
        'GOAL_CREATE_REMINDER_TEXT',
        'goalCreateReminderDue',
        'goalCreateReminderTurnKey',
        'normalizeGoalCreateReminderState',
    ]);
    const source = fs.readFileSync(new URL('../src/goal-create-reminder.js', import.meta.url), 'utf8');
    const code = source.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/^\s*\/\/.*$/gmu, '');
    assert.equal(/MIN_STEPS|MIN_TURNS|COOLDOWN/u.test(code), false, '模块代码不得出现步数 / turn 冷却命名');
    assert.equal(/agent_teams|agent-teams|AgentTeams/u.test(code), false, '模块不得依赖 AgentTeams 或按插件名硬编码');
    assert.equal(/isGoalCreateDeliveryEvidence|deliverySeen|evidenceAt|humanMark|isReadOnlyShellCommand/u.test(code), false, '旧交付证据 / humanMark 兜底机制不得残留（注释里的迁移说明除外）');
    const localImports = [...source.matchAll(/from\s+['"](\.\/[^'"]+)['"]/gu)].map((match) => match[1]);
    assert.deepEqual(localImports, [], '本模块不得再依赖 rules.js / notes.js 或任何本地模块');
    assert.equal(/^import\s/mu.test(source), false, '本模块零 import');
    assert.equal(/^export\s+(const|function|let|var|class)\s+(?!GOAL_CREATE_REMINDER_CLASS|GOAL_CREATE_REMINDER_STATE_FILE|GOAL_CREATE_REMINDER_TEXT|goalCreateReminderTurnKey|goalCreateReminderDue|normalizeGoalCreateReminderState)/mu.test(source), false, '不得额外导出诊断名');
    // 确认测试运行环境有临时目录能力（模块本身零 IO，只是保持与其它测试同口径）。
    assert.equal(typeof os.tmpdir(), 'string');
    assert.equal(path.isAbsolute(os.tmpdir()), true);
});
