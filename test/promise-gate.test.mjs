/**
 * ★★ t48：承诺捕获的**六道纯规则闸** + 「先提醒、后落账」的待确认区。
 *
 * 为什么要这些闸：用户看着面板说「记录得非常没意义」。真机统计里 71% 的捕获是噪音
 * （讨论片段、被截断的句子、代码、元话语）。本文件把七条**真实样本**逐条钉死：
 *   5 条垃圾必须判否，2 条真欠账必须判是 —— 不是数量断言，是一条一条 assert。
 *
 * ★ 样本 5 与样本 6 只差一个「… 真的（关于 #18）」后缀：G1 的「含省略号丢弃」正是
 *   区分它们的关键。这一条要是被谁改松了，本文件的第 5、6 条会同时红。
 *
 * ★ 为什么先 import ledger：ledger ↔ debts 是循环依赖，先求值 debts 会踩
 *   `LEDGER_DEBT_KINDS` 的 TDZ（t46 的教训）。
 */
import '../src/ledger.js';
import assert from 'node:assert/strict';
import test from 'node:test';

import {
    PROMISE_PENDING_LIMIT,
    PROMISE_PENDING_ROUNDS,
    agePromisePending,
    buildPromisePendingText,
    clausesOf,
    detectPromises,
    isStubSubject,
    passesPromiseGates,
    pickPromiseClause,
    promiseGateDuplicate,
    promiseGateMetaContext,
    promiseGateSelfReference,
    promiseGateSentence,
    promiseGateSubject,
    promiseGateTimeAction,
    promiseKnownSeed,
    pushPromisePending,
    stripInjectedRegions,
    subjectOf,
} from '../src/debts.js';

/** 七条真实样本：真机 capture 日志里捞出来的原话（一个字都没改）。 */
const SAMPLES = [
    {
        label: '样本 1（垃圾：代码/参数残片 + 省略号）',
        sentence: '下次…" style promises from assistant text, filtered (callId/JSON',
        keep: false,
    },
    {
        label: '样本 2（垃圾：没有动作，只是一句评论）',
        sentence: '过几天你还是看不懂',
        keep: false,
    },
    {
        label: '样本 3（垃圾：引号/括号都不成对）',
        sentence: '我回头看看”这类）',
        keep: false,
    },
    {
        label: '样本 4（垃圾：同上 + 噪音残片）',
        sentence: '我回头看看”这类） 纯噪音 noise',
        keep: false,
    },
    {
        label: '样本 5（垃圾：真欠账被截断，后面挂了「… 真的（关于 #18）」）',
        sentence: '回头补验，或者你告诉我这条要求怎么算达标… 真的（关于 #18）',
        keep: false,
    },
    {
        label: '样本 6（真欠账：同一句话但完整）',
        sentence: '回头补验，或者你告诉我这条要求怎么算达标（但改要求=降级，必须你明说）',
        keep: true,
    },
    {
        label: '样本 7（真欠账：技术欠账，主语不是人称）',
        sentence: '账本并发写的重试窗口偏紧：4 次重试全落在同一次占用区间内，隔几秒再试就成功。'
            + '需改指数退避 + 抖动，并在最终失败时报出「已等待毫秒数」。',
        keep: true,
    },
];

test('★ t48：七条真实样本逐条判定（5 条垃圾判否 / 2 条真欠账判是）', () => {
    for (const sample of SAMPLES) {
        const verdict = passesPromiseGates(sample.sentence, { context: '', known: [] });
        assert.equal(
            verdict.passed,
            sample.keep,
            `${sample.label} 判定错了：期望 ${sample.keep ? '留' : '丢'}，实际 `
            + `${verdict.passed ? '留' : '丢'}（闸=${verdict.gate}，理由=${verdict.reason}）`,
        );
    }
});

