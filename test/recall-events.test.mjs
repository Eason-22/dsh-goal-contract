/**
 * v5（0.5.0）/ P2-2：按线索召回（**五个事件 + 预算 + surfaced 去重 + 零注入**）。
 *
 * ★ 要钉住的行为（施工总纲 §3.3）：
 *   ① 五类召回都有触发点：进入里程碑 / 改到匹配文件 / 用户提关键词 / 到点 / 收尾；
 *      **没有线索命中时零注入**（一条都不插）。
 *   ② 每次召回 **≤3 条 × ≤80 字**；**同一 note 同一线索只召回一次**
 *      （surfaced **只从账本读**，跨重启仍去重）。
 *   ③ 召回是**事件注入**，不是每轮提醒；召回内容**不改写**用户原话。
 *   ④ 到点召回**默认关**；面板载荷带**召回记录**（从账本的 note 事件归约）。
 *
 * ★ 图谱闸：测试文件里**不写命名函数**（箭头函数挂在 const 上）——
 *   建图器认不出名字 ⇒ 图谱里不新增 fn_added。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { apply } from '../src/index.js';
import {
    RECALL_HEADLINE,
    attachRecallSurfaced,
    buildRecallSurfaceEvent,
    formatRecallLines,
    noteDueAt,
    recallClosingSummary,
    recallCueKindFor,
    recallNotesForEvent,
    recallSurfacedOf,
} from '../src/rules.js';
import { buildRecallsPayload, readNoteRecallState } from '../src/state-route.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/recall-events.test.mjs' });

const SESSION = 'session-recall-0001';

/** 一条 open note（线索齐）。 */
const NOTE = {
    id: 'n01',
    text: '导出功能这次也要改出 CSV，用户 12-09 14:32 说的，和当前 UI 改动同一轮可做',
    cue: { milestone: 'm2', paths: ['src/export'], keywords: ['导出', 'CSV'], at: '' },
    status: 'open',
    source: 'user-request',
    anchor: { turn: 14, messageId: 'm-1' },
    surfaced: [],
    ttlMs: 0,
};

/** 起一个真插件（apply）+ 一份带里程碑的契约 + 一条 note。 */
const boot = async ({ notes = [NOTE], milestones = ['m1', 'm2'] } = {}) => {
    const dir = fs.mkdtempSync(join(tmpdir(), 'dsh-recall-'));
    const handlers = new Map();
    const ctx = {
        logger: { info() {}, warn() {}, debug() {}, error() {} },
        provide: () => {},
        reflect: { get: () => undefined },
        inject: (_deps, cb) => cb({
            tools: { register: () => () => {}, guard: () => () => {} },
            effect: () => {},
        }),
        on: (event, handler) => {
            handlers.set(event, handler);
            return () => {};
        },
    };
    const service = await apply(ctx, { stateDir: dir });
    await service.ledger.append({
        goalId: SESSION,
        revision: 1,
        at: Date.now(),
        kind: 'declare',
        from: null,
        to: {
            objective: '原始目标',
            allow: [],
            deny: [],
            acceptance: milestones.map((id, index) => ({
                title: `第 ${index + 1} 条验收`,
                milestones: [{ id: `a${index + 1}`, title: `里程碑 ${id}` }],
            })),
        },
    });
    for (const note of notes) {
        await service.ledger.append({
            goalId: SESSION,
            revision: await service.ledger.currentRevision(SESSION),
            at: Date.now(),
            kind: 'note',
            reason: '记一条未完结事项',
            by: 'model',
            note: {
                id: note.id,
                event: 'add',
                text: note.text,
                cue: note.cue,
                status: 'open',
                source: note.source,
                anchor: note.anchor,
                fingerprint: note.id,
                ttlMs: 0,
            },
        });
    }
    return {
        dir,
        service,
        handlers,
        /** 跑一次 pre-step（用户说了什么；turn 可传 —— 同一 turn 里同一条只提一次）。 */
        speak: (text, turn = 1) => handlers.get('agent/pre-step')(
            { agent: { session: { id: SESSION } }, turn },
            async () => ({ messages: [{ role: 'user', content: [{ type: 'text', text }] }] }),
        ),
        /** 跑一次 pre-execute（一次写文件调用）。 */
        write: (file) => handlers.get('tools/pre-execute')(
            {
                name: 'write',
                args: { file_path: file },
                agent: { session: { id: SESSION } },
            },
            async () => undefined,
        ),
        /** 账本条目。 */
        history: () => service.ledger.history(SESSION),
        cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
    };
};

