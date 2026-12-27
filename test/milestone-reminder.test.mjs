/**
 * 里程碑更新提醒（milestone-reminder）—— 纯逻辑模块测试。
 *
 * 覆盖（B+C 计划，状态 v3）：
 *   · 旧导出兼容回归：完成句词表 / 问句 / 否定 / 计划 / 将来 排除、eligible、旧 24 步 / 4 turn 冷却真值表、
 *     旧固定 179 字文案逐字（仅导出兼容，不再驱动运行层）、未过提醒文案逐字；
 *   · 旧按条共有实词匹配机制（函数 / 泛词表 / 内容词辅助）已彻底删除，全仓 src / test / scripts 0 残留；
 *   · 新常量值（4 步 nudge 冷却 / 16 步陈旧 / 120 码点进度行 / 800 码点兜底 / 跟踪上限 100）；
 *   · milestoneNudgeCoolingDown：从未注入 / 坏值 / 3 vs 4 步边界；
 *   · milestoneStaleDue：15 vs 16 步、lastInjectedStep / lastStaleAttemptStep 各自挡住、lastPendingChangeStep 0；
 *   · milestoneProgressFingerprint：不 eligible 为空 / 确定性 / 对未勾集合、标题、就绪状态、任务签名敏感 / 不看步号时间；
 *   · buildMilestoneProgressLine：不 eligible 空形状、单行、≤120 码点（长标题 / emoji / 就绪极限）、必含项、不截断计数与 key；
 *   · buildMilestoneStaleReminder：抬头、说明、未勾清单、≤5 条、超过提示、ready 标记仅 ready、标题 ≤40 码点、≤800 码点、空 → ''；
 *   · planMilestoneReminderStep：首次 ready、已 reminded 不再动作、冷却中 pending 保留、冷却后提醒、签名变化再提醒、
 *     目标不再 ready 移除、readiness 优先于 stale、陈旧到期与清单变化重置、进度按回合 / 指纹、actions 顺序、不 eligible 清状态、
 *     不改入参、序列化安全；
 *   · commitMilestoneReminderAction：injected / suppressed / false 三态对四类字段的影响、进度不更新 lastInjected、纯函数；
 *   · normalizeMilestoneReminderState：v3 字段、旧 v1 / v2 → v3、坏形状、原型键、重复 key、上限、忽略 pendingReminder、幂等、JSON 可序列化；
 *   · 父里程碑节点口径（唯一口径）：进度行 readyCount / 下一项就绪标记只数本身就是未勾项（collectPendingMilestoneItems）的 ready 项，
 *     带未勾子项的父里程碑节点 m1 不计入、不把子验收标成 ready；指纹仍含所有有效 ready 项；planner 就绪集 / 提醒仍含父节点
 *     （父节点就绪只代表该节点自身，不代表未勾子验收达标；提醒正文由 index 用 buildTaskReadinessNotice 生成，不得说整个里程碑完成）；
 *   · 已知低危边界（t5 审计 F3 / F4，只登记不修，正常 key 不受影响；详见 docs/requirements-reminder-bc-20261226.md §5.2.3 末）：
 *     F3 stale 的 [已达标·待确认] 标记按 raw.key.trim() 比对 readyKeys，而清单行 key 经 singleLine 折叠内部空白 / 换行——
 *        含内部空白或换行的病态 key 在 readyKeys 取折叠后的展示形态（或两侧空白形态不一致）时不命中标记；
 *     F4 ready key 在 currentReadyTargets 截到 80 码点而 pendingItems 的 key 不截——>80 码点的病态 key 不计入进度行 readyCount；
 *   · 无 IO：纯模块不 import fs / node:fs / 其它模块（仅 rules.js 与 ledger.js）。
 *
 * 注意：本文件只用字符串拼接写旧设计名字，避免自己命中「旧符号全仓 0 残留」扫描。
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
    MILESTONE_NUDGE_MIN_STEPS,
    MILESTONE_PROGRESS_LINE_HEADLINE,
    MILESTONE_PROGRESS_LINE_MAX_CODEPOINTS,
    MILESTONE_READY_TRACK_LIMIT,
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
    MILESTONE_STALE_REMINDER_HEADLINE,
    MILESTONE_STALE_REMINDER_MAX_CODEPOINTS,
    MILESTONE_STALE_REMINDER_MAX_ITEMS,
    buildMilestoneProgressLine,
    buildMilestoneStaleReminder,
    collectPendingMilestoneItems,
    commitMilestoneReminderAction,
    extractCompletionSentences,
    isMilestoneReminderEligible,
    milestoneNudgeCoolingDown,
    milestoneProgressFingerprint,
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

test('常量：类名 / 旧冷却阈值（兼容保留）/ 状态文件名与版本 3 / 新常量值 / 抬头与两份旧文案逐字', () => {
    assert.equal(MILESTONE_REMINDER_CLASS, 'milestone-reminder');
    assert.equal(MILESTONE_REMINDER_MIN_STEPS, 24, '★ 旧 24 步常量仅兼容保留');
    assert.equal(MILESTONE_REMINDER_MIN_TURNS, 4, '★ 旧 4 turn 常量仅兼容保留');
    assert.equal(MILESTONE_REMINDER_STATE_FILE, 'milestone-reminder.json');
    assert.equal(MILESTONE_REMINDER_STATE_VERSION, 3, '★ 状态版本升档到 3（旧 v1 / v2 可读）');
    assert.equal(MILESTONE_REMINDER_HEADLINE, '【里程碑更新提醒】');
    assert.equal(MILESTONE_FAILED_REMINDER_HEADLINE, '【里程碑未过提醒】');
    // ── 新常量（§5.2.2 冻结值）──
    assert.equal(MILESTONE_NUDGE_MIN_STEPS, 4);
    assert.equal(MILESTONE_STALE_MIN_STEPS, 16);
    assert.equal(MILESTONE_PROGRESS_LINE_MAX_CODEPOINTS, 120);
    assert.equal(MILESTONE_PROGRESS_LINE_HEADLINE, '【目标进度】');
    assert.equal(MILESTONE_STALE_REMINDER_HEADLINE, '【里程碑更新提醒·兜底】');
    assert.equal(MILESTONE_STALE_REMINDER_MAX_ITEMS, 5);
    assert.equal(MILESTONE_STALE_REMINDER_MAX_CODEPOINTS, 800);
    assert.equal(MILESTONE_READY_TRACK_LIMIT, 100);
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

    // 0.5.8 方案 A：按条共有实词匹配整条链路删除（函数 / 泛词表 / 仅供它使用的内容词辅助）。
    // 名字用拼接字面量，避免本测试文件自己命中。
    const removedNames = [
        'matchPending' + 'Milestones',
        'content' + 'CluesOf',
        'MILESTONE_' + 'GENERIC_CLUES',
        'CJK_' + 'FUNCTION_CHARS',
        'GENERIC_' + 'SET',
        'GENERIC_' + 'BY_LENGTH',
    ];
    for (const name of removedNames) {
        assert.equal(Object.hasOwn(milestoneReminderModule, name), false, `★ 模块不再导出 ${name}`);
    }
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return walk(full);
        return /\.(?:m?js)$/u.test(entry.name) ? [full] : [];
    });
    const scannedFiles = ['src', 'test', 'scripts'].flatMap((rel) => walk(path.join(REPO_ROOT, rel)));
    assert.ok(scannedFiles.length > 0, '★ 扫描范围非空');
    for (const file of scannedFiles) {
        const text = fs.readFileSync(file, 'utf8');
        for (const name of removedNames) {
            assert.equal(text.includes(name), false, `★ 旧按条匹配符号 ${name} 在 ${path.relative(REPO_ROOT, file)} 0 残留`);
        }
    }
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

test('milestoneReminderText：未勾项数组 1 条 / 2 条 / 多条都逐字等于文案 B，不点名、不拼 milestoneId；空 → 空串', () => {
    assert.equal(milestoneReminderText([item1]), COPY_B);
    assert.equal(milestoneReminderText([item1, item2]), COPY_B);
    const three = milestoneReminderText([item1, item2, { key: 'm3', kind: 'milestone', milestoneId: 'm3', acceptanceId: '', title: '第三项' }]);
    assert.equal(three, COPY_B, '★ 多条未勾项仍只发同一份软文案');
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
    assert.equal(milestoneReminderText([null, 3, {}]), '', '★ 没有有效未勾项对象 → 空串');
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

const DEFAULT_V3_ENTRY = {
    stepSeq: 0, lastInjectedStep: 0, lastInjectedTurn: 0, lastInjectedAt: 0,
    pendingFailedReminder: false, acceptanceFailedWatermark: -1,
    lastProgressFingerprint: '', lastProgressTurn: 0, lastProgressAt: 0,
    lastPendingSignature: '', lastPendingChangeStep: 0, lastStaleAttemptStep: 0,
    readyPending: [], readyNotified: [],
};

test('normalizeMilestoneReminderState：坏形状一律降级为 {version:3, sessions:{}}，不抛错', () => {
    for (const bad of [null, undefined, [], 'x', 3, true, { sessions: [] }, { sessions: 'bad' }, { sessions: null }, { sessions: { a: 3 } }]) {
        assert.deepEqual(normalizeMilestoneReminderState(bad), { version: 3, sessions: {} }, `★ 坏输入 ${JSON.stringify(bad)} 降级为空 v3 状态`);
    }
});

test('normalizeMilestoneReminderState：v3 白名单键与字段顺序；旧 pendingReminder / 未知字段丢弃不恢复', () => {
    const normalized = normalizeMilestoneReminderState({
        version: 99,
        extra: true,
        sessions: {
            s1: {
                stepSeq: 12, lastInjectedStep: 10, lastInjectedTurn: 4, lastInjectedAt: 1234,
                pendingReminder: { at: 99, step: 11, turn: 3 },
                pendingFailedReminder: true,
                acceptanceFailedWatermark: 2,
                lastProgressFingerprint: 'fp1:abc', lastProgressTurn: 3, lastProgressAt: 2222,
                lastPendingSignature: 'ps1:xyz', lastPendingChangeStep: 7, lastStaleAttemptStep: 8,
                readyPending: [{ key: 'm1', taskIds: 't2,t4', sinceStep: 5 }],
                readyNotified: [{ key: 'm2', taskIds: 't3', at: 1700000000000 }],
                evil: 'drop',
            },
            s2: {
                stepSeq: -5, lastInjectedStep: 'abc', lastInjectedTurn: NaN, lastInjectedAt: Infinity,
                pendingReminder: 'bad', pendingFailedReminder: 'yes', acceptanceFailedWatermark: -9,
                lastProgressFingerprint: 42, lastProgressTurn: -1, lastProgressAt: '99',
                lastPendingSignature: { bad: true }, lastPendingChangeStep: -2, lastStaleAttemptStep: 'x',
                readyPending: 'bad', readyNotified: { key: 'm1' },
            },
            s3: null,
        },
    });
    assert.equal(normalized.version, 3, '★ 输出版本一律为 3');
    assert.equal(normalized.extra, undefined);
    assert.deepEqual(Object.keys(normalized.sessions), ['s1', 's2'], '★ 只保留正常会话对象');
    assert.deepEqual(Object.keys(normalized.sessions.s1), [
        'stepSeq', 'lastInjectedStep', 'lastInjectedTurn', 'lastInjectedAt', 'pendingFailedReminder', 'acceptanceFailedWatermark',
        'lastProgressFingerprint', 'lastProgressTurn', 'lastProgressAt',
        'lastPendingSignature', 'lastPendingChangeStep', 'lastStaleAttemptStep', 'readyPending', 'readyNotified',
    ], '★ 只保留 v3 白名单键且顺序固定');
    assert.equal(Object.prototype.hasOwnProperty.call(normalized.sessions.s1, 'pendingReminder'), false, '★ 旧 pendingReminder 被忽略丢弃');
    assert.equal('pendingReminder' in normalized.sessions.s1, false, '★ 返回对象不含旧待发键');
    assert.equal(Object.prototype.hasOwnProperty.call(normalized.sessions.s2, 'pendingReminder'), false, '★ 坏形状的 pendingReminder 同样被丢弃');
    assert.equal(normalized.sessions.s1.evil, undefined);
    assert.deepEqual(normalized.sessions.s1, {
        stepSeq: 12, lastInjectedStep: 10, lastInjectedTurn: 4, lastInjectedAt: 1234,
        pendingFailedReminder: true, acceptanceFailedWatermark: 2,
        lastProgressFingerprint: 'fp1:abc', lastProgressTurn: 3, lastProgressAt: 2222,
        lastPendingSignature: 'ps1:xyz', lastPendingChangeStep: 7, lastStaleAttemptStep: 8,
        readyPending: [{ key: 'm1', taskIds: 't2,t4', sinceStep: 5 }],
        readyNotified: [{ key: 'm2', taskIds: 't3', at: 1700000000000 }],
    });
    assert.deepEqual(normalized.sessions.s2, DEFAULT_V3_ENTRY, '★ 坏值：数值非负有限以外 → 0；非字符串 → \'\'；非布尔 true → false；非数组 → []');
    assert.equal(normalized.sessions.s2.acceptanceFailedWatermark, -1);

    // 只认非负有限「数字」与整数的水位；字符串数字不偷换。
    const strict = normalizeMilestoneReminderState({ sessions: { a: { stepSeq: '12', acceptanceFailedWatermark: 1.5, pendingFailedReminder: 1 } } });
    assert.equal(strict.sessions.a.stepSeq, 0);
    assert.equal(strict.sessions.a.acceptanceFailedWatermark, -1, '★ 水位仅整数 >=0，否则 -1');
    assert.equal(strict.sessions.a.pendingFailedReminder, false, '★ 布尔仅 === true');
    const watermarkZero = normalizeMilestoneReminderState({ sessions: { a: { acceptanceFailedWatermark: 0 } } });
    assert.equal(watermarkZero.sessions.a.acceptanceFailedWatermark, 0, '★ 水位 0 是有效整数');
});

test('normalizeMilestoneReminderState：原型污染键 / 重复 key / 超长 / 跟踪上限 100', () => {
    const raw = JSON.parse('{"version":3,"sessions":{"__proto__":{"stepSeq":1},"constructor":{"stepSeq":2},"prototype":{"stepSeq":3},"":{"stepSeq":4},"ok":{"stepSeq":5}}}');
    const normalized = normalizeMilestoneReminderState(raw);
    assert.deepEqual(Object.keys(normalized.sessions), ['ok'], '★ __proto__ / constructor / prototype / 空 key 跳过');
    assert.equal({}.stepSeq, undefined);
    assert.equal(Object.prototype.stepSeq, undefined, '★ 不污染 Object.prototype');
    assert.equal(normalized.sessions.ok.stepSeq, 5);

    // 重复 key：同一数组内只保留第一条。
    const dup = normalizeMilestoneReminderState({
        sessions: {
            s: {
                readyPending: [
                    { key: 'm1', taskIds: 't1', sinceStep: 1 },
                    { key: 'm1', taskIds: 't9', sinceStep: 9 },
                    { key: 'm2', taskIds: 't2', sinceStep: 2 },
                    null, 3, 'x', [], { taskIds: 'no-key' }, { key: 7 }, { key: '   ' },
                ],
                readyNotified: [
                    { key: 'm1', taskIds: 't1', at: 10 },
                    { key: 'm1', taskIds: 't8', at: 80 },
                    { key: 'm2', taskIds: 't2', at: 20 },
                    { key: '' }, { key: null }, 5,
                ],
            },
        },
    });
    assert.deepEqual(dup.sessions.s.readyPending, [
        { key: 'm1', taskIds: 't1', sinceStep: 1 },
        { key: 'm2', taskIds: 't2', sinceStep: 2 },
    ], '★ 重复 key 保留第一条；非对象 / 空 key 项丢弃');
    assert.deepEqual(dup.sessions.s.readyNotified, [
        { key: 'm1', taskIds: 't1', at: 10 },
        { key: 'm2', taskIds: 't2', at: 20 },
    ]);
    // 坏数值 / 坏字符串字段：at / sinceStep 非法 → 0；taskIds 非字符串 → ''。
    const badFields = normalizeMilestoneReminderState({
        sessions: { s: { readyPending: [{ key: 'm1', taskIds: 99, sinceStep: -1 }], readyNotified: [{ key: 'm2', taskIds: null, at: Infinity }] } },
    });
    assert.deepEqual(badFields.sessions.s.readyPending, [{ key: 'm1', taskIds: '', sinceStep: 0 }]);
    assert.deepEqual(badFields.sessions.s.readyNotified, [{ key: 'm2', taskIds: '', at: 0 }]);

    // 字符串截断到上限（码点安全，不切坏 surrogate pair）。
    const longStr = 'x'.repeat(300);
    const emojiLong = '😀'.repeat(200);
    const long = normalizeMilestoneReminderState({
        sessions: {
            s: {
                lastProgressFingerprint: emojiLong,
                lastPendingSignature: longStr,
                readyPending: [{ key: 'k'.repeat(120), taskIds: 't'.repeat(400), sinceStep: 1 }],
                readyNotified: [{ key: emojiLong, taskIds: emojiLong, at: 1 }],
            },
        },
    });
    for (const field of ['lastProgressFingerprint', 'lastPendingSignature', 'lastPendingChangeStep', 'readyPending', 'readyNotified']) {
        assert.ok(field in long.sessions.s);
    }
    assert.equal(Array.from(long.sessions.s.lastProgressFingerprint).length, 128, '★ 指纹截到 ≤128 码点');
    assert.equal(Array.from(long.sessions.s.lastPendingSignature).length, 128, '★ 签名截到 ≤128 码点');
    assert.equal(Array.from(long.sessions.s.lastProgressFingerprint).join(''), long.sessions.s.lastProgressFingerprint);
    // 上面的 emoji 截断后必须仍是完整码点（没有孤立代理项）。
    const loneSurrogate = /(?:[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF])/u;
    assert.equal(loneSurrogate.test(long.sessions.s.lastProgressFingerprint), false, '★ 截断不切坏 surrogate pair');
    assert.equal(loneSurrogate.test(long.sessions.s.readyNotified[0].key), false);
    assert.ok(Array.from(long.sessions.s.readyPending[0].key).length <= 80, '★ key ≤80 码点');
    assert.ok(Array.from(long.sessions.s.readyPending[0].taskIds).length <= 200, '★ taskIds ≤200 码点');
    assert.ok(Array.from(long.sessions.s.readyNotified[0].key).length <= 80);
    assert.ok(Array.from(long.sessions.s.readyNotified[0].taskIds).length <= 200);

    // 跟踪数组各截到 100 条。
    const many = (prefix, field) => Array.from({ length: 150 }, (_, i) => ({ key: `${prefix}${i}`, taskIds: `t${i}`, [field]: i + 1 }));
    const capped = normalizeMilestoneReminderState({ sessions: { s: { readyPending: many('p', 'sinceStep'), readyNotified: many('n', 'at') } } });
    assert.equal(capped.sessions.s.readyPending.length, MILESTONE_READY_TRACK_LIMIT);
    assert.equal(capped.sessions.s.readyPending.length, 100);
    assert.equal(capped.sessions.s.readyNotified.length, 100);
    assert.equal(capped.sessions.s.readyPending[0].key, 'p0', '★ 截断保留前面的条目');
    assert.equal(capped.sessions.s.readyPending[99].key, 'p99');
    assert.equal(capped.sessions.s.readyNotified[99].key, 'n99');
});

test('normalizeMilestoneReminderState：旧 v1 / v2 → v3（保留继承字段，新字段零值，不恢复待发，不因升级补发）', () => {
    const legacy = normalizeMilestoneReminderState({
        version: 1,
        sessions: { old: { stepSeq: 50, lastInjectedStep: 24, lastInjectedTurn: 2, lastInjectedAt: 777 } },
    });
    assert.equal(legacy.version, 3);
    assert.equal(Object.prototype.hasOwnProperty.call(legacy.sessions.old, 'pendingReminder'), false);
    assert.deepEqual(legacy.sessions.old, {
        ...DEFAULT_V3_ENTRY,
        stepSeq: 50, lastInjectedStep: 24, lastInjectedTurn: 2, lastInjectedAt: 777,
    }, '★ 旧 v1 可读且 v3 新字段取零值');
    assert.equal(legacy.sessions.old.lastPendingChangeStep, 0, '★ 旧状态不伪造未勾计时');
    assert.deepEqual(legacy.sessions.old.readyPending, [], '★ 不恢复任何旧待发事件');
    assert.deepEqual(legacy.sessions.old.readyNotified, []);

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
    assert.equal(legacyPending.version, 3);
    assert.equal(Object.prototype.hasOwnProperty.call(legacyPending.sessions.old, 'pendingReminder'), false);
    assert.deepEqual(legacyPending.sessions.old, {
        ...DEFAULT_V3_ENTRY,
        stepSeq: 80, lastInjectedStep: 70, lastInjectedTurn: 9, lastInjectedAt: 4321,
        pendingFailedReminder: true, acceptanceFailedWatermark: 3,
    }, '★ 旧 v2 其它字段保留，待发被丢弃且不会恢复');
    assert.deepEqual(normalizeMilestoneReminderState(legacyPending), legacyPending, '★ 再归一化幂等、不长出待发键');
    assert.deepEqual(JSON.parse(JSON.stringify(legacyPending)), legacyPending, '★ JSON 往返相等（可落盘）');
});

// ═════════════════════════════════════════════════════════════════════════════
//                         B 纯逻辑（v3）：新函数与状态机
// ═════════════════════════════════════════════════════════════════════════════

const READY_LABEL = '已达标·待确认';
const LONE_SURROGATE = /(?:[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF])/u;
const codepointLength = (text) => Array.from(text).length;

/** 构造一个 ready 的 taskReadiness item（tasks 默认全部 passed、verdict 为空）。 */
function readyItem(targetKey, taskIds, extras = {}) {
    const keyText = typeof targetKey === 'string' ? targetKey : String(targetKey);
    return {
        targetKey,
        kind: keyText.includes('/') ? 'acceptance' : 'milestone',
        milestoneId: keyText.split('/')[0],
        acceptanceId: keyText.includes('/') ? keyText.split('/')[1] : '',
        title: `标题 ${keyText}`,
        state: 'ready',
        label: READY_LABEL,
        tasks: taskIds.map((id) => ({ id, status: 'completed', verdict: '', outcome: 'passed', quality: false })),
        evidenceHints: [],
        nextStep: '',
        ...extras,
    };
}