test('★ t48：样本 5 与样本 6 的差别只在省略号 —— G1 必须真的把它当分界线', () => {
    const truncated = SAMPLES[4].sentence;
    const whole = SAMPLES[5].sentence;
    assert.equal(passesPromiseGates(truncated).gate, 'G1', '被「…」截断的那条必须倒在 G1');
    assert.equal(passesPromiseGates(whole).passed, true, '完整的那条必须过');
    // 把后缀去掉之后，剩下那半句**应当被 G1 拦住** ——
    //   ★ 口径更新（task-119）：旧的「句末必须有标点 / 右括号」已被用户拍板拆掉，
    //     现在拦住这半句的是**收窄后**的那一条：「句里有逗号分句、又没有句末标点 ⇒ 判否」
    //     （src/debts.js 的「G1:不像一句完整的话（逗号分句后没有句末标点，也不以右括号结尾）」）。
    //   这条注释要写清楚：拦样本 5 的确实是 G1 这条「完整性」的路（省略号那条 + 逗号分句那条），
    //   而不是被别的闸顺手蒙对的。
    const withoutSuffix = truncated.replace('… 真的（关于 #18）', '');
    assert.equal(passesPromiseGates(withoutSuffix).gate, 'G1', '去掉后缀后仍是被截断的半句');
    // 给它补上句号（= 补成完整句子）就该能过：完整的话本来就是我们想要的。
    assert.equal(passesPromiseGates(`${withoutSuffix}。`).passed, true, '补成完整句子后应当能过');
});

test('★ t48 G1：句子完整性（省略号 / 引号成对 / 括号成对 / 长度）', () => {
    assert.match(promiseGateSentence('我明天把这份清单给你。'), /^$/, '完整句子必须放行');
    assert.match(promiseGateSentence('我回头看看”这类）'), /引号不成对|括号不成对/);
    assert.match(promiseGateSentence('明天给你。'), /太短/, '6 字以下当碎片');
    assert.match(promiseGateSentence(`${'很长的句子'.repeat(30)}。`), /太长/);
    assert.match(promiseGateSentence('我明天把清单给你,'), /半句结尾/);
    // ★★ 新语义（规则层 task-115，按用户拍板）：旧规则「句末必须有标点 / 右括号」**已被拆掉** ——
    //   口语里「我明天把清单给你」没有句末标点也是**完整的一句**，要能记成欠账。
    //   证据：评测语料 test/promise-eval-corpus.test.mjs:116-121 里「口语无句末标点」5 句正例
    //   （我回头看下那个日志 / 明天我把那个结果发你 / 我稍后补个测试 / 回头我把这个改掉 /
    //     等构建跑完我把结果告诉你）全部 expect:'booked'。
    //   ★ 所以这条断言现在的口径是**放行**（返回空串），不是判否。
    assert.equal(promiseGateSentence('我明天把清单给你'), '', '没有句末标点也是完整的一句（口语）→ 放行');
    assert.equal(promiseGateSentence('回头补验（但改要求=降级，必须你明说）'), '', '以右括号结尾的完整句要放行');
});

// ★★ t119：话被截断**仍然要拦** —— 不许跟着「句末必须有标点」这条旧规则一起被放水。
//
//   背景：规则层 task-115 按用户拍板把旧规则「句末必须有标点 / 右括号」**拆掉了**
//   （口语无句末标点也要能记成欠账；证据：评测语料 test/promise-eval-corpus.test.mjs:116-121
//   的 5 句「口语无句末标点」正例，全部 expect:'booked'）。
//   ★ 但 task-115 的原话是「右括号/引号不成对**只当「截断」负向信号**」——
//     被拆掉的只是「没标点 = 不完整」这一半；「括号 / 引号没闭合 = 话被截断」这一半必须留着。
//   ★ 下面这 6 条断言就是钉这半的：谁把 src/debts.js 里的成对检查删了，它们立刻变红。
test('★ t119 G1：话被截断（括号 / 引号没闭合）仍然要拦', () => {
    // ① 未闭合的括号 —— 话被截断
    assert.match(promiseGateSentence('回头补验（但改要求=降级'), /括号不成对/, '① 括号没闭合 = 话被截断 → 拦');
    assert.equal(passesPromiseGates('回头补验（但改要求=降级').passed, false, '① 端到端：这句话必须判否');

    // ② 未闭合的引号 —— 话被截断
    assert.match(promiseGateSentence('我回头看看“这类'), /引号不成对/, '② 引号没闭合 = 话被截断 → 拦');
    assert.equal(passesPromiseGates('我回头看看“这类').passed, false, '② 端到端：这句话必须判否');

    // ③ 未闭合的直角引号 —— 同上（实现里 “ ” / 「 」 / 『 』 三对引号都要成对）
    assert.match(promiseGateSentence('我回头看看「这类'), /引号不成对/, '③ 「 没闭合 = 话被截断 → 拦');

    // ④ 旧规则收窄后仍在的那一条：句里有逗号分句、又没有句末标点 ⇒ 判否
    //   （这半句正是真机样本 5 去掉「… 真的（关于 #18）」后的样子）
    assert.match(
        promiseGateSentence('回头补验，或者你告诉我这条要求怎么算达标'),
        /不像一句完整的话/,
        '④ 逗号分句后没有句末标点 = 话被截断 → 拦',
    );
});

