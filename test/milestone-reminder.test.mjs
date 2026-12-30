/**
 * 里程碑提醒（milestone-reminder）—— 纯逻辑模块测试（2026-12-29 改造后口径）。
 *
 * 覆盖：
 *   · 旧导出兼容回归：完成句词表 / 问句 / 否定 / 计划 / 将来排除、旧 24 步 / 4 turn 冷却真值表、
 *     旧固定 179 字文案逐字（仅导出兼容，不再驱动运行层）、未过提醒文案逐字；
 *   · 旧按条共有实词匹配机制（函数 / 泛词表 / 内容词辅助）已彻底删除；
 *   · 新常量：陈旧兜底 24 步且 3 轮、收尾确认首次即时 / 之后 24 步且 3 轮、状态 v4；
 *   · collectPendingMilestoneItems / countMilestoneReminderItems / 陈旧与收尾资格；
 *   · milestoneStaleDue：首次/清单变化后 24 步且 3 轮、距上次注入/关闭尝试同样 24 步且 3 轮；
 *   · milestoneClosureReminderDue：24 步且 3 轮、关闭尝试取较晚者；
 *   · buildMilestoneStaleReminder：抬头、说明、未勾清单、≤5 条、超过提示、ready 标记仅 ready、≤800 码点；
 *   · 目标收尾确认提醒文案逐字（五行，含 goal_milestone(action:"add") / goal_ask / 不要自行完成）；
 *   · planMilestoneReminderStep：陈旧计时与动作；收尾首次即时、后续 24+3、新增未完成项暂停并重新触发、
 *     目标真正完成即停、complete-requested 仍提醒；不 eligible 清状态；不改入参；JSON-safe；
 *   · commitMilestoneReminderAction：injected / suppressed / false 三态；收尾事件状态；纯函数；
 *   · normalizeMilestoneReminderState：v4 字段、旧 v1/v2/v3 → v4、丢弃 readyPending/readyNotified/lastProgress*、
 *     坏形状、原型键、幂等、JSON 可序列化；
 *   · 纯模块不 import fs / 网络 / 子进程。
 *
 * 注意：本文件只用字符串拼接写旧设计名字，避免自己命中「旧符号全仓 0 残留」扫描。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    MILESTONE_CLOSURE_MIN_STEPS,
    MILESTONE_CLOSURE_MIN_TURNS,
    MILESTONE_CLOSURE_REMINDER_HEADLINE,
    MILESTONE_CLOSURE_REMINDER_TEXT,
    MILESTONE_COMPLETION_EN_MARKERS,
    MILESTONE_COMPLETION_MARKERS,
    MILESTONE_FAILED_REMINDER_HEADLINE,
    MILESTONE_FAILED_REMINDER_TEXT,
    MILESTONE_REMINDER_CLASS,
    MILESTONE_REMINDER_HEADLINE,
    MILESTONE_REMINDER_MIN_STEPS,
    MILESTONE_REMINDER_MIN_TURNS,
    MILESTONE_REMINDER_STATE_FILE,
    MILESTONE_REMINDER_STATE_VERSION,
    MILESTONE_REMINDER_TEXT,
    MILESTONE_SENTENCE_EXCLUDE_EN_WORDS,
    MILESTONE_SENTENCE_EXCLUDE_WORDS,
    MILESTONE_STALE_MIN_STEPS,
    MILESTONE_STALE_MIN_TURNS,
    MILESTONE_STALE_REMINDER_HEADLINE,
    MILESTONE_STALE_REMINDER_MAX_CODEPOINTS,
    MILESTONE_STALE_REMINDER_MAX_ITEMS,
    buildMilestoneStaleReminder,
    collectPendingMilestoneItems,
    commitMilestoneReminderAction,
    countMilestoneReminderItems,
    extractCompletionSentences,
    isClosureReminderEligible,
    isMilestoneReminderEligible,
    milestoneClosureReminderDue,
    milestoneReminderCoolingDown,
    milestoneReminderText,
    milestoneStaleDue,
    normalizeMilestoneReminderState,
    planMilestoneReminderStep,
} from '../src/milestone-reminder.js';
import * as milestoneReminderModule from '../src/milestone-reminder.js';
import { stripCueStopWords } from '../src/rules.js';


const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(MODULE_DIR, '..');
const COPY_B = '【里程碑更新提醒】检测到可能有工作事项已经完成了。请你自己判断：如果确实有里程碑已经完成，就及时用 goal_milestone(action:"list") 查看未勾项，再用 goal_milestone（action:"accept"，milestoneId、证据按实际填）提交验收，坚决不要把里程碑都留到最后再一次性勾选——那样用户完全看不清你的进度。';
const FAILED_COPY = '【里程碑未过提醒】你刚才的验收没有通过（被拒或未评审），那些里程碑还不算完成。请用 goal_milestone(action:"list") 看未勾项：能补证的继续补证；做不了或需要用户拍板的，就如实告诉用户还差什么，不要把没过的说成已完成。';
// 旧硬断言 / 旧拼接 / 旧设计名字只用拼出来的字符串检查，测试文件本身不留旧名字面量。
const OLD_HARD_ASSERTION = '你刚才说的事' + '已完成';
const OLD_ID_LABEL = 'milestoneId' + '="';

const CANONICAL = {
    objective: '按新方案改造目标契约',
    allow: ['src/**'],
    deny: [],
    milestones: [
        {
            id: 'm1',
            title: '里程碑更新提醒接入统一注入出口',
            trigger: '',
            acceptance: [
                { id: 'a1', claim: '里程碑更新提醒', checks: [], judge: 'model', rubric: [], done: false, doneAt: 0, evidence: '', attempts: 0, waived: false },
                { id: 'a2', claim: '已豁免的条目', checks: [], judge: 'model', rubric: [], done: false, doneAt: 0, evidence: '', attempts: 0, waived: true },
            ],
        },
        {
            id: 'm2',
            title: '面板收成两列',
            trigger: '',
            acceptance: [],
        },
        {
            id: 'm3',
            title: '修复 dist/client.js 构建产物不同步',
            trigger: '',
            acceptance: [
                { id: 'c1', claim: 'dist/client.js 的构建产物不同步问题已修复', checks: [], judge: 'model', rubric: [], done: false, doneAt: 0, evidence: '', attempts: 0, waived: false },
            ],
        },
    ],
};

const DECLARE = {
    kind: 'declare',
    revision: 1,
    at: 1000,
    from: null,
    to: CANONICAL,
    reason: '首次声明',
    by: 'model',
};

const acceptAcceptance = (milestoneTitle, acceptanceId, claim, checked = true, at = 2000) => ({
    kind: 'accept',
    revision: 1,
    at,
    from: CANONICAL,
    to: CANONICAL,
    reason: '验收测试记录',
    by: 'model',
    accept: {
        index: 0,
        text: milestoneTitle,
        acceptance: acceptanceId,
        acceptanceText: claim,
        milestone: acceptanceId,
        milestoneText: claim,
        checked,
        evidence: 'Evidence: 测试证据',
        exitCode: 0,
    },
});

// ── 常量 ─────────────────────────────────────────────────────────────────────

// ── 常量 ─────────────────────────────────────────────────────────────────────

test('常量：类名 / 新节奏阈值 / 状态 v4 / 抬头与三份文案逐字', () => {
    assert.equal(MILESTONE_REMINDER_CLASS, 'milestone-reminder');
    assert.equal(MILESTONE_REMINDER_MIN_STEPS, 24, '★ 旧 24 步常量仅兼容保留');
    assert.equal(MILESTONE_REMINDER_MIN_TURNS, 4, '★ 旧 4 turn 常量仅兼容保留（旧纯函数，不驱动运行层）');
    assert.equal(MILESTONE_REMINDER_STATE_FILE, 'milestone-reminder.json');
    assert.equal(MILESTONE_REMINDER_STATE_VERSION, 4, '★ 状态版本升到 4（旧 v1/v2/v3 可读）');
    assert.equal(MILESTONE_STALE_MIN_STEPS, 24);
    assert.equal(MILESTONE_STALE_MIN_TURNS, 3);
    assert.equal(MILESTONE_CLOSURE_MIN_STEPS, 24);
    assert.equal(MILESTONE_CLOSURE_MIN_TURNS, 3);
    assert.equal(MILESTONE_STALE_REMINDER_HEADLINE, '【里程碑更新提醒·兜底】');
    assert.equal(MILESTONE_REMINDER_HEADLINE, '【里程碑更新提醒】');
    assert.equal(MILESTONE_FAILED_REMINDER_HEADLINE, '【里程碑未过提醒】');
    assert.equal(MILESTONE_CLOSURE_REMINDER_HEADLINE, '【目标收尾确认提醒】');
    assert.equal(MILESTONE_STALE_REMINDER_MAX_ITEMS, 5);
    assert.equal(MILESTONE_STALE_REMINDER_MAX_CODEPOINTS, 800);
    assert.equal(Array.from(COPY_B).length, 179, '★ 旧文案保持 179 码点不变');
    assert.equal(MILESTONE_REMINDER_TEXT, COPY_B, '★ 旧里程碑更新文案仅兼容保留');
    assert.equal(MILESTONE_FAILED_REMINDER_TEXT, FAILED_COPY, '★ 未过提醒文案逐字');
    assert.equal(MILESTONE_REMINDER_TEXT.includes(OLD_HARD_ASSERTION), false, '★ 不再出现旧硬断言');
    assert.equal(MILESTONE_REMINDER_TEXT.includes(OLD_ID_LABEL), false, '★ 不拼 milestoneId');
    assert.equal(MILESTONE_FAILED_REMINDER_TEXT.includes(OLD_HARD_ASSERTION), false);
    assert.ok(MILESTONE_COMPLETION_MARKERS.includes('已完成'));
    assert.ok(MILESTONE_COMPLETION_MARKERS.includes('上线成功'));
    assert.ok(MILESTONE_SENTENCE_EXCLUDE_WORDS.includes('还没'));
    assert.ok(MILESTONE_SENTENCE_EXCLUDE_EN_WORDS.includes('not'));
    assert.ok(MILESTONE_COMPLETION_EN_MARKERS.includes('done'));
});

test('目标收尾确认提醒文案：逐字五行（用户确认版），不自行完成、引导 add 与 goal_ask', () => {
    const expected = [
        '【目标收尾确认提醒】所有里程碑都已勾选，但目标还没有标记为完成。',
        '请先向用户确认：这项工作是否已经全部完成？还有没有需要补充的内容，或需要新增的里程碑？',
        '如果有新增，请用 goal_milestone(action:"add") 把新增的里程碑加进去，再继续推进；',
        '如果用户确认已经完成，再按既有流程完成目标。需要用户拍板时，可以用 goal_ask 挂起问题。',
        '不要自行把目标标成完成。',
    ].join('\n');
    assert.equal(MILESTONE_CLOSURE_REMINDER_TEXT, expected);
    assert.equal(MILESTONE_CLOSURE_REMINDER_TEXT.split('\n').length, 5);
    assert.equal(MILESTONE_CLOSURE_REMINDER_TEXT.startsWith(MILESTONE_CLOSURE_REMINDER_HEADLINE), true);
});

test('旧设计清理：就绪提醒 / 进度行专用导出与状态字段已删除，旧按条匹配符号全仓 0 残留', () => {
    for (const name of [
        'buildMilestoneProgressLine',
        'milestoneProgressFingerprint',
        'milestoneNudgeCoolingDown',
        'MILESTONE_PROGRESS_LINE_HEADLINE',
        'MILESTONE_PROGRESS_LINE_MAX_CODEPOINTS',
        'MILESTONE_NUDGE_MIN_STEPS',
        'MILESTONE_READY_TRACK_LIMIT',
        'MILESTONE_READY_TRACK_KEY_MAX',
    ]) {
        assert.equal(Object.hasOwn(milestoneReminderModule, name), false, `★ 旧注入专用导出 ${name} 已删除`);
    }
    const moduleSource = fs.readFileSync(path.join(MODULE_DIR, '..', 'src', 'milestone-reminder.js'), 'utf8');
    const indexSource = fs.readFileSync(path.join(MODULE_DIR, '..', 'src', 'index.js'), 'utf8');
    const moduleCodeOnly = moduleSource.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/(^|[^:])\/\/.*$/gmu, '$1');
    // 注释里保留「丢弃旧字段」的迁移说明；活代码里不得再定义 / 读写旧状态字段。
    for (const field of ['readyPending', 'readyNotified', 'lastProgressFingerprint', 'lastProgressTurn', 'lastProgressAt']) {
        assert.equal(moduleCodeOnly.includes(field), false, `★ 旧状态字段 ${field} 在 milestone-reminder.js 活代码 0 命中`);
        assert.equal(indexSource.includes(field), false, `★ 旧状态字段 ${field} 在 index.js 0 命中`);
    }
    assert.equal(indexSource.includes('buildTaskReadinessNotice'), false, '★ index 不再引用就绪提醒正文构造器');
    assert.equal(indexSource.includes('readyPending'), false);
    assert.equal(indexSource.includes('readyNotified'), false);
    assert.equal(indexSource.includes('lastProgress'), false);
    assert.equal(indexSource.includes('目标进度行'), false);
    // 旧按条共有实词匹配名字（拼接避免本测试文件自己命中）。
    const removedNames = [
        'matchPending' + 'Milestones',
        'content' + 'CluesOf',
        'MILESTONE_' + 'GENERIC_CLUES',
    ];
    for (const name of removedNames) {
        assert.equal(Object.hasOwn(milestoneReminderModule, name), false, `★ 模块不再导出 ${name}`);
    }
    assert.equal(moduleSource.includes('candidates.sort'), false, '★ 匹配结果不再按分数排序');
});


test('extractCompletionSentences：明确完成句保留原文顺序与句末标点', () => {
    const text = '我先查了一下。已完成：里程碑更新提醒已经接入统一注入出口。接下来再做别的！';
    assert.deepEqual(extractCompletionSentences(text), ['已完成：里程碑更新提醒已经接入统一注入出口。']);
    // 多种句末标点与换行都能切。
    const multi = '面板收成两列，已完成。\n接口修好了！\n已合并；\n未知的一句话。';
    assert.deepEqual(extractCompletionSentences(multi), ['面板收成两列，已完成。', '接口修好了！', '已合并；']);
    assert.deepEqual(extractCompletionSentences(''), []);
    assert.deepEqual(extractCompletionSentences(null), []);
    assert.deepEqual(extractCompletionSentences(123), []);
});

test('extractCompletionSentences：各完成表达均能命中（不要求每个词单独成句，但词表内表达是子串命中）', () => {
    for (const marker of MILESTONE_COMPLETION_MARKERS) {
        const sentence = `这一项：${marker}`;
        assert.deepEqual(extractCompletionSentences(sentence), [sentence], `★ 完成表达「${marker}」应被认作明确完成句`);
    }
});

test('extractCompletionSentences：问句整句排除（？/?/吗/是否/为什么/怎么/如何…）', () => {
    const questions = [
        '已完成：面板收成两列？',
        '面板收成两列完成了吗？',
        '面板收成两列是不是已完成。',
        '是否已完成：面板收成两列。',
        '已完成的面板收成两列有没有验证通过。',
        '为什么已完成却还没勾选。',
        '怎么已完成。',
        '何时已完成。',
        '哪些已完成。',
        '哪一项已完成。',
        '能不能已完成。',
        '可不可以已完成。',
        '已完成：面板完成了吗?',
    ];
    for (const one of questions) {
        assert.deepEqual(extractCompletionSentences(one), [], `★ 问句不许作为完成证据：${one}`);
    }
});

test('extractCompletionSentences：否定 / 失败 / 待办 / 计划 / 将来整句排除', () => {
    const bad = [
        '还没有完成：面板收成两列。',
        '面板收成两列的验证未通过。',
        '这一步并未实现。',
        '修复失败了。',
        '测试报错了。',
        '这样不行。',
        '不算完成。',
        '无法完成。',
        '没有交付。',
        '仍需验证通过才算。',
        '接下来完成面板收成两列。',
        '下一步把接口已修复。',
        '计划测试通过。',
        '稍后已合并。',
        '即将上线成功。',
        '希望已完成。',
        '已经修好了接口，还要继续补面板收成两列。',
    ];
    for (const one of bad) {
        assert.deepEqual(extractCompletionSentences(one), [], `★ 否定/计划/待办语境整句排除：${one}`);
    }
});

test('extractCompletionSentences：中文「验收通过」命中，「未验收通过」「验收还没通过」不命中', () => {
    assert.deepEqual(extractCompletionSentences('验收通过：里程碑更新提醒接入统一注入出口。'), ['验收通过：里程碑更新提醒接入统一注入出口。']);
    assert.deepEqual(extractCompletionSentences('未验收通过：里程碑更新提醒接入统一注入出口。'), [], '★ 未验收通过不得被当成验收通过');
    assert.deepEqual(extractCompletionSentences('验收还没通过：里程碑更新提醒接入统一注入出口。'), []);
    assert.deepEqual(extractCompletionSentences('里程碑更新提醒的验收未通过。'), []);
});

test('extractCompletionSentences：英文完成句 / 验收通过自然表达命中（大小写不敏感、词边界）', () => {
    const positives = [
        'Done.',
        'DONE: export report updated.',
        'The export report is completed.',
        'We finished the export report.',
        'The export report was implemented.',
        'The export report is fixed.',
        'The export report is resolved.',
        'All tests pass.',
        'The tests passed.',
        'ALL TESTS PASSED.',
        'The export report is verified.',
        'The export report was merged.',
        'The export report has been released.',
        'The export report was shipped.',
        'The export report was deployed.',
        'The export report was delivered.',
        'The export report landed.',
        'Acceptance passed.',
        'Acceptance check passed.',
        'Acceptance checks passed.',
        'Acceptance criteria passed.',
        'Acceptance tests passed.',
        'Validation passed.',
        'The export report was validated.',
        'The acceptance criteria have been met.',
        'Validation succeeded for the export report.',
    ];
    for (const one of positives) {
        assert.deepEqual(extractCompletionSentences(one), [one], `★ 英文完成句应命中：${one}`);
    }
    // 英文词表内每一条都要能命中（按词边界、大小写不敏感）。
    for (const marker of MILESTONE_COMPLETION_EN_MARKERS) {
        const sentence = `The export report: ${marker}.`;
        assert.deepEqual(extractCompletionSentences(sentence), [sentence], `★ 英文完成表达「${marker}」应被认作明确完成句`);
        const upper = `The export report: ${marker.toUpperCase()}.`;
        assert.deepEqual(extractCompletionSentences(upper), [upper], `★ 英文大写「${marker.toUpperCase()}」也要命中`);
    }
});

test('extractCompletionSentences：英文否定 / 未完成 / 计划 / 问句 / 词边界子串不命中', () => {
    const negatives = [
        'The tests have not passed yet.',
        'The export report is not done.',
        'The export report is not fixed.',
        'The export report is not completed.',
        "The export report isn't finished.",
        "The export report hasn't been merged.",
        'The export report was never merged.',
        'The export report was not validated.',
        'The export report still has not landed.',
        'I will fix the export report next.',
        'We plan to release the export report once tests pass.',
        'The export report will be deployed tomorrow.',
        'The export report is going to be shipped.',
        'Maybe the export report is done.',
        'Hopefully all tests pass.',
        'If all tests pass, we are done.',
        'The export report is done but still needs work.',
        'We still need to fix the export report.',
        'The export report is still broken.',
        'The tests failed even though the report is done.',
        'The export report is pending review.',
        'TODO: finish the export report.',
        'The export report must be validated.',
        'The export report should be merged.',
        'The export report is still in progress.',
        'Not done yet.',
        // 词边界：unfinished / redone / undone 不能命中 finished / done。
        'The export report is unfinished.',
        'The export report is incomplete.',
        'The export report was redone.',
        'The export report is undone.',
        // 问句：句末问号或句首助动词 / 疑问词（即使缺问号）。
        'Has the export report been deployed?',
        'Is the export report done?',
        'All tests passed?',
        'Should I say it is done.',
        'Which tests passed.',
        'Did all tests pass.',
        'Would the export report be merged.',
    ];
    for (const one of negatives) {
        assert.deepEqual(extractCompletionSentences(one), [], `★ 英文反例不许命中：${one}`);
    }
});

test('英文切句：按英文句号切句，不误切 v1.2 / e.g. / Node.js / 缩写', () => {
    assert.deepEqual(extractCompletionSentences('First step. All tests passed. Next step.'), ['All tests passed.']);
    assert.deepEqual(extractCompletionSentences('Release v1.2 is done. Please review.'), ['Release v1.2 is done.']);
    assert.deepEqual(extractCompletionSentences('Version v1.2. All tests passed.'), ['All tests passed.']);
    assert.deepEqual(
        extractCompletionSentences('The Node.js export report is done. Then stop.'),
        ['The Node.js export report is done.'],
        '★ Node.js 的句点不切句',
    );
    assert.deepEqual(
        extractCompletionSentences('Done, e.g. All tests passed.'),
        ['Done, e.g. All tests passed.'],
        '★ e.g. 的句点不切句（整段保留为一句）',
    );
    assert.deepEqual(
        extractCompletionSentences('The docs were updated, i.e. Acceptance passed.'),
        ['The docs were updated, i.e. Acceptance passed.'],
        '★ i.e. 的句点不切句',
    );
    assert.deepEqual(
        extractCompletionSentences('已完成：export report。The acceptance checks passed.'),
        ['已完成：export report。', 'The acceptance checks passed.'],
        '★ 中英混排按两种句末标点各切各的',
    );
    assert.deepEqual(
        extractCompletionSentences('Only docs. Nothing else here.\nAll tests passed.'),
        ['All tests passed.'],
        '★ 换行与英文句号都切',
    );
    assert.deepEqual(extractCompletionSentences('See dist/client.js. The export report is done.'), ['The export report is done.']);
    assert.deepEqual(extractCompletionSentences('See dist/client.js. It is not done.'), [], '★ 文件路径的句点不切句，也不误判');
});

// ── 规则层辅助仍保留（供 index.js 召回线索使用，与里程碑触发无关） ────────────

test('stripCueStopWords：句末英文停用词被剥离；小数 / 缩写 / 路径 / 文件名不被破坏', () => {
    const send = stripCueStopWords('Send it.');
    assert.equal(/\bit\b/u.test(send), false, '★ 句末停用词 it 必须剥掉');
    const nothing = stripCueStopWords('Nothing to do.');
    assert.equal(/\bdo\b/u.test(nothing), false, '★ 句末停用词 do 必须剥掉');

    // 带点的标识符 / 缩写 / 版本 / 路径 / 文件名仍保留。
    const keep = stripCueStopWords('a.js Node.js v1.2 i.e. src/a.js ./it');
    for (const token of ['a.js', 'Node.js', 'v1.2', 'i.e.', 'src/a.js', './it']) {
        assert.equal(keep.includes(token), true, `★ 带点标识符/缩写/路径/文件名不许被误剥：${token}`);
    }
    // 停用词后接逗号 / 感叹号 / 括号 / 引号等仍剥。
    assert.equal(/\bit\b/u.test(stripCueStopWords('Send it, and it!')), false);
    assert.equal(/\bit\b/u.test(stripCueStopWords('Send (it) "it".')), false);
    // 中文旧行为不变。
    assert.equal(stripCueStopWords('今天的测试').includes('今天'), false);
});

// ── 纯完成句判定：无共同词也命中；无完成句 / 问句 / 否定 / 计划不命中 ─────────

test('方案 A：明确完成句不再要求与未勾项共享实词——「全部完成了。」「测试已全绿。」「已完成。」都命中', () => {
    const positives = [
        '全部完成了。',
        '测试已全绿。',
        '已完成。',
        '都做完了。',
        '面板已经收成两列，已完成。',
        'dist/client.js 的构建产物不同步问题已修复。',
        '里程碑更新提醒已实现。',
        '已完成：里程碑更新提醒已经接入统一注入出口。',
    ];
    for (const reply of positives) {
        assert.deepEqual(extractCompletionSentences(reply), [reply], `★ 明确完成句应命中：${reply}`);
    }
    // 只要有一句明确完成句就命中：同段里的普通句子不参与。
    assert.deepEqual(extractCompletionSentences('我检查了一遍。全部完成了。'), ['全部完成了。']);
    // 题设例：未勾项标题是「导出入口完成」，回复「全部完成了。」没有任何共同词，仍是明确完成句。
    assert.deepEqual(extractCompletionSentences('全部完成了。'), ['全部完成了。'], '★ 与未勾项无共同词也必须命中');
});

test('方案 A 反例：无完成句 / 问句 / 否定 / 未完成 / 计划 / 将来都不算明确完成句', () => {
    for (const reply of [
        '',
        '我检查了一遍，结果在上面。',
        '已完成：面板收成两列？',
        '面板收成两列完成了吗？',
        '还没有完成：面板收成两列。',
        '面板收成两列的验证未通过。',
        '接下来完成面板收成两列。',
        '已计划修复，稍后提交。',
        '已经修好了接口，还要继续补面板收成两列。',
    ]) {
        assert.deepEqual(extractCompletionSentences(reply), [], `★ 反例不命中：${reply}`);
    }
    assert.deepEqual(extractCompletionSentences(null), []);
    assert.deepEqual(extractCompletionSentences(123), []);
});

test('方案 A 英文：明确完成句命中（不再要求共有实词）；否定 / 未完成 / 计划 / 问句仍排除', () => {
    for (const reply of [
        'Done.',
        'All tests passed.',
        'The export report is done.',
        'The acceptance checks passed for the export report.',
        'All tests passed for the export report.',
    ]) {
        assert.deepEqual(extractCompletionSentences(reply), [reply], `★ 英文完成句应命中：${reply}`);
    }
    for (const reply of [
        'The export report has not passed yet.',
        'I will fix the export report next, so it is not done.',
        'The export report is done?',
        'Should I say the export report is done.',
        'The export report will be completed next.',
        'The tests have not passed yet for the export report.',
    ]) {
        assert.deepEqual(extractCompletionSentences(reply), [], `★ 英文反例不命中：${reply}`);
    }
});
// ── pending 归约 / 资格 ──────────────────────────────────────────────────────

test('collectPendingMilestoneItems：canonical 两层（里程碑+验收条目）、无子项里程碑、老式 acceptance', () => {
    const pending = collectPendingMilestoneItems(CANONICAL, [DECLARE]);
    assert.deepEqual(pending.map((one) => one.key), ['m1/a1', 'm2', 'm3/c1'], '★ 已豁免 a2 不进 pending；一条验收一条 pending');
    assert.deepEqual(pending[0], {
        key: 'm1/a1', kind: 'acceptance', milestoneId: 'm1', acceptanceId: 'a1', title: '里程碑更新提醒',
    });
    assert.deepEqual(pending[1], {
        key: 'm2', kind: 'milestone', milestoneId: 'm2', acceptanceId: '', title: '面板收成两列',
    });
    // 老式 acceptance（0.4.0 形状）也能归约。
    const legacy = {
        objective: '老目标',
        allow: [],
        deny: [],
        acceptance: [{ title: '老验收条', milestones: [{ id: 'l1', title: '老叶子一' }, { id: 'l2', title: '老叶子二' }] }],
    };
    const legacyPending = collectPendingMilestoneItems(legacy, [{ kind: 'declare', revision: 1, at: 1, to: legacy }]);
    assert.deepEqual(legacyPending.map((one) => one.key), ['m1/a1', 'm1/a2']);
    assert.equal(legacyPending[0].title, '老叶子一');
    assert.equal(legacyPending[1].title, '老叶子二');
    // 坏输入不抛。
    assert.deepEqual(collectPendingMilestoneItems(null, []), []);
    assert.deepEqual(collectPendingMilestoneItems({}, []), []);
    assert.deepEqual(collectPendingMilestoneItems(CANONICAL, null).length, 3);
});

test('collectPendingMilestoneItems：已勾 / 已豁免 / 已结案不进 pending', () => {
    const accepted = [
        DECLARE,
        acceptAcceptance('里程碑更新提醒接入统一注入出口', 'a1', '里程碑更新提醒'),
        // m2 没有子项：整条勾选。
        { kind: 'accept', revision: 1, at: 2100, from: CANONICAL, to: CANONICAL, reason: '勾 m2', by: 'model', accept: { index: 0, text: '面板收成两列', checked: true, evidence: 'e', exitCode: 0 } },
    ];
    let pending = collectPendingMilestoneItems(CANONICAL, accepted);
    assert.deepEqual(pending.map((one) => one.key), ['m3/c1'], '★ 已勾的 a1 与 m2 不进 pending；已豁免的 a2 本就不进');
    // 整条验收（父条）勾上 ⇒ 下面所有条目算完成。
    const parentWide = {
        kind: 'accept', revision: 1, at: 2200, from: CANONICAL, to: CANONICAL, reason: '父条勾选', by: 'model',
        accept: { index: 0, text: '修复 dist/client.js 构建产物不同步', checked: true, evidence: 'e', exitCode: 0 },
    };
    pending = collectPendingMilestoneItems(CANONICAL, [DECLARE, parentWide]);
    assert.equal(pending.some((one) => one.milestoneId === 'm3'), false, '★ 父条已勾 ⇒ 子条目不算 pending');
    // 已结案（acceptance-closed）：该里程碑整条跳过。
    const closed = {
        kind: 'acceptance-closed', at: 2300, reason: '结案',
        closed: { closedAcceptanceTitles: ['里程碑更新提醒接入统一注入出口'], reason: 'goal-replaced', at: 2300 },
    };
    pending = collectPendingMilestoneItems(CANONICAL, [DECLARE, closed]);
    assert.equal(pending.some((one) => one.milestoneId === 'm1'), false, '★ 已结案里程碑不进 pending');
    assert.ok(pending.some((one) => one.key === 'm2'));
    // 全部勾完 ⇒ 空。
    const all = [
        DECLARE,
        acceptAcceptance('里程碑更新提醒接入统一注入出口', 'a1', '里程碑更新提醒'),
        { kind: 'accept', revision: 1, at: 2100, from: CANONICAL, to: CANONICAL, reason: '勾 m2', by: 'model', accept: { index: 0, text: '面板收成两列', checked: true, evidence: 'e', exitCode: 0 } },
        acceptAcceptance('修复 dist/client.js 构建产物不同步', 'c1', 'dist/client.js 的构建产物不同步问题已修复'),
    ];
    assert.deepEqual(collectPendingMilestoneItems(CANONICAL, all), []);
});
// ── 资格：陈旧兜底 vs 目标收尾确认 ──────────────────────────────────────────

const m2Accepted = {
    kind: 'accept', revision: 1, at: 2100, from: CANONICAL, to: CANONICAL, reason: '勾 m2', by: 'model',
    accept: { index: 0, text: '面板收成两列', checked: true, evidence: 'e', exitCode: 0 },
};
const ALL_DONE = [
    DECLARE,
    acceptAcceptance('里程碑更新提醒接入统一注入出口', 'a1', '里程碑更新提醒'),
    m2Accepted,
    acceptAcceptance('修复 dist/client.js 构建产物不同步', 'c1', 'dist/client.js 的构建产物不同步问题已修复'),
];
const COMPLETE_ENTRY = { kind: 'complete', revision: 1, at: 9000, state: 'complete', reason: '用户确认完成', by: 'user' };
const COMPLETE_REQUESTED = {
    kind: 'complete-requested', revision: 1, at: 8000, by: 'model', reason: '申请完成',
    request: { status: 'pending', reason: '申请完成', summary: '都做完了，请确认' },
};
const DONE_NO_ITEMS_CONTRACT = { objective: '空清单', allow: [], deny: [], milestones: [] };
const DONE_WAIVED_CONTRACT = {
    objective: '全部豁免', allow: [], deny: [],
    milestones: [{ id: 'm1', title: '豁免项', trigger: '', acceptance: [{ id: 'a1', claim: '被豁免', checks: [], judge: 'model', rubric: [], done: false, doneAt: 0, evidence: '', attempts: 0, waived: true }] }],
};

test('countMilestoneReminderItems：验收叶子计数、独立里程碑计数、空 / 坏输入 0', () => {
    assert.equal(countMilestoneReminderItems(CANONICAL), 4, 'm1/a1 + m1/a2 + m2 + m3/c1');
    assert.equal(countMilestoneReminderItems(DONE_WAIVED_CONTRACT), 1);
    assert.equal(countMilestoneReminderItems(DONE_NO_ITEMS_CONTRACT), 0);
    assert.equal(countMilestoneReminderItems(null), 0);
    assert.equal(countMilestoneReminderItems({}), 0);
});

test('isMilestoneReminderEligible（陈旧兜底）：仅 active + started + 有未勾项；待确认完成也仍算未完成', () => {
    assert.equal(isMilestoneReminderEligible(CANONICAL, [DECLARE]), true);
    assert.equal(isMilestoneReminderEligible(null, [DECLARE]), false);
    assert.equal(isMilestoneReminderEligible(CANONICAL, []), false, '没声明过不评估');
    assert.equal(isMilestoneReminderEligible(CANONICAL, [{ ...DECLARE, state: 'paused' }]), false);
    assert.equal(isMilestoneReminderEligible(CANONICAL, [DECLARE, { kind: 'complete', state: 'complete', reason: '完成', at: 10 }]), false);
    assert.equal(isMilestoneReminderEligible(CANONICAL, ALL_DONE), false, '全部勾完 → 没有未勾项，不归陈旧兜底');
    assert.equal(isMilestoneReminderEligible(CANONICAL, [DECLARE, COMPLETE_REQUESTED]), true, '已提交完成申请但未真正完成，仍有未勾项，照常按未勾项逻辑');
    // 修订 / 重新声明后仍 active。
    const amend = { kind: 'amend', revision: 2, at: 3000, from: CANONICAL, to: CANONICAL, reason: '修订', by: 'user' };
    assert.equal(isMilestoneReminderEligible(CANONICAL, [DECLARE, COMPLETE_REQUESTED, amend]), true);
});

test('isClosureReminderEligible（目标收尾确认）：全部勾选或豁免 + 至少一项 + 未真正完成；complete-requested 仍提醒', () => {
    assert.equal(isClosureReminderEligible(CANONICAL, ALL_DONE), true);
    assert.equal(isClosureReminderEligible(DONE_WAIVED_CONTRACT, [{ kind: 'declare', revision: 1, at: 1, to: DONE_WAIVED_CONTRACT }]), true, '仅有豁免项也算全部完成');
    assert.equal(isClosureReminderEligible(CANONICAL, [DECLARE]), false, '仍有未勾项');
    assert.equal(isClosureReminderEligible(DONE_NO_ITEMS_CONTRACT, [{ kind: 'declare', revision: 1, at: 1, to: DONE_NO_ITEMS_CONTRACT }]), false, '没有任何里程碑/验收项');
    assert.equal(isClosureReminderEligible(CANONICAL, []), false);
    assert.equal(isClosureReminderEligible(CANONICAL, ALL_DONE.map((entry) => entry === DECLARE ? { ...DECLARE, state: 'paused' } : entry)), false, 'paused 不提醒');
    assert.equal(isClosureReminderEligible(CANONICAL, [...ALL_DONE, COMPLETE_ENTRY]), false, '真正标记完成即停');
    assert.equal(isClosureReminderEligible(CANONICAL, [...ALL_DONE, COMPLETE_REQUESTED]), true, '★ 已提交完成申请、等用户确认 → 仍是未完成，继续提醒');
    assert.equal(isClosureReminderEligible(CANONICAL, [...ALL_DONE, { kind: 'restart', at: 9000, reason: '继续' }]), true, 'restart 后仍 active');
});

// ── 新节奏真值表 ─────────────────────────────────────────────────────────────

test('milestoneStaleDue：首次/清单变化后需同时满 24 步且 3 轮；距上次注入/关闭尝试也需 24 步且 3 轮', () => {
    const base = { lastPendingChangeStep: 1, lastPendingChangeTurn: 1 };
    assert.equal(milestoneStaleDue({ ...base, currentStep: 24, currentTurn: 4 }), false, '23 步不够');
    assert.equal(milestoneStaleDue({ ...base, currentStep: 25, currentTurn: 3 }), false, '★ 24 步但只有 2 轮不够');
    assert.equal(milestoneStaleDue({ ...base, currentStep: 25, currentTurn: 4 }), true, '24 步 + 3 轮才到期');
    assert.equal(milestoneStaleDue({ ...base, currentStep: 25, currentTurn: 99 }), true);
    // 距上次实际注入：两个维度都要满足。
    const injected = { ...base, lastInjectedStep: 25, lastInjectedTurn: 4 };
    assert.equal(milestoneStaleDue({ ...injected, currentStep: 48, currentTurn: 9 }), false, '23 步');
    assert.equal(milestoneStaleDue({ ...injected, currentStep: 49, currentTurn: 6 }), false, '★ 24 步但仅 2 轮');
    assert.equal(milestoneStaleDue({ ...injected, currentStep: 49, currentTurn: 7 }), true, '24 步 + 3 轮');
    // 关闭被抑制的尝试与上次注入取较晚者。
    const attempted = { ...injected, lastStaleAttemptStep: 30, lastStaleAttemptTurn: 5 };
    assert.equal(milestoneStaleDue({ ...attempted, currentStep: 53, currentTurn: 9 }), false);
    assert.equal(milestoneStaleDue({ ...attempted, currentStep: 54, currentTurn: 8 }), true);
    // 坏输入 / 未建立基线不认定到点。
    assert.equal(milestoneStaleDue({ currentStep: 100, currentTurn: 10 }), false);
    assert.equal(milestoneStaleDue({ ...base, currentStep: Number.NaN, currentTurn: 10 }), false);
    assert.equal(milestoneStaleDue(null), false);
    assert.equal(milestoneStaleDue(), false);
});

test('milestoneClosureReminderDue：后续复提醒需距上次实际注入/关闭尝试同时满 24 步且 3 轮', () => {
    const injected = { lastInjectedStep: 10, lastInjectedTurn: 2 };
    assert.equal(milestoneClosureReminderDue({ ...injected, currentStep: 33, currentTurn: 9 }), false, '23 步');
    assert.equal(milestoneClosureReminderDue({ ...injected, currentStep: 34, currentTurn: 4 }), false, '24 步但 2 轮');
    assert.equal(milestoneClosureReminderDue({ ...injected, currentStep: 34, currentTurn: 5 }), true, '24 步 + 3 轮');
    const attempted = { lastInjectedStep: 0, lastInjectedTurn: 0, lastClosureAttemptStep: 10, lastClosureAttemptTurn: 2 };
    assert.equal(milestoneClosureReminderDue({ ...attempted, currentStep: 33, currentTurn: 9 }), false);
    assert.equal(milestoneClosureReminderDue({ ...attempted, currentStep: 34, currentTurn: 4 }), false);
    assert.equal(milestoneClosureReminderDue({ ...attempted, currentStep: 34, currentTurn: 5 }), true);
    // 关闭尝试较晚者优先。
    assert.equal(milestoneClosureReminderDue({ lastInjectedStep: 10, lastInjectedTurn: 2, lastClosureAttemptStep: 15, lastClosureAttemptTurn: 3, currentStep: 38, currentTurn: 6 }), false);
    assert.equal(milestoneClosureReminderDue({ lastInjectedStep: 10, lastInjectedTurn: 2, lastClosureAttemptStep: 15, lastClosureAttemptTurn: 3, currentStep: 39, currentTurn: 6 }), true);
    assert.equal(milestoneClosureReminderDue(null), false);
    assert.equal(milestoneClosureReminderDue(), false);
});

// ── 兜底文案（不变） ─────────────────────────────────────────────────────────

test('buildMilestoneStaleReminder：空 / 无效 → ""；抬头与说明不变、未勾清单、仅 ready 标达标、不写虚假完成', () => {
    assert.equal(buildMilestoneStaleReminder(), '');
    assert.equal(buildMilestoneStaleReminder({}), '');
    assert.equal(buildMilestoneStaleReminder({ pendingItems: [] }), '');
    const pending = [
        { key: 'm1/a1', title: '里程碑更新提醒' },
        { key: 'm2', title: '面板收成两列' },
        { key: 'm3', title: '回归验证' },
    ];
    const text = buildMilestoneStaleReminder({ pendingItems: pending, readyKeys: ['m2'], staleSteps: 24 });
    assert.equal(text.startsWith('【里程碑更新提醒·兜底】已连续 24 个模型步没有验收更新且仍有未勾项（共 3 项）。'), true);
    assert.equal(text.includes('请用 goal_milestone(action:"list") 对照未勾清单'), true);
    assert.equal(text.includes('goal_milestone(action:"accept", …) 提交验收'), true);
    assert.equal(text.includes('· m1/a1 里程碑更新提醒'), true);
    assert.equal(text.includes('· m2 面板收成两列 [已达标·待确认]'), true);
    assert.equal(text.includes('· m3 回归验证 [已达标·待确认]'), false);
    assert.equal(text.includes('已自动记为完成'), false);
    assert.equal(Array.from(text).length <= 800, true);
});

test('buildMilestoneStaleReminder：maxItems 夹在 1..10、超出注明其余、标题截 40、总长 ≤800', () => {
    const pending = Array.from({ length: 12 }, (_, i) => ({ key: `m${i + 1}`, title: `第 ${i + 1} 项` }));
    const def = buildMilestoneStaleReminder({ pendingItems: pending });
    assert.equal(def.includes('· m5 第 5 项'), true);
    assert.equal(def.includes('· m6 '), false);
    assert.equal(def.includes('…其余 7 项用 goal_milestone(action:"list") 查看。'), true);
    assert.equal(buildMilestoneStaleReminder({ pendingItems: pending, maxItems: 0 }).includes('· m1 '), true);
    assert.equal(buildMilestoneStaleReminder({ pendingItems: pending, maxItems: 999 }).includes('· m10 '), true);
    assert.equal(buildMilestoneStaleReminder({ pendingItems: pending, maxItems: 999 }).includes('· m11 '), false);
    const longTitle = '长'.repeat(80);
    const truncated = buildMilestoneStaleReminder({ pendingItems: [{ key: 'm1', title: longTitle }] });
    assert.equal(truncated.includes('长'.repeat(41)), false);
    assert.equal(truncated.includes('长'.repeat(39) + '…'), true);
    const huge = buildMilestoneStaleReminder({ pendingItems: Array.from({ length: 200 }, (_, i) => ({ key: `k${i}`, title: '标'.repeat(100) })) });
    assert.equal(Array.from(huge).length <= 800, true);
});

// ── planner / commit：陈旧兜底 ───────────────────────────────────────────────

const planOf = ({ entry, contract = CANONICAL, ledgerEntries, currentStep, currentTurn, taskReadiness }) => planMilestoneReminderStep({
    entry, contract, ledgerEntries, currentStep, currentTurn, taskReadiness, now: 1000,
});

test('plan（陈旧兜底）：首次起算 24 步且 3 轮才发；注入后再等 24 步且 3 轮；清单变化重置步/轮计时', () => {
    const first = planOf({ ledgerEntries: [DECLARE], currentStep: 1, currentTurn: 1 });
    assert.deepEqual(first.actions, []);
    assert.equal(first.entry.lastPendingChangeStep, 1);
    assert.equal(first.entry.lastPendingChangeTurn, 1);
    assert.equal(first.pendingCount, 3);
    let entry = first.entry;
    // 只走步数、轮次不动：第 25 步还在同一轮 → 不发。
    for (let step = 2; step <= 30; step += 1) {
        const noTurn = planOf({ entry, ledgerEntries: [DECLARE], currentStep: step, currentTurn: 1 });
        assert.deepEqual(noTurn.actions, [], `step ${step} 轮次不足不发`);
        entry = noTurn.entry;
    }
    // 第 31 步 turn 4：步差 30≥24、轮差 3 → 发。
    const due = planOf({ entry, ledgerEntries: [DECLARE], currentStep: 31, currentTurn: 4, taskReadiness: { items: [{ state: 'ready', targetKey: 'm2' }] } });
    assert.equal(due.actions.length, 1);
    const action = due.actions[0];
    assert.equal(action.type, 'stale');
    assert.equal(action.text.startsWith('【里程碑更新提醒·兜底】已连续 30 个模型步没有验收更新且仍有未勾项（共 3 项）。'), true);
    assert.equal(action.text.includes('· m2 面板收成两列 [已达标·待确认]'), true, '已就绪项仅在兜底清单里标注');
    assert.equal(String(action.reason).startsWith('陈旧兜底：已连续 30 个模型步没有验收更新且仍有未勾项（未勾 m1/a1、m2、m3/c1）'), true);
    // 同一步计划不改状态（注入结果未定）；由 commit 落账。
    assert.equal(due.entry.lastInjectedStep, 0);

    const committed = commitMilestoneReminderAction({ entry: due.entry, action, injected: true, suppressed: false, currentStep: 31, currentTurn: 4, now: 555 });
    assert.equal(committed.lastInjectedStep, 31);
    assert.equal(committed.lastInjectedTurn, 4);
    assert.equal(committed.lastInjectedAt, 555);
    assert.equal(committed.lastStaleAttemptStep, 31);
    assert.equal(committed.lastStaleAttemptTurn, 4);

    // 紧接下一步：不够 → 不再发。
    const after = planOf({ entry: committed, ledgerEntries: [DECLARE], currentStep: 32, currentTurn: 5 });
    assert.deepEqual(after.actions, []);
    // 满 24 步但只过 2 轮（turn 6）：不发。
    const stepOnly = planOf({ entry: committed, ledgerEntries: [DECLARE], currentStep: 55, currentTurn: 6 });
    assert.deepEqual(stepOnly.actions, [], '24 步但仅 2 轮不发');
    // 满 24 步且 3 轮（turn 7）：再发。
    const again = planOf({ entry: committed, ledgerEntries: [DECLARE], currentStep: 55, currentTurn: 7 });
    assert.equal(again.actions.length, 1);
    assert.equal(again.actions[0].type, 'stale');
    assert.equal(again.actions[0].text.includes('已连续 54 个模型步没有验收更新'), true, 'staleSteps 从清单变化基线算');

    // 清单变化（勾掉 m2）→ 步/轮基线重置到当前步与当前轮。
    const changedEntries = [DECLARE, m2Accepted];
    const changed = planOf({ entry: committed, ledgerEntries: changedEntries, currentStep: 60, currentTurn: 8 });
    assert.deepEqual(changed.actions, []);
    assert.equal(changed.entry.lastPendingChangeStep, 60);
    assert.equal(changed.entry.lastPendingChangeTurn, 8);
    assert.equal(changed.entry.lastPendingSignature.includes('ps1:'), true);
    // 重置后即使距注入已超 24 步/3 轮，也要从清单变化起重新等满 24 步且 3 轮。
    const tooEarly = planOf({ entry: changed.entry, ledgerEntries: changedEntries, currentStep: 83, currentTurn: 11 });
    assert.deepEqual(tooEarly.actions, [], '23 步不够');
    const resetDue = planOf({ entry: changed.entry, ledgerEntries: changedEntries, currentStep: 84, currentTurn: 11 });
    assert.equal(resetDue.actions.length, 1);
    assert.equal(resetDue.actions[0].text.includes('已连续 24 个模型步没有验收更新'), true);
    assert.equal(resetDue.actions[0].text.includes('m2 面板收成两列'), false, '已勾的 m2 不再列未勾清单');
});

test('plan（陈旧兜底）：开关关闭被抑制后记尝试不更新 lastInjected；重开不补发，下一窗口满 24 步且 3 轮才再尝试', () => {
    const first = planOf({ ledgerEntries: [DECLARE], currentStep: 1, currentTurn: 1 });
    const due = planOf({ entry: first.entry, ledgerEntries: [DECLARE], currentStep: 25, currentTurn: 4 });
    assert.equal(due.actions.length, 1);
    const suppressed = commitMilestoneReminderAction({ entry: due.entry, action: due.actions[0], injected: false, suppressed: true, currentStep: 25, currentTurn: 4, now: 777 });
    assert.equal(suppressed.lastInjectedStep, 0, '关闭不更新 lastInjectedStep');
    assert.equal(suppressed.lastInjectedTurn, 0);
    assert.equal(suppressed.lastInjectedAt, 0);
    assert.equal(suppressed.lastStaleAttemptStep, 25);
    assert.equal(suppressed.lastStaleAttemptTurn, 4);
    // 同状态下一步：不再重复审计（计为尝试，未到下一窗口）。
    assert.deepEqual(planOf({ entry: suppressed, ledgerEntries: [DECLARE], currentStep: 26, currentTurn: 5 }).actions, []);
    // 重开：满 24 步但轮次差 2 → 不补发。
    assert.deepEqual(planOf({ entry: suppressed, ledgerEntries: [DECLARE], currentStep: 49, currentTurn: 6 }).actions, []);
    const again = planOf({ entry: suppressed, ledgerEntries: [DECLARE], currentStep: 49, currentTurn: 7 });
    assert.equal(again.actions.length, 1, '重开后满下一窗口（距尝试 24 步且 3 轮）才再尝试');
    // decision 不可注入且非开关关闭：不提交、不推进，下一步保留动作。
    const unchanged = commitMilestoneReminderAction({ entry: due.entry, action: due.actions[0], injected: false, suppressed: false, currentStep: 25, currentTurn: 4, now: 777 });
    assert.equal(unchanged.lastStaleAttemptStep, 0);
    assert.equal(unchanged.lastInjectedStep, 0);
});

// ── planner / commit：目标收尾确认提醒 ────────────────────────────────────────

test('plan（收尾确认）：全部勾选后的下一个模型步立即提醒一次；同轮不重复；之后需满 24 步且 3 轮；真正完成即停', () => {
    // 全部勾选（ALL_DONE）在下一步（step 10, turn 2）首次观测 → 立即动作。
    const first = planOf({ ledgerEntries: ALL_DONE, currentStep: 10, currentTurn: 2 });
    assert.equal(first.actions.length, 1);
    const action = first.actions[0];
    assert.equal(action.type, 'closure');
    assert.equal(action.text, MILESTONE_CLOSURE_REMINDER_TEXT, '★ 逐字文案');
    assert.equal(action.text.startsWith('【目标收尾确认提醒】'), true);
    assert.equal(String(action.reason).includes('全部里程碑已完成·待用户确认是否收尾'), true);
    assert.equal(first.pendingCount, 0);
    assert.equal(first.entry.closureEpisodeActive, false, 'plan 不落账；由 commit 标记已送达');
    const committed = commitMilestoneReminderAction({ entry: first.entry, action, injected: true, suppressed: false, currentStep: 10, currentTurn: 2, now: 888 });
    assert.equal(committed.closureEpisodeActive, true);
    assert.equal(committed.lastInjectedStep, 10);
    assert.equal(committed.lastInjectedTurn, 2);
    assert.equal(committed.lastInjectedAt, 888);
    assert.equal(committed.lastClosureAttemptStep, 10);
    assert.equal(committed.lastClosureAttemptTurn, 2);

    // 同轮后续步 / 下一轮：不重复。
    assert.deepEqual(planOf({ entry: committed, ledgerEntries: ALL_DONE, currentStep: 11, currentTurn: 2 }).actions, []);
    assert.deepEqual(planOf({ entry: committed, ledgerEntries: ALL_DONE, currentStep: 20, currentTurn: 3 }).actions, []);
    // 满 24 步但只差 2 轮 → 不发。
    assert.deepEqual(planOf({ entry: committed, ledgerEntries: ALL_DONE, currentStep: 34, currentTurn: 4 }).actions, [], '24 步但仅 2 轮不重复');
    // 满 24 步且 3 轮 → 再提醒一次。
    const second = planOf({ entry: committed, ledgerEntries: ALL_DONE, currentStep: 34, currentTurn: 5 });
    assert.equal(second.actions.length, 1);
    assert.equal(second.actions[0].type, 'closure');
    assert.equal(second.actions[0].text, MILESTONE_CLOSURE_REMINDER_TEXT);
    const committed2 = commitMilestoneReminderAction({ entry: second.entry, action: second.actions[0], injected: true, suppressed: false, currentStep: 34, currentTurn: 5, now: 999 });
    assert.equal(committed2.lastInjectedStep, 34);
    assert.equal(committed2.lastInjectedTurn, 5);
    assert.equal(committed2.lastInjectedAt, 999);

    // 已提交完成申请但未真正完成：仍按节奏提醒。
    assert.equal(planOf({ entry: committed2, ledgerEntries: [...ALL_DONE, COMPLETE_REQUESTED], currentStep: 58, currentTurn: 7 }).actions.length, 0, '24 步但仅 2 轮（从 turn5 到 7）');
    const pendingComplete = planOf({ entry: committed2, ledgerEntries: [...ALL_DONE, COMPLETE_REQUESTED], currentStep: 58, currentTurn: 8 });
    assert.equal(pendingComplete.actions.length, 1, '★ 等用户确认完成期间仍提醒');
    // 目标真正 complete：立即停止，并清事件状态。
    const done = planOf({ entry: committed2, ledgerEntries: [...ALL_DONE, COMPLETE_ENTRY], currentStep: 100, currentTurn: 20 });
    assert.deepEqual(done.actions, []);
    assert.equal(done.entry.closureEpisodeActive, false);
    assert.equal(done.entry.lastPendingChangeStep, 0);
});

test('plan（收尾确认）：关闭被抑制 → 标记本事件已处理、不更新 lastInjected；重开不补发，满 24 步且 3 轮才再提醒', () => {
    const first = planOf({ ledgerEntries: ALL_DONE, currentStep: 10, currentTurn: 2 });
    assert.equal(first.actions.length, 1);
    const suppressed = commitMilestoneReminderAction({ entry: first.entry, action: first.actions[0], injected: false, suppressed: true, currentStep: 10, currentTurn: 2, now: 888 });
    assert.equal(suppressed.closureEpisodeActive, true, '事件被抑制一次，不重试/不补发');
    assert.equal(suppressed.lastClosureAttemptStep, 10);
    assert.equal(suppressed.lastClosureAttemptTurn, 2);
    assert.equal(suppressed.lastInjectedStep, 0, '不更新实际注入时间/冷却');
    assert.equal(suppressed.lastInjectedTurn, 0);
    assert.equal(suppressed.lastInjectedAt, 0);
    // 重开开关后下一步：不补发。
    assert.deepEqual(planOf({ entry: suppressed, ledgerEntries: ALL_DONE, currentStep: 11, currentTurn: 3 }).actions, [], '重开不立即补发');
    // 24 步但仅 2 轮 → 不发；满 24 步且 3 轮 → 再提醒。
    assert.deepEqual(planOf({ entry: suppressed, ledgerEntries: ALL_DONE, currentStep: 34, currentTurn: 4 }).actions, []);
    const again = planOf({ entry: suppressed, ledgerEntries: ALL_DONE, currentStep: 34, currentTurn: 5 });
    assert.equal(again.actions.length, 1);
    // decision 不可注入且非开关关闭：不提交、不推进。
    const noCommit = commitMilestoneReminderAction({ entry: first.entry, action: first.actions[0], injected: false, suppressed: false, currentStep: 10, currentTurn: 2 });
    assert.equal(noCommit.closureEpisodeActive, false);
    assert.equal(noCommit.lastClosureAttemptStep, 0);
});

test('plan（收尾确认）：中途新增未完成里程碑 → 本条暂停回到陈旧兜底；再次全部勾完按首次事件立即重新触发', () => {
    const first = planOf({ ledgerEntries: ALL_DONE, currentStep: 10, currentTurn: 2 });
    const committed = commitMilestoneReminderAction({ entry: first.entry, action: first.actions[0], injected: true, suppressed: false, currentStep: 10, currentTurn: 2, now: 888 });
    // 新增一个未完成里程碑 m4（amend）。
    const NEXT_CONTRACT = {
        ...CANONICAL,
        milestones: [
            ...CANONICAL.milestones,
            { id: 'm4', title: '补充一项', trigger: '', acceptance: [] },
        ],
    };
    const amend = { kind: 'amend', revision: 2, at: 5000, from: CANONICAL, to: NEXT_CONTRACT, reason: '新增里程碑', by: 'model' };
    const afterAddEntries = [...ALL_DONE, amend];
    const afterAdd = planOf({ entry: committed, contract: NEXT_CONTRACT, ledgerEntries: afterAddEntries, currentStep: 11, currentTurn: 3 });
    assert.deepEqual(afterAdd.actions, [], '新增未完成项 → 收尾提醒暂停，陈旧兜底重新计时');
    assert.equal(afterAdd.entry.closureEpisodeActive, false, '收尾事件状态清零');
    assert.equal(afterAdd.entry.lastClosureAttemptStep, 0);
    assert.equal(afterAdd.entry.lastClosureAttemptTurn, 0);
    assert.equal(afterAdd.entry.lastPendingChangeStep, 11);
    assert.equal(afterAdd.entry.lastPendingChangeTurn, 3);
    assert.equal(afterAdd.pendingCount, 1);
    assert.deepEqual(afterAdd.pendingKeys, ['m4']);
    // 陈旧兜底：从新增变化起满 24 步且 3 轮才会提醒未勾清单。
    assert.deepEqual(planOf({ entry: afterAdd.entry, contract: NEXT_CONTRACT, ledgerEntries: afterAddEntries, currentStep: 34, currentTurn: 5 }).actions, [], '23 步不够');
    const stale = planOf({ entry: afterAdd.entry, contract: NEXT_CONTRACT, ledgerEntries: afterAddEntries, currentStep: 35, currentTurn: 6 });
    assert.equal(stale.actions.length, 1);
    assert.equal(stale.actions[0].type, 'stale');
    assert.equal(stale.actions[0].text.includes('· m4 补充一项'), true);

    // 模型把 m4 勾掉 → 再次全部勾完 → 下一步立即触发收尾确认（不看距上次注入是否满 24 步/3 轮）。
    const acceptM4 = { kind: 'accept', revision: 2, at: 6000, from: NEXT_CONTRACT, to: NEXT_CONTRACT, reason: '勾 m4', by: 'model', accept: { index: 1, text: '补充一项', checked: true, evidence: 'e', exitCode: 0 } };
    const allDoneAgainEntries = [...afterAddEntries, acceptM4];
    const again = planOf({ entry: afterAdd.entry, contract: NEXT_CONTRACT, ledgerEntries: allDoneAgainEntries, currentStep: 12, currentTurn: 4 });
    assert.equal(again.actions.length, 1, '再次全部勾完按首次事件重新触发（立即）');
    assert.equal(again.actions[0].type, 'closure');
    assert.equal(again.actions[0].text, MILESTONE_CLOSURE_REMINDER_TEXT);
});

test('plan：目标未声明 / 无清单 / 暂停 / 完成均不动作；不修改入参；坏输入不抛', () => {
    for (const [contract, entries] of [
        [CANONICAL, []],
        [DONE_NO_ITEMS_CONTRACT, [{ kind: 'declare', revision: 1, at: 1, to: DONE_NO_ITEMS_CONTRACT }]],
        [CANONICAL, [...ALL_DONE, COMPLETE_ENTRY]],
        [CANONICAL, ALL_DONE.map((entry) => entry === DECLARE ? { ...DECLARE, state: 'paused' } : entry)],
        [null, [DECLARE]],
    ]) {
        const out = planOf({ contract, ledgerEntries: entries, currentStep: 50, currentTurn: 5 });
        assert.deepEqual(out.actions, []);
    }
    const frozen = Object.freeze({
        stepSeq: 5, lastInjectedStep: 0, lastInjectedTurn: 0, lastInjectedAt: 0,
        pendingFailedReminder: false, acceptanceFailedWatermark: 0,
        lastPendingSignature: '', lastPendingChangeStep: 0, lastPendingChangeTurn: 0,
        lastStaleAttemptStep: 0, lastStaleAttemptTurn: 0,
        closureEpisodeActive: false, lastClosureAttemptStep: 0, lastClosureAttemptTurn: 0,
    });
    const ok = planOf({ entry: frozen, ledgerEntries: [DECLARE], currentStep: 5, currentTurn: 2 });
    assert.equal(ok.actions.length, 0);
    assert.equal(frozen.lastPendingChangeStep, 0, '不改入参');
    assert.equal(ok.entry.lastPendingChangeStep, 5);
    assert.doesNotThrow(() => JSON.stringify(ok));
    for (const bad of [null, undefined, 3, 'x', { entry: { get stepSeq() { throw new Error('boom'); } }, contract: CANONICAL, ledgerEntries: [DECLARE], currentStep: 25, currentTurn: 4 }]) {
        assert.doesNotThrow(() => planMilestoneReminderStep(bad));
    }
});

test('commitMilestoneReminderAction：非法 action / 三态 / 不修改入参 / 坏输入不抛', () => {
    const base = planOf({ ledgerEntries: [DECLARE], currentStep: 1, currentTurn: 1 }).entry;
    assert.deepEqual(commitMilestoneReminderAction({ entry: base, action: { type: 'progress' }, injected: true }), base, '旧 progress 类型不再被接受');
    assert.deepEqual(commitMilestoneReminderAction({ entry: base, action: { type: 'readiness' }, injected: true }), base);
    assert.deepEqual(commitMilestoneReminderAction({}), commitMilestoneReminderAction({ entry: {} }));
    const staleAction = { type: 'stale', text: 'x', reason: 'y' };
    const dueEntry = { ...base, lastPendingChangeStep: 1, lastPendingChangeTurn: 1 };
    const injected = commitMilestoneReminderAction({ entry: dueEntry, action: staleAction, injected: true, suppressed: false, currentStep: 25, currentTurn: 4, now: 12 });
    assert.equal(injected.lastInjectedStep, 25);
    assert.equal(injected.lastInjectedTurn, 4);
    assert.equal(injected.lastInjectedAt, 12);
    assert.equal(injected.lastStaleAttemptStep, 25);
    assert.equal(injected.lastStaleAttemptTurn, 4);
    const suppressed = commitMilestoneReminderAction({ entry: dueEntry, action: staleAction, injected: false, suppressed: true, currentStep: 25, currentTurn: 4, now: 12 });
    assert.equal(suppressed.lastInjectedStep, 0);
    assert.equal(suppressed.lastStaleAttemptStep, 25);
    const none = commitMilestoneReminderAction({ entry: dueEntry, action: staleAction, injected: false, suppressed: false, currentStep: 25, currentTurn: 4, now: 12 });
    assert.deepEqual(none, dueEntry);
    // closure
    const closureAction = { type: 'closure', text: MILESTONE_CLOSURE_REMINDER_TEXT, reason: '收尾' };
    const cInjected = commitMilestoneReminderAction({ entry: base, action: closureAction, injected: true, suppressed: false, currentStep: 9, currentTurn: 3, now: 34 });
    assert.equal(cInjected.closureEpisodeActive, true);
    assert.equal(cInjected.lastInjectedStep, 9);
    assert.equal(cInjected.lastInjectedTurn, 3);
    assert.equal(cInjected.lastInjectedAt, 34);
    assert.equal(cInjected.lastClosureAttemptStep, 9);
    assert.equal(cInjected.lastClosureAttemptTurn, 3);
    const cSuppressed = commitMilestoneReminderAction({ entry: base, action: closureAction, injected: false, suppressed: true, currentStep: 9, currentTurn: 3, now: 34 });
    assert.equal(cSuppressed.closureEpisodeActive, true);
    assert.equal(cSuppressed.lastInjectedStep, 0);
    assert.equal(cSuppressed.lastInjectedAt, 0);
    assert.equal(cSuppressed.lastClosureAttemptStep, 9);
    assert.equal(cSuppressed.lastClosureAttemptTurn, 3);
    assert.doesNotThrow(() => commitMilestoneReminderAction(null));
    assert.doesNotThrow(() => commitMilestoneReminderAction({ entry: { get stepSeq() { throw new Error('boom'); } }, action: staleAction, injected: true }));
});

// ── 状态规整 v4 ──────────────────────────────────────────────────────────────

const DEFAULT_V4_KEYS = [
    'stepSeq', 'lastInjectedStep', 'lastInjectedTurn', 'lastInjectedAt',
    'pendingFailedReminder', 'acceptanceFailedWatermark',
    'lastPendingSignature', 'lastPendingChangeStep', 'lastPendingChangeTurn',
    'lastStaleAttemptStep', 'lastStaleAttemptTurn',
    'closureEpisodeActive', 'lastClosureAttemptStep', 'lastClosureAttemptTurn',
];

test('normalizeMilestoneReminderState：坏形状一律降级为 {version:4, sessions:{}}，不抛错', () => {
    for (const bad of [null, undefined, [], 'x', 3, true, { sessions: [] }, { sessions: 'bad' }, { sessions: null }, { sessions: { a: 3 } }]) {
        assert.deepEqual(normalizeMilestoneReminderState(bad), { version: 4, sessions: {} }, `★ 坏输入 ${JSON.stringify(bad)} 降级为空 v4 状态`);
    }
});

test('normalizeMilestoneReminderState：v4 白名单键与字段顺序；旧就绪/进度字段与未知字段丢弃不恢复', () => {
    const normalized = normalizeMilestoneReminderState({
        version: 3,
        extra: true,
        sessions: {
            s1: {
                stepSeq: 12, lastInjectedStep: 10, lastInjectedTurn: 4, lastInjectedAt: 1234,
                pendingReminder: { at: 99, step: 11, turn: 3 },
                pendingFailedReminder: true, acceptanceFailedWatermark: 2,
                lastProgressFingerprint: 'fp1:old', lastProgressTurn: 7, lastProgressAt: 88,
                lastPendingSignature: 'ps1:3:abc', lastPendingChangeStep: 8, lastPendingChangeTurn: 3,
                lastStaleAttemptStep: 9, lastStaleAttemptTurn: 3,
                readyPending: [{ key: 'm1', taskIds: 't1', sinceStep: 2 }],
                readyNotified: [{ key: 'm2', taskIds: 't2', at: 9 }],
                closureEpisodeActive: true, lastClosureAttemptStep: 11, lastClosureAttemptTurn: 4,
                unknownField: 'drop',
            },
        },
    });
    assert.equal(normalized.version, 4);
    const s1 = normalized.sessions.s1;
    assert.deepEqual(Object.keys(s1), DEFAULT_V4_KEYS, '★ 字段顺序与白名单固定');
    for (const field of ['readyPending', 'readyNotified', 'lastProgressFingerprint', 'lastProgressTurn', 'lastProgressAt', 'pendingReminder', 'unknownField']) {
        assert.equal(Object.hasOwn(s1, field), false, `★ 旧字段 ${field} 被丢弃`);
    }
    assert.equal(s1.stepSeq, 12);
    assert.equal(s1.lastInjectedStep, 10);
    assert.equal(s1.lastInjectedTurn, 4);
    assert.equal(s1.lastInjectedAt, 1234);
    assert.equal(s1.pendingFailedReminder, true);
    assert.equal(s1.acceptanceFailedWatermark, 2);
    assert.equal(s1.lastPendingSignature, 'ps1:3:abc');
    assert.equal(s1.lastPendingChangeStep, 8);
    assert.equal(s1.lastPendingChangeTurn, 3);
    assert.equal(s1.lastStaleAttemptStep, 9);
    assert.equal(s1.lastStaleAttemptTurn, 3);
    assert.equal(s1.closureEpisodeActive, true);
    assert.equal(s1.lastClosureAttemptStep, 11);
    assert.equal(s1.lastClosureAttemptTurn, 4);
    assert.equal(JSON.stringify(normalizeMilestoneReminderState(normalized)), JSON.stringify(normalized), '幂等');
    assert.doesNotThrow(() => JSON.stringify(normalized));
});

test('normalizeMilestoneReminderState：旧 v1 / v2 / v3 → v4（保留继承字段、新字段零值、不恢复待发）', () => {
    const v1 = normalizeMilestoneReminderState({
        version: 1,
        sessions: { s1: { stepSeq: 42, lastInjectedStep: 30, lastInjectedTurn: 7, lastInjectedAt: 123 } },
    });
    assert.equal(v1.version, 4);
    assert.deepEqual(Object.keys(v1.sessions.s1), DEFAULT_V4_KEYS);
    assert.equal(v1.sessions.s1.stepSeq, 42);
    assert.equal(v1.sessions.s1.lastInjectedStep, 30);
    assert.equal(v1.sessions.s1.lastInjectedTurn, 7);
    assert.equal(v1.sessions.s1.lastInjectedAt, 123);
    assert.equal(v1.sessions.s1.pendingFailedReminder, false);
    assert.equal(v1.sessions.s1.acceptanceFailedWatermark, -1);
    assert.equal(v1.sessions.s1.lastPendingSignature, '');
    assert.equal(v1.sessions.s1.lastPendingChangeStep, 0);
    assert.equal(v1.sessions.s1.lastPendingChangeTurn, 0);
    assert.equal(v1.sessions.s1.closureEpisodeActive, false);
    const v2 = normalizeMilestoneReminderState({
        version: 2,
        sessions: {
            s1: {
                stepSeq: 50, lastInjectedStep: 40, lastInjectedTurn: 8, lastInjectedAt: 456,
                pendingReminder: { at: 7, step: 44, turn: 9 },
                pendingFailedReminder: true, acceptanceFailedWatermark: 3,
            },
        },
    });
    assert.equal(v2.version, 4);
    assert.equal(Object.hasOwn(v2.sessions.s1, 'pendingReminder'), false);
    assert.equal(v2.sessions.s1.stepSeq, 50);
    assert.equal(v2.sessions.s1.lastInjectedStep, 40);
    assert.equal(v2.sessions.s1.lastInjectedTurn, 8);
    assert.equal(v2.sessions.s1.lastInjectedAt, 456);
    assert.equal(v2.sessions.s1.pendingFailedReminder, true);
    assert.equal(v2.sessions.s1.acceptanceFailedWatermark, 3);
    const v3 = normalizeMilestoneReminderState({
        version: 3,
        sessions: { s1: { stepSeq: 60, lastInjectedStep: 50, lastInjectedTurn: 9, lastInjectedAt: 789, lastStaleAttemptStep: 49, readyPending: [], readyNotified: [] } },
    });
    assert.equal(v3.version, 4);
    assert.equal(v3.sessions.s1.lastPendingChangeTurn, 0);
    assert.equal(v3.sessions.s1.lastStaleAttemptTurn, 0);
    assert.equal(v3.sessions.s1.lastStaleAttemptStep, 49);
});

test('normalizeMilestoneReminderState：原型污染键 / 重复 key / 超长 / 坏字段归一化', () => {
    const raw = JSON.parse('{"version":4,"sessions":{"__proto__":{"x":1},"constructor":{"x":1},"prototype":{"x":1},"good":{"stepSeq":3,"lastInjectedStep":-1,"lastInjectedTurn":"bad","lastInjectedAt":null,"pendingFailedReminder":"yes","acceptanceFailedWatermark":1.5,"lastPendingSignature":"' + 'x'.repeat(300) + '","lastPendingChangeStep":-5,"lastPendingChangeTurn":2.9,"lastStaleAttemptStep":4,"lastStaleAttemptTurn":"7","closureEpisodeActive":1,"lastClosureAttemptStep":8,"lastClosureAttemptTurn":9}}}');
    const normalized = normalizeMilestoneReminderState(raw);
    assert.deepEqual(Object.keys(normalized.sessions), ['good'], '★ 原型污染键被跳过');
    assert.equal(Object.hasOwn(Object.prototype, 'x'), false);
    const good = normalized.sessions.good;
    assert.equal(good.stepSeq, 3);
    assert.equal(good.lastInjectedStep, 0, '负数归零');
    assert.equal(good.lastInjectedTurn, 0);
    assert.equal(good.lastInjectedAt, 0);
    assert.equal(good.pendingFailedReminder, false);
    assert.equal(good.acceptanceFailedWatermark, -1, '非整数水位回落 -1');
    assert.equal(Array.from(good.lastPendingSignature).length <= 128, true);
    assert.equal(good.lastPendingChangeStep, 0);
    assert.equal(good.lastPendingChangeTurn, 2.9, '非负有限 number 原样保留');
    assert.equal(good.lastStaleAttemptTurn, 0);
    assert.equal(good.closureEpisodeActive, false, '非 true 一律 false');
});

// ── 纯模块边界 ───────────────────────────────────────────────────────────────

test('纯模块：milestone-reminder.js 只 import ./rules.js 与 ./ledger.js；无 fs / 网络 / 子进程 / 模型调用', () => {
    const source = fs.readFileSync(path.join(MODULE_DIR, '..', 'src', 'milestone-reminder.js'), 'utf8');
    const imports = [...source.matchAll(/^\s*import\s+[^;]*?from\s+['"]([^'"]+)['"];?/gmu)].map((m) => m[1]);
    assert.deepEqual(imports, ['./rules.js', './ledger.js']);
    assert.equal(/node:fs|\bfs\.|child_process|fetch\(|process\.env/.test(source), false);
});