/** 构造规范 taskReadiness；items 由调用方给。 */
function readinessOf(items, extras = {}) {
    const readyKeys = items.filter((one) => one && one.state === 'ready' && typeof one.targetKey === 'string' && one.targetKey !== '').map((one) => one.targetKey);
    return {
        version: 1,
        status: readyKeys.length > 0 ? 'ready' : 'unbound',
        teamId: 'team-abc',
        teamName: '演示团队',
        teamCreatedAt: 1000,
        generatedAt: 1700000000000,
        items,
        summary: { items: items.length, ready: readyKeys.length, pending: 0, blocked: 0 },
        readyKeys,
        degraded: false,
        truncated: false,
        ...extras,
    };
}

const READINESS_M2 = readinessOf([readyItem('m2', ['t2', 't4'])]);

const ENTRY0 = normalizeMilestoneReminderState({ sessions: { s: { stepSeq: 10 } } }).sessions.s;

function entryWith(overrides = {}) {
    return normalizeMilestoneReminderState({ version: 3, sessions: { s: { stepSeq: 10, ...overrides } } }).sessions.s;
}

function deepFreeze(value) {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const key of Object.keys(value)) deepFreeze(value[key]);
    }
    return value;
}

function cloneJson(value) {
    return JSON.parse(JSON.stringify(value));
}

/** 一个只有 5 个无子项里程碑的契约（供多条就绪 / 截断测试）。 */
function simpleContract(count) {
    return {
        objective: '五项简单里程碑',
        allow: [],
        deny: [],
        milestones: Array.from({ length: count }, (_, i) => ({
            id: `m${i + 1}`,
            title: `任务 ${i + 1}`,
            trigger: '',
            acceptance: [],
        })),
    };
}

function declareOf(contract) {
    return { kind: 'declare', revision: 1, at: 1, from: null, to: contract, reason: '声明', by: 'model' };
}

// ── 新冷却 / 陈旧阈值 ─────────────────────────────────────────────────────────

test('milestoneNudgeCoolingDown：从未注入不冷却；3 步挡 / 4 步放行；currentStep 非有限保守挡住；坏输入不抛', () => {
    // lastInjectedStep 无效 / <=0 → 不冷却。
    for (const lastInjectedStep of [undefined, null, 0, -1, -100, NaN, Infinity, 'abc', {}]) {
        assert.equal(milestoneNudgeCoolingDown({ currentStep: 50, lastInjectedStep }), false, `★ lastInjectedStep=${String(lastInjectedStep)} 视为从未注入 → 不冷却`);
    }
    // 上次注入后 0 / 1 / 2 / 3 步都冷却；第 4 步起放行。
    const last = 100;
    for (const delta of [0, 1, 2, 3]) {
        assert.equal(milestoneNudgeCoolingDown({ currentStep: last + delta, lastInjectedStep: last }), true, `★ 第 ${delta} 步仍在冷却`);
    }
    assert.equal(milestoneNudgeCoolingDown({ currentStep: 104, lastInjectedStep: 100 }), false, '★ 4 步（= MILESTONE_NUDGE_MIN_STEPS）放行');
    assert.equal(milestoneNudgeCoolingDown({ currentStep: 105, lastInjectedStep: 100 }), false);
    assert.equal(MILESTONE_NUDGE_MIN_STEPS, 4);
    // currentStep 非有限 → 保守挡住（仅当上次确实注入过）。
    for (const currentStep of [undefined, NaN, Infinity, 'abc']) {
        assert.equal(milestoneNudgeCoolingDown({ currentStep, lastInjectedStep: last }), true, `★ currentStep=${String(currentStep)} 非有限 → 保守挡住`);
    }
    // 坏容器 / 空调用不抛错。
    assert.equal(milestoneNudgeCoolingDown(), false);
    assert.equal(milestoneNudgeCoolingDown(null), false);
    assert.equal(milestoneNudgeCoolingDown('x'), false);
    assert.equal(milestoneNudgeCoolingDown([]), false);
    // 时钟回退（currentStep < lastInjectedStep）差值 < 4 → 仍挡住。
    assert.equal(milestoneNudgeCoolingDown({ currentStep: 90, lastInjectedStep: 100 }), true);
});

test('milestoneStaleDue：15 vs 16 边界；lastInjectedStep / lastStaleAttemptStep 各自与取较晚者挡住；lastPendingChangeStep 0 不认定到点', () => {
    // gapChange 边界：lastPendingChangeStep=16；current 31 → 15 步不够；32 → 16 步够（nudge gap 也够）。
    assert.equal(milestoneStaleDue({ currentStep: 31, lastPendingChangeStep: 16 }), false, '★ 连续 15 步不陈旧');
    assert.equal(milestoneStaleDue({ currentStep: 32, lastPendingChangeStep: 16 }), true, '★ 连续 16 步到点');
    assert.equal(MILESTONE_STALE_MIN_STEPS, 16);

    // lastPendingChangeStep <=0 / 非有限 / currentStep 非有限 → false（计时未初始化或坏输入不认定到点）。
    for (const input of [
        {},
        { currentStep: 100 },
        { currentStep: 100, lastPendingChangeStep: 0 },
        { currentStep: 100, lastPendingChangeStep: -5 },
        { currentStep: 100, lastPendingChangeStep: NaN },
        { currentStep: 100, lastPendingChangeStep: Infinity },
        { currentStep: 100, lastPendingChangeStep: 'abc' },
        { currentStep: NaN, lastPendingChangeStep: 1 },
        { currentStep: Infinity, lastPendingChangeStep: 1 },
        { currentStep: 'abc', lastPendingChangeStep: 1 },
    ]) {
        assert.equal(milestoneStaleDue(input), false, `★ 坏输入 / 未初始化不陈旧：${JSON.stringify(input)}`);
    }

    // lastInjectedStep 挡住：current 40、清单变化于 10（gap 30），上次注入 25（gap 15）→ 不够；24（gap 16）→ 够。
    assert.equal(milestoneStaleDue({ currentStep: 40, lastPendingChangeStep: 10, lastInjectedStep: 25, lastStaleAttemptStep: 0 }), false, '★ 距上次注入 15 步挡住');
    assert.equal(milestoneStaleDue({ currentStep: 40, lastPendingChangeStep: 10, lastInjectedStep: 24, lastStaleAttemptStep: 0 }), true, '★ 距上次注入 16 步放行');

    // lastStaleAttemptStep 挡住：同上，上次陈旧尝试 25 → 挡住；24 → 放行。
    assert.equal(milestoneStaleDue({ currentStep: 40, lastPendingChangeStep: 10, lastInjectedStep: 0, lastStaleAttemptStep: 25 }), false, '★ 距上次陈旧尝试 15 步挡住');
    assert.equal(milestoneStaleDue({ currentStep: 40, lastPendingChangeStep: 10, lastInjectedStep: 0, lastStaleAttemptStep: 24 }), true, '★ 距上次陈旧尝试 16 步放行');

    // 两者取较晚者：lastInjected 较晚挡住；lastStaleAttempt 较晚挡住；两者都旧才放行。
    assert.equal(milestoneStaleDue({ currentStep: 45, lastPendingChangeStep: 10, lastInjectedStep: 30, lastStaleAttemptStep: 20 }), false, '★ lastInjected 较晚（gap 15）挡住');
    assert.equal(milestoneStaleDue({ currentStep: 45, lastPendingChangeStep: 10, lastInjectedStep: 20, lastStaleAttemptStep: 30 }), false, '★ lastStaleAttempt 较晚（gap 15）挡住');
    assert.equal(milestoneStaleDue({ currentStep: 46, lastPendingChangeStep: 10, lastInjectedStep: 30, lastStaleAttemptStep: 20 }), true, '★ 较晚者 gap 16 放行');
    assert.equal(milestoneStaleDue({ currentStep: 46, lastPendingChangeStep: 10, lastInjectedStep: 20, lastStaleAttemptStep: 30 }), true);

    // 坏 / 负 / 0 的 nudge 字段按 0 忽略：不挡住。
    assert.equal(milestoneStaleDue({ currentStep: 32, lastPendingChangeStep: 16, lastInjectedStep: NaN, lastStaleAttemptStep: 'abc' }), true);
    assert.equal(milestoneStaleDue({ currentStep: 32, lastPendingChangeStep: 16, lastInjectedStep: -50, lastStaleAttemptStep: -1 }), true);
    // 未来步号（nudge > current）→ gap 负 → 挡住。
    assert.equal(milestoneStaleDue({ currentStep: 32, lastPendingChangeStep: 16, lastInjectedStep: 40 }), false);
    // 边界刚好双 16：current 32、change 16、injected 16 → gap nudge 16 → true；injected 17 → false。
    assert.equal(milestoneStaleDue({ currentStep: 32, lastPendingChangeStep: 16, lastInjectedStep: 16 }), true);
    assert.equal(milestoneStaleDue({ currentStep: 32, lastPendingChangeStep: 16, lastInjectedStep: 17 }), false, '★ 清单变化同一步注入过（nudge gap 15）→ 还要等');
    // 坏容器不抛。
    assert.equal(milestoneStaleDue(), false);
    assert.equal(milestoneStaleDue(null), false);
    assert.equal(milestoneStaleDue('x'), false);
});

// ── 进度指纹 ─────────────────────────────────────────────────────────────────

test('milestoneProgressFingerprint：不 eligible → \'\'；确定性、≤128 字符、同输入同输出', () => {
    for (const bad of [null, undefined, {}, { contract: CANONICAL, entries: [] }, { contract: null, entries: [DECLARE] }, { contract: CANONICAL, entries: [DECLARE, { kind: 'pause', state: 'paused', reason: 'x' }] }]) {
        assert.equal(milestoneProgressFingerprint(bad), '', '★ 不 eligible → 空指纹');
    }
    const fp = milestoneProgressFingerprint({ contract: CANONICAL, entries: [DECLARE], taskReadiness: READINESS_M2 });
    assert.equal(typeof fp, 'string');
    assert.ok(fp.length > 0);
    assert.ok(fp.length <= 128, '★ 指纹 ≤128 字符');
    assert.equal(milestoneProgressFingerprint({ contract: CANONICAL, entries: [DECLARE], taskReadiness: READINESS_M2 }), fp, '★ 同输入同输出');
    // 与时间 / 步号 / team 元数据无关。
    assert.equal(milestoneProgressFingerprint({ contract: CANONICAL, entries: [DECLARE], taskReadiness: readinessOf([readyItem('m2', ['t2', 't4'], { generatedAt: 1 })], { teamName: '别的名字', createdAt: 9 }) }), fp, '★ 不受易变元数据影响');
    // 序列化安全。
    assert.equal(JSON.parse(JSON.stringify({ fp })).fp, fp);
});

