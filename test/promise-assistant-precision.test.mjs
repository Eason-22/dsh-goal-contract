/**
 * ★★★ t230：**助手侧承诺精度闸** —— 真实误抓语料 + 真承诺语料。
 *
 * ── 这份文件在钉什么 ────────────────────────────────────────────────────────
 * 背景（用户拍板）：「31 条真实误抓样本里当前规则仍会抓 13 条；我自己写的 10 条真承诺
 * 只抓到 3 条。按『加强捕获精度』修，且必须用真实样本当回归门槛。」
 *
 * ★ 负样本（31 条）**不是手写的**，是从真机账本取的：
 *   `~/.dsh/storages/dsh-goal-contract/ledger/session-080c1904-44c0-4dff-8eab-ac613383f507.jsonl`
 *   选取口径：账本里**至少有一条 open 记录**的欠账 —— `type ∈ {promise, owed, loose-end}`
 *   的 `debt.content`（排除 brief / archive-blocked / complete-blocked 这些系统记录）。
 *   ★ 口径如实写清楚（review t232 的 F8）：导出的 31 条里**有 3 条后来被 settle 置为 done**
 *     （现 28 open + 3 done）—— 所以这里的 31 是**夹具条数**，不是「31 条全都 open」的声明；
 *     它们的共同点是**导出那一刻确实是账本欠账**（助手汇报进度的话被记成了欠账）。
 *   ★ 冻结在 `test/fixtures/t230-real-misfires.json`（原话一字未改，含 id / type / source）；
 *     它全是**助手汇报进度 / 报告本身**：没有「将来时间 + 动作」就不该再被记成承诺。
 *   ★ 为什么不内联在本文件里：真实样本 d14 的正文里提到了两个「只有测试才会传」的开关名，
 *     而 `test/no-test-only-switches.test.mjs` 会扫描 `test/*.mjs` 的活代码；
 *     把语料放进 JSON 夹具 = 它是**数据**，不会被误当成测试代码里的开关用法。
 *
 * ★ 正样本（10 条）来自本次修复前已验证的原型（用户口径）：
 *   「误抓 31→5、真承诺 10→9」里的那 10 条。
 *
 * ★ 允许的例外（≤2 条，逐条写明理由）：
 *   · `等 t183 落地我会自己复跑确认` —— 这句**确实是**「将来时间（等…我会）+ 动作（复跑）」，
 *     读起来是一条真承诺；它被记成误抓是因为当时的账本还没结清。保留它是**故意的**
 *     （宁可多一条真承诺，也不为了凑 0 去误杀「等…我会…」这一类）。
 *
 * ★ 只影响**助手说的话**：用户侧判定走的是另一条路（`judgePromiseCapture` book='user'
 *    与 `passesPromiseGates` 默认口径），本文件用冻结读数钉住它**一点没变**。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
    PROMISE_BOOK_ASSISTANT,
    PROMISE_BOOK_USER,
    PROMISE_MAX_ITEMS,
    assistantPromisePrecisionReason,
    detectAssistantPromises,
    detectPromises,
    detectPromisesInMessages,
    judgePromiseCapture,
    passesPromiseGates,
} from '../src/debts.js';

/** ★ 31 条真实误抓样本（真机账本原话；来源与选取口径见文件头 + 夹具里的 provenance）。 */
const FIXTURE = JSON.parse(
    fs.readFileSync(new URL('./fixtures/t230-real-misfires.json', import.meta.url), 'utf8'),
);
const REAL_MISFIRES = FIXTURE.items;

/** ★ 允许仍被助手侧判成承诺的真实账本句子（≤2 条，逐条写明理由）。 */
const ALLOWED_MISFIRES = new Map([
    ['等 t183 落地我会自己复跑确认', '确实是「等…我会 + 复跑」的真承诺句式（时间 + 动作齐全），保留是故意的；当时只是账还没结'],
]);

/** ★ 10 条真承诺（本次修复前的原型语料，用户口径：至少抓到 9 条）。 */
const REAL_PROMISES = [
    '我稍后把合并结果发你',
    '明天我再跑一轮压力测试',
    '接下来我会补三条用例',
    '等你回来我把清单贴出来',
    '我会在收尾前把草稿清掉',
    '等我改完把读数发你',
    '回头我把面板截图给你',
    '待会儿我把日志抓出来',
    '下周我把这块补上',
    '等他回话我就合并',
];

/** 助手侧判一句（走真实入口：精度闸 + 六道闸）。 */
const assistantJudged = (text) => judgePromiseCapture(text, { book: PROMISE_BOOK_ASSISTANT }).passed;

// ══ 语料完整性 ═════════════════════════════════════════════════════════════

