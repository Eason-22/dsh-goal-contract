/**
 * ★★ task-120：承诺的**来源标签**（面板上那条欠账旁边写着「谁记的」）+
 *   **每回合承诺申报短唤起**（每用户回合必念一次的那句提醒）。
 *
 * ★ 为什么这两条必须钉死（合并验收发现的漏洞）：
 *   ① **来源标签是用户直接读到的文案**。规则层从用户自己话里抓到的承诺，
 *      跟「模型记的」「机器自动发现的」是三回事 —— 混成「机器自动发现」会让人
 *      以为这是查出来的客观事实，看不出「这是你自己说过的那句话」。
 *      而这层区分**只存在于面板那一行字**上（服务端 debtSourceLabel 全仓零调用点），
 *      没有任何测试守着 ⇒ 改坏了没人知道。
 *   ② **每回合短唤起**是「模型自己申报承诺」这条通道唯一的在场条件：
 *      触发判据不在场，就等于默认「不用」。它一旦被改成每模型步念一遍（刷屏）
 *      或整个不念（通道静默失效），两边都很难被发现。
 *
 * ★ 这份用例怎么钉：
 *   - 标签那条走**面板自己的格式化函数**（`formatDebtRows`），不自己拼字符串 ——
 *     拼字符串的话，客户端改了分支用例照样全绿。
 *   - 短唤起那条走**真实 pre-step 注入链路**（`apply` → `agent/pre-step`），
 *     数的是「本轮正文里被注入了几条这条提醒」，不是去读某个内部 Map。
 */
import '../src/ledger.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { apply, PROMISE_DECLARE_EVERY_TURN_REMINDER } from '../src/index.js';
import { DEBT_PROMISE_AUTO_LABEL, formatDebtRows } from '../src/client.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/promise-source-label.test.mjs' });

// ══ ① 面板来源标签 ═══════════════════════════════════════════════════════
//
// ★ 四种来源，各有各的中文名。`source === 'auto'` 那一支还要再分两种：
//   有 check ⇒ 五项自动检查之一 ⇒ 用那项检查的中文名；
//   无 check ⇒ 要看类型：承诺 ⇒ 「机器从你的话里抓到的承诺」，
//                      其它（轮次控制类自动项等）⇒ 「机器自动发现」。

/** 造一条欠账行（面板格式化函数要的那几个字段）。 */
const debtRow = (over) => ({
    id: 'd1',
    type: 'promise',
    content: '一条承诺',
    evidence: '原话：「一句原话」',
    source: 'auto',
    check: '',
    status: 'open',
    at: 1_700_000_000_000,
    ...over,
});

/** 取某一条欠账在面板上的来源标签。 */
const sourceLabelOf = (row) => {
    const rows = formatDebtRows([row]);
    assert.equal(rows.length, 1, '★ 这条欠账必须出现在面板行里');
    return rows[0].sourceLabel;
};

test('★★ task-120：面板来源标签 —— 规则层抓到的承诺（auto + 无 check + promise）', () => {
    assert.equal(
        sourceLabelOf(debtRow({ type: 'promise', source: 'auto', check: '' })),
        '机器从你的话里抓到的承诺',
        '★★ 规则层从用户自己话里抓到的承诺，必须标成「机器从你的话里抓到的承诺」',
    );
});

test('★★ task-120：面板来源标签 —— 这条标签不许跟「机器自动发现」混成一句', () => {
    assert.equal(
        DEBT_PROMISE_AUTO_LABEL,
        '机器从你的话里抓到的承诺',
        '★★ 标签常量必须逐字是这句（用户直接读到的文案）',
    );
    assert.notEqual(
        DEBT_PROMISE_AUTO_LABEL,
        '机器自动发现',
        '★★ 「机器从你的话里抓到的承诺」不许跟「机器自动发现」是同一句 —— 那是两回事',
    );
});

test('★★ task-120：面板来源标签 —— 模型记的（source=model）', () => {
    assert.equal(
        sourceLabelOf(debtRow({ type: 'promise', source: 'model', check: '' })),
        '我记的',
        '★★ 模型自己记的承诺，标签必须是「我记的」',
    );
});

test('★★ task-120：面板来源标签 —— 自动检查项（auto + 有 check）用检查项自己的中文名', () => {
    assert.equal(
        sourceLabelOf(debtRow({ type: 'owed', source: 'auto', check: 'git-dirty' })),
        'git 有未提交改动',
        '★★ 自动检查项必须用那项检查的中文名',
    );
    assert.equal(
        sourceLabelOf(debtRow({ type: 'temp-file', source: 'auto', check: 'temp-leftover' })),
        '本会话写过的临时路径仍存在',
        '★★ 自动检查项必须用那项检查的中文名',
    );
});

