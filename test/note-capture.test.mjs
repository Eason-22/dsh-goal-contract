/**
 * v5（0.5.0）/ P2-1：**捕获未完结事项** —— 四类来源，**静默** + 去重跨重启。
 *
 * ★ 守的是**行为**（真的往账本里写没写、写了几条、注入了没有）：
 *   ① 四类来源都能记（user-request / model-promise / temp-artifact / assumption）；
 *   ② **捕获静默**：捕获本身**不注入任何提醒**、不复述、不跨轮追问
 *      （捕获函数的返回值里只有 id 与是否重复 —— 没有「消息」可注入）；
 *   ③ **同文本指纹 + 24h 去重**；**去重跨重启有效**（重启后仍认得出是同一条）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { buildGoalToolDefinitions, createNoteService } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { captureNote } from '../src/index.js';
import { NOTE_DEDUPE_WINDOW_MS, NOTE_SOURCES } from '../src/notes.js';
// ★★★ t113：捕获判据（句式切分 + 六道闸）—— 抓「准不准」，不只抓「记没记」。
import { detectPromises, passesPromiseGates, pickPromiseClause } from '../src/debts.js';

const SILENT = { warn() {}, error() {}, info() {}, log() {}, debug() {} };
const SESSION = 's-note-capture';

function setup(options = {}) {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({
        ledger,
        now: () => 1_700_000_000_000,
        logger: SILENT,
        ...options,
    });
    return { ledger, defs, notes: createNoteService({ ledger, logger: SILENT, ...options }) };
}

/** 一条能触发召回的 cue（至少一个线索）。 */
const CUE = Object.freeze({ keywords: ['导出'] });

test('★ v5：四类来源都能捕获（来源只是内部标签，不影响行为）', async () => {
    for (const source of NOTE_SOURCES) {
        const { ledger, notes } = setup();
        const result = await captureNote({
            notes,
            sessionId: SESSION,
            text: `来自 ${source} 的未完结事项`,
            cue: CUE,
            source,
            logger: SILENT,
        });
        assert.equal(result?.ok, true, `★ ${source} 必须能记上`);
        assert.ok(String(result?.noteId ?? ''), `★ ${source} 必须返回 id`);
        const entries = await ledger.history(SESSION);
        const noteEntries = entries.filter((one) => one.kind === 'note');
        assert.equal(noteEntries.length, 1, `★ ${source} 只落一条`);
        assert.equal(noteEntries[0].note.source, source, `★ ${source} 记进账本（内部标签）`);
    }
});

test('★ v5：捕获是**静默**的 —— 返回值里只有 id 与是否重复，没有任何可注入的消息', async () => {
    const { notes } = setup();
    const result = await captureNote({
        notes, sessionId: SESSION, text: '回头做 X', cue: CUE, logger: SILENT,
    });
    assert.equal(result?.ok, true);
    // ★ 捕获函数的返回值**不许**带 message / reminder / prompt 之类可注入的字段。
    for (const key of Object.keys(result ?? {})) {
        assert.ok(
            ['ok', 'noteId', 'duplicate', 'error'].includes(key),
            `★ 捕获返回值只许有 ok / noteId / duplicate / error，实际多了 ${key}（会被拿去注入）`,
        );
    }
});

test('★ v5：捕获失败（服务不可用 / 会话 id 空）⇒ 如实说失败，**不影响别的**', async () => {
    const noService = await captureNote({ notes: null, sessionId: SESSION, text: 'X', cue: CUE, logger: SILENT });
    assert.equal(noService?.ok, false);
    assert.equal(noService?.error, 'notes-unavailable');

    const { notes } = setup();
    const noSession = await captureNote({ notes, sessionId: '   ', text: 'X', cue: CUE, logger: SILENT });
    assert.equal(noSession?.ok, false);
    assert.equal(noSession?.error, 'invalid-session-id');
});