test('milestoneProgressFingerprint：对未勾集合 / 标题 / 就绪状态 / 通过任务签名敏感，对非 ready 项与坏 readiness 不敏感', () => {
    const base = milestoneProgressFingerprint({ contract: CANONICAL, entries: [DECLARE] });
    const withReady = milestoneProgressFingerprint({ contract: CANONICAL, entries: [DECLARE], taskReadiness: READINESS_M2 });
    assert.notEqual(withReady, base, '★ 新就绪目标改变指纹');

    // 非 ready 项 / 坏 taskReadiness 不改变指纹（当作无就绪）。
    for (const noisy of [
        null, 'bad', 3, {}, { items: 'bad' }, { items: [null, 3, { state: 'pending', targetKey: 'm2' }, { state: 'blocked', targetKey: 'm2' }] },
        readinessOf([{ ...readyItem('m2', ['t2']), state: 'pending' }]),
        readinessOf([{ ...readyItem('m2', ['t2']), state: 'blocked' }]),
        { items: [readyItem('', ['t2']), readyItem('   ', ['t3']), readyItem(7, ['t4']), { state: 'ready', targetKey: null, tasks: [] }] },
    ]) {
        assert.equal(milestoneProgressFingerprint({ contract: CANONICAL, entries: [DECLARE], taskReadiness: noisy }), base, `★ 无有效 ready 项 → 同无就绪：${JSON.stringify(noisy)}`);
    }

    // 未勾集合变化：勾掉 m2（无子项）→ 指纹变。
    const acceptM2 = { kind: 'accept', revision: 1, at: 2100, from: CANONICAL, to: CANONICAL, reason: '勾 m2', by: 'model', accept: { index: 0, text: '面板收成两列', checked: true, evidence: 'e', exitCode: 0 } };
    const afterAccept = milestoneProgressFingerprint({ contract: CANONICAL, entries: [DECLARE, acceptM2] });
    assert.notEqual(afterAccept, base, '★ 未勾集合变化 → 指纹变');

    // 标题变化：m2 标题改掉 → 指纹变（即使 key 集合相同）。
    const renamed = { ...CANONICAL, milestones: CANONICAL.milestones.map((m) => (m.id === 'm2' ? { ...m, title: '面板收成三列（新标题）' } : m)) };
    const fpRenamed = milestoneProgressFingerprint({ contract: renamed, entries: [DECLARE] });
    assert.notEqual(fpRenamed, base, '★ 未勾项标题变化 → 指纹变');
    // 验收 claim 变化同样变。
    const reClaimed = { ...CANONICAL, milestones: CANONICAL.milestones.map((m) => (m.id === 'm1' ? { ...m, acceptance: m.acceptance.map((a) => (a.id === 'a1' ? { ...a, claim: '换了原文' } : a)) } : m)) };
    assert.notEqual(milestoneProgressFingerprint({ contract: reClaimed, entries: [DECLARE] }), base, '★ 验收原文变化 → 指纹变');

    // 就绪状态变化：同一 m2 就已就绪 → 不同签名不同；去掉就绪 → 回 base。
    const sigA = milestoneProgressFingerprint({ contract: CANONICAL, entries: [DECLARE], taskReadiness: readinessOf([readyItem('m2', ['t2'])]) });
    const sigB = milestoneProgressFingerprint({ contract: CANONICAL, entries: [DECLARE], taskReadiness: readinessOf([readyItem('m2', ['t2', 't4'])]) });
    assert.notEqual(sigA, withReady);
    assert.notEqual(sigA, sigB, '★ 通过任务签名变化 → 指纹变');
    assert.equal(sigB, withReady, '★ 任务顺序固定、同签名同指纹');
    assert.equal(milestoneProgressFingerprint({ contract: CANONICAL, entries: [DECLARE], taskReadiness: null }), base, '★ 就绪消失 → 指纹回无就绪');
    // 通过任务顺序不同 → 签名不同。
    assert.notEqual(
        milestoneProgressFingerprint({ contract: CANONICAL, entries: [DECLARE], taskReadiness: readinessOf([readyItem('m2', ['t2', 't4'])]) }),
        milestoneProgressFingerprint({ contract: CANONICAL, entries: [DECLARE], taskReadiness: readinessOf([readyItem('m2', ['t4', 't2'])]) }),
        '★ 通过任务顺序变化 → 签名变 → 指纹变',
    );
    // 另一个 ready 目标 → 指纹变。
    assert.notEqual(
        milestoneProgressFingerprint({ contract: CANONICAL, entries: [DECLARE], taskReadiness: readinessOf([readyItem('m1/a1', ['t9'])]) }),
        milestoneProgressFingerprint({ contract: CANONICAL, entries: [DECLARE], taskReadiness: readinessOf([readyItem('m3/c1', ['t9'])]) }),
        '★ 就绪目标 key 不同 → 指纹变',
    );
    // 重复 ready 同一 key 只取第一条；仅非 passed 任务时签名回退 targetKey。
    assert.equal(
        milestoneProgressFingerprint({ contract: CANONICAL, entries: [DECLARE], taskReadiness: readinessOf([readyItem('m2', ['t2', 't4']), readyItem('m2', ['t9'])]) }),
        withReady,
        '★ 重复 ready key 只取第一条',
    );
    const fallbackNoTasks = milestoneProgressFingerprint({ contract: CANONICAL, entries: [DECLARE], taskReadiness: readinessOf([readyItem('m2', []), { state: 'ready', targetKey: 'm2', tasks: [{ id: 't9', outcome: 'pending' }, { id: 't8', outcome: 'blocked', status: 'failed' }] }]) });
    assert.notEqual(fallbackNoTasks, base, '★ 任务全非 passed 时仍算就绪（签名回退 key）');
    assert.notEqual(fallbackNoTasks, withReady, '★ 签名回退 key 与 t2,t4 不同');
});

// ── 极短进度行 ───────────────────────────────────────────────────────────────

test('buildMilestoneProgressLine：不 eligible → 空形状；eligible：单行、抬头 / 未勾计数 / 下一项 / 尾提示、无就绪不出达标标签', () => {
    for (const bad of [null, undefined, {}, { contract: null, entries: [DECLARE] }, { contract: CANONICAL, entries: [] }]) {
        assert.deepEqual(buildMilestoneProgressLine(bad), { text: '', fingerprint: '', pendingCount: 0, readyCount: 0 }, '★ 不 eligible → 空形状');
    }
    const line = buildMilestoneProgressLine({ contract: CANONICAL, entries: [DECLARE] });
    assert.equal(line.pendingCount, 3);
    assert.equal(line.readyCount, 0);
    assert.equal(line.fingerprint, milestoneProgressFingerprint({ contract: CANONICAL, entries: [DECLARE] }));
    assert.equal(typeof line.text, 'string');
    assert.ok(line.text.startsWith('【目标进度】'), '★ 以【目标进度】开头');
    assert.ok(line.text.includes('未勾 3 项'), '★ 必含未勾 N 项');
    assert.equal(line.text.includes(READY_LABEL), false, '★ 无就绪目标不含达标标签');
    assert.ok(line.text.includes('下一项：m1/a1'), '★ 下一项取第一个未勾项 key');
    assert.ok(line.text.includes('里程碑更新提醒'), '★ 尽量附短标题（≤24 码点）');
    assert.ok(line.text.includes('goal_milestone(action:"list")'), '★ 可附可执行线索');
    assert.equal(/[\r\n]/u.test(line.text), false, '★ 单行');
    assert.ok(codepointLength(line.text) <= 120, '★ ≤120 码点');
    assert.ok(Array.from(line.text).includes('｜'));
    // 只含「未勾」计数，绝不出现把未勾项写成已完成 / 已勾的措辞。
    assert.equal(line.text.includes('已完成'), false);
    assert.equal(line.text.includes('已勾选'), false);
    assert.equal(LONE_SURROGATE.test(line.text), false);

    // 序列化安全。
    assert.deepEqual(JSON.parse(JSON.stringify(line)), line);
});

test('buildMilestoneProgressLine：有就绪目标 → 含「已达标·待确认 R 项」，下一项优先第一个未就绪未勾项，否则第一个未勾项', () => {
    // m2 就绪；第一个未勾项 m1/a1 未就绪 → 下一项 m1/a1。
    const line = buildMilestoneProgressLine({ contract: CANONICAL, entries: [DECLARE], taskReadiness: READINESS_M2 });
    assert.equal(line.pendingCount, 3);
    assert.equal(line.readyCount, 1);
    assert.ok(line.text.includes('已达标·待确认 1 项'), '★ 必含就绪计数');
    assert.ok(line.text.includes('未勾 3 项'), '★ 就绪项仍是未勾（不计成已完成）');
    assert.ok(line.text.includes('下一项：m1/a1'), '★ 下一项优先未就绪的未勾项');
    assert.equal(line.text.includes('已完成'), false);
    assert.equal(line.fingerprint, milestoneProgressFingerprint({ contract: CANONICAL, entries: [DECLARE], taskReadiness: READINESS_M2 }));
    assert.ok(codepointLength(line.text) <= 120);

    // 全部未勾项都就绪 → 下一项回退到第一个未勾项 m1/a1，可标（已达标·待确认）。
    const allReady = readinessOf([
        readyItem('m1/a1', ['t1']),
        readyItem('m2', ['t2', 't4']),
        readyItem('m3/c1', ['t3']),
    ]);
    const allLine = buildMilestoneProgressLine({ contract: CANONICAL, entries: [DECLARE], taskReadiness: allReady });
    assert.equal(allLine.readyCount, 3);
    assert.equal(allLine.pendingCount, 3, '★ 就绪不改变未勾计数');
    assert.ok(allLine.text.includes('已达标·待确认 3 项'));
    assert.ok(allLine.text.includes('下一项：m1/a1'), '★ 全就绪时下一项取第一个未勾项');
    assert.ok(codepointLength(allLine.text) <= 120);
    assert.equal(allLine.text.includes('已完成'), false);

    // 只数「本身就是未勾项」（targetKey 在 pendingItems 的 key 集合里）的 ready 项：不在未勾集合里的 ready 项（父里程碑节点 m1、坏 / 过期 readiness 的其它 key）不计入 readyCount；空 key / 非 ready 不计。父节点口径见下方「父里程碑节点口径」用例。
    const noisy = readinessOf([
        readyItem('m2', ['t2']),
        { state: 'ready', targetKey: '', tasks: [] },
        { state: 'ready', targetKey: '   ', tasks: [] },
        { state: 'ready', targetKey: 9, tasks: [] },
        { state: 'pending', targetKey: 'm3/c1', tasks: [] },
        { state: 'blocked', targetKey: 'm1/a1', tasks: [] },
    ]);
    const noisyLine = buildMilestoneProgressLine({ contract: CANONICAL, entries: [DECLARE], taskReadiness: noisy });
    assert.equal(noisyLine.readyCount, 1, '★ 只数 state=ready 且 targetKey 非空字符串的项');
    assert.equal(noisyLine.pendingCount, 3);
    for (const bad of [null, 'x', {}, { items: 'bad' }, { items: [null, 3] }]) {
        const none = buildMilestoneProgressLine({ contract: CANONICAL, entries: [DECLARE], taskReadiness: bad });
        assert.equal(none.readyCount, 0);
        assert.equal(none.text.includes(READY_LABEL), false);
    }
    // 同 key 多个 ready 项只计一次。
    const dup = readinessOf([readyItem('m2', ['t2']), readyItem('m2', ['t2', 't4'])]);
    assert.equal(buildMilestoneProgressLine({ contract: CANONICAL, entries: [DECLARE], taskReadiness: dup }).readyCount, 1);
});

test('buildMilestoneProgressLine：长标题 / emoji / 就绪极限仍单行 ≤120 码点，不截断计数与 key，不切坏 surrogate pair', () => {
    const longTitle = '非常非常长的里程碑标题'.repeat(12) + '😀'.repeat(30);
    const longContract = {
        objective: '长标题',
        allow: [],
        deny: [],
        milestones: [
            { id: 'm1', title: longTitle, trigger: '', acceptance: [] },
            { id: 'm2', title: '第二项标题也很长很长很长很长很长很长很长', trigger: '', acceptance: [] },
            { id: 'm3', title: '😀'.repeat(80), trigger: '', acceptance: [] },
            { id: 'm4', title: '短标题', trigger: '', acceptance: [] },
        ],
    };
    for (const readiness of [null, readinessOf([readyItem('m4', ['t4','t5','t6','t7','t8','t9','t10','t11','t12','t13'])])]) {
        const line = buildMilestoneProgressLine({ contract: longContract, entries: [declareOf(longContract)], taskReadiness: readiness });
        assert.equal(line.pendingCount, 4);
        assert.ok(line.text.startsWith('【目标进度】'));
        assert.ok(line.text.includes('未勾 4 项'), '★ 超限也不截断计数');
        assert.ok(line.text.includes('下一项：m1'), '★ 超限也保留下一项 key');
        assert.equal(/[\r\n]/u.test(line.text), false, '★ 单行');
        assert.ok(codepointLength(line.text) <= 120, `★ 长标题下仍 ≤120 码点（实际 ${codepointLength(line.text)}）`);
        assert.equal(LONE_SURROGATE.test(line.text), false, '★ 不切坏 surrogate pair');
        if (readiness) {
            assert.equal(line.readyCount, 1);
            assert.ok(line.text.includes('已达标·待确认 1 项'), '★ 超限也不丢掉就绪计数');
        } else {
            assert.equal(line.text.includes(READY_LABEL), false);
        }
        assert.equal(line.text.includes('已完成'), false);
    }

    // 标题带换行 / 制表 → 折叠为单行，不破坏单行约束。
    const multiline = { objective: '换行', allow: [], deny: [], milestones: [{ id: 'm1', title: '第一行\n第二行\t第三行', trigger: '', acceptance: [] }] };
    const mlLine = buildMilestoneProgressLine({ contract: multiline, entries: [declareOf(multiline)] });
    assert.equal(/[\r\n\t]/u.test(mlLine.text), false, '★ 标题里的换行 / 制表被折叠');
    assert.ok(mlLine.text.includes('下一项：m1'));
    assert.ok(codepointLength(mlLine.text) <= 120);

    // 下一项是就绪项：可带（已达标·待确认），但超限时仍守住上限并保留计数 / key。
    const readyLong = {
        objective: '就绪长标题',
        allow: [],
        deny: [],
        milestones: [{ id: 'm1', title: '很长标题'.repeat(20), trigger: '', acceptance: [] }],
    };
    const rl = buildMilestoneProgressLine({ contract: readyLong, entries: [declareOf(readyLong)], taskReadiness: readinessOf([readyItem('m1', ['t1', 't2'])]) });
    assert.equal(rl.readyCount, 1);
    assert.ok(rl.text.includes('未勾 1 项'));
    assert.ok(rl.text.includes('已达标·待确认 1 项'));
    assert.ok(rl.text.includes('下一项：m1'));
    assert.ok(codepointLength(rl.text) <= 120);
    assert.equal(LONE_SURROGATE.test(rl.text), false);
});

test('buildMilestoneProgressLine：病态超长 key（含 emoji）仍守住 120 硬上限、保留抬头 / 计数 / 下一项，码点安全', () => {
    const hugeKey = `m${'😀'.repeat(80)}`;
    const hugeContract = { objective: '超长 id', allow: [], deny: [], milestones: [{ id: hugeKey, title: '超长 id 的里程碑', trigger: '', acceptance: [] }] };
    const line = buildMilestoneProgressLine({ contract: hugeContract, entries: [declareOf(hugeContract)] });
    assert.equal(line.pendingCount, 1);
    assert.ok(line.text.startsWith('【目标进度】'));
    assert.ok(line.text.includes('未勾 1 项'), '★ 病态 key 也不截断计数');
    assert.ok(line.text.includes('下一项：'), '★ 仍保留下一项线索');
    assert.ok(codepointLength(line.text) <= 120, `★ 病态超长 key 仍 ≤120 码点（实际 ${codepointLength(line.text)}）`);
    assert.equal(LONE_SURROGATE.test(line.text), false, '★ 截短 key 不切坏 surrogate pair');
    assert.equal(/[\r\n]/u.test(line.text), false);
    assert.equal(line.text.includes('已完成'), false);
    // 不超长的 key 必须原样出现（不截断 key）。
    const normal = buildMilestoneProgressLine({ contract: CANONICAL, entries: [DECLARE] });
    assert.ok(normal.text.includes('m1/a1'));
});

// ── 陈旧兜底 ─────────────────────────────────────────────────────────────────

test('buildMilestoneStaleReminder：空 / 无效 → \'\'；抬头与说明、未勾清单、仅 ready 标达标、不写虚假完成', () => {
    for (const bad of [undefined, null, 'x', {}, { pendingItems: 'bad' }, { pendingItems: [] }, { pendingItems: [null, 3, 'x', [], {}, { key: '' }, { key: '   ' }] }]) {
        assert.equal(buildMilestoneStaleReminder(bad), '', '★ 无有效未勾项 → 空串');
    }
    const readyKeysInput = ['m2/a1'];
    const before = cloneJson(readyKeysInput);
    const text = buildMilestoneStaleReminder({
        pendingItems: [item1, item2, { key: 'm3', kind: 'milestone', milestoneId: 'm3', acceptanceId: '', title: '第三项未勾' }],
        readyKeys: readyKeysInput,
        staleSteps: 16,
    });
    assert.deepEqual(readyKeysInput, before, '★ 不修改入参');
    assert.ok(text.startsWith('【里程碑更新提醒·兜底】'), '★ 以兜底抬头开头');
    assert.ok(text.includes('已连续 16 个模型步没有验收更新'), '★ 说明连续 N 步没有验收更新');
    assert.ok(text.includes('仍有未勾项'), '★ 说明仍有未勾项');
    assert.ok(text.includes('goal_milestone(action:"list")'), '★ 提示 list 对照清单');
    assert.ok(text.includes('goal_milestone(action:"accept", …)'), '★ 提示按既有判据 accept');
    assert.ok(text.includes('既有判据'));
    assert.ok(text.includes('如实告知'));
    assert.ok(text.includes('未勾清单：'));
    // 未勾清单逐项列出 key + 标题；仅 ready 的 m2/a1 标 [已达标·待确认]。
    const lines = text.split('\n');
    const bullet = lines.filter((one) => one.startsWith('· '));
    assert.equal(bullet.length, 3, '★ 3 条未勾项全部列出');
    assert.equal(bullet[0], '· m1 面板收成两列', '★ 非 ready 项不带达标标签');
    assert.equal(bullet[1], `· m2/a1 核验导出报表 [${READY_LABEL}]`, '★ ready 项标 [已达标·待确认]');
    assert.equal(bullet[2], '· m3 第三项未勾', '★ 陈旧兜底仍把未勾项列为未勾');
    assert.equal((text.match(new RegExp(READY_LABEL, 'gu')) ?? []).length, 1, '★ 达标标签只在 ready 项出现');
    for (const banned of ['已自动记为完成', '已自动', '已完成', '已全部通过', '已被勾选']) {
        assert.equal(text.includes(banned), false, `★ 不出现虚假完成 / 自动完成措辞：${banned}`);
    }
    assert.ok(codepointLength(text) <= 800, '★ ≤800 码点');
    assert.equal(JSON.parse(JSON.stringify(text)), text);

    // 未勾项里没有 ready → 整个文案不出现达标标签。
    const noReady = buildMilestoneStaleReminder({ pendingItems: [item1, item2], readyKeys: [], staleSteps: 20 });
    assert.equal(noReady.includes(READY_LABEL), false, '★ 无 ready 项不出现达标标签');
    assert.ok(noReady.includes('已连续 20 个模型步没有验收更新'));
    // readyKeys 里的非字符串 / 坏值忽略；不在 pending 内的 ready key 不影响其它项。
    const badReady = buildMilestoneStaleReminder({ pendingItems: [item1, item2], readyKeys: [null, 3, {}, 'm2/a1'], staleSteps: 16 });
    assert.ok(badReady.includes(`· m2/a1 核验导出报表 [${READY_LABEL}]`));
    assert.equal(badReady.includes(`· m1 面板收成两列 [`), false);
    // staleSteps 缺省 / 坏值 → 16；标题为空的项不产生多余尾空格。
    const defaults = buildMilestoneStaleReminder({ pendingItems: [{ key: 'm9', title: '' }] });
    assert.ok(defaults.includes('已连续 16 个模型步没有验收更新'));
    assert.ok(defaults.includes('· m9\n') || defaults.endsWith('· m9'), '★ 无标题项行尾不留空格');
    const badSteps = buildMilestoneStaleReminder({ pendingItems: [item1], staleSteps: 'abc' });
    assert.ok(badSteps.includes('已连续 16 个模型步没有验收更新'));
});