test('★★ task-120：面板来源标签 —— 轮次控制类自动项（auto + 无 check + 非承诺）', () => {
    assert.equal(
        sourceLabelOf(debtRow({ type: 'owed', source: 'auto', check: '' })),
        '机器自动发现',
        '★★ 自动发现的非承诺项，标签必须是「机器自动发现」',
    );
    assert.equal(
        sourceLabelOf(debtRow({ type: 'loose-end', source: 'auto', check: '' })),
        '机器自动发现',
        '★★ 自动发现的非承诺项，标签必须是「机器自动发现」',
    );
});

test('★★ task-120：面板来源标签 —— 承诺那一支只认「auto + 无 check」，别的一律走别的分支', () => {
    // ★ 边界：承诺 + auto + **有** check ⇒ 那是有 check 的那一支（用检查项中文名），
    //   不是「机器从你的话里抓到的承诺」—— 有 check 说明它是检查项跑出来的。
    assert.equal(
        sourceLabelOf(debtRow({ type: 'promise', source: 'auto', check: 'git-dirty' })),
        'git 有未提交改动',
        '★★ 有 check 时不许走「机器从你的话里抓到的承诺」那一支',
    );
    // ★ 边界：承诺 + model ⇒ 「我记的」（模型自己记的，不是规则层抓的）。
    assert.equal(
        sourceLabelOf(debtRow({ type: 'promise', source: 'model', check: '' })),
        '我记的',
        '★★ source=model 的承诺不许走「机器从你的话里抓到的承诺」那一支',
    );
});

// ══ ② 每回合承诺申报短唤起 ═══════════════════════════════════════════════
//
// ★ 这是「模型自己申报用户承诺」这条通道的**在场条件**：每用户回合念一次。
//   ① 人类回合恰好注入 1 条；② 同一回合再走一个模型步**不重复**；
//   ③ 用户再发话**再念一次**；④ 自动续跑轮**不念**。
//
// ★ 短唤起文案的硬约束：长度 ≤380 码点（触发判据必须留在每回合注入里，
//   手册允许略超到 200 的短唤起上限），且**不含威胁句式**
//   （威胁句式只会让模型敷衍地摆个空句应付）。

/** 威胁词（任务单口径）：出现就退回。 */
const THREAT = /必须|否则拒绝|不建就|会被拦/;

/** 真人说的话（带 id —— 去重键 userTurnMark 靠它认「同一回合」）。 */
const humanMessage = (text, id) => ({
    role: 'user',
    source: { kind: 'user' },
    id,
    content: [{ type: 'text', text }],
});

/** 宿主注入的续跑消息（不是真人说话 ⇒ 自动续跑轮）。 */
const injectedMessage = (text) => ({
    role: 'user',
    source: { kind: 'goal-round' },
    content: [{ type: 'text', text }],
});

/** 取一条消息的正文。 */
const textOf = (message) => String(message?.content?.[0]?.text ?? '');

/** 数这一轮正文里被注入了几条「承诺申报短唤起」。 */
const countTips = (decision) => (decision?.messages ?? [])
    .filter((one) => textOf(one) === PROMISE_DECLARE_EVERY_TURN_REMINDER)
    .length;

/**
 * 假宿主：事件处理器收进 Map，工具定义收进数组。
 *
 * ★ 照 test/turn-end-tip.test.mjs 里那条**已验证**的配方抄的（那里也驱动
 *   `agent/pre-step`），别自己另发明。
 */