test('★★★ t230：负样本语料完整性 —— 31 条、id 唯一、都取自账本（至少有一条 open 记录）', () => {
    assert.equal(FIXTURE.count, 31, '★ 夹具声明的条数必须是 31');
    assert.equal(REAL_MISFIRES.length, 31,
        '★ 真实误抓样本必须是 31 条（账本里至少有一条 open 记录的真实欠账；其中 3 条后来已 done）');
    assert.match(FIXTURE.source, /ledger\/session-080c1904-44c0-4dff-8eab-ac613383f507\.jsonl$/u,
        '★ 夹具必须写明取自哪份真机账本');
    const ids = new Set();
    for (const item of REAL_MISFIRES) {
        assert.equal(typeof item.text, 'string', '★ 每条都要有正文');
        assert.notEqual(item.text.trim(), '', '★ 正文不许为空');
        assert.match(item.id, /^d\d+-/u, `★ id 要保留成账本里的形状：${item.id}`);
        assert.ok(!ids.has(item.id), `★ id 不许重复：${item.id}`);
        ids.add(item.id);
    }
    assert.ok(REAL_PROMISES.length === 10, '★ 真承诺样本必须是 10 条');
});

// ══ ① 31 条真实误抓：一条都不许再抓（≤2 条例外且写理由）═══════════════════

test('★★★ t230：31 条真实误抓 —— 助手侧不再抓成承诺（允许 ≤2 条例外，逐条写理由）', () => {
    const stillCaught = [];
    for (const item of REAL_MISFIRES) {
        if (detectAssistantPromises(item.text).length > 0) stillCaught.push(item.text);
    }
    const unexpected = stillCaught.filter((text) => !ALLOWED_MISFIRES.has(text));
    assert.deepEqual(
        unexpected,
        [],
        `★★ 这些真实误抓又被抓成承诺了（要么修好，要么在 ALLOWED_MISFIRES 里写明理由）：${JSON.stringify(unexpected)}`,
    );
    assert.ok(
        stillCaught.length <= 2,
        `★★ 允许的例外最多 2 条，实际 ${stillCaught.length} 条：${JSON.stringify(stillCaught)}`,
    );
    for (const item of REAL_MISFIRES) {
        if (!ALLOWED_MISFIRES.has(item.text)) {
            assert.deepEqual(
                detectAssistantPromises(item.text),
                [],
                `★★「${item.id}」是助手汇报进度的话，不该被记成承诺`,
            );
        }
    }
});

// ══ ② 10 条真承诺：至少抓到 9 条 ═══════════════════════════════════════════

test('★★★ t230：10 条真承诺 —— 助手侧至少抓到 9 条（漏抓必须能点名）', () => {
    const caught = REAL_PROMISES.filter((text) => detectAssistantPromises(text).length > 0);
    const missed = REAL_PROMISES.filter((text) => !caught.includes(text));
    assert.ok(
        caught.length >= 9,
        `★★ 10 条真承诺至少抓 9 条，实际 ${caught.length} 条；漏抓：${JSON.stringify(missed)}`,
    );
    // 原话必须原样保留（不许改写 / 不许截断成半句）。
    for (const text of caught) {
        assert.ok(
            detectAssistantPromises(text).some((sentence) => text.includes(sentence)),
            `★ 抓到的原话必须能在原句里找到：「${text}」`,
        );
    }
});

// ══ ③ 另外两个真实入口读同一份口径 ═════════════════════════════════════════

test('★★ t230：detectPromisesInMessages（只扫 assistant）读数与精度检测器一致', () => {
    const caughtNeg = REAL_MISFIRES.filter(
        (item) => detectPromisesInMessages([{ role: 'assistant', content: item.text }]).length > 0,
    );
    assert.equal(
        caughtNeg.filter((item) => !ALLOWED_MISFIRES.has(item.text)).length,
        0,
        `★★ 助手消息层也不许再抓这些汇报：${JSON.stringify(caughtNeg.map((one) => one.text))}`,
    );
    const caughtReal = REAL_PROMISES.filter(
        (text) => detectPromisesInMessages([{ role: 'assistant', content: text }]).length > 0,
    );
    assert.ok(caughtReal.length >= 9, `★★ 助手消息层至少抓到 9 条，实际 ${caughtReal.length}`);
});

test('★★ t230：judgePromiseCapture(book=assistant) 读数与检测器一致（生产捕获入口的兜底）', () => {
    const caughtNeg = REAL_MISFIRES.filter((item) => assistantJudged(item.text));
    assert.equal(
        caughtNeg.filter((item) => !ALLOWED_MISFIRES.has(item.text)).length,
        0,
        `★★ judge 也不许再判这些汇报是承诺：${JSON.stringify(caughtNeg.map((one) => one.text))}`,
    );
    const caughtReal = REAL_PROMISES.filter((text) => assistantJudged(text));
    assert.ok(caughtReal.length >= 9, `★★ judge 至少判是 9 条，实际 ${caughtReal.length}`);
});

// ══ ④ 用户侧行为零变化（冻结读数）══════════════════════════════════════════