test('buildMilestoneStaleReminder：maxItems 上限 / 夹在 1..10 / 超过时注明其余项数；标题截到 40 码点；总长 ≤800', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ key: `m${i + 1}`, title: `任务标题 ${i + 1}` }));
    const countBullets = (text) => text.split('\n').filter((one) => one.startsWith('· ')).length;

    // 默认最多 5 条；7 条 → 列 5 条 + 其余 2 条提示。
    const seven = many.slice(0, 7);
    const def = buildMilestoneStaleReminder({ pendingItems: seven, staleSteps: 16 });
    assert.equal(countBullets(def), MILESTONE_STALE_REMINDER_MAX_ITEMS);
    assert.equal(MILESTONE_STALE_REMINDER_MAX_ITEMS, 5);
    assert.ok(def.includes('…其余 2 项用 goal_milestone(action:"list") 查看。'), '★ 超过 maxItems 注明其余条数');
    assert.ok(codepointLength(def) <= 800);

    // maxItems 入参：2 → 2 条；0 / 负 → 夹到 1；100 / 12 → 夹到 10。
    const two = buildMilestoneStaleReminder({ pendingItems: seven, maxItems: 2, staleSteps: 16 });
    assert.equal(countBullets(two), 2);
    assert.ok(two.includes('…其余 5 项用 goal_milestone(action:"list") 查看。'));
    const zero = buildMilestoneStaleReminder({ pendingItems: seven, maxItems: 0, staleSteps: 16 });
    assert.equal(countBullets(zero), 1, '★ maxItems 0 夹到 1');
    assert.ok(zero.includes('…其余 6 项用 goal_milestone(action:"list") 查看。'));
    const negative = buildMilestoneStaleReminder({ pendingItems: seven, maxItems: -3, staleSteps: 16 });
    assert.equal(countBullets(negative), 1);
    const huge = buildMilestoneStaleReminder({ pendingItems: many, maxItems: 100, staleSteps: 16 });
    assert.equal(countBullets(huge), 10, '★ maxItems 夹到 10');
    assert.ok(huge.includes('…其余 2 项用 goal_milestone(action:"list") 查看。'));
    const badMax = buildMilestoneStaleReminder({ pendingItems: seven, maxItems: 'abc', staleSteps: 16 });
    assert.equal(countBullets(badMax), 5, '★ 坏 maxItems 用默认 5');

    // 标题截到 40 码点（含省略号，码点安全）。
    const longTitle = `${'长'.repeat(80)}😀😀😀`;
    const longText = buildMilestoneStaleReminder({ pendingItems: [{ key: 'mA', title: longTitle }], staleSteps: 16 });
    const line = longText.split('\n').find((one) => one.startsWith('· '));
    const shownTitle = line.replace(/^· mA /u, '');
    assert.equal(codepointLength(shownTitle), 40, '★ 标题截到 40 码点');
    assert.ok(shownTitle.endsWith('…'));
    assert.equal(LONE_SURROGATE.test(shownTitle), false, '★ 截标题不切坏 surrogate pair');
    // 换行 / 制表被折叠，清单行不被标题换行拆散。
    const messy = buildMilestoneStaleReminder({ pendingItems: [{ key: 'mB', title: '第一行\n第二行\t第三行' }], staleSteps: 16 });
    assert.equal(messy.split('\n').filter((one) => one.startsWith('· ')).length, 1);
    assert.ok(messy.includes('· mB 第一行 第二行 第三行'));

    // 总长 ≤800：病态超长 key 时减少列出条数，并注明其余 / 全部用 list 查看。
    const hugeKeys = Array.from({ length: 6 }, (_, i) => ({ key: `k${i}${'x'.repeat(220)}`, title: '标题'.repeat(20) }));
    const overflow = buildMilestoneStaleReminder({ pendingItems: hugeKeys, staleSteps: 16 });
    assert.ok(codepointLength(overflow) <= 800, `★ 超长条目仍 ≤800 码点（实际 ${codepointLength(overflow)}）`);
    const shown = countBullets(overflow);
    assert.ok(shown < hugeKeys.length, '★ 超限时减少列出条数');
    assert.ok(overflow.includes(`…其余 ${hugeKeys.length - shown} 项用 goal_milestone(action:"list") 查看。`), '★ 其余条数 = 总数 - 实际列出数');
    assert.ok(overflow.startsWith('【里程碑更新提醒·兜底】'));
    // 即使如此，未列出的项也绝不被声称完成；达标标签仅在实际列出的 ready 项上。
    const overflowReady = buildMilestoneStaleReminder({ pendingItems: hugeKeys, readyKeys: [hugeKeys[5].key], staleSteps: 16 });
    assert.ok(codepointLength(overflowReady) <= 800);
    if (countBullets(overflowReady) === 0) {
        assert.equal(overflowReady.includes(READY_LABEL), false, '★ 未列出的 ready 项不出现达标标签');
    } else if (countBullets(overflowReady) < hugeKeys.length) {
        // ready 项排最后，未被列出 → 不出现标签。
        assert.equal(overflowReady.includes(READY_LABEL), false);
    }
});

// ── 状态机：plan ─────────────────────────────────────────────────────────────

const ACCEPT_M2 = { kind: 'accept', revision: 1, at: 2100, from: CANONICAL, to: CANONICAL, reason: '勾 m2', by: 'model', accept: { index: 0, text: '面板收成两列', checked: true, evidence: 'e', exitCode: 0 } };

test('planMilestoneReminderStep：首次 eligible —— 初始化未勾签名 / 计时、就绪进 readyPending、动作顺序 readiness → progress、reason 与文本按契约', () => {
    const entry = cloneJson(ENTRY0);
    const entryBefore = cloneJson(entry);
    const contractBefore = cloneJson(CANONICAL);
    const ledgerBefore = cloneJson([DECLARE]);
    const readinessBefore = cloneJson(READINESS_M2);

    const plan = planMilestoneReminderStep({
        entry, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: READINESS_M2,
        currentStep: 12, currentTurn: 1, allowProgress: true, now: 5000,
    });
    assert.deepEqual(entry, entryBefore, '★ 不修改入参 entry');
    assert.deepEqual(CANONICAL, contractBefore, '★ 不修改入参 contract');
    assert.deepEqual([DECLARE], ledgerBefore, '★ 不修改入参 ledgerEntries');
    assert.deepEqual(READINESS_M2, readinessBefore, '★ 不修改入参 taskReadiness');

    assert.equal(plan.changed, true);
    assert.equal(plan.pendingCount, 3);
    assert.deepEqual(plan.pendingKeys, ['m1/a1', 'm2', 'm3/c1']);
    assert.deepEqual(plan.readyKeys, ['m2']);
    const expectedFp = milestoneProgressFingerprint({ contract: CANONICAL, entries: [DECLARE], taskReadiness: READINESS_M2 });
    assert.equal(plan.fingerprint, expectedFp);
    assert.ok(expectedFp !== '');
    assert.equal(plan.entry.lastPendingSignature.length > 0 && plan.entry.lastPendingSignature.length <= 128, true, '★ 未勾签名非空且 ≤128');
    assert.notEqual(plan.entry.lastPendingSignature, ENTRY0.lastPendingSignature, '★ 签名变化 → 初始化');
    assert.equal(plan.entry.lastPendingChangeStep, 12, '★ 首次 eligible 以当前步起算陈旧计时');
    assert.deepEqual(plan.entry.readyPending, [{ key: 'm2', taskIds: 't2,t4', sinceStep: 12 }], '★ 新 ready 事件进 readyPending');
    assert.deepEqual(plan.entry.readyNotified, []);
    // plan.entry 不包含任何注入结果（提交由 commit 做）。
    assert.equal(plan.entry.lastInjectedStep, ENTRY0.lastInjectedStep);
    assert.equal(plan.entry.lastInjectedTurn, ENTRY0.lastInjectedTurn);
    assert.equal(plan.entry.lastInjectedAt, ENTRY0.lastInjectedAt);
    assert.equal(plan.entry.lastProgressFingerprint, '');
    assert.equal(plan.entry.lastProgressTurn, 0);
    assert.equal(plan.entry.lastProgressAt, 0);
    assert.equal(plan.entry.lastStaleAttemptStep, 0);

    assert.deepEqual(plan.actions.map((a) => a.type), ['readiness', 'progress'], '★ 动作顺序固定：readiness → progress');
    const [readinessAction, progressAction] = plan.actions;
    assert.deepEqual(readinessAction.keys, ['m2']);
    assert.deepEqual(readinessAction.notified, [{ key: 'm2', taskIds: 't2,t4' }]);
    assert.equal(readinessAction.reason, '任务/验证事件达标·待确认（未勾 m2；团队 team-abc；任务 t2、t4）', '★ readiness reason 逐字');
    assert.equal(Object.hasOwn(readinessAction, 'text'), false, '★ planner 不生成 readiness 正文（由 index 调 buildTaskReadinessNotice）');
    assert.equal(progressAction.fingerprint, expectedFp);
    assert.equal(progressAction.reason, '目标进度行（未勾 3 项；状态变化）', '★ progress reason 逐字');
    assert.ok(progressAction.text.startsWith('【目标进度】'));
    assert.ok(progressAction.text.includes('未勾 3 项'));
    assert.ok(progressAction.text.includes('已达标·待确认 1 项'));
    assert.ok(progressAction.text.includes('下一项：m1/a1'));
    assert.ok(codepointLength(progressAction.text) <= 120);
    assert.equal(/[\r\n]/u.test(progressAction.text), false);
    // 整份计划 JSON-safe。
    assert.deepEqual(JSON.parse(JSON.stringify(plan)), plan);
});

test('plan + commit：已 notified 同签名不再动作；同回合 allowProgress=false 不刷进度；新回合指纹未变（含重启）也不发', () => {
    const first = planMilestoneReminderStep({
        entry: ENTRY0, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: READINESS_M2,
        currentStep: 12, currentTurn: 1, allowProgress: true, now: 5000,
    });
    const readinessAction = first.actions.find((a) => a.type === 'readiness');
    const progressAction = first.actions.find((a) => a.type === 'progress');
    let entry = first.entry;
    entry = commitMilestoneReminderAction({ entry, action: readinessAction, injected: true, currentStep: 12, currentTurn: 1, now: 5000 });
    entry = commitMilestoneReminderAction({ entry, action: progressAction, injected: true, currentStep: 12, currentTurn: 1, now: 5001 });
    assert.deepEqual(entry.readyPending, [], '★ 提醒送达后移出 pending');
    assert.deepEqual(entry.readyNotified, [{ key: 'm2', taskIds: 't2,t4', at: 5000 }], '★ 提醒送达后记入 notified');
    assert.equal(entry.lastInjectedStep, 12);
    assert.equal(entry.lastInjectedTurn, 1);
    assert.equal(entry.lastInjectedAt, 5000, '★ 进度行提交不改 lastInjectedAt');
    assert.equal(entry.lastProgressFingerprint, first.fingerprint);
    assert.equal(entry.lastProgressTurn, 1);
    assert.equal(entry.lastProgressAt, 5001);

    // 同回合下一步：allowProgress=false（本回合已发过进度行），状态未变 → 零动作、零变更。
    const sameTurn = planMilestoneReminderStep({
        entry, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: READINESS_M2,
        currentStep: 13, currentTurn: 1, allowProgress: false, now: 6000,
    });
    assert.deepEqual(sameTurn.actions, [], '★ 已 notified 同签名不再提醒、无进度动作');
    assert.equal(sameTurn.changed, false);
    assert.deepEqual(sameTurn.entry.readyNotified, [{ key: 'm2', taskIds: 't2,t4', at: 5000 }]);
    assert.equal(sameTurn.readyKeys.includes('m2'), true);

    // 新回合首步 allowProgress=true，但状态指纹未变 → 仍无动作。
    const nextTurn = planMilestoneReminderStep({
        entry, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: READINESS_M2,
        currentStep: 14, currentTurn: 2, allowProgress: true, now: 7000,
    });
    assert.deepEqual(nextTurn.actions, []);
    assert.equal(nextTurn.changed, false);

    // 重启：状态 JSON 往返后指纹 / notified 仍在 → 同状态不补发。
    const restarted = JSON.parse(JSON.stringify(entry));
    const afterRestart = planMilestoneReminderStep({
        entry: restarted, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: READINESS_M2,
        currentStep: 15, currentTurn: 3, allowProgress: true, now: 8000,
    });
    assert.deepEqual(afterRestart.actions, [], '★ 重启后同状态不重复提醒、不重发旧进度行');
    assert.equal(afterRestart.changed, false);
});

test('plan：就绪事件落在冷却中不丢（留 readyPending、无 readiness 动作）；冷却满足且仍 ready 才提醒；进度行不受冷却影响', () => {
    const coolingEntry = entryWith({ lastInjectedStep: 10, lastInjectedTurn: 2, lastInjectedAt: 1000 });
    const step11 = planMilestoneReminderStep({
        entry: coolingEntry, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: READINESS_M2,
        currentStep: 11, currentTurn: 3, allowProgress: false,
    });
    assert.deepEqual(step11.actions, [], '★ 冷却中无 readiness 动作（也无陈旧 / 进度）');
    assert.deepEqual(step11.entry.readyPending, [{ key: 'm2', taskIds: 't2,t4', sinceStep: 11 }], '★ 冷却中事件留在 readyPending 不丢');
    assert.deepEqual(step11.entry.readyNotified, []);
    assert.equal(step11.entry.lastInjectedStep, 10, '★ 未注入不改冷却起点');
    assert.equal(step11.changed, true);
    assert.deepEqual(step11.readyKeys, ['m2'], '★ readyKeys 是当前就绪集（不代表已送达）');
    assert.ok(step11.fingerprint !== '');

    // 冷却中但状态变化：进度行照样出（进度不占就绪 / 陈旧冷却）。
    const withProgress = planMilestoneReminderStep({
        entry: step11.entry, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: READINESS_M2,
        currentStep: 12, currentTurn: 3, allowProgress: true,
    });
    assert.deepEqual(withProgress.actions.map((a) => a.type), ['progress'], '★ 冷却只挡就绪 / 陈旧，不挡进度行');
    assert.equal(withProgress.entry.lastInjectedStep, 10);

    // 第 12、13 步仍冷却：pending 保留、sinceStep 不变。
    let entry = step11.entry;
    for (const step of [12, 13]) {
        const p = planMilestoneReminderStep({
            entry, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: READINESS_M2,
            currentStep: step, currentTurn: 3, allowProgress: false,
        });
        assert.deepEqual(p.actions, [], `★ 第 ${step} 步仍在冷却`);
        assert.deepEqual(p.entry.readyPending, [{ key: 'm2', taskIds: 't2,t4', sinceStep: 11 }], '★ 冷却期间 pending 保留且 sinceStep 不变');
        entry = p.entry;
    }

    // 第 14 步：14 - 10 = 4 → 冷却满足且仍 ready → readiness。
    const step14 = planMilestoneReminderStep({
        entry, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: READINESS_M2,
        currentStep: 14, currentTurn: 4, allowProgress: false,
    });
    assert.deepEqual(step14.actions.map((a) => a.type), ['readiness'], '★ 冷却满足后仍 ready → 提醒');
    assert.deepEqual(step14.actions[0].keys, ['m2']);
    assert.deepEqual(step14.entry.readyPending, [{ key: 'm2', taskIds: 't2,t4', sinceStep: 11 }], '★ plan.entry 尚未提交注入结果，事件仍在 pending 待 commit 移除');

    const committed = commitMilestoneReminderAction({ entry: step14.entry, action: step14.actions[0], injected: true, currentStep: 14, currentTurn: 4, now: 9000 });
    assert.deepEqual(committed.readyPending, []);
    assert.deepEqual(committed.readyNotified, [{ key: 'm2', taskIds: 't2,t4', at: 9000 }]);
    assert.equal(committed.lastInjectedStep, 14);
    assert.equal(committed.lastInjectedTurn, 4);
    assert.equal(committed.lastInjectedAt, 9000);
});

