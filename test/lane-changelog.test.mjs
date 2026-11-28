import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { buildChangelog, formatChangelogLine } from '../src/changelog.js';

/**
 * 「调整记录」：账本里的**变更事件** → 用户要看的**调整记录**条目。
 *
 * ★ 用户原话（口径不能偏）：
 *   「调整记录就是记录中间的什么内容因为什么原因变成什么样，每次变更就是一行。」
 *
 * ★ 本文件是**纯函数级**用例：只验归约本身（buildChangelog / formatChangelogLine），
 *   不碰账本落盘、不碰面板 —— 那一半由别的用例守着。
 *
 * ★ 六条判据：
 *   ① declare + amend 各一条 → 出 2 条，每条都带 what / why
 *   ② **对照组**：3 条 accept → **一条都不出**（accept 是进度，不是调整）
 *   ③ amend 没写 reason → `whyMissing === true`，行里如实写「（未记录）」
 *   ④ formatChangelogLine 输出**恰好一行**，且含时间 / 动作 / 原因三段
 *   ⑤ **零 IO**：src/changelog.js 里没有任何依赖语句（不碰 fs/path）
 *   ⑥ 混合输入（declare + 2 accept + amend）→ 只出 2 条，且按时间正序
 */

/** 2026-11-26 14:00 (+08:00)。 */
const AT_DECLARE = Date.UTC(2026, 10, 26, 6, 0);
/** 2026-11-26 14:43 (+08:00)。 */
const AT_AMEND = Date.UTC(2026, 10, 26, 6, 43);
/** 2026-11-26 14:10 (+08:00)。 */
const AT_ACCEPT_1 = Date.UTC(2026, 10, 26, 6, 10);
/** 2026-11-26 14:20 (+08:00)。 */
const AT_ACCEPT_2 = Date.UTC(2026, 10, 26, 6, 20);

/** 首次声明时的契约（`from` 是 null —— 这是 declare 与 amend 的第一个差别）。 */
const FIRST_CONTRACT = {
    objective: '把账本里的变更做成「调整记录」',
    allow: ['plugins/dsh-goal-contract/src/**'],
    deny: [],
    acceptance: ['调整记录每条一行，含时间 / 动作 / 原因'],
};

/** 修订后的契约（多了一条允许路径，验收条改成了「条目 + 里程碑」两层）。 */
const NEXT_CONTRACT = {
    objective: '把账本里的变更做成「调整记录」',
    allow: [
        'plugins/dsh-goal-contract/src/**',
        'plugins/dsh-goal-contract/test/**',
    ],
    deny: [],
    acceptance: [
        {
            title: '调整记录每条一行，含时间 / 动作 / 原因',
            milestones: [{ id: 'm1', title: '时间一段' }],
        },
    ],
};

/** 一条 `declare` 事件（字段名抄自 ledger.js 的 freezeEntry 与 tools.js 的写入端）。 */
const DECLARE_ENTRY = {
    kind: 'declare',
    at: AT_DECLARE,
    revision: 1,
    goalId: 'sess-1',
    from: null,
    to: FIRST_CONTRACT,
    reason: '首次声明目标契约',
    by: 'model',
};

/** 一条 `amend` 事件（模型顺手写了「人话一句」`plain`）。 */
const AMEND_ENTRY = {
    kind: 'amend',
    at: AT_AMEND,
    revision: 2,
    goalId: 'sess-1',
    from: FIRST_CONTRACT,
    to: NEXT_CONTRACT,
    reason: '用户觉得三级太复杂',
    by: 'user',
    plain: '轮次控制从三档改成两档',
};

/**
 * 一条 `accept` 事件（里程碑完成）。
 *
 * ★ 注意它的 `from` 与 `to` **都是当前契约**（契约一个字没变）——
 *   这就是「进度」与「调整」在账本里的实际差别。
 */
function acceptEntry(at, index, text) {
    return {
        kind: 'accept',
        at,
        revision: 2,
        goalId: 'sess-1',
        from: NEXT_CONTRACT,
        to: NEXT_CONTRACT,
        reason: `里程碑 ${index + 1} 已完成（1 条证据全过）`,
        by: 'model',
        accept: { index, checked: true, text, evidence: 'node --test 退出码 0', exitCode: 0 },
    };
}

test('① declare + amend 各一条 → 出 2 条，每条都带 what 与 why', () => {
    const out = buildChangelog([DECLARE_ENTRY, AMEND_ENTRY]);
    assert.equal(out.length, 2);
    assert.equal(out[0].action, 'declare');
    assert.equal(out[1].action, 'amend');
    for (const entry of out) {
        assert.equal(typeof entry.what, 'string');
        assert.ok(entry.what.length > 0, 'what 不能为空：得说清「什么内容变了」');
        assert.equal(typeof entry.why, 'string');
        assert.ok(entry.why.length > 0, 'why 不能为空：得说清「因为什么」');
        assert.equal(entry.whyMissing, false);
        assert.equal(typeof entry.at, 'number');
    }
    // 「什么内容」优先取模型写的「人话一句」`plain`（它就是给用户看的那句）。
    assert.equal(out[1].what, '轮次控制从三档改成两档');
    assert.equal(out[1].why, '用户觉得三级太复杂');
});