const makeCtx = () => {
    const handlers = new Map();
    const registered = [];
    const reply = JSON.stringify({ quote: '顺便把文档也补了', hint: '另一件事', near: '', conf: 0.9 });
    const ctx = {
        logger: { info() {}, warn() {}, debug() {}, error() {} },
        provide: () => {},
        inject: (_deps, cb) => cb({
            tools: { register: (d) => { registered.push(d); return () => {}; }, guard: () => () => {} },
            effect: () => {},
        }),
        reflect: {
            get: (name) => (name === 'llm' ? {
                stream: () => ({
                    async *[Symbol.asyncIterator]() {
                        yield { type: 'text-delta', text: reply };
                        yield { type: 'finish' };
                    },
                }),
            } : undefined),
        },
        on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    return { ctx, handlers, registered };
};

/** 起一套插件 + 立一个契约，返回 { service, preStep, session }。 */
const setup = (dir) => {
    const { ctx, handlers, registered } = makeCtx();
    const service = apply(ctx, { stateDir: dir });
    const declare = registered.find((d) => d.name === 'goal_lifecycle');
    assert.ok(declare, '★ 拿到 goal_lifecycle 工具定义');
    const session = { agent: { session: { id: 's-promise-declare' } } };
    return { service, handlers, declare, session };
};

test('★★ task-120：每回合承诺申报短唤起 —— 人类回合恰好注入 1 条', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-promise-declare-'));
    try {
        const { handlers, declare, session } = setup(dir);
        await declare.execute({ action: 'declare', objective: '把面板做完', acceptance: ['跑通测试'] }, session);

        const first = await handlers.get('agent/pre-step')(
            session,
            async () => ({ messages: [humanMessage('那个导出功能我回头补上', 'h1')] }),
        );
        // ★★ v5（P3-3）：**承诺申报短唤起已删除**（§5.1 #7 ⇒ 改 note 静默捕获）——
        //   人类回合**一个字的承诺申报提醒都不许注入**。
        assert.equal(
            countTips(first),
            0,
            '★★ 承诺申报短唤起这条通道已删（捕获静默 + 按线索召回）',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ task-120：每回合承诺申报短唤起 —— 同一回合再走一个模型步不重复念', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-promise-declare-'));
    try {
        const { handlers, declare, session } = setup(dir);
        await declare.execute({ action: 'declare', objective: '把面板做完', acceptance: ['跑通测试'] }, session);

        await handlers.get('agent/pre-step')(
            session,
            async () => ({ messages: [humanMessage('那个导出功能我回头补上', 'h1')] }),
        );
        const second = await handlers.get('agent/pre-step')(
            session,
            async () => ({ messages: [humanMessage('那个导出功能我回头补上', 'h1')] }),
        );
        assert.equal(
            countTips(second),
            0,
            '★★ 同一回合的第二个模型步不许重复念（pre-step 每个模型步都跑，不去重就是刷屏）',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ task-120：每回合承诺申报短唤起 —— 用户再发话要再念一次', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-promise-declare-'));
    try {
        const { handlers, declare, session } = setup(dir);
        await declare.execute({ action: 'declare', objective: '把面板做完', acceptance: ['跑通测试'] }, session);

        await handlers.get('agent/pre-step')(
            session,
            async () => ({ messages: [humanMessage('那个导出功能我回头补上', 'h1')] }),
        );
        const third = await handlers.get('agent/pre-step')(
            session,
            async () => ({
                messages: [
                    humanMessage('那个导出功能我回头补上', 'h1'),
                    humanMessage('对了，文档也回头补一下', 'h2'),
                ],
            }),
        );
        // ★★ v5（P3-3）：承诺申报短唤起这条通道**已删** ⇒ 用户再发话也不许再念。
        assert.equal(
            countTips(third),
            0,
            '★★ 承诺申报短唤起已删（用户再发话也不注入）',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ task-120：每回合承诺申报短唤起 —— 自动续跑轮不念', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-promise-declare-'));
    try {
        const { handlers, declare, session } = setup(dir);
        await declare.execute({ action: 'declare', objective: '把面板做完', acceptance: ['跑通测试'] }, session);

        await handlers.get('agent/pre-step')(
            session,
            async () => ({ messages: [humanMessage('那个导出功能我回头补上', 'h1')] }),
        );
        const auto = await handlers.get('agent/pre-step')(
            session,
            async () => ({
                messages: [
                    humanMessage('那个导出功能我回头补上', 'h1'),
                    injectedMessage('<goal_round> Objective: 继续\nRound: 2/10'),
                ],
            }),
        );
        assert.equal(
            countTips(auto),
            0,
            '★★ 自动续跑轮不许念（承诺只能来自用户的话，续跑里没有新的话）',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ task-120：承诺申报短唤起 —— 长度 ≤380 码点，且不含威胁句式', () => {
    const length = Array.from(PROMISE_DECLARE_EVERY_TURN_REMINDER).length;
    assert.ok(
        length > 0,
        '★ 前置：短唤起文案不许是空串（空串 = 通道静默失效）',
    );
    assert.ok(
        length <= 380,
        `★★ 短唤起必须 ≤380 码点（触发判据必须留在每回合注入里，手册允许略超到 200）—— 实际 ${length}`,
    );
    assert.equal(
        THREAT.test(PROMISE_DECLARE_EVERY_TURN_REMINDER),
        false,
        '★★ 短唤起不许含威胁句式（威胁句式只会让模型敷衍地摆个空句应付）',
    );
});
