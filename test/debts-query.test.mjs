/**
 * `goal_debts` 的**真机回归**：真机上这个工具一调用就崩
 * （Cannot read properties of undefined (reading 'length')）。
 *
 * ★ 为什么单开一个文件：以前的用例全走**内存端口 + 构造数据**，
 *   真实账本（文件端口）+ 真实条目形状这条路径**没人走过** ——
 *   账本端口返回 undefined / 抛异常时，`.map` / `.filter` / `.length` 就地炸。
 *   这一组用例专门钉住「**任何输入、任何账本状态都不许抛未捕获异常**」。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, fileLedgerPort } from '../src/ledger.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(HERE, 'fixtures', 'goal-guard-ledger.json');
const FIXTURE_SESSION = 'session-fixture-0001';

const EXEC = { agent: { session: { id: FIXTURE_SESSION } } };

/**
 * 造一个**文件端口**的账本（真实路径：读文件、解析 JSON、写回原子文件）。
 *
 * @param {string} file 账本文件路径。
 * @returns {any} 账本。
 */
function fileLedger(file) {
    return createLedger(fileLedgerPort({ file, logger: { warn: () => {} } }));
}

/**
 * 造一个「端口行为不对」的账本（模拟各种坏形态）。
 *
 * @param {any} debts `ledger.debts` 的返回值（或抛出的东西）。
 * @returns {any} 账本。
 */
function weirdLedger(debts) {
    return {
        debts: typeof debts === 'function' ? debts : async () => debts,
        append: async () => ({}),
        currentRevision: async () => 1,
        allDebts: async () => [],
    };
}

/**
 * 拿 goal_debts 这个工具。
 *
 * @param {any} ledger 账本。
 * @returns {any} 工具定义。
 */
function queryTool(ledger) {
    const definitions = buildGoalToolDefinitions({ ledger });
    const tool = definitions.find((item) => item.name === 'goal_debts');
    assert.ok(tool, 'goal_debts 这个工具必须注册');
    return tool;
}

test('★ 真机回归：真实账本文件形状 → goal_debts 不崩，字段齐全', async () => {
    assert.ok(fs.existsSync(FIXTURE), 'fixture 必须在（真实账本的脱敏副本）');
    const query = queryTool(fileLedger(FIXTURE));
    // ★ 以前这里会抛：账本里的条目形状 → `.map` / `.length` 一碰就炸。
    const result = await query.execute({}, EXEC);
    assert.equal(result.ok, true);
    assert.equal(typeof result.message, 'string');
    assert.ok(result.message.length > 0, 'message 要有话');
    assert.equal(typeof result.count, 'number');
    assert.equal(typeof result.total, 'number');
    assert.equal(typeof result.scope, 'string');
    assert.ok(Array.isArray(result.debts), 'debts 必须是数组');
    assert.ok(result.count > 0, 'fixture 里是有欠账的');
    for (const debt of result.debts) {
        for (const field of ['id', 'kind', 'content', 'evidence', 'createdAt', 'status', 'source', 'sessionId', 'anchor']) {
            assert.ok(field in debt, `每条欠账都要有 ${field}`);
        }
        assert.equal(typeof debt.id, 'string');
        assert.equal(typeof debt.kind, 'string');
        assert.equal(typeof debt.content, 'string');
        assert.equal(typeof debt.evidence, 'string');
        assert.equal(typeof debt.createdAt, 'number');
        assert.equal(typeof debt.status, 'string');
        assert.equal(typeof debt.source, 'string');
        assert.equal(typeof debt.sessionId, 'string');
        assert.equal(typeof debt.anchor, 'object');
        assert.notEqual(debt.anchor, null);
    }
});

test('★ 各种参数组合都不崩（() / limit / status / kind / sessionId）', async () => {
    const query = queryTool(fileLedger(FIXTURE));
    const cases = [
        {},
        { limit: 5 },
        { status: 'open' },
        { kind: 'loose-end' },
        { sessionId: FIXTURE_SESSION },
        { sessionId: 'not-a-session' },
        { limit: 1, status: 'settled', kind: 'promise' },
    ];
    for (const args of cases) {
        const result = await query.execute(args, EXEC);
        assert.equal(result.ok, true, `${JSON.stringify(args)} → 应该正常返回`);
        assert.ok(Array.isArray(result.debts), `${JSON.stringify(args)} → debts 是数组`);
        assert.equal(typeof result.count, 'number');
    }
});

