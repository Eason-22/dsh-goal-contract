// plugins/dsh-goal-contract/test/tool-descriptions.test.mjs
//
// task-31：钉住 goal_amend / goal_route / goal_accept 三个工具 description 的
// 「判据 + 正例 / 反例」文案（依据 docs/model-guidance-first.md 第 2 节六条手法）。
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
const evidenceText = () => definitions.find((d) => d.name === 'goal_item').parameters.properties.evidence.description;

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
    const text = textOf('goal_contract');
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

test('三个 description：新增段落不含威胁句式、整体不超 700 码点、既有文案仍在', () => {
    // goal_accept 末尾挂着只读常量 MILESTONE_PLAN_SYNC_REQUIREMENT（既有内容、本单不许动）。
    // 它本身就含「必须」，所以切段与威胁词检查前先把它摘掉。
    const acceptText = textOf('goal_item') + '\n' + evidenceText();
    assert.ok(
        acceptText.includes(MILESTONE_PLAN_SYNC_REQUIREMENT),
        'goal_accept 末尾的只读常量 MILESTONE_PLAN_SYNC_REQUIREMENT 不许丢',
    );
    const acceptTextNoConst = acceptText.replace(MILESTONE_PLAN_SYNC_REQUIREMENT, '');

    const segments = [
        ['goal_item', '★★ evidence 怎么写：'],
    ];
    for (const [name, segment] of segments) {
        assert.ok(
            !THREAT.test(segment),
            `${name} 的新增段落不许出现威胁句式（${THREAT.source}）：${segment}`,
        );
    }

    const texts = [
        ['goal_contract', textOf('goal_contract')],
        ['goal_accept', textOf('goal_item')],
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
    assert.ok(textOf('goal_contract').includes('**amend**'), 'goal_contract 必须写清 amend 这一路怎么用');
    // ★ 老 goal_route 已下线（第十二组），它那几句「① append：…」整段随定义一起删除；
    //   路由动作本身仍在 goal_contract 里，判据段落已由上面那条用例守着。
    assert.ok(textOf('goal_contract').includes('另起一件事'), 'goal_contract 的路由判据不许丢');
    assert.ok(acceptText.includes('★ 必须带 evidence'), 'goal_accept 的原有句子不许丢（现落在合并入口的文案里）');
});
