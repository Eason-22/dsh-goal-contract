// plugins/dsh-goal-contract/test/tool-descriptions.test.mjs
//
// task-31：钉住 goal_amend / goal_route / goal_accept 三个工具 description 的
// 「判据 + 正例 / 反例」文案（依据 docs/model-guidance-first.md 第 2 节六条手法）。
//
// task-158：钉住 goal_ask 的 description —— 0.3.0 更新日志「其它」一节承诺
//   「`goal_ask` 描述重写：把「挂上之后继续做别的」写清楚，并给出三条可执行判据与正反例」
//   （CHANGELOG.md:86）。断言钉的就是这句话承诺的那三样东西**确实写在描述里**。
//   实测记录：docs/measurements/2026-12-06-goal-ask-description-structure.md
//
// ★ 为什么直接 import 工具定义，而不是 fs.readFileSync('src/tools.js') 按源码切段：
//   buildGoalToolDefinitions() 产出的就是宿主真正注册给模型看的那份 description ——
//   断言打在**运行时真值**上。读源码切片会把「字符串怎么拼、拼几段」也变成契约：
//   以后只是把同一句话挪到另一条拼接行上，断言就红，那是假的失败。
//   运行时值不变 = 模型看到的东西没变 = 契约没被破坏。
//
// ★ 为什么威胁词检查只作用于**本次新增的段落**：
//   既有文案本来就含「必须」这类词（goal_amend 的「必须写清理由」、goal_accept 的
//   「必须带 evidence」，以及只读常量 MILESTONE_PLAN_SYNC_REQUIREMENT 里的
//   「就必须同步把进度落到里程碑」）—— 那是既有行为，不是本次改动的产物；
//   而且本单同时要求「保留现有全部内容」与「不许动 goal_accept 末尾那行常量」。
//   所以这条检查的作用域只能是新增段落（与 test/turn-end-tip.test.mjs 同一口径：
//   威胁词只检查自己新写的那段提示）。
//
// ★ 为什么靠「新增段落的起始标记」切段：
//   新增段落都带一个固定的 '★★ …' 起始标记，切段点是**文案的一部分**，
//   不是拼接顺序的副作用 —— 换行怎么拼都不影响切出来的范围。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { MILESTONE_PLAN_SYNC_REQUIREMENT } from '../src/rules.js';
import { TASK_BINDING_GUIDANCE_TEXT } from '../src/task-readiness.js';

// 威胁句式（英文稿的等价物）：只会让模型敷衍地摆个空句应付，而不是照着做。
// ★ 2026-12-15（t17）：四条主描述换成用户逐字确认的英文稿 ⇒ 「威胁句式」词表也跟着换成
//   英文等价物（旧中文词保留：中文参数说明仍在）。注意英文稿里 "must supply evidence" /
//   "the user must approve" 是用户确认稿里的正常要求，不列入威胁词；这里专抓「否则就…/会被拒/被拦」那类恐吓句式。
const THREAT = /否则拒绝|不建就|会被拦|\bor else\b|otherwise[^.]*\b(?:rejected|blocked|refused)\b|will be (?:rejected|blocked|refused)\b/iu;

// description 每轮都被模型读到，太长会被前面的内容挤掉。
// ★★ 2026-12-15（t17）：700 → 1000 码点 —— **语言换算**，不是放宽篇幅要求。
//   旧上限（700）是中文时代的尺：英文同义内容天然更长（四条英文合计约 3663 码点，
//   与旧中文 2765 码点同一量级；按 token 英文还更省）。四条（goal_lifecycle / goal_milestone /
//   goal_note / goal_ask）统一用这一把尺。
// ★★★ 2026-12-15（t31）：1000 → 1100 码点 —— **只留余量、零文案改动**：goal_ask 主描述 997 码点，
//   离 1000 只剩 3 个字符 ⇒ 以后任何一个字调整都会撞线。四个确认稿一字未改（仍为 961 / 807 / 798 / 997）。
const MAX_CODEPOINTS = 1100;