/** 从一批消息里找出「注入的那几段」（带召回抬头的那几段）。 */
const recallTextsOf = (decision) => (Array.isArray(decision?.messages) ? decision.messages : [])
    .map((message) => (typeof message?.content === 'string'
        ? message.content
        : (Array.isArray(message?.content)
            ? message.content.map((part) => String(part?.text ?? '')).join('')
            : '')))
    .filter((text) => text.includes(RECALL_HEADLINE));

test('★★ 五个事件都有触发点：里程碑 / 路径 / 关键词 / 到点 / 收尾', () => {
    const notes = [NOTE];
    // ① 进入里程碑（cue.milestone 命中）。
    assert.equal(recallCueKindFor(NOTE, { milestone: 'm2' }), 'milestone');
    assert.equal(recallNotesForEvent({ notes, event: { milestone: 'm2' } }).length, 1, '★ 里程碑事件要召回到');
    // ② 改到匹配文件（cue.paths 命中）。
    assert.equal(recallCueKindFor(NOTE, { path: 'src/export/index.js' }), 'paths');
    assert.equal(recallNotesForEvent({ notes, event: { path: 'src/export/index.js' } }).length, 1, '★ 路径事件要召回到');
    // ③ 用户提到关键词（cue.keywords 命中）。
    assert.equal(recallCueKindFor(NOTE, { text: '顺便把导出也改了' }), 'keywords');
    assert.equal(recallNotesForEvent({ notes, event: { text: '顺便把导出也改了' } }).length, 1, '★ 关键词事件要召回到');
    // ④ 到点（cue.at 到期；默认关由开关管，这里只判「到点了没」）。
    const due = { ...NOTE, cue: { ...NOTE.cue, at: '2020-01-01T00:00' } };
    assert.equal(noteDueAt(due), true, '★ 到点判定要看 cue.at');
    assert.equal(recallCueKindFor(due, { kind: 'at' }), 'at');
    assert.equal(recallNotesForEvent({ notes: [due], event: { kind: 'at' } }).length, 1, '★ 到点事件要召回到');
    assert.equal(noteDueAt({ ...NOTE, cue: { ...NOTE.cue, at: '2999-01-01T00:00' } }), false, '★ 没到点不召回');
    // ⑤ 收尾（全部 open note）。
    const closing = recallClosingSummary({ notes });
    assert.equal(closing.hits.length, 1, '★ 收尾要汇总全部未结 note');
    assert.ok(closing.text.includes('导出'), '★ 收尾汇总里要有那条 note 的话');
});

test('★★ 没有线索命中 ⇒ 零注入（一次都不许提）', () => {
    const notes = [NOTE];
    assert.deepEqual(recallNotesForEvent({ notes, event: { milestone: 'm9' } }), [], '★ 里程碑不匹配 ⇒ 不召回');
    assert.deepEqual(recallNotesForEvent({ notes, event: { path: 'src/other/a.js' } }), [], '★ 路径不匹配 ⇒ 不召回');
    assert.deepEqual(recallNotesForEvent({ notes, event: { text: '今天天气不错' } }), [], '★ 关键词不匹配 ⇒ 不召回');
    assert.equal(formatRecallLines([]), '', '★ 没有命中 ⇒ 文案是空串（零注入）');
});

test('★★ 预算：一次最多 3 条、每条 ≤80 字', () => {
    const many = Array.from({ length: 6 }, (_, index) => ({
        ...NOTE,
        id: `n${index + 1}`,
        text: `第 ${index + 1} 条未完结事项`,
        cue: { milestone: 'm2', paths: [], keywords: [], at: '' },
    }));
    const hits = recallNotesForEvent({ notes: many, event: { milestone: 'm2' } });
    assert.equal(hits.length, 3, '★ 一次最多 3 条');
    for (const hit of hits) {
        assert.ok(Array.from(hit.text).length <= 80, `★ 每条 ≤80 字（实际 ${Array.from(hit.text).length}）`);
    }
    // ★ 超长的正文被截断（加「…」），不改写原话的前半段。
    const long = recallNotesForEvent({
        notes: [{ ...NOTE, text: '导出'.repeat(200) }],
        event: { milestone: 'm2' },
    });
    assert.ok(Array.from(long[0].text).length <= 80, '★ 超长正文截断到 80 字');
    assert.ok(long[0].text.endsWith('…'), '★ 截断后加「…」');
    assert.ok(long[0].text.startsWith('导出导出'), '★ 截断不改写原话');
});

