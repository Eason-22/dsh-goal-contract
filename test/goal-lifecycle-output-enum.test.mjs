/**
 * ★★★ 0.5.3 真机修复（t23）：`goal_lifecycle` 所有输出路径的**嵌套枚举值**与 `output.schema` 双向核对。
 *
 * 事故（真机 2026-12-16）：用户点完确认、真机走完 complete → 确认 → restart 时，宿主报
 *   `tool "goal_lifecycle" returned invalid output: "value.native.status" must be one of ["completed","skipped","degraded"]`
 * 根因：restart 在原生目标真的重同步成功（有 native-resync 记录）时给的是 `'resynced'`，
 * 而 `output.schema` 里 `native.status` 的 enum 只抄了 complete 那一路的三个值
 * （completed / skipped / degraded）⇒ 插件自己的输出违反自己声明的输出契约。
 * 账本里 restart 与 native-resync 其实都写成功了，**只是回执被宿主判废**（模型拿不到回执）。
 *
 * ★ 为什么现有守卫没抓到：behavior-contract-matrix 的 restart 格子用的是「不接原生同步」的夹具
 *   ⇒ 那条路给的是 `'skipped'` 或 `'degraded'`，永远走不到 `'resynced'`；别的守卫只查键集合不查枚举值。
 * ⇒ 本文件把 goal_lifecycle 的**每一条输出路径**都真跑一遍，用宿主同一套规则（assertMatchesSchema）
 *   校验返回值，并收集「实际产出过的枚举值」与「schema 声明的枚举值」双向核对：
 *     ① 产出 ⊆ 声明（断言，红了就是 invalid output）；
 *     ② 声明的每个值都真的有产出路径（对 value.status / native.status 断言 —— 防止声明里写了个永远拿不到的值）。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { assertMatchesSchema } from './_schema-assert.mjs';

const SILENT = { info() {}, warn() {}, debug() {}, error() {} };

/** 造一套真工具 + 真内存账本 + 按档位配原生同步/确认通道。 */
function makeEnv(kind) {
    const ledger = createLedger(memoryLedgerPort());
    const nativeCalls = [];
    let nativePhase = '';
    let nativeSync = null;
    const recording = {
        enabled: true,
        resolveEnabled: () => ({ enabled: true, source: 'default' }),
        describeSource: () => 'root',
        sync: async ({ objective }) => {
            nativeCalls.push({ op: 'sync', objective: String(objective ?? '') });
            nativePhase = 'active';
            return { status: 'created', phase: 'active' };
        },
        readState: async () => (nativePhase === '' ? null : { phase: nativePhase, objective: '', id: 'g1', revision: 1 }),
        complete: async () => {
            nativeCalls.push({ op: 'complete' });
            nativePhase = 'complete';
            return { status: 'completed', phase: 'complete' };
        },
    };
    const skipped = {
        enabled: false,
        resolveEnabled: () => ({ enabled: false, source: 'default' }),
        describeSource: () => 'root',
        sync: async () => ({ status: 'skipped', reason: 'disabled' }),
        readState: async () => null,
        complete: async () => ({ status: 'skipped', reason: 'disabled' }),
    };
    if (['native-record', 'confirm-pending', 'confirm-declined', 'confirm-confirmed'].includes(kind)) nativeSync = recording;
    if (kind === 'native-skipped') nativeSync = skipped;
    // ★★★ t32（高-1）：没接确认通道时 complete 只申请完成（fail-closed：先挂着等你）。
    //   非 confirm-* 档位给一条「第一次还没人答复 → 之后用户点头」的通道 ⇒ 这些用例的 complete
    //   调两次（第一次申请、第二次已确认）；confirm-* 三档仍按原来的固定回话。
    let autoConfirmN = 0;
    const autoConfirm = async () => {
        autoConfirmN += 1;
        return autoConfirmN === 1
            ? { confirmed: false, rejected: false, at: 0, quote: '', question: '' }
            : { confirmed: true, rejected: false, at: Date.now() + 60_000, quote: '完成了', question: '要收尾吗？' };
    };
    const isConfirmKind = ['confirm-pending', 'confirm-declined', 'confirm-confirmed'].includes(kind);
    const defs = buildGoalToolDefinitions({
        ledger,
        logger: SILENT,
        ...(nativeSync ? { nativeSync } : {}),
        downgradeApproved: async () => false,
        userSpokeAtLookup: () => 0,
        ...(!isConfirmKind ? { confirmCompletion: autoConfirm } : {}),
        ...(kind === 'confirm-pending' ? { confirmCompletion: async () => ({ confirmed: false, rejected: false, at: 0, quote: '', question: '' }) } : {}),
        ...(kind === 'confirm-declined' ? { confirmCompletion: async () => ({ confirmed: false, rejected: true, at: Date.now() + 60_000, quote: '还没完', question: '要收尾吗？' }) } : {}),
        ...(kind === 'confirm-confirmed' ? { confirmCompletion: async () => ({ confirmed: true, rejected: false, at: Date.now() + 60_000, quote: '完成了', question: '要收尾吗？' }) } : {}),
    });
    return {
        ledger, nativeCalls,
        lifecycle: defs.find((d) => d.name === 'goal_lifecycle'),
        milestone: defs.find((d) => d.name === 'goal_milestone'),
        byName: new Map(defs.map((d) => [d.name, d])),
    };
}