// ★★ t17：四条主描述是用户逐字确认的英文稿（唯一改动：原稿「用户看不到你的过程，只能看到你勾出来的进度」
//   改成「The user relies on your milestone checkmarks to perceive progress」；且全部内容用英文写）。
//   断言「逐字等于确认稿」—— 改一个字就红。
const CONFIRMED_DESCRIPTIONS = Object.freeze({
    goal_lifecycle: `Manage this session's goal contract: declare creates it, amend changes it, complete requests closure, restart reactivates it without approval and keeps checked milestones, and status reads it. For work that delivers something with clear acceptance criteria, use declare to record objective (what to deliver), milestones (what counts as done), and allow and deny (scope). Use amend to change an existing contract; reason is required (at least 8 characters). Changing scope or acceptance needs user approval: ask with goal_ask(action:"ask"), then retry after the reply; an approvedBy filled in by the model is not approval. Replacing milestones discards checked items; pass confirmReplace. To add one milestone, call goal_milestone(action:"add") directly; no approval needed. To change this goal use amend; for a separate new matter use goal_note(action:"add"). Use complete when done and no note is open (reason required); it closes for real only after the user confirms; unmet conditions are rejected with what is missing. Use status to read progress.`,
    goal_milestone: `Manage milestones and acceptance items: accept judges one acceptance item, add adds a milestone, waive waives one acceptance item, and list reads them. Use accept only when a milestone is truly complete; do not check one you have not finished. Pass milestoneId, plus acceptanceId when the milestone has acceptance items. Judge by the frozen checks when present; without frozen checks you must supply evidence (how to write it is in the parameter description). Adding a milestone needs only title (acceptance is optional), with no user approval. Use waive only when the acceptance criterion itself is wrong: reason is required (at least 8 characters) and the user must approve; ask with goal_ask(action:"ask") first and call again after the answer. Before closing, check every item with list.`,
    goal_note: `Record items outside this goal that fit no milestone: add records one, list shows them, settle closes one. Use add when the user mentions something unrelated to the goal (a future request, a lead to confirm): text (at most 200 characters) plus at least one cue (milestone, paths, keywords, or at) so it can be recalled later; without a cue it can never be recalled. A note only records; it sends no reminder and is not repeated. New work belonging to the goal uses goal_milestone(action:"add"); changing what counts as done uses goal_lifecycle(action:"amend"); neither is a note. list shows open notes by default (open, done, dropped, or all). settle marks one done or dropped (dropped requires a reason). Open notes must be settled before goal_lifecycle(action:"complete"), or closing is rejected.`,
    goal_ask: `Post a question that needs the user's decision without interrupting this turn; the answer returns to this session when the user replies. Use it instead of asking in the reply text in three cases: choosing among two or more options; doing something irreversible or external (editing existing data, touching production, sending outside); anything that needs the user's consent, such as changing scope or acceptance, or waiving an acceptance item. Adding a milestone needs no approval, so do not ask. A question in the reply text waits for nobody while the user is away; next turn you would ask it again. After posting, keep doing other work; the exception is when the answer must be in hand before you continue. Write the question for a non-technical user: no jargon; state why you ask and what an answer changes; do not rewrite wording that is already written. For an old question the user has already answered in the reply text, void it with action:"void" and voidCallIds, and do not ask it again.`,
});

// 新增段落的起始标记（写进文案里，本身就是契约的一部分）。
const evidenceText = () => definitions.find((d) => d.name === 'goal_milestone').parameters.properties.evidence.description;

const MARKERS = {
    goal_item: '★★ evidence 怎么写：',

    goal_accept: '★★ evidence 怎么写：',
};

const definitions = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger: createLedger(memoryLedgerPort()),
});

const textOf = (name) => definitions.find((d) => d.name === name).description;

// 从新增段落的标记处切到结尾。找不到标记就当场报错 ——
// indexOf 返回 -1 时 slice(-1) 会取到最后一个字符，那会让断言假绿。
const newSegmentOf = (name, text) => {
    const marker = MARKERS[name];
    if (marker === undefined) return text;
    const at = text.indexOf(marker);
    assert.ok(at >= 0, `${name} 的 description 里找不到新增段落标记「${MARKERS[name]}」`);
    return text.slice(at);
};