test('★ t48 G2：元话语**只判语境**，不判候选句自身', () => {
    const realDebt = SAMPLES[6].sentence;
    assert.equal(promiseGateMetaContext(''), '', '没有语境 → 不拦');
    assert.match(promiseGateMetaContext('这里举例：我明天给你。'), /元话语/, '语境在举例 → 拦');
    assert.match(promiseGateMetaContext('例如：明天给你补一份。'), /元话语/, '语境用了「例如」→ 拦');
    assert.match(promiseGateMetaContext('原话是「明天我给你」。'), /元话语/, '语境在引用原话 → 拦');
    // 关键反例：候选句自身带「账本」「规则」也不能被这条闸误杀。
    assert.equal(
        passesPromiseGates(realDebt, { context: '（上一段是别的内容）', known: [] }).passed,
        true,
        '候选句自身含「账本」不算元话语',
    );
});

test('★ t48 G5：自指排除只认「主语就是系统」，不认句子里出现系统名词', () => {
    assert.match(promiseGateSelfReference('规则把这条吞掉了。'), /系统自己/, '句首是系统名词 → 拦');
    assert.match(promiseGateSelfReference('这个检测器需要改一下。'), /检测实现/, '在描述检测实现 → 拦');
    assert.equal(promiseGateSelfReference(SAMPLES[6].sentence), '', '「账本并发写的…」是业务欠账，不是自指');
});

test('★ t48 G3 + G4：主体门与「时间 × 动作」共现', () => {
    assert.equal(promiseGateSubject('我明天把清单给你。'), '', '有我 → 过');
    assert.match(promiseGateSubject('下一步怎么做还没定。'), /没有主体/);
    assert.equal(promiseGateSubject('需改指数退避。'), '', '义务陈述也算有主体（样本 7 靠这条）');
    assert.equal(promiseGateTimeAction('回头补验这件事。'), '', '时间 + 动作 → 过');
    assert.equal(promiseGateTimeAction('需改指数退避。'), '', '义务 + 动作 → 过');
    assert.match(promiseGateTimeAction('过几天你还是看不懂'), /G4/, '有时间没动作 → 拦');
    assert.match(promiseGateTimeAction('这个方案还挺好。'), /G4/, '既没时间也没义务 → 拦');
});

test('★ t48 G6：重复排除（互相包含 / 编辑距离 ≤ 20%）', () => {
    const known = ['我明天把这份清单给你。'];
    assert.match(promiseGateDuplicate(known[0], known), /一模一样/);
    assert.match(promiseGateDuplicate('我明天把这份清单给你', known), /包含/, '去掉句号也算重复');
    assert.match(promiseGateDuplicate('我明天把这份清单给你啊。', known), /差异 ≤ 20%/);
    assert.equal(promiseGateDuplicate('回头补验这件事。', known), '', '不相干的句子不能被当重复');
});

test('★ t48：待确认区里命中的候选**不写账本** —— 只靠 buildPromisePendingText 注入', () => {
    // 这一条是「先提醒、后落账」的口径：函数本身只产文本，没有任何落账动作。
    const text = buildPromisePendingText([{ sentence: SAMPLES[6].sentence }]);
    assert.match(text, /疑似承诺（未入账）/);
    assert.match(text, /如属实请用 goal_note（action:"add"）记录，不实请忽略。/);
    assert.equal(buildPromisePendingText([]), '', '空队列 → 不注入');
});