test('★★★ t230：用户侧判定**零变化** —— 冻结读数 31→13、10→7，且与旧默认口径逐句一致', () => {
    // ★ 冻结读数是在**改之前**测出来的（与任务背景里的「仍会抓 13 条」对得上）。
    const userCaughtNeg = REAL_MISFIRES.filter(
        (item) => judgePromiseCapture(item.text, { book: PROMISE_BOOK_USER }).passed,
    );
    assert.equal(userCaughtNeg.length, 13, '★★ 用户侧对 31 条的读数必须还是 13（一个字都不许变）');
    const userCaughtReal = REAL_PROMISES.filter(
        (text) => judgePromiseCapture(text, { book: PROMISE_BOOK_USER }).passed,
    );
    assert.equal(userCaughtReal.length, 7, '★★ 用户侧对 10 条真承诺的读数必须还是 7（一个字都不许变）');

    // ★ 结构级证明：用户 book 的判定 == 不带 book 的默认口径（默认就是用户侧）。
    for (const item of REAL_MISFIRES) {
        assert.equal(
            judgePromiseCapture(item.text, { book: PROMISE_BOOK_USER }).passed,
            passesPromiseGates(item.text).passed,
            `★★ 用户侧判定不许被助手侧精度闸影响：「${item.id}」`,
        );
    }
    for (const text of REAL_PROMISES) {
        assert.equal(
            judgePromiseCapture(text, { book: PROMISE_BOOK_USER }).passed,
            passesPromiseGates(text).passed,
            `★★ 用户侧判定不许被助手侧精度闸影响：「${text}」`,
        );
    }
});

test('★★ t230：用户侧「抓句」口径也没变 —— detectPromises 对 31 条仍是 13 条', () => {
    const hits = REAL_MISFIRES.filter((item) => detectPromises(item.text).length > 0);
    assert.equal(hits.length, 13, '★★ detectPromises 是用户侧老口径，读数必须不变');
});

// ══ ⑤ 精度闸的每一类判否都要能单独生效（改坏必红）══════════════════════════

test('★★★ t230：精度闸的每条判据都单独生效（少一条就放进来一批噪音）', () => {
    // 缺将来时间词：「我把文件路径发你」
    assert.equal(assistantPromisePrecisionReason('我把文件路径发你'), 'no-future-cue');
    // 缺动作词：「我明天先待着」
    assert.equal(assistantPromisePrecisionReason('我明天先待着'), 'no-action');
    // 过去时 / 已完成：「我明天已经改完了」
    assert.equal(assistantPromisePrecisionReason('我明天已经改完了'), 'past-or-report');
    // 引述用户要求：「之后你只要说一句，我就补上」
    assert.equal(assistantPromisePrecisionReason('之后你只要说一句，我就补上'), 'echo-user-request');
    // 汇报句式：「明天验证的正确规则：先跑全量」
    assert.equal(assistantPromisePrecisionReason('明天验证的正确规则：先跑全量'), 'report');
    // 没有承诺人：「之后必须验证这一步」
    assert.equal(assistantPromisePrecisionReason('之后必须验证这一步'), 'no-first-person');
    // 真承诺照旧通过（闸只收紧，不放宽）。
    assert.equal(assistantPromisePrecisionReason('我稍后把合并结果发你'), '');
    assert.equal(assistantPromisePrecisionReason("I'll look at that edge case later"), '');
});

test('★★ t230：闸只作用于助手侧 —— 同一句「没时间词」用户说仍然是承诺', () => {
    const NO_TIME = '我把文件路径发你';
    const user = judgePromiseCapture(NO_TIME, { book: PROMISE_BOOK_USER });
    const assistant = judgePromiseCapture(NO_TIME, { book: PROMISE_BOOK_ASSISTANT });
    assert.equal(user.passed, true, '★★ 用户侧照旧入账（零变化）');
    assert.equal(assistant.passed, false, '★★ 助手侧被精度闸拦下');
    assert.equal(assistant.gate, 'A1', '★ 助手侧的拒绝原因挂在 A1 上（可诊断）');
});

test('★★ t230：英文承诺照旧认（不按语言过滤）', () => {
    assert.deepEqual(
        detectPromisesInMessages([{ role: 'assistant', content: "I'll look at that edge case later" }]),
        ["I'll look at that edge case later"],
        '★ 英文助手承诺仍要抓到（task-137 的既有保证）',
    );
    assert.equal(
        assistantPromisePrecisionReason("I'll look at that edge case later"),
        '',
        '★ 英文走同一套精度口径',
    );
});

test('★ t230：一次最多抓 3 条（沿用 PROMISE_MAX_ITEMS，助手侧也不例外）', () => {
    const text = [
        '明天我把这份清单发你。',
        '回头我把面板截图给你。',
        '待会儿我把日志抓出来。',
        '下周我把这块补上。',
    ].join('');
    assert.equal(detectAssistantPromises(text).length, PROMISE_MAX_ITEMS, '★ 上限必须是 3');
});