test('goal_lifecycle 的 description 给出「改现有目标 vs 另起一件事」的判据（英文等价句），且不再点名已下线的工具', () => {
    const text = textOf('goal_lifecycle');
    // ★★ t17：旧中文判据「改现有目标 vs 另起一件事」的**英文等价句**（逐字，必须保留）。
    assert.ok(
        text.includes('To change this goal use amend; for a separate new matter use goal_note(action:"add").'),
        'goal_lifecycle 的判据要写清「改现有目标 → amend；另起一件事 → goal_note(action:"add")」（英文等价句）',
    );
    // ★ 下线一个工具名之后，给模型看的文案里**一个字都不许留** ——
    //   留着模型就会去调一个不存在的工具（老 goal_route 已合并进 goal_lifecycle）。
    assert.equal(text.includes('goal_route'), false, '★ 文案里不许再点名已下线的 goal_route');
});

test('goal_item 的 evidence 参数说明给出正例与反例', () => {
    const text = evidenceText();
    assert.ok(text.includes(MARKERS.goal_item), 'evidence 参数说明里要有 evidence 段落');
    assert.ok(text.includes('node --test'), 'evidence 的正例要给一条能跑的命令');
    assert.ok(text.includes('测试通过了'), 'goal_accept 的反例要点名「测试通过了」');
});

// ★ ★ task-158：0.3.0 更新日志「其它」一节承诺（CHANGELOG.md:86）
//   「**`goal_ask` 描述重写**：把「挂上之后继续做别的」写清楚，并给出三条可执行判据与正反例」。
//   下面这组断言钉的就是这句话承诺的那三样东西**确实写在描述里**。
//
// ★ ★ 边界（不许越界写）：这组断言只证明**文案结构**，**不证明「模型会照做」**。
//   「模型读到这三条判据之后就会改用 goal_ask、不再在正文里干问」这件事，
//   本仓**没有任何实测依据**（没有盲测、没有真机行为读数、没有对照组）。
//   所以这里一条行为断言都不许写 —— 「模型一定会调 goal_ask」这种话没有读数支撑，
//   写进测试就成了「把没有的东西写成有」。
//   要对外宣称「模型会照做」，得先有一份带读数的实测记录；到那天为止，
//   CHANGELOG 那句话只能按「文案已重写」来读。
//
// ★ 为什么不做威胁句式检查：上面第三条测试里那条 THREAT 检查只作用于**本次新增的段落**；
//   goal_ask 的描述是 0.3.0 之前就存在的既有文案（它本来就含「必须」这类词），
//   不属于「本次新增的段落」，按本文件头的口径不纳入威胁词检查的范围。
test('goal_ask 的英文 description 写清「挂上之后继续做别的」，并给出三条可执行判据与正反例的英文等价句', () => {
    // 先确认工具在册：不在册时 textOf 会抛 TypeError，报错看不出是「工具没了」还是「文案变了」。
    assert.ok(
        definitions.some((d) => d.name === 'goal_ask'),
        'goal_ask 工具必须在 buildGoalToolDefinitions() 的产出里',
    );
    const text = textOf('goal_ask');

    // ── 一、「挂上之后继续做别的」这句话本身必须在描述里（英文等价句，逐字） ──
    assert.ok(
        text.includes('After posting, keep doing other work; the exception is when the answer must be in hand before you continue.'),
        'goal_ask 的 description 必须写清「挂上之后继续做别的」（英文等价句，逐字）',
    );

    // ── 二、三条可执行判据：导语在，三条按顺序连成一段（用「; 」分隔） ──
    const LEAD = 'Use it instead of asking in the reply text in three cases:';
    const leadAt = text.indexOf(LEAD);
    assert.ok(leadAt >= 0, 'goal_ask 的 description 必须写清「这三种情况一律用 goal_ask（不在正文里问）」的英文等价句');
    const CRITERIA = [
        'choosing among two or more options',
        'doing something irreversible or external (editing existing data, touching production, sending outside)',
        "anything that needs the user's consent, such as changing scope or acceptance, or waiving an acceptance item",
    ];
    const at = CRITERIA.map((c) => text.indexOf(c));
    CRITERIA.forEach((c, i) => {
        assert.ok(at[i] >= 0, `goal_ask 的 description 缺第 ${i + 1} 条判据：${c}`);
    });
    // 三条判据必须是**同一段、且按顺序**：散落在描述三处不算「三条可执行判据」。
    assert.ok(
        at[0] < at[1] && at[1] < at[2],
        `goal_ask 的三条判据顺序不对（①@${at[0]} ②@${at[1]} ③@${at[2]}）`,
    );
    const block = text.slice(at[0], at[2] + CRITERIA[2].length);
    assert.equal(
        block,
        `${CRITERIA[0]}; ${CRITERIA[1]}; ${CRITERIA[2]}`,
        'goal_ask 的三条判据必须连成一段（用「; 」分隔），不能各自散落在描述里',
    );
    // 说的是「**three** cases」—— 判据那一整句里多出第 4 条就说明承诺变了，断言要红。
    // ★ 统计范围是「导语 → 该**句号**为止」的**整句**（与旧版按 ①②③ 枚举数数同一口径）。
    const regionEnd = text.indexOf('.', at[2] + CRITERIA[2].length);
    assert.ok(regionEnd > 0, 'goal_ask 的三条判据之后必须还有句号收尾（判据句没写完）');
    const region = text.slice(leadAt, regionEnd + 1);
    const segments = region.replace(/^[^:]*:\s*/u, '').replace(/\.$/u, '').split('; ');
    assert.equal(
        segments.length,
        3,
        `goal_ask 的判据句里枚举了 ${segments.length} 条，用户确认稿的三 cases 是三条：${region}`,
    );
    assert.equal(
        /three cases:/u.test(region),
        true,
        'goal_ask 的判据句要写清是 three cases',
    );

    // ── 三、正例与反例都要在描述里，且反例排在正例前面（英文等价句） ──
    const ANTI = 'A question in the reply text waits for nobody while the user is away; next turn you would ask it again.';
    const PRO = 'After posting, keep doing other work; the exception is when the answer must be in hand before you continue.';
    assert.ok(text.includes(ANTI), 'goal_ask 的 description 必须给出反例的英文等价句（正文里干问等不到人）');
    assert.ok(text.includes(PRO), 'goal_ask 的 description 必须给出正例的英文等价句（挂起来然后继续做别的）');
    assert.ok(
        text.indexOf(ANTI) < text.indexOf(PRO),
        'goal_ask 的 description 里反例必须排在正例前面',
    );
});