/** 收集 schema 里所有 enum 节点：`{ path: 'value.native.status', values: [...] }`。 */
function collectEnums(schema, base = 'value', out = []) {
    if (!schema || typeof schema !== 'object') return out;
    if (Array.isArray(schema.enum)) out.push({ path: base, values: schema.enum.slice() });
    if (schema.properties) for (const [k, v] of Object.entries(schema.properties)) collectEnums(v, `${base}.${k}`, out);
    if (schema.items) collectEnums(schema.items, `${base}[]`, out);
    return out;
}

/** 按 `value.native.status` / `value.debts[].kind` 这种路径取值；取不到返回 undefined。 */
function valueAtPath(value, path) {
    const parts = String(path).replace(/^value\.?/, '').split('.').filter((one) => one !== '');
    let cur = value;
    for (const part of parts) {
        if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
        const key = part.replace(/\[\]$/u, '');
        cur = Array.isArray(cur) ? cur[0] : cur[key];
    }
    return cur;
}

const DECLARE = {
    action: 'declare', objective: '把导出功能做完',
    milestones: [{ id: 'm1', title: '里程碑一', acceptance: [{ id: 'a1', claim: '第一条验收条目' }] }],
};
const ACCEPT = { action: 'accept', milestoneId: 'm1', acceptanceId: 'a1', evidence: 'node --version' };
const CLOSE_REASON = '收尾：验收条目都判完了';
const RESTART_REASON = '还有活没干完，重新开工';

/** 跑一个场景：逐调用 goal_lifecycle，返回值逐个过 schema 并记下产出的枚举值。 */
async function runScenario(label, kind, steps) {
    const env = makeEnv(kind);
    const exec = { agent: { session: { id: `t23-${label}` } }, callId: `c-${label}` };
    const results = [];
    for (const [toolName, args, tag] of steps) {
        const tool = env.byName.get(toolName);
        let value;
        try {
            value = await tool.execute(args, exec);
        } catch (error) {
            assert.fail(`★ [${label}/${tag}] 工具调用不该抛异常：${error?.message ?? error}`);
        }
        if (toolName === 'goal_lifecycle') results.push({ tag, value, schema: env.lifecycle.output.schema });
    }
    return results;
}