test('★ 账本里一条欠账都没有 → count=0 + debts:[] + 一句中文说明', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-empty-'));
    const file = path.join(dir, 'ledger.json');
    fs.writeFileSync(file, JSON.stringify({}), 'utf8');
    try {
        const query = queryTool(fileLedger(file));
        const result = await query.execute({}, EXEC);
        assert.equal(result.ok, true);
        assert.equal(result.count, 0);
        assert.equal(result.total, 0);
        assert.deepEqual(result.debts, []);
        assert.match(result.message, /没有欠账/, '要有一句人话');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★ 账本文件缺失 → 不崩（当空账本）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-missing-'));
    const file = path.join(dir, 'ledger.json');
    try {
        const query = queryTool(fileLedger(file));
        const result = await query.execute({}, EXEC);
        assert.equal(result.ok, true);
        assert.equal(result.count, 0);
        assert.deepEqual(result.debts, []);
        assert.equal(result.ledgerHealth, 'missing', '文件不存在 → missing');
        assert.ok(!result.message.includes('没有欠账'), '★ 读不到 ≠ 没有欠账');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★ 账本文件损坏（不是合法 JSON）→ 不崩，返回空清单 + 有中文说明', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-broken-'));
    const file = path.join(dir, 'ledger.json');
    fs.writeFileSync(file, '{ 这不是 JSON', 'utf8');
    try {
        const query = queryTool(fileLedger(file));
        const result = await query.execute({}, EXEC);
        assert.equal(result.ok, true);
        assert.equal(result.count, 0);
        assert.deepEqual(result.debts, []);
        assert.equal(result.ledgerHealth, 'unreadable', '坏 JSON → unreadable');
        assert.ok(!result.message.includes('没有欠账'), '★ 数据可能丢了，却说「没有欠账」——比报错更危险');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★ 账本端口抛异常 → ok=false + 可读的中文错误（**不抛穿**）', async () => {
    const query = queryTool(weirdLedger(async () => {
        throw new Error('账本文件读不出来');
    }));
    const result = await query.execute({}, EXEC);
    assert.equal(result.ok, false, '读不出来要说清楚，不能假装没事');
    assert.equal(result.count, 0);
    assert.deepEqual(result.debts, []);
    assert.match(result.message, /账本读不出来/, '错误要说人话');
    assert.match(result.message, /账本文件读不出来/, '带上底层原因');
});

test('★ 账本端口返回 undefined（形态不对）→ 不崩（这一条就是线上那次的形状）', async () => {
    const query = queryTool(weirdLedger(undefined));
    const result = await query.execute({}, EXEC);
    assert.equal(result.ok, true);
    assert.equal(result.count, 0);
    assert.deepEqual(result.debts, []);
});

test('★ 端口返回 undefined 时，记欠账那条路也不许炸（`.length` 那一步）', async () => {
    const definitions = buildGoalToolDefinitions({ ledger: weirdLedger(undefined) });
    const owe = definitions.find((item) => item.name === 'goal_owe');
    assert.ok(owe, 'goal_owe 必须在');
    const result = await owe.execute(
        { type: 'promise', content: '补一份说明', evidence: 'docs/readme.md' },
        EXEC,
    );
    assert.equal(result.ok, true, '端口给不出清单时，记欠账要能从 1 开始编号，不许炸');
    assert.ok(String(result.debtId ?? '').startsWith('d1-'), '第一条的 id 从 d1 开始');
});

test('★ ledgerHealth：正常账本 → ok（读得到）', async () => {
    const query = queryTool(fileLedger(FIXTURE));
    const result = await query.execute({}, EXEC);
    assert.equal(result.ledgerHealth, 'ok', '读得到 → ok');
    assert.equal(result.ok, true);
    assert.ok(result.count > 0, 'fixture 里是有欠账的');
    assert.ok(!result.message.includes('没有欠账'), '★ message 里不许出现「没有欠账」这种误导表述');
});

test('★ ledgerHealth：账本文件不存在 → missing，且**不许说「没有欠账」**', async () => {
    const missingFile = path.join(os.tmpdir(), `dsh-goal-contract-missing-${process.pid}-${Date.now()}.json`);
    const result = await queryTool(fileLedger(missingFile)).execute({}, EXEC);
    assert.equal(result.ledgerHealth, 'missing', '文件不存在 → missing');
    assert.equal(result.count, 0);
    assert.match(result.message, /账本/, '要说清是账本的问题');
    assert.ok(
        !result.message.includes('没有欠账'),
        '★ 读不到 ≠ 没有欠账：message 里不许出现「没有欠账」这种误导表述',
    );
});

test('★ ledgerHealth：账本是坏 JSON → unreadable，且**不许说「没有欠账」**', async () => {
    const brokenFile = path.join(os.tmpdir(), `dsh-goal-contract-broken-${process.pid}-${Date.now()}.json`);
    fs.writeFileSync(brokenFile, '{ 这不是 JSON', 'utf8');
    try {
        const result = await queryTool(fileLedger(brokenFile)).execute({}, EXEC);
        assert.equal(result.ledgerHealth, 'unreadable', '坏 JSON → unreadable');
        assert.match(result.message, /账本/, '要说清是账本的问题');
        assert.ok(
            !result.message.includes('没有欠账'),
            '★ 数据可能丢了，却说「没有欠账」——比报错更危险',
        );
    } finally {
        fs.rmSync(brokenFile, { force: true });
    }
});

