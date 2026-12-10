/**
 * ★★★ v5（0.5.0）/ P3-1：**工具面收口**的机械守卫（4 工具 13 动作）。
 *
 * ★ 为什么要有这个文件：
 *   施工总纲 §4 定死了对外工具面 —— **4 个工具、13 个动作**：
 *     goal(declare / amend / complete / status)
 *     + milestone(add / accept / waive / list)
 *     + note(add / list / settle)
 *     + ask(ask / void)
 *   老名字（goal_lifecycle / goal_contract / goal_item / goal_query / goal_todo /
 *   goal_claim / goal_ask / goal_ack …）**全部下线**：既不再定义，也不再注册。
 *   这道守卫把三件事钉死：
 *     ① **定义层**：`src/tools.js` 里 `name: '…'` 只剩那 4 个（老定义一个都不许留）；
 *     ② **名单层**：GOAL_TOOL_NAMES / GOAL_TOOL_NAMES_VISIBLE / OWN_TOOL_NAMES 三张表
 *        逐字等于那 4 个新名（少一个、多一个、老名字残留都当场红）；
 *     ③ **注册层**：真机注册表只注册这 4 个，**13 个动作**逐个对得上；老名字**零注册**。
 *
 * ★ 还有一条（N2）：`scope` 这个键**只允许一种形状** —— 生效范围对象
 *   {allow, deny, planScope?}。老 `goal_query(what:"debts")` 给的「会话范围字符串」
 *   随老工具下线后改叫 **`sessionScope`** ⇒ 不许同键两义。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    ASK_ACTION_KEYS,
    GOAL_ACTION_KEYS,
    GOAL_TOOL_NAMES,
    GOAL_TOOL_NAMES_VISIBLE,
    MILESTONE_ACTION_KEYS,
    NOTE_ACTION_KEYS,
    buildGoalToolDefinitions,
    registerGoalTools,
} from '../src/tools.js';
import { OWN_TOOL_NAMES } from '../src/rules.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
// ★★★ t135：按 output.schema 校验工具返回值 —— **全仓唯一一份**（宿主怎么判，这里就怎么判）。
import { assertMatchesSchema } from './_schema-assert.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const TOOLS_JS = path.join(ROOT, 'src', 'tools.js');

/** 施工总纲 §4 的那张表：4 个工具，各自带哪几个动作。 */
const EXPECTED_SURFACE = Object.freeze({
    goal_lifecycle: ['declare', 'amend', 'complete', 'status'],
    goal_milestone: ['add', 'accept', 'waive', 'list'],
    goal_note: ['add', 'list', 'settle'],
    goal_ask: ['ask', 'void'],
});

/** 老名字清单（8 个老工具 + 它们的历史别名）—— 一个都不许再出现在工具面上。 */
/**
 * ★★★ 2026-12-10 用户拍板（t118）：**工具名保留 `goal_` 前缀**，定为
 *   `goal_lifecycle` / `goal_milestone` / `goal_note` / `goal_ask`。
 *
 * ★ 为什么这张表**不再叫「所有老名字」**：这四个名字里有三个（goal_lifecycle /
 *   goal_note / goal_ask）本来就是 0.4.x 用过的名字 —— 用户明确点头**复用**它们
 *   （只有 goal_milestone 是全新的）。所以口径从「所有老名字都不许回来」改成：
 *     ① **白名单 = 恰好这 4 个**（多一个少一个都红）；
 *     ② **黑名单 = 其余已下线工具名**（下面这张表逐个点名）。
 *   ★ 这**不是放松断言**：白名单是「恰好等于」，比原来「不在老名单里」更严；
 *     黑名单从「一大片老名字」变成「逐条点名的 5 个 + 它们的兄弟别名」，
 *     且每一条都写明它是什么、为什么还在禁。
 */
const ALLOWED_TOOL_NAMES = Object.freeze([
    'goal_lifecycle',
    'goal_milestone',
    'goal_note',
    'goal_ask',
]);

/**
 * 已下线、**仍然禁用**的工具名（逐条点名，不是一锅端）。
 *
 * ★ 与 {@link ALLOWED_TOOL_NAMES} 不重叠 —— 复活的三个（goal_lifecycle / goal_note /
 *   goal_ask）已从这张表里移除，它们现在是**现行名字**，不是老名字。
 */