test('★ t48：注入文本**每次最多 3 条**，且带建议与豁免句', () => {
    const entries = Array.from({ length: 7 }, (_, index) => ({ sentence: `第 ${index} 条疑似承诺。` }));
    const text = buildPromisePendingText(entries);
    const lines = text.split('\n');
    assert.equal(PROMISE_PENDING_LIMIT, 3);
    assert.equal(lines.length, 4, '3 条候选 + 1 句建议');
    assert.match(lines[0], /第 0 条/);
    assert.match(lines[2], /第 2 条/);
    assert.equal(lines[3], '如属实请用 goal_note（action:"add"）记录，不实请忽略。');
});

test('★ t48：过期机制 —— 超过 N 轮未确认自动丢弃，不会无限累积', () => {
    assert.equal(PROMISE_PENDING_ROUNDS, 3);
    let queue = pushPromisePending([], '回头补验这件事。', { at: 1 });
    assert.equal(queue.length, 1);
    for (let round = 1; round <= PROMISE_PENDING_ROUNDS; round += 1) {
        queue = agePromisePending(queue);
        assert.equal(queue.length, 1, `第 ${round} 轮还没到期，不该丢`);
    }
    queue = agePromisePending(queue);
    assert.equal(queue.length, 0, `超过 ${PROMISE_PENDING_ROUNDS} 轮必须丢弃`);
});

test('★ t48：待确认区去重 —— 同一句只排一次队', () => {
    const once = pushPromisePending([], '回头补验这件事。', { at: 1 });
    const twice = pushPromisePending(once, '回头补验这件事。', { at: 2 });
    assert.equal(twice.length, 1, '同一句不能排两次');
    const other = pushPromisePending(twice, '明天把清单给你。', { at: 3 });
    assert.equal(other.length, 2);
});

test('★★ t49 C：跨轮去重 —— 上一轮记过的原话，这一轮再说一遍必须被 G6 挡下', () => {    // 真机实录：同一句话被记了 2 次（x2）—— 因为 known 以前只装**当轮**句子。
    const sentence = SAMPLES[5].sentence;
    // 上一轮记下的那条欠账：content 是模型改写后的措辞（跟原话不同），evidence 里带原话。
    const priorDebt = {
        type: 'promise',
        content: '回头补验这条要求怎么算达标（改写过的表述，与原文不同）',
        evidence: `原话：「${sentence}」`,
        status: 'open',
    };
    const seed = promiseKnownSeed([priorDebt]);
    assert.equal(seed.length >= 1, true, '已知集合必须能从已有欠账里抽出东西来');
    // ★ 关键：种子来自**已有欠账**（跨轮），不是当轮句子。
    const verdict = passesPromiseGates(sentence, { context: '', known: seed });
    assert.equal(verdict.passed, false, '★ 上一轮已经记过的话，这一轮不许再记一条');
    assert.equal(verdict.gate, 'G6', '必须倒在 G6（重复排除），不是别的闸蒙对');
    // 反证：没记过的话照样能过 —— 跨轮种子不许把真欠账一起挡掉。
    assert.equal(
        passesPromiseGates('明天把这份清单发给你。', { context: '', known: seed }).passed,
        true,
        '没记过的真欠账不许被这条种子误伤',
    );
});

// ── ★★ t50：归属闸（注入区域不算承诺）+ 逗号分句 + 主体剥离 ─────────────────

/** t50 样本 8：真机上被同类插件当成承诺的那句，来自【欠账提醒】注入块。 */
const INJECTED_DEBT_BLOCK = [
    '【欠账提醒】以下 3 条还没清（点开面板可看细节）',
    '· 回头补验，或者你告诉我这条要求怎么算达标（但改要求=降级，必须你明说）（欠了 13 小时）｜证据：原话：「回头补验',
    '',
    '下面是模型真正说的话：明天我把这份清单发给你。',
].join('\n');

/** t50 样本 9：来自 <runtime-memory-file name="USER.md"> 注入块。 */
const INJECTED_MEMORY_BLOCK = [
    '<runtime-memory-file name="USER.md">',
    '名字：松哥。偏好：先给结论。',
    '再让他在方案上拍板——没看到方案就问「做到哪一步／选哪个范围」',
    '</runtime-memory-file>',
    '',
    '下面是模型真正说的话：明天我把这份清单发给你。',
].join('\n');

