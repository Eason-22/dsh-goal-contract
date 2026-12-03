/**
 * lane-acceptance-encode：验收条件的**参数编码**不许把对象摊平成伪 XML。
 *
 * ★ 现象（用户实际遇到的）：调用 goal_lifecycle / goal_amend 传 `acceptance` 时，
 *   模型有时把**对象**摊平成一串伪 XML（`<title>…</title><milestones>…</milestones>`）
 *   或一串 JSON 文本（`{"title":…,"milestones":[…]}`）。
 *   老写法「字符串数组」照旧能声明，于是那份伪 XML 就被当成**一条普通标题**原样存进账本 ——
 *   面板渲染出错的里程碑，`goal_accept` 再按序号对不上。
 *
 * ★ 这一份用例钉住三条硬规矩：
 *   ① 对象进去 → **对象出来**（title 是字符串、milestones 是数组，**不是字符串**）；
 *   ② 老式字符串数组进去 → **还是字符串数组**（向后兼容是硬要求）；
 *   ③ 混传 / 空值 / 中文特殊字符 → 不崩、不被转义、不被截断。
 *
 * ★ 判据只认**行为**（返回值是什么类型、里面装了什么），
 *   不认源码字样 —— 改了实现但行为没变，用例照样该过。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildGoalToolDefinitions, normalizeAcceptanceInput } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

const GOAL = 's-lane-accept-encode';
const EXEC = { agent: { session: { id: GOAL } } };

const makeTools = (extra = {}) => buildGoalToolDefinitions({
    ledger: extra.ledger,
    // ★ 默认给「已许可」：t65 的降级闸 fail-closed 会拒掉本应成功的用例。
    downgradeApproved: extra.downgradeApproved ?? (async () => true),
    // 原生目标 / 问句卡 / 契约快照都做成无副作用，测试只关心账本。
    syncNativeGoal: async () => '原生目标已同步',
    approvalLookup: () => null,
    onApprovalMissing: () => {},
    notifyContractChanged: () => {},
});

// ── ① 对象数组进去 → 对象数组出来（对象不许变成字符串）──────────────────────
test('① 对象数组进去 → 对象数组出来（title 是 string、milestones 是 array，不是字符串）', () => {
    const out = normalizeAcceptanceInput([
        { title: '验收条 A', milestones: [{ id: 'm1', title: '里程碑 A1' }] },
        { title: '验收条 B', milestones: [] },
    ]);

    assert.ok(Array.isArray(out), '结果必须是数组');
    assert.equal(out.length, 2, '条目数不许丢');
    for (const item of out) {
        assert.equal(typeof item, 'object', '★ 对象条目不许变成字符串');
        assert.notEqual(item, null, '★ 对象条目不许变成 null');
        assert.equal(typeof item.title, 'string', '★ title 必须是字符串');
        assert.ok(Array.isArray(item.milestones), '★ milestones 必须是数组');
    }
    assert.equal(out[0].title, '验收条 A');
    assert.equal(out[0].milestones.length, 1);
    assert.equal(out[0].milestones[0].title, '里程碑 A1');
    assert.equal(out[1].milestones.length, 0);

    // ★ 反证：对象被摊平成伪 XML 的那条路，要**还原成对象**，不许还原成文本。
    const pseudo = '<title>验收条 C</title>'
        + '<milestones><milestone><id>m1</id><title>里程碑 C1</title></milestone></milestones>';
    const decoded = normalizeAcceptanceInput([pseudo]);
    assert.equal(decoded.length, 1, '伪 XML 条目要还原成一条');
    assert.equal(typeof decoded[0], 'object', '★ 伪 XML 还原后必须是对象，不许是字符串');
    assert.equal(decoded[0].title, '验收条 C', '★ 标题要从伪 XML 里还原出来');
    assert.equal(decoded[0].milestones.length, 1);
    assert.equal(decoded[0].milestones[0].title, '里程碑 C1');
});

// ── ② 对照组：字符串数组进去 → 字符串数组出来（老写法不许坏）──────────────
test('② 对照组：字符串数组进去 → 字符串数组出来（老写法不许坏）', () => {
    const input = ['条 A', '条 B'];
    const out = normalizeAcceptanceInput(input);

    assert.deepEqual(out, input, '★ 老式字符串数组必须原样返回');
    assert.ok(out.every((one) => typeof one === 'string'), '★ 老式条目不许被改成对象');
});

// ── ③ 混传不崩（各自的类型各自处理）────────────────────────────────────────
test('③ 混传不崩：有的字符串有的对象，各自按类型处理', async () => {
    const out = normalizeAcceptanceInput([
        '老式字符串条',
        { title: '对象条', milestones: [{ id: 'm1', title: '里程碑' }] },
    ]);
    assert.equal(out.length, 2);
    assert.equal(typeof out[0], 'string', '★ 字符串条目还是字符串');
    assert.equal(typeof out[1], 'object', '★ 对象条目还是对象');
    assert.equal(out[1].title, '对象条');
    assert.equal(out[1].milestones.length, 1);

    // ★ 端到端：混传进 goal_lifecycle，账本里必须是**结构化对象**，不许是伪 XML 文本。
    const ledger = createLedger(memoryLedgerPort());
    const defs = makeTools({ ledger });
    const declare = defs.find((def) => def.name === 'goal_lifecycle');
    const declared = await declare.execute({ action: 'declare',
        objective: '混传验收',
        acceptance: [
            '老式字符串条',
            { title: '对象条', milestones: [{ id: 'm1', title: '里程碑' }] },
            '<title>伪 XML 条</title><milestones><milestone><id>m1</id><title>里程碑 X</title></milestone></milestones>',
        ],
    }, EXEC);
    assert.equal(declared.ok, true, `声明必须成功（实际：${declared.message}）`);

    const contract = await ledger.read(GOAL);
    assert.ok(Array.isArray(contract?.acceptance), '账本里的 acceptance 必须是数组');
    assert.equal(contract.acceptance.length, 3);
    for (const item of contract.acceptance) {
        assert.equal(typeof item, 'object', '★ 账本里的每一条都必须是对象');
        assert.equal(typeof item.title, 'string', '★ title 必须是字符串');
        assert.ok(Array.isArray(item.milestones), '★ milestones 必须是数组');
        assert.ok(!String(item.title).includes('<'), '★ 账本里不许出现伪 XML 文本');
    }
    assert.equal(contract.acceptance[0].title, '老式字符串条', '★ 老式条目的标题一个字都不许变');
    assert.equal(contract.acceptance[1].title, '对象条');
    assert.equal(contract.acceptance[1].milestones.length, 1);
    assert.equal(contract.acceptance[2].title, '伪 XML 条', '★ 伪 XML 必须还原成标题');
    assert.equal(contract.acceptance[2].milestones[0].title, '里程碑 X');
});

// ── ④ 中文和特殊字符（引号、尖括号）原样保留 ────────────────────────────────
test('④ 中文和特殊字符（引号、尖括号）原样保留：不被转义成文本、不被截断', () => {
    const title = '中文验收「带引号」与<尖括号>';
    const milestoneTitle = '里程碑 "A" 与 <b> 标签';
    const out = normalizeAcceptanceInput([{ title, milestones: [{ id: 'm1', title: milestoneTitle }] }]);

    assert.equal(out.length, 1);
    assert.equal(out[0].title, title, '★ title 一个字都不许变');
    assert.equal(out[0].milestones[0].title, milestoneTitle, '★ 里程碑标题一个字都不许变');
    assert.equal(typeof out[0].title, 'string', '★ 不许被转义成别的形状');
});

// ── ⑤ 空数组 / undefined → 不崩，返回空数组 ───────────────────────────────
test('⑤ 空数组 / undefined → 不崩，返回空数组', () => {
    assert.deepEqual(normalizeAcceptanceInput([]), [], '空数组 → 空数组');
    assert.deepEqual(normalizeAcceptanceInput(undefined), [], 'undefined → 空数组');
    assert.deepEqual(normalizeAcceptanceInput(null), [], 'null → 空数组');
});
