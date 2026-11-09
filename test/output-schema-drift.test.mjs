/**
 * ★★ t39：**schema 漂移**的全工具守卫 —— 「绿着但死了」那一类。
 *
 * 真机事故（2026-11-09）：`goal_debts` 的产出侧塞了 `check` / `settleable` /
 * `isTempDoc` / `gone` 四个字段，而 `output.schema` 里一个都没声明。
 * 本仓输出是**严格 schema**（`additionalProperties: false`），于是**整只工具报废**：
 * 每次调用都被宿主判成 `invalid output`，模型根本拿不到欠账清单。
 *
 * ★ 为什么以前任何测试都没红：全仓**没有一处**拿工具的返回值去对
 *   `output.schema` 做校验 —— `tools.test.mjs` 只查「声明里有没有某字段」，
 *   `debts.test.mjs` 只查「schema 是严格的」。**「产出 ⊆ 声明」这条检查从来不存在。**
 *   本文件把它补成**全工具**（不是只给 goal_debts 一条）。
 *
 * ★ 判定口径（对齐宿主真实行为）：
 *   ① 调**抛异常** → 红（真机上就是工具直接失败）；
 *   ② 返回了但**过不了自己的 schema** → 红（真机上就是 invalid output）；
 *   ③ 返回值里带了 schema 没声明的属性 → 红（`additionalProperties: false`）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, fileLedgerPort } from '../src/ledger.js';

const SESSION = 'session-schema-drift-0001';
const EXEC = { agent: { session: { id: SESSION } } };

/**
 * 按宿主的严格规则校验一次工具返回值。
 *
 * ★ 与 `debts-query.test.mjs` 里那份同口径（那边守单工具，这边守全工具）。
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
            try {
                assertMatchesSchema(value, branch, at);
                return;
            } catch (error) {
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
    if (schema.type === 'null' && value !== null) throw new Error(`${at}: 应该是 null`);
}

/**
 * 按工具自己的 `parameters` 声明，造一份**最简合法参数**（不从工具名硬编码）。
 *
 * ★ 为什么自动造：这个守卫要遍历**全部**工具，写死 10 份参数表就变成
 *   「加第 11 个工具时忘了更新表」——那正是它要防的那类漏网。
 *
 * @param {any} tool 工具定义。
 * @returns {any} 参数对象。
 */
function sampleArgs(tool) {
    const params = tool.parameters ?? {};
    const props = params.properties ?? {};
    const args = {};
    for (const name of params.required ?? []) {
        const spec = props[name] ?? {};
        if (Array.isArray(spec.enum) && spec.enum.length > 0) {
            args[name] = spec.enum[0];
        } else if (spec.type === 'integer' || spec.type === 'number') {
            args[name] = 1;
        } else if (spec.type === 'boolean') {
            args[name] = false;
        } else if (spec.type === 'array') {
            args[name] = [];
        } else if (spec.type === 'object') {
            args[name] = {};
        } else {
            // ★ 字符串：`reason` 类字段有「≥8 字」的下限，给它一段足够长的中文。
            args[name] = name === 'reason' ? '这是一段足够长的理由文本' : 'node -e "process.exit(0)"';
        }
    }
    return args;
}

/** 造一个干净的内存账本（每个工具一份，互不污染）。 */
function cleanLedger() {
    return {
        read: async () => null,
        history: async () => [],
        all: async () => [],
        append: async (entry) => entry,
        currentRevision: async () => 0,
        contract: async () => null,
        debts: async () => [],
        allDebts: async () => [],
    };
}

/**
 * ★★ 已知但**尚未修**的漂移（白名单）。
 *
 * 这是本守卫第一次回扫 HEAD 就抓到的**第二处真漂移**（不是猜的、不是我造的）：
 *
 *   `goal_history` 在「本会话还没有任何契约记录」时返回 `contract: null`，
 *   而 `GOAL_TOOL_OUTPUT` 里声明的是 `contract: { type: 'object' }` ——
 *   于是**新会话第一次调 goal_history 就会被宿主判成 invalid output**，
 *   和 2026-11-09 `goal_debts` 那次是同一个形状（只是触发条件更窄）。
 *
 * ★ 为什么先记在这里而不是当场修：本单的契约明确写了「**不改任何 src 文件**」。
 *   修法有两选（产出侧返回 `{}`，或 schema 改成 oneOf: object/null），
 *   属于产品决策，得单独开单。
 * ★ 白名单**不会腐烂**：下面那条专门的用例会断言「名单里的每一条都仍然存在」，
 *   一旦有人把 src 修好，那条用例就会红，逼人把这里删掉 ——
 *   它只允许**变短**，永远没法拿来藏新的漂移。
 */
