/**
 * 宿主 0.4.0-alpha.1 小兼容（t6）：
 *   · package.json：@deepseek-ai/schemastery peer 范围同时容纳旧宿主 3.18.4+ 正式族（0.3.0-rc.5 用 ~3.20.1）
 *     与 0.4.0-alpha.1 用的 3.20.2-alpha.* 预发布族（0.4.0-alpha.2 用 ~3.20.2-alpha.4）；
 *     版本号 0.5.10、engines.dsh 不变、未接 auxiliary-model；
 *   · 新会话事件 environment/change：投影 apply 原样返回同一引用（不推进 refreshSeq/pending/payload）；
 *     sessionlog 解析/最后一轮助手正文不受夹入的 environment/change 行影响；
 *     运行层 session/event 收到 environment/change（含空/怪异 data）不抛、不推进 stepSeq/currentTurns、
 *     不写注入审计、不污染里程碑状态与进度指纹；后续正常 pre-step/turn-stopping 仍工作。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { apply } from '../src/index.js';
import { createGoalContractProjectionDefinition } from '../src/projection.js';
import { lastTurnAssistantText, parseSessionEventLines } from '../src/sessionlog.js';
import { flushBoundedAppends } from '../src/state-route.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/host-0-4-compat.test.mjs' });
console.log = () => {};
console.warn = () => {};
const quiet = { info() {}, warn() {}, debug() {}, error() {} };
const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(MODULE_DIR, '..');
const SID = 'session-host-04-env-change';
const NOW = 1_700_000_000_000;

const readPkg = () => JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));

test('H0-1 package.json：schemastery peer 范围两段并集；版本 0.5.10、engines 不变；无 auxiliary-model', () => {
    const pkg = readPkg();
    assert.equal(pkg.name, 'dsh-goal-contract');
    assert.equal(pkg.version, '0.5.10', '发版版本号');
    assert.equal(pkg.engines?.dsh, '>=0.2.1-alpha.4', 'engines.dsh 已容纳 0.4.0-alpha.1，不动');
    assert.equal(pkg.engines?.node, '>=24');
    const range = pkg.peerDependencies?.['@deepseek-ai/schemastery'];
    assert.equal(range, '^3.18.4 || ^3.20.2-alpha.3', '范围逐字冻结（旧宿主 3.18.4+ 正式族 ∪ 3.20.2 预发布族）');
    // 语义说明（不联网；由 npm view 元数据核实，见契约 §0.3 / §9）：
    //   · 旧宿主 3.20.0 / 3.20.1 / 3.18.5 走第一段 ^3.18.4；
    //   · 0.4.0-alpha.1 的 ~3.20.2-alpha.3（= 3.20.2-alpha.3/alpha.4/3.20.2）走第二段 ^3.20.2-alpha.3；
    //   · 若只留 ^3.18.4，则 3.20.2-alpha.* 因 semver 预发布规则不匹配；若只留第二段，则旧宿主 3.20.1 以下丢失。
    assert.equal(range.split('||').map((one) => one.trim()).length, 2);
    assert.equal(range.includes('^3.18.4'), true);
    assert.equal(range.includes('^3.20.2-alpha.3'), true);
    assert.equal(pkg.peerDependenciesMeta?.['@deepseek-ai/schemastery']?.optional, true, '仍是 optional peer');
    // 不接 auxiliary-model：依赖/peer/scripts/描述都不出现该键或字样
    const pkgText = JSON.stringify(pkg);
    assert.equal(pkgText.includes('auxiliary-model'), false);
    assert.equal(pkgText.includes('auxiliaryModel'), false);
    assert.equal(Object.keys(pkg.dependencies ?? {}).length, 0, '不新增运行依赖');
    for (const dep of Object.keys(pkg.peerDependencies ?? {})) {
        assert.equal(/auxiliary/i.test(dep), false);
    }
    for (const rel of ['src/index.js', 'src/task-readiness.js', 'src/milestone-reminder.js', 'src/tools.js', 'src/projection.js', 'src/state-route.js', 'src/client.js']) {
        const source = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
        assert.equal(source.includes('auxiliary-model'), false, `${rel} 不得接入 auxiliary-model`);
        assert.equal(source.includes('auxiliaryModel'), false, `${rel} 不得引用 auxiliaryModel`);
    }
});

test('H0-2 投影 apply：environment/change（含空/怪异 data）一律原样返回同一引用，不推进 refreshSeq/pending/payload', () => {
    const definition = createGoalContractProjectionDefinition();
    assert.equal(typeof definition.apply, 'function');
    const base = definition.init({ id: 'session-proj-1', sessionId: 'session-proj-1' }, 0);
    const before = JSON.stringify(base);
    const variants = [
        { type: 'environment/change', data: { cwd: 'C:/work/project', env: { DSH_HOST: '0.4.0-alpha.1' }, at: NOW } },
        { type: 'environment/change', data: {} },
        { type: 'environment/change', data: null },
        { type: 'environment/change' },
        { type: 'environment/change', data: { nested: { deep: [1, 2, 3] }, previous: null } },
    ];
    for (const event of variants) {
        const out = definition.apply(base, event);
        assert.equal(out, base, '未知事件必须原样返回同一引用');
        assert.equal(JSON.stringify(out), before, 'refreshSeq/pending/payload/visibleAt 全不变');
    }
    // 连续夹在正常事件之间也不污染后续正常事件的行为
    const afterEnv = variants.reduce((state, event) => definition.apply(state, event), base);
    assert.equal(afterEnv, base);
    const afterNormal = definition.apply(afterEnv, { type: 'tool/ptc-dispatch', data: { name: 'goal_milestone', subCallId: 'c1', arguments: {} } });
    assert.equal(Number(afterNormal.refreshSeq), Number(base.refreshSeq) + 1, 'environment/change 之后的正常刷新事件照常工作');
});

test('H0-3 sessionlog：夹有 environment/change 的 JSONL 仍能解析事件并取到最后一段助手正文', () => {
    const jsonl = [
        { type: 'user/message', data: { turn: 1, message: { role: 'user', content: [{ type: 'text', text: '开工' }] } } },
        { type: 'environment/change', data: { cwd: 'C:/ws', env: { X: '1' } } },
        { type: 'assistant/message', data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '第一轮：已完成旧步骤。' }] } } },
        { type: 'environment/change', data: null },
        { type: 'assistant/message', data: { turn: 2, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '第二轮：这是最后一段正文。' }] } } },
        { type: 'environment/change' },
        { type: 'tool/call', data: { turn: 2, name: 'goal_milestone' } },
    ].map((event) => JSON.stringify(event)).join('\n');
    const events = parseSessionEventLines(jsonl);
    assert.equal(events.length, 7, '环境事件是合法 JSON 行，不会被误丢或导致整段失败');
    assert.equal(events.filter((event) => event.type === 'environment/change').length, 3);
    const last = lastTurnAssistantText(jsonl);
    assert.equal(last.turn, 2);
    assert.match(last.text, /第二轮：这是最后一段正文/);
    assert.equal(last.text.includes('第一轮'), false, '历史轮次不混入');
    assert.equal(last.text.includes('environment'), false, '环境事件不进入助手正文');
    // 半行/坏行仍按原口径跳过（不因新事件类型改变）
    const bad = parseSessionEventLines(`${jsonl}\n{"type":"environment/change","data":`);
    assert.equal(bad.length, 7);
});

test('H0-4 运行层：environment/change 不推进步数/轮次、不写审计、不污染里程碑状态与进度；后续 pre-step / turn-stopping 正常', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-host04-state-'));
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-host04-ws-'));
    const handlers = new Map();
    const ctx = {
        logger: quiet,
        provide: () => {},
        reflect: { get: () => undefined },
        get: () => null,
        inject: (_deps, cb) => cb({ tools: { register: () => () => {}, guard: () => () => {} }, effect: () => {} }),
        on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    const service = apply(ctx, { stateDir: dir });
    const contract = { objective: '环境事件兼容', allow: [], deny: [], milestones: [{ id: 'm1', title: '环境事件不破坏计数', trigger: '', acceptance: [] }] };
    try {
        await service.ledger.append({ goalId: SID, revision: 1, at: 1000, kind: 'declare', from: null, to: contract, reason: '首次声明', by: 'model' });
        const statePath = path.join(dir, 'milestone-reminder.json');
        const auditPath = path.join(dir, 'injections.jsonl');
        const step = async (turn = 1) => handlers.get('agent/pre-step')(
            { agent: { session: { id: SID, header: { cwd: ws } } }, turn },
            async () => ({ messages: [{ role: 'user', id: `u-${turn}`, source: { kind: 'user' }, content: [{ type: 'text', text: '继续' }] }] }),
        );
        const decided = await step(1);
        assert.ok(Array.isArray(decided?.messages));
        await flushBoundedAppends();
        const stateBefore = fs.readFileSync(statePath, 'utf8');
        const readAudit = () => (fs.existsSync(auditPath) ? fs.readFileSync(auditPath, 'utf8') : '');
        const auditBefore = readAudit();
        assert.equal(auditBefore, '', '改造后首步不再注入就绪提醒 / 进度行，因此不产生注入审计');
        assert.equal(JSON.parse(stateBefore).sessions[SID].stepSeq, 1);
        // 喂各种 environment/change：不抛、不改任何状态/审计
        const sessionHandler = handlers.get('session/event');
        assert.equal(typeof sessionHandler, 'function');
        const envEvents = [
            { type: 'environment/change', data: { cwd: ws, env: { DSH_VERSION: '0.4.0-alpha.1' } } },
            { type: 'environment/change', data: {} },
            { type: 'environment/change', data: null },
            { type: 'environment/change' },
            { type: 'environment/change', data: { previous: { cwd: ws }, current: { cwd: ws }, changed: ['cwd', 'env'] } },
        ];
        for (const event of envEvents) {
            assert.equal(typeof sessionHandler({ id: SID }, event), 'undefined', 'session/event 处理 environment/change 不抛');
        }
        await flushBoundedAppends();
        const stateAfter = fs.readFileSync(statePath, 'utf8');
        const auditAfter = readAudit();
        assert.equal(stateAfter, stateBefore, 'environment/change 不得推进 stepSeq/currentTurns/里程碑状态/未勾计时');
        assert.equal(auditAfter, auditBefore, 'environment/change 不得写注入审计');
        const sess = JSON.parse(stateAfter).sessions[SID];
        assert.equal(sess.stepSeq, 1);
        assert.equal(sess.lastPendingChangeStep, 1);
        assert.equal(sess.lastPendingChangeTurn, 1);
        // 后续正常 pre-step（turn2）：同一状态不产生新审计；stepSeq 只因模型步 +1，未勾计时不重置
        const second = await step(2);
        assert.ok(Array.isArray(second?.messages));
        await flushBoundedAppends();
        const afterSecond = JSON.parse(fs.readFileSync(statePath, 'utf8')).sessions[SID];
        assert.equal(afterSecond.stepSeq, 2, '只有真正 pre-step 才推进模型步');
        assert.equal(afterSecond.lastPendingChangeStep, 1, '状态未变未勾计时不重置');
        assert.equal(afterSecond.lastPendingChangeTurn, 1);
        assert.equal(readAudit(), auditBefore, '第二步无新提醒/新审计（未到 24 步/3 轮）');
        // turn-stopping 仍正常（不阻断、不抛）
        const stopping = await handlers.get('agent/turn-stopping')({ agent: { session: { id: SID } } });
        assert.equal(stopping, undefined);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
        fs.rmSync(ws, { recursive: true, force: true });
    }
});