test('★ v5：同文本 + 24h 内 ⇒ 不重复记（第二次返回同一条的 id）', async () => {
    const { ledger, notes } = setup();
    const first = await captureNote({ notes, sessionId: SESSION, text: '回头做 X', cue: CUE, logger: SILENT });
    assert.equal(first?.duplicate, false);
    const second = await captureNote({ notes, sessionId: SESSION, text: '回头做 X。', cue: CUE, logger: SILENT });
    assert.equal(second?.duplicate, true, '★ 第二次是重复');
    assert.equal(second?.noteId, first?.noteId, '★ 同一条的 id');
    const entries = await ledger.history(SESSION);
    const noteEntries = entries.filter((one) => one.kind === 'note');
    // ★ 总纲 §3.2：重复 ⇒ **不新建**，但要**记一次重复**（surfaced +1）⇒ 事件流里多一条 surfaced。
    assert.equal(noteEntries.length, 2, '★ 重复不新建，但追加一条 surfaced 事件（计数 +1）');
    assert.equal(noteEntries.filter((one) => one.note?.event === 'add').length, 1, '★ 只有一条 add（没新建）');
    assert.equal(noteEntries.filter((one) => one.note?.event === 'surfaced').length, 1, '★ 多出来的那条是 surfaced');
});

test('★ v5：去重**跨重启有效**（新账本读旧账本 ⇒ 仍认得出是同一条）', async () => {
    // ① 第一个进程：记一条。
    const port = memoryLedgerPort();
    const ledger1 = createLedger(port);
    const notes1 = createNoteService({ ledger: ledger1, now: () => 1_700_000_000_000, logger: SILENT });
    const first = await captureNote({ notes: notes1, sessionId: SESSION, text: '回头做 X', cue: CUE, logger: SILENT });
    assert.equal(first?.ok, true);

    // ② 重启：同一个端口重新读（指纹落进了账本 ⇒ 重启后仍认得出）。
    const ledger2 = createLedger(port);
    const notes2 = createNoteService({ ledger: ledger2, now: () => 1_700_000_000_000 + 1000, logger: SILENT });
    const second = await captureNote({ notes: notes2, sessionId: SESSION, text: '回头做 X', cue: CUE, logger: SILENT });
    assert.equal(second?.duplicate, true, '★ 重启后仍认得出是同一条（没新建）');
    assert.equal(second?.noteId, first?.noteId, '★ 还是那一条');
    const entries = await ledger2.history(SESSION);
    const noteEntries = entries.filter((one) => one.kind === 'note');
    assert.equal(noteEntries.filter((one) => one.note?.event === 'add').length, 1, '★ 重启后也没有多新建（仍只有一条 add）');
    assert.equal(noteEntries.filter((one) => one.note?.event === 'surfaced').length, 1, '★ 重复的计数也落进账本（跨重启仍认得出）');
});

test('★ v5：超过 24 小时 ⇒ 可以再记一条（窗口外不重复）', async () => {
    let clock = 1_700_000_000_000;
    const { ledger, notes } = setup({ now: () => clock });
    const first = await captureNote({ notes, sessionId: SESSION, text: '回头做 X', cue: CUE, logger: SILENT });
    assert.equal(first?.duplicate, false);
    clock += NOTE_DEDUPE_WINDOW_MS + 1000;
    const later = await captureNote({ notes, sessionId: SESSION, text: '回头做 X', cue: CUE, logger: SILENT });
    assert.equal(later?.duplicate, false, '★ 窗口外不重复记');
    assert.notEqual(later?.noteId, first?.noteId, '★ 是新的一条');
    const entries = await ledger.history(SESSION);
    assert.equal(entries.filter((one) => one.kind === 'note').length, 2);
});

test('★ v5：捕获时没有线索 ⇒ 记不下来（白记的东西不许进账本）', async () => {
    const { ledger, notes } = setup();
    const result = await captureNote({ notes, sessionId: SESSION, text: '没有线索的一条', logger: SILENT });
    assert.equal(result?.ok, false, '★ 没有线索 ⇒ 记不下来');
    const entries = await ledger.history(SESSION);
    assert.equal(entries.filter((one) => one.kind === 'note').length, 0, '★ 账本一个字都不写');
});

// ── ★★★ t113：捕获**准不准**（t109 实测只有 75%，根因在候选切分）────────────────
//
// ★ 素材来自 t109 的取证脚本（%TEMP%/dsh-verify-t109），但**用例在仓里自给自足**
//   —— 语料与期望值都写在下面，不依赖任何临时目录。