const LEGACY_TOOL_NAMES = Object.freeze([
    // —— 用户拍板明确要求禁掉的 5 个（合并前的粗粒度工具，能力已归位到 4 个新工具）——
    'goal_claim',
    'goal_contract',
    'goal_item',
    'goal_query',
    'goal_todo',
    // —— 它们的兄弟别名 / 更早的老名字（同样下线，一并禁）——
    'goal_ack',
    'goal_debts',
    'goal_owe',
    'goal_settle',
    'goal_settle_queue',
    'goal_route',
    'goal_amend',
    'goal_accept',
    'goal_round',
    'goal_status',
    'goal_history',
    'goal_contract_claim',
    'goal_declare',
    'goal_state',
    'goal_complete',
]);

/** 造一套工具定义（内存账本 —— 不碰盘）。 */
function defs() {
    return buildGoalToolDefinitions({ ledger: createLedger(memoryLedgerPort()) });
}

test('定义层：工具定义里只有 4 个新名字，老名字零定义', () => {
    const names = defs().map((one) => one.name);
    assert.deepEqual(names.slice().sort(), ['goal_ask', 'goal_lifecycle', 'goal_milestone', 'goal_note'],
        `对外只有 4 个工具（实际：${names.join(' / ')}）`);
    for (const old of LEGACY_TOOL_NAMES) {
        assert.ok(!names.includes(old), `老工具「${old}」不许还在工具定义里`);
    }
});

test('定义层：src/tools.js 的源码里 name 字段也只剩这 4 个（老定义真删了）', () => {
    const source = fs.readFileSync(TOOLS_JS, 'utf8');
    // 只认**代码**里的 `name: 'xxx'`（注释里的历史说明不算 —— 注释里大量提到老名字是正常的）。
    const code = source
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
    const defined = [...code.matchAll(/\bname:\s*'([a-z_]+)'/g)].map((m) => m[1]);
    assert.deepEqual([...new Set(defined)].sort(), ['goal_ask', 'goal_lifecycle', 'goal_milestone', 'goal_note'],
        `src/tools.js 里只该有 4 个工具定义（实际：${[...new Set(defined)].join(' / ')}）`);
    for (const old of LEGACY_TOOL_NAMES) {
        assert.ok(!defined.includes(old), `src/tools.js 里不许还有老工具定义：${old}`);
    }
});

test('名单层：三张名单逐字等于那 4 个新名', () => {
    const expected = Object.keys(EXPECTED_SURFACE).sort();
    assert.deepEqual([...GOAL_TOOL_NAMES].sort(), expected, 'GOAL_TOOL_NAMES 只留 4 个新名');
    assert.deepEqual([...GOAL_TOOL_NAMES_VISIBLE].sort(), expected, 'GOAL_TOOL_NAMES_VISIBLE 只留 4 个新名');
    assert.deepEqual([...OWN_TOOL_NAMES].sort(), expected, 'OWN_TOOL_NAMES（rules.js）只留 4 个新名');
    for (const list of [GOAL_TOOL_NAMES, GOAL_TOOL_NAMES_VISIBLE, OWN_TOOL_NAMES]) {
        for (const old of LEGACY_TOOL_NAMES) {
            assert.ok(!list.includes(old), `名单里不许留老名字：${old}`);
        }
    }
});

test('动作层：4 个工具 × 各自的动作 = 13 个，逐个对得上', () => {
    const byName = new Map(defs().map((one) => [one.name, one]));
    let total = 0;
    for (const [name, actions] of Object.entries(EXPECTED_SURFACE)) {
        const tool = byName.get(name);
        assert.ok(tool, `工具「${name}」必须在注册表里`);
        const declared = tool.parameters?.properties?.action?.enum;
        assert.ok(Array.isArray(declared), `${name} 的 action 必须是枚举（模型才知道能填哪几个）`);
        assert.deepEqual(declared.slice().sort(), actions.slice().sort(),
            `${name} 的动作必须逐字等于 ${actions.join(' / ')}`);
        total += declared.length;
    }
    assert.equal(total, 13, `对外一共 13 个动作（实际 ${total}）`);
});

test('注册层：真机只注册这 4 个，老名字零注册', () => {
    const registered = [];
    const unregistered = [];
    const ctx = {
        logger: { warn() {}, error() {}, info() {}, log() {}, debug() {} },
        provide() {},
        inject(slot, fn) {
            const slots = Array.isArray(slot) ? slot : [slot];
            if (!slots.includes('tools')) return;
            fn({
                tools: {
                    register(definition) {
                        registered.push(definition.name);
                        return () => unregistered.push(definition.name);
                    },
                },
            });
        },
        effect() {},
    };
    registerGoalTools(ctx, { ledger: createLedger(memoryLedgerPort()) });
    assert.deepEqual(registered.slice().sort(), ['goal_ask', 'goal_lifecycle', 'goal_milestone', 'goal_note'],
        `真机只注册 4 个工具（实际：${registered.join(' / ')}）`);
    for (const old of LEGACY_TOOL_NAMES) {
        assert.ok(!registered.includes(old), `老工具「${old}」不许被注册到真机`);
    }
});

