/**
 * 目标创建提醒（goal-create-reminder）—— 纯逻辑模块测试（契约 T-GC-U1…T-GC-U8）。
 *
 * 钉住（docs/requirements-goal-create-reminder-20261217.md §2.1–§2.4）：
 *   · 文案逐码点等于用户给定版本（独立字面量比较，不拿源码常量自查）；
 *   · turn 键优先宿主 turn，缺失退回真人消息标识，都无 → ''；
 *   · 到期只看 5 条（无任何步数 / 冷却是门槛）；
 *   · 状态白名单 5 键、原型键 / 坏形状降级、不改入参；
 *   · 真实交付证据正反例矩阵（只读 / run_code 族 / 桌面控制族 / 临时脚本不算）；
 *   · 导出清单固定、模块无步数冷却与第三方插件名依赖。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as mod from '../src/goal-create-reminder.js';

// 独立字面量：逐字照契约 §2.9 抄写，不从源码常量取值。
const EXPECTED_TEXT = '【目标创建提醒】检测到你已经开始动手干活了，但这个会话还没有目标、里程碑及对应验收，这会导致用户无法知道你后续的工作细节和进度。请主动调用 goal_lifecycle({ action: "declare", objective: "这次要做成什么", milestones: [{ title: "做完能看见的结果" }] }) 建好目标、里程碑及对应验收。';

const TMP_DIR = os.tmpdir();
const WORK_FILE = path.resolve(process.cwd(), 'src', 'goal-create-reminder-probe.js');
const WORKSPACE_ROOT = path.resolve(process.cwd());

const evidence = (input) => mod.isGoalCreateDeliveryEvidence(input);

// ── T-GC-U1 常量与逐字文案 ──────────────────────────────────────────────────

test('T-GC-U1 常量：类名 / 状态文件名 / 文案逐码点等于独立字面量', () => {
    assert.equal(mod.GOAL_CREATE_REMINDER_CLASS, 'goal-create-reminder');
    assert.equal(mod.GOAL_CREATE_REMINDER_STATE_FILE, 'goal-create-reminder.json');
    assert.equal(mod.GOAL_CREATE_REMINDER_TEXT, EXPECTED_TEXT, '文案必须逐字一致（含标点 / 括号 / 空格，不拼接不改写）');
    assert.equal(Array.from(mod.GOAL_CREATE_REMINDER_TEXT).length, 181, '文案码点数 = 181');
    assert.ok(mod.GOAL_CREATE_REMINDER_TEXT.startsWith('【目标创建提醒】'));
    assert.equal(/\r|\n/u.test(mod.GOAL_CREATE_REMINDER_TEXT), false, '文案不含换行');
    // 判别力：改掉测试文案里任一标点或空格，比较必须失败。
    assert.notEqual(mod.GOAL_CREATE_REMINDER_TEXT, EXPECTED_TEXT.replace('，', ','));
    assert.notEqual(mod.GOAL_CREATE_REMINDER_TEXT, EXPECTED_TEXT.replace('objective: "这次', 'objective:"这次'));
    assert.notEqual(mod.GOAL_CREATE_REMINDER_TEXT, EXPECTED_TEXT.replace('】检测', '】 检测'));
});

// ── T-GC-U2 turn 键 ──────────────────────────────────────────────────────────

test('T-GC-U2 goalCreateReminderTurnKey：优先 turn；缺失退回 humanMark；都无 → 空串', () => {
    assert.equal(mod.goalCreateReminderTurnKey({ turn: 3, humanMark: 'id:x' }), 'turn:3');
    assert.equal(mod.goalCreateReminderTurnKey({ turn: '3' }), 'turn:3');
    assert.equal(mod.goalCreateReminderTurnKey({ turn: 3.5 }), 'turn:3.5');
    for (const badTurn of [0, -1, null, undefined, 'abc', '', '   ', NaN, Infinity]) {
        assert.equal(
            mod.goalCreateReminderTurnKey({ turn: badTurn, humanMark: 'id:u-1' }),
            'human:id:u-1',
            `turn=${String(badTurn)} 必须退回真人消息标识`,
        );
    }
    assert.equal(mod.goalCreateReminderTurnKey({ turn: undefined, humanMark: '   ' }), '');
    assert.equal(mod.goalCreateReminderTurnKey({}), '');
    assert.equal(mod.goalCreateReminderTurnKey(), '');
    assert.equal(mod.goalCreateReminderTurnKey(null), '');
    assert.equal(mod.goalCreateReminderTurnKey(undefined), '');
    // 同 humanMark 多次调用稳定；换 humanMark 必变。
    const first = mod.goalCreateReminderTurnKey({ turn: undefined, humanMark: 'id:u-1' });
    assert.equal(first, 'human:id:u-1');
    assert.equal(mod.goalCreateReminderTurnKey({ humanMark: 'id:u-1' }), first);
    assert.equal(mod.goalCreateReminderTurnKey({ humanMark: '  id:u-1  ' }), first, 'trim 后同值');
    assert.notEqual(mod.goalCreateReminderTurnKey({ humanMark: 'id:u-2' }), first);
    // 超长截断到前 200 码元。
    const longMark = mod.goalCreateReminderTurnKey({ humanMark: `id:${'x'.repeat(300)}` });
    assert.equal(longMark.length, 200);
    assert.ok(longMark.startsWith('human:id:'));
});

// ── T-GC-U3 到期真值表 ───────────────────────────────────────────────────────

test('T-GC-U3 goalCreateReminderDue：5 条 AND 真值表，步数参数一律忽略', () => {
    const due = (input) => mod.goalCreateReminderDue(input);
    // 首次（无 last*）→ true。
    assert.equal(due({ goalExists: false, deliverySeen: true, turnKey: 'turn:1', lastInjectedTurnKey: '', lastSuppressedTurnKey: '' }), true);
    // 同 turn 已注入 / 已抑制 → false。
    assert.equal(due({ goalExists: false, deliverySeen: true, turnKey: 'turn:1', lastInjectedTurnKey: 'turn:1', lastSuppressedTurnKey: '' }), false);
    assert.equal(due({ goalExists: false, deliverySeen: true, turnKey: 'turn:1', lastInjectedTurnKey: '', lastSuppressedTurnKey: 'turn:1' }), false);
    // 新 turn：无需新证据；上次只是被抑制不算实际注入 → true。
    assert.equal(due({ goalExists: false, deliverySeen: true, turnKey: 'turn:2', lastInjectedTurnKey: 'turn:1', lastSuppressedTurnKey: '' }), true);
    assert.equal(due({ goalExists: false, deliverySeen: true, turnKey: 'turn:2', lastInjectedTurnKey: '', lastSuppressedTurnKey: 'turn:1' }), true);
    // 尚无证据 / 已有目标 / turn 键为空 → false。
    assert.equal(due({ goalExists: false, deliverySeen: false, turnKey: 'turn:2', lastInjectedTurnKey: '', lastSuppressedTurnKey: '' }), false);
    assert.equal(due({ goalExists: true, deliverySeen: true, turnKey: 'turn:2', lastInjectedTurnKey: '', lastSuppressedTurnKey: '' }), false);
    assert.equal(due({ goalExists: false, deliverySeen: true, turnKey: '', lastInjectedTurnKey: '', lastSuppressedTurnKey: '' }), false);
    assert.equal(due({ goalExists: false, deliverySeen: true, turnKey: '   ', lastInjectedTurnKey: '', lastSuppressedTurnKey: '' }), false);
    assert.equal(due({ goalExists: false, deliverySeen: true, turnKey: null, lastInjectedTurnKey: '', lastSuppressedTurnKey: '' }), false);
    // 真人消息兜底键。
    assert.equal(due({ goalExists: false, deliverySeen: true, turnKey: 'human:id:u-2', lastInjectedTurnKey: 'human:id:u-1', lastSuppressedTurnKey: '' }), true);
    assert.equal(due({ goalExists: false, deliverySeen: true, turnKey: 'human:id:u-1', lastInjectedTurnKey: 'human:id:u-1', lastSuppressedTurnKey: '' }), false);
    // 完整真值表：任意步数字段不影响结果（没有步数门槛 / 冷却）。
    const stepNoise = { step: 1, currentStep: 1, lastInjectedStep: 999, stepSeq: 1, currentTurn: 1, lastInjectedTurn: 999 };
    for (const base of [
        { goalExists: false, deliverySeen: true, turnKey: 'turn:1', lastInjectedTurnKey: '', lastSuppressedTurnKey: '', want: true },
        { goalExists: false, deliverySeen: true, turnKey: 'turn:1', lastInjectedTurnKey: 'turn:1', lastSuppressedTurnKey: '', want: false },
        { goalExists: false, deliverySeen: true, turnKey: 'turn:1', lastInjectedTurnKey: '', lastSuppressedTurnKey: 'turn:1', want: false },
        { goalExists: false, deliverySeen: true, turnKey: 'turn:2', lastInjectedTurnKey: '', lastSuppressedTurnKey: 'turn:1', want: true },
        { goalExists: false, deliverySeen: true, turnKey: 'turn:2', lastInjectedTurnKey: 'turn:1', lastSuppressedTurnKey: '', want: true },
        { goalExists: false, deliverySeen: false, turnKey: 'turn:2', lastInjectedTurnKey: '', lastSuppressedTurnKey: '', want: false },
        { goalExists: true, deliverySeen: true, turnKey: 'turn:9', lastInjectedTurnKey: '', lastSuppressedTurnKey: '', want: false },
        { goalExists: false, deliverySeen: true, turnKey: '', lastInjectedTurnKey: '', lastSuppressedTurnKey: '', want: false },
    ]) {
        const { want, ...input } = base;
        assert.equal(due(input), want);
        assert.equal(due({ ...input, ...stepNoise }), want, '额外步数字段必须被忽略');
        assert.equal(due({ ...stepNoise, ...input }), want);
    }
    // 反证（旧 24 步 / 4 turn 冷却必红）：turn 1 注入后，turn 2（差 1）且步差 0/1 必须仍到期。
    assert.equal(due({ goalExists: false, deliverySeen: true, turnKey: 'turn:2', lastInjectedTurnKey: 'turn:1', lastSuppressedTurnKey: '', step: 1, currentStep: 1, lastInjectedStep: 1, currentTurn: 2, lastInjectedTurn: 1 }), true);
    assert.equal(due({ goalExists: false, deliverySeen: true, turnKey: 'turn:5', lastInjectedTurnKey: 'turn:1', lastSuppressedTurnKey: '', currentStep: 2, lastInjectedStep: 1 }), true);
    // 坏输入不抛。
    assert.equal(due(), false);
    assert.equal(due(null), false);
    assert.equal(due(undefined), false);
});

// ── T-GC-U4 状态规整 ─────────────────────────────────────────────────────────

test('T-GC-U4 normalizeGoalCreateReminderState：坏形状降级 / 白名单 5 键 / 原型键 / 截断 / 不改入参', () => {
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
                lastSuppressedTurnKey: 'human:id:u-1',
                unknownField: 'drop-me',
            },
            s2: {
                deliverySeen: 'true', evidenceAt: -5, lastInjectedTurnKey: 7, lastInjectedAt: NaN, lastSuppressedTurnKey: ['x'],
            },
            s3: { deliverySeen: 1, evidenceAt: Infinity, lastInjectedTurnKey: null, lastInjectedAt: -1, lastSuppressedTurnKey: 'ok' },
            badEntry: null,
            badEntry2: [],
            '': { deliverySeen: true },
        },
    };
    const rawSnapshot = JSON.stringify(raw);
    const normalized = mod.normalizeGoalCreateReminderState(raw);
    assert.equal(JSON.stringify(raw), rawSnapshot, '不得改入参');
    assert.equal(normalized.version, 1);
    assert.deepEqual(Object.keys(normalized.sessions).sort(), ['s1', 's2', 's3']);
    assert.deepEqual(normalized.sessions.s1, {
        deliverySeen: true,
        evidenceAt: 1234,
        lastInjectedTurnKey: 'turn:3',
        lastInjectedAt: 5678,
        lastSuppressedTurnKey: 'human:id:u-1',
    });
    assert.deepEqual(Object.keys(normalized.sessions.s1).sort(), ['deliverySeen', 'evidenceAt', 'lastInjectedAt', 'lastInjectedTurnKey', 'lastSuppressedTurnKey']);
    assert.deepEqual(normalized.sessions.s2, {
        deliverySeen: false, evidenceAt: 0, lastInjectedTurnKey: '', lastInjectedAt: 0, lastSuppressedTurnKey: '',
    });
    assert.deepEqual(normalized.sessions.s3, {
        deliverySeen: false, evidenceAt: 0, lastInjectedTurnKey: '', lastInjectedAt: 0, lastSuppressedTurnKey: 'ok',
    });
    // 截断前 200 码元。
    const long = mod.normalizeGoalCreateReminderState({
        sessions: { s: { lastInjectedTurnKey: `turn:${'y'.repeat(400)}`, lastSuppressedTurnKey: `z${'w'.repeat(400)}` } },
    });
    assert.equal(long.sessions.s.lastInjectedTurnKey.length, 200);
    assert.equal(long.sessions.s.lastSuppressedTurnKey.length, 200);

    // 原型污染键：丢弃且不污染 Object.prototype。
    const polluted = JSON.parse('{"version":1,"sessions":{"__proto__":{"deliverySeen":true,"polluted":true},"constructor":{"deliverySeen":true},"prototype":{"deliverySeen":true},"":{"deliverySeen":true},"ok":{"deliverySeen":true}}}');
    const cleaned = mod.normalizeGoalCreateReminderState(polluted);
    assert.deepEqual(Object.keys(cleaned.sessions), ['ok']);
    assert.equal(Object.hasOwn(cleaned.sessions, '__proto__'), false);
    assert.equal(Object.hasOwn(cleaned.sessions, 'constructor'), false);
    assert.equal(Object.hasOwn(cleaned.sessions, 'prototype'), false);
    assert.equal(Object.getPrototypeOf(cleaned.sessions), Object.prototype);
    assert.equal(({}).polluted, undefined);
    assert.equal(({}).deliverySeen, undefined);

    // 坏值抛错也不穿出。
    const throwing = { sessions: { bad: { get deliverySeen() { throw new Error('boom'); } } } };
    assert.deepEqual(mod.normalizeGoalCreateReminderState(throwing), empty);
});

// ── T-GC-U5 / U6 / U7 真实交付证据 ───────────────────────────────────────────

test('T-GC-U5 正例：改工作区文件 / 非只读命令 / 对外改状态 → true', () => {
    // 改工作区文件（绝对路径，非系统临时目录）。
    assert.equal(evidence({ tool: 'write', args: { file_path: WORK_FILE }, action: { tool: 'write', kind: 'write', path: WORK_FILE } }), true);
    assert.equal(evidence({ tool: 'write', args: { file_path: WORK_FILE } }), true, 'action 缺省按工具名兜底');
    assert.equal(evidence({ tool: 'edit', args: { file_path: path.resolve(WORKSPACE_ROOT, 'README.md') }, action: { tool: 'edit', kind: 'write' } }), true);
    // 相对路径：workspaceRoot 非 tmp 或为空都算证据。
    assert.equal(evidence({ tool: 'write', args: { file_path: 'docs/a.md' }, workspaceRoot: WORKSPACE_ROOT }), true);
    assert.equal(evidence({ tool: 'write', args: { file_path: 'docs/a.md' }, workspaceRoot: '' }), true);
    assert.equal(evidence({ tool: 'edit', args: { filePath: 'src/x.js' }, workspaceRoot: WORKSPACE_ROOT }), true);
    // 未知路径的写类工具（apply_patch）→ true。
    assert.equal(evidence({ tool: 'apply_patch', args: {}, action: { tool: 'apply_patch', kind: 'write' } }), true);
    assert.equal(evidence({ tool: 'apply_patch', args: {} }), true);
    // 非只读命令。
    for (const command of [
        'Set-Content -Path docs/a.md -Value hi',
        'git commit -m x',
        'pnpm add x',
        'node -e "require(\'fs\').writeFileSync(\'src/a.js\',\'x\')"',
    ]) {
        assert.equal(evidence({ tool: 'pwsh', args: { command }, action: { tool: 'pwsh', kind: 'command', command } }), true, `非只读命令应算证据: ${command}`);
    }
    // 混合临时 + 工作区输出：不算临时脚本 → true。
    const mixed = `node "${path.join(TMP_DIR, 'verify.mjs')}" && Set-Content -Path "${path.join(WORKSPACE_ROOT, 'out.txt')}" -Value x`;
    assert.equal(evidence({ tool: 'pwsh', args: { command: mixed }, action: { tool: 'pwsh', kind: 'command', command: mixed } }), true);
    // 对外改状态（manage 工具）。
    for (const tool of ['plugin_manager', 'mnemon_runtime_memory', 'mnemon_remember', 'schedule_create', 'vault_apply']) {
        assert.equal(evidence({ tool, args: {} }), true, `副作用工具应算证据: ${tool}`);
        assert.equal(evidence({ tool, args: {}, action: { tool, kind: 'manage' } }), true);
    }
});

test('T-GC-U6 反例：只读调研 / run_code 族 / 桌面控制族 / 临时文件 / 协调派活 / 未知 → false', () => {
    // 纯只读工具（默认 action 也算只读）。
    for (const tool of ['read', 'glob', 'grep', 'list', 'web_search', 'web_fetch', 'read_image', 'codekg_query', 'session_search']) {
        assert.equal(evidence({ tool, args: { file_path: WORK_FILE, query: 'x' } }), false, `只读工具不得触发: ${tool}`);
        assert.equal(evidence({ tool, args: {}, action: { tool, kind: 'other' } }), false);
    }
    // 只读命令。
    for (const command of [
        'Get-ChildItem',
        'git status',
        'Get-Content a.md',
        'node -e "console.log(require(\'fs\').readFileSync(\'a.md\',\'utf8\'))"',
    ]) {
        assert.equal(evidence({ tool: 'pwsh', args: { command }, action: { tool: 'pwsh', kind: 'command', command } }), false, `只读命令不得触发: ${command}`);
        assert.equal(evidence({ tool: 'pwsh', args: { command } }), false);
    }
    // run_code 家族：即使代码里写盘也不作为证据。
    for (const tool of ['run_code', 'cua_run_code', 'custom_run_code', 'x.run_code']) {
        assert.equal(evidence({ tool, args: { code: 'fs.writeFileSync("src/a.js", "x")' } }), false, `${tool} 整族不触发`);
    }
    // 桌面控制族。
    for (const tool of ['cua_getState', 'cua_getCapabilities', 'cua_click', 'computer_control_goal', 'computer_use_click', 'desktop_control_type']) {
        assert.equal(evidence({ tool, args: { goal: 'x', code: 'fs.writeFileSync("a","x")' } }), false, `${tool} 不触发`);
    }
    // 临时目录写文件。
    assert.equal(evidence({ tool: 'write', args: { file_path: path.join(TMP_DIR, 'verify-abc.mjs') }, workspaceRoot: WORKSPACE_ROOT }), false);
    assert.equal(evidence({ tool: 'edit', args: { file_path: path.join(TMP_DIR, 'sub', 'x.txt') }, workspaceRoot: WORKSPACE_ROOT }), false);
    assert.equal(evidence({ tool: 'write', args: { file_path: path.join(TMP_DIR, 'rel-probe.txt') }, workspaceRoot: '' }), false);
    // 临时目录跑脚本 / 写临时文件。
    const tempCommands = [
        `node "${path.join(TMP_DIR, 'verify-abc.mjs')}"`,
        `pwsh -File "${path.join(TMP_DIR, 'check.ps1')}"`,
        `Set-Content -Path "${path.join(TMP_DIR, 'out.txt')}" -Value x`,
        'node "${TMPDIR}/verify-abc.mjs"',
        'node "$TMPDIR/verify-abc.mjs"',
    ];
    // Windows 环境变量 + 反斜杠的写法只在 Windows 有路径含义；Linux 上反斜杠是普通字符，不应当作临时路径。
    if (process.platform === 'win32') {
        tempCommands.push(
            'node "$env:TEMP\\verify-abc.mjs"',
            'Set-Content -Path "$env:TMP\\out.txt" -Value x',
            'node "%TEMP%\\verify-abc.mjs"',
            'Set-Content -Path "%TMP%\\out.txt" -Value x',
        );
    }
    for (const command of tempCommands) {
        assert.equal(evidence({ tool: 'pwsh', args: { command }, action: { tool: 'pwsh', kind: 'command', command } }), false, `临时脚本不得触发: ${command}`);
    }
    // 本插件自己的工具。
    for (const tool of ['goal_lifecycle', 'goal_milestone', 'goal_note', 'goal_ask']) {
        assert.equal(evidence({ tool, args: { action: 'declare', objective: 'x' } }), false, `${tool} 是管理不是交付`);
    }
    // 协调 / 派活。
    for (const tool of [
        'subagent', 'subagent_fork', 'workflow', 'send_message', 'ask_user_question', 'claim_task', 'update_task', 'status',
        'agent_teams_create_task', 'agent_teams_update_task', 'agent_teams_send_message', 'agent_teams_add_member',
        'intake_card', 'intake_confirm', 'intake_ask', 'intake_verify',
    ]) {
        assert.equal(evidence({ tool, args: { command: 'Set-Content a b', file_path: WORK_FILE } }), false, `${tool} 协调/派活不得触发`);
    }
    // 未知工具。
    assert.equal(evidence({ tool: 'mystery_tool', args: { file_path: WORK_FILE } }), false);
    assert.equal(evidence({ tool: 'mystery_tool', args: {} }), false);
    // 空 tool / 坏 args / undefined / null 入参 → false 且不抛。
    assert.equal(evidence(), false);
    assert.equal(evidence(undefined), false);
    assert.equal(evidence(null), false);
    assert.equal(evidence({}), false);
    assert.equal(evidence({ tool: '' }), false);
    assert.equal(evidence({ tool: '   ', args: {} }), false);
    assert.equal(evidence({ tool: 'write', args: null }), false);
    assert.equal(evidence({ tool: 'write', args: [] }), false);
    assert.equal(evidence({ tool: 'write', args: 'not-json' }), false);
    assert.equal(evidence({ tool: 'pwsh', args: 'not-json' }), false);
    assert.equal(evidence({ tool: 'write', args: {}, action: 'bad-action' }), false);
    assert.equal(evidence({ tool: 'plugin_manager', args: null }), false);
});

test('T-GC-U7 临时脚本判别力反证：仅临时路径不算；混合 / 相对 / 内联写盘仍算', () => {
    const tmpScript = path.join(TMP_DIR, 'verify-gc-u7.mjs');
    const tmpOut = path.join(TMP_DIR, 'gc-u7-out.txt');
    const workspaceOut = path.join(WORKSPACE_ROOT, 'gc-u7-out.txt');
    const tmpOnly1 = `node "${tmpScript}"`;
    const tmpOnly2 = `Set-Content -Path "${tmpOut}" -Value x`;
    const mixed = `node "${tmpScript}" && Set-Content -Path "${workspaceOut}" -Value x`;
    const inlineWrite = 'node -e "fs.writeFileSync(\'src/a.js\',\'x\')"';
    assert.equal(evidence({ tool: 'pwsh', args: { command: tmpOnly1 } }), false);
    assert.equal(evidence({ tool: 'pwsh', args: { command: tmpOnly2 } }), false);
    assert.equal(evidence({ tool: 'pwsh', args: { command: mixed } }), true, '混合工作区输出不算临时脚本');
    assert.equal(evidence({ tool: 'pwsh', args: { command: inlineWrite } }), true, '无绝对路径的内联写盘仍算证据');
    // 相对路径落在系统临时目录（workspaceRoot 就在 tmpDir 内）→ 不算证据。
    assert.equal(evidence({
        tool: 'write',
        args: { file_path: 'tmp-probe.txt' },
        workspaceRoot: TMP_DIR,
    }), false, '相对路径按 workspaceRoot 归一后落在 tmpDir 内 → 不算证据');
    assert.equal(evidence({
        tool: 'write',
        args: { file_path: path.join('sub', 'tmp-probe.txt') },
        workspaceRoot: TMP_DIR,
    }), false);
    // 真 os.tmpdir 值不写死：用 tmpDir 参数注入一个自定义临时目录（在 workspaceRoot 之外）。
    const customTmp = path.join(path.dirname(WORKSPACE_ROOT), 'gc-custom-tmp-probe');
    assert.equal(evidence({
        tool: 'write',
        args: { file_path: path.join(customTmp, 'x.txt') },
        tmpDir: customTmp,
        workspaceRoot: WORKSPACE_ROOT,
    }), false);
    assert.equal(evidence({
        tool: 'pwsh',
        args: { command: `node "${path.join(customTmp, 'x.mjs')}"` },
        tmpDir: customTmp,
        workspaceRoot: WORKSPACE_ROOT,
    }), false);
    assert.equal(evidence({
        tool: 'write',
        args: { file_path: path.join(WORKSPACE_ROOT, 'src', 'x.js') },
        tmpDir: customTmp,
        workspaceRoot: WORKSPACE_ROOT,
    }), true);
    // 全部绝对路径 token 都在 tmpDir、但 workspaceRoot 恰在 tmpDir 内 → 不算临时脚本？不，工作区在 tmpDir 内时 token 落在 workspaceRoot 下 ⇒ 不算「仅临时」→ 算证据? 契约：tempOnly 要求不含落在 workspaceRoot 的 token。
    // 这里 token 与 workspaceRoot 同目录（子路径）⇒ tempOnly=false ⇒ 作为非只读命令算证据（保守：无法证明仅是临时脚本）。
    assert.equal(evidence({
        tool: 'pwsh',
        args: { command: `node "${path.join(TMP_DIR, 'ws-script.mjs')}"` },
        tmpDir: TMP_DIR,
        workspaceRoot: TMP_DIR,
    }), true);
});

// ── T-GC-U8 导出 / 依赖 / 无冷却源码守卫 ────────────────────────────────────

test('T-GC-U8 源码守卫：导出集合固定、无步数冷却命名、无第三方插件名依赖、依赖仅 rules/notes', () => {
    assert.deepEqual(Object.keys(mod).sort(), [
        'GOAL_CREATE_REMINDER_CLASS',
        'GOAL_CREATE_REMINDER_STATE_FILE',
        'GOAL_CREATE_REMINDER_TEXT',
        'goalCreateReminderDue',
        'goalCreateReminderTurnKey',
        'isGoalCreateDeliveryEvidence',
        'normalizeGoalCreateReminderState',
    ]);
    const source = fs.readFileSync(new URL('../src/goal-create-reminder.js', import.meta.url), 'utf8');
    assert.equal(/MIN_STEPS|MIN_TURNS|COOLDOWN/u.test(source), false, '模块不得出现步数 / turn 冷却命名');
    assert.equal(/agent_teams|agent-teams|AgentTeams/u.test(source), false, '模块不得依赖 AgentTeams 或按插件名硬编码');
    assert.equal(/from\s+['"]\.\/(index|tools|client|ledger)\.js['"]/u.test(source), false, '不得 import index/tools/client/ledger');
    const localImports = [...source.matchAll(/from\s+['"](\.\/[^'"]+)['"]/gu)].map((match) => match[1]).sort();
    assert.deepEqual(localImports, ['./notes.js', './rules.js'], '本地依赖只允许 rules.js 与 notes.js');
    assert.equal(/^export\s+(const|function|let|var|class)\s+(?!GOAL_CREATE_REMINDER_CLASS|GOAL_CREATE_REMINDER_STATE_FILE|GOAL_CREATE_REMINDER_TEXT|goalCreateReminderTurnKey|goalCreateReminderDue|normalizeGoalCreateReminderState|isGoalCreateDeliveryEvidence)/mu.test(source), false, '不得额外导出诊断名');
});
