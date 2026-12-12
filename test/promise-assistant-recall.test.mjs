/**
 * ★★★ t234：**助手侧承诺召回补洞**（review t232 的 F1 / F2 / F3 / F5，外加 F4 英文最小覆盖）。
 *
 * ── 这份文件在钉什么 ────────────────────────────────────────────────────────
 * t230 把助手侧的**精度**做上去了（31 条真实误抓 → 1 条），代价是几类**真承诺**被连带漏掉。
 * review t232 逐条复现并给了行号，这里按它点名的四类各钉 ≥2 个例子：
 *
 *   · F1 时间词：`明天之前 / 下班之前 / 今晚之前` —— 「之前」被当成过去标记 ⇒ 真承诺丢掉。
 *   · F2 动作词：`修 / 查 / 处理 / 删 / 加` 不在词表里 ⇒「回头我把这块修掉」全丢。
 *   · F3 条件从句：`等…了，我再…` 的「了」被当完成体 ⇒ 叙述闸判死。
 *   · F5 回声豁免：`之后你只要点一下，我明天把清单发你` 被整句当「引述用户」误杀。
 *   · F4 英文：只覆盖 `I'll + later`，补 `tomorrow / next week` 最小覆盖。
 *
 * ★ 方向没变：这些补洞**只放宽被点名的这几类**，精度闸的其它判据（过去 / 汇报 / 引述 /
 *   第一人称）一个字没动 —— 所以最后一条用例重新数一遍 31 条真实误抓，必须仍 ≤2。
 *
 * ★ 口径只作用于**助手说的话**：F3 的豁免故意没做进 `promiseNarrativeReason`（用户侧也在用，
 *   用户侧读数是冻结的），这里用「同一个句子、两个入口、结论不同」把这件事钉住。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
    PROMISE_BOOK_ASSISTANT,
    assistantPromiseNarrativeReason,
    assistantPromisePrecisionReason,
    detectAssistantPromises,
    judgePromiseCapture,
    promiseEchoesOnlyUserRequest,
    promiseNarrativeReason,
} from '../src/debts.js';

/** 31 条真实误抓夹具（t230 冻结；本文件只读，用来复核精度不回退）。 */
const REAL_MISFIRES = JSON.parse(
    fs.readFileSync(new URL('./fixtures/t230-real-misfires.json', import.meta.url), 'utf8'),
).items;

/** t230 允许仍被抓住的那一条（理由见 promise-assistant-precision.test.mjs 的 ALLOWED_MISFIRES）。 */
const ALLOWED_MISFIRES = new Set(['等 t183 落地我会自己复跑确认']);

/** 助手侧「抓句」入口。 */
const caughtBy = (text) => detectAssistantPromises(text);

/** 助手侧「判一句」入口（生产捕获入口的兜底）。 */
const assistantJudged = (text) => judgePromiseCapture(text, { book: PROMISE_BOOK_ASSISTANT }).passed;

// ══ F1 时间词：`明天之前 / 下班之前 / 今晚之前` 是将来，不是过去 ═════════════════

test('★★★ t234 F1：「明天之前 / 下班之前 / 今晚之前」判为将来（截止点在将来，不是过去）', () => {
    const cases = [
        '明天之前我把清单发你',
        '下班之前我把日志发你',
        '今晚之前我把结果贴出来',
    ];
    for (const text of cases) {
        assert.equal(
            assistantPromisePrecisionReason(text),
            '',
            `★★ F1：「${text}」的「之前」是将来截止点，不该被判成过去 / 无将来词`,
        );
        assert.deepEqual(caughtBy(text), [text], `★★ F1：真承诺必须抓到：「${text}」`);
        assert.equal(assistantJudged(text), true, `★★ F1：judge 也要判是承诺：「${text}」`);
    }
});

test('★★ t234 F1：豁免是**窄的** —— 不带将来时点的「之前」照样是过去', () => {
    // 有将来时间词（明天）但「之前」前面不是将来时点 ⇒ 仍是过去叙述，不许被 F1 的豁免放进来。
    const text = '之前说过的那条我明天再确认';
    assert.equal(
        assistantPromisePrecisionReason(text),
        'past-or-report',
        '★ 「之前说过…」是过去，F1 只豁免「<将来时点>之前」',
    );
    assert.deepEqual(caughtBy(text), [], '★ 过去叙述不许被抓成承诺');
});

// ══ F2 动作词：修 / 查 / 处理 / 删 / 加 ═════════════════════════════════════

test('★★★ t234 F2：「回头我把这块修掉」「明天我查一下日志」等常见动作能抓到', () => {
    const cases = [
        '回头我把这块修掉',
        '明天我查一下日志',
        '后天我把这段处理掉',
        '待会儿我删掉那行调试输出',
    ];
    for (const text of cases) {
        assert.equal(
            assistantPromisePrecisionReason(text),
            '',
            `★★ F2：动作词（修 / 查 / 处理 / 删）缺失会丢掉真承诺：「${text}」`,
        );
        assert.deepEqual(caughtBy(text), [text], `★★ F2：真承诺必须抓到：「${text}」`);
        assert.equal(assistantJudged(text), true, `★★ F2：judge 也要判是承诺：「${text}」`);
    }
});