test('动作层：老 action 不许再出现（模型填了必须当场被拒）', () => {
    const byName = new Map(defs().map((one) => [one.name, one]));
    // 老 goal_contract 的路由动作 / 老 goal_todo 的 owe / 老 goal_item 的 round ……
    const deadActions = [
        ['goal_lifecycle', 'append'], ['goal_lifecycle', 'replace'], ['goal_lifecycle', 'queue'], ['goal_lifecycle', 'skip'],
        ['goal_lifecycle', 'reopen'], ['goal_lifecycle', 'add'], ['goal_lifecycle', 'abandon'], ['goal_lifecycle', 'round'],
        ['goal_note', 'owe'], ['goal_note', 'settleQueue'],
        ['goal_milestone', 'goal_milestone'],
    ];
    for (const [name, action] of deadActions) {
        const declared = byName.get(name)?.parameters?.properties?.action?.enum ?? [];
        assert.ok(!declared.includes(action), `${name} 不许再暴露 action:"${action}"`);
    }
});

test('N2：scope 只有「生效范围对象」一种形状；会话范围改名 sessionScope', () => {
    const byName = new Map(defs().map((one) => [one.name, one]));
    for (const name of ['goal_lifecycle', 'goal_note']) {
        const scope = byName.get(name)?.output?.schema?.properties?.scope;
        assert.ok(scope, `${name} 的输出 schema 必须声明 scope`);
        assert.equal(scope.type, 'object', `scope 只允许对象形状（${name}）`);
        assert.ok(!Array.isArray(scope.oneOf), `scope 不许再有 oneOf（那是同键两义的入口，${name}）`);
        assert.ok(scope.properties?.allow && scope.properties?.deny,
            `scope 的对象形状必须带 allow / deny（${name}）`);
    }
    // 老 goal_query 的 debts 那条路给的是「会话范围字符串」⇒ 现在只能叫 sessionScope。
    const note = byName.get('goal_note');
    assert.equal(note.output?.schema?.properties?.sessionScope?.type, 'string',
        '会话范围字符串只能叫 sessionScope');
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t135：**13 个动作的真实返回**逐个过输出 schema 校验（宿主那套判据）。
// ═══════════════════════════════════════════════════════════════════════════
//
// ★ 为什么要有这道守卫（t135 的真 bug：**宿主判废 ⇒ 两个动作真机不可用**）：
//   真机原文：`Error: tool "goal_milestone" returned invalid output:
//   "value.status" must be one of ["ok","error"]`（ToolOutputError / INVALID_TOOL_OUTPUT）。
//   病根：产出侧返回 `status:'listed'` / `'milestone_added'` / `'waived'`，
//   而 output.schema 里继承来的枚举只有 `['ok','error']`
//   ⇒ **插件自己的输出违反自己的输出 schema** ⇒ 宿主把整只工具判废
//   ⇒ `goal_milestone(action:"list")` 与 `(action:"add")` 在真机上**完全不可用**
//   （模型被迫绕道 `goal_lifecycle(status)`）。
//
// ★ 为什么既有测试全绿也没抓到：**没有任何一条用例把「13 个动作的真实返回」
//   逐个对输出 schema 校验过**（这是「测试绿 ≠ 真机能用」的又一实例）。
//   ⇒ 这道守卫把 13 个动作**逐个**跑一遍（真工具 + 真账本），拿**真实返回对象**
//   过一遍输出 schema —— 宿主怎么判，守卫就怎么判。
//
// ★ 判据用的是全仓**唯一一份** schema 校验器（`test/_schema-assert.mjs`）：
//   enum / const / required / additionalProperties:false / 类型 / 嵌套 —— 与宿主一致。
//
// ★ 覆盖边界（**不假装全覆盖**，逐条写明）：
//   · 13 个动作**各跑一次成功路**（失败路返回的 `status:'error'` 同样在枚举里）；
//   · `goal_lifecycle(action:"complete")` 的成功路**单独一个会话**跑
//     （本会话里豁免过的那条验收条目不挡收尾 —— 那是另一处缺陷，不在本单范围）。

/** t135：跑 13 个动作用的环境（真工具 + 内存账本 + 宿主记录的批准通道）。 */
function t135Env() {
    const ledger = createLedger(memoryLedgerPort());
    const settles = [];
    const defs = buildGoalToolDefinitions({
        ledger,
        // ★ 宿主记录的批准（面板点了 / 闸问过之后用户本人发过话）——
        //   milestone 的 add / waive 两路要走这道闸，没有它就跑不到成功路。
        downgradeApproved: async () => true,
        userSpokeAtLookup: () => Date.now(),
        // ★ 作废（void）那条路要把结算记录写下去才有 'voided' 返回。
        appendPendingSettle: (sessionId, callId, status, answer) => {
            settles.push({ sessionId, callId, status, answer });
        },
    });
    return { ledger, settles, byName: new Map(defs.map((one) => [one.name, one])) };
}

test('★ t135：13 个动作的真实返回逐个过输出 schema 校验（宿主判废的错当场红）', async () => {
    const { byName } = t135Env();
    const execA = { agent: { session: { id: 's-t135-a' } }, callId: 'call-a' };
    const execB = { agent: { session: { id: 's-t135-b' } }, callId: 'call-b' };
    const callA = (name, args) => byName.get(name).execute(args, execA);
    const callB = (name, args) => byName.get(name).execute(args, execB);

    // ── 会话 A：12 条路（declare → … → void）──
    const declared = await callA('goal_lifecycle', {
        action: 'declare',
        objective: '把导出功能做完',
        milestones: [{ id: 'm1', title: '里程碑一', acceptance: [{ id: 'a1', claim: '第一条验收条目' }] }],
    });
    const status = await callA('goal_lifecycle', { action: 'status' });
    const amended = await callA('goal_lifecycle', {
        action: 'amend', reason: '把目标措辞改准一点', objective: '把导出功能做完（措辞更准）',
    });
    const listed = await callA('goal_milestone', { action: 'list' });
    const accepted = await callA('goal_milestone', {
        action: 'accept', milestoneId: 'm1', acceptanceId: 'a1', evidence: 'node --version',
    });
    const added = await callA('goal_milestone', {
        action: 'add', title: '里程碑二', acceptance: [{ id: 'a2', claim: '第二条验收条目' }],
    });
    const waived = await callA('goal_milestone', {
        action: 'waive', milestoneId: 'm2', acceptanceId: 'a2', reason: '这条标准本身有问题，显式豁免掉',
    });
    const noteAdded = await callA('goal_note', {
        action: 'add', text: '顺手把 README 也更新一下', cue: { keywords: ['README'] },
    });
    const noteListed = await callA('goal_note', { action: 'list' });
    const noteSettled = await callA('goal_note', {
        action: 'settle', id: noteAdded.noteId, status: 'done', reason: '已经做完了，不用再追',
    });
    const asked = await callA('goal_ask', {
        action: 'ask',
        questions: [{ id: 'q1', question: '这次按哪个口径做？', options: [{ label: 'A', description: '甲' }] }],
    });
    const voided = await callA('goal_ask', { action: 'void', voidCallIds: ['call-a'] });

    // ── 会话 B：complete 的成功路（单独一个会话）──
    await callB('goal_lifecycle', {
        action: 'declare',
        objective: '收尾那条路',
        milestones: [{ id: 'm1', title: '里程碑一', acceptance: [{ id: 'a1', claim: '第一条验收条目' }] }],
    });
    await callB('goal_milestone', {
        action: 'accept', milestoneId: 'm1', acceptanceId: 'a1', evidence: 'node --version',
    });
    const completed = await callB('goal_lifecycle', {
        action: 'complete', reason: '收尾：验收条目都判完了',
    });

    // ★ 13 个动作逐个过 schema（宿主怎么判，这里就怎么判）。
    const rows = [
        ['goal_lifecycle', 'declare', declared],
        ['goal_lifecycle', 'status', status],
        ['goal_lifecycle', 'amend', amended],
        ['goal_lifecycle', 'complete', completed],
        ['goal_milestone', 'add', added],
        ['goal_milestone', 'accept', accepted],
        ['goal_milestone', 'waive', waived],
        ['goal_milestone', 'list', listed],
        ['goal_note', 'add', noteAdded],
        ['goal_note', 'list', noteListed],
        ['goal_note', 'settle', noteSettled],
        ['goal_ask', 'ask', asked],
        ['goal_ask', 'void', voided],
    ];
    for (const [tool, action, value] of rows) {
        const schema = byName.get(tool)?.output?.schema;
        assert.ok(schema, `★ ${tool} 必须声明 output.schema（没声明＝宿主无从校验）`);
        // ★ 这一句就是宿主那句 `returned invalid output` 的等价物。
        assertMatchesSchema(value, schema, `${tool}(action:"${action}")`);
        assert.notEqual(value?.ok, false, `★ ${tool}(action:"${action}") 必须跑的是**成功路**（这次返回：${JSON.stringify(value?.message ?? '').slice(0, 120)}）`);
        // ★ 逐条读数（13 个动作一行一行打出来 —— 事后看日志就知道哪条路过了 schema）。
        console.log(`  ✔ ${tool}(action:"${action}") status=${JSON.stringify(value?.status ?? null)} 过输出 schema`);
    }

    // ★ 13 个动作**一个都不许漏**（对照那张表；只挑几个跑＝这道守卫就是摆设）。
    const covered = new Set(rows.map(([tool, action]) => `${tool}/${action}`));
    const expected = [];
    for (const [tool, actions] of Object.entries(EXPECTED_SURFACE)) {
        for (const action of actions) expected.push(`${tool}/${action}`);
    }
    assert.equal(expected.length, 13, '★ 对外就是 13 个动作');
    assert.deepEqual(
        expected.filter((one) => !covered.has(one)),
        [],
        '★ 13 个动作必须逐个过 schema（漏掉的动作 = 没验到）',
    );
    assert.equal(covered.size, 13, '★ 这道守卫必须覆盖全部 13 个动作');
});

test('★ t135 反证：这道守卫抓得住本次这个 bug（声明退回旧枚举 ⇒ 必红）', async () => {
    const { byName } = t135Env();
    const execA = { agent: { session: { id: 's-t135-mut' } }, callId: 'call-mut' };
    await byName.get('goal_lifecycle').execute({
        action: 'declare',
        objective: '抓 bug 用',
        milestones: [{ id: 'm1', title: '里程碑一', acceptance: [{ id: 'a1', claim: '第一条验收条目' }] }],
    }, execA);
    const listed = await byName.get('goal_milestone').execute({ action: 'list' }, execA);
    assert.equal(listed.status, 'listed', '★ 这一条路的真实 status 就是 listed');

    // ★ 变异①：**把声明改回本次修复前的样子**（老基类继承来的 enum 只有 ok/error）
    //   ⇒ 真实返回的 'listed' 立刻判非法 ⇒ 守卫必红（= 这次的真 bug 会被抓住）。
    const brokenSchema = {
        ...byName.get('goal_milestone').output.schema,
        properties: {
            ...byName.get('goal_milestone').output.schema.properties,
            status: { type: 'string', enum: ['ok', 'error'] },
        },
    };
    assert.throws(
        () => assertMatchesSchema(listed, brokenSchema, 'goal_milestone(action:"list")'),
        /不在 enum 里/u,
        '★ 声明退回旧枚举 ⇒ 这次的真 bug 必然被守卫抓住',
    );

    // ★ 变异②：**任一动作返回枚举外的 status** ⇒ 一律红（守卫不是摆设）。
    assert.throws(
        () => assertMatchesSchema(
            { ...listed, status: 'listed_v2' },
            byName.get('goal_milestone').output.schema,
            'goal_milestone(action:"list")',
        ),
        /不在 enum 里/u,
        '★ 返回枚举外的 status 必须当场红',
    );

    // ★ 变异③：**别的工具的值不许串门**（'listed' 在 milestone 那族合法，在 lifecycle 那族不合法）。
    const statusValue = await byName.get('goal_lifecycle').execute({ action: 'status' }, execA);
    assert.throws(
        () => assertMatchesSchema(
            { ...statusValue, status: 'listed' },
            byName.get('goal_lifecycle').output.schema,
            'goal_lifecycle(action:"status")',
        ),
        /不在 enum 里/u,
        '★ 枚举外的 status 一律红（不许因为「别的工具这么返」就放行）',
    );
});

test('★ t135 回归：goal_milestone 的 add / list 在真机等价路径上可用（模型不用绕道 goal_lifecycle(status)）', async () => {
    const { byName } = t135Env();
    const execA = { agent: { session: { id: 's-t135-reg' } }, callId: 'call-reg' };
    const lifecycle = byName.get('goal_lifecycle');
    const milestone = byName.get('goal_milestone');
    await lifecycle.execute({
        action: 'declare',
        objective: '回归：这两个动作要真能用',
        milestones: [{ id: 'm1', title: '里程碑一', acceptance: [{ id: 'a1', claim: '第一条验收条目' }] }],
    }, execA);

    // ★ list：真跑一次，回执必须能被宿主判过（上一版这里直接被判 invalid output）。
    const listed = await milestone.execute({ action: 'list' }, execA);
    assert.equal(listed.ok, true, `★ list 必须能用（实际：${listed.message}）`);
    assertMatchesSchema(listed, milestone.output.schema, 'goal_milestone(action:"list")');
    assert.equal(listed.status, 'listed', '★ list 的 status 逐字是 listed');
    assert.equal(Array.isArray(listed.milestones), true, '★ list 真的把里程碑列出来了（不用绕道 lifecycle(status)）');

    // ★ add：真跑一次（要过宿主批准闸），回执同样必须能被宿主判过。
    const added = await milestone.execute({
        action: 'add', title: '里程碑二', acceptance: [{ id: 'a2', claim: '第二条验收条目' }],
    }, execA);
    assert.equal(added.ok, true, `★ add 必须能用（实际：${added.message}）`);
    assertMatchesSchema(added, milestone.output.schema, 'goal_milestone(action:"add")');
    assert.equal(added.status, 'milestone_added', '★ add 的 status 逐字是 milestone_added');
    assert.equal(added.milestoneId, 'm2', '★ add 把新里程碑的 id 报出来了');
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t140：**「模型可见参数表」与「实际校验表」双向一致**（多一个、少一个都红）
// ═══════════════════════════════════════════════════════════════════════════
//
// ★ 为什么要有这道守卫（t140 的真机功能缺陷：**承诺的能力缺一半**）：
//   `goal_milestone(action:"add")` 的白名单（`MILESTONE_ACTION_KEYS.add`）里一直认 `acceptance`，
//   但**模型可见**的参数表（`MILESTONE_TOOL_PARAMS`）里没有它 ⇒
//   模型照可见表根本不知道能传验收条目，只能先加一条空里程碑、再逐条补（真机回「你这次传的 acceptance 是空数组」）。
//   ★ 同类问题**当天已经出现两次**（还有 `goal_note(list)` 的 kind / debtStatus / sessionId）——
//     所以这条守卫**四个工具逐个动作**都比，不是只盯 milestone。
//
// ★ 判据（双向，两个方向都要过）：
//   ① 正向：某个动作的白名单里有这个键 ⇒ 可见参数表里**必须**有（否则模型不知道能传）；
//   ② 反向：可见参数表里有这个键 ⇒ **至少有**一个动作认它（否则模型传了会被当场拒）。
//   `action` 两边都有（它是入口），不参与比对。

/** 四个工具的「实际校验表」—— 唯一真相在 src/tools.js 的导出常量。 */
const ACTION_KEY_TABLES = Object.freeze({
    goal_lifecycle: GOAL_ACTION_KEYS,
    goal_milestone: MILESTONE_ACTION_KEYS,
    goal_note: NOTE_ACTION_KEYS,
    goal_ask: ASK_ACTION_KEYS,
});

/**
 * 双向比对一张「可见参数表」与一张「实际校验表」——不符就抛。
 *
 * ★ 抽成一个函数是为了**反证**能复用同一把尺（把可见表里的 acceptance 拿掉 ⇒ 必须抛）。
 *
 * @param {string} name 工具名。
 * @param {Set<string>} visible 模型可见的参数名集合。
 * @param {Record<string, string[]>} table 动作 → 白名单。
 * @returns {{missing: string[][], unused: string[]}} 逐动作缺失的键 + 可见但没人认的键
 */
function tableMismatches(name, visible, table) {
    const missing = [];
    for (const [action, allowed] of Object.entries(table)) {
        const lost = allowed.filter((key) => !visible.has(key));
        if (lost.length > 0) missing.push([action, ...lost]);
    }
    const allAllowed = new Set(Object.values(table).flat());
    const unused = [...visible].filter((key) => key !== 'action' && !allAllowed.has(key));
    assert.deepEqual(
        missing,
        [],
        `★ ${name}：这些动作的白名单里有键，但**模型可见的参数表里没有** —— `
        + `${missing.map(([action, ...keys]) => `${action}(${keys.join('、')})`).join(' / ')}`
        + ' ⇒ 模型照可见表根本不知道能传（t140 的真机缺陷）',
    );
    assert.deepEqual(
        unused,
        [],
        `★ ${name}：可见参数表里有这些键，但**没有任何动作认**：${unused.join('、')} ⇒ 模型传了会被当场拒`,
    );
    return { missing, unused };
}

test('★★★ t140：四个工具的「可见参数表」与「实际校验表」双向一致（多一个、少一个都红）', () => {
    const byName = new Map(defs().map((one) => [one.name, one]));
    // ★ 必须是**四个工具逐个动作**都验（只挑一个 = 这道守卫挡不住另外三处的漂移）。
    for (const [name, table] of Object.entries(ACTION_KEY_TABLES)) {
        const tool = byName.get(name);
        assert.ok(tool, `工具「${name}」必须在定义里`);
        const visible = new Set(Object.keys(tool.parameters?.properties ?? {}));
        // 动作枚举必须与校验表**同一套**（否则连「比哪些动作」都对不上）。
        const declared = tool.parameters?.properties?.action?.enum ?? [];
        assert.deepEqual(
            [...declared].sort(),
            Object.keys(table).sort(),
            `★ ${name} 的 action 枚举必须与校验表的动作逐字一致`,
        );
        tableMismatches(name, visible, table);
    }
});

test('★★ t140：四处具体的缺口被钉死（acceptance / approvedBy / kind / debtStatus / sessionId 都在可见表里）', () => {
    const byName = new Map(defs().map((one) => [one.name, one]));
    const visibleOf = (name) => new Set(Object.keys(byName.get(name).parameters?.properties ?? {}));
    // ★ t140 的原始缺陷：add 的 acceptance 看不见 ⇒ 模型不知道能一次挂验收。
    assert.ok(visibleOf('goal_milestone').has('acceptance'),
        '★ goal_milestone 的可见参数表必须有 acceptance（否则「新增里程碑时一并写验收」这条用法真机传不进去）');
    // ★ 同一个动作的白名单里还有 approvedBy。
    assert.ok(visibleOf('goal_milestone').has('approvedBy'), '★ goal_milestone 的可见参数表必须有 approvedBy');
    // ★ 顺带修掉的第二处：note.list 的欠账过滤三键。
    for (const key of ['kind', 'debtStatus', 'sessionId']) {
        assert.ok(visibleOf('goal_note').has(key), `★ goal_note 的可见参数表必须有 ${key}（list 的欠账过滤）`);
    }
});

test('★★ t140 反证：把 acceptance 从可见参数表里拿掉 ⇒ 双向一致那道守卫当场红', () => {
    const byName = new Map(defs().map((one) => [one.name, one]));
    const visible = new Set(Object.keys(byName.get('goal_milestone').parameters?.properties ?? {}));
    // ★ 变异：退回本次修复前的样子（可见表里没有 acceptance）。
    visible.delete('acceptance');
    assert.throws(
        () => tableMismatches('goal_milestone', visible, MILESTONE_ACTION_KEYS),
        /模型照可见表根本不知道能传/u,
        '★ 把 acceptance 从可见表拿掉 ⇒ 必须红（这道守卫抓得住 t140 这个 bug）',
    );
    // ★ 反方向的变异：可见表多一个没人认的键 ⇒ 同样红。
    visible.add('acceptance');           // 先还原
    visible.add('notARealKey');
    assert.throws(
        () => tableMismatches('goal_milestone', visible, MILESTONE_ACTION_KEYS),
        /没有任何动作认/u,
        '★ 可见表多一个没人认的键 ⇒ 必须红',
    );
});

test('★★★ t140：goal_milestone(action:"add") 带 acceptance（claim + checks + judge）⇒ 成功落库，读回三样都在', async () => {
    const { byName, ledger } = t135Env();
    const execA = { agent: { session: { id: 's-t140-add' } }, callId: 'call-t140' };
    await byName.get('goal_lifecycle').execute({
        action: 'declare',
        objective: '把导出功能做完',
        milestones: [{ id: 'm1', title: '入口', acceptance: [{ id: 'a1', claim: '导出入口能打开' }] }],
    }, execA);

    const added = await byName.get('goal_milestone').execute({
        action: 'add',
        title: '导出格式',
        acceptance: [{
            id: 'a2',
            claim: '导出格式支持 CSV，且下载文件能被解析',
            judge: 'machine',
            checks: [{ id: 'c1', kind: 'command', command: 'node --version', expect: { exit: 0 } }],
        }],
    }, execA);

    // ★ 不再出现「你这次传的 acceptance 是空数组」——那正是这次缺陷的症状。
    assert.equal(added.ok, true, `★ 带验收条目的 add 必须成功（实际：${added.message}）`);
    assert.doesNotMatch(String(added.message ?? ''), /空数组/u, '★ 不许再回「你这次传的 acceptance 是空数组」');
    assert.equal(added.status, 'milestone_added');
    assert.deepEqual(added.acceptanceIds, ['a2'], '★ 回执要报出新增的验收条目 id');
    assertMatchesSchema(added, byName.get('goal_milestone').output.schema, 'goal_milestone(action:"add")');

    // ★ 读回契约：claim / checks / judge 三样都在（不是「看起来写进去了，实际丢了」）。
    const contract = await ledger.read('s-t140-add');
    const m2 = (contract?.milestones ?? []).find((one) => one.id === 'm2');
    assert.ok(m2, '★ 新里程碑 m2 必须落库');
    const entry = (m2.acceptance ?? []).find((one) => one.id === 'a2');
    assert.ok(entry, `★ 新验收条目 a2 必须落库（实际：${JSON.stringify(m2.acceptance)}）`);
    assert.equal(entry.claim, '导出格式支持 CSV，且下载文件能被解析', '★ claim 一字不改');
    assert.equal(entry.judge, 'machine', '★ judge 落库');
    assert.equal(entry.checks.length, 1, '★ checks 落库（机器判据不许被丢掉）');
    assert.equal(entry.checks[0].id, 'c1');
    assert.equal(entry.checks[0].kind, 'command');
    assert.equal(entry.checks[0].command, 'node --version');
    assert.deepEqual(entry.checks[0].expect, { exit: 0 }, '★ check 的 expect 原样');

    // ★ 模型看得见的参数表里确实有 acceptance（这正是「知道能传」的依据）。
    assert.ok(
        Object.keys(byName.get('goal_milestone').parameters.properties).includes('acceptance'),
        '★ 可见参数表必须有 acceptance',
    );
});

test('★ t140 回归：不带 acceptance 的 add 仍可用；list / waive 不受影响', async () => {
    const { byName } = t135Env();
    const execA = { agent: { session: { id: 's-t140-reg' } }, callId: 'call-reg' };
    await byName.get('goal_lifecycle').execute({
        action: 'declare',
        objective: '回归',
        milestones: [{ id: 'm1', title: '入口', acceptance: [{ id: 'a1', claim: '导出入口能打开' }] }],
    }, execA);

    // ① 不带 acceptance 的 add 照旧能用（老调用方零感知）。
    const plain = await byName.get('goal_milestone').execute({ action: 'add', title: '导出日志' }, execA);
    assert.equal(plain.ok, true, `★ 不带 acceptance 的 add 必须照旧能用（实际：${plain.message}）`);
    assert.equal(plain.status, 'milestone_added');
    assert.deepEqual(plain.acceptanceIds, [], '★ 不挂验收 ⇒ 没有新增验收条目（不是「悄悄造一条空的」）');

    // ② 带验收条目的 add 之后，list 照旧能用且**看得见**那条验收。
    const withAcc = await byName.get('goal_milestone').execute({
        action: 'add', title: '导出格式', acceptance: [{ id: 'a9', claim: '导出格式支持 CSV' }],
    }, execA);
    assert.equal(withAcc.ok, true, `★ 带验收的 add 必须成功（实际：${withAcc.message}）`);
    const listed = await byName.get('goal_milestone').execute({ action: 'list', status: 'all' }, execA);
    assert.equal(listed.ok, true);
    assert.equal(listed.status, 'listed');
    const m3 = (listed.milestones ?? []).find((one) => one.id === 'm3');
    assert.ok(m3, '★ list 要把新加的里程碑列出来');
    assert.equal((m3.acceptance ?? []).some((one) => one.claim === '导出格式支持 CSV'), true,
        '★ list 里看得见刚挂上去的验收条目');

    // ③ waive 不受影响（豁免 m3 的 a9 ⇒ 成功且契约里标成已豁免）。
    const waived = await byName.get('goal_milestone').execute({
        action: 'waive', milestoneId: 'm3', acceptanceId: 'a9', reason: '这条标准本身有问题，显式豁免掉',
    }, execA);
    assert.equal(waived.ok, true, `★ waive 必须照旧能用（实际：${waived.message}）`);
    assert.equal(waived.status, 'waived');
});
