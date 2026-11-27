/**
 * ★★ t39（2026-11-28 真机事故）：`goal_debts` 因「异常提醒」取值越界 → **整只工具报废**。
 *
 * 真机读数（修前基线）：
 *   账本文件 2273 个 / 欠账行 2424 条 / **越界 265 条** / **含越界的会话 70 个**
 *   取值直方图：{"temp-file":1301,"loose-end":438,"promise":299,"anomaly":265,"owed":121}
 *
 * 根因链（三段，缺一不可）：
 *   ① `src/debts.js` 的 reduceDebts 把「异常提醒」重分类成 `type='anomaly'`；
 *   ② `src/tools.js` 的 output.schema 里 `kind` 的 enum 只有四类欠账（DEBT_KINDS）；
 *   ③ `debts` / `coveredByMilestone` 两份 item schema 都是 `additionalProperties:false`
 *      + enum 严格校验 → **清单里一条越界，整次输出被宿主判成 `invalid output`**
 *      → 70 个会话的 goal_debts 完全报废（模型一条欠账都读不出来）。
 *
 * 本文件钉住修法（**行为级**：真的建账本、真的调工具、真的对 schema 校验）：
 *   ① 异常提醒单独走 `anomalies` 数组（不再混进 `debts`）；
 *   ② 产出侧加 `DEBT_KINDS` 白名单兜底（将来账本混进怪值也不让工具报废）；
 *   ③ `anomalies` 键**永远在**（严格 schema 的 required：少一个键整次输出同样被拒）。
 *
 * ★ 为什么以前任何测试都没红：`test/output-schema-drift.test.mjs` 是「拿工具真实返回值
 *   对 output.schema 校验」的全工具守卫 —— 它这次没抓到，是因为**夹具里没有 anomaly 记录**。
 *   本文件补上那份夹具。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { createDebtService } from '../src/tools.js';
import { ANOMALY_KIND, DEBT_KINDS, TOOL_ANOMALY_CHECK_ID } from '../src/debts.js';

const SESSION = 'session-t39-anomaly-0001';
const EXEC = { agent: { session: { id: SESSION } } };

/**
 * 按宿主的严格规则校验一次工具返回值。
 *
 * ★ 与 `test/output-schema-drift.test.mjs` 里那份**同口径**（那边守全工具，这边守单工具）。
 *   （两份各留一份是故意的：漂移守卫那份不许被别的用例 import —— import 它会把它的
 *    用例重复注册一遍。）
 *
 * @param {any} value 工具真实返回值。
 * @param {any} schema 该工具的 output.schema。
 * @param {string} at 报错位置前缀。
 * @returns {void} 不合规直接抛。
 */
function assertMatchesSchema(value, schema, at = 'value') {
    if (!schema || typeof schema !== 'object') return;
    if (Array.isArray(schema.oneOf)) {
        const errors = [];
        for (const branch of schema.oneOf) {
            try { assertMatchesSchema(value, branch, at); return; } catch (error) {
                errors.push(String(error?.message ?? ''));
            }
        }
        throw new Error(`${at}: 没有一个 oneOf 分支匹配（${errors.join(' | ')}）`);
    }
    if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
        throw new Error(`${at}: ${JSON.stringify(value)} 不在 enum 里`);
    }
    if (schema.const !== undefined && value !== schema.const) {
        throw new Error(`${at}: 期望 const ${JSON.stringify(schema.const)}`);
    }
    if (schema.type === 'object') {
        if (value === null || typeof value !== 'object' || Array.isArray(value)) {
            throw new Error(`${at}: 应该是对象，实际是 ${value === null ? 'null' : typeof value}`);
        }
        const props = schema.properties ?? {};
        for (const name of schema.required ?? []) {
            if (!(name in value)) throw new Error(`${at}.${name}: required 但返回里没有`);
        }
        if (schema.additionalProperties === false) {
            for (const name of Object.keys(value)) {
                if (!(name in props)) throw new Error(`${at}.${name}: 不在 schema 声明的属性里（additionalProperties: false）`);
            }
        }
        for (const [name, sub] of Object.entries(props)) {
            if (name in value && value[name] !== undefined) assertMatchesSchema(value[name], sub, `${at}.${name}`);
        }
        return;
    }
    if (schema.type === 'array') {
        if (!Array.isArray(value)) throw new Error(`${at}: 应该是数组`);
        if (schema.items) value.forEach((item, i) => assertMatchesSchema(item, schema.items, `${at}[${i}]`));
        return;
    }
    if (schema.type === 'string' && typeof value !== 'string') throw new Error(`${at}: 应该是字符串`);
    if (schema.type === 'boolean' && typeof value !== 'boolean') throw new Error(`${at}: 应该是布尔`);
    if (schema.type === 'integer' && !Number.isInteger(value)) throw new Error(`${at}: 应该是整数`);
    if (schema.type === 'number' && typeof value !== 'number') throw new Error(`${at}: 应该是数字`);
    if (schema.type === 'null' && value !== null) throw new Error(`${at}: 应该是 null`);
}