test('plan：任务签名变化 / 新增绑定任务 → 旧 notified 作废、作为新事件重新提醒；teamId 缺失为空、tasks 坏回退 targetKey、任务 id 去重', () => {
    const notifiedEntry = entryWith({
        lastInjectedStep: 10, lastInjectedTurn: 2, lastInjectedAt: 8000,
        readyNotified: [{ key: 'm2', taskIds: 't2,t4', at: 8000 }],
    });
    // 同一目标 m2 增加通过任务 t5 → taskIds 变化 → 旧 notified 删除、新事件进 pending。
    const readyNewSig = readinessOf([readyItem('m2', ['t2', 't4', 't5'])]);
    const p21 = planMilestoneReminderStep({
        entry: notifiedEntry, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: readyNewSig,
        currentStep: 21, currentTurn: 3, allowProgress: false,
    });
    assert.deepEqual(p21.entry.readyNotified, [], '★ 同 key 签名变了 → 旧 notified 作废');
    assert.deepEqual(p21.entry.readyPending, [{ key: 'm2', taskIds: 't2,t4,t5', sinceStep: 21 }], '★ 签名变化算新事件');
    assert.deepEqual(p21.actions.map((a) => a.type), ['readiness']);
    assert.deepEqual(p21.actions[0].notified, [{ key: 'm2', taskIds: 't2,t4,t5' }]);
    assert.equal(p21.actions[0].reason, '任务/验证事件达标·待确认（未勾 m2；团队 team-abc；任务 t2、t4、t5）');
    const afterSig = commitMilestoneReminderAction({ entry: p21.entry, action: p21.actions[0], injected: true, currentStep: 21, currentTurn: 3, now: 9000 });
    assert.deepEqual(afterSig.readyNotified, [{ key: 'm2', taskIds: 't2,t4,t5', at: 9000 }]);
    assert.equal(afterSig.lastInjectedStep, 21);

    // 新目标 m1/a1 也 ready：m2 保持已通知；只提醒新目标，追加到 notified 末尾。
    const readyMore = readinessOf([readyItem('m1/a1', ['t9']), readyItem('m2', ['t2', 't4', 't5'])]);
    const p25 = planMilestoneReminderStep({
        entry: afterSig, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: readyMore,
        currentStep: 25, currentTurn: 4, allowProgress: false,
    });
    assert.deepEqual(p25.entry.readyPending, [{ key: 'm1/a1', taskIds: 't9', sinceStep: 25 }]);
    assert.deepEqual(p25.actions.map((a) => a.type), ['readiness']);
    assert.deepEqual(p25.actions[0].keys, ['m1/a1']);
    assert.equal(p25.actions[0].reason, '任务/验证事件达标·待确认（未勾 m1/a1；团队 team-abc；任务 t9）');
    const afterMore = commitMilestoneReminderAction({ entry: p25.entry, action: p25.actions[0], injected: true, currentStep: 25, currentTurn: 4, now: 9500 });
    // pending 按当前 ready 入参顺序排序：m1/a1 在前；commit 后空。notified 保留既有顺序 + 追加。
    assert.deepEqual(afterMore.readyNotified, [
        { key: 'm2', taskIds: 't2,t4,t5', at: 9000 },
        { key: 'm1/a1', taskIds: 't9', at: 9500 },
    ], '★ notified 保持既有顺序，新加入的追加到末尾');

    // reason：跨目标任务 id 去重（t2 只出现一次）；非 passed 任务不计入签名；tasks 坏回退 targetKey；teamId 缺失为空。
    const mixedItems = [
        readyItem('m1/a1', ['t1', 't2']),
        { state: 'ready', targetKey: 'm2', label: READY_LABEL, tasks: [
            { id: 't2', status: 'completed', verdict: '', outcome: 'passed' },
            { id: 't8', status: 'failed', verdict: '', outcome: 'blocked' },
            { id: 't9', status: 'pending', verdict: '', outcome: 'pending' },
        ] },
        { state: 'ready', targetKey: 'm3/c1', label: READY_LABEL, tasks: 'bad' },
    ];
    const mixedPlan = planMilestoneReminderStep({
        entry: ENTRY0, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: readinessOf(mixedItems, { teamId: '' }),
        currentStep: 5, currentTurn: 1, allowProgress: false,
    });
    assert.deepEqual(mixedPlan.entry.readyPending, [
        { key: 'm1/a1', taskIds: 't1,t2', sinceStep: 5 },
        { key: 'm2', taskIds: 't2', sinceStep: 5 },
        { key: 'm3/c1', taskIds: 'm3/c1', sinceStep: 5 },
    ], '★ 只收 outcome=passed 的 id；tasks 坏 → 回退 targetKey');
    assert.equal(mixedPlan.actions[0].reason, '任务/验证事件达标·待确认（未勾 m1/a1、m2、m3/c1；团队 ；任务 t1、t2、m3/c1）', '★ taskIds 去重；teamId 缺失为空');
});

test('plan：目标不再 ready（被勾 / 豁免 / 暂停 / 任务未通过）→ 观测时从 readyPending / readyNotified 删除，冷却后也不补发；重新 ready 记新事件', () => {
    // pending 中的目标不再 ready：冷却到期也不补发。
    const coolingEntry = entryWith({ lastInjectedStep: 10, lastInjectedTurn: 2, lastInjectedAt: 1000 });
    const p11 = planMilestoneReminderStep({
        entry: coolingEntry, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: READINESS_M2,
        currentStep: 11, currentTurn: 3, allowProgress: false,
    });
    assert.deepEqual(p11.entry.readyPending.length, 1);
    for (const [name, taskReadiness] of [
        ['ready 消失（taskReadiness=null）', null],
        ['目标变 pending', readinessOf([{ ...readyItem('m2', ['t2', 't4']), state: 'pending', label: '' }])],
        ['目标变 blocked', readinessOf([{ ...readyItem('m2', ['t2', 't4']), state: 'blocked', label: '' }])],
    ]) {
        const p14 = planMilestoneReminderStep({
            entry: p11.entry, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness,
            currentStep: 14, currentTurn: 4, allowProgress: false,
        });
        assert.deepEqual(p14.entry.readyPending, [], `★ ${name}：观测时从 readyPending 移除（不补发）`);
        assert.deepEqual(p14.entry.readyNotified, []);
        assert.deepEqual(p14.actions, [], `★ ${name}：冷却已满足也不提醒`);
        assert.deepEqual(p14.readyKeys, []);
        assert.equal(p14.changed, true);
    }

    // notified 中的目标不再 ready：被 accept 勾掉 / 豁免后清理 notified；之后重新 ready 记 new event（新 sinceStep）。
    const notifiedEntry = entryWith({ lastInjectedStep: 12, lastInjectedTurn: 1, lastInjectedAt: 5000, readyNotified: [{ key: 'm2', taskIds: 't2,t4', at: 5000 }] });
    const p20 = planMilestoneReminderStep({
        entry: notifiedEntry, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: null,
        currentStep: 20, currentTurn: 2, allowProgress: false,
    });
    assert.deepEqual(p20.entry.readyNotified, [], '★ 不再 ready → notified 清除');
    assert.deepEqual(p20.entry.readyPending, []);
    assert.deepEqual(p20.actions, []);
    // 再次 ready：新事件（新 sinceStep），不是旧 notified。
    const p21 = planMilestoneReminderStep({
        entry: p20.entry, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: READINESS_M2,
        currentStep: 21, currentTurn: 3, allowProgress: false,
    });
    assert.deepEqual(p21.entry.readyNotified, []);
    assert.deepEqual(p21.entry.readyPending, [{ key: 'm2', taskIds: 't2,t4', sinceStep: 21 }], '★ 重新 ready → 记新事件、新 sinceStep');
    assert.deepEqual(p21.actions.map((a) => a.type), ['readiness']);

    // 目标被勾掉（账本 accept m2）：未勾清单变化 → 暂停 / 已处理目标不再出现在 pendingKeys；陈旧计时重置。
    const notifiedEntry2 = entryWith({ lastInjectedStep: 12, lastInjectedTurn: 1, lastInjectedAt: 5000, readyNotified: [{ key: 'm2', taskIds: 't2,t4', at: 5000 }] });
    const p22 = planMilestoneReminderStep({
        entry: notifiedEntry2, contract: CANONICAL, ledgerEntries: [DECLARE, ACCEPT_M2], taskReadiness: null,
        currentStep: 22, currentTurn: 4, allowProgress: false,
    });
    assert.deepEqual(p22.entry.readyNotified, []);
    assert.deepEqual(p22.pendingKeys, ['m1/a1', 'm3/c1'], '★ 已勾的 m2 不再算未勾');
    assert.equal(p22.pendingCount, 2);
    assert.equal(p22.entry.lastPendingChangeStep, 22, '★ 清单变化 → 陈旧计时重置为当前步');
    assert.deepEqual(p22.actions, [], '★ 清单变化当步不走陈旧兜底');
});

test('plan：陈旧兜底 —— 首次 eligible 起 15 步不发 / 第 16 步发（带未勾清单与 reason）；注入后再等 16 步；清单变化重置计时', () => {
    // 第 1 步首次 eligible（无就绪、无进度）：只初始化计时与签名，无动作。
    const p1 = planMilestoneReminderStep({ entry: ENTRY0, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: null, currentStep: 1, currentTurn: 1, allowProgress: false });
    assert.deepEqual(p1.actions, [], '★ 首次 eligible 当步不陈旧');
    assert.equal(p1.entry.lastPendingChangeStep, 1);
    assert.ok(p1.entry.lastPendingSignature !== '');
    assert.equal(p1.changed, true);

    // 第 2..16 步：距清单变化 15 步以内不发。
    for (const step of [2, 5, 10, 16]) {
        const p = planMilestoneReminderStep({ entry: p1.entry, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: null, currentStep: step, currentTurn: 2, allowProgress: false });
        assert.deepEqual(p.actions, [], `★ 第 ${step} 步（gap ${step - 1} < 16）不走陈旧兜底`);
        assert.equal(p.entry.lastStaleAttemptStep, 0);
    }

    // 第 17 步：连续 16 步无更新 → 陈旧兜底一次。
    const p17 = planMilestoneReminderStep({ entry: p1.entry, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: null, currentStep: 17, currentTurn: 4, allowProgress: false, now: 7000 });
    assert.deepEqual(p17.actions.map((a) => a.type), ['stale'], '★ 第 16 步（current - lastPendingChangeStep = 16）走陈旧兜底');
    const stale = p17.actions[0];
    assert.ok(stale.text.startsWith('【里程碑更新提醒·兜底】'));
    assert.ok(stale.text.includes('已连续 16 个模型步没有验收更新'));
    assert.ok(stale.text.includes('仍有未勾项'));
    assert.ok(stale.text.includes('· m1/a1 里程碑更新提醒'));
    assert.ok(stale.text.includes('· m2 面板收成两列'));
    assert.ok(stale.text.includes('· m3/c1 dist/client.js 的构建产物不同步问题已修复'));
    assert.equal(stale.text.includes(READY_LABEL), false, '★ 无 ready 目标不出现达标标签');
    assert.deepEqual(stale.keys, ['m1/a1', 'm2', 'm3/c1']);
    assert.equal(stale.reason, '陈旧兜底：已连续 16 个模型步没有验收更新且仍有未勾项（未勾 m1/a1、m2、m3/c1）', '★ 陈旧 reason 逐字（N 为实际步差）');
    for (const banned of ['已自动记为完成', '已完成', '已勾选', '命中可能的完成句']) {
        assert.equal(stale.text.includes(banned), false, `★ 陈旧文案不出现虚假完成 / 旧口径：${banned}`);
        assert.equal(stale.reason.includes(banned), false, `★ 陈旧 reason 不复用旧口径：${banned}`);
    }
    assert.ok(codepointLength(stale.text) <= 800);
    assert.equal(p17.entry.lastStaleAttemptStep, 0, '★ plan.entry 尚未提交本次尝试结果');

    // 实际注入后：lastStaleAttemptStep / lastInjected* 更新；再等 16 步。
    const committed = commitMilestoneReminderAction({ entry: p17.entry, action: stale, injected: true, currentStep: 17, currentTurn: 4, now: 7000 });
    assert.equal(committed.lastStaleAttemptStep, 17);
    assert.equal(committed.lastInjectedStep, 17);
    assert.equal(committed.lastInjectedTurn, 4);
    assert.equal(committed.lastInjectedAt, 7000);
    for (const step of [18, 25, 32]) {
        const p = planMilestoneReminderStep({ entry: committed, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: null, currentStep: step, currentTurn: 5, allowProgress: false });
        assert.deepEqual(p.actions, [], `★ 注入后第 ${step} 步（nudge gap ${step - 17} < 16）不再发`);
        assert.equal(p.entry.lastStaleAttemptStep, 17);
    }
    const p33 = planMilestoneReminderStep({ entry: committed, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: null, currentStep: 33, currentTurn: 9, allowProgress: false });
    assert.deepEqual(p33.actions.map((a) => a.type), ['stale'], '★ 注入后第 16 步仍无更新再次到点');
    assert.ok(p33.actions[0].text.includes('已连续 32 个模型步没有验收更新'), '★ N 为实际步差（33 - 1 = 32）');
    assert.equal(p33.actions[0].reason, '陈旧兜底：已连续 32 个模型步没有验收更新且仍有未勾项（未勾 m1/a1、m2、m3/c1）');

    // 清单变化（accept m2）：签名变化 → lastPendingChangeStep 重置为当前步，陈旧重新计时 16 步。
    const p20 = planMilestoneReminderStep({ entry: committed, contract: CANONICAL, ledgerEntries: [DECLARE, ACCEPT_M2], taskReadiness: null, currentStep: 20, currentTurn: 5, allowProgress: false });
    assert.deepEqual(p20.pendingKeys, ['m1/a1', 'm3/c1']);
    assert.notEqual(p20.entry.lastPendingSignature, committed.lastPendingSignature);
    assert.equal(p20.entry.lastPendingChangeStep, 20, '★ 清单变化重置计时');
    assert.deepEqual(p20.actions, [], '★ 清单变化当步不走陈旧兜底');
    const p35 = planMilestoneReminderStep({ entry: p20.entry, contract: CANONICAL, ledgerEntries: [DECLARE, ACCEPT_M2], taskReadiness: null, currentStep: 35, currentTurn: 7, allowProgress: false });
    assert.deepEqual(p35.actions, [], '★ 清单变化后 15 步不发');
    const p36 = planMilestoneReminderStep({ entry: p20.entry, contract: CANONICAL, ledgerEntries: [DECLARE, ACCEPT_M2], taskReadiness: null, currentStep: 36, currentTurn: 8, allowProgress: false });
    assert.deepEqual(p36.actions.map((a) => a.type), ['stale'], '★ 清单变化后第 16 步（且距上次注入 19 步）再发');
    assert.ok(p36.actions[0].text.includes('已连续 16 个模型步没有验收更新'));
    assert.deepEqual(p36.actions[0].keys, ['m1/a1', 'm3/c1']);
    assert.equal(p36.actions[0].text.includes('· m2 '), false);

    // 陈旧带就绪目标（readyKeys 非空但本步无就绪动作，例如已 notified）：只有 ready 项标达标，未勾计数不变。
    const notifiedEntry = entryWith({ lastPendingSignature: p1.entry.lastPendingSignature, lastPendingChangeStep: 1, lastInjectedStep: 2, lastInjectedTurn: 1, lastInjectedAt: 10, readyNotified: [{ key: 'm2', taskIds: 't2,t4', at: 10 }] });
    const p30 = planMilestoneReminderStep({ entry: notifiedEntry, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: READINESS_M2, currentStep: 30, currentTurn: 3, allowProgress: false });
    assert.deepEqual(p30.actions.map((a) => a.type), ['stale'], '★ 已 notified 不再有就绪动作，陈旧可发');
    assert.ok(p30.actions[0].text.includes('· m1/a1 里程碑更新提醒'));
    assert.ok(p30.actions[0].text.includes(`· m2 面板收成两列 [${READY_LABEL}]`), '★ 已就绪未勾项在陈旧清单里标 [已达标·待确认]');
    assert.ok(p30.actions[0].text.includes('未勾 3 项') || p30.actions[0].text.includes('未勾清单：'), '★ 就绪不算完成，仍是未勾清单');
    assert.ok(p30.actions[0].text.includes('（共 3 项）'), '★ 就绪项仍计入未勾项数');
});

test('plan：readiness 优先于 stale（同一步两者都满足只出 readiness）；动作顺序固定，不超三类', () => {
    const p1 = planMilestoneReminderStep({ entry: ENTRY0, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: null, currentStep: 1, currentTurn: 1, allowProgress: false });
    assert.deepEqual(p1.actions, []);
    // 第 20 步：陈旧确实到期（清单变化于 1，上次注入 0）且 m2 新 ready（冷却不挡）。
    assert.equal(milestoneStaleDue({ currentStep: 20, lastPendingChangeStep: 1, lastInjectedStep: 0, lastStaleAttemptStep: 0 }), true, '★ 前提：同一步陈旧到期');
    const p20 = planMilestoneReminderStep({ entry: p1.entry, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: READINESS_M2, currentStep: 20, currentTurn: 4, allowProgress: false });
    assert.deepEqual(p20.actions.map((a) => a.type), ['readiness'], '★ readiness 优先，不与 stale 同时出现');
    assert.deepEqual(p20.entry.readyPending, [{ key: 'm2', taskIds: 't2,t4', sinceStep: 20 }]);

    // allowProgress:true → readiness → progress（仍无 stale）。
    const p20p = planMilestoneReminderStep({ entry: p1.entry, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: READINESS_M2, currentStep: 20, currentTurn: 4, allowProgress: true });
    assert.deepEqual(p20p.actions.map((a) => a.type), ['readiness', 'progress'], '★ 固定顺序 readiness → progress');
    assert.equal(p20p.actions.some((a) => a.type === 'stale'), false);
    assert.equal(new Set(p20p.actions.map((a) => a.type)).size, p20p.actions.length, '★ 同类动作不重复');

    // readiness 实际注入后，陈旧重新受 lastInjectedStep 约束（至少再等 16 步）。
    const afterReady = commitMilestoneReminderAction({ entry: p20.entry, action: p20.actions[0], injected: true, currentStep: 20, currentTurn: 4, now: 1000 });
    const p21 = planMilestoneReminderStep({ entry: afterReady, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: READINESS_M2, currentStep: 21, currentTurn: 5, allowProgress: false });
    assert.deepEqual(p21.actions, [], '★ 就绪提醒注入后，陈旧至少再等 16 步');
    // 就绪提醒注入后把 lastInjected* 推走：第 35 步仍不够（35-20=15）；第 36 步陈旧到期（仍无新 ready 事件）。
    const p35 = planMilestoneReminderStep({ entry: afterReady, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: READINESS_M2, currentStep: 35, currentTurn: 6, allowProgress: false });
    assert.deepEqual(p35.actions, []);
    const p36 = planMilestoneReminderStep({ entry: afterReady, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: READINESS_M2, currentStep: 36, currentTurn: 7, allowProgress: false });
    assert.deepEqual(p36.actions.map((a) => a.type), ['stale']);
    assert.ok(p36.actions[0].text.includes(`· m2 面板收成两列 [${READY_LABEL}]`), '★ 已 notified 的仍 ready 目标在陈旧清单仍标 [已达标·待确认]');
});