test('四个 description：无威胁句式、各不超 1100 码点（语言换算后的尺 + t31 余量）、逐字等于确认稿、无中文残留', () => {
    // ★★ t17：四条主描述换成用户逐字确认的英文稿。旧稿末尾的中文段 MILESTONE_PLAN_SYNC_REQUIREMENT
    //   已从工具描述里删掉；规则常量本身仍在 rules.js（闸照旧用）。
    const milestoneText = textOf('goal_milestone');
    assert.equal(
        milestoneText.includes(MILESTONE_PLAN_SYNC_REQUIREMENT),
        false,
        '★★ 旧的中文段已从 goal_milestone 描述里删掉',
    );

    const names = ['goal_lifecycle', 'goal_milestone', 'goal_note', 'goal_ask'];
    for (const name of names) {
        const text = String(textOf(name) ?? '');
        // ① 逐字等于用户确认稿（改一个字就红）
        assert.equal(text, CONFIRMED_DESCRIPTIONS[name], `${name} 的 description 必须逐字等于用户确认稿`);
        // ② 不超 1100 码点（t31 起的上限：原 1000 + 余量；覆盖四条）
        assert.equal(MAX_CODEPOINTS, 1100, 't31：四条主描述的码点上限是 1100');
        const length = Array.from(text).length;
        assert.ok(
            length <= MAX_CODEPOINTS,
            `${name} 的 description 有 ${length} 码点，超过 ${MAX_CODEPOINTS}`,
        );
        // ③ 四条里 0 个 ★、0 处 **、0 个 ①②③、0 个中文字符
        assert.equal(text.includes('★'), false, `${name} 的 description 不许再有 ★`);
        assert.equal(text.includes('**'), false, `${name} 的 description 不许再有 ** 加粗`);
        assert.equal(/[①②③④⑤]/.test(text), false, `${name} 的 description 不许再有 ①②③ 编号`);
        assert.equal(/[\u3400-\u9fff]/.test(text), false, `${name} 的 description 不许再有中文字符`);
        // ④ 无威胁句式
        assert.equal(
            THREAT.test(text),
            false,
            `${name} 的 description 不许出现威胁句式（${THREAT.source}）`,
        );
    }
    // ⑤ 开头是「这是什么工具」（先说是什么，再说何时用 / 边界）
    assert.ok(textOf('goal_lifecycle').startsWith("Manage this session's goal contract:"), 'goal_lifecycle 以「这是什么工具」开头');
    assert.ok(textOf('goal_milestone').startsWith('Manage milestones and acceptance items:'), 'goal_milestone 以「这是什么工具」开头');
    assert.ok(textOf('goal_note').startsWith('Record items outside this goal that fit no milestone:'), 'goal_note 以「这是什么工具」开头');
    assert.ok(textOf('goal_ask').startsWith('Post a question that needs the user\'s decision without interrupting this turn;'), 'goal_ask 以「这是什么工具」开头');

    // ⑥ 旧中文首句不再出现（要交付 / 里程碑的事 / 停不属于 / 需要拍板 等）
    const OLD_CHINESE_OPENINGS = ['要交付', '里程碑的事', '不属于这个目标', '需要拍板', '★'];
    for (const name of names) {
        const text = String(textOf(name) ?? '');
        for (const old of OLD_CHINESE_OPENINGS) {
            assert.equal(text.includes(old), false, `${name} 的 description 不许再出现旧中文措辞「${old}」`);
        }
    }

    // ⑦ 关键内容仍在（英文等价物）：
    //   · goal_lifecycle 的路由判据 / 改范围与验收要用户批准 / approvedBy 自填不算
    assert.ok(textOf('goal_lifecycle').includes('To change this goal use amend; for a separate new matter use goal_note(action:"add").'),
        'goal_lifecycle 的路由判据不许丢');
    assert.ok(textOf('goal_lifecycle').includes('Changing scope or acceptance needs user approval'), 'goal_lifecycle 要写清「改范围 / 验收要用户批准」');
    assert.ok(textOf('goal_lifecycle').includes('an approvedBy filled in by the model is not approval'), 'goal_lifecycle 要写清「自填 approvedBy 不算批准」');
    //   · goal_milestone 的冻结判据 / 没有冻结判据就要交 evidence
    assert.ok(textOf('goal_milestone').includes('Judge by the frozen checks when present; without frozen checks you must supply evidence (how to write it is in the parameter description).'),
        'goal_milestone 要写清冻结判据与交 evidence 的规则');
    //   · goal_note 的边界：新东西走 goal_milestone(action:"add")、改什么算做完走 goal_lifecycle(action:"amend")
    assert.ok(textOf('goal_note').includes('New work belonging to the goal uses goal_milestone(action:"add"); changing what counts as done uses goal_lifecycle(action:"amend"); neither is a note.'),
        'goal_note 要写清边界（不是 note 的两条路）');
});