test('★★ surfaced 只从**账本**读：同一 note 同一线索只召回一次（跨重启仍去重）', () => {
    const notes = [NOTE];
    const first = recallNotesForEvent({ notes, event: { milestone: 'm2' } });
    assert.equal(first.length, 1, '★ 第一次要召回');
    // ★ 造一条账本里的「召回过」事件（append-only）—— 这就是 surfaced 的唯一真相。
    const entry = {
        goalId: SESSION,
        kind: 'note',
        at: Date.now(),
        note: buildRecallSurfaceEvent(NOTE, { cue: 'goal_milestone', turn: 7, at: Date.now() }),
    };
    assert.equal(entry.note.event, 'surface', '★ 召回事件的 kind 落在 note 事件流里');
    // ★ 从账本条目归约出 surfaced（**读回**）。
    const surfaced = recallSurfacedOf([entry], SESSION);
    const merged = attachRecallSurfaced(notes, surfaced, SESSION);
    assert.equal(merged[0].surfaced.length, 1, '★ surfaced 从账本读回来了');
    // ★ 同一 turn 再来一次 ⇒ 不提（同一 note 同一线索只提一次）。
    const again = recallNotesForEvent({ notes: merged, event: { milestone: 'm2' }, turn: 7 });
    assert.deepEqual(again, [], '★ 同一个 turn 里同一条只提一次');
    // ★ 换个 turn 还能提（同一个会话里同一条最多提 3 次：已经提过 1 次 ⇒ 还能提 2 次）。
    const later = recallNotesForEvent({ notes: merged, event: { milestone: 'm2' }, turn: 8 });
    assert.equal(later.length, 1, '★ 换个 turn 还能再提一次');
    // ★ 提到 3 次 ⇒ 第 4 次起不再提（notes.js 的口径：surfaced 满 3 条就不提了）。
    const three = {
        ...merged[0],
        surfaced: [{ at: 1, cue: 'goal_milestone', turn: 7 }, { at: 2, cue: 'goal_milestone', turn: 8 }, { at: 3, cue: 'goal_milestone', turn: 9 }],
    };
    assert.deepEqual(
        recallNotesForEvent({ notes: [three], event: { milestone: 'm2' }, turn: 10 }),
        [],
        '★ 同一个会话里同一条最多提 3 次',
    );
    // ★ 「跨重启」：重新读一遍同一批账本条目 ⇒ 去重照样成立（读的是账本，不是内存）。
    const afterRestart = recallSurfacedOf([entry], SESSION);
    assert.deepEqual(
        recallNotesForEvent({ notes: attachRecallSurfaced(notes, afterRestart, SESSION), event: { milestone: 'm2' }, turn: 7 }),
        [],
        '★ 重启后（重新读账本）同一 turn 仍然不提',
    );
});

test('★★ 召回是**事件注入**，不是每轮提醒；**不改写用户原话**', async () => {
    const ctx = await boot();
    try {
        // ① 用户提到关键词 ⇒ 这一轮就注入召回。
        const decision = await ctx.speak('顺便把导出也改了');
        const texts = recallTextsOf(decision);
        assert.equal(texts.length, 1, `★ 关键词命中要注入一段召回（实际 ${JSON.stringify(texts)}）`);
        assert.ok(texts[0].includes('导出'), '★ 召回里要有那条 note 的话');
        // ★ 用户原话**一字不改**。
        assert.ok(JSON.stringify(decision.messages).includes('顺便把导出也改了'), '★ 用户原话不许被改写');
    } finally {
        ctx.cleanup();
    }
});

test('★★ 非事件轮次不注入（连续两轮只注入一次）', async () => {
    const ctx = await boot();
    try {
        const first = await ctx.speak('顺便把导出也改了', 1);
        assert.equal(recallTextsOf(first).length, 1, '★ 事件轮次注入一次');
        // ★ 下一轮**没有线索命中** ⇒ 零注入（召回不是每轮提醒）。
        const second = await ctx.speak('今天天气不错', 2);
        assert.equal(recallTextsOf(second).length, 0, '★ 非事件轮次一条都不许插');
        // ★ 同一 turn 里再说一次关键词 ⇒ 也不重复注入（同一 turn 同一条只提一次）。
        const sameTurn = await ctx.speak('再把导出改一下', 1);
        assert.equal(recallTextsOf(sameTurn).length, 0, '★ 同一个 turn 里同一条只提一次');
        // ★ 换个 turn 又提到关键词 ⇒ 又注入一次（同一个会话里同一条最多提 3 次）。
        const third = await ctx.speak('再把导出改一下', 3);
        assert.equal(recallTextsOf(third).length, 1, '★ 又是一个事件轮次 ⇒ 又注入一次');
    } finally {
        ctx.cleanup();
    }
});