test('plan：多条就绪一次至多提醒 3 条，其余留在 readyPending 不丢，下一轮冷却满足后再提醒', () => {
    const c5 = simpleContract(5);
    const d5 = declareOf(c5);
    const r5 = readinessOf(['m1', 'm2', 'm3', 'm4', 'm5'].map((key, i) => readyItem(key, [`t${i + 1}`])));
    const start = normalizeMilestoneReminderState({ sessions: { s: { stepSeq: 1 } } }).sessions.s;
    const p5 = planMilestoneReminderStep({ entry: start, contract: c5, ledgerEntries: [d5], taskReadiness: r5, currentStep: 5, currentTurn: 1, allowProgress: false });
    assert.equal(p5.pendingCount, 5);
    assert.deepEqual(p5.readyKeys, ['m1', 'm2', 'm3', 'm4', 'm5']);
    assert.deepEqual(p5.entry.readyPending, [
        { key: 'm1', taskIds: 't1', sinceStep: 5 },
        { key: 'm2', taskIds: 't2', sinceStep: 5 },
        { key: 'm3', taskIds: 't3', sinceStep: 5 },
        { key: 'm4', taskIds: 't4', sinceStep: 5 },
        { key: 'm5', taskIds: 't5', sinceStep: 5 },
    ], '★ readyPending 按当前 ready 入参顺序排序');
    assert.deepEqual(p5.actions.map((a) => a.type), ['readiness']);
    assert.deepEqual(p5.actions[0].keys, ['m1', 'm2', 'm3'], '★ 一次至多提醒 3 条');
    assert.deepEqual(p5.actions[0].notified, [
        { key: 'm1', taskIds: 't1' },
        { key: 'm2', taskIds: 't2' },
        { key: 'm3', taskIds: 't3' },
    ]);
    assert.equal(p5.actions[0].reason, '任务/验证事件达标·待确认（未勾 m1、m2、m3；团队 team-abc；任务 t1、t2、t3）', '★ reason 只列本次 notified 的目标 / 任务');

    let entry = commitMilestoneReminderAction({ entry: p5.entry, action: p5.actions[0], injected: true, currentStep: 5, currentTurn: 1, now: 500 });
    assert.deepEqual(entry.readyPending.map((e) => e.key), ['m4', 'm5'], '★ 超过 3 条的留在 readyPending 不丢');
    assert.deepEqual(entry.readyPending.map((e) => e.sinceStep), [5, 5]);
    assert.deepEqual(entry.readyNotified.map((e) => e.key), ['m1', 'm2', 'm3']);
    assert.equal(entry.lastInjectedStep, 5);

    // 冷却中（第 6、7、8 步）：不提醒、pending 保留且 sinceStep 不变。
    for (const step of [6, 7, 8]) {
        const p = planMilestoneReminderStep({ entry, contract: c5, ledgerEntries: [d5], taskReadiness: r5, currentStep: step, currentTurn: 2, allowProgress: false });
        assert.deepEqual(p.actions, [], `★ 冷却中第 ${step} 步不提醒、不丢`);
        assert.deepEqual(p.entry.readyPending, [{ key: 'm4', taskIds: 't4', sinceStep: 5 }, { key: 'm5', taskIds: 't5', sinceStep: 5 }]);
        entry = p.entry;
    }
    // 第 9 步：9 - 5 = 4 → 提醒剩余的 m4、m5。
    const p9 = planMilestoneReminderStep({ entry, contract: c5, ledgerEntries: [d5], taskReadiness: r5, currentStep: 9, currentTurn: 3, allowProgress: false });
    assert.deepEqual(p9.actions.map((a) => a.type), ['readiness']);
    assert.deepEqual(p9.actions[0].keys, ['m4', 'm5']);
    assert.deepEqual(p9.actions[0].notified, [{ key: 'm4', taskIds: 't4' }, { key: 'm5', taskIds: 't5' }]);
    assert.equal(p9.actions[0].reason, '任务/验证事件达标·待确认（未勾 m4、m5；团队 team-abc；任务 t4、t5）');
    const done = commitMilestoneReminderAction({ entry: p9.entry, action: p9.actions[0], injected: true, currentStep: 9, currentTurn: 3, now: 900 });
    assert.deepEqual(done.readyPending, []);
    assert.deepEqual(done.readyNotified.map((e) => e.key), ['m1', 'm2', 'm3', 'm4', 'm5']);
    assert.equal(done.lastInjectedStep, 9);
    const p10 = planMilestoneReminderStep({ entry: done, contract: c5, ledgerEntries: [d5], taskReadiness: r5, currentStep: 10, currentTurn: 4, allowProgress: false });
    assert.deepEqual(p10.actions, [], '★ 全部提醒过后无动作');
    assert.equal(p10.changed, false);
});

test('plan：进度行 —— allowProgress=false 同回合不刷；新回合指纹变化才发；指纹未变（含重启后）不发；进度不写 lastInjected* / 陈旧尝试', () => {
    // 同回合禁用进度：首见仍初始化签名 / 计时，但没有 progress 动作、不写指纹。
    const blocked = planMilestoneReminderStep({ entry: ENTRY0, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: null, currentStep: 1, currentTurn: 1, allowProgress: false, now: 400 });
    assert.deepEqual(blocked.actions, [], '★ allowProgress=false → 本回合不刷进度行');
    assert.ok(blocked.entry.lastPendingSignature !== '');
    assert.equal(blocked.entry.lastPendingChangeStep, 1);
    assert.equal(blocked.entry.lastProgressFingerprint, '', '★ 未发进度行不写指纹');
    assert.equal(blocked.entry.lastProgressTurn, 0);
    assert.equal(blocked.entry.lastProgressAt, 0);
    assert.equal(blocked.changed, true);
    // allowProgress 省略 → 默认 true；currentTurn=0（宿主回合号取不到）也可发。
    const turnZero = planMilestoneReminderStep({ entry: ENTRY0, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: null, currentStep: 1, currentTurn: 0, now: 450 });
    assert.deepEqual(turnZero.actions.map((a) => a.type), ['progress'], '★ allowProgress 缺省为 true');
    const zeroCommitted = commitMilestoneReminderAction({ entry: turnZero.entry, action: turnZero.actions[0], injected: true, currentStep: 1, currentTurn: 0, now: 450 });
    assert.equal(zeroCommitted.lastProgressFingerprint, turnZero.actions[0].fingerprint);
    assert.equal(zeroCommitted.lastProgressTurn, 0);
    assert.equal(zeroCommitted.lastProgressAt, 450);
    assert.equal(zeroCommitted.lastInjectedStep, 0, '★ 进度行永不更新 lastInjected*（turn 0 也按实际提交 0）');

    // 主流程：第 12 步 turn 1 首次状态变化 → progress。
    const p12 = planMilestoneReminderStep({ entry: ENTRY0, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: null, currentStep: 12, currentTurn: 1, allowProgress: true, now: 500 });
    assert.deepEqual(p12.actions.map((a) => a.type), ['progress']);
    const pa = p12.actions[0];
    assert.equal(pa.reason, '目标进度行（未勾 3 项；状态变化）');
    assert.equal(pa.fingerprint, p12.fingerprint);
    assert.ok(pa.text.startsWith('【目标进度】'));
    assert.ok(pa.text.includes('未勾 3 项'));
    assert.equal(pa.text.includes(READY_LABEL), false);
    assert.ok(codepointLength(pa.text) <= 120);
    const e1 = commitMilestoneReminderAction({ entry: p12.entry, action: pa, injected: true, currentStep: 12, currentTurn: 1, now: 500 });
    assert.equal(e1.lastProgressFingerprint, pa.fingerprint);
    assert.equal(e1.lastProgressTurn, 1);
    assert.equal(e1.lastProgressAt, 500);
    assert.equal(e1.lastInjectedStep, 0);
    assert.equal(e1.lastInjectedTurn, 0);
    assert.equal(e1.lastInjectedAt, 0);
    assert.equal(e1.lastStaleAttemptStep, 0, '★ 进度行不写陈旧尝试 / 不重置陈旧计时');
    assert.equal(e1.lastPendingChangeStep, 12, '★ 进度行不重置未勾清单计时');

    // 同回合状态变了（accept m2）但 allowProgress=false → 不再刷；fingerprint 已变，plan.entry 尚未写指纹。
    const entriesAccepted = [DECLARE, ACCEPT_M2];
    const sameTurn = planMilestoneReminderStep({ entry: e1, contract: CANONICAL, ledgerEntries: entriesAccepted, taskReadiness: null, currentStep: 13, currentTurn: 1, allowProgress: false });
    assert.deepEqual(sameTurn.actions, [], '★ 同回合已发过（allowProgress=false）即使状态变化也不刷进度行');
    assert.equal(sameTurn.pendingCount, 2);
    assert.equal(sameTurn.fingerprint !== e1.lastProgressFingerprint, true);
    assert.equal(sameTurn.entry.lastProgressFingerprint, e1.lastProgressFingerprint, '★ plan.entry 不含本次提交结果');

    // 新回合首步 allowProgress=true，状态变化 → 新指纹 → progress（计数更新）。
    const nextTurn = planMilestoneReminderStep({ entry: e1, contract: CANONICAL, ledgerEntries: entriesAccepted, taskReadiness: null, currentStep: 14, currentTurn: 2, allowProgress: true });
    assert.deepEqual(nextTurn.actions.map((a) => a.type), ['progress'], '★ 新回合首步且指纹变化 → 发进度行');
    assert.ok(nextTurn.actions[0].text.includes('未勾 2 项'));
    assert.equal(nextTurn.actions[0].text.includes('m2 面板收成两列'), false, '★ 已勾的 m2 不再出现在进度行');
    assert.notEqual(nextTurn.actions[0].fingerprint, e1.lastProgressFingerprint);
    const e2 = commitMilestoneReminderAction({ entry: nextTurn.entry, action: nextTurn.actions[0], injected: true, currentStep: 14, currentTurn: 2, now: 600 });
    assert.equal(e2.lastProgressFingerprint, nextTurn.actions[0].fingerprint);
    assert.equal(e2.lastProgressTurn, 2);
    assert.equal(e2.lastProgressAt, 600);

    // 后续任意回合 / 模型步，状态未变 → 指纹未变 → 永不重复进度行。
    for (const step of [15, 16, 30]) {
        const again = planMilestoneReminderStep({ entry: e2, contract: CANONICAL, ledgerEntries: entriesAccepted, taskReadiness: null, currentStep: step, currentTurn: step, allowProgress: true });
        assert.equal(again.actions.some((a) => a.type === 'progress'), false, `★ 指纹未变不发进度行（step ${step}）`);
        assert.equal(again.changed, false);
    }
    // 重启后指纹仍在状态里 → 同状态不补发旧行。
    const restarted = JSON.parse(JSON.stringify(e2));
    const afterRestart = planMilestoneReminderStep({ entry: restarted, contract: CANONICAL, ledgerEntries: entriesAccepted, taskReadiness: null, currentStep: 40, currentTurn: 40, allowProgress: true });
    assert.equal(afterRestart.actions.some((a) => a.type === 'progress'), false, '★ 重启后指纹仍在状态里 → 不补发');
    assert.equal(afterRestart.fingerprint, e2.lastProgressFingerprint);

    // allowProgress=false 明确挡住（即使新回合且指纹不同）；同状态 allowProgress=true 则发。
    const e3 = { ...e2, lastProgressFingerprint: 'fp1:old', lastProgressTurn: 2 };
    const sameTurnOld = planMilestoneReminderStep({ entry: e3, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: null, currentStep: 15, currentTurn: 2, allowProgress: false });
    assert.equal(sameTurnOld.actions.some((a) => a.type === 'progress'), false, '★ allowProgress=false 明确挡住');
    assert.equal(sameTurnOld.fingerprint !== 'fp1:old', true);
    const nextTurnOld = planMilestoneReminderStep({ entry: e3, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: null, currentStep: 15, currentTurn: 3, allowProgress: true });
    assert.equal(nextTurnOld.actions.some((a) => a.type === 'progress'), true, '★ 新回合 allowProgress=true 且指纹不同 → 进度行');
    // 非布尔 true 的 allowProgress（如 1）不触发（契约：=== true）。
    const truthy = planMilestoneReminderStep({ entry: ENTRY0, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: null, currentStep: 1, currentTurn: 1, allowProgress: 1 });
    assert.equal(truthy.actions.some((a) => a.type === 'progress'), false, '★ allowProgress 只认 === true');
});

test('plan：不 eligible → 清就绪待处理 / 已提醒、未勾签名与计时、进度指纹与时间；其余字段保留；恢复后不补发旧事件', () => {
    const dirty = entryWith({
        stepSeq: 5, lastInjectedStep: 4, lastInjectedTurn: 1, lastInjectedAt: 123,
        pendingFailedReminder: true, acceptanceFailedWatermark: 2,
        lastProgressFingerprint: 'fp1:old', lastProgressTurn: 3, lastProgressAt: 60,
        lastPendingSignature: 'ps1:old', lastPendingChangeStep: 2, lastStaleAttemptStep: 3,
        readyPending: [{ key: 'm2', taskIds: 't2,t4', sinceStep: 2 }],
        readyNotified: [{ key: 'm1/a1', taskIds: 't9', at: 50 }],
    });
    const before = cloneJson(dirty);
    const allAccepted = [
        DECLARE,
        acceptAcceptance('里程碑更新提醒接入统一注入出口', 'a1', '里程碑更新提醒'),
        ACCEPT_M2,
        acceptAcceptance('修复 dist/client.js 构建产物不同步', 'c1', 'dist/client.js 的构建产物不同步问题已修复'),
    ];
    const cases = [
        ['无契约', { contract: null, ledgerEntries: [DECLARE] }],
        ['未声明', { contract: CANONICAL, ledgerEntries: [] }],
        ['paused', { contract: CANONICAL, ledgerEntries: [DECLARE, { kind: 'pause', state: 'paused', reason: '歇会儿' }] }],
        ['complete', { contract: CANONICAL, ledgerEntries: [DECLARE, { kind: 'complete', reason: '完成' }] }],
        ['等确认完成', { contract: CANONICAL, ledgerEntries: [DECLARE, { kind: 'complete-requested', request: { status: 'pending' }, reason: '申请完成' }] }],
        ['等你拍板', { contract: CANONICAL, ledgerEntries: [DECLARE, { kind: 'pause', state: 'paused', reason: '等你拍板：界面只能人来定' }] }],
        ['全部勾完', { contract: CANONICAL, ledgerEntries: allAccepted }],
    ];
    for (const [name, inputs] of cases) {
        const p = planMilestoneReminderStep({ entry: dirty, ...inputs, taskReadiness: READINESS_M2, currentStep: 10, currentTurn: 2, allowProgress: true, now: 100 });
        assert.deepEqual(p.actions, [], `★ ${name}：不产生任何动作`);
        assert.equal(p.changed, true, `★ ${name}：清理需要落盘`);
        assert.equal(p.pendingCount, 0);
        assert.deepEqual(p.pendingKeys, []);
        assert.deepEqual(p.readyKeys, []);
        assert.equal(p.fingerprint, '');
        assert.deepEqual(p.entry.readyPending, [], `★ ${name}：清 readyPending`);
        assert.deepEqual(p.entry.readyNotified, [], `★ ${name}：清 readyNotified`);
        assert.equal(p.entry.lastPendingSignature, '');
        assert.equal(p.entry.lastPendingChangeStep, 0);
        assert.equal(p.entry.lastProgressFingerprint, '');
        assert.equal(p.entry.lastProgressTurn, 0);
        assert.equal(p.entry.lastProgressAt, 0);
        // 其余字段保留。
        assert.equal(p.entry.stepSeq, 5);
        assert.equal(p.entry.lastInjectedStep, 4);
        assert.equal(p.entry.lastInjectedTurn, 1);
        assert.equal(p.entry.lastInjectedAt, 123);
        assert.equal(p.entry.pendingFailedReminder, true);
        assert.equal(p.entry.acceptanceFailedWatermark, 2);
        assert.equal(p.entry.lastStaleAttemptStep, 3, '★ lastStaleAttemptStep 不在清理清单内，保留');
        // 已清理的状态再观测：不再变化（changed=false），无动作。
        const again = planMilestoneReminderStep({ entry: p.entry, ...inputs, taskReadiness: READINESS_M2, currentStep: 11, currentTurn: 3, allowProgress: true });
        assert.equal(again.changed, false, `★ ${name}：已清理后再次观测 changed=false`);
        assert.deepEqual(again.actions, []);
    }
    assert.deepEqual(dirty, before, '★ 不修改入参');

    // 暂停期间不攒事件；恢复后按新步号重新计 sinceStep，不沿用旧事件 / 旧指纹。
    const cleaned = planMilestoneReminderStep({ entry: dirty, contract: CANONICAL, ledgerEntries: [DECLARE, { kind: 'pause', state: 'paused', reason: 'x' }], taskReadiness: READINESS_M2, currentStep: 10, currentTurn: 2, allowProgress: true }).entry;
    const resumed = planMilestoneReminderStep({ entry: cleaned, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: READINESS_M2, currentStep: 20, currentTurn: 5, allowProgress: true });
    assert.deepEqual(resumed.entry.readyPending, [{ key: 'm2', taskIds: 't2,t4', sinceStep: 20 }], '★ 恢复后按新步号重新计 sinceStep');
    assert.deepEqual(resumed.entry.readyNotified, []);
    assert.equal(resumed.entry.lastPendingChangeStep, 20);
    assert.deepEqual(resumed.actions.map((a) => a.type), ['readiness', 'progress'], '★ 恢复后新事件 / 新指纹照常提醒');
    assert.ok(resumed.actions[1].text.includes('未勾 3 项'));
});

