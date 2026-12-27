/**
 * 待用户决定提醒（goal-ask-followup）—— 纯模块测试（2026-12-19 模块 4）。
 *
 * 钉住的口径：
 *   · 独立注入类 goal-ask-followup、状态文件名 goal-ask-followup.json、逐字 127 码点文案；
 *   · 只看最终可见回复末尾 500 个 Unicode 码点；中文沿用高精度句式族（含临时 172 条调研样本的
 *     离线回测：临时文件存在时要求 32/32 正例命中、0/140 负例误报；不可用时由永久 fixture 覆盖）；
 *   · 英文覆盖直接回话 / 请求式 / 条件式 / 选择问句 / 审批按钮五类，每类 ≥3 正例 + 对应反例；
 *     词边界、大小写、中英混排；不把 your approval was received / already confirmed / no action needed /
 *     no reply needed / for your information / 进度汇报里的 approved 误判为提问；
 *   · 计时状态：提问后无回复时，“紧接的下一 turn 结束”或“提问后累计模型步达到 12（跨 turn 不清零）”
 *     先到先到期；用户真人回复 / 已调用 goal_ask / 已有 pending 清掉；同一待提醒只到期一次；
 *     状态可归一化、跨重启保留 askedStep；坏输入 / 晚到输入不抛错；不改入参；原型键不污染。
 *
 * 说明：英文规则只有人工构造的正反例单测，没有线上英文样本，不宣称英文准确率。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    GOAL_ASK_FOLLOWUP_CLASS,
    GOAL_ASK_FOLLOWUP_STATE_FILE,
    GOAL_ASK_FOLLOWUP_STATE_VERSION,
    GOAL_ASK_FOLLOWUP_MAX_STEPS,
    GOAL_ASK_FOLLOWUP_TAIL_CHARS,
    GOAL_ASK_FOLLOWUP_TEXT,
    GOAL_ASK_FOLLOWUP_AUDIT_REASON,
    goalAskFollowupTailOf,
    goalAskFollowupMatches,
    normalizeGoalAskFollowupState,
    goalAskFollowupPendingOf,
    recordGoalAskFollowupAsk,
    clearGoalAskFollowup,
    advanceGoalAskFollowupStep,
    advanceGoalAskFollowupTurnEnd,
} from '../src/goal-ask-followup.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/goal-ask-followup.test.mjs' });

// 独立字面量：逐字照 2026-12-19 方案模块 4 的定稿抄写，不从源码常量取值。
const EXPECTED_TEXT = '【待用户决定提醒】用户还没回复刚才需要他决定的事项，可能暂时不在电脑前。请用 goal_ask(action:"ask") 把刚才的问题挂起；挂起后正文不用再重复完整问题，只提示用户在输入框右上方的铃铛查看。没有其他事可做就停手等回复，别把目标标成完成。';

function deepFreeze(value) {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const child of Object.values(value)) deepFreeze(child);
    }
    return value;
}

function roundTrip(state) {
    // 模拟跨重启：落盘 JSON → 读回 → 归一化。
    return normalizeGoalAskFollowupState(JSON.parse(JSON.stringify(state)));
}

// ── P1 模块形态 / 常量 / 逐字文案 ────────────────────────────────────────────

test('P1 纯模块：可独立 import、源码零 import / require，常量与逐字 127 码点文案', () => {
    assert.equal(GOAL_ASK_FOLLOWUP_CLASS, 'goal-ask-followup');
    assert.equal(GOAL_ASK_FOLLOWUP_STATE_FILE, 'goal-ask-followup.json');
    assert.equal(GOAL_ASK_FOLLOWUP_STATE_VERSION, 1);
    assert.equal(GOAL_ASK_FOLLOWUP_MAX_STEPS, 12);
    assert.equal(GOAL_ASK_FOLLOWUP_TAIL_CHARS, 500);
    assert.equal(typeof GOAL_ASK_FOLLOWUP_AUDIT_REASON, 'string');
    assert.ok(GOAL_ASK_FOLLOWUP_AUDIT_REASON.length > 0);

    assert.equal(GOAL_ASK_FOLLOWUP_TEXT, EXPECTED_TEXT, '文案必须逐字一致（含标点 / 引号，不拼接不改写）');
    assert.equal(Array.from(GOAL_ASK_FOLLOWUP_TEXT).length, 127, '文案码点数 = 127');
    assert.equal(GOAL_ASK_FOLLOWUP_TEXT.startsWith('【待用户决定提醒】'), true);
    assert.equal(GOAL_ASK_FOLLOWUP_TEXT.includes('goal_ask(action:"ask")'), true);
    assert.equal(GOAL_ASK_FOLLOWUP_TEXT.includes('输入框右上方的铃铛'), true);
    assert.equal(GOAL_ASK_FOLLOWUP_TEXT.includes('别把目标标成完成'), true);
    assert.equal(/\r|\n/u.test(GOAL_ASK_FOLLOWUP_TEXT), false, '文案不含换行');
    // 判别力：改掉任一标点 / 空格，比较必须失败。
    assert.notEqual(GOAL_ASK_FOLLOWUP_TEXT, EXPECTED_TEXT.replace('。', '.'));
    assert.notEqual(GOAL_ASK_FOLLOWUP_TEXT, EXPECTED_TEXT.replace('】用户', '】 用户'));

    const source = fs.readFileSync(new URL('../src/goal-ask-followup.js', import.meta.url), 'utf8');
    assert.equal(/^\s*import\s/m.test(source), false, '纯模块不得 import 任何现有模块');
    assert.equal(/\brequire\s*\(/.test(source), false, '纯模块不得 require 任何东西');
});

// ── P2 中文：永久 fixture（正例 / 反例）──────────────────────────────────────

// 覆盖 32 条调研正例用到的全部句式族（每族至少一条；核心句逐字取自调研样本）。
const CN_POSITIVE_FIXTURES = [
    // 请到 / 请在 … 审核批准 / 看一眼 / 点…
    '请到 Web 计划页审核批准这 6 项任务。批准并完成后，我会给你实际删掉的文件数量。',
    '请你在 Web 的计划页里**审核并批准**这份计划。',
    // 回一句 / 回我一句 / 回我一下 / 你回 / 您回
    '上面的文案和这份“未验证”清单你都看过、认可的话，回一句：**就按这版发**。',
    '你回一句「**按这版发**」，我就接着走：推分支 → 等 CI 绿 → 合并。',
    '你回一句“按 A 做”，我就按上面这套开工并拿出完整实测读数。',
    '你回“按 A 接到桌面”我就做最后一步；选 B 就先停在这里。',
    '你回“按这个做”我就按上述四项一起改。',
    '您回我一下就行。',
    // 请 / 麻烦 + 动作
    '请回复 **“选1”**、**“选2”** 或 **“选3”**；',
    '请拍板：**按上面扩大后的方案做**（含旧计数器收口），还是只做前三项、旧计数器先不动？',
    '4. 真实环境验收与上线动作：请确认是否在开发环境按运维说明第八节的清单，用测试租户验收；',
    '麻烦你确认一下最终的范围。',
    '请告诉我你倾向哪一个方案。',
    '请你决定是否今晚发布。',
    '请看这份方案。',
    '麻烦你看看这个安排行不行。',
    // 你希望选 … 还是 …？ / 你选 … 后，我就
    '你希望选 **1** 还是 **2**？',
    '你选“按新目标更新”后，我就把目标正式改成这个实施目标。',
    // 你回复 … 我就 / 后，我会；等你回复
    '你回复“继续”或“按推荐做”，我就让团队把合并后的修复做完并复验。',
    '你回复“继续”后，我会按合并修复、复验、最终交付的路径推进。',
    '团队仍在等你回复 **“继续”**，确认把工作流服务的两个问题合并修完、复验后再交付。',
    // 你确认按 …，我就
    '你确认按这个范围做，我就从测试租户的实测开始。',
    // 如果 … 一致/认可/没问题 … 我就 / 请 / 回我一句
    '如果你的理解和上面一致，我就继续把最后收尾跑完。',
    '如果你认可这个最小改法，请说一声，我就按这个做。',
    '如果这套口径没问题，回我一句“按这个做”我就开工。',
    // 你看行不行
    '文案你看行不行；定稿后我再只改文案和注入时机。',
    // 就按 … 吗？
    '**就按这个统计规则做吗？** 如果你只想改其中某一条，直接指出对应那一行。',
    // 你认可 … 我就 / 你点头，我就
    '你认可这个方向的话，我就开始验证。',
    '**这轮没有改任何代码、没有抬版本。你点头，我就按这份方案开工。**',
    // 审批按钮句（带请求上文）
    '请在上方的团队计划里点 **「Approve & Run」** 批准。批准后成员才会开始实现。',
    '请在 Web 的团队计划里看一眼，点**确认并启动**我就让团队开工。',
    '**你只需要在页面的团队计划里看一眼，点「批准并运行」**，成员就会开始干活。',
    // 你只需要 … 点
    '你只需要点一下确认即可。',
    // 选 A 还是 B
    '请选 A 还是 B？',
];

// 覆盖易误报的进度汇报 / 回执 / 状态名 / 过去式。
const CN_NEGATIVE_FIXTURES = [
    '已收到你对 `mini-hr-n3-residual-cleanup` 计划的批准。团队现已进入运行。',
    '已收到你的批准，团队已开始第一轮实现。',
    '清理结束后我会单列给你决定怎么处理。',
    '要关的话说一声。',
    '你如果决定做哪几条，我再按“先给方案、点头再动代码”的规矩逐条落地并补测试。',
    '如果“日常人事工作”这个范围你觉得说得太宽或太窄，或者想换成更直白的说法，告诉我，我再调。',
    '几处措辞上的考虑，你可以看看合不合意。',
    '你选了 A2，怎么用、要注意什么——现在用 A2 就行。',
    '旧目标已暂停、已完成、等你确认完成、或等你拍板时，到双数轮照常提醒。',
    '“等你拍板”提示（waitingHuman 时下一次给固定 28 字）。',
    '推分支、合并 PR、创建 Release 这三步，都是你刚才在保险库确认卡上点「批准执行」后才真正执行的。',
    '场景 C 最后故意停在「确认收尾」等用户点的卡片上（按设计完成要你确认，我没有替你点）。',
    '请您稍等短暂的自动重启即可，无需手动操作。',
    '终审后会如实列为待你决定的事项。',
    '目前没有需要你操作的事项。',
    '无需额外处理。',
    '不用回复我，我已收到。',
    '请勿回复本邮件。',
    '这一轮只输出方案，没有改代码。批准执行后我会同步结果。',
    '点【批准并运行】后会开始执行，当前只是说明。',
    '这一步你刚才点了同意。',
    '进展更新：独立的入职数据层已完成，其余模块仍在进行中。',
    '下一步我会继续修复，等成员回报后汇总。',
];

test('P2 中文正例 fixture：高精度句式族全部命中', () => {
    assert.ok(CN_POSITIVE_FIXTURES.length >= 30);
    for (const sentence of CN_POSITIVE_FIXTURES) {
        assert.equal(goalAskFollowupMatches(sentence), true, `中文正例应命中：${sentence}`);
    }
});

test('P2 中文反例 fixture：进度汇报 / 回执 / 状态名 / 过去式全部不命中', () => {
    assert.ok(CN_NEGATIVE_FIXTURES.length >= 20);
    for (const sentence of CN_NEGATIVE_FIXTURES) {
        assert.equal(goalAskFollowupMatches(sentence), false, `中文反例不得命中：${sentence}`);
    }
});

// 临时调研样本回测：只在临时文件可读时运行（不可用不失败，由上面的永久 fixture 兜底）。
const RESEARCH_DIR = path.join(os.tmpdir(), 'goal-ask-research');
const RESEARCH_REPLIES = path.join(RESEARCH_DIR, 'final-replies.jsonl');
const RESEARCH_LABELS = path.join(RESEARCH_DIR, 'labels.json');
let researchBacktest = null;
try {
    if (fs.existsSync(RESEARCH_REPLIES) && fs.existsSync(RESEARCH_LABELS)) {
        const rows = fs.readFileSync(RESEARCH_REPLIES, 'utf8').split(/\r?\n/).filter((line) => line.trim() !== '').map((line) => JSON.parse(line));
        const labels = JSON.parse(fs.readFileSync(RESEARCH_LABELS, 'utf8'));
        if (Array.isArray(labels?.positive) && Array.isArray(labels?.negatives) && rows.length > 0) {
            researchBacktest = { rows, labels };
        }
    }
} catch {
    researchBacktest = null;
}

test(
    'P2 中文调研样本离线回测（临时文件可用时）：32/32 正例命中、0/140 负例误报',
    { skip: researchBacktest === null ? '临时调研样本不可用；核心中文句式与反例已由 P2 永久 fixture 固定' : false },
    (t) => {
        const { rows, labels } = researchBacktest;
        const positives = labels.positive;
        const negatives = labels.negatives;
        assert.equal(positives.length, 32, '人工标注正例应为 32 条');
        assert.equal(negatives.length, 140, '人工标注负例应为 140 条');
        const missed = [];
        let hits = 0;
        for (const index of positives) {
            const text = String(rows[index]?.text ?? '');
            if (goalAskFollowupMatches(text)) hits += 1;
            else missed.push(index);
        }
        const falsePositives = [];
        for (const index of negatives) {
            const text = String(rows[index]?.text ?? '');
            if (goalAskFollowupMatches(text)) falsePositives.push(index);
        }
        t.diagnostic(`调研样本回测：正例 ${hits}/${positives.length} 命中；负例误报 ${falsePositives.length}/${negatives.length}`);
        assert.deepEqual(missed, [], '32 条人工标注正例必须全命中');
        assert.equal(hits, 32);
        assert.deepEqual(falsePositives, [], '140 条人工标注负例必须 0 误报');
    },
);

// ── P3 英文：五类句式，每类 ≥3 正例 + 对应反例 ───────────────────────────────

const EN_CATEGORIES = [
    {
        name: '直接回话（reply/respond/let me know/tell me/get back to me/say the word/your call/up to you）',
        positives: [
            'I have finished the draft. Let me know which option you prefer.',
            'The build is green. Your call whether we release today.',
            "It's up to you: we can ship now or wait for Monday.",
            'If you want the detailed report, just say the word.',
            'Please reply with your decision by tomorrow.',
            "Could you get back to me once you've checked the numbers?",
            "Respond with 'approve' or 'reject'.",
            'Tell me which version you want to publish.',
            "Just reply 'yes' and I'll merge it.",
            'Awaiting your confirmation before I push the branch.',
            'Reply to this message with your choice.',
            'Respond by confirming the choice below.',
            // let me know 只在补语明确要选择/确认/是否推进时命中（t9 F1 收紧后保留的真正请求）。
            'Let me know whether we should ship today or Monday.',
            'Please let me know your decision by Friday.',
            'Can you let me know which approach works for you?',
            'Let me know if you want to proceed with option A.',
            'Let me know if you want me to go ahead and publish.',
            'Let me know what you decide.',
            'Let me know if you agree with the proposed scope.',
            'Let me know if you have a preference between the two options.',
            "Let me know if you'd prefer option A or B.",
            "Let me know how you'd like to proceed.",
        ],
        negatives: [
            'Your approval was received; no action needed.',
            'No reply needed — this is just for your information.',
            "You don't need to reply to this message.",
            "No need to get back to me; I'll proceed with the default.",
            'The test results tell me the fix worked.',
            'For your information, the release was approved yesterday.',
            'I already confirmed the deployment and everything is green.',
            'Your call was logged in the audit trail.',
            'The retry limit is up to 5 attempts.',
            'Your approval was received. The plan is approved.',
            'This email was sent automatically; do not reply to it.',
            // t9 F1：普通收尾客套 / 可选附带，不是“向用户要决定”。
            'The build is green. Let me know if you need anything else.',
            'Done — let me know if you want the details.',
            'Thanks! Let me know if you want me to run the extra tests.',
            'Let me know if you have any questions.',
            'Please let me know if you need anything else.',
            'Feel free to let me know if you want more details.',
            'Let me know if there is anything else I can help with.',
        ],
    },
    {
        name: '请求式（please+动词 / can|could|would|will you+动词 / need|would like your …）',
        positives: [
            'Please confirm whether the migration window works for you.',
            'Please review the attached diff when you have a moment.',
            'Please decide between the two deployment strategies.',
            'Please choose option A or option B.',
            'Please pick a release date.',
            'Can you confirm the rollback plan?',
            'Could you approve the budget increase?',
            'Would you review the final copy before I publish?',
            'Will you decide the launch date today?',
            'We need your approval before we merge.',
            'I need you to confirm the scope.',
            "I'd appreciate your feedback on the draft.",
            'Would you mind confirming the numbers?',
            // t9 F2：常见请求表达（double-check / take a look / look over / look into / weigh in / sign off 等）。
            'Could you double-check the numbers before I publish?',
            'Please double-check the totals before signing.',
            'Can you take a look at the failing test?',
            'Would you look over the draft before I send it?',
            'Could you weigh in on the naming choice?',
            'Could you look into the timeout issue?',
            'Please advise on the next step.',
            'Would you sign off on the release notes?',
            'I need you to double-check the migration script.',
            'Would you mind taking a look at the patch?',
            'Could you give me your thoughts on the two options?',
            "I'd appreciate it if you could double-check the totals.",
        ],
        negatives: [
            'The change was already approved by the team.',
            'I reviewed the logs and everything looks fine.',
            'The reviewer confirmed the fix works.',
            'We received your confirmation yesterday.',
            'Approval was granted last week.',
            'The audit is complete; no further action is required.',
            'Please note that the build finished successfully.',
            'The dashboard lets you review past runs.',
            'Users can approve or reject requests from the dashboard.',
            'Your approval was received and processed.',
            'The pull request was approved and merged automatically.',
            // 新增请求动词的边界 / 普通陈述反例：过去式、第三人称、工具作主语，都不是“请你做决定”。
            'The tool double-checks the numbers automatically.',
            'I double-checked the numbers before publishing.',
            'We already weighed in on the plan.',
            'The code was signed off last week.',
            'The reviewer looked over the diff and approved it.',
            'This function can double-check the input automatically.',
            'Our tool will look over the logs for errors.',
            'The dashboard lets you take a look at past runs.',
            'The design was signed off by the team.',
        ],
    },
    {
        name: '条件式（if you agree/approve/are happy/are okay/that works/looks good/all good → I\'ll/we\'ll/proceed/go ahead/start）',
        positives: [
            "If you agree, I'll merge the PR right away.",
            "If you approve the plan, we'll start the rollout tomorrow.",
            "If you're happy with the wording, I'll publish the release.",
            "If you are okay with that, we'll proceed.",
            "If that works for you, I'll go ahead and schedule it.",
            "If everything looks good, we'll start the migration.",
            "If all good, I'll proceed with option A.",
            'If this looks good to you, go ahead and ship it.',
            'If you confirm the numbers, I will send the invoice.',
            'If you sign off on the design, we can start implementation.',
        ],
        negatives: [
            'If you agreed last week, the contract would already be signed.',
            'If the build fails, we will retry automatically.',
            'If the tests pass, the pipeline deploys to staging.',
            'If you approved it last week, the change is already live.',
            'If the cache is empty, the service falls back to disk.',
            'Once the job completes, the results are uploaded.',
            'When the timer fires, we log a warning.',
            'If you agree with the analysis, the report explains the tradeoffs.',
            'If you agree, the team already knows.',
            'If this looks good to you, the report explains why.',
        ],
    },
    {
        name: '选择 / 问句（A or B? / option 1 or 2? / which … do you want? / should I|we …? / would you like me to …? / does that work?）',
        positives: [
            'Option A or B?',
            'Do you want option 1 or 2?',
            'A or B?',
            'Which option do you want?',
            'Which approach should we take?',
            'Should I go ahead with the deployment?',
            'Should we roll back the last commit?',
            'Would you like me to prepare a patch instead?',
            'Does that work for you?',
            'Would that work?',
            'How does that sound?',
            'Do you approve the proposed timeline?',
            'Would you prefer `--fast` or `--safe`?',
            'Which do you prefer: blue or green?',
            'Is that okay with you?',
        ],
        negatives: [
            'The option 1 or 2 toggle is in settings.',
            'A or B testing was enabled in the config.',
            'The API returns either a success or an error.',
            'Which option is currently selected is stored in the config.',
            'You should click the button to continue.',
            'It does not matter which option is chosen by the config loader.',
            'The script checks whether the disk is full.',
            'Should I or we be capitalized depends on the locale.',
            'The tests completed successfully and the build is green.',
        ],
    },
    {
        name: '审批按钮（click/press Approve & Run、approve the plan —— 需要请求上文或句首祈使）',
        positives: [
            'Please click Approve & Run to start the rollout.',
            "Click **Approve & Run** when you're ready.",
            'Once you click Approve & Run, the agents will begin.',
            'Please approve the plan so the team can start.',
            'Approve the plan to kick things off.',
            'Can you approve the plan before Friday?',
            "You'll need to click the Approve button first.",
            "Just press Approve & Run and we'll take it from there.",
            'To continue, click Approve & Run.',
            '**Approve the plan** to kick things off.',
        ],
        negatives: [
            'I clicked Approve & Run and it worked.',
            'The Approve & Run button is disabled until tests pass.',
            'We approved the plan yesterday and shipped it.',
            'The plan was approved by the reviewer.',
            'Click events are logged for analytics.',
            'The test harness will click Approve & Run automatically.',
            'Approval flow: the plan was approved and merged.',
            'I approve the plan.',
            'Does the plan get approved automatically?',
            'After the click, Approve & Run finished the job.',
            'Approve the plan button is disabled in this build.',
        ],
    },
];

for (const category of EN_CATEGORIES) {
    test(`E 英文正例 · ${category.name}（≥3 条）`, () => {
        assert.ok(category.positives.length >= 3, '每类至少 3 条正例');
        for (const sentence of category.positives) {
            assert.equal(goalAskFollowupMatches(sentence), true, `英文正例应命中：${sentence}`);
        }
    });
    test(`E 英文反例 · ${category.name}（≥3 条）`, () => {
        assert.ok(category.negatives.length >= 3, '每类至少 3 条反例');
        for (const sentence of category.negatives) {
            assert.equal(goalAskFollowupMatches(sentence), false, `英文反例不得命中：${sentence}`);
        }
    });
}

// ── t9 F1 / F2 回归：let me know 客套收尾 vs 真请求；常见请求动词边界 ────────────

test('E t9 F1 回归：let me know 客套收尾不命中；明确要选择/确认/是否推进仍命中', () => {
    // 三条 t9 F1 原始误报 + 同类客套收尾：全部不得命中。
    for (const polite of [
        'The build is green. Let me know if you need anything else.',
        'Done — let me know if you want the details.',
        'Thanks! Let me know if you want me to run the extra tests.',
        'Let me know if you have any questions.',
        'Let me know if you need anything else.',
        'Let me know if you want the full report.',
        'Let me know if you want me to run the extra tests.',
        'Let me know if you want me to send the details.',
        'Please let me know if you need anything else.',
        'Feel free to let me know if you want more details.',
        'Let me know if there is anything else I can help with.',
        'Thanks for reading — let me know if you want the detailed breakdown.',
        'LET ME KNOW IF YOU NEED ANYTHING ELSE.',
    ]) {
        assert.equal(goalAskFollowupMatches(polite), false, `let me know 客套收尾不得命中：${polite}`);
    }
    // 真正要用户选择 / 确认 / 是否推进的 let me know：必须仍然命中。
    for (const realAsk of [
        'I have finished the draft. Let me know which option you prefer.',
        'LET ME KNOW WHICH OPTION YOU PREFER.',
        'Let me know whether we should ship today or Monday.',
        'Let me know whether to proceed with the migration.',
        'Please let me know your decision by Friday.',
        'Can you let me know which approach works for you?',
        'Could you let me know what you prefer?',
        'Let me know if you want to proceed with option A.',
        'Let me know if you want me to go ahead and publish.',
        'Let me know if you want me to ship it.',
        'Let me know what you decide.',
        'Let me know if you agree with the proposed scope.',
        'Let me know if you approve the proposal.',
        'Let me know if you confirm the scope.',
        'Let me know if you sign off on the design.',
        'Let me know if you have a preference between the two options.',
        "Let me know if you'd prefer option A or B.",
        "Let me know how you'd like to proceed.",
        'Let me know if you are okay with option A.',
        "Let me know if you'd like me to proceed.",
        'Let me know your choice.',
        'Let me know if you should choose option A or B.',
        '进度已同步，let me know 是否发布。',
        '改完了，let me know 要不要合并。',
    ]) {
        assert.equal(goalAskFollowupMatches(realAsk), true, `真正请求决定的 let me know 必须命中：${realAsk}`);
    }
});

test('E t9 F2 回归：double-check / take a look / look over / weigh in / sign off 等请求动词命中且不误伤陈述', () => {
    for (const request of [
        'Could you double-check the numbers before I publish?',
        'Please double-check the totals before signing.',
        'Can you take a look at the failing test?',
        'Could you take a look?',
        'Would you look over the draft before I send it?',
        'Could you weigh in on the naming choice?',
        'Could you look into the timeout issue?',
        'Please advise on the next step.',
        'Would you sign off on the release notes?',
        'I need you to double-check the migration script.',
        "I'd appreciate it if you could double-check the totals.",
        'If you can review the final numbers, that would help.',
        'Would you mind taking a look at the patch?',
        'Could you give me your thoughts on the two options?',
        'Could you double check the figures one more time?',
    ]) {
        assert.equal(goalAskFollowupMatches(request), true, `请求动词正例应命中：${request}`);
    }
    for (const statement of [
        'The tool double-checks the numbers automatically.',
        'I double-checked the numbers before publishing.',
        'We double-checked the total and it matched.',
        'We already weighed in on the plan.',
        'The team weighed in on the design last week.',
        'The code was signed off last week.',
        'The design was signed off by the team.',
        'The reviewer looked over the diff and approved it.',
        'This function can double-check the input automatically.',
        'Our tool will look over the logs for errors.',
        'The dashboard lets you take a look at past runs.',
        'She signed off on the change yesterday.',
        'The advice from the reviewer was helpful.',
        'Our implementation looks into the timeout issue automatically.',
    ]) {
        assert.equal(goalAskFollowupMatches(statement), false, `请求动词普通陈述不得命中：${statement}`);
    }
});

test('E 英文反例：回执 / already confirmed / no action needed / no reply needed / for your information / 进度 approved', () => {
    const negatives = [
        'Your approval was received.',
        'Your approval was received; no action needed.',
        'Already confirmed.',
        'The change is already confirmed and merged.',
        'No action needed.',
        'No reply needed.',
        'No response is required for this message.',
        'For your information, the tests passed and the build was approved.',
        'Progress update: the PR was approved and CI is green.',
        'Approved: three pull requests were merged today.',
        'The release was approved and shipped yesterday.',
        'FYI — the build finished and everything is green.',
        'Just so you know, the deployment succeeded.',
        'Nothing is required from you; we already handled it.',
    ];
    for (const sentence of negatives) {
        assert.equal(goalAskFollowupMatches(sentence), false, `英文反例不得命中：${sentence}`);
    }
});

// ── P4 英文：词边界 / 大小写 / 中英混排 ──────────────────────────────────────

test('E 词边界与大小写：只认整词且大小写不敏感', () => {
    for (const positive of [
        'PLEASE CONFIRM THE SCOPE.',
        'pLeAsE rEvIeW tHe DiFf.',
        'YOUR CALL.',
        'Could You Approve The Plan?',
        'WOULD YOU LIKE ME TO PROCEED?',
        // ★ 2026-12-19 t21：原大写用例是 “LET ME KNOW IF YOU WANT THE LONG VERSION.” —— 它属于
        //   “let me know if you want X” 客套 / 可选附带（与 t9 F1 的 “if you want the details” 同类），
        //   收紧后不再单独触发；大小写覆盖保留，换成明确要选择的问句。
        'LET ME KNOW WHICH OPTION YOU PREFER.',
        'COULD YOU DOUBLE-CHECK THE NUMBERS?',
    ]) {
        assert.equal(goalAskFollowupMatches(positive), true, `大小写不敏感应命中：${positive}`);
    }
    for (const negative of [
        'LET ME KNOW IF YOU NEED ANYTHING ELSE.',
        'We disapprove the plan.',
        'The request was preapproved.',
        'Unconfirmed reports only.',
        'This is unapproved content.',
        'The responsive layout is being tested.',
        'Your call was logged in the audit trail.',
        'The retry limit is up to 5 attempts.',
        'Approval of the budget was automatic.',
        'The tool returns approved status for old requests.',
        'Click events are logged for analytics.',
    ]) {
        assert.equal(goalAskFollowupMatches(negative), false, `整词 / 非请求反例不得命中：${negative}`);
    }
});

test('E 中英混排：中英触发与中英反例各按各自语言规则判定', () => {
    for (const positive of [
        '已完成实现并跑了测试。Please confirm whether to merge.',
        '代码改了 v2.1，your call whether to release it.',
        'Please confirm 是否合并这个 PR。',
        '进度已同步，let me know 是否发布。',
        '这是一条混合消息：测试全绿，please review the final diff.',
    ]) {
        assert.equal(goalAskFollowupMatches(positive), true, `中英混排正例应命中：${positive}`);
    }
    for (const negative of [
        '进度：PR 已 approved、CI 全绿，no action needed.',
        '已收到 your approval was received，for your information only，no reply needed。',
        '代码里用了 disapprove 这个词，already confirmed。',
        '这个 API 的 response 是 JSON，已经确认无需回复。',
        '已确认是否合并的决定还没有做；这只是进度同步。',
    ]) {
        assert.equal(goalAskFollowupMatches(negative), false, `中英混排反例不得命中：${negative}`);
    }
});

// ── P5 末尾 500 个 Unicode 码点窗口 ──────────────────────────────────────────

test('W 尾部 500 码点：窗口内命中、窗口外不命中、跨窗口边界不算', () => {
    // 窗口内：触发句落在最后 500 码点内。
    assert.equal(goalAskFollowupMatches('a'.repeat(496) + '请确认。'), true);
    assert.equal(goalAskFollowupMatches('旧内容。' + 'x'.repeat(480) + '请你确认这个方案。'), true);
    assert.equal(goalAskFollowupMatches('x'.repeat(600) + '. ' + 'Please confirm the scope.'), true);
    assert.equal(goalAskFollowupMatches('x'.repeat(600) + '. ' + 'Approve the plan.'), true);
    // 窗口外：触发句之后还有 500 个字符把它挤出窗口。
    assert.equal(goalAskFollowupMatches('请确认。' + 'x'.repeat(500)), false);
    assert.equal(goalAskFollowupMatches('Please confirm the scope. ' + 'y'.repeat(500)), false);
    assert.equal(goalAskFollowupMatches('请你确认这个方案。' + '进度汇报。'.repeat(120)), false);
    // 跨窗口边界：触发词一半在窗口外 → 不算（不把半截词 / 半截句式拼出来）。
    assert.equal(goalAskFollowupMatches('a'.repeat(100) + '请确认。' + 'b'.repeat(497)), false, '“请”在窗口外，不得拼出“请确认”');
    assert.equal(goalAskFollowupMatches('x'.repeat(497) + 'disapprove the plan.' + 'y'.repeat(484)), false, '窗口从 approve 开始，但前一个码点 s 说明它是 disapprove');
    // emoji 按码点切（不是 UTF-16 码元）。
    assert.equal(goalAskFollowupMatches('😀'.repeat(100) + '请确认。' + '😀'.repeat(497)), false);
    assert.equal(goalAskFollowupMatches('😀'.repeat(500) + '请确认。'), true);
});

test('W goalAskFollowupTailOf：末尾 500 个码点；坏输入返回空串', () => {
    assert.equal(goalAskFollowupTailOf('abcdef'), 'abcdef');
    assert.equal(goalAskFollowupTailOf('a'.repeat(600) + '尾巴'), 'a'.repeat(498) + '尾巴');
    assert.equal(Array.from(goalAskFollowupTailOf('😀'.repeat(600))).length, 500);
    for (const bad of [null, undefined, 42, {}, [], true, Symbol('x')]) {
        assert.equal(goalAskFollowupTailOf(bad), '');
        assert.equal(goalAskFollowupMatches(bad), false);
    }
    assert.equal(goalAskFollowupMatches(''), false);
    assert.equal(goalAskFollowupMatches('   \n  '), false);
});

// ── S1 状态归一化 ────────────────────────────────────────────────────────────

test('S1 normalizeGoalAskFollowupState：坏形状回落空状态、白名单字段、不改入参', () => {
    const empty = { version: 1, sessions: {} };
    const throwing = { get sessions() { throw new Error('boom'); } };
    for (const bad of [null, undefined, 0, 1, 'x', true, [], () => {}, {}, { sessions: null }, { sessions: [] }, { sessions: 'x' }, { sessions: 42 }, throwing]) {
        assert.deepEqual(normalizeGoalAskFollowupState(bad), empty);
    }
    assert.deepEqual(normalizeGoalAskFollowupState({ sessions: { a: null, b: 1, c: [], d: 'x', ghost: {} } }), empty);

    const raw = {
        version: 99,
        extra: 'drop',
        sessions: {
            good: {
                pending: { askedTurn: 4, askedStep: 20, armedAt: 1234, dueNextStep: true, extra: 'drop' },
                lastTriggeredAt: 500,
                lastTriggeredStep: 30,
                triggerCount: 2,
                extra: 'drop',
            },
            badStep: { pending: { askedTurn: 4, askedStep: -1, armedAt: 1, dueNextStep: true } },
            badTurn: { pending: { askedTurn: -3, askedStep: 7, armedAt: -5 } },
            ghost: {},
        },
    };
    const snapshot = JSON.stringify(raw);
    const normalized = normalizeGoalAskFollowupState(raw);
    assert.equal(JSON.stringify(raw), snapshot, '不得改入参');
    assert.deepEqual(normalized, {
        version: 1,
        sessions: {
            good: {
                pending: { askedTurn: 4, askedStep: 20, armedAt: 1234, dueNextStep: true },
                lastTriggeredAt: 500,
                lastTriggeredStep: 30,
                triggerCount: 2,
            },
            badTurn: {
                pending: { askedTurn: 0, askedStep: 7, armedAt: 0, dueNextStep: false },
                lastTriggeredAt: 0,
                lastTriggeredStep: 0,
                triggerCount: 0,
            },
        },
    });
});

test('S1 原型键不污染：__proto__ / constructor / prototype 一律丢弃', () => {
    const raw = JSON.parse('{"sessions":{"__proto__":{"pending":{"askedStep":1,"askedTurn":1}},"constructor":{"pending":{"askedStep":2}},"prototype":{"pending":{"askedStep":3}},"ok":{"pending":{"askedStep":4,"askedTurn":2}}}}');
    const normalized = normalizeGoalAskFollowupState(raw);
    assert.deepEqual(Object.keys(normalized.sessions), ['ok']);
    assert.equal(Object.prototype.hasOwnProperty.call(normalized.sessions, '__proto__'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(normalized.sessions, 'constructor'), false);
    assert.equal(Object.getPrototypeOf(normalized.sessions), Object.prototype);
    assert.equal(({}).pending, undefined);
    assert.equal(goalAskFollowupPendingOf(normalized, 'ok').askedStep, 4);
    // 记录一个以危险键为 sessionId 的请求 → 被拒绝，不进 sessions。
    assert.deepEqual(recordGoalAskFollowupAsk(null, { sessionId: '__proto__', turn: 1, step: 1 }).sessions, {});
    assert.deepEqual(recordGoalAskFollowupAsk(null, { sessionId: 'constructor', turn: 1, step: 1 }).sessions, {});
});

// ── S2 记录 / 待提醒查询 ─────────────────────────────────────────────────────

test('S2 recordGoalAskFollowupAsk：记一条待提醒；同一会话只留一条；新问句重置起点', () => {
    const empty = normalizeGoalAskFollowupState(null);
    deepFreeze(empty);
    const armed = recordGoalAskFollowupAsk(empty, { sessionId: 's1', turn: 3, step: 10, at: 1000 });
    assert.deepEqual(empty, { version: 1, sessions: {} }, '不改入参');
    assert.deepEqual(armed.sessions.s1.pending, { askedTurn: 3, askedStep: 10, armedAt: 1000, dueNextStep: false });
    assert.deepEqual(Object.keys(armed.sessions), ['s1']);

    // 同一待提醒重复记录（例如同一最终回复被评估两次）→ 仍只有一条，字段一致。
    const sameAgain = recordGoalAskFollowupAsk(armed, { sessionId: 's1', turn: 3, step: 10, at: 1000 });
    assert.deepEqual(sameAgain, armed);

    // 新的“问用户”最终回复 → 起点重置为最新一次，dueNextStep 清回 false。
    const turned = advanceGoalAskFollowupTurnEnd(armed, { sessionId: 's1', turn: 4 });
    assert.equal(goalAskFollowupPendingOf(turned.state, 's1').dueNextStep, true);
    const rearmed = recordGoalAskFollowupAsk(turned.state, { sessionId: 's1', turn: 4, step: 25, at: 2000 });
    assert.equal(Object.keys(rearmed.sessions).length, 1);
    assert.deepEqual(rearmed.sessions.s1.pending, { askedTurn: 4, askedStep: 25, armedAt: 2000, dueNextStep: false });

    // 数值字符串可被容忍；turn 缺失/非法记 0（只走 12 步路径）；at 缺失记 0。
    const tolerant = recordGoalAskFollowupAsk(null, { sessionId: 's2', turn: '7', step: '30', at: '99' });
    assert.deepEqual(tolerant.sessions.s2.pending, { askedTurn: 7, askedStep: 30, armedAt: 99, dueNextStep: false });
    const noTurn = recordGoalAskFollowupAsk(null, { sessionId: 's3', step: 5 });
    assert.deepEqual(noTurn.sessions.s3.pending, { askedTurn: 0, askedStep: 5, armedAt: 0, dueNextStep: false });
});

test('S2 recordGoalAskFollowupAsk：已挂起 / 已调用 goal_ask / 有待答问题 → 不挂并清旧待提醒', () => {
    for (const flag of ['suppressed', 'goalAskCalled', 'pendingQuestion']) {
        const armed = recordGoalAskFollowupAsk(null, { sessionId: 's1', turn: 3, step: 10, at: 1000 });
        const cleared = recordGoalAskFollowupAsk(armed, { sessionId: 's1', turn: 3, step: 10, [flag]: true });
        assert.equal(goalAskFollowupPendingOf(cleared, 's1'), null, `${flag}=true 必须清旧待提醒`);
        assert.deepEqual(cleared, { version: 1, sessions: {} });
        const fresh = recordGoalAskFollowupAsk(null, { sessionId: 's2', turn: 3, step: 10, [flag]: true });
        assert.deepEqual(fresh, { version: 1, sessions: {} }, `${flag}=true 不得挂新待提醒`);
    }
});

test('S2 recordGoalAskFollowupAsk：坏输入不挂、不抛、不改入参', () => {
    const base = recordGoalAskFollowupAsk(null, { sessionId: 's1', turn: 3, step: 10 });
    const snapshot = JSON.stringify(base);
    const badInputs = [
        null, undefined, 0, 'x', true, [], () => {},
        {}, { sessionId: '', step: 1 }, { sessionId: '   ', step: 1 }, { sessionId: 42, step: 1 },
        { sessionId: 's1' }, { sessionId: 's1', step: null }, { sessionId: 's1', step: -1 },
        { sessionId: 's1', step: 1.5 }, { sessionId: 's1', step: NaN }, { sessionId: 's1', step: Infinity },
        { sessionId: 's1', step: 'abc' }, { sessionId: 's1', step: {} }, { sessionId: 's1', step: Symbol('x') },
    ];
    for (const input of badInputs) {
        let result;
        assert.doesNotThrow(() => { result = recordGoalAskFollowupAsk(base, input); });
        assert.deepEqual(result, base, '坏输入不得挂新待提醒，也不得改掉已有待提醒');
    }
    assert.equal(JSON.stringify(base), snapshot);
});

test('S2 goalAskFollowupPendingOf：返回副本；没有/坏输入 → null', () => {
    const armed = recordGoalAskFollowupAsk(null, { sessionId: 's1', turn: 3, step: 10 });
    const copy = goalAskFollowupPendingOf(armed, 's1');
    assert.deepEqual(copy, { askedTurn: 3, askedStep: 10, armedAt: 0, dueNextStep: false });
    copy.askedStep = 999;
    assert.equal(goalAskFollowupPendingOf(armed, 's1').askedStep, 10, '改副本不得影响状态');
    assert.equal(goalAskFollowupPendingOf(armed, 'nope'), null);
    assert.equal(goalAskFollowupPendingOf(null, 's1'), null);
    assert.equal(goalAskFollowupPendingOf({ get sessions() { throw new Error('boom'); } }, 's1'), null);
});

// ── S3 计时：累计 12 个模型步（跨 turn 不清零、跨重启保留）───────────────────

test('S3 累计 12 个模型步到期：第 11 步不到期、第 12 步到期一次、跨 turn 不清零、跨重启保留 askedStep', () => {
    let state = recordGoalAskFollowupAsk(null, { sessionId: 's-step', turn: 3, step: 100, at: 5000 });
    // 走 11 个模型步，故意跨多个 turn（不调用 turn-end，避免走下一 turn 结束路径）。
    for (let delta = 1; delta <= 11; delta += 1) {
        const turn = 3 + Math.floor(delta / 3);
        const outcome = advanceGoalAskFollowupStep(state, { sessionId: 's-step', step: 100 + delta, turn, at: 6000 + delta });
        assert.equal(outcome.due, false, `第 ${delta} 个模型步不得到期`);
        assert.equal(outcome.text, '');
        assert.equal(outcome.cleared, '');
        assert.deepEqual(goalAskFollowupPendingOf(outcome.state, 's-step'), {
            askedTurn: 3, askedStep: 100, armedAt: 5000, dueNextStep: false,
        });
        // 每一步都模拟落盘 + 重启读回：askedStep 与累计进度不丢。
        state = roundTrip(outcome.state);
    }
    assert.equal(goalAskFollowupPendingOf(state, 's-step').askedStep, 100, '跨重启 / 跨 turn 后起点不变');

    const due = advanceGoalAskFollowupStep(state, { sessionId: 's-step', step: 112, turn: 8, at: 7000 });
    assert.equal(due.due, true, '提问后第 12 个模型步应到期');
    assert.equal(due.text, EXPECTED_TEXT, '到期文案逐字');
    assert.equal(due.cleared, '');
    assert.equal(goalAskFollowupPendingOf(due.state, 's-step'), null, '到期即清待提醒');
    assert.equal(due.state.sessions['s-step'].triggerCount, 1);
    assert.equal(due.state.sessions['s-step'].lastTriggeredStep, 112);
    assert.equal(due.state.sessions['s-step'].lastTriggeredAt, 7000);
    assert.equal(Object.prototype.hasOwnProperty.call(due.state.sessions['s-step'], 'pending'), true);
    assert.equal(due.state.sessions['s-step'].pending, null);

    // 同一待提醒只到期一次：之后任意模型步都不再 due。
    for (const step of [113, 114, 120, 130, 200]) {
        const again = advanceGoalAskFollowupStep(due.state, { sessionId: 's-step', step, turn: 9 });
        assert.equal(again.due, false);
        assert.equal(again.text, '');
        assert.equal(again.cleared, '');
    }

    // 边界：从 0 起算，step 11 不到期、step 12 到期。
    const fromZero = recordGoalAskFollowupAsk(null, { sessionId: 's-zero', turn: 1, step: 0 });
    assert.equal(advanceGoalAskFollowupStep(fromZero, { sessionId: 's-zero', step: 11 }).due, false);
    assert.equal(advanceGoalAskFollowupStep(fromZero, { sessionId: 's-zero', step: 12 }).due, true);
});

test('S3 先到先得：12 步先到则不等下一 turn；下一 turn 结束先到则下一步立即到期', () => {
    // 12 步先到：从未经过 turn-end，第 12 步仍到期。
    let stepFirst = recordGoalAskFollowupAsk(null, { sessionId: 'a', turn: 5, step: 0 });
    for (let step = 1; step <= 11; step += 1) {
        const outcome = advanceGoalAskFollowupStep(stepFirst, { sessionId: 'a', step, turn: 5 });
        assert.equal(outcome.due, false);
        stepFirst = outcome.state;
    }
    const dueBySteps = advanceGoalAskFollowupStep(stepFirst, { sessionId: 'a', step: 12, turn: 5 });
    assert.equal(dueBySteps.due, true);
    assert.equal(dueBySteps.text, EXPECTED_TEXT);

    // 下一 turn 结束先到：第 2 个模型步（diff=2 << 12）就到期。
    let turnFirst = recordGoalAskFollowupAsk(null, { sessionId: 'b', turn: 5, step: 20 });
    const beforeEnd = advanceGoalAskFollowupStep(turnFirst, { sessionId: 'b', step: 21, turn: 5 });
    assert.equal(beforeEnd.due, false, '下一 turn 还没结束，不得到期');
    const ended = advanceGoalAskFollowupTurnEnd(beforeEnd.state, { sessionId: 'b', turn: 6 });
    assert.equal(ended.due, false, 'turn-end 本身不注入');
    assert.equal(ended.text, '');
    assert.equal(goalAskFollowupPendingOf(ended.state, 'b').dueNextStep, true);
    const dueByTurn = advanceGoalAskFollowupStep(ended.state, { sessionId: 'b', step: 22, turn: 6, at: 8000 });
    assert.equal(dueByTurn.due, true);
    assert.equal(dueByTurn.text, EXPECTED_TEXT);
    assert.equal(goalAskFollowupPendingOf(dueByTurn.state, 'b'), null);
    assert.equal(advanceGoalAskFollowupStep(dueByTurn.state, { sessionId: 'b', step: 23, turn: 7 }).due, false);
});

test('S3 下一 turn 结束：同一 turn 结束不置到期；只有 turn > askedTurn 才置 dueNextStep', () => {
    const armed = recordGoalAskFollowupAsk(null, { sessionId: 's', turn: 5, step: 20 });
    const same = advanceGoalAskFollowupTurnEnd(armed, { sessionId: 's', turn: 5 });
    assert.equal(same.due, false);
    assert.equal(goalAskFollowupPendingOf(same.state, 's').dueNextStep, false, '提问所在 turn 结束不算“下一 turn 结束”');
    assert.deepEqual(same.state, armed);

    const older = advanceGoalAskFollowupTurnEnd(armed, { sessionId: 's', turn: 4 });
    assert.deepEqual(older.state, armed, '晚到 / 更早的 turn 不置到期');

    for (const badTurn of [undefined, null, NaN, -1, 0, 'abc', 2.5, {}]) {
        const bad = advanceGoalAskFollowupTurnEnd(armed, { sessionId: 's', turn: badTurn });
        assert.equal(bad.due, false);
        assert.deepEqual(bad.state, armed, `坏 turn=${String(badTurn)} 不置到期、不抛错`);
    }

    const next = advanceGoalAskFollowupTurnEnd(armed, { sessionId: 's', turn: 6 });
    assert.equal(next.due, false);
    assert.equal(goalAskFollowupPendingOf(next.state, 's').dueNextStep, true);
    // 再结束一次 turn 也不重复置位 / 不抛错。
    const again = advanceGoalAskFollowupTurnEnd(next.state, { sessionId: 's', turn: 7 });
    assert.deepEqual(again.state, next.state);

    // askedTurn 未知（0）时，turn-end 不置到期（只能靠 12 步路径）。
    const unknownTurn = recordGoalAskFollowupAsk(null, { sessionId: 'u', step: 5 });
    const unknownEnd = advanceGoalAskFollowupTurnEnd(unknownTurn, { sessionId: 'u', turn: 9 });
    assert.equal(goalAskFollowupPendingOf(unknownEnd.state, 'u').dueNextStep, false);
});

// ── S4 清除条件：用户回复 / 已调用 goal_ask / 待答问题 / 手动清 ──────────────

test('S4 用户先回复 / 已调用 goal_ask / 已有 pending 问题 → 到期前清除、不注入；清除后不再到期', () => {
    const flags = [
        ['userReplied', 'user-replied'],
        ['goalAskCalled', 'goal-ask-called'],
        ['pendingQuestion', 'pending-question'],
    ];
    for (const [flag, reason] of flags) {
        // 到期前一模型步清除（下一 turn 已结束、本该在 step 21 注入）。
        const armed = recordGoalAskFollowupAsk(null, { sessionId: 's', turn: 5, step: 20 });
        const ended = advanceGoalAskFollowupTurnEnd(armed, { sessionId: 's', turn: 6 });
        const cleared = advanceGoalAskFollowupStep(ended.state, { sessionId: 's', step: 21, turn: 6, [flag]: true });
        assert.equal(cleared.due, false, `${flag}=true 不得注入`);
        assert.equal(cleared.text, '');
        assert.equal(cleared.cleared, reason);
        assert.equal(goalAskFollowupPendingOf(cleared.state, 's'), null);
        // 清除后不会在后续步“补发”。
        const later = advanceGoalAskFollowupStep(cleared.state, { sessionId: 's', step: 40, turn: 9 });
        assert.equal(later.due, false, `${flag}=true 清除后不得再到期`);
        assert.equal(later.cleared, '');
    }

    // 12 步路径上也一样：在即将到期的 step 112 检测到用户回复 → 清掉、不注入。
    const armedStep = recordGoalAskFollowupAsk(null, { sessionId: 'p', turn: 3, step: 100 });
    const clearedAtDue = advanceGoalAskFollowupStep(armedStep, { sessionId: 'p', step: 112, turn: 8, userReplied: true });
    assert.equal(clearedAtDue.due, false);
    assert.equal(clearedAtDue.cleared, 'user-replied');
    assert.equal(advanceGoalAskFollowupStep(clearedAtDue.state, { sessionId: 'p', step: 113, turn: 8 }).due, false);

    // turn-stopping 时已知用户回复 / 已挂起 → 也清。
    for (const [flag, reason] of flags) {
        const armedTurn = recordGoalAskFollowupAsk(null, { sessionId: 't', turn: 5, step: 20 });
        const clearedTurn = advanceGoalAskFollowupTurnEnd(armedTurn, { sessionId: 't', turn: 6, [flag]: true });
        assert.equal(clearedTurn.due, false);
        assert.equal(clearedTurn.cleared, reason);
        assert.equal(goalAskFollowupPendingOf(clearedTurn.state, 't'), null);
    }
});

test('S4 clearGoalAskFollowup：清指定会话、不动其它会话；坏输入不抛', () => {
    let state = recordGoalAskFollowupAsk(null, { sessionId: 'a', turn: 1, step: 10 });
    state = recordGoalAskFollowupAsk(state, { sessionId: 'b', turn: 1, step: 10 });
    deepFreeze(state);
    const cleared = clearGoalAskFollowup(state, 'a');
    assert.equal(goalAskFollowupPendingOf(cleared, 'a'), null);
    assert.deepEqual(goalAskFollowupPendingOf(cleared, 'b'), { askedTurn: 1, askedStep: 10, armedAt: 0, dueNextStep: false });
    assert.deepEqual(Object.keys(cleared.sessions), ['b']);
    assert.equal(goalAskFollowupPendingOf(state, 'a').askedStep, 10, '不改入参');
    // 没有待提醒 / 未知会话 / 坏输入 → 不抛，状态等价。
    assert.deepEqual(clearGoalAskFollowup(cleared, 'a'), cleared);
    assert.deepEqual(clearGoalAskFollowup(cleared, 'nope'), cleared);
    assert.deepEqual(clearGoalAskFollowup(cleared, ''), cleared);
    assert.deepEqual(clearGoalAskFollowup(cleared, null), cleared);
    assert.deepEqual(clearGoalAskFollowup(null, 'x'), { version: 1, sessions: {} });
    assert.deepEqual(clearGoalAskFollowup({ get sessions() { throw new Error('boom'); } }, 'x'), { version: 1, sessions: {} });
});

// ── S5 晚到 / 坏输入 / 不可变 / 多会话隔离 ───────────────────────────────────

test('S5 晚到或坏输入：step 倒退 / 非法不触发、不清、不抛；状态不变', () => {
    const armed = recordGoalAskFollowupAsk(null, { sessionId: 's', turn: 3, step: 50 });
    const snapshot = JSON.stringify(armed);
    // 晚到（step < askedStep）→ 不触发、不抛、保留待提醒。
    for (const step of [40, 49, 0]) {
        const late = advanceGoalAskFollowupStep(armed, { sessionId: 's', step, turn: 4 });
        assert.equal(late.due, false);
        assert.equal(late.cleared, '');
        assert.deepEqual(late.state, armed, `晚到 step=${step} 状态不变`);
    }
    // 坏 step / 坏 input → 不触发、不清、不抛。
    for (const step of [undefined, null, NaN, -1, 1.5, Infinity, 'abc', {}, [], Symbol('x')]) {
        let outcome;
        assert.doesNotThrow(() => { outcome = advanceGoalAskFollowupStep(armed, { sessionId: 's', step, turn: 4 }); });
        assert.equal(outcome.due, false);
        assert.equal(outcome.cleared, '');
        assert.deepEqual(outcome.state, armed);
    }
    for (const badInput of [null, undefined, 0, 'x', [], true]) {
        let outcome;
        assert.doesNotThrow(() => { outcome = advanceGoalAskFollowupStep(armed, badInput); });
        assert.equal(outcome.due, false);
        assert.equal(outcome.cleared, '');
        assert.deepEqual(outcome.state, armed);
        let outcome2;
        assert.doesNotThrow(() => { outcome2 = advanceGoalAskFollowupTurnEnd(armed, badInput); });
        assert.equal(outcome2.due, false);
        assert.deepEqual(outcome2.state, armed);
    }
    // 未知会话 / 空 sessionId：无操作。
    assert.equal(advanceGoalAskFollowupStep(armed, { sessionId: 'other', step: 100 }).due, false);
    assert.equal(advanceGoalAskFollowupStep(armed, { sessionId: '', step: 100 }).due, false);
    assert.equal(advanceGoalAskFollowupTurnEnd(armed, { sessionId: 'other', turn: 99 }).due, false);
    // 正常到达：step 50+12=62 到期（说明前面的晚到/坏输入没有破坏待提醒）。
    assert.equal(JSON.stringify(armed), snapshot);
    assert.equal(advanceGoalAskFollowupStep(armed, { sessionId: 's', step: 61 }).due, false);
    assert.equal(advanceGoalAskFollowupStep(armed, { sessionId: 's', step: 62 }).due, true);
});

test('S5 不可变与多会话隔离：入参深冻结仍可调用；A 的计时/清除不影响 B', () => {
    let state = recordGoalAskFollowupAsk(null, { sessionId: 'A', turn: 5, step: 20, at: 100 });
    state = recordGoalAskFollowupAsk(state, { sessionId: 'B', turn: 5, step: 20, at: 100 });
    const frozen = deepFreeze(JSON.parse(JSON.stringify(state)));
    const snapshot = JSON.stringify(frozen);
    let next;
    assert.doesNotThrow(() => {
        next = recordGoalAskFollowupAsk(frozen, { sessionId: 'C', turn: 6, step: 30, at: 200 });
        next = advanceGoalAskFollowupTurnEnd(next, { sessionId: 'A', turn: 6 }).state;
        next = advanceGoalAskFollowupStep(next, { sessionId: 'A', step: 21, turn: 6, at: 300 }).state;
    });
    assert.equal(JSON.stringify(frozen), snapshot, '深冻结入参不得被改写');
    // A：下一 turn 结束后在 step 21 到期一次。
    assert.equal(next.sessions.A.pending, null);
    assert.equal(next.sessions.A.triggerCount, 1);
    // B：同一批调用没碰它，仍是原待提醒。
    assert.deepEqual(goalAskFollowupPendingOf(next, 'B'), { askedTurn: 5, askedStep: 20, armedAt: 100, dueNextStep: false });
    // C：未被误到期。
    assert.deepEqual(goalAskFollowupPendingOf(next, 'C'), { askedTurn: 6, askedStep: 30, armedAt: 200, dueNextStep: false });
    // 清 B 不影响 A/C。
    const clearedB = clearGoalAskFollowup(next, 'B');
    assert.equal(goalAskFollowupPendingOf(clearedB, 'B'), null);
    assert.equal(goalAskFollowupPendingOf(clearedB, 'C').askedStep, 30);
    assert.equal(clearedB.sessions.A.triggerCount, 1);
    // B 自己走 12 步仍可到期。
    assert.equal(advanceGoalAskFollowupStep(next, { sessionId: 'B', step: 32 }).due, true);
});
