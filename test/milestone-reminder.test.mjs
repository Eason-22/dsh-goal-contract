/**
 * 里程碑更新提醒（milestone-reminder）—— 纯逻辑模块测试。
 *
 * 覆盖（2026-12-19 复核方案 §4.1 / §4.2 / §4.4 / §6）：
 *   · 完成句词表 / 问句 / 否定 / 计划 / 将来 排除；
 *   · 共有实词线索算法（去停用词 + 泛词 + 话题词 / 拉丁标识符 / 中文二元）；
 *   · 正例全部命中、反例全部不命中（只凭泛词不命中）；
 *   · 未勾 / 已勾 / 已豁免 / 已结案 / 老式 acceptance / 无子项里程碑；
 *   · eligible：仅 active + started + 有未勾项 + 非待确认完成 + 非等你拍板；
 *   · 双冷却真值表（23/24 步、3/4 turn、从未注入不冷却、两条件 AND）；
 *   · 文案 B 逐字（不点名、不拼 milestoneId、旧硬断言与旧设计名字 0 残留）；
 *   · 未过提醒文案逐字；
 *   · 状态规整（v2 新字段、旧 v1 可读且默认无待发、坏形状降级、白名单键、非负有限数值）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    MILESTONE_COMPLETION_EN_MARKERS,
    MILESTONE_COMPLETION_MARKERS,
    MILESTONE_FAILED_REMINDER_HEADLINE,
    MILESTONE_FAILED_REMINDER_TEXT,
    MILESTONE_GENERIC_CLUES,
    MILESTONE_REMINDER_CLASS,
    MILESTONE_REMINDER_HEADLINE,
    MILESTONE_REMINDER_MIN_STEPS,
    MILESTONE_REMINDER_MIN_TURNS,
    MILESTONE_REMINDER_STATE_FILE,
    MILESTONE_REMINDER_STATE_VERSION,
    MILESTONE_REMINDER_TEXT,
    MILESTONE_SENTENCE_EXCLUDE_EN_WORDS,
    MILESTONE_SENTENCE_EXCLUDE_WORDS,
    collectPendingMilestoneItems,
    contentCluesOf,
    extractCompletionSentences,
    isMilestoneReminderEligible,
    matchPendingMilestones,
    milestoneReminderCoolingDown,
    milestoneReminderText,
    normalizeMilestoneReminderState,
} from '../src/milestone-reminder.js';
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

test('常量：类名 / 冷却阈值 / 状态文件名与版本 2 / 抬头与两份文案逐字', () => {
    assert.equal(MILESTONE_REMINDER_CLASS, 'milestone-reminder');
    assert.equal(MILESTONE_REMINDER_MIN_STEPS, 24);
    assert.equal(MILESTONE_REMINDER_MIN_TURNS, 4);
    assert.equal(MILESTONE_REMINDER_STATE_FILE, 'milestone-reminder.json');
    assert.equal(MILESTONE_REMINDER_STATE_VERSION, 2, '★ 状态版本升档到 2（旧 v1 可读）');
    assert.equal(MILESTONE_REMINDER_HEADLINE, '【里程碑更新提醒】');
    assert.equal(MILESTONE_FAILED_REMINDER_HEADLINE, '【里程碑未过提醒】');
    assert.equal(Array.from(COPY_B).length, 179, '★ 新版里程碑提醒文案共 179 个 Unicode 码点');
    assert.equal(MILESTONE_REMINDER_TEXT, COPY_B, '★ 里程碑提醒文案逐字等于新版文案 2');
    assert.equal(MILESTONE_FAILED_REMINDER_TEXT, FAILED_COPY, '★ 未过提醒文案逐字');
    assert.equal(MILESTONE_REMINDER_TEXT.includes(OLD_HARD_ASSERTION), false, '★ 不再出现旧硬断言');
    assert.equal(MILESTONE_REMINDER_TEXT.includes(OLD_ID_LABEL), false, '★ 不拼 milestoneId');
    assert.equal(MILESTONE_FAILED_REMINDER_TEXT.includes(OLD_HARD_ASSERTION), false);
    assert.ok(MILESTONE_COMPLETION_MARKERS.includes('已完成'));
    assert.ok(MILESTONE_COMPLETION_MARKERS.includes('上线成功'));
    assert.ok(MILESTONE_COMPLETION_MARKERS.includes('验收通过'), '★ 中文完成词新增「验收通过」');
    assert.ok(MILESTONE_SENTENCE_EXCLUDE_WORDS.includes('还没'));
    assert.ok(MILESTONE_SENTENCE_EXCLUDE_WORDS.includes('接下来'));
    assert.ok(MILESTONE_SENTENCE_EXCLUDE_WORDS.includes('未验收通过'), '★ 中文否定词新增「未验收通过」防反转');
    assert.ok(MILESTONE_COMPLETION_EN_MARKERS.includes('done'));
    assert.ok(MILESTONE_COMPLETION_EN_MARKERS.includes('all tests pass'));
    assert.ok(MILESTONE_COMPLETION_EN_MARKERS.includes('acceptance passed'));
    assert.ok(MILESTONE_COMPLETION_EN_MARKERS.includes('validated'));
    assert.ok(MILESTONE_SENTENCE_EXCLUDE_EN_WORDS.includes('not'));
    assert.ok(MILESTONE_SENTENCE_EXCLUDE_EN_WORDS.includes('still need'));
    assert.ok(MILESTONE_GENERIC_CLUES.includes('测试'));
    assert.ok(MILESTONE_GENERIC_CLUES.includes('全绿'));
    for (const generic of ['all', 'finished', 'completed', 'ready', 'checks']) {
        assert.ok(MILESTONE_GENERIC_CLUES.includes(generic), `★ 英文泛词 ${generic} 应进泛词表`);
    }
});

test('旧设计清理：MAX_ITEMS / TITLE_MAX / 截断与拼接函数 / 分数排序 / 旧硬断言在全仓 0 残留', () => {
    const source = fs.readFileSync(path.join(REPO_ROOT, 'src', 'milestone-reminder.js'), 'utf8');
    const indexSource = fs.readFileSync(path.join(REPO_ROOT, 'src', 'index.js'), 'utf8');
    const oldNames = [
        'MILESTONE_REMINDER_' + 'MAX_ITEMS',
        'MILESTONE_REMINDER_' + 'TITLE_MAX',
        'display' + 'TitleOf',
        'ids' + 'LabelOf',
    ];
    for (const name of oldNames) {
        assert.equal(source.includes(name), false, `★ 旧设计名字 ${name} 在 milestone-reminder.js 0 命中`);
        assert.equal(indexSource.includes(name), false, `★ 旧设计名字 ${name} 在 index.js 0 命中`);
    }
    const oldPhrases = [OLD_HARD_ASSERTION, '还没' + '勾选', '不自动勾选，也' + '不阻断', OLD_ID_LABEL];
    for (const phrase of oldPhrases) {
        assert.equal(source.includes(phrase), false, `★ 旧文案/旧拼接「${phrase}」0 残留`);
        assert.equal(indexSource.includes(phrase), false, `★ 旧文案/旧拼接「${phrase}」在 index.js 0 残留`);
    }
    assert.equal(source.includes('candidates.sort'), false, '★ 匹配结果不再按分数排序');
});

// ── 完成句切分与筛选 ─────────────────────────────────────────────────────────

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

// ── 共有实词线索 ─────────────────────────────────────────────────────────────

test('contentCluesOf：泛词被剔除；话题词 / 拉丁 / 中文二元去重并保序；虚字二元丢弃', () => {
    const title = contentCluesOf('里程碑更新提醒接入统一注入出口');
    assert.ok(title.includes('里程碑'), '★ 话题词保留');
    assert.ok(title.includes('注入'), '★ 话题词保留');
    assert.ok(title.includes('提醒'), '★ 中文二元实词保留');
    assert.ok(title.includes('统一'));
    assert.equal(title.includes('完成'), false);
    const generic = contentCluesOf('测试已全绿。验证通过，修复实现合并发布上线交付成功');
    for (const word of ['测试', '全绿', '通过', '验证', '修复', '实现', '合并', '发布', '上线', '交付', '成功', '已通过']) {
        assert.equal(generic.includes(word), false, `★ 泛词「${word}」不许作线索`);
    }
    const latin = contentCluesOf('修复 dist/client.js 构建产物不同步');
    assert.ok(latin.includes('distclientjs'), '★ 拉丁标识符小写归一（去标点）');
    assert.equal(latin.includes('修复'), false, '★ 修复是泛词');
    assert.deepEqual(contentCluesOf(''), []);
    assert.deepEqual(contentCluesOf(null), []);
    // 虚字二元不出现在线索里：「提醒已经接入」的「醒已」「已经」被丢弃。
    assert.equal(title.includes('醒已'), false);
    assert.equal(title.includes('已经'), false);
    // 去重保持首次出现顺序。
    const dup = contentCluesOf('面板面板面板');
    assert.equal(new Set(dup).size, dup.length, '★ 无重复线索');
    assert.equal(dup[0], '面板');
});

test('contentCluesOf：英文停用词与泛词不作线索（大小写不敏感）；The/this 不凑线索；中文二元线索不变', () => {
    const clues = contentCluesOf('The export report is done and all tests passed.');
    assert.ok(clues.includes('export'), '★ 英文实词保留');
    assert.ok(clues.includes('report'), '★ 英文实词保留');
    for (const stop of ['the', 'is', 'and', 'to', 'all', 'done', 'tests', 'passed', 'finished', 'completed', 'ready', 'checks']) {
        assert.equal(clues.includes(stop), false, `★ 英文停用词/泛词「${stop}」不许作线索`);
    }
    const upper = contentCluesOf('THE Export REPORT IS DONE');
    assert.ok(upper.includes('export'));
    assert.ok(upper.includes('report'));
    assert.equal(upper.includes('the'), false, '★ 英文停用词大小写不敏感（THE）');
    assert.equal(upper.includes('is'), false, '★ 英文停用词大小写不敏感（IS）');
    assert.equal(upper.includes('done'), false, '★ 英文泛词大小写不敏感（DONE）');
    assert.deepEqual(contentCluesOf('The this is to and for with by from that it'), [], '★ 纯英文停用词凑不出线索');
    assert.deepEqual(contentCluesOf('all finished completed ready checks'), [], '★ 英文泛词凑不出线索');
    assert.deepEqual(contentCluesOf('The export report is ready.'), ['export', 'report'], '★ The/is/ready 都不进线索');

    const zh = contentCluesOf('里程碑更新提醒接入统一注入出口');
    assert.ok(zh.includes('里程碑'));
    assert.ok(zh.includes('提醒'));
    assert.ok(zh.includes('统一'));
    assert.ok(zh.includes('注入'));
    assert.equal(zh.includes('已经'), false, '★ 中文二元虚字规则不变');
});

test('stripCueStopWords：句末英文停用词被剥离（Send it. / Nothing to do.）；小数 / 缩写 / 路径 / 文件名不被破坏', () => {
    const send = stripCueStopWords('Send it.');
    assert.equal(/\bit\b/u.test(send), false, '★ 句末停用词 it 必须剥掉');
    assert.equal(contentCluesOf('Send it.').includes('it'), false, '★ Send it. 不把 it 当线索');
    const nothing = stripCueStopWords('Nothing to do.');
    assert.equal(/\bdo\b/u.test(nothing), false, '★ 句末停用词 do 必须剥掉');
    assert.equal(contentCluesOf('Nothing to do.').includes('do'), false, '★ Nothing to do. 不把 do 当线索');
    assert.equal(contentCluesOf('Nothing to do.').includes('to'), false, '★ 句末附近停用词 to 也不作线索');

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
    assert.equal(contentCluesOf('今天的测试报告').includes('今天'), false);
});

// ── 正例 / 反例匹配 ──────────────────────────────────────────────────────────

test('matchPendingMilestones：正例全部命中对应未勾条目', () => {
    const cases = [
        {
            pending: { key: 'm1', kind: 'milestone', milestoneId: 'm1', acceptanceId: '', title: '里程碑更新提醒接入统一注入出口' },
            reply: '已完成：里程碑更新提醒已经接入统一注入出口。',
            expectAny: ['提醒', '注入', '出口'],
        },
        {
            pending: { key: 'm2', kind: 'milestone', milestoneId: 'm2', acceptanceId: '', title: '面板收成两列' },
            reply: '面板已经收成两列，已完成。',
            expectAny: ['面板', '收成', '两列'],
        },
        {
            pending: { key: 'm3/c1', kind: 'acceptance', milestoneId: 'm3', acceptanceId: 'c1', title: 'dist/client.js 的构建产物不同步问题已修复' },
            reply: 'dist/client.js 的构建产物不同步问题已修复。',
            expectAny: ['distclientjs', '构建', '产物', '同步'],
        },
        {
            pending: { key: 'm1/a1', kind: 'acceptance', milestoneId: 'm1', acceptanceId: 'a1', title: '里程碑更新提醒' },
            reply: '里程碑更新提醒已实现。',
            expectAny: ['提醒'],
        },
    ];
    for (const one of cases) {
        const matches = matchPendingMilestones({ replyText: one.reply, pending: [one.pending] });
        assert.equal(matches.length, 1, `★ 应命中：${one.pending.title}`);
        assert.equal(matches[0].key, one.pending.key);
        assert.equal(matches[0].sentence, one.reply);
        assert.ok(matches[0].sharedClues.length >= 1, '★ 至少一条共有实词线索');
        assert.ok(one.expectAny.some((clue) => matches[0].sharedClues.includes(clue)),
            `★ 共享线索应包含实际实词 ${JSON.stringify(one.expectAny)}：${JSON.stringify(matches[0].sharedClues)}`);
        for (const clue of matches[0].sharedClues) {
            assert.ok(Array.from(clue).length >= 2, '★ 每个线索至少 2 码点');
            assert.equal(MILESTONE_GENERIC_CLUES.includes(clue.toLowerCase()), false, `★ 共享线索不许是泛词：${clue}`);
        }
    }
});

test('matchPendingMilestones：反例全部不命中（泛词 / 无共有实词 / 问句 / 否定 / 计划）', () => {
    const pending = { key: 'm1', kind: 'milestone', milestoneId: 'm1', acceptanceId: '', title: '运行 node --test test/ 全绿' };
    assert.deepEqual(matchPendingMilestones({ replyText: '测试已全绿。', pending: [pending] }), [], '★ 只有泛词/完成表达不命中');
    const panel = { key: 'm2', kind: 'milestone', milestoneId: 'm2', acceptanceId: '', title: '面板收成两列' };
    for (const reply of [
        '已完成。', '都做完了。', '已完成：面板收成两列？', '面板收成两列完成了吗？',
        '还没有完成：面板收成两列。', '面板收成两列的验证未通过。',
        '接下来完成面板收成两列。', '已经修好了接口，还要继续补面板收成两列。',
    ]) {
        assert.deepEqual(matchPendingMilestones({ replyText: reply, pending: [panel] }), [], `★ 反例不命中：${reply}`);
    }
    assert.deepEqual(matchPendingMilestones({ replyText: '', pending: [panel] }), []);
    assert.deepEqual(matchPendingMilestones({ replyText: '面板收成两列已完成。', pending: [] }), []);
    assert.deepEqual(matchPendingMilestones(), []);
    assert.deepEqual(matchPendingMilestones({ replyText: '面板收成两列已完成。', pending: [null, 3, {}] }), []);
});

test('matchPendingMilestones：英文完成句 × 共有实词线索命中；只有泛词/反例不命中', () => {
    const pending = [
        { key: 'm1', kind: 'milestone', milestoneId: 'm1', acceptanceId: '', title: 'Export report' },
        { key: 'm2', kind: 'milestone', milestoneId: 'm2', acceptanceId: '', title: '面板收成两列' },
    ];
    const matches = matchPendingMilestones({
        replyText: 'The export report is done. The acceptance tests passed.',
        pending,
    });
    assert.equal(matches.length, 1);
    assert.equal(matches[0].key, 'm1');
    assert.equal(matches[0].sentence, 'The export report is done.');
    assert.ok(matches[0].sharedClues.includes('export'));
    assert.ok(matches[0].sharedClues.includes('report'));
    for (const clue of matches[0].sharedClues) {
        for (const stop of ['the', 'is', 'to', 'and', 'all', 'done', 'tests', 'passed', 'acceptance', 'finished', 'completed', 'ready', 'checks']) {
            assert.notEqual(clue, stop, `★ 共有线索不许是停用词/泛词：${clue}`);
        }
    }
    const acceptanceMatch = matchPendingMilestones({
        replyText: 'The acceptance tests passed for the export report.',
        pending: [pending[0]],
    });
    assert.equal(acceptanceMatch.length, 1, '★ 英文验收通过 + 共有实词线索命中');
    assert.ok(acceptanceMatch[0].sharedClues.includes('export'));
    assert.ok(acceptanceMatch[0].sharedClues.includes('report'));
    assert.deepEqual(matchPendingMilestones({
        replyText: 'All tests passed. Acceptance passed. Done.',
        pending: [pending[0]],
    }), [], '★ 英文只有泛词 / 完成词、没有共有实词线索不命中');
    for (const reply of [
        'The export report has not passed yet.',
        'I will fix the export report next, so it is not done.',
        'The export report is done?',
        'Should I say the export report is done.',
        'Done.',
        'All tests passed.',
    ]) {
        assert.deepEqual(matchPendingMilestones({ replyText: reply, pending: [pending[0]] }), [], `★ 英文反例不命中：${reply}`);
    }
    // 中文旧行为仍成立（只有泛词不命中）。
    assert.deepEqual(matchPendingMilestones({ replyText: '测试已全绿。', pending: [pending[1]] }), []);
});

test('matchPendingMilestones：只回答哪些未勾项命中，按 pending 原顺序全部返回，不排序不截断', () => {
    const pending = [
        { key: 'm1', kind: 'milestone', milestoneId: 'm1', acceptanceId: '', title: '面板收成两列' },
        { key: 'm2', kind: 'milestone', milestoneId: 'm2', acceptanceId: '', title: '里程碑更新提醒接入统一注入出口' },
        { key: 'm3', kind: 'milestone', milestoneId: 'm3', acceptanceId: '', title: '面板收成两列并更新提醒' },
    ];
    const reply = '已完成：里程碑更新提醒已经接入统一注入出口。\n面板已经收成两列，已完成。';
    const matches = matchPendingMilestones({ replyText: reply, pending });
    assert.equal(matches.length, 3, '★ 全部命中项都返回（不再截断前 2 条）');
    assert.deepEqual(matches.map((one) => one.key), ['m1', 'm2', 'm3'], '★ 保持 pending 原顺序（不按分数排序）');
    for (const one of matches) {
        assert.equal(Object.prototype.hasOwnProperty.call(one, 'score'), false, '★ 不再带 score 字段');
        assert.ok(Array.isArray(one.sharedClues) && one.sharedClues.length >= 1);
    }
    // 同一 pending 被两句命中时只保留共有线索更多的那一句。
    const same = [
        { key: 'm1', kind: 'milestone', milestoneId: 'm1', acceptanceId: '', title: '面板收成两列' },
    ];
    const best = matchPendingMilestones({
        replyText: '面板改动已做完。\n面板已经收成两列，已完成。',
        pending: same,
    });
    assert.equal(best.length, 1);
    assert.equal(best[0].sentence, '面板已经收成两列，已完成。');
    // 结果对象字段形状。
    for (const key of ['key', 'kind', 'milestoneId', 'acceptanceId', 'title', 'sentence', 'sharedClues']) {
        assert.ok(Object.prototype.hasOwnProperty.call(best[0], key), `★ 命中对象带 ${key}`);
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

test('isMilestoneReminderEligible：仅 active + started + 有待提醒项 + 非待确认完成 + 非等你拍板', () => {
    assert.equal(isMilestoneReminderEligible(CANONICAL, [DECLARE]), true, '★ 活跃且有待提醒项 ⇒ 可评估');
    assert.equal(isMilestoneReminderEligible(null, [DECLARE]), false, '★ 无契约不评估');
    assert.equal(isMilestoneReminderEligible(CANONICAL, []), false, '★ 没声明过目标（started=false）不评估');
    assert.equal(isMilestoneReminderEligible(CANONICAL, [DECLARE, { kind: 'pause', state: 'paused', reason: '歇会儿' }]), false, '★ paused 不评估');
    assert.equal(isMilestoneReminderEligible(CANONICAL, [{ ...DECLARE, state: 'paused' }]), false, '★ 状态不是 active 不评估');
    assert.equal(isMilestoneReminderEligible(CANONICAL, [DECLARE, { kind: 'complete', reason: '完成' }]), false, '★ complete 不评估');
    assert.equal(isMilestoneReminderEligible(CANONICAL, [DECLARE, { kind: 'complete-requested', request: { status: 'pending' }, reason: '申请完成' }]), false, '★ 等你确认完成不评估');
    assert.equal(isMilestoneReminderEligible(CANONICAL, [DECLARE, { kind: 'pause', state: 'paused', reason: '等你拍板：界面只能人来定' }]), false, '★ 等你拍板不评估');
    // 全部勾完 ⇒ 无 pending ⇒ 不评估。
    const all = [
        DECLARE,
        acceptAcceptance('里程碑更新提醒接入统一注入出口', 'a1', '里程碑更新提醒'),
        { kind: 'accept', revision: 1, at: 2100, from: CANONICAL, to: CANONICAL, reason: '勾 m2', by: 'model', accept: { index: 0, text: '面板收成两列', checked: true, evidence: 'e', exitCode: 0 } },
        acceptAcceptance('修复 dist/client.js 构建产物不同步', 'c1', 'dist/client.js 的构建产物不同步问题已修复'),
    ];
    assert.equal(isMilestoneReminderEligible(CANONICAL, all), false, '★ 无 pending 不评估');
});

test('isMilestoneReminderEligible：complete-requested(pending) 之后 amend / declare ⇒ 旧申请作废，恢复可评估', () => {
    // ★ 2026-12-18 修复②：amend 换新目标后，旧目标上的 pending 完成申请不再挡住里程碑提醒。
    const pendingCompletion = {
        kind: 'complete-requested',
        revision: 1,
        at: 2500,
        by: 'model',
        reason: '申请完成',
        request: { status: 'pending', reason: '申请完成', summary: '旧目标做完了' },
    };
    const amend = {
        kind: 'amend',
        revision: 2,
        at: 3000,
        from: CANONICAL,
        to: CANONICAL,
        reason: '修订目标：换新目标',
        by: 'user',
    };
    const declareAgain = { ...DECLARE, at: 3000, revision: 2, reason: '重新声明目标' };
    assert.equal(isMilestoneReminderEligible(CANONICAL, [DECLARE, pendingCompletion]), false, '★ 修订前旧申请 pending ⇒ 不评估');
    assert.equal(
        isMilestoneReminderEligible(CANONICAL, [DECLARE, pendingCompletion, amend]),
        true,
        '★★ amend 后旧申请作废 ⇒ 含未勾验收的 active 目标恢复可评估',
    );
    assert.equal(
        isMilestoneReminderEligible(CANONICAL, [DECLARE, pendingCompletion, declareAgain]),
        true,
        '★ declare 后旧申请同样作废',
    );
    // 修订后如果又有一条新的 pending 申请，仍应挡住提醒（不是把判断整个删掉）。
    const newPending = { ...pendingCompletion, at: 4000, request: { status: 'pending', reason: '新目标申请完成' } };
    assert.equal(
        isMilestoneReminderEligible(CANONICAL, [DECLARE, pendingCompletion, amend, newPending]),
        false,
        '★ 修订后的新 pending 申请仍挡住里程碑提醒',
    );
});

// ── 双冷却真值表 ─────────────────────────────────────────────────────────────

test('milestoneReminderCoolingDown：步 23 挡 / 24 放行；turn 3 挡 / 4 放行；两条件 AND', () => {
    const base = { lastInjectedStep: 100, lastInjectedTurn: 10 };
    const rows = [
        [123, 20, true],   // 23 步 < 24
        [124, 20, false],  // 24 步且 turn 差 10
        [200, 13, true],   // turn 差 3 < 4
        [200, 14, false],  // turn 差 4 且步差 100
        [123, 13, true],   // 两个都不够
        [100, 10, true],   // 刚注入
    ];
    for (const [currentStep, currentTurn, expected] of rows) {
        assert.equal(
            milestoneReminderCoolingDown({ ...base, currentStep, currentTurn }),
            expected,
            `★ (${currentStep}, ${currentTurn}) 冷却应为 ${expected}`,
        );
    }
    assert.equal(milestoneReminderCoolingDown({ lastInjectedStep: 0, lastInjectedTurn: 10, currentStep: 101, currentTurn: 11 }), false, '★ 从未注入不冷却');
    assert.equal(milestoneReminderCoolingDown({ lastInjectedStep: 100, lastInjectedTurn: 0, currentStep: 101, currentTurn: 11 }), false, '★ 从未注入不冷却');
    assert.equal(milestoneReminderCoolingDown({}), false);
    assert.equal(milestoneReminderCoolingDown(), false);
    // 两条件同时满足才放行。
    assert.equal(milestoneReminderCoolingDown({ lastInjectedStep: 10, lastInjectedTurn: 2, currentStep: 34, currentTurn: 5 }), true, '★ 步够 turn 差 3 仍挡');
    assert.equal(milestoneReminderCoolingDown({ lastInjectedStep: 10, lastInjectedTurn: 2, currentStep: 33, currentTurn: 6 }), true, '★ turn 够 步差 23 仍挡');
    assert.equal(milestoneReminderCoolingDown({ lastInjectedStep: 10, lastInjectedTurn: 2, currentStep: 34, currentTurn: 6 }), false, '★ 步差 24 且 turn 差 4 放行');
    // 上次在 t 注入：t+1/t+2/t+3 不可，t+4 最早（前提步差也够）。
    for (const turn of [11, 12, 13]) {
        assert.equal(milestoneReminderCoolingDown({ lastInjectedStep: 100, lastInjectedTurn: 10, currentStep: 500, currentTurn: turn }), true, `★ t+${turn - 10} 不注入`);
    }
    assert.equal(milestoneReminderCoolingDown({ lastInjectedStep: 100, lastInjectedTurn: 10, currentStep: 500, currentTurn: 14 }), false, '★ t+4 可注入');
});

// ── 文案逐字 ─────────────────────────────────────────────────────────────────

const item1 = { key: 'm1', kind: 'milestone', milestoneId: 'm1', acceptanceId: '', title: '面板收成两列' };
const item2 = { key: 'm2/a1', kind: 'acceptance', milestoneId: 'm2', acceptanceId: 'a1', title: '核验导出报表' };

test('milestoneReminderText：命中 1 条 / 2 条 / 多条都逐字等于文案 B，不点名、不拼 milestoneId；空 → 空串', () => {
    assert.equal(milestoneReminderText([item1]), COPY_B);
    assert.equal(milestoneReminderText([item1, item2]), COPY_B);
    const three = milestoneReminderText([item1, item2, { key: 'm3', kind: 'milestone', milestoneId: 'm3', acceptanceId: '', title: '第三项' }]);
    assert.equal(three, COPY_B, '★ 多条命中仍只发同一份软文案');
    for (const text of [milestoneReminderText([item1]), milestoneReminderText([item1, item2])]) {
        assert.equal(text.includes('面板收成两列'), false, '★ 不点名条目');
        assert.equal(text.includes('核验导出报表'), false, '★ 不点名验收条目');
        assert.equal(text.includes(OLD_ID_LABEL), false, '★ 不拼 milestoneId');
        assert.equal(text.includes('acceptanceId'), false, '★ 不拼 acceptanceId');
        assert.equal(text.includes('第三项'), false);
    }
    assert.equal(milestoneReminderText([]), '');
    assert.equal(milestoneReminderText(null), '');
    assert.equal(milestoneReminderText(), '');
    assert.equal(milestoneReminderText([null, 3, {}]), '', '★ 没有有效命中对象 → 空串');
});

test('文案 B：逐字为新版文案 2（179 码点；自己判断 / 及时 list 查看未勾项 / accept 提交验收 / 不要把里程碑留到最后一次性勾选）', () => {
    assert.ok(COPY_B.startsWith('【里程碑更新提醒】检测到可能有工作事项已经完成了。请你自己判断：'));
    assert.ok(COPY_B.includes('就及时用 goal_milestone(action:"list") 查看未勾项'));
    assert.ok(COPY_B.includes('goal_milestone（action:"accept"，milestoneId、证据按实际填）提交验收'));
    assert.ok(COPY_B.includes('坚决不要把里程碑都留到最后再一次性勾选——那样用户完全看不清你的进度。'));
    assert.equal(Array.from(MILESTONE_REMINDER_TEXT).length, 179, '★ 新版文案逐字 179 个 Unicode 码点');
    assert.ok(FAILED_COPY.startsWith('【里程碑未过提醒】你刚才的验收没有通过（被拒或未评审），那些里程碑还不算完成。'));
    assert.ok(FAILED_COPY.includes('goal_milestone(action:"list") 看未勾项：能补证的继续补证'));
    assert.ok(FAILED_COPY.includes('不要把没过的说成已完成。'));
});

// ── 状态规整 ─────────────────────────────────────────────────────────────────

test('normalizeMilestoneReminderState：白名单键；坏形状降级；旧 pendingReminder 被忽略丢弃、不恢复待发', () => {
    assert.deepEqual(normalizeMilestoneReminderState(null), { version: 2, sessions: {} });
    assert.deepEqual(normalizeMilestoneReminderState([]), { version: 2, sessions: {} });
    assert.deepEqual(normalizeMilestoneReminderState('x'), { version: 2, sessions: {} });
    assert.deepEqual(normalizeMilestoneReminderState({ sessions: [] }), { version: 2, sessions: {} });
    assert.deepEqual(normalizeMilestoneReminderState({ sessions: { a: 3 } }), { version: 2, sessions: {} });
    const normalized = normalizeMilestoneReminderState({
        version: 99,
        extra: true,
        sessions: {
            s1: {
                stepSeq: 12, lastInjectedStep: 10, lastInjectedTurn: 4, lastInjectedAt: 1234,
                pendingReminder: { at: 99, step: 11, turn: 3 },
                pendingFailedReminder: true,
                acceptanceFailedWatermark: 2,
                evil: 'drop', __proto__: { polluted: true },
            },
            s2: {
                stepSeq: -5, lastInjectedStep: 'abc', lastInjectedTurn: NaN, lastInjectedAt: Infinity,
                pendingReminder: 'bad', pendingFailedReminder: 'yes', acceptanceFailedWatermark: -9,
            },
            s3: null,
            __proto__: { x: 1 },
        },
    });
    assert.equal(normalized.version, 2, '★ 版本保持 2');
    assert.equal(normalized.extra, undefined);
    assert.deepEqual(Object.keys(normalized.sessions).sort(), ['s1', 's2'], '★ 只保留正常会话对象');
    assert.deepEqual(
        Object.keys(normalized.sessions.s1).sort(),
        ['acceptanceFailedWatermark', 'lastInjectedAt', 'lastInjectedStep', 'lastInjectedTurn', 'pendingFailedReminder', 'stepSeq'],
        '★ 只保留白名单键（旧待发键已不在其中）',
    );
    assert.equal(Object.prototype.hasOwnProperty.call(normalized.sessions.s1, 'pendingReminder'), false, '★ 旧 v2 的 pendingReminder 被忽略丢弃');
    assert.equal('pendingReminder' in normalized.sessions.s1, false, '★ 返回对象不含旧待发键');
    assert.equal(Object.prototype.hasOwnProperty.call(normalized.sessions.s2, 'pendingReminder'), false, '★ 坏形状的 pendingReminder 同样被丢弃');
    assert.equal(normalized.sessions.s1.evil, undefined);
    assert.equal(normalized.sessions.s1.stepSeq, 12);
    assert.equal(normalized.sessions.s1.pendingFailedReminder, true);
    assert.equal(normalized.sessions.s1.acceptanceFailedWatermark, 2);
    assert.deepEqual(normalized.sessions.s2, {
        stepSeq: 0, lastInjectedStep: 0, lastInjectedTurn: 0, lastInjectedAt: 0,
        pendingFailedReminder: false, acceptanceFailedWatermark: -1,
    });
    assert.equal(Object.prototype.polluted, undefined);

    // 旧 v1 / v2 状态即使带 pendingReminder 也读得进：其它字段保留，旧待发不恢复、不出现在归一化结果里。
    const legacy = normalizeMilestoneReminderState({
        version: 1,
        sessions: { old: { stepSeq: 50, lastInjectedStep: 24, lastInjectedTurn: 2, lastInjectedAt: 777 } },
    });
    assert.equal(legacy.version, 2);
    assert.equal(Object.prototype.hasOwnProperty.call(legacy.sessions.old, 'pendingReminder'), false, '★ 旧 v1 归一化不引入待发键');
    assert.deepEqual(legacy.sessions.old, {
        stepSeq: 50, lastInjectedStep: 24, lastInjectedTurn: 2, lastInjectedAt: 777,
        pendingFailedReminder: false, acceptanceFailedWatermark: -1,
    }, '★ 旧 v1 可读且没有待发字段');
    const legacyPending = normalizeMilestoneReminderState({
        version: 2,
        sessions: {
            old: {
                stepSeq: 80, lastInjectedStep: 70, lastInjectedTurn: 9, lastInjectedAt: 4321,
                pendingReminder: { at: 5000, step: 81, turn: 10 },
                pendingFailedReminder: true, acceptanceFailedWatermark: 3,
            },
        },
    });
    assert.equal(Object.prototype.hasOwnProperty.call(legacyPending.sessions.old, 'pendingReminder'), false, '★ 旧 v2 带 pendingReminder 也不出现在归一化结果');
    assert.deepEqual(legacyPending.sessions.old, {
        stepSeq: 80, lastInjectedStep: 70, lastInjectedTurn: 9, lastInjectedAt: 4321,
        pendingFailedReminder: true, acceptanceFailedWatermark: 3,
    }, '★ 旧 v2 其它字段保留，待发被丢弃且不会恢复');
    assert.deepEqual(normalizeMilestoneReminderState(legacyPending), legacyPending, '★ 再归一化不会长出待发键');
});