const KNOWN_DRIFT = Object.freeze([
    // ★★ t40：原本这里压着 `goal_history` 那条（空账本返回 contract: null）。
    //   它已经被修掉了（空账本现在返回 `{}`），按设计**必须从白名单删掉**——
    //   留着的话，下面「白名单必须过期」那条用例会当场红。
    //   ★ 以后再有已知但暂不修的漂移，往这个数组里加**具体到工具 + 报错摘要**的条目，
    //   并同时确认「过期断言」能因为它被修好而红。
]);


/** 拿到全部工具定义（**从工厂拿，不抄名字**）。 */
function allTools() {
    const defs = buildGoalToolDefinitions({
        ledger: cleanLedger(),
        reviewEvidence: async () => ({ verdict: 'pass' }),
        syncNativeGoal: async () => ({ status: 'skipped', reason: 'no-native-goal', phase: '' }),
        approvalLookup: () => null,
        onApprovalMissing: () => {},
        notifyContractChanged: () => {},
    });
    return defs;
}

test('★★ t39 schema 漂移（全工具）：每个 goal_* 的**真实返回值**都必须过得了自己的 output.schema', async () => {
    const tools = allTools();
    assert.ok(tools.length >= 10, `★ 至少要扫到 10 个工具，实际 ${tools.length}`);

    const problems = [];
    for (const tool of tools) {
        const schema = tool.output?.schema;
        if (!schema) {
            problems.push(`${tool.name}: 没有 output.schema（注册时会被宿主拒绝）`);
            continue;
        }
        assert.equal(schema.type, 'object', `${tool.name}: output.schema 必须是对象`);
        let value;
        try {
            value = await tool.execute(sampleArgs(tool), EXEC);
        } catch (error) {
            // ★ 真机形态：调用直接失败（goal_debts 那次就是这样报废的）
            problems.push(`${tool.name}: 调用直接抛错 —— ${error?.message ?? error}`);
            continue;
        }
        try {
            assertMatchesSchema(value, schema, 'value');
        } catch (error) {
            const message = String(error?.message ?? error);
            // ★ 只有**白名单里写死的那一条**可以放过；别的一律红（白名单不能当挡箭牌）。
            const known = KNOWN_DRIFT.some((item) => item.tool === tool.name && item.pattern.test(message));
            if (known) continue;
            problems.push(`${tool.name}: 返回值过不了自己的 schema —— ${message}`);
        }
    }
    assert.deepEqual(problems, [], `★★ 有 ${problems.length} 个工具的返回值与声明不一致：\n${problems.join('\n')}`);
});

test('★★ t39 白名单必须会过期：KNOWN_DRIFT 里每条都还得真的存在（修好了就来删）', async () => {
    const tools = allTools();
    const stale = [];
    for (const item of KNOWN_DRIFT) {
        const tool = tools.find((entry) => entry.name === item.tool);
        assert.ok(tool, `★ 白名单指向的工具不存在：${item.tool}`);
        const value = await tool.execute(sampleArgs(tool), EXEC);
        let message = '';
        try {
            assertMatchesSchema(value, tool.output.schema, 'value');
        } catch (error) {
            message = String(error?.message ?? error);
        }
        if (!item.pattern.test(message)) {
            stale.push(`${item.tool}: 白名单说它还在漂移，但实际已经合规了（${item.pattern} 没命中）—— `
                + `删掉 KNOWN_DRIFT 里这一条；它当年的修法是：${item.fixHint}`);
        }
    }
    assert.deepEqual(stale, [], `★★ 白名单过期了（说明修好了，列表必须跟着变短）：\n${stale.join('\n')}`);
});