test('★ 工具的输出 schema 里声明了 ledgerHealth（严格三值）', () => {
    const tool = queryTool(fileLedger(FIXTURE));
    const property = tool.output?.schema?.properties?.ledgerHealth;
    assert.ok(property, 'schema 里必须有 ledgerHealth');
    assert.deepEqual(property.enum, ['ok', 'missing', 'unreadable'], '只允许这三个值');
});


// ── t38：**输出 schema 漂移**的通用守卫 ─────────────────────────────────
/**
 * 按宿主的严格规则校验一次工具返回值（`additionalProperties: false` 那一套）。
 *
 * ★ 为什么必须有它：宿主是拿 `output.schema` **校验返回值**的，
 *   而本仓此前**没有任何一处**做这件事 —— 于是「产出侧塞了字段、schema 没声明」
 *   这种漂移只能等真机调用时炸（2026-11-09 goal_debts 就是这样整只报废的）。
 *
 * @param {any} value 工具真实返回值。
 * @param {any} schema 该工具的 output.schema。
 * @param {string} at 报错用的位置前缀。
 * @returns {void} 不合规直接抛。
 */
function assertMatchesSchema(value, schema, at = 'value') {
    if (!schema || typeof schema !== 'object') return;
    if (schema.enum && !schema.enum.includes(value)) {
        throw new Error(`${at}: ${JSON.stringify(value)} 不在 enum 里`);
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
                if (!(name in props)) {
                    throw new Error(`${at}.${name}: 不在 schema 声明的属性里（additionalProperties: false）`);
                }
            }
        }
        for (const [name, sub] of Object.entries(props)) {
            if (name in value && value[name] !== undefined) {
                assertMatchesSchema(value[name], sub, `${at}.${name}`);
            }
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
}

test('★★ t38 真机事故回归：goal_debts 的**真实返回值**必须过得了它自己的 output.schema', async () => {
    const tool = queryTool(fileLedger(FIXTURE));
    const result = await tool.execute({}, EXEC);
    assert.equal(result.ok, true);
    // ★ 这一句就是宿主在真机上做的事 —— 漂移一个字段就当场红。
    assertMatchesSchema(result, tool.output.schema, 'value');
    assert.ok(result.debts.length > 0, '★ fixture 里得有欠账，否则这条守卫等于空转');
    // ★ 四个字段的值也要真的在（不是「声明了但没产出」）
    const first = result.debts[0];
    assert.equal(typeof first.check, 'string', '★ check 必须是字符串');
    assert.equal(typeof first.settleable, 'boolean', '★ settleable 必须是布尔');
    assert.equal(typeof first.isTempDoc, 'boolean', '★ isTempDoc 必须是布尔');
});

test('★★ t38 校验器不是摆设：多一个未声明字段必须当场抓到', async () => {
    const tool = queryTool(fileLedger(FIXTURE));
    const result = await tool.execute({}, EXEC);
    const dirtied = {
        ...result,
        debts: result.debts.map((debt, i) => (i === 0 ? { ...debt, unexpectedField: 1 } : debt)),
    };
    assert.throws(
        () => assertMatchesSchema(dirtied, tool.output.schema, 'value'),
        /unexpectedField/u,
        '★★ 校验器必须能抓到未声明字段（否则这条回归就是永远绿的空转）',
    );
});

test('★★ t38 四个字段的类型声明与产出侧一致（防再次漂移）', async () => {
    const tool = buildGoalToolDefinitions({ ledger: fileLedger(FIXTURE) }).find((item) => item.name === 'goal_debts');
    const props = tool.output.schema.properties.debts.items.properties;
    assert.equal(props.check.type, 'string', '★ check 声明成字符串');
    assert.equal(props.settleable.type, 'boolean', '★ settleable 声明成布尔');
    assert.equal(props.isTempDoc.type, 'boolean', '★ isTempDoc 声明成布尔');
    assert.equal(props.gone.type, 'boolean', '★ gone 声明成布尔');
    // ★ gone 只出现在 temp-file 类上，**不能**进 required（否则非临时欠账会被判缺字段）
    const required = tool.output.schema.properties.debts.items.required;
    assert.equal(required.includes('gone'), false, '★ gone 不能进 required');
    for (const name of ['check', 'settleable', 'isTempDoc']) {
        assert.equal(required.includes(name), true, `★ ${name} 每条都产出，必须进 required`);
    }
});