test('plan：不修改冻结入参、返回 JSON-safe；坏输入 / 抛错 getter 整体降级为空计划不抛错', () => {
    const frozenEntry = deepFreeze(entryWith({ readyPending: [{ key: 'm1', taskIds: 't1', sinceStep: 1 }], readyNotified: [{ key: 'm0', taskIds: 't0', at: 1 }] }));
    const frozenContract = deepFreeze(cloneJson(CANONICAL));
    const frozenLedger = deepFreeze(cloneJson([DECLARE]));
    const frozenReadiness = deepFreeze(cloneJson(READINESS_M2));
    const snapshot = JSON.stringify({ frozenEntry, frozenContract, frozenLedger, frozenReadiness });
    const plan = planMilestoneReminderStep({ entry: frozenEntry, contract: frozenContract, ledgerEntries: frozenLedger, taskReadiness: frozenReadiness, currentStep: 12, currentTurn: 2, allowProgress: true, now: 1000 });
    assert.equal(JSON.stringify({ frozenEntry, frozenContract, frozenLedger, frozenReadiness }), snapshot, '★ 冻结入参不被修改');
    assert.ok(plan.actions.length >= 1);
    assert.deepEqual(JSON.parse(JSON.stringify(plan)), plan, '★ plan JSON-safe');

    for (const bad of [undefined, null, 'x', 3, [], {}, { entry: 'bad', contract: null, ledgerEntries: 'bad' }]) {
        let p;
        assert.doesNotThrow(() => { p = planMilestoneReminderStep(bad); });
        assert.deepEqual(Object.keys(p).sort(), ['actions', 'changed', 'entry', 'fingerprint', 'pendingCount', 'pendingKeys', 'readyKeys']);
        assert.deepEqual(p.actions, []);
        assert.equal(p.changed, false);
        assert.equal(p.pendingCount, 0);
        assert.deepEqual(p.pendingKeys, []);
        assert.deepEqual(p.readyKeys, []);
        assert.equal(p.fingerprint, '');
        assert.deepEqual(JSON.parse(JSON.stringify(p)), p);
    }
    assert.deepEqual(planMilestoneReminderStep(null).entry, DEFAULT_V3_ENTRY);
    // 坏 taskReadiness 不产生就绪动作；进度照常。
    const badReadyPlan = planMilestoneReminderStep({ entry: ENTRY0, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: { items: 'bad' }, currentStep: 12, currentTurn: 1, allowProgress: true });
    assert.deepEqual(badReadyPlan.actions.map((a) => a.type), ['progress']);
    assert.deepEqual(badReadyPlan.readyKeys, []);
    assert.deepEqual(badReadyPlan.entry.readyPending, []);

    // 抛错 getter：整体 catch → 空计划、不推进状态、不抛错。
    const throwingReadiness = { get items() { throw new Error('boom'); } };
    let degraded;
    assert.doesNotThrow(() => {
        degraded = planMilestoneReminderStep({ entry: ENTRY0, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: throwingReadiness, currentStep: 12, currentTurn: 1, allowProgress: true });
    });
    assert.deepEqual(degraded.actions, []);
    assert.equal(degraded.changed, false);
    assert.deepEqual(degraded.entry, ENTRY0);
    assert.equal(degraded.pendingCount, 0);
    assert.deepEqual(degraded.pendingKeys, []);
    assert.deepEqual(degraded.readyKeys, []);
    assert.equal(degraded.fingerprint, '');
    // entry 是抛错 getter → 归一化降级为默认值，不抛错。
    const throwingEntry = { get stepSeq() { throw new Error('boom'); } };
    let p2;
    assert.doesNotThrow(() => {
        p2 = planMilestoneReminderStep({ entry: throwingEntry, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: READINESS_M2, currentStep: 12, currentTurn: 1, allowProgress: false });
    });
    assert.equal(p2.entry.stepSeq, 0);
    assert.equal(p2.pendingCount, 3);
    assert.equal(p2.entry.lastPendingChangeStep, 12);
    assert.deepEqual(p2.entry.readyPending, [{ key: 'm2', taskIds: 't2,t4', sinceStep: 12 }]);
});

// ── 状态机：commit ────────────────────────────────────────────────────────────

test('commitMilestoneReminderAction：非法 action / type → 原样返回归一化副本；坏容器 / 缺省 → 默认 v3 条目；不抛错、JSON-safe', () => {
    const entry = entryWith({
        stepSeq: 3, lastInjectedStep: 2, pendingFailedReminder: true, acceptanceFailedWatermark: 4,
        readyPending: [{ key: 'm1', taskIds: 't1', sinceStep: 1 }], readyNotified: [{ key: 'm0', taskIds: 't0', at: 5 }], lastProgressFingerprint: 'old',
    });
    const before = cloneJson(entry);
    for (const action of [null, undefined, {}, { type: 'unknown' }, { type: 123 }, 'readiness', 3, []]) {
        const out = commitMilestoneReminderAction({ entry, action, injected: true, suppressed: true, currentStep: 99, currentTurn: 9, now: 999 });
        assert.deepEqual(out, entry, `★ 非法 action ${JSON.stringify(action)} 不改任何字段`);
        assert.notEqual(out, entry, '★ 返回归一化新对象');
    }
    assert.deepEqual(entry, before, '★ 不修改入参');
    for (const bad of [undefined, null, 'x', 3, []]) {
        let out;
        assert.doesNotThrow(() => { out = commitMilestoneReminderAction(bad); });
        assert.deepEqual(out, DEFAULT_V3_ENTRY);
    }
    // 坏 entry 也能按规范默认值提交合法动作。
    const fromBad = commitMilestoneReminderAction({ entry: 'bad', action: { type: 'stale' }, injected: true, currentStep: 7, currentTurn: 2, now: 123 });
    assert.equal(fromBad.lastStaleAttemptStep, 7);
    assert.equal(fromBad.lastInjectedStep, 7);
    assert.equal(fromBad.lastInjectedTurn, 2);
    assert.equal(fromBad.lastInjectedAt, 123);
    assert.deepEqual(Object.keys(fromBad), Object.keys(DEFAULT_V3_ENTRY));
    assert.deepEqual(JSON.parse(JSON.stringify(fromBad)), fromBad);
    // entry getter 抛错 → 默认条目，不抛错。
    const throwingEntry = { get stepSeq() { throw new Error('boom'); } };
    let out2;
    assert.doesNotThrow(() => { out2 = commitMilestoneReminderAction({ entry: throwingEntry, action: { type: 'progress', fingerprint: 'fp' }, injected: true, currentStep: 3, currentTurn: 1, now: 10 }); });
    assert.equal(out2.stepSeq, 0);
    assert.equal(out2.lastProgressFingerprint, 'fp');
});

test('commitMilestoneReminderAction（readiness）：injected=true 更新 lastInjected*；suppressed=true 也移 pending / 写 notified 但不更新 lastInjected*；两者皆非 true 不改', () => {
    const base = entryWith({
        stepSeq: 10,
        readyPending: [{ key: 'm1', taskIds: 't1', sinceStep: 3 }, { key: 'm2', taskIds: 't2,t3', sinceStep: 4 }, { key: 'm3', taskIds: 't5', sinceStep: 5 }],
        readyNotified: [{ key: 'm0', taskIds: 't0', at: 1 }],
        lastProgressFingerprint: 'fp-keep', lastProgressTurn: 2, lastProgressAt: 20, lastStaleAttemptStep: 6,
        lastPendingSignature: 'sig-keep', lastPendingChangeStep: 2,
    });
    const before = cloneJson(base);
    const action = { type: 'readiness', keys: ['m1', 'm2'], notified: [{ key: 'm1', taskIds: 't1' }, { key: 'm2', taskIds: 't2,t3' }], reason: 'x' };
    const expectedNotified = [
        { key: 'm0', taskIds: 't0', at: 1 },
        { key: 'm1', taskIds: 't1', at: 5000 },
        { key: 'm2', taskIds: 't2,t3', at: 5000 },
    ];

    const injected = commitMilestoneReminderAction({ entry: base, action, injected: true, suppressed: false, currentStep: 12, currentTurn: 3, now: 5000 });
    assert.deepEqual(injected.readyPending, [{ key: 'm3', taskIds: 't5', sinceStep: 5 }], '★ 从 readyPending 删除 action.keys');
    assert.deepEqual(injected.readyNotified, expectedNotified, '★ 写入 readyNotified（at=now），已有条目保留');
    assert.equal(injected.lastInjectedStep, 12);
    assert.equal(injected.lastInjectedTurn, 3);
    assert.equal(injected.lastInjectedAt, 5000);
    assert.equal(injected.lastProgressFingerprint, 'fp-keep');
    assert.equal(injected.lastProgressTurn, 2);
    assert.equal(injected.lastProgressAt, 20);
    assert.equal(injected.lastStaleAttemptStep, 6);
    assert.equal(injected.lastPendingSignature, 'sig-keep');
    assert.equal(injected.lastPendingChangeStep, 2);
    assert.equal(injected.pendingFailedReminder, false);
    assert.equal(injected.acceptanceFailedWatermark, -1);
    assert.deepEqual(base, before, '★ 不改入参');

    const suppressed = commitMilestoneReminderAction({ entry: base, action, injected: false, suppressed: true, currentStep: 12, currentTurn: 3, now: 5000 });
    assert.deepEqual(suppressed.readyPending, [{ key: 'm3', taskIds: 't5', sinceStep: 5 }], '★ suppressed：事件移出 pending（不再重试）');
    assert.deepEqual(suppressed.readyNotified, expectedNotified, '★ suppressed：照常记入 notified');
    assert.equal(suppressed.lastInjectedStep, 0, '★ suppressed：不更新 lastInjectedStep');
    assert.equal(suppressed.lastInjectedTurn, 0);
    assert.equal(suppressed.lastInjectedAt, 0);
    assert.equal(suppressed.lastStaleAttemptStep, 6);

    for (const flags of [{ injected: false, suppressed: false }, { injected: 1, suppressed: 'yes' }, {}, { injected: null, suppressed: undefined }]) {
        const untouched = commitMilestoneReminderAction({ entry: base, action, ...flags, currentStep: 12, currentTurn: 3, now: 5000 });
        assert.deepEqual(untouched, base, `★ ${JSON.stringify(flags)}：两者皆非 true → 完全不改（事件留 pending 下次重试）`);
    }
    // injected && suppressed 同时 true → 按 injected 更新 lastInjected*。
    const both = commitMilestoneReminderAction({ entry: base, action, injected: true, suppressed: true, currentStep: 12, currentTurn: 3, now: 5000 });
    assert.equal(both.lastInjectedStep, 12);
    assert.deepEqual(both.readyPending, [{ key: 'm3', taskIds: 't5', sinceStep: 5 }]);
    assert.deepEqual(both.readyNotified, expectedNotified);
    assert.deepEqual(base, before);
});

test('commitMilestoneReminderAction（readiness）：已 notified 的同 key 更新 taskIds/at 且保持位置；坏 notified 忽略；keys 单独也能移除 pending；上限 100', () => {
    const base = entryWith({
        readyPending: [{ key: 'm2', taskIds: 't2', sinceStep: 1 }, { key: 'm3', taskIds: 't3', sinceStep: 1 }],
        readyNotified: [{ key: 'm1', taskIds: 't1', at: 10 }, { key: 'm2', taskIds: 't2', at: 20 }],
    });
    const updated = commitMilestoneReminderAction({
        entry: base,
        action: { type: 'readiness', keys: ['m2'], notified: [{ key: 'm2', taskIds: 't2,t9' }, { key: 'm4', taskIds: 't4' }] },
        injected: true, currentStep: 30, currentTurn: 4, now: 9000,
    });
    assert.deepEqual(updated.readyNotified, [
        { key: 'm1', taskIds: 't1', at: 10 },
        { key: 'm2', taskIds: 't2,t9', at: 9000 },
        { key: 'm4', taskIds: 't4', at: 9000 },
    ], '★ 同 key 更新 taskIds / at 且保持原位置；新 key 追加到末尾');
    assert.deepEqual(updated.readyPending, [{ key: 'm3', taskIds: 't3', sinceStep: 1 }]);

    const onlyKeys = commitMilestoneReminderAction({
        entry: base,
        action: { type: 'readiness', keys: ['m3'], notified: [null, 3, 'x', { taskIds: 't' }, { key: '' }, { key: '   ' }] },
        injected: true, currentStep: 30, currentTurn: 4, now: 9000,
    });
    assert.deepEqual(onlyKeys.readyPending, [{ key: 'm2', taskIds: 't2', sinceStep: 1 }], '★ action.keys 单独也能移除 pending');
    assert.deepEqual(onlyKeys.readyNotified, [{ key: 'm1', taskIds: 't1', at: 10 }, { key: 'm2', taskIds: 't2', at: 20 }], '★ 坏 notified 项全部忽略');
    assert.equal(onlyKeys.lastInjectedStep, 30);

    // notified 的 taskIds 非字符串 → ''；缺 keys 数组也能只按 notified 清理。
    const badTaskIds = commitMilestoneReminderAction({
        entry: entryWith({ readyPending: [{ key: 'm5', taskIds: 't5', sinceStep: 1 }, { key: 'm6', taskIds: 't6', sinceStep: 1 }] }),
        action: { type: 'readiness', notified: [{ key: 'm5', taskIds: 99 }] },
        injected: true, currentStep: 5, currentTurn: 1, now: 77,
    });
    assert.deepEqual(badTaskIds.readyNotified, [{ key: 'm5', taskIds: '', at: 77 }]);
    assert.deepEqual(badTaskIds.readyPending, [{ key: 'm6', taskIds: 't6', sinceStep: 1 }]);

    // 上限 100：notified 已满后追加的新项被丢弃，长度仍 ≤100。
    const manyNotified = entryWith({ readyNotified: Array.from({ length: MILESTONE_READY_TRACK_LIMIT }, (_, i) => ({ key: `n${i}`, taskIds: `t${i}`, at: i + 1 })) });
    const over = commitMilestoneReminderAction({
        entry: manyNotified,
        action: { type: 'readiness', keys: ['extra'], notified: [{ key: 'extra', taskIds: 'tx' }] },
        injected: true, currentStep: 5, currentTurn: 1, now: 999,
    });
    assert.equal(over.readyNotified.length, MILESTONE_READY_TRACK_LIMIT);
    assert.equal(over.readyNotified.some((e) => e.key === 'extra'), false, '★ 超出上限的追加丢弃（仍限 100 条）');
    // 超长 key / taskIds 写入时按上限截断且码点安全。
    const longKey = 'k'.repeat(120);
    const longTask = 't'.repeat(400);
    const capped = commitMilestoneReminderAction({ entry: entryWith(), action: { type: 'readiness', notified: [{ key: longKey, taskIds: longTask }] }, injected: true, currentStep: 5, currentTurn: 1, now: 1 });
    assert.ok(codepointLength(capped.readyNotified[0].key) <= 80);
    assert.ok(codepointLength(capped.readyNotified[0].taskIds) <= 200);
});

test('commitMilestoneReminderAction（stale）：injected 更新 attempt + lastInjected*；suppressed 只记 attempt；两者皆 false 不记；进度字段不动', () => {
    const base = entryWith({
        lastInjectedStep: 3, lastInjectedTurn: 1, lastInjectedAt: 100, lastStaleAttemptStep: 2,
        lastProgressFingerprint: 'fp', lastProgressTurn: 1, lastProgressAt: 100,
        readyPending: [{ key: 'm2', taskIds: 't2', sinceStep: 1 }], readyNotified: [{ key: 'm1', taskIds: 't1', at: 1 }],
        lastPendingSignature: 'sig', lastPendingChangeStep: 4,
    });
    const before = cloneJson(base);
    const action = { type: 'stale', text: 'x', keys: ['m1'], reason: '陈旧兜底：…' };

    const injected = commitMilestoneReminderAction({ entry: base, action, injected: true, suppressed: false, currentStep: 17, currentTurn: 4, now: 7000 });
    assert.equal(injected.lastStaleAttemptStep, 17);
    assert.equal(injected.lastInjectedStep, 17);
    assert.equal(injected.lastInjectedTurn, 4);
    assert.equal(injected.lastInjectedAt, 7000);
    assert.equal(injected.lastProgressFingerprint, 'fp');
    assert.equal(injected.lastProgressTurn, 1);
    assert.equal(injected.lastProgressAt, 100);
    assert.deepEqual(injected.readyPending, base.readyPending, '★ stale 提交不动就绪集');
    assert.deepEqual(injected.readyNotified, base.readyNotified);
    assert.equal(injected.lastPendingChangeStep, 4);
    assert.equal(injected.lastPendingSignature, 'sig');

    const suppressed = commitMilestoneReminderAction({ entry: base, action, injected: false, suppressed: true, currentStep: 17, currentTurn: 4, now: 7000 });
    assert.equal(suppressed.lastStaleAttemptStep, 17, '★ suppressed：记 lastStaleAttemptStep');
    assert.equal(suppressed.lastInjectedStep, 3, '★ suppressed：不更新 lastInjectedStep');
    assert.equal(suppressed.lastInjectedTurn, 1);
    assert.equal(suppressed.lastInjectedAt, 100);
    assert.equal(suppressed.lastProgressFingerprint, 'fp');

    for (const flags of [{ injected: false, suppressed: false }, { injected: 1, suppressed: 'yes' }, { injected: undefined, suppressed: undefined }]) {
        const untouched = commitMilestoneReminderAction({ entry: base, action, ...flags, currentStep: 17, currentTurn: 4, now: 7000 });
        assert.deepEqual(untouched, base, `★ ${JSON.stringify(flags)}：不记 attempt、不更新冷却`);
    }
    const both = commitMilestoneReminderAction({ entry: base, action, injected: true, suppressed: true, currentStep: 17, currentTurn: 4, now: 7000 });
    assert.equal(both.lastStaleAttemptStep, 17);
    assert.equal(both.lastInjectedStep, 17);
    assert.deepEqual(base, before, '★ 不改入参');
});