test('② 对照组：3 条 accept → 一条都不出（accept 是进度，不是调整）', () => {
    const out = buildChangelog([
        acceptEntry(AT_ACCEPT_1, 0, '调整记录每条一行，含时间 / 动作 / 原因'),
        acceptEntry(AT_ACCEPT_2, 1, '时间一段'),
        acceptEntry(AT_AMEND, 2, '动作一段'),
    ]);
    assert.equal(out.length, 0);
    assert.deepEqual(out, []);
});

test('③ amend 没写 reason → whyMissing === true，行里如实写「（未记录）」', () => {
    const out = buildChangelog([{
        ...AMEND_ENTRY,
        reason: '',
    }]);
    assert.equal(out.length, 1);
    assert.equal(out[0].why, '');
    assert.equal(out[0].whyMissing, true);
    const line = formatChangelogLine(out[0]);
    assert.ok(line.includes('（未记录）'), `行里必须如实留白：${line}`);
    assert.ok(line.includes('| 原因：（未记录）'), `原因段必须原样留白：${line}`);
    // 绝不编造：原因段里不许出现任何别的话。
    assert.equal(line.split('| 原因：')[1], '（未记录）');
});

test('④ formatChangelogLine 输出恰好一行，且含时间 / 动作 / 原因三段', () => {
    const out = buildChangelog([AMEND_ENTRY]);
    const line = formatChangelogLine(out[0]);
    assert.equal(line.includes('\n'), false, '输出不许有换行');
    assert.equal(line.includes('\r'), false, '输出不许有回车');
    assert.equal(line.split('\n').length, 1);
    assert.match(
        line,
        /^\d{4}-\d{2}-\d{2} \d{2}:\d{2} · .+ · .+ \| 原因：.+$/,
        `一行里要齐三段（时间 / 动作 / 原因）：${line}`,
    );
    // ★ 时间那段只验格式（上面那条正则已经验过）；内容段逐字验。
    //   以前这里写死成 '2026-11-26 14:43 · …'，那是**北京时间**的格式化结果：
    //   CI runner 跑在 UTC，同一个时刻会格式化成 06:43，于是这条断言在 CI 上必红、
    //   在本地（+08:00）永远绿。时间与时区无关的部分分开断言，两边的意义都不丢。
    assert.equal(
        line.replace(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/, '<时间>'),
        '<时间> · 目标变更 · 轮次控制从三档改成两档 | 原因：用户觉得三级太复杂',
        `除时间外的内容必须逐字对得上：${line}`,
    );
});

test('⑤ 零 IO：src/changelog.js 里没有任何依赖语句（不碰 fs/path）', () => {
    const here = fileURLToPath(new URL('../src/changelog.js', import.meta.url));
    const source = fs.readFileSync(here, 'utf8');
    // ★ 逐行匹配（与 `grep -cE "^\s*(import|const .*=\s*require)"` 同一个判据）：
    //   只查行首的依赖语句，注释里出现 import 字样不算误判。
    const hits = source
        .split(/\r?\n/)
        .filter((line) => /^\s*(import|const .*=\s*require)/.test(line));
    assert.deepEqual(hits, [], `src/changelog.js 不许有依赖语句：\n${hits.join('\n')}`);
    // 再加一道更粗的网：整份文件里也不该出现 node:fs / node:path 这类加载。
    assert.equal(/node:fs|node:path|from ['"]fs['"]|require\(['"]fs['"]\)/.test(source), false);
});

test('⑥ 混合输入（declare + 2 accept + amend）→ 只出 2 条，且按时间正序', () => {
    // ★ 输入顺序**故意不是**时间顺序（amend 在最前）—— 排序必须由时间说了算。
    const out = buildChangelog([
        AMEND_ENTRY,
        acceptEntry(AT_ACCEPT_2, 1, '时间一段'),
        DECLARE_ENTRY,
        acceptEntry(AT_ACCEPT_1, 0, '调整记录每条一行，含时间 / 动作 / 原因'),
    ]);
    assert.equal(out.length, 2);
    assert.equal(out[0].action, 'declare');
    assert.equal(out[1].action, 'amend');
    assert.equal(out[0].at, AT_DECLARE);
    assert.equal(out[1].at, AT_AMEND);
    assert.ok(out[0].at < out[1].at, '输出必须按时间正序');
});