test('★★ 真机修复 t23：goal_lifecycle 每条输出路径都过得了自己的 output.schema；产出的枚举值 ⊆ 声明（含 restart 的 resynced）', async () => {
    const { lifecycle } = makeEnv('none');
    const enums = collectEnums(lifecycle.output.schema);
    assert.ok(enums.length > 0, '★ 必须能收集到 enum 节点（判据没写空）');
    const declared = new Map(enums.map((one) => [one.path, one.values]));
    assert.ok(declared.has('value.native.status'), '★ schema 里必须有 native.status 的 enum');
    assert.ok(declared.get('value.native.status').includes('resynced'), '★★ native.status 的 enum 必须声明 resynced（restart 重同步成功的真实返回值）');

    const scenarios = [
        // ── declare 一路 ──
        ['declare-native-record', 'native-record', [['goal_lifecycle', DECLARE, 'declare-ok']]],
        ['declare-native-skipped', 'native-skipped', [['goal_lifecycle', DECLARE, 'declare-ok']]],
        ['declare-no-native', 'none', [['goal_lifecycle', DECLARE, 'declare-ok']]],
        ['declare-reject', 'native-record', [['goal_lifecycle', { ...DECLARE, bogus: 1 }, 'declare-unknown-field']]],
        ['declare-reject-empty', 'native-record', [['goal_lifecycle', { action: 'declare', objective: '' }, 'declare-empty'], ['goal_lifecycle', { action: 'declare' }, 'declare-missing-action']]],
        // ── amend 一路 ──
        ['amend-ok', 'native-record', [['goal_lifecycle', DECLARE, 'declare'], ['goal_lifecycle', { action: 'amend', reason: '这是一段足够长的理由文本', objective: '把导出功能做完（含 CSV）' }, 'amend-ok']]],
        ['amend-skipped', 'native-skipped', [['goal_lifecycle', DECLARE, 'declare'], ['goal_lifecycle', { action: 'amend', reason: '这是一段足够长的理由文本', objective: '把导出功能做完（含 CSV）' }, 'amend-ok']]],
        ['amend-degraded', 'none', [['goal_lifecycle', DECLARE, 'declare'], ['goal_lifecycle', { action: 'amend', reason: '这是一段足够长的理由文本', objective: '把导出功能做完（含 CSV）' }, 'amend-ok']]],
        ['amend-reject', 'native-record', [['goal_lifecycle', DECLARE, 'declare'], ['goal_lifecycle', { action: 'amend', reason: '短' }, 'amend-short'], ['goal_lifecycle', { action: 'amend', objective: 'x' }, 'amend-no-reason'], ['goal_lifecycle', { action: 'amend', reason: '这是一段足够长的理由文本', bogus: 1 }, 'amend-unknown'], ['goal_lifecycle', { action: 'amend', reason: '这是一段足够长的理由文本', objective: 'x', allow: ['src/**'], bogus: 1 }, 'amend-unknown-2']]],
        ['amend-reject-no-goal', 'none', [['goal_lifecycle', { action: 'amend', reason: '这是一段足够长的理由文本', objective: 'x' }, 'amend-no-goal']]],
        // ── complete 一路 ──
        ['complete-no-goal', 'none', [['goal_lifecycle', { action: 'complete', reason: CLOSE_REASON }, 'complete-no-goal']]],
        ['complete-reject-short', 'native-record', [['goal_lifecycle', DECLARE, 'declare'], ['goal_lifecycle', { action: 'complete', reason: '短' }, 'complete-short']]],
        ['complete-reject-unfinished', 'native-record', [['goal_lifecycle', DECLARE, 'declare'], ['goal_lifecycle', { action: 'complete', reason: CLOSE_REASON }, 'complete-unfinished']]],
        ['complete-ok-native-record', 'native-record', [['goal_lifecycle', DECLARE, 'declare'], ['goal_milestone', ACCEPT, 'accept'], ['goal_lifecycle', { action: 'complete', reason: CLOSE_REASON }, 'complete-ok'], ['goal_lifecycle', { action: 'complete', reason: CLOSE_REASON }, 'complete-again']]],
        ['complete-ok-native-skipped', 'native-skipped', [['goal_lifecycle', DECLARE, 'declare'], ['goal_milestone', ACCEPT, 'accept'], ['goal_lifecycle', { action: 'complete', reason: CLOSE_REASON }, 'complete-pending-1'], ['goal_lifecycle', { action: 'complete', reason: CLOSE_REASON }, 'complete-ok']]],
        ['complete-ok-no-native', 'none', [['goal_lifecycle', DECLARE, 'declare'], ['goal_milestone', ACCEPT, 'accept'], ['goal_lifecycle', { action: 'complete', reason: CLOSE_REASON }, 'complete-pending-1'], ['goal_lifecycle', { action: 'complete', reason: CLOSE_REASON }, 'complete-ok']]],
        ['complete-pending', 'confirm-pending', [['goal_lifecycle', DECLARE, 'declare'], ['goal_milestone', ACCEPT, 'accept'], ['goal_lifecycle', { action: 'complete', reason: CLOSE_REASON }, 'complete-pending'], ['goal_lifecycle', { action: 'complete', reason: CLOSE_REASON }, 'complete-pending-2']]],
        ['complete-declined', 'confirm-declined', [['goal_lifecycle', DECLARE, 'declare'], ['goal_milestone', ACCEPT, 'accept'], ['goal_lifecycle', { action: 'complete', reason: CLOSE_REASON }, 'complete-pending'], ['goal_lifecycle', { action: 'complete', reason: CLOSE_REASON }, 'complete-declined']]],
        ['complete-confirmed', 'confirm-confirmed', [['goal_lifecycle', DECLARE, 'declare'], ['goal_milestone', ACCEPT, 'accept'], ['goal_lifecycle', { action: 'complete', reason: CLOSE_REASON }, 'complete-pending'], ['goal_lifecycle', { action: 'complete', reason: CLOSE_REASON }, 'complete-confirmed']]],
        // ── restart 一路（★ 真机出事的那条路）──
        ['restart-no-goal', 'none', [['goal_lifecycle', { action: 'restart', reason: RESTART_REASON }, 'restart-no-goal']]],
        ['restart-resynced', 'native-record', [['goal_lifecycle', DECLARE, 'declare'], ['goal_milestone', ACCEPT, 'accept'], ['goal_lifecycle', { action: 'complete', reason: CLOSE_REASON }, 'complete-pending-1'], ['goal_lifecycle', { action: 'complete', reason: CLOSE_REASON }, 'complete-ok'], ['goal_lifecycle', { action: 'restart', reason: RESTART_REASON }, 'restart-after-complete'], ['goal_lifecycle', { action: 'restart', reason: RESTART_REASON }, 'restart-on-active']]],
        ['restart-skipped', 'native-skipped', [['goal_lifecycle', DECLARE, 'declare'], ['goal_milestone', ACCEPT, 'accept'], ['goal_lifecycle', { action: 'complete', reason: CLOSE_REASON }, 'complete-pending-1'], ['goal_lifecycle', { action: 'complete', reason: CLOSE_REASON }, 'complete-ok'], ['goal_lifecycle', { action: 'restart', reason: RESTART_REASON }, 'restart-after-complete']]],
        ['restart-no-native', 'none', [['goal_lifecycle', DECLARE, 'declare'], ['goal_milestone', ACCEPT, 'accept'], ['goal_lifecycle', { action: 'complete', reason: CLOSE_REASON }, 'complete-pending-1'], ['goal_lifecycle', { action: 'complete', reason: CLOSE_REASON }, 'complete-ok'], ['goal_lifecycle', { action: 'restart', reason: RESTART_REASON }, 'restart-after-complete']]],
        ['restart-from-pending', 'confirm-pending', [['goal_lifecycle', DECLARE, 'declare'], ['goal_milestone', ACCEPT, 'accept'], ['goal_lifecycle', { action: 'complete', reason: CLOSE_REASON }, 'complete-pending'], ['goal_lifecycle', { action: 'restart', reason: RESTART_REASON }, 'restart-from-pending']]],
        ['restart-from-declined', 'confirm-declined', [['goal_lifecycle', DECLARE, 'declare'], ['goal_milestone', ACCEPT, 'accept'], ['goal_lifecycle', { action: 'complete', reason: CLOSE_REASON }, 'complete-pending'], ['goal_lifecycle', { action: 'complete', reason: CLOSE_REASON }, 'complete-declined'], ['goal_lifecycle', { action: 'restart', reason: RESTART_REASON }, 'restart-from-declined']]],
        // ── status 一路 ──
        ['status-empty', 'none', [['goal_lifecycle', { action: 'status' }, 'status-empty']]],
        ['status-after-accept', 'native-record', [['goal_lifecycle', DECLARE, 'declare'], ['goal_milestone', ACCEPT, 'accept'], ['goal_lifecycle', { action: 'status' }, 'status-after-accept']]],
        ['status-after-pending', 'confirm-pending', [['goal_lifecycle', DECLARE, 'declare'], ['goal_milestone', ACCEPT, 'accept'], ['goal_lifecycle', { action: 'complete', reason: CLOSE_REASON }, 'complete-pending'], ['goal_lifecycle', { action: 'status' }, 'status-after-pending']]],
        ['status-bad-action', 'none', [['goal_lifecycle', { action: 'bogus' }, 'status-bad-action'], ['goal_lifecycle', {}, 'status-missing-action']]],
    ];

    const produced = new Map(); // enumPath → Map(value → count)
    let checked = 0;
    for (const [label, kind, steps] of scenarios) {
        const results = await runScenario(label, kind, steps);
        for (const { tag, value, schema } of results) {
            checked += 1;
            assertMatchesSchema(value, schema, `value [${label}/${tag}]`);
            for (const { path, values } of enums) {
                const actual = valueAtPath(value, path);
                if (actual === undefined) continue;
                if (!produced.has(path)) produced.set(path, new Map());
                produced.get(path).set(actual, (produced.get(path).get(actual) || 0) + 1);
                assert.ok(
                    values.includes(actual),
                    `★★ [${label}/${tag}] ${path} = ${JSON.stringify(actual)} 不在 schema enum ${JSON.stringify(values)} 里 ⇒ 宿主会判 invalid output`,
                );
            }
        }
    }
    // ★ 判据自检：这次真跑了足够多的路径，且关键值真的出现过（判据不是恒真）。
    assert.ok(checked >= 30, `★ 应该校验到 ≥30 个 goal_lifecycle 返回值（实际 ${checked}）`);

    // ① 产出的 native.status：四个值都出现过 —— completed（complete 有原生同步）/ skipped（没重同步记录）/
    //    degraded（complete 没接原生同步）/ resynced（restart 重同步成功，★ 真机出事的那个值）。
    const nativeSeen = [...(produced.get('value.native.status')?.keys() ?? [])].sort();
    assert.deepEqual(
        nativeSeen,
        ['completed', 'degraded', 'resynced', 'skipped'],
        `★★ native.status 四个合法值都应被真实路径产出过（实际产出：${JSON.stringify(nativeSeen)}）`,
    );
    // ② status：四个合法值都出现过（ok / error / pending_confirmation / completion_declined）。
    const statusSeen = [...(produced.get('value.status')?.keys() ?? [])].sort();
    assert.deepEqual(
        statusSeen,
        [...declared.get('value.status')].sort(),
        `★★ value.status 声明的每个值都应有真实产出路径（声明 ${JSON.stringify(declared.get('value.status'))} / 产出 ${JSON.stringify(statusSeen)}）`,
    );
    // ③ state：active 与 complete 都出现过，且都在 GOAL_STATES 里（paused 属「等你拍板」那条路，不在这批场景里）。
    const stateSeen = [...(produced.get('value.state')?.keys() ?? [])].sort();
    assert.deepEqual(stateSeen, ['active', 'complete'], `★ state 产出：${JSON.stringify(stateSeen)}`);
    // ④ kind：产出的每个 kind 都在声明的 enum 里（上面逐次 assert 已保证；这里再点名关键几个）。
    const kindSeen = [...(produced.get('value.kind')?.keys() ?? [])];
    for (const k of ['declare', 'amend', 'complete', 'restart']) {
        assert.ok(kindSeen.includes(k), `★ kind 产出里应出现 ${k}（实际：${JSON.stringify(kindSeen)}）`);
    }
});