test('★★ 改到匹配文件 ⇒ 按路径召回（登记后下一轮注入一次）', async () => {
    const ctx = await boot();
    try {
        const written = await ctx.write(join(ctx.dir, 'src', 'export', 'index.js'));
        console.log(`★ 读数 · pre-execute 返回：${JSON.stringify(written)}`);
        const history = await ctx.history();
        console.log(`★ 读数 · 账本条目 kind：${history.map((one) => one.kind).join('、')}`);
        const decision = await ctx.speak('继续');
        const texts = recallTextsOf(decision);
        assert.equal(texts.length, 1, `★ 路径命中要注入一段召回（实际 ${JSON.stringify(texts)}）`);
        assert.ok(texts[0].includes('导出'), '★ 召回里要有那条 note 的话');
    } finally {
        ctx.cleanup();
    }
});

test('★★ 面板载荷带召回记录（从**账本的 note 事件**归约）', () => {
    const entries = [
        { goalId: SESSION, kind: 'note', at: 1000, note: { id: 'n01', event: 'surface', text: '导出也要改 CSV', surfaced: [{ at: 1000, cue: 'goal_milestone', turn: 3 }] } },
        { goalId: SESSION, kind: 'note', at: 2000, note: { id: 'n01', event: 'surface', text: '导出也要改 CSV', surfaced: [{ at: 2000, cue: 'keywords', turn: 4 }] } },
        { goalId: 'other', kind: 'note', at: 3000, note: { id: 'n02', event: 'surface', text: '别的会话', surfaced: [{ at: 3000, cue: 'paths', turn: 5 }] } },
    ];
    const payload = buildRecallsPayload(entries, SESSION);
    assert.equal(payload.length, 2, '★ 只给这个会话的召回记录');
    assert.equal(payload[0].cue, 'goal_milestone');
    assert.equal(payload[1].noteId, 'n01');
    assert.equal(payload[0].text, '导出也要改 CSV', '★ 召回记录带 note 的话');
});

test('★★ 到点召回**默认关**；开关文件读不出来也按关', () => {
    const empty = readNoteRecallState('');
    assert.equal(empty.due.enabled, false, '★ 默认关');
    const missing = readNoteRecallState(join(tmpdir(), 'dsh-recall-not-exist-9999.json'));
    assert.equal(missing.due.enabled, false, '★ 读不到也按关');
});

test('★★ 到点召回**开启后按 cue.at 触发**（cue.at 没到就不触发）', async () => {
    const due = { ...NOTE, cue: { ...NOTE.cue, at: '2020-01-01T00:00' } };
    const notYet = { ...NOTE, id: 'n02', cue: { ...NOTE.cue, at: '2999-01-01T00:00' } };
    const ctx = await boot({ notes: [due, notYet] });
    try {
        // ★ 开关**默认关** ⇒ 到点的那条也不召回。
        const off = await ctx.speak('继续');
        assert.equal(recallTextsOf(off).length, 0, '★ 默认关 ⇒ 到点不召回');
        // ★ 打开开关（召回设置文件）⇒ 到点的那条按 cue.at 触发。
        fs.writeFileSync(join(ctx.dir, 'note-recall.json'), JSON.stringify({ due: { enabled: true } }), 'utf8');
        const on = await ctx.speak('继续');
        const texts = recallTextsOf(on);
        assert.equal(texts.length, 1, `★ 开启后按 cue.at 触发（实际 ${JSON.stringify(texts)}）`);
        assert.ok(texts[0].includes('导出'), '★ 召回的是到点的那条');
    } finally {
        ctx.cleanup();
    }
});

