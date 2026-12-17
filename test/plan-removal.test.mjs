/**
 * impl-A 服务端移除守卫：执行方案 / 执行文档 / 调整记录落盘整套不再存在。
 *
 * 守的行为（对应契约 T-A1 / T-A2 / T-A4 / T-A7）：
 *   · src/plan.js、src/changelog-store.js、src/changelog.js 不存在，src 内无残留 import；
 *   · 工具参数 / 输出 schema / 模型可见文案不含 plan / planPatch / execDoc / workItemId 等；
 *   · 传已移除字段一律按未知字段明确失败，账本零写入；
 *   · 旧账本含 plan / execDoc / workItemId 可读、不暴露、不生效，amend 后新快照不再携带；
 *   · declare / amend / complete / waive 不创建也不修改 data/<goalId> 下的任何文档。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { buildStatePayload } from '../src/state-route.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = path.join(ROOT, 'src');
const SILENT = { warn() {}, error() {}, info() {}, log() {}, debug() {} };
const EXEC = (id) => ({ agent: { session: { id } } });
const toolOf = (defs, name) => defs.find((one) => one.name === name);

test('T-A1：已删除模块不存在，src 内无残留 import / 导出', () => {
    for (const file of ['plan.js', 'changelog-store.js', 'changelog.js']) {
        assert.equal(fs.existsSync(path.join(SRC, file)), false, `src/${file} 必须已删除`);
    }
    const files = fs.readdirSync(SRC).filter((name) => name.endsWith('.js'));
    for (const name of files) {
        const source = fs.readFileSync(path.join(SRC, name), 'utf8');
        assert.doesNotMatch(
            source,
            /from\s+['"]\.\/(plan|changelog-store|changelog)\.js['"]/u,
            `${name} 不许再 import 已删模块`,
        );
    }
    // 我负责的服务端文件里，移除标识符零命中（注释也算）。
    const banned = /planPatch|execDoc|exec-doc|changelog-store|renderPlanExecDoc|writeExecDoc|readExecDoc|normalizePlan|planPatchInto|applyPlanVersion|classifyContractChange|planImpactOf|planScopeOf|planWorkItemsOf|planProgressOf|planVersion|hasPlan|planScope|recentChanges|workItemId|方案版本|执行方案|执行文档/u;
    for (const name of ['tools.js', 'state-route.js', 'ledger.js']) {
        const source = fs.readFileSync(path.join(SRC, name), 'utf8');
        assert.doesNotMatch(source, banned, `src/${name} 不得残留已移除机制标识符`);
    }
});

test('T-A2：工具 schema / 输出不含方案字段；模型可见文案不再教旧机制', () => {
    const defs = buildGoalToolDefinitions({ ledger: createLedger(memoryLedgerPort()), logger: SILENT });
    const allParams = JSON.stringify(defs.map((one) => ({ name: one.name, parameters: one.parameters, description: one.description })));
    assert.doesNotMatch(allParams, /planPatch|execDoc|workItemId|执行方案|执行文档|方案版本|方案 v/u);
    assert.doesNotMatch(allParams, /"plan"|"planPatch"|"execDoc"|"workItemId"|and plan \(the execution plan\)/u);
    const outputs = JSON.stringify(defs.map((one) => one.output?.schema ?? {}));
    assert.doesNotMatch(outputs, /planVersion|hasPlan|planScope|recentChanges|execDocPath|execDoc|workItemId|"plan"/u);

    const lifecycle = toolOf(defs, 'goal_lifecycle');
    const props = Object.keys(lifecycle.parameters.properties);
    for (const removed of ['plan', 'planPatch', 'execDoc']) {
        assert.equal(props.includes(removed), false, `goal_lifecycle 参数表不得含 ${removed}`);
    }
    const milestone = toolOf(defs, 'goal_milestone');
    assert.equal(Object.keys(milestone.parameters.properties).includes('workItemId'), false);
    assert.equal(
        String(milestone.description).includes('workItemId'),
        false,
        'goal_milestone 描述不再出现 workItemId',
    );
});

test('T-A2：declare / amend 传 plan、planPatch、execDoc 或 milestone.add 传 workItemId → 明确失败点名，账本零写入', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ ledger, logger: SILENT, now: () => 1_700_000_000_000, downgradeApproved: async () => true });
    const goal = toolOf(defs, 'goal_lifecycle');
    const milestone = toolOf(defs, 'goal_milestone');
    const sessionId = 'pr-reject';
    const exec = EXEC(sessionId);

    const declared = await goal.execute({ action: 'declare', objective: '正常目标', milestones: [{ id: 'm1', title: '里程碑一' }] }, exec);
    assert.equal(declared.ok, true, declared.message);
    const before = await ledger.currentRevision(sessionId);

    for (const [action, args, field] of [
        ['declare', { action: 'declare', objective: '另一目标', plan: { id: 'p1' } }, 'plan'],
        ['declare', { action: 'declare', objective: '另一目标', execDoc: '## 背景与目标\nx' }, 'execDoc'],
        ['amend', { action: 'amend', reason: '补一点修订内容', plan: { id: 'p1' } }, 'plan'],
        ['amend', { action: 'amend', reason: '补一点修订内容', planPatch: { constraints: ['x'] } }, 'planPatch'],
        ['amend', { action: 'amend', reason: '补一点修订内容', execDoc: '## 背景与目标\nx' }, 'execDoc'],
    ]) {
        const result = await goal.execute(args, exec);
        assert.equal(result.ok, false, `${action} 带 ${field} 必须失败`);
        assert.match(String(result.message), new RegExp(field, 'u'), `失败文案要点名 ${field}`);
        assert.match(String(result.message), /不接受这些字段/u, '按未知字段规则拒');
        assert.equal(await ledger.currentRevision(sessionId), before, `${field} 被拒后账本零写入`);
    }

    // goal_milestone(action:"add") 传 workItemId → 未知字段明确失败，账本零写入。
    const added = await milestone.execute({ action: 'add', title: '新里程碑', workItemId: 'w1' }, exec);
    assert.equal(added.ok, false, 'milestone.add 传 workItemId 必须失败');
    assert.match(String(added.message), /workItemId/u, '失败文案要点名 workItemId');
    assert.equal(await ledger.currentRevision(sessionId), before, '被拒后账本零写入');
    // 直接带 workItemId 的里程碑声明同样被拒。
    const declOld = await goal.execute({
        action: 'declare',
        objective: '另一目标',
        milestones: [{ id: 'm2', title: '带 workItemId', workItemId: 'w1' }],
    }, exec);
    assert.equal(declOld.ok, false, 'milestones[].workItemId 必须被拒');
    assert.match(String(declOld.message), /workItemId/u);

    const status = await goal.execute({ action: 'status' }, exec);
    assert.equal(status.ok, true);
    for (const key of ['plan', 'planVersion', 'hasPlan', 'planScope', 'recentChanges', 'execDocPath']) {
        assert.equal(Object.prototype.hasOwnProperty.call(status, key), false, `status 不得返回 ${key}`);
    }
    const listed = await milestone.execute({ action: 'list' }, exec);
    assert.equal(listed.ok, true);
    for (const item of listed.milestones) {
        assert.equal(Object.prototype.hasOwnProperty.call(item, 'workItemId'), false, 'milestone list 项不得有 workItemId');
    }
    assert.equal('execDoc' in buildStatePayload({ sessionId, entries: [] }), false, 'state payload 无 execDoc');
});

test('T-A7：旧账本含 plan / execDoc / workItemId 可读、不暴露；amend 后新快照不带旧方案，原始旧条目保留', async () => {
    const sessionId = 'pr-legacy';
    // 自定义内存端口：预置一条**原始旧条目**（模拟旧版写入的磁盘行，不经过当前写侧规范化）。
    const legacyRows = [];
    const oldPlan = {
        id: 'plan-1',
        version: 3,
        status: 'approved',
        objective: '旧方案目标',
        scope: { in: ['src/**'], out: ['dist/**'] },
        workItems: [{ id: 'w1', title: '旧工作项', detail: '', dependsOn: [] }],
        changelog: [{ version: 3, at: 1, what: '旧变更' }],
    };
    const oldSnapshot = {
        objective: '旧目标',
        allow: ['src/**'],
        deny: ['dist/**'],
        plan: oldPlan,
        execDoc: '## 背景与目标\n旧手写文档',
        milestones: [{
            id: 'm1',
            title: '旧里程碑',
            trigger: '旧原话',
            workItemId: 'w1',
            acceptance: [{ id: 'a1', claim: '旧验收', checks: [], judge: 'human', rubric: [] }],
        }],
    };
    const rawDeclare = {
        goalId: sessionId,
        revision: 1,
        at: 1000,
        kind: 'declare',
        from: null,
        to: oldSnapshot,
        reason: '旧账本声明（含历史方案字段）',
        by: 'model',
    };
    legacyRows.push(rawDeclare);
    const port = {
        kind: 'memory',
        async load(goalId) { return legacyRows.filter((one) => one.goalId === goalId); },
        async append(goalId, entry) { legacyRows.push(entry); },
        async listGoalIds() { return [...new Set(legacyRows.map((one) => one.goalId))]; },
        snapshotSync() { return Object.fromEntries([...new Set(legacyRows.map((one) => one.goalId))].map((id) => [id, legacyRows.filter((one) => one.goalId === id)])); },
    };
    const ledger = createLedger(port);

    const contract = await ledger.read(sessionId);
    assert.ok(contract, '旧账本必须可读');
    assert.equal(JSON.stringify(contract).includes('"plan"'), false, '运行时契约不含 plan');
    assert.equal(JSON.stringify(contract).includes('execDoc'), false, '运行时契约不含 execDoc');
    assert.equal(JSON.stringify(contract).includes('workItemId'), false, '运行时契约不含 workItemId');
    assert.equal(contract.objective, '旧目标');

    const historyBefore = await ledger.history(sessionId);
    const rawBeforeRead = historyBefore.find((one) => one.kind === 'declare');
    assert.ok(rawBeforeRead?.to?.plan, '原始旧条目里的 plan 原样保留');
    assert.equal(rawBeforeRead.to.execDoc, oldSnapshot.execDoc, '原始旧条目里的 execDoc 原样保留');
    assert.ok(rawBeforeRead.to.milestones?.[0]?.workItemId, '原始旧条目里的 workItemId 原样保留');
    const rawBefore = JSON.stringify(rawDeclare);

    const defs = buildGoalToolDefinitions({ ledger, logger: SILENT, now: () => 2_000_000_000_000, downgradeApproved: async () => true });
    const goal = toolOf(defs, 'goal_lifecycle');
    const amended = await goal.execute({ action: 'amend', reason: '旧账本上修订一次目标说明', objective: '新目标' }, EXEC(sessionId));
    assert.equal(amended.ok, true, `旧账本 amend 必须成功：${String(amended.message ?? '')}`);

    const historyAfter = await ledger.history(sessionId);
    const newAmend = historyAfter.filter((one) => one.kind === 'amend').pop();
    assert.ok(newAmend, 'amend 已落账');
    assert.equal(JSON.stringify(newAmend.to).includes('"plan"'), false, '新快照 to 不带 plan');
    assert.equal(JSON.stringify(newAmend.to).includes('execDoc'), false, '新快照 to 不带 execDoc');
    assert.equal(JSON.stringify(newAmend.to).includes('workItemId'), false, '新快照 to 不带 workItemId');
    assert.equal(JSON.stringify(rawDeclare), rawBefore, '原始旧条目逐字节不变');
    const rawDeclareAfter = historyAfter.find((one) => one.kind === 'declare');
    assert.equal(rawDeclareAfter.to.plan.id, 'plan-1', '历史原始条目里的旧 plan 仍原样可查');
    const reread = await ledger.read(sessionId);
    assert.equal(reread.objective, '新目标');
    assert.equal('plan' in reread, false);
});

test('T-A4：declare / amend / complete / waive 不创建也不修改 data/<goalId> 下的文档', async () => {
    const dataDir = path.join(ROOT, 'data');
    const snapshot = () => {
        if (!fs.existsSync(dataDir)) return 'absent';
        const out = [];
        const walk = (dir, prefix) => {
            for (const name of fs.readdirSync(dir).sort()) {
                const full = path.join(dir, name);
                const stat = fs.statSync(full);
                const rel = prefix === '' ? name : `${prefix}/${name}`;
                if (stat.isDirectory()) {
                    out.push(`d:${rel}`);
                    walk(full, rel);
                } else {
                    out.push(`f:${rel}:${stat.size}:${stat.mtimeMs}:${fs.readFileSync(full, 'utf8').slice(0, 80)}`);
                }
            }
        };
        walk(dataDir, '');
        return out.join('|');
    };
    const before = snapshot();
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({
        ledger,
        logger: SILENT,
        now: () => 1_700_000_000_000,
        downgradeApproved: async () => true,
        confirmCompletion: async () => ({ confirmed: true, rejected: false, at: 1_700_000_000_001, quote: '确认收尾', question: '要不要现在收尾？' }),
    });
    const goal = toolOf(defs, 'goal_lifecycle');
    const milestone = toolOf(defs, 'goal_milestone');
    const sessionId = 'pr-no-docs';
    const exec = EXEC(sessionId);
    const declared = await goal.execute({
        action: 'declare',
        objective: '不写盘的目标',
        milestones: [{ id: 'm1', title: '里程碑', acceptance: [{ id: 'a1', claim: '验收一', judge: 'human', rubric: [] }] }],
    }, exec);
    assert.equal(declared.ok, true, declared.message);
    const amended = await goal.execute({ action: 'amend', reason: '把目标措辞改得更清楚一点', objective: '不写盘的目标（改）' }, exec);
    assert.equal(amended.ok, true, amended.message);
    const waived = await milestone.execute({ action: 'waive', milestoneId: 'm1', acceptanceId: 'a1', reason: '这条不再要求做完，豁免' }, exec);
    assert.equal(waived.ok, true, waived.message);
    const completed = await goal.execute({ action: 'complete', reason: '内容已做完，现在申请收尾' }, exec);
    assert.equal(completed.ok, true, completed.message);
    const after = snapshot();
    assert.equal(after, before, '工具调用不创建也不修改 data/ 下任何文档（含旧 exec-doc.md / changelog.md）');
    assert.equal(fs.existsSync(path.join(ROOT, 'data', sessionId)), false, '没有为本次调用创建 data/<goalId>');
});