test('★ 真机修复 t23：restart 重同步成功 ⇒ native.status=resynced（语义不变：账本留痕 + 原生目标重新激活）；没同步记录 ⇒ skipped', async () => {
    const env = makeEnv('native-record');
    const exec = { agent: { session: { id: 't23-restart-semantics' } }, callId: 'c-sem' };
    await env.lifecycle.execute({ ...DECLARE }, exec);
    await env.milestone.execute({ ...ACCEPT }, exec);
    const asked = await env.lifecycle.execute({ action: 'complete', reason: CLOSE_REASON }, exec);
    assert.equal(asked.status, 'pending_confirmation', '★ t32 高-1：先申请完成（等你确认）');
    const closed = await env.lifecycle.execute({ action: 'complete', reason: CLOSE_REASON }, exec);
    assert.equal(closed.status, 'ok', '★ 用户确认后再调一次才真的收尾');
    assert.equal(closed.native.status, 'completed', '★ complete 一路：原生目标已结掉 ⇒ completed');
    assertMatchesSchema(closed, env.lifecycle.output.schema, 'value');
    env.nativeCalls.length = 0;
    const restarted = await env.lifecycle.execute({ action: 'restart', reason: RESTART_REASON }, exec);
    assert.equal(restarted.status, 'ok', '★ restart 成功');
    assert.equal(restarted.native.status, 'resynced', '★★ 有 native-resync 记录 ⇒ native.status=resynced');
    assertMatchesSchema(restarted, env.lifecycle.output.schema, 'value');
    assert.equal((await env.ledger.state('t23-restart-semantics')).state, 'active', '★ 恢复后「进行中」');
    const entries = await env.ledger.history('t23-restart-semantics');
    assert.ok(entries.some((one) => one?.kind === 'restart'), '★ 账本有 restart 留痕');
    assert.ok(entries.some((one) => one?.kind === 'native-resync'), '★ 账本有 native-resync 留痕');
    assert.ok(entries.some((one) => one?.kind === 'accept'), '★ 已打勾的验收一条不丢');
    assert.ok(env.nativeCalls.some((one) => one.op === 'sync'), '★ 原生目标被重新同步（重新激活）');
});