// ── t114：t109 实测出的两处「不符规格」────────────────────────────────────
//   ① **surfaced 双计**：同一件事规格是最多召回 3 次，实测逐轮只有 2 次（[1,1,0]）。
//      根因：`notes.list()` 读的 `notesFromEntries` **已经**把 surfaced 从账本的 note
//      事件流归约出来了，而 `recallSurfacedOf(history)` 读的是**同一批事件** ——
//      两个都贴 ⇒ 计数翻倍（2 次被数成 4 次）⇒ 提前撞上「最多 3 次」那道墙。
//   ② **单条渲染超长**：正文按 80 截断，再拼上编号前缀「①「…」」3 个字 ⇒ 83，
//      超了「每条 ≤80」的规格。
//   两条都用 **t109 的场景数据**（一条带关键词线索的 note + 逐轮回关键词），
//   用例自己造临时目录（不依赖 %TEMP%/dsh-verify-t109/）。

test('★★ t114-①：surfaced **只算一次** ⇒ 同一件事逐轮召回 1,1,1,0（规格 3 次，不是 2 次）', async () => {
    const ctx = await boot();
    try {
        // ★ 逐轮都踩中关键词线索（turn 各不同 ⇒ 同一 turn 去重不会挡）。
        const perTurn = [];
        for (const turn of [1, 2, 3, 4]) {
            const decision = await ctx.speak('再把导出改一下', turn);
            perTurn.push(recallTextsOf(decision).length);
        }
        // ★★★ 规格是「同一个会话里同一条最多提 3 次」：前 3 轮各 1 次、第 4 轮不再。
        //   以前这里是 [1,1,0,0]（计数翻倍 ⇒ 第 3 次就被挡掉了）。
        assert.deepEqual(
            perTurn,
            [1, 1, 1, 0],
            `★ 逐轮召回必须是 1,1,1,0（实际 ${JSON.stringify(perTurn)}）`,
        );
        // ★ 账本里**正好 3 条**召回事件（surfaced 的唯一真相 = 账本）——
        //   不是 4 条（那说明同一次召回被写了两遍），也不是 0 条（那说明没留痕）。
        const surfaces = (await ctx.history()).filter((one) => String(one?.note?.event ?? '') === 'surface');
        assert.equal(surfaces.length, 3, `★ 账本里正好 3 条召回事件（实际 ${surfaces.length}）`);
        // ★ 三次召回的 turn 各不相同（1 / 2 / 3）—— 证明是**三次独立的召回**，
        //   不是同一次被重复计数。
        assert.deepEqual(
            surfaces.map((one) => Number(one?.note?.surfaced?.[0]?.turn ?? -1)).sort((a, b) => a - b),
            [1, 2, 3],
            '★ 三次召回分别发生在 turn 1 / 2 / 3',
        );
    } finally {
        ctx.cleanup();
    }
});

test('★★ t114-②：召回单条渲染**含编号前缀**也 ≤80 字（长文本 + 省略号）', async () => {
    // ★ 超长正文（240 字）⇒ 必须截断；用的是与 t109 同一条线索的那条 note。
    const ctx = await boot({ notes: [{ ...NOTE, id: 'n-long', text: '导出'.repeat(120) }] });
    try {
        const decision = await ctx.speak('再把导出改一下', 1);
        const texts = recallTextsOf(decision);
        assert.equal(texts.length, 1, `★ 关键词命中要注入一段召回（实际 ${JSON.stringify(texts)}）`);
        // ★ 抬头与第一条**同一行**（`格式RecallLines` 把抬头直接拼在 body 前面）⇒ 先剥掉抬头。
        const line = texts[0]
            .replace(RECALL_HEADLINE, '')
            .split(String.fromCharCode(10))
            .map((one) => one.trim())
            .find((one) => one.startsWith('①'));
        assert.ok(line, `★ 注入文案里必须有带编号的那一行（实际 ${JSON.stringify(texts[0])}）`);
        const points = Array.from(line);
        // ★★★ 关键断言：**含编号前缀**在内 ≤80（以前正文 80 + 前缀 3 ⇒ 83 字）。
        assert.ok(points.length <= 80, `★ 含编号前缀也要 ≤80 字（实际 ${points.length}）`);
        // ★ 确实是「截断 + 省略号」，而且**不改写原话的前半段**。
        assert.ok(line.includes('…'), '★ 超长正文截断后要带省略号');
        assert.ok(line.includes('导出导出'), '★ 截断不改写原话的前半段');
        // ★ 整体形状不变：编号 + 「正文」。
        assert.ok(line.startsWith('①「') && line.endsWith('」'), `★ 单条形状是「①「正文」」（实际 ${JSON.stringify(line)}）`);
    } finally {
        ctx.cleanup();
    }
});
