/**
 * 运行层移除守卫（T-A4 / T-A5 / T-A6 的 B 侧）：执行方案 / 执行文档 / 漂移抽取 / 启动清理。
 *
 * 钉住（docs/requirements-simplify-20261217.md §2.1.5 / A5）：
 *   · index 不再导出 writePlanHintNote / writePlanDriftNote / shouldSyncChangelog /
 *     changelogTextOf / changelogFilePathOf / syncChangelogDoc / runChangelogCleanupOnce；
 *   · rules 不再导出 PLAN_HINT_* / buildPlanHintPrompt / parsePlanHint / resolvePlanDriftTitle；
 *   · 源码里不再有上述名字与对已删模块（plan.js / changelog.js / changelog-store.js）的导入；
 *   · turn-stopping 带 LLM 时 llm.stream 调用次数为 0；不写 plan-hint:/plan-drift: 附注；
 *     历史 plain-notes.json 原样保留（不删、不改写）；
 *   · 状态行：buildSessionStatusLine 不再输出方案版本；index 的状态行注入不含方案版本。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as index from '../src/index.js';
import * as rules from '../src/rules.js';
import { apply } from '../src/index.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/plan-runtime-removal.test.mjs' });

console.log = () => {};
console.warn = () => {};

const quiet = { info() {}, warn() {}, debug() {}, error() {} };

const CONTRACT = {
    objective: '把目标契约改造完成',
    allow: ['src/**'],
    deny: [],
    milestones: [
        {
            id: 'm1',
            title: '面板收成两列',
            trigger: '',
            acceptance: [{ id: 'a1', claim: '面板收成两列', checks: [], judge: 'model', rubric: [], done: false, doneAt: 0, evidence: '', attempts: 0, waived: false }],
        },
    ],
};

const REMOVED_INDEX_EXPORTS = [
    'writePlanHintNote',
    'writePlanDriftNote',
    'shouldSyncChangelog',
    'changelogTextOf',
    'changelogFilePathOf',
    'syncChangelogDoc',
    'runChangelogCleanupOnce',
];
const REMOVED_RULES_EXPORTS = [
    'PLAN_HINT_TIMEOUT_MS',
    'PLAN_HINT_NOTE_PREFIX',
    'PLAN_HINT_EXTRACT_SYSTEM',
    'PLAN_HINT_DRIFT_NOTE_PREFIX',
    'PLAN_HINT_DRIFT_MAX',
    'buildPlanHintPrompt',
    'resolvePlanDriftTitle',
    'parsePlanHint',
];

test('T-A5 index / rules 不再导出执行方案 / 文档 / 清理相关函数与常量', () => {
    for (const name of REMOVED_INDEX_EXPORTS) {
        assert.equal(Object.prototype.hasOwnProperty.call(index, name), false, `★ index 不再导出 ${name}`);
    }
    for (const name of REMOVED_RULES_EXPORTS) {
        assert.equal(Object.prototype.hasOwnProperty.call(rules, name), false, `★ rules 不再导出 ${name}`);
    }
    // 仍保留的既有导出还在（避免误伤）。
    for (const name of ['apply', 'injectWithAudit']) {
        assert.ok(name in index || name in rules, `★ 既有导出 ${name} 仍在`);
    }
    // ★ 2026-12-19 v4：会话开始状态行注入已随旧注入通道整套删除（buildSessionStatusLine / SESSION_STATUS_LINE_MAX 不再存在）。
    assert.equal(Object.hasOwn(rules, 'buildSessionStatusLine'), false, 'v4：buildSessionStatusLine 已随状态行注入退场');
    assert.equal(Object.hasOwn(rules, 'SESSION_STATUS_LINE_MAX'), false, 'v4：SESSION_STATUS_LINE_MAX 已退场');
    assert.equal(typeof index.apply, 'function');
});

test('T-A5 源码守卫：运行层无残留名字、无已删模块导入、turn-stopping 不再调方案抽取', () => {
    const indexSrc = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
    const rulesSrc = fs.readFileSync(new URL('../src/rules.js', import.meta.url), 'utf8');
    const bannedInIndex = [
        ...REMOVED_INDEX_EXPORTS,
        'PLAN_HINT_', 'buildPlanHintPrompt', 'parsePlanHint', 'resolvePlanDriftTitle',
        'planWorkItemsOf', 'planSourceText', 'CHANGELOG_SYNC_TOOLS', 'changelogCleanupRan',
        "from './plan.js'", "from './changelog.js'", "from './changelog-store.js'",
        'planVersion', 'execDoc', 'exec-doc', 'workItemId', 'syncChangelog', 'writeChangelogDoc',
        'writeExecDoc', 'renderPlanExecDoc', 'goalDirPath',
    ];
    for (const token of bannedInIndex) {
        assert.equal(indexSrc.includes(token), false, `★ src/index.js 不应再出现 ${token}`);
    }
    const bannedInRules = [
        ...REMOVED_RULES_EXPORTS, 'workItemId', 'planVersion', '方案 v', '方案版本',
    ];
    for (const token of bannedInRules) {
        assert.equal(rulesSrc.includes(token), false, `★ src/rules.js 不应再出现 ${token}`);
    }
    // rules 的契约迁移不再带出 plan / execDoc / workItemId；返回只含 canonical 四键。
    const migrated = rules.migrateAcceptanceToMilestones({
        objective: 'x',
        allow: ['a'],
        deny: ['b'],
        plan: { version: 3 },
        execDoc: '# doc',
        milestones: [{ id: 'm1', title: '面板收成两列', workItemId: 'w1', acceptance: [] }],
    });
    assert.deepEqual(Object.keys(migrated).sort(), ['allow', 'deny', 'milestones', 'objective'], '★ 迁移结果只含 canonical 字段（显式剔除 plan/execDoc/workItemId）');
    assert.equal('plan' in migrated, false);
    assert.equal('execDoc' in migrated, false);
    assert.equal('workItemId' in migrated.milestones[0], false, '★ 读侧容错忽略 workItemId，不回显');
});

test('T-A5 turn-stopping：带 LLM 上下文时 llm.stream 调用 0 次；不写 plan-hint:/plan-drift:；历史 plain-notes 原样保留', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-plan-runtime-removal-'));
    const handlers = new Map();
    let llmCalls = 0;
    const llm = {
        stream: () => {
            llmCalls += 1;
            throw new Error('运行层不应再调用 LLM 做计划 / 漂移抽取');
        },
    };
    const ctx = {
        logger: quiet,
        provide: () => {},
        reflect: { get: (name) => (name === 'llm' ? llm : undefined) },
        inject: (_deps, cb) => cb({
            tools: { register: () => () => {}, guard: () => () => {} },
            effect: () => {},
        }),
        on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    try {
        // 历史 plain-notes.json（含旧 plan-hint / plan-drift 键 + 一条普通附注）：不删、不清洗、不改写。
        const plainFile = path.join(dir, 'plain-notes.json');
        const historical = JSON.stringify({
            'plan-hint:session-old': '（模型自述，未经确认）计划：旧计划',
            'plan-drift:session-old:w1': '（方案漂移提示 · 不阻断）旧漂移',
            'human-note': '普通附注原样保留',
        }, null, 2) + '\n';
        fs.writeFileSync(plainFile, historical, 'utf8');
        const beforeStat = fs.statSync(plainFile);

        const service = apply(ctx, { stateDir: dir });
        const sid = 'session-old';
        await service.ledger.append({
            goalId: sid, revision: 1, at: 1000, kind: 'declare', from: null, to: CONTRACT, reason: '声明', by: 'model',
        });
        // 喂一条足以让旧实现触发计划 / 漂移抽取的助手输出。
        handlers.get('session/event')({ id: sid }, {
            type: 'assistant/message',
            data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: '已完成：面板收成两列。' }] } },
        });
        await handlers.get('agent/turn-stopping')({ agent: { session: { id: sid } } });
        assert.equal(llmCalls, 0, '★★ turn-stopping 不再调用 LLM（计划 / 漂移抽取已删除）');
        const contentAfter = fs.readFileSync(plainFile, 'utf8');
        assert.equal(contentAfter, historical, '★★ 历史 plain-notes.json 不被删、不清洗、不被追加 plan-hint:/plan-drift:');
        assert.equal(fs.statSync(plainFile).mtimeMs, beforeStat.mtimeMs, '★ 文件 mtime 不变（未被改写）');
        // 没有别的 plain-notes.json（比如会话子目录）被新建。
        const plainNotesFiles = [];
        const walk = (d) => {
            for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
                const full = path.join(d, entry.name);
                if (entry.isDirectory()) walk(full);
                else if (entry.name === 'plain-notes.json') plainNotesFiles.push(full);
            }
        };
        walk(dir);
        assert.deepEqual(plainNotesFiles, [plainFile], '★ 不新建任何 plain-notes 文件');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('T-A6 状态行（v4 → B+C）：旧会话开始状态行/方案提示不再注入，只剩合法的新 B 进度行（≤120 码点）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-plan-runtime-status-'));
    const handlers = new Map();
    const ctx = {
        logger: quiet,
        provide: () => {},
        reflect: { get: () => undefined },
        inject: (_deps, cb) => cb({
            tools: { register: () => () => {}, guard: () => () => {} },
            effect: () => {},
        }),
        on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    try {
        const service = apply(ctx, { stateDir: dir });
        const sid = 'session-status-removal';
        await service.ledger.append({
            goalId: sid, revision: 1, at: 1000, kind: 'declare', from: null,
            to: { ...CONTRACT, plan: { version: 4, status: 'approved' } },
            reason: '声明', by: 'model',
        });
        const decision = await handlers.get('agent/pre-step')(
            { agent: { session: { id: sid } }, turn: 1 },
            async () => ({ messages: [{ role: 'user', id: 'u1', source: { kind: 'user' }, content: [{ type: 'text', text: '开工' }] }] }),
        );
        const systemTexts = (Array.isArray(decision?.messages) ? decision.messages : [])
            .filter((m) => m?.source?.kind === 'system')
            .map((m) => (Array.isArray(m?.content) ? m.content.map((part) => String(part?.text ?? '')).join('') : String(m?.content ?? '')));
        // ★★ 2026-12-26（B+C / t19 更新旧口径）：旧「会话开始状态行（含方案版本）」注入确实已退场；
        //   第一轮 pre-step 现在合法注入的是 B 的极短进度行（契约 §5.2：未勾 N 项 + 下一项 + 看证据提示）。
        //   这里**不放宽成「任意系统文本都行」**：必须恰好是那一条进度行（逐字钉住 + 抬头 + ≤120 码点），
        //   并保留旧状态行 / 旧方案提示字样一律不得回流的反证。
        assert.deepEqual(
            systemTexts,
            ['【目标进度】未勾 1 项｜下一项：m1/a1 面板收成两列｜goal_milestone(action:"list") 看证据'],
            '★★ 带 plan 的旧 declare 不再产生旧会话开始状态行；系统注入只能是合法的 B 极短进度行（逐字）',
        );
        assert.ok(systemTexts[0].startsWith('【目标进度】'), '★ 只允许新 B 进度行抬头（旧状态行抬头不得回来）');
        assert.ok(Array.from(systemTexts[0]).length <= 120, `★ B 进度行必须 ≤120 码点（实际 ${Array.from(systemTexts[0]).length}）`);
        const decisionJson = JSON.stringify(decision?.messages ?? []);
        assert.equal(decisionJson.includes('目标：'), false, '旧状态行文案不得出现');
        for (const gone of ['方案 v', '方案版本', '执行方案', '执行文档', 'plan-hint', 'plan-drift', 'buildSessionStatusLine']) {
            assert.equal(decisionJson.includes(gone), false, `★ 旧状态行 / 旧方案提示字样不得回流：${gone}`);
        }
        // 反证：旧统一注入通道若复活会在进度行之外多出系统消息（或被旧抬头顶替）⇒ 上面逐字 deepEqual 会红。
        assert.equal(
            systemTexts.some((text) => text.includes('目标：') || text.includes('方案版本')),
            false,
            '★ 系统消息里不许夹带旧状态行 / 方案版本',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
