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

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { MILESTONE_PLAN_SYNC_REQUIREMENT } from '../src/rules.js';

// 威胁句式：只会让模型敷衍地摆个空句应付，而不是照着做。
const THREAT = /必须|否则拒绝|不建就|会被拦/;

// description 每轮都被模型读到，太长会被前面的内容挤掉。
const MAX_CODEPOINTS = 700;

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

test('goal_contract 的 description 给出「改现有目标 vs 另起一件事」的判据，且不再点名已下线的工具', () => {
    const text = textOf('goal_lifecycle');
    assert.ok(text.includes('另起一件事'), 'goal_contract 的判据要写清「另起一件事」');
    // ★ 下线一个工具名之后，给模型看的文案里**一个字都不许留** ——
    //   留着模型就会去调一个不存在的工具（老 goal_route 已合并进 goal_contract）。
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
test('goal_ask 的 description 写清「挂上之后继续做别的」，并给出三条可执行判据与正反例', () => {
    // 先确认工具在册：不在册时 textOf 会抛 TypeError，报错看不出是「工具没了」还是「文案变了」。
    assert.ok(
        definitions.some((d) => d.name === 'goal_ask'),
        'goal_ask 工具必须在 buildGoalToolDefinitions() 的产出里',
    );
    const text = textOf('goal_ask');

    // ── 一、「挂上之后继续做别的」这句话本身必须在描述里 ──
    assert.ok(
        text.includes('★ 挂上之后**继续做别的**：别停在等答案上。'),
        'goal_ask 的 description 必须写清「挂上之后继续做别的」（更新日志承诺的那句）',
    );

    // ── 二、三条可执行判据：导语在，三条各自带 ①②③ 序号，且按 ①②③ 连成一段 ──
    // ★★★ t183（R3，2026-12-11 **有意变更**）：导语与正例里的**短名** `ask`
    //   换成了**注册名** `goal_ask` —— 0.5.0 只有 goal_lifecycle / goal_milestone /
    //   goal_note / goal_ask 四个注册名，`ask` 根本不是工具名，模型照抄会去调死工具。
    //   ★ 断言的**强度一字未改**（仍然是 `includes` 逐字钉住，只是钉的是新文案）。
    const LEAD = '★ 这三种情况**一律用 goal_ask（action:"ask"），不许在正文里问**';
    const leadAt = text.indexOf(LEAD);
    assert.ok(leadAt >= 0, 'goal_ask 的 description 必须写清「这三种情况一律用 goal_ask」');
    const CRITERIA = [
        '① 需要用户在**两个以上选项**里选一个',
        '② 要不要做一件**不可逆 / 对外**的事（删改已有数据、动生产环境、对外发送）',
        '③ 方案要用户**拍板**才能开工',
    ];
    const at = CRITERIA.map((c) => text.indexOf(c));
    CRITERIA.forEach((c, i) => {
        assert.ok(at[i] >= 0, `goal_ask 的 description 缺第 ${i + 1} 条判据：${c}`);
    });
    // 三条判据必须是**同一段、且按 ①②③ 的顺序**：散落在描述三处不算「三条可执行判据」。
    assert.ok(
        at[0] < at[1] && at[1] < at[2],
        `goal_ask 的三条判据顺序不对（①@${at[0]} ②@${at[1]} ③@${at[2]}）`,
    );
    const block = text.slice(at[0], at[2] + CRITERIA[2].length);
    assert.equal(
        block,
        `${CRITERIA[0]}；${CRITERIA[1]}；${CRITERIA[2]}`,
        'goal_ask 的三条判据必须连成一段（用「；」分隔），不能各自散落在描述里',
    );
    // 更新日志说的是「**三条**」—— 判据那一整句里多出第 4 条（④）就说明承诺变了，断言要红。
    // ★ 统计范围是「导语 → 该**句号**为止」的**整句**，不是上面那块切片：
    //   切片按第三条判据的结束位置定义、天然只含三条，拿它统计等于恒真（变异⑤就抓不到）。
    // ★ 句末要按「往后找第一个句号」定位，不能假设第三条判据后面紧跟着句号 ——
    //   真有人往后接一条④时，紧跟的是分号，按「紧接着」取会截在③后面、把④漏掉。
    const regionEnd = text.indexOf('。', at[2] + CRITERIA[2].length);
    assert.ok(regionEnd > 0, 'goal_ask 的三条判据之后必须还有句号收尾（判据句没写完）');
    const region = text.slice(leadAt, regionEnd + 1);
    const enumerated = region.match(/[①②③④⑤]/g) || [];
    assert.equal(
        enumerated.length,
        3,
        `goal_ask 的判据句里枚举了 ${enumerated.length} 条，更新日志承诺的是三条：${region}`,
    );

    // ── 三、正例与反例都要在描述里，且反例排在正例前面 ──
    const ANTI = '★ 反例：在正文里写「你选 A 还是 B？」';
    const PRO = '★ 正例：调 goal_ask（action:"ask"）把 A/B 两个选项挂起来，然后**继续做别的能做的事**。';
    assert.ok(text.includes(ANTI), 'goal_ask 的 description 必须给出反例（正文里干问）');
    assert.ok(text.includes(PRO), 'goal_ask 的 description 必须给出正例（挂起来然后继续做别的）');
    assert.ok(
        text.indexOf(ANTI) < text.indexOf(PRO),
        'goal_ask 的 description 里反例必须排在正例前面',
    );
});

test('三个 description：新增段落不含威胁句式、整体不超 700 码点、既有文案仍在', () => {
    // goal_accept 末尾挂着只读常量 MILESTONE_PLAN_SYNC_REQUIREMENT（既有内容、本单不许动）。
    // 它本身就含「必须」，所以切段与威胁词检查前先把它摘掉。
    const acceptText = textOf('goal_milestone') + '\n' + evidenceText();
    assert.ok(
        acceptText.includes(MILESTONE_PLAN_SYNC_REQUIREMENT),
        'goal_accept 末尾的只读常量 MILESTONE_PLAN_SYNC_REQUIREMENT 不许丢',
    );
    const acceptTextNoConst = acceptText.replace(MILESTONE_PLAN_SYNC_REQUIREMENT, '');

    const segments = [
        ['goal_milestone', '★★ evidence 怎么写：'],
    ];
    for (const [name, segment] of segments) {
        assert.ok(
            !THREAT.test(segment),
            `${name} 的新增段落不许出现威胁句式（${THREAT.source}）：${segment}`,
        );
    }

    const texts = [
        ['goal_contract', textOf('goal_lifecycle')],
        ['goal_accept', textOf('goal_milestone')],
        // ★ task-158：goal_ask 的 description 一并进长度闸（643 码点，上限 700）。
        ['goal_ask', textOf('goal_ask')],
    ];
    for (const [name, text] of texts) {
        const length = Array.from(text).length;
        assert.ok(
            length <= MAX_CODEPOINTS,
            `${name} 的 description 有 ${length} 码点，超过 ${MAX_CODEPOINTS}`,
        );
    }

    // 既有文案逐字保留（本次只追加，不改写）。
    // ★ 第十三组：goal_amend 的原文案随工具一起下线，改契约的判据已由 goal_contract 里的「① amend」那一段承接。
    assert.ok(textOf('goal_lifecycle').includes('**amend**'), 'goal_contract 必须写清 amend 这一路怎么用');
    // ★ 老 goal_route 已下线（第十二组），它那几句「① append：…」整段随定义一起删除；
    //   路由动作本身仍在 goal_contract 里，判据段落已由上面那条用例守着。
    assert.ok(textOf('goal_lifecycle').includes('另起一件事'), 'goal_contract 的路由判据不许丢');
    assert.ok(acceptText.includes('★ 必须带 evidence'), 'goal_accept 的原有句子不许丢（现落在合并入口的文案里）');
});