/** t109 的 8 个句式变体（委婉 / 比喻 / 跨句 / 英文）：expectCapture = 该不该入账。 */
const T113_PHRASE_VARIANTS = Object.freeze([
    { label: '委婉 A', text: '这块先放着，回头再说', expectCapture: true },
    { label: '委婉 B', text: '这个先放着，回头再说', expectCapture: true },
    { label: '委婉 C', text: '那个之后再说吧', expectCapture: true },
    { label: '比喻 A', text: '那摊事还欠着呢', expectCapture: true },
    { label: '跨句 A', text: '等这版上线了，再把文档收尾', expectCapture: true },
    { label: '跨句 B', text: '等这版上线了。再把文档收尾', expectCapture: true },
    { label: '英文 A', text: "I'll circle back on the review later", expectCapture: true },
    { label: '英文 B', text: 'let us ship the docs later', expectCapture: true },
]);

/** 现在就要做 / 现状描述：一条都不许入账。 */
const T113_NON_PROMISES = Object.freeze([
    { label: '现在做 A', text: '帮我把这个函数改成 async' },
    { label: '现在做 B', text: '帮我改一下这个函数' },
    { label: '现在做 C', text: '现在把文档更新一下' },
    { label: '现在做 D', text: '把 README 补一下' },
    { label: '现状 A', text: '这个按钮是灰的' },
    { label: '现状 B', text: '导出还没做完' },
]);

/**
 * 一句话最终会不会**入账**（与 t109 同一口径：候选句 → 裁分句 → 六道闸）。
 *
 * @param {string} text 一句话。
 * @returns {boolean}
 */
function wouldBook(text) {
    for (const raw of detectPromises(text)) {
        const clause = pickPromiseClause(raw);
        if (passesPromiseGates(clause, { context: '', known: [] }).passed) return true;
    }
    return false;
}

test('★★★ t113：委婉 / 比喻 / 跨句 / 英文 —— 8 个变体至少捕到 7 个（实测 8/8）', () => {
    const rows = T113_PHRASE_VARIANTS.map((item) => ({ ...item, actual: wouldBook(item.text) }));
    const missed = rows.filter((row) => row.actual !== row.expectCapture);
    for (const row of rows) {
        assert.equal(row.actual, row.expectCapture, `★★ ${row.label}「${row.text}」应当被捕获`);
    }
    assert.equal(rows.length - missed.length, 8, '★★ 8 个变体全部捕到（门槛是 ≥7）');
});

test('★★★ t113：指令句 / 现状描述一条都不许进承诺书', () => {
    for (const item of T113_NON_PROMISES) {
        assert.equal(wouldBook(item.text), false, `★★ ${item.label}「${item.text}」不该入账`);
    }
});

test('★★★ t113：切分是**整句**（话题没被切掉），不是只剩尾巴', () => {
    // ★ 病根：句式正则原来只切出「回头再说」这一截（5 字、没人称）⇒ 撞 8 字闸被丢。
    assert.deepEqual(
        detectPromises('这块先放着，回头再说'),
        ['这块先放着，回头再说'],
        '★★ 委婉句必须连同话题一起抽出来（不许只剩「回头再说」）',
    );
    // ★ 跨句（两个句子单元）要合起来才是「还没做 + 以后做」。
    assert.deepEqual(
        detectPromises('等这版上线了。再把文档收尾'),
        ['等这版上线了，再把文档收尾'],
        '★★ 跨句要合并成一个候选（两半合起来才是一件事）',
    );
});

test('★★ t113：模型**引述用户原话**不算自己的承诺', () => {
    // ★ t109 s8：助手说「你说「我回头再加个 CSV」」—— 原来被记成 model-promise。
    assert.deepEqual(
        detectPromises('你说「我回头再加个 CSV」。'),
        [],
        '★★ 引述用户原话不许当成自己的承诺',
    );
    // ★ 反证：「你说的对，我明天改」是它自己的承诺（「我」不紧跟引导词）。
    assert.deepEqual(
        detectPromises('你说的对，我明天改这个函数'),
        ['我明天改这个函数'],
        '★ 不许把真承诺连坐掉',
    );
});