/**
 * 造一个「端口直接返回指定行」的账本（**不经过 reduceDebts**）。
 *
 * ★ 用途：喂「读侧不认得」的怪记录 —— 白名单兜底那一条用例要的就是这种。
 *
 * @param {any[]} rows 归约后的欠账行。
 * @returns {any} 账本。
 */
function stubLedger(rows) {
    return {
        read: async () => null,
        history: async () => [],
        all: async () => [],
        append: async (entry) => entry,
        currentRevision: async () => 0,
        contract: async () => null,
        debts: async () => rows,
        allDebts: async () => rows.map((row) => ({ sessionId: SESSION, ...row })),
        readHealth: async () => 'ok',
    };
}

/** 拿 goal_debts 这个工具。 */
function queryTool(ledger) {
    const tool = buildGoalToolDefinitions({ ledger }).find((item) => item.name === 'goal_debts');
    assert.ok(tool, 'goal_debts 这个工具必须注册');
    return tool;
}

/** 归约后的欠账行（形状与 reduceDebts 的输出一致）。 */
function row(over = {}) {
    return {
        id: 't39-anom-0001',
        type: 'promise',
        content: '一条普通欠账',
        evidence: 'docs/x.md',
        dueHint: '',
        status: 'open',
        at: 1700000000000,
        settledAt: null,
        settleHow: '',
        source: 'model',
        check: '',
        milestone: '',
        anchor: null,
        ...over,
    };
}

test('★★ t39-① 账本里有「工具可能坏了」那条（check=tool-failed-broken）→ goal_debts 的返回值必须过得了自己的 output.schema', async () => {
    // ★ 走**真链路**：欠账服务落账 → 读取侧 reduceDebts 重分类 → 产出侧组装。
    //   落的是**历史口径**那一条：type='loose-end' + check='tool-failed-broken'
    //   （真实账本里那 265 条就是这么写的）。
    const ledger = createLedger(memoryLedgerPort());
    const debts = createDebtService({ ledger, logger: { warn() {}, info() {}, error() {}, debug() {} } });
    const added = await debts.add({
        sessionId: SESSION,
        type: 'loose-end',
        content: '工具 pwsh 可能坏了（连续失败 3 次）',
        evidence: 'pwsh exit code 1 ×3',
        check: TOOL_ANOMALY_CHECK_ID,
        source: 'auto',
    });
    assert.equal(added.ok, true, '这条提醒要能落进账本');

    // 读取侧确实把它重分类成 anomaly（这是根因 ①，也是本用例的前提）。
    const listed = await debts.list(SESSION);
    assert.equal(listed.length, 1, '账本里要真有一条');
    assert.equal(listed[0].type, ANOMALY_KIND, '★ 读取侧把它重分类成 anomaly（根因①）');
    assert.equal(DEBT_KINDS.includes(listed[0].type), false, 'anomaly 不在四类欠账白名单里');

    const tool = queryTool(ledger);
    const value = await tool.execute({}, EXEC);
    assert.equal(value.ok, true, '工具要正常返回（不是报错）');
    // ★★★ 核心断言：整次输出必须过得了自己的严格 schema
    //   （修前这一句会炸：`value.debts[0].kind` 不在 enum 里 → 宿主判 invalid output → 整只工具报废）。
    assertMatchesSchema(value, tool.output.schema, 'value');
});