// ★★★ B+C（2026-12-13 用户拍板）：**四个工具 description 的第一句必须是「什么时候该用」**。
//
// ★ 为什么钉第一句（而不是整段）：模型决定「要不要调这个工具」时读的就是开头那一句；
//   开头写「我有几个动作」（目录式）是**答非所问** —— 它回答不了「这次该不该用我」。
//   ★ 触发判据搬进 description 之后，它就不再是「每回合在场」（docs/model-guidance-first.md §3.1）——
//     那一条要靠盲测读数来验，本文件不假装已经有读数。
//
// ★ 这条用例只钉**文案结构**（「第一句是触发判据」），不钉「模型一定会照做」——
//   后者本仓没有任何实测依据（见本文件头 task-158 那段边界说明）。
const TRIGGER_FIRST_SENTENCE = Object.freeze({
    // ★★ t17（2026-12-15）：四条主描述换成用户逐字确认的英文稿 ——
    //   先说「这是什么工具」（manage X / record X / post X），再说何时用与边界。
    goal_lifecycle: "Manage this session's goal contract:",
    goal_milestone: 'Manage milestones and acceptance items:',
    goal_note: 'Record items outside this goal that fit no milestone:',
    goal_ask: "Post a question that needs the user's decision without interrupting this turn;",
});