test('★★ t234 F2：动作词补齐**不放宽**「没有将来时间词」的汇报', () => {
    assert.equal(
        assistantPromisePrecisionReason('我把文件路径发你'),
        'no-future-cue',
        '★ 补动作词不等于补时间词：这条汇报仍被挡在精度闸外',
    );
});

// ══ F3 条件从句：`等…了，我再…` 不是完成体 ═════════════════════════════════

test('★★★ t234 F3：「等…了，我再…」不被叙述闸判死（助手侧）', () => {
    const cases = [
        '等测试跑通了，我再合并。',
        '等评审意见回来了，我就改这一版。',
        '等这版上线了，我再把文档收尾。',
    ];
    for (const text of cases) {
        assert.equal(
            assistantPromiseNarrativeReason(text),
            '',
            `★★ F3：「${text}」里的「了」是条件 / 顺序，不是完成体`,
        );
        const caught = caughtBy(text);
        assert.equal(caught.length, 1, `★★ F3：真承诺必须抓到：「${text}」`);
        assert.ok(text.includes(caught[0]), '★ 抓到的原话必须能在原句里找到');
        assert.equal(assistantJudged(text), true, `★★ F3：judge 也要判是承诺：「${text}」`);
    }
});

test('★★ t234 F3：豁免**只给助手侧** —— 用户侧叙述判定一个字没动（读数冻结）', () => {
    const text = '等测试跑通了，我再合并。';
    assert.equal(
        promiseNarrativeReason(text),
        'completed-verb',
        '★★ 用户侧仍走老口径（promiseNarrativeReason 没改）；改它会让 13 / 7 的冻结读数漂',
    );
    assert.equal(
        assistantPromiseNarrativeReason(text),
        '',
        '★★ 助手侧走新豁免（条件从句的「了」不算完成体）',
    );
});

// ══ F5 回声豁免：引述用户 + 我自己的承诺 ═══════════════════════════════════

test('★★★ t234 F5：「之后你只要点一下，我明天把清单发你」能抓到', () => {
    const cases = [
        '之后你只要点一下，我明天把清单发你。',
        '之后你只要说一句，我明天就把结果贴给你。',
    ];
    for (const text of cases) {
        assert.equal(
            promiseEchoesOnlyUserRequest(text),
            false,
            `★★ F5：后半句是我的承诺，不是纯引述：「${text}」`,
        );
        assert.equal(
            assistantPromisePrecisionReason(text),
            '',
            `★★ F5：精度闸不许整句判成 echo：「${text}」`,
        );
        assert.equal(caughtBy(text).length, 1, `★★ F5：真承诺必须抓到：「${text}」`);
        assert.equal(assistantJudged(text), true, `★★ F5：judge 也要判是承诺：「${text}」`);
    }
});

test('★★ t234 F5：**纯引述**用户要求仍然不算承诺（既有断言不变）', () => {
    for (const text of ['之后你只要说一句，我就补上', '之后你要把日志贴出来']) {
        assert.equal(promiseEchoesOnlyUserRequest(text), true, `★ 纯引述：「${text}」`);
        assert.equal(
            assistantPromisePrecisionReason(text),
            'echo-user-request',
            `★ 纯引述仍判 echo：「${text}」`,
        );
        assert.deepEqual(caughtBy(text), [], `★ 纯引述不许入账：「${text}」`);
    }
});

// ══ F4 英文最小覆盖：tomorrow / next week ══════════════════════════════════

test('★★ t234 F4：英文 `tomorrow / next week` 最小覆盖（不再只认 I\'ll + later）', () => {
    const cases = [
        'Tomorrow I check the logs',
        'Next week I will send the summary',
    ];
    for (const text of cases) {
        assert.equal(
            assistantPromisePrecisionReason(text),
            '',
            `★★ F4：英文将来时间词缺失会丢掉真承诺：「${text}」`,
        );
        assert.equal(caughtBy(text).length, 1, `★★ F4：英文真承诺必须抓到：「${text}」`);
    }
    // 英文过去标记照旧生效（补时间词不等于放宽过去判定）。
    assert.equal(
        assistantPromisePrecisionReason('Tomorrow the build already passed'),
        'past-or-report',
        '★ 英文 already 仍是过去标记',
    );
});

// ══ 精度不回退：31 条真实误抓仍 ≤2 ═════════════════════════════════════════

test('★★★ t234：召回补洞之后，31 条真实误抓仍 ≤2（精度不回退）', () => {
    const stillCaught = REAL_MISFIRES
        .filter((item) => caughtBy(item.text).length > 0)
        .map((item) => item.text);
    const unexpected = stillCaught.filter((text) => !ALLOWED_MISFIRES.has(text));
    assert.deepEqual(
        unexpected,
        [],
        `★★ 召回补洞放进了新的误抓（精度回退）：${JSON.stringify(unexpected)}`,
    );
    assert.ok(
        stillCaught.length <= 2,
        `★★ 允许的例外最多 2 条，实际 ${stillCaught.length} 条：${JSON.stringify(stillCaught)}`,
    );
});