test('★★ t39-② 同一条记录 → anomalies 里看得见，debts 里没有它', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const debts = createDebtService({ ledger, logger: { warn() {}, info() {}, error() {}, debug() {} } });
    const added = await debts.add({
        sessionId: SESSION,
        type: 'loose-end',
        content: '工具 pwsh 可能坏了（连续失败 3 次）',
        evidence: 'pwsh exit code 1 ×3',
        check: TOOL_ANOMALY_CHECK_ID,
        source: 'auto',
    });
    assert.equal(added.ok, true);

    const tool = queryTool(ledger);
    const value = await tool.execute({}, EXEC);
    assertMatchesSchema(value, tool.output.schema, 'value');

    assert.ok(Array.isArray(value.anomalies), '★★ anomalies 键永远在（严格 schema 的 required）');
    assert.equal(value.anomalies.length, 1, '★ 那条异常提醒要出现在 anomalies 里');
    const one = value.anomalies[0];
    assert.equal(one.kind, ANOMALY_KIND, '★ anomalies 里的 kind 固定是 anomaly');
    assert.equal(one.check, TOOL_ANOMALY_CHECK_ID, '★ check 要原样带出来（模型据此认出是哪个提醒）');
    assert.equal(one.content, '工具 pwsh 可能坏了（连续失败 3 次）', '★ 内容一个字不许丢');
    assert.equal(one.id, added.debtId, '★ id 要对得上（模型据此 goal_settle）');
    assert.ok(one.id !== '', '★ id 不许是空串');

    // ★ 它**不许**混进主清单（主清单的 kind enum 只有四类欠账）。
    assert.equal(value.debts.length, 0, '★ 异常提醒不进 debts 主清单');
    for (const item of value.debts) {
        assert.ok(DEBT_KINDS.includes(item.kind), `主清单里的 kind 必须在白名单里，实际 ${item.kind}`);
    }
    // ★ 人读的 message 里也要提一嘴（否则模型根本不知道有这条提醒）。
    assert.match(value.message, /异常提醒/, '★ message 要说清有异常提醒');
});

test('★★ t39-③ 对照组：只有普通欠账 → debts 有它、anomalies 是空数组（键一样在）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const debts = createDebtService({ ledger, logger: { warn() {}, info() {}, error() {}, debug() {} } });
    await debts.add({ sessionId: SESSION, type: 'promise', content: '补 README', evidence: 'docs/README.md' });

    const tool = queryTool(ledger);
    const value = await tool.execute({}, EXEC);
    assertMatchesSchema(value, tool.output.schema, 'value');
    assert.equal(value.debts.length, 1, '★ 普通欠账照旧在主清单里');
    assert.equal(value.debts[0].kind, 'promise', '★ kind 一字不改');
    assert.ok(Array.isArray(value.anomalies), '★★ anomalies 键永远在');
    assert.equal(value.anomalies.length, 0, '★ 没有异常提醒时是空数组（不是缺键）');
    assert.equal(value.total, 1, '★ total 仍是范围内的欠账条数');
});

test('★★ t39-④ 白名单兜底：账本里混进「四类欠账之外」的怪类型 → 不进 debts，但**整只工具不许报废**', async () => {
    // ★ 模拟「将来账本里再混进怪值」：type='weird-kind'（不在 DEBT_KINDS 里、也不是 anomaly）。
    const weird = row({ id: 't39-weird-0001', type: 'weird-kind', content: '一条类型不认识的记录' });
    const tool = queryTool(stubLedger([weird]));
    const value = await tool.execute({}, EXEC);
    assert.equal(value.ok, true, '工具要正常返回');
    assertMatchesSchema(value, tool.output.schema, 'value');
    assert.equal(value.debts.length, 0, '★ 类型不在白名单的记录不进 debts');
    assert.ok(Array.isArray(value.anomalies), 'anomalies 键在');
    assert.equal(value.anomalies.length, 0, '★ 它也不是异常提醒，不许混进 anomalies');
    assert.match(value.message, /类型不在四类欠账里/, '★ 计数报出来，不许悄悄吞掉');
});

test('★★ t39-⑤ 反证（守卫不是摆设）：把一条 kind=anomaly 塞回 debts → schema 校验必须当场红', async () => {
    // ★ 这条钉住「enum 真的在拦」：修前的那次事故就是这个形状。
    //   做法：拿**真产出**当底稿，手工把一条 kind='anomaly' 塞回 debts，
    //   再拿它去过 schema 校验 —— 必须红（enum 越界 = 宿主会判 invalid output）。
    //   ★ 为什么不是「往账本里塞一条 anomaly 看工具会不会报错」：
    //     产出侧现在**正确地**把它分到 anomalies 了（那正是修好的证据），
    //     所以反证必须落在「产出物被人为改坏」这一层。
    const tool = queryTool(stubLedger([row()]));
    const value = await tool.execute({}, EXEC);
    assert.equal(value.debts.length, 1, '★ 先有一条正常欠账当底稿');
    const broken = { ...value, debts: [{ ...value.debts[0], kind: ANOMALY_KIND }] };
    assert.throws(
        () => assertMatchesSchema(broken, tool.output.schema, 'value'),
        /anomaly/u,
        '★★ debts 里出现 kind=anomaly 必须被 schema 拒（这就是 2026-11-28 真机事故的形状）',
    );
});