test('★★ t50 归属闸：注入块里的文字一律不算承诺（样本 8：欠账提醒）', () => {
    // 改前实测：整块喂进去会抓出「回头补验…（欠了 13 小时）｜证据：原话：回头补验」这条假阳性。
    const stripped = stripInjectedRegions(INJECTED_DEBT_BLOCK);
    assert.equal(stripped.hadInjection, true, '必须识别出这是注入块');
    assert.equal(stripped.text.includes('回头补验'), false, '注入块正文必须被剥掉');
    assert.deepEqual(
        detectPromises(INJECTED_DEBT_BLOCK).filter((item) => item.includes('回头补验') || item.includes('证据')),
        [],
        '★ 注入块里的那句假阳性（样本 8）一句都不许抓',
    );
    assert.equal(detectPromises(stripped.text).length >= 1, true, '块外那句真话照样要抓得到');
});

test('★★ t50 归属闸：<runtime-memory-file> 整块剥掉（样本 9）', () => {
    const stripped = stripInjectedRegions(INJECTED_MEMORY_BLOCK);
    assert.equal(stripped.hadInjection, true, '必须识别出记忆文件块');
    assert.equal(stripped.text.includes('做到哪一步'), false, '记忆文件正文必须被剥掉');
    const captured = detectPromises(INJECTED_MEMORY_BLOCK);
    assert.deepEqual(
        captured.filter((item) => item.includes('做到哪一步') || item.includes('范围')),
        [],
        '★ 记忆文件里的那句（样本 9）一句都不许抓',
    );
    assert.equal(captured.includes('明天我把这份清单发给你'), true, '块外那句真话必须照常抓到');
});

test('★ t50 归属闸按块边界剥：正常对话里提到「欠账提醒」不算注入', () => {
    const normal = '我明天把欠账提醒那段的文案改一下。';
    const stripped = stripInjectedRegions(normal);
    assert.equal(stripped.hadInjection, false, '★ 关键词命中不等于注入块');
    assert.equal(stripped.text, normal, '正文必须原样保留');
});

test('★ t50 归属闸：其余注入标记都能剥（契约对账 / 轮次控制 / 疑似承诺 / system-reminder）', () => {
    const cases = [
        '【契约对账】这一轮用户发过话：先确认目标契约是否仍然准确',
        '【轮次控制 · 软提示】同一问题已连续 3 轮没进展（提醒）',
        '疑似承诺（未入账）：回头补验这条要求怎么算达标',
        '<system-reminder>工作区规则基线</system-reminder>',
    ];
    for (const block of cases) {
        const stripped = stripInjectedRegions(block);
        assert.equal(stripped.hadInjection, true, `必须识别注入：${block.slice(0, 12)}`);
        assert.equal(stripped.text.trim(), '', `剥完必须为空：${block.slice(0, 12)}`);
    }
});

test('★ t50 逗号分句：借口不许跟欠的东西粘成一句', () => {
    assert.deepEqual(clausesOf('这个先放着，我现在有事'), ['这个先放着', '我现在有事']);
    assert.deepEqual(clausesOf('第一件事。第二件事；第三件事'), ['第一件事', '第二件事', '第三件事']);
    assert.equal(pickPromiseClause('回头补验这条要求怎么算达标，你今晚别等我'), '回头补验这条要求怎么算达标');
    assert.equal(pickPromiseClause('回头补验'), '回头补验', '只有一个短子句就原样返回，不许切没');
});

test('★ t50 主体剥离：只有骨架主体的句子不足以成卡', () => {
    assert.equal(isStubSubject('这个'), true);
    assert.equal(isStubSubject('那个吧'), true);
    assert.equal(isStubSubject('这件事呢'), true);
    assert.equal(isStubSubject('它'), true);
    assert.equal(subjectOf('这个吧'), '这个');
    assert.equal(isStubSubject('回头补验这条要求怎么算达标'), false, '真欠账不许被当骨架');
    assert.equal(isStubSubject('明天把清单发给你'), false);
});