test('commitMilestoneReminderAction（progress）：只写 lastProgressFingerprint/Turn/At；永不更新 lastInjected*；suppressed 同样记指纹；坏值 / 缺省时间容错', () => {
    const base = entryWith({ stepSeq: 5 });
    const before = cloneJson(base);
    const action = { type: 'progress', text: 'x', fingerprint: 'fp1:abc', reason: '目标进度行（未勾 3 项；状态变化）' };

    const injected = commitMilestoneReminderAction({ entry: base, action, injected: true, currentStep: 5, currentTurn: 2, now: 3000 });
    assert.equal(injected.lastProgressFingerprint, 'fp1:abc');
    assert.equal(injected.lastProgressTurn, 2);
    assert.equal(injected.lastProgressAt, 3000);
    assert.equal(injected.lastInjectedStep, 0, '★ 进度行永不更新 lastInjectedStep');
    assert.equal(injected.lastInjectedTurn, 0);
    assert.equal(injected.lastInjectedAt, 0);
    assert.equal(injected.lastStaleAttemptStep, 0, '★ 进度行不写 lastStaleAttemptStep');
    assert.equal(injected.lastPendingChangeStep, 0);
    assert.equal(injected.lastPendingSignature, '');

    const suppressed = commitMilestoneReminderAction({ entry: base, action, injected: false, suppressed: true, currentStep: 5, currentTurn: 2, now: 3000 });
    assert.equal(suppressed.lastProgressFingerprint, 'fp1:abc', '★ suppressed（开关关闭）：同样记当前指纹，避免每步重复审计');
    assert.equal(suppressed.lastProgressTurn, 2);
    assert.equal(suppressed.lastProgressAt, 3000);
    assert.equal(suppressed.lastInjectedStep, 0);
    assert.equal(suppressed.lastInjectedAt, 0);
    assert.deepEqual(base, before, '★ 不改入参');

    for (const flags of [{ injected: false, suppressed: false }, { injected: 1, suppressed: 0 }, {}]) {
        const untouched = commitMilestoneReminderAction({ entry: base, action, ...flags, currentStep: 5, currentTurn: 2, now: 3000 });
        assert.deepEqual(untouched, base, `★ ${JSON.stringify(flags)}：两者皆非 true → 完全不改`);
    }
    // injected && suppressed 同时 true → 仍只写进度字段。
    const both = commitMilestoneReminderAction({ entry: base, action, injected: true, suppressed: true, currentStep: 5, currentTurn: 2, now: 3000 });
    assert.equal(both.lastProgressFingerprint, 'fp1:abc');
    assert.equal(both.lastInjectedStep, 0);

    // fingerprint 缺失 / null → ''；数字 → String；超长 → ≤128 码点、码点安全。
    assert.equal(commitMilestoneReminderAction({ entry: base, action: { type: 'progress' }, injected: true, currentStep: 5, currentTurn: 1, now: 1 }).lastProgressFingerprint, '');
    assert.equal(commitMilestoneReminderAction({ entry: base, action: { type: 'progress', fingerprint: null }, injected: true, currentStep: 5, currentTurn: 1, now: 1 }).lastProgressFingerprint, '');
    assert.equal(commitMilestoneReminderAction({ entry: base, action: { type: 'progress', fingerprint: 123 }, injected: true, currentStep: 5, currentTurn: 1, now: 1 }).lastProgressFingerprint, '123');
    const longFp = commitMilestoneReminderAction({ entry: base, action: { type: 'progress', fingerprint: '😀'.repeat(200) }, injected: true, currentStep: 5, currentTurn: 1, now: 1 });
    assert.equal(codepointLength(longFp.lastProgressFingerprint), 128);
    assert.equal(LONE_SURROGATE.test(longFp.lastProgressFingerprint), false);

    // now 缺省 → Date.now()；now 非法 → 0；currentStep / currentTurn 非法或负 → 0。
    const autoNow = commitMilestoneReminderAction({ entry: base, action, injected: true, currentStep: 'abc', currentTurn: -1 });
    assert.equal(autoNow.lastProgressTurn, 0);
    assert.equal(autoNow.lastProgressAt > 0, true, '★ now 缺省取 Date.now()');
    const badNow = commitMilestoneReminderAction({ entry: base, action, injected: true, currentStep: 5, currentTurn: 1, now: 'bad' });
    assert.equal(badNow.lastProgressAt, 0);
    const negStep = commitMilestoneReminderAction({ entry: base, action: { type: 'stale' }, injected: true, currentStep: -5, currentTurn: Infinity, now: null });
    assert.equal(negStep.lastStaleAttemptStep, 0);
    assert.equal(negStep.lastInjectedStep, 0);
    assert.equal(negStep.lastInjectedTurn, 0);
    assert.equal(negStep.lastInjectedAt, 0);
    assert.deepEqual(base, before);
});

// ── 父里程碑节点口径（C v1 对齐；唯一口径，t6 / t4 沿用）──────────────────────

test('buildMilestoneProgressLine：父里程碑节点 m1 就绪不计入进度行 readyCount、不把任何未勾子验收标成 ready；指纹仍含它', () => {
    const parentReady = readinessOf([readyItem('m1', ['t1'])]);
    assert.deepEqual(parentReady.readyKeys, ['m1'], '★ 前提：父里程碑节点自身是 ready 目标');
    // 指纹按 §5.2.3.3 纳入所有有效 ready 项（含父节点）：父节点就绪 / 签名变化仍算状态变化。
    const fpBase = milestoneProgressFingerprint({ contract: CANONICAL, entries: [DECLARE] });
    const fpParent = milestoneProgressFingerprint({ contract: CANONICAL, entries: [DECLARE], taskReadiness: parentReady });
    assert.notEqual(fpParent, fpBase, '★ 指纹仍纳入父节点就绪（状态变化可观测）');
    assert.notEqual(
        milestoneProgressFingerprint({ contract: CANONICAL, entries: [DECLARE], taskReadiness: readinessOf([readyItem('m1', ['t1', 't2'])]) }),
        fpParent,
        '★ 父节点通过任务签名变化 → 指纹变',
    );

    // 只有父节点 m1 ready（子验收 m1/a1 未勾且未就绪）：进度行不计就绪、不出现达标标签、子项不带就绪标记。
    const line = buildMilestoneProgressLine({ contract: CANONICAL, entries: [DECLARE], taskReadiness: parentReady });
    assert.equal(line.pendingCount, 3);
    assert.equal(line.readyCount, 0, '★ 父里程碑节点不是 pendingItems 里的未勾项 → 不计入进度行 readyCount');
    assert.equal(line.text.includes(READY_LABEL), false, '★ 进度行一个达标标签也不出现（不把父节点就绪说成未勾项 / 整个里程碑已达标）');
    assert.ok(line.text.includes('未勾 3 项'), '★ 未勾计数不变（子验收仍是未勾）');
    assert.ok(line.text.includes('下一项：m1/a1'), '★ 下一项仍是未勾叶子 m1/a1');
    assert.equal(line.text.includes('（已达标·待确认）'), false, '★ 下一项不带就绪标记');
    assert.equal(line.fingerprint, fpParent, '★ 返回的 fingerprint 仍按三级别口径含父节点（与 milestoneProgressFingerprint 一致）');
    assert.ok(codepointLength(line.text) <= 120);

    // 父节点 m1 ready + 叶子 m1/a1 ready：readyCount 只数叶子 1 项；下一项跳过已就绪叶子取下一个未就绪未勾项 m2。
    const parentAndLeaf = readinessOf([readyItem('m1', ['t1']), readyItem('m1/a1', ['t2'])]);
    const line2 = buildMilestoneProgressLine({ contract: CANONICAL, entries: [DECLARE], taskReadiness: parentAndLeaf });
    assert.equal(line2.pendingCount, 3);
    assert.equal(line2.readyCount, 1, '★ 只计本身是未勾项的 m1/a1；父节点 m1 不计');
    assert.ok(line2.text.includes('已达标·待确认 1 项'), '★ 就绪计数只反映未勾项里的就绪叶子');
    assert.equal(line2.text.includes('已达标·待确认 2 项'), false, '★ 不把父节点和叶子重复算成 2 项');
    assert.ok(line2.text.includes('下一项：m2 面板收成两列'), '★ 下一项优先第一个未就绪的未勾项 m2');
    assert.equal(line2.text.includes('m1/a1 里程碑更新提醒（已达标·待确认）'), false, '★ 已就绪叶子不当作下一项重复标记');

    // 陈旧兜底同一口径：readyKeys 只含父节点 m1 时，它的未勾子验收 m1/a1 不标 [已达标·待确认]。
    const staleParent = buildMilestoneStaleReminder({
        pendingItems: [{ key: 'm1/a1', kind: 'acceptance', milestoneId: 'm1', acceptanceId: 'a1', title: '里程碑更新提醒' }],
        readyKeys: ['m1'],
        staleSteps: 16,
    });
    assert.ok(staleParent.includes('· m1/a1 里程碑更新提醒'));
    assert.equal(staleParent.includes(READY_LABEL), false, '★ 父节点 m1 ready 不把未勾子验收 m1/a1 标成已达标');

    // 无子项的里程碑 m2 本身就是未勾项：ready 照常计入（口径不受影响）。
    const bare = buildMilestoneProgressLine({ contract: CANONICAL, entries: [DECLARE], taskReadiness: READINESS_M2 });
    assert.equal(bare.readyCount, 1);
    assert.ok(bare.text.includes('已达标·待确认 1 项'));
});

test('plan：父里程碑节点 m1 就绪仍是真实事件（进 readyPending、提醒一次、签名变化再提醒），但不把子验收变已就绪 / 已勾，进度行计数不计它', () => {
    const parentReady = readinessOf([readyItem('m1', ['t1'])]);
    const plan = planMilestoneReminderStep({
        entry: ENTRY0, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: parentReady,
        currentStep: 12, currentTurn: 1, allowProgress: true, now: 500,
    });
    assert.deepEqual(plan.readyKeys, ['m1'], '★ plan.readyKeys 是 taskReadiness 的当前有效 ready 集（按 §5.2.3.6 含父节点）');
    assert.deepEqual(plan.entry.readyPending, [{ key: 'm1', taskIds: 't1', sinceStep: 12 }], '★ 父节点就绪进 readyPending');
    assert.equal(plan.pendingCount, 3, '★ 未勾项仍是 3 个叶子；父节点就绪不改变未勾计数');
    assert.deepEqual(plan.pendingKeys, ['m1/a1', 'm2', 'm3/c1']);
    assert.deepEqual(plan.actions.map((a) => a.type), ['readiness', 'progress']);
    const readinessAction = plan.actions[0];
    assert.deepEqual(readinessAction.keys, ['m1']);
    assert.deepEqual(readinessAction.notified, [{ key: 'm1', taskIds: 't1' }]);
    assert.equal(readinessAction.reason, '任务/验证事件达标·待确认（未勾 m1；团队 team-abc；任务 t1）');
    const progressAction = plan.actions[1];
    assert.ok(progressAction.text.includes('未勾 3 项'));
    assert.equal(progressAction.text.includes(READY_LABEL), false, '★ 进度行不把父节点就绪写成任何未勾项已达标，也不出现就绪计数');
    assert.ok(progressAction.text.includes('下一项：m1/a1'));
    assert.equal(progressAction.text.includes('（已达标·待确认）'), false);

    // 提醒送达后记 notified；同签名同状态不再提醒 / 不再刷进度。
    let entry = commitMilestoneReminderAction({ entry: plan.entry, action: readinessAction, injected: true, currentStep: 12, currentTurn: 1, now: 500 });
    entry = commitMilestoneReminderAction({ entry, action: progressAction, injected: true, currentStep: 12, currentTurn: 1, now: 501 });
    assert.deepEqual(entry.readyNotified, [{ key: 'm1', taskIds: 't1', at: 500 }], '★ 父节点提醒送达一次');
    assert.deepEqual(entry.readyPending, []);
    const again = planMilestoneReminderStep({ entry, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: parentReady, currentStep: 13, currentTurn: 2, allowProgress: true });
    assert.deepEqual(again.actions, [], '★ 同签名父节点不重复提醒');
    assert.equal(again.changed, false);

    // 父节点通过任务签名变化（t1 → t1,t2）→ 新事件再提醒一次。
    const parentNewSig = readinessOf([readyItem('m1', ['t1', 't2'])]);
    const changed = planMilestoneReminderStep({ entry, contract: CANONICAL, ledgerEntries: [DECLARE], taskReadiness: parentNewSig, currentStep: 20, currentTurn: 3, allowProgress: false });
    assert.deepEqual(changed.actions.map((a) => a.type), ['readiness']);
    assert.deepEqual(changed.entry.readyPending, [{ key: 'm1', taskIds: 't1,t2', sinceStep: 20 }]);
    assert.deepEqual(changed.entry.readyNotified, []);
    assert.equal(changed.actions[0].reason, '任务/验证事件达标·待确认（未勾 m1；团队 team-abc；任务 t1、t2）');

    // 子验收 m1/a1 仍只能由账本 accept / 豁免改变：勾掉 a1 后 m1/a1 不再未勾；父节点 m1 就绪不产生任何子项 ready。
    const acceptA1 = acceptAcceptance('里程碑更新提醒接入统一注入出口', 'a1', '里程碑更新提醒');
    const afterA1 = planMilestoneReminderStep({ entry: ENTRY0, contract: CANONICAL, ledgerEntries: [DECLARE, acceptA1], taskReadiness: parentReady, currentStep: 15, currentTurn: 2, allowProgress: false });
    assert.deepEqual(afterA1.pendingKeys, ['m2', 'm3/c1'], '★ 账本 accept m1/a1 后未勾项减少；父节点就绪本身不改未勾集合');
    assert.deepEqual(afterA1.readyKeys, ['m1'], '★ 父节点仍 ready（m1 节点评级绑定）');
    const afterLine = buildMilestoneProgressLine({ contract: CANONICAL, entries: [DECLARE, acceptA1], taskReadiness: parentReady });
    assert.equal(afterLine.pendingCount, 2);
    assert.equal(afterLine.readyCount, 0, '★ 父节点 m1 仍不是未勾项（m1 有验收条目且自身不是叶子）→ 不计入');
    assert.equal(afterLine.text.includes(READY_LABEL), false);
    assert.ok(afterLine.text.includes('下一项：m2'));
});

// ── 模块纯度 ─────────────────────────────────────────────────────────────────

test('纯模块：milestone-reminder.js 只 import ./rules.js 与 ./ledger.js；无 fs / 网络 / 子进程 / 模型调用 / 旧 auto-check 名', () => {
    const source = fs.readFileSync(path.join(REPO_ROOT, 'src', 'milestone-reminder.js'), 'utf8');
    const imports = [...source.matchAll(/^\s*import\s[^;]*?from\s+['"]([^'"]+)['"]/gmu)].map((m) => m[1]);
    assert.deepEqual(imports.sort(), ['./ledger.js', './rules.js'], '★ 只允许 rules.js / ledger.js（不 import task-readiness.js / index.js）');
    for (const banned of [
        'node:fs', 'node:fs/promises', "from 'fs'", 'from "fs"', 'node:child_process', 'node:http', 'node:https',
        'fetch(', 'XMLHttpRequest', 'writeFile', 'readFileSync', 'appendFile', 'mkdirSync', 'auxiliary-model',
        'require(', 'import(', 'eval(', 'new Function',
    ]) {
        assert.equal(source.includes(banned), false, `★ 纯逻辑模块不包含 ${banned}`);
    }
    assert.equal(/process\.(?:cwd|env|exit)/u.test(source), false, '★ 不读进程环境 / cwd / 不退出');
    // 旧 auto-check 名（历史红线：禁止在 src/ 新代码回流；名字用拼接避免本测试自己成为残留）。
    const legacyAutoCheckNames = ['runAuto' + 'Check', 'applyAuto' + 'CheckToMilestones', 'formatAuto' + 'CheckNotice', 'collectOpen' + 'Milestones', 'isAuto' + 'Checkable', 'AUTO_' + 'CHECK_REASONS'];
    for (const name of legacyAutoCheckNames) assert.equal(source.includes(name), false, `★ 旧 auto-check 名 ${name} 不回流`);
    assert.equal(source.includes('[' + '待核对]'), false);
    assert.equal(source.includes('[' + '自动核对]'), false);
    // 达标标签在源码里逐字出现（与 TASK_READINESS_LABEL 同字面量）。
    assert.ok(source.includes("已达标·待确认"));
});