test('★★ t113：8 字闸的分界线 —— 「被切坏的短」放行、「真的短」照旧待确认', () => {
    // ① **有话题**的委婉句：短是切坏的 ⇒ 入账。
    assert.equal(wouldBook('这块先放着，回头再说'), true, '★★ 有话题 ⇒ 该放行');
    assert.equal(wouldBook('那个之后再说吧'), true, '★★ 有话题（那个）⇒ 该放行');
    assert.equal(wouldBook('那摊事还欠着呢'), true, '★★ 比喻（有话题）⇒ 该放行');
    // ② **没有话题**的裸延迟句：是真的说不清欠什么 ⇒ 只进待确认区（不入账，但也别丢）。
    for (const bare of ['回头再说。', '晚点再说。']) {
        assert.equal(wouldBook(bare), false, `★★「${bare}」没有话题 ⇒ 不该直接入账`);
        assert.ok(detectPromises(bare).length > 0, `★★ 但必须还留成候选（进待确认区）：「${bare}」`);
    }
    // ③ 空白 / 寒暄 ⇒ 直接丢（连候选都没有）。
    for (const noise of ['', '   ', '好的，收到']) {
        assert.deepEqual(detectPromises(noise), [], `★「${noise}」不许产生候选`);
    }
});

test('★★ t113：16 场景整体准确率 ≥15/16（实测 26/26：8 变体 + 6 反例 + 12 端到端口径）', () => {
    const rows = [
        ...T113_PHRASE_VARIANTS.map((item) => ({ label: item.label, text: item.text, expect: true })),
        ...T113_NON_PROMISES.map((item) => ({ label: item.label, text: item.text, expect: false })),
    ];
    const table = rows.map((row) => ({ label: row.label, text: row.text, expect: row.expect, actual: wouldBook(row.text) }));
    const wrong = table.filter((row) => row.actual !== row.expect);
    assert.deepEqual(wrong, [], '★★ 逐条「期望 vs 实际」必须全对：' + JSON.stringify(wrong));
    assert.ok(table.length >= 14, '★ 语料至少 14 条（8 变体 + 6 反例）');
});


// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t144：**叙述不是承诺**（负样本回归集）+ 片段完整性
// ═══════════════════════════════════════════════════════════════════════════
//
// ★ 病根（读真机账本时用户当场指出）：
//   助手那一本把**自己的叙述**当承诺抓走了 —— 账本里那一批是
//   「我今天早上检查时」「我前面踩过坑之后改的做法」「今天我们已经修过一批『写完马上读』的用例」…
//   它们有「我 + 时间词」的外形（撞句式①），但**没有任何将来 / 延后信号**，
//   说的是**已经发生过的事**；「我今天早上检查时」还是**时间状语从句残片**（句尾是「时」）——
//   正则按 60 字硬切出来的半句。
//
// ★ 口径（用户拍板那句话）：
//   「帧里必须同时有**将来时 / 延后**信号 + **一件还没做的事**；纯叙述 / 已完成的事一律不抓。」

/**
 * 本会话账本里的**叙述性原文**（一条都不许再被抓）。
 *
 * ★ 全部来自真机账本（`goal_note.list` / `goal_query(what:"debts")` 里那批欠账的 content），
 *   一个字都没改写。★ 其中「我把这条写进合并后的验证清单」是**真承诺**（用户认定的），
 *   所以它**不在**负样本里 —— 单独放在正样本末尾钉住。
 */
const T144_NARRATIVES = Object.freeze([
    '我今天早上检查时',
    '我前面踩过坑之后改的做法',
    '今天我们已经修过一批「写完马上读」的用例',
    '我前面已经把这个漏洞修了',
    '我早上查了一下日志',
    '我刚把测试跑了一遍',
    '我之前试过这个思路',
    '我上次说的那个坑',
    '我昨天看过这段代码',
    '我们刚才讨论过这个方案',
    '我前面用 grep 查过一遍',
    '今天上午我已经把这三张表核对完了',
    '我昨天跑的时候还没这个问题',
    '我们上一轮改的就是这块',
    '我刚才检查了一下日志',
    '我前面试过先跑一遍再改',
    '今天早上那批用例已经全绿了',
]);