test('★★★ t17：四个工具 description 的首句都是「这是什么工具」（英文确认稿），不再是旧中文触发式 / 目录式开头', () => {
    for (const [name, opening] of Object.entries(TRIGGER_FIRST_SENTENCE)) {
        assert.ok(definitions.some((d) => d.name === name), `★ ${name} 必须在注册表里`);
        const text = String(textOf(name) ?? '');
        assert.ok(
            text.startsWith(opening),
            `★ ${name} 的 description 要以「${opening}」开头（先说这是什么工具），实际开头：${text.slice(0, 60)}`,
        );
    }
    // ★ 旧口径不许复活：旧中文触发式开头 / 旧目录式开头重新出现 = 这次改动被回退了。
    const OLD_OPENINGS = Object.freeze({
        goal_lifecycle: ['要交付', '★ 目标这一件事'],
        goal_milestone: ['里程碑的事', '★ 里程碑与验收条目，四件事一个入口'],
        goal_note: ['不属于这个目标', '★ 未完结事项三件事，一个入口'],
        goal_ask: ['需要拍板', '★ 把问题挂起来'],
    });
    for (const [name, olds] of Object.entries(OLD_OPENINGS)) {
        for (const old of olds) {
            assert.equal(
                String(textOf(name) ?? '').startsWith(old),
                false,
                `★ ${name} 的 description 不许再以旧开头「${old}」起头`,
            );
        }
    }
});

// ★★★ t5（F3）的英文等价版：goal_milestone 的首句仍**同时覆盖** accept / add / list 三条路由，
//   并且正文仍带「没做完别勾」的反例（延续旧中文稿的等价内容约束）。
test('★★★ t5 F3：goal_milestone 的首句覆盖 accept / add / list 三条路由，并写明「没做完别勾」（英文等价）', () => {
    const milestoneText = String(textOf('goal_milestone') ?? '');
    const first = milestoneText.slice(0, milestoneText.indexOf('.') + 1);
    assert.ok(first.includes('accept judges one acceptance item'), `★ 首句要点名 accept（实际：${first}）`);
    assert.ok(first.includes('add adds a milestone'), `★ 首句要点名 add（实际：${first}）`);
    assert.ok(first.includes('list reads them'), `★ 首句要点名 list（实际：${first}）`);
    assert.ok(
        milestoneText.includes('do not check one you have not finished'),
        '★ 正文要有「不该用」的反例（没做完别勾的英文等价句）',
    );
});

// ★★★ t5（F2）的英文等价版：goal_note 的英文首句仍把范围收窄到真实范围
//   （outside this goal + fit no milestone），且正文仍把「新东西」指向 goal_milestone(action:"add")。
//   （index.js 的中文捕获提示未改：两边口径必须一致。）
test('★★★ t5 F2：goal_note 的英文 description 把边界写清，且与 index.js 的路由口径一致', () => {
    const noteText = String(textOf('goal_note') ?? '');
    const first = noteText.slice(0, noteText.indexOf('.') + 1);
    // ① 首句必须写清两个排除条件：不属于这个目标 + 挂不到任何里程碑（英文）。
    assert.ok(first.includes('outside this goal'), `★ goal_note 的首句要写清「不属于这个目标」（实际：${first}）`);
    assert.ok(first.includes('fit no milestone'), `★ goal_note 的首句要写清「挂不到任何里程碑」（实际：${first}）`);
    // ② 旧宽首句不许复活（它会「在中文里」把新东西也抢过来）。
    assert.equal(first.includes('但**挂不到里程碑**上'), false,
        `★ goal_note 的首句不许再是旧的那句（太宽，会把「新东西」抢过来）：${first}`);
    // ③ 正文必须把边界指向 goal_milestone(action:"add") / goal_lifecycle(action:"amend")，并说明都不是 note。
    assert.ok(noteText.includes('New work belonging to the goal uses goal_milestone(action:"add")'),
        '★ goal_note 正文要点名「目标内的新工作走 goal_milestone(action:"add")」');
    assert.ok(noteText.includes('changing what counts as done uses goal_lifecycle(action:"amend")'),
        '★ goal_note 正文要点名「改什么算做完走 goal_lifecycle(action:"amend")」');
    assert.ok(noteText.includes('neither is a note'), '★ goal_note 正文要写清「这两条都不是 note」');
    // ④ index.js 的捕获提示里，同一条路由也是 add（两边不许分叉）。
    const indexSource = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
    assert.match(indexSource, /一件新东西\*\* → goal_milestone\(action:"add"\)/u,
        '★ index.js 的捕获提示要写「新东西 → goal_milestone(action:"add")」');
    assert.match(indexSource, /以上都不是\*\*[^\n]*→ goal_note\(action:"add"\)/u,
        '★ index.js 的捕获提示要写「以上都不是 → goal_note(action:"add")」');
});