test('★★ t39 schema 漂移守卫不是摆设：人为塞一个未声明字段必须当场红', async () => {
    const tools = allTools();
    const tool = tools.find((item) => item.name === 'goal_debts');
    assert.ok(tool, '★ 必须能拿到 goal_debts');
    const value = await tool.execute(sampleArgs(tool), EXEC);
    const dirtied = { ...value, brandNewField: 1 };
    assert.throws(
        () => assertMatchesSchema(dirtied, tool.output.schema, 'value'),
        /brandNewField/u,
        '★★ 校验器必须能抓到未声明字段（否则这条守卫等于永远绿）',
    );
});

test('★★ t39 schema 漂移复现：把 goal_debts 的 check 声明删掉 → 守卫必须红', async () => {
    // ★ 反证的做法：**不动源码**，把 schema 在内存里抠掉一个声明再校验一遍。
    //   ★ 账本里必须**真有一条欠账**，否则 `debts: []`，四个字段根本不会被产出 —— 那样反证就是空转。
    const oneDebt = {
        id: 'tmp-probe0001',
        type: 'temp-file',
        content: '本会话写过的临时文件还在：C:\\tmp\\probe.mjs',
        evidence: 'C:\\tmp\\probe.mjs',
        status: 'open',
        at: Date.now() - 1000,
        sessionId: SESSION,
        source: 'auto',
        anchor: null,
        check: '',
    };
    const ledger = {
        ...cleanLedger(),
        debts: async () => [oneDebt],
        allDebts: async () => [oneDebt],
        history: async () => [],
    };
    const tool = buildGoalToolDefinitions({ ledger }).find((item) => item.name === 'goal_debts');
    assert.ok(tool, '★ 必须能拿到 goal_debts');
    const value = await tool.execute(sampleArgs(tool), EXEC);
    assert.equal(value.debts?.length, 1, '★ fixture 里得真有一条欠账，否则反证等于空转');

    const broken = JSON.parse(JSON.stringify(tool.output.schema));
    delete broken.properties.debts.items.properties.check;
    broken.properties.debts.items.required = broken.properties.debts.items.required.filter((n) => n !== 'check');
    assert.throws(
        () => assertMatchesSchema(value, broken, 'value'),
        /check/u,
        '★★ 删掉一个声明之后必须红 —— 这就是 2026-11-09 真机事故的形状',
    );
});

test('★★ t39 全部工具都配了 output.schema（register 时否则会静默消失）', async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-drift-'));
    try {
        // ★ 再用文件账本跑一遍，确保「换一种账本实现」也不炸（真机就是文件账本）
        const ledger = createLedger(fileLedgerPort({ file: path.join(workspace, 'ledger.json'), logger: { warn() {} } }));
        const tools = buildGoalToolDefinitions({ ledger });
        assert.ok(tools.length >= 10, `★ 文件账本下也要有 10 个工具，实际 ${tools.length}`);
        for (const tool of tools) {
            assert.ok(tool.output?.schema, `${tool.name}: 缺 output.schema`);
            assert.equal(typeof tool.output.render, 'function', `${tool.name}: 缺 output.render`);
        }
    } finally {
        fs.rmSync(workspace, { recursive: true, force: true });
    }
});


test('★★ t40 空账本命中：新会话还没有任何契约记录时，goal_history 的返回值必须过 schema', async () => {
    // ★ 这条就是 2026-11-09 真机事故的复现路径：新会话第一次调 goal_history。
    const tools = allTools();
    const tool = tools.find((item) => item.name === 'goal_history');
    assert.ok(tool, '★ 必须能拿到 goal_history');
    const value = await tool.execute({}, EXEC);
    assert.equal(value.ok, true, '★ 空账本也要正常返回（不是报错）');
    assert.equal(value.count, 0, '★ 空账本 count=0');
    assert.equal(typeof value.contract, 'object', '★★ contract 必须是对象（不能是 null —— 那会被宿主判 invalid output）');
    assert.notEqual(value.contract, null, '★★ 不许再返回 null');
    assert.deepEqual({ ...value.contract }, {}, '★ 空契约就是 {}');
    // ★ 判定的最终依据仍是「过得了自己的 schema」
    assertMatchesSchema(value, tool.output.schema, 'value');
});