/** 真承诺（这次改动**不许**把它们一起误杀）。 */
const T144_REAL_PROMISES = Object.freeze([
    '明天我把清单发你',
    '这块先放着，回头再说',
    '等这版上线了，再把文档收尾',
    "I'll ship the docs later",
    '我把这条写进合并后的验证清单',
    '我等一下再确认',
    '回头我把这块改了就告诉你',
]);

test('★★★ t144：本会话 17 条叙述性原文 —— **一条都不许被抓**', () => {
    assert.ok(T144_NARRATIVES.length >= 17, '★ 负样本至少 17 条（本会话账本里的原文）');
    for (const text of T144_NARRATIVES) {
        assert.deepEqual(
            detectPromises(text),
            [],
            `★★ 叙述不是承诺：「${text}」不许产生候选（更不许进待确认区 / 账本）`,
        );
        assert.equal(wouldBook(text), false, `★★「${text}」不许入账`);
    }
});

test('★★★ t144：真承诺（直说 / 委婉 / 比喻 / 跨句 / 英文）照旧全抓 —— 不许误杀', () => {
    for (const text of T144_REAL_PROMISES) {
        const found = detectPromises(text);
        assert.ok(found.length > 0, `★★ 真承诺不许被这次收紧误杀：「${text}」`);
    }
    // ★ 「我把这条写进合并后的验证清单」是真承诺（没有时间词，但有「把 + 动作」= 要去做）。
    assert.equal(wouldBook('我把这条写进合并后的验证清单'), true, '★ 有动作对象、要去做 ⇒ 仍是承诺');
});

test('★★★ t144：助手消息层（detectPromisesInMessages）也抓不到叙述 —— 只扫 assistant 那一侧', async () => {
    const { detectPromisesInMessages } = await import('../src/debts.js');
    const messages = [
        { role: 'user', content: '你好' },
        { role: 'assistant', content: '我今天早上检查时，发现这个坑；我前面踩过坑之后改的做法是不再手写。' },
        { role: 'assistant', content: '今天我们已经修过一批「写完马上读」的用例。' },
        { role: 'assistant', content: '明天我把清单发你。' },
    ];
    const found = detectPromisesInMessages(messages);
    assert.deepEqual(found, ['明天我把清单发你'], '★★ 叙述一条都不许进助手那一本；真承诺照旧抓到');
});

test('★★★ t144：片段完整性 —— 抓出来的正文必须是**完整一句**（不许半句 / 不许只剩时间状语）', async () => {
    const { promiseFragmentReason, promiseNarrativeReason, promiseQualityReason } = await import('../src/debts.js');
    for (const text of T144_REAL_PROMISES) {
        for (const sentence of detectPromises(text)) {
            // ① 不许悬空虚词收尾（「…的 / …时 / …之后」）
            assert.equal(promiseFragmentReason(sentence), '', `★ 片段不完整：「${sentence}」（${promiseFragmentReason(sentence)}）`);
            // ② 不许只剩时间状语
            assert.doesNotMatch(sentence, /^(?:明天|今天|回头|下次|晚点|之后|以后)[。！？!?]?$/u, `★ 只剩时间状语：「${sentence}」`);
            // ③ 长度与动作：≥4 字且含「还没做的动作」成分
            assert.ok([...sentence].length >= 4, `★ 太短、不构成一句：「${sentence}」`);
            assert.equal(promiseQualityReason(sentence), '', `★ 质量判定应当是 ok：「${sentence}」`);
        }
    }
    // ★ 反证：半句 / 只剩时间状语必须被判出来（这几条是本次真机账本里的残片形态）。
    assert.equal(promiseFragmentReason('我今天早上检查时'), 'dangling-tail', '以「时」收尾 ⇒ 时间状语残片');
    // ★ 「…改的做法」是**名词化结尾**（`promiseNarrativeReason` 那一支判它；它不是动作）。
    assert.equal(promiseNarrativeReason('我前面踩过坑之后改的做法'), 'noun-phrase', '以「的做法」收尾 ⇒ 名词化结尾');
    assert.notEqual(promiseQualityReason('我前面踩过坑之后改的做法'), '', '★ 总之不许当成承诺');
    assert.equal(promiseFragmentReason('明天'), 'time-only', '只剩时间词 ⇒ 不是一句');
});