// ★★★ 2026-12-26（B+C）：coverageOf 绑定引导**走成功回执**（bindingGuidance 字段 + message 末尾），
//   **不加进工具 description** —— 四条主描述仍是用户逐字确认稿（不改一个字、长度仍 ≤1100 码点），
//   也不新增动作 / 参数（引导只告诉模型去 AgentTeams 任务里写 coverageOf，不改变 goal_* 工具形态）。
test('★★★ 2026-12-26（B+C）：coverageOf 绑定引导走 goal_lifecycle 成功回执，四条工具 description 仍逐字等于确认稿、不含引导', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
  const lifecycle = defs.find((d) => d.name === 'goal_lifecycle');
  assert.ok(lifecycle, 'goal_lifecycle 必须在注册表里');
  const exec = { agent: { session: { id: 'tool-descriptions-binding-guidance' } } };
  const declared = await lifecycle.execute({
    action: 'declare',
    objective: '绑定引导走回执',
    milestones: [{ id: 'm1', title: '甲', acceptance: [{ id: 'a1', claim: '甲一', judge: 'model', rubric: ['甲一'] }] }],
  }, exec);
  assert.equal(declared.ok, true, '前置：声明成功');
  // ① 成功回执真的把引导交给模型（结构化字段 + message 末尾同一段）。
  assert.equal(declared.bindingGuidance, TASK_BINDING_GUIDANCE_TEXT, '回执 bindingGuidance 逐字等于唯一来源常量');
  assert.equal(declared.message.endsWith(`\n\n${TASK_BINDING_GUIDANCE_TEXT}`), true, 'message 末尾附同一段引导');
  assert.equal(lifecycle.output.render({ action: 'declare' }, declared).map((one) => one.text).join('\n'), declared.message, '宿主交给模型的 render 产物带引导');
  // ② 四条 description 一字未改：仍逐字等于确认稿、仍 ≤1100 码点、仍不含引导 / coverageOf。
  for (const name of ['goal_lifecycle', 'goal_milestone', 'goal_note', 'goal_ask']) {
    const text = String(textOf(name) ?? '');
    assert.equal(text, CONFIRMED_DESCRIPTIONS[name], `${name} 的 description 必须仍逐字等于确认稿`);
    assert.ok(Array.from(text).length <= MAX_CODEPOINTS, `${name} 的 description 仍 ≤${MAX_CODEPOINTS} 码点`);
    assert.equal(text.includes('【任务绑定引导】'), false, `${name} 的 description 不许混入绑定引导`);
    assert.equal(text.includes('coverageOf'), false, `${name} 的 description 不许点名 coverageOf（引导走回执）`);
  }
  // ③ 引导文本常量本身：唯一一处来源（task-readiness.js），不超过契约冻结长度（341 码点）。
  assert.ok(Array.from(TASK_BINDING_GUIDANCE_TEXT).length <= 341, '引导文本 ≤341 码点');
  assert.equal(TASK_BINDING_GUIDANCE_TEXT.includes('不会自动勾选'), true);
});
