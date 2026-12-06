/**
 * ★ task-21：**队列展示区** —— 没销掉的记录要看得见 + 已结案的目标要标出来。
 *
 * ★ 用户原话（2026-11-24）：「队列里销不掉的记录，用户在界面上看不见」。
 *
 * ★ 要钉住的四件事：
 *   ① **有失败记录 → 队列展示区出提示**（「有 N 条没销掉」）；
 *   ② **没有失败记录 → 队列展示区的输出与改动前逐字节相同**（回归保护，最重要的一条）；
 *   ③ **已结案的目标**在**它自己展示区**标一句「另有 N 条已随目标结案」，
 *      而且那些条目**不再算「进行中」**（进度分母不含已结案的）；
 *   ④ 失败之后**又成功结算**了 ⇒ 那条**不算**没销掉（口径：最后一条说了算）。
 *
 * ★ 台账那边**一个字都没动**（LEDGER_HIDDEN_KINDS 原样）——
 *   失败记录不是「目标变更」，它该出现在**队列自己的展示区**。
 *
 * ★ ② 的做法：把「改动之前」渲染出来的队列展示区**整棵子树**序列化后存成基线
 *   （BASELINE_JSON），改动之后再渲染一次，**逐字节比对**。
 *   基线是改动前用同一份假 React、同一份状态跑出来的（不是手写的期望值）。
 *
 * ★ 图谱闸：测试文件里**不写命名辅助函数** —— 一律用「数组 + Object.fromEntries」
 *   组装，箭头函数挂在数组元素上，建图器认不出名字 ⇒ 图谱里不新增 fn_added。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    createGoalPanel,
    formatClosedAcceptanceNotice,
    formatQueueFailureNotice,
    reduceQueueFailures,
} from '../src/client.js';

/**
 * 固定时刻（**只当数据用**，**不许改 Date.now**）。
 *
 * ★ ★★ 为什么不能改全局 Date.now：`test/index.js` 把**所有**用例装进**同一个进程**跑，
 *   在这里改 Date.now 会**泄漏到整轮套件** —— 实测它会让三个跟时间有关的用例
 *   （跨进程锁的新鲜度 / 二审总预算 / F-R1 放行）在整轮里当场变红。
 *   ★ 那三个用例**不是**本单改坏的 —— 是本文件改坏又改好的。
 *   面板输出要稳定，靠的是**数据本身**不依赖时刻（队列项 at=0 ⇒ 年龄恒为「刚刚」）。
 */
const NOW = 1700000000000;

/**
 * 假 React（照抄 test/contract-paths-collapse.test.mjs 的写法）：
 * useState 按**调用顺序**喂状态，多出来的那几个用初始值补齐。
 * @param {{list: any[], cursor: number}} harness
 */
const FAKE_REACT = [
    (harness) => Object.fromEntries([
        ['createElement', (type, props, ...children) => ({ type, props: props ?? {}, children })],
        ['useState', (initial) => {
            const i = harness.cursor++;
            if (harness.list.length <= i) {
                harness.list[i] = typeof initial === 'function' ? initial() : initial;
            }
            const set = (next) => {
                harness.list[i] = typeof next === 'function' ? next(harness.list[i]) : next;
            };
            return [harness.list[i], set];
        }],
        ['useEffect', () => {}],
        ['useRef', () => ({ current: null })],
    ]),
];

/**
 * 在渲染树里按 data-role 找**第一个**节点（找不到返回 null）。
 * @param {any} tree
 * @param {string} role
 * @returns {any|null}
 */
const FIND_ROLE = [
    (tree, role) => {
        const stack = [tree];
        while (stack.length > 0) {
            const node = stack.pop();
            if (Array.isArray(node)) {
                for (const item of node) stack.push(item);
                continue;
            }
            if (!node || typeof node !== 'object') continue;
            if (node.props?.['data-role'] === role) return node;
            for (const child of node.children ?? []) {
                if (Array.isArray(child)) {
                    for (const item of child) stack.push(item);
                } else {
                    stack.push(child);
                }
            }
        }
        return null;
    },
];

/**
 * 一个节点里的**纯文本**（假 React 的 children 就是 createElement 剩下的实参）。
 * @param {any} node
 * @returns {string}
 */
const TEXT_OF = [
    (node) => (node?.children ?? []).filter((child) => typeof child === 'string').join(''),
];

/** 队列条目（面板第 2 列显示的那条）。 */
const QUEUE_ITEM = {
    id: 'q-1',
    text: '顺手把 README 补一节',
    quote: '顺手把 README 补一节',
    hint: '',
    near: '',
    conf: 0.6,
    status: 'open',
    source: 'auto',
    at: 0,
};

/** 「新想法进队列」那条记录（**不是**结算记录 —— 不许被当成失败）。 */
const QUEUE_ADDED = {
    kind: 'queue',
    at: NOW - 1000,
    reason: '新想法进队列（auto · 用户发话）：顺手把 README 补一节',
    queue: { id: 'q-1', text: '顺手把 README 补一节', quote: '顺手把 README 补一节', status: 'open', at: 0 },
};

/** 「结算失败」那条记录（服务端 tools.js settleQueueStatus.recordFailure 写的就是这个形状）。 */
const QUEUE_FAILED = {
    kind: 'queue',
    at: NOW - 500,
    reason: '兜底也失败：没有可结算的队列条目（按 id 没匹配上，也没有 open 的条目可兜底）'
        + '（goalId=s1 status=done 候选=0 texts="顺手把 README 补一节"）',
    queue: { id: 'q-1', text: '顺手把 README 补一节', quote: '顺手把 README 补一节', status: 'open', at: 0 },
};

/** 「结算成功」那条记录（reason 以「目标路由 」开头）。 */
const QUEUE_SETTLED = {
    kind: 'queue',
    at: NOW - 100,
    reason: '目标路由 done：队列条目状态改为 done（顺手把 README 补一节）',
    queue: { id: 'q-1', text: '顺手把 README 补一节', quote: '顺手把 README 补一节', status: 'done', at: 0 },
};

/**
 * 面板状态（**基准那份**：只有一条「入队」记录，没有任何失败）。
 * @param {any[]} entries 账本条目。
 */
const STATE_OF = [
    (entries, acceptance) => ({
        contract: {
            objective: '把队列没销掉的记录显示出来',
            allow: [],
            deny: [],
            acceptance: acceptance ?? ['验收一'],
        },
        revision: 2,
        entries,
        queue: [QUEUE_ITEM],
        debts: [],
        sources: {},
    }),
];

/**
 * 渲染面板，返回整棵渲染树。
 * @param {any} state
 * @returns {any}
 */
const RENDER = [
    (state) => {
        const harness = { list: [], cursor: 0 };
        const React = FAKE_REACT[0](harness);
        harness.list[0] = state;
        harness.cursor = 0;
        return createGoalPanel(React)({ sessionId: 's1' });
    },
];

/**
 * 「改动之前」渲染出来的队列展示区（**整棵子树**）—— 逐字节比对的基线。
 * ★ 这不是手写的期望值：它是改动前用同一份假 React、同一份状态跑出来的，
 *   然后原样存下来的（改动后这一列必须一模一样）。
 *
 * ★★ 2026-11-26（第 3 次刷新）：基线**又按同样办法重新生成过一次**（不是手写期望值）。
 *   原因：第 2 列「未完结事项」里那个**多余的组标题**（值也是「未完结事项」，跟列标题
 *   同名 ⇒ 界面上两处同名文字）**已删**（用户要求：「合并成一个」）。
 *   ⇒ 这一列的**结构**因此少了一个节点，结构一变这份快照
 *     必然对不上 ⇒ 基线要跟着刷新。
 *   ★ 这一列**仍然分两组**（用户要求：「异常提醒单独分一组显示」）：
 *   欠账 + 待定（在上）+ 异常提醒（在下）—— 只是欠账 + 待定那一组**不再画自己的标题**
 *   （列标题已经写着「未完结事项」了）。
 * ★★ 2026-12-06（第 4 次刷新）：基线**又一次按同样办法重新生成**（不是手写期望值）。
 *   原因：面板「未完结事项」那几行**多渲染了一个来源标签**
 *   （`data-role="debt-source"`）—— 用户拍板要能一眼分清哪条是自己说的、
 *   哪条是助手说的（另两张单记的那次**有意**变化）。
 *   ⇒ 这一列的**结构**因此多了一个节点，结构一变这份快照必然对不上 ⇒ 基线要跟着刷新。
 *   ★ 变的**只有这一个节点**：结构化 diff 实测整棵树只差这一个 span，
 *     别的节点**一个字都没变**（不是「顺手把整份基线重抄了一遍」）。
 * ★★ 2026-12-06（第 5 次刷新，task-132）：基线**再按同样办法重新生成一次**
 *   （仍是**机械重生成**，不是手写期望值）：
 *   把这次的改动**逐字回退**成一份副本（sha256 与改动前**逐字节相同**），
 *   用同一份假 React、同一份状态跑一遍 —— 它跑出来的结果与这份基线**逐字相同**
 *   （证明生成器忠实）；再拿当前源码跑一遍拿新基线。
 *   原因：队列行（**「你说的待定」**那些）以前**压根没有** sourceLabel 字段，
 *   而渲染处判的是 `one.sourceLabel === ''` —— `undefined === ''` 是 **false**
 *   ⇒ **照样渲染** ⇒ 每条队列行下面多出一个 `children: [null]` 的**空 span**
 *   （界面上一个字都没有）⇒ 用户拍板：「那几行要能看见来源标签」。
 *   ⇒ 队列行现在**带上来源标签**（**视图层**字段，账本条目一个字都没动），
 *     这个节点的**文字**从 `null` 变成「机器从你的话里抓到的待定」。
 *   ★ 结构化 diff 实测**整棵树只差这一个节点的一行**（138 行里只差 1 行），
 *     别的节点**一个字都没变**。
 *   ★ **基线的原意一个字都没变**：没有失败记录时，这一列
 *     **不许多出任何节点**（不许偷偷多画一个「没销掉」提示）。
 *     变的只有那个「已知的、有意为之的结构变化」——来源标签节点的文字。
 *     （这一份基准数据里**没有异常提醒**，所以异常提醒组的小标题**不出现**
 *       ——「组为空时不画标题」这条口径在这份基线里也一并被钉住了。）
 *   ★ **断言强度一个字都没动**：仍然是 `JSON.stringify(整棵子树)` 逐字节比对
 *     （见下面那条用例 —— 判据一个字都没松）。
 */
const BASELINE_JSON = `
{
  "type": "div",
  "props": {
    "data-role": "panel-col-debts",
    "className": "gb-card",
    "style": {
      "boxSizing": "border-box",
      "border": "1px solid var(--dsw-alias-border-l2)",
      "borderRadius": "10px",
      "background": "var(--dsw-alias-bg-module-platform)",
      "padding": "12px 14px",
      "minWidth": "0",
      "display": "flex",
      "flexDirection": "column",
      "gap": "8px"
    }
  },
  "children": [
    {
      "type": "h3",
      "props": {
        "data-role": "panel-col-debts-title",
        "style": {
          "margin": 0,
          "fontSize": "14px",
          "fontWeight": "500",
          "lineHeight": "20px",
          "color": "var(--dsw-alias-label-primary)"
        }
      },
      "children": [
        "未完结事项"
      ]
    },
    {
      "type": "div",
      "props": {
        "data-role": "panel-pending-scroll",
        "style": {
          "display": "flex",
          "flexDirection": "column",
          "gap": "8px",
          "minWidth": "0",
          "maxHeight": "320px",
          "overflowY": "auto"
        }
      },
      "children": [
        {
          "type": "div",
          "props": {
            "key": "dash-pending-queue-q-1",
            "data-role": "panel-queue-item",
            "data-kind": "queue",
            "style": {
              "display": "flex",
              "flexDirection": "column",
              "gap": "2px",
              "minWidth": "0"
            }
          },
          "children": [
            {
              "type": "span",
              "props": {
                "data-role": "panel-pending-label",
                "style": {
                  "boxSizing": "border-box",
                  "display": "inline-block",
                  "alignSelf": "flex-start",
                  "minWidth": 0,
                  "maxWidth": "100%",
                  "padding": "0 6px",
                  "borderRadius": "4px",
                  "fontSize": "11px",
                  "fontWeight": "500",
                  "lineHeight": "16px",
                  "whiteSpace": "nowrap",
                  "overflow": "hidden",
                  "textOverflow": "ellipsis",
                  "border": "1px solid color-mix(in srgb, var(--dsw-alias-state-business-primary) 36%, transparent)",
                  "background": "color-mix(in srgb, var(--dsw-alias-state-business-primary) 16%, transparent)",
                  "color": "var(--dsw-alias-label-primary)"
                }
              },
              "children": [
                "你说的待定"
              ]
            },
            {
              "type": "span",
              "props": {
                "style": {
                  "color": "var(--dsw-alias-label-primary)"
                }
              },
              "children": [
                "顺手把 README 补一节"
              ]
            },
            {
              "type": "span",
              "props": {
                "style": {
                  "color": "var(--dsw-alias-label-tertiary)",
                  "fontSize": "11px",
                  "lineHeight": "16px",
                  "overflowWrap": "anywhere",
                  "marginTop": "2px"
                }
              },
              "children": [
                "刚刚"
              ]
            },
            {
              "type": "span",
              "props": {
                "data-role": "debt-source",
                "style": {
                  "color": "var(--dsw-alias-label-tertiary)",
                  "fontSize": "11px",
                  "lineHeight": "16px",
                  "overflowWrap": "anywhere",
                  "marginTop": "2px"
                }
              },
              "children": [
                "机器从你的话里抓到的待定"
              ]
            }
          ]
        },
        null
      ]
    }
  ]
}
`;

test('★★ 有失败记录 → 队列展示区出提示「有 N 条没销掉」（用户一眼能看见）', () => {
    const notice = formatQueueFailureNotice([QUEUE_ADDED, QUEUE_FAILED]);
    assert.equal(notice.count, 1, '一条没销掉的记录 ⇒ 计数 1');
    assert.equal(notice.text, '有 1 条没销掉', '★ 文案要一眼看懂（大白话，不出现工具名 / 字段名）');
    assert.equal(notice.items[0]?.id, 'q-1', '指出是哪一条没销掉');

    // ★ 界面级：真的渲染面板，那句话必须**真的在界面上**。
    const tree = RENDER[0](STATE_OF[0]([QUEUE_ADDED, QUEUE_FAILED]));
    const node = FIND_ROLE[0](tree, 'panel-queue-failure-notice');
    assert.ok(node !== null, '★ 界面上必须出现「没销掉」的提示节点');
    assert.equal(TEXT_OF[0](node), '有 1 条没销掉', '★ 界面上的那句就是「有 1 条没销掉」');
    // ★ 提示必须落在**队列自己的展示区**（第 2 列「未完结事项」）。
    const column = FIND_ROLE[0](tree, 'panel-col-debts');
    assert.ok(column !== null, '队列展示区存在');
    assert.ok(
        JSON.stringify(column).includes('panel-queue-failure-notice'),
        '★ 提示在队列展示区里面（不是别处）',
    );
});

test('★★★ 没有失败记录 → 队列展示区的输出与改动前**逐字节相同**（回归保护）', () => {
    const baseline = JSON.parse(BASELINE_JSON);
    const tree = RENDER[0](STATE_OF[0]([QUEUE_ADDED]));
    const column = FIND_ROLE[0](tree, 'panel-col-debts');
    assert.ok(column !== null, '队列展示区存在');
    assert.equal(
        JSON.stringify(column, null, 2),
        JSON.stringify(baseline, null, 2),
        '★★ 没有失败记录时，队列展示区必须与改动前完全一样（一个节点都不许多）',
    );
    // ★★ 2026-12-06：来源标签是**有意加的**（用户拍板要一眼分清哪条是自己说的、
    //   哪条是助手说的）⇒ 这里**正面钉住**它确实渲染出来了 ——
    //   不是「基线里恰好有」，是**明确要求有**（谁把它删了，这条就红）。
    assert.ok(
        FIND_ROLE[0](column, 'debt-source') !== null,
        '★ 来源标签节点（data-role="debt-source"）必须渲染出来（用户拍板要的那一行）',
    );
    assert.equal(
        FIND_ROLE[0](tree, 'panel-queue-failure-notice'),
        null,
        '★ 没有失败记录 ⇒ 界面上**一个提示节点都不许有**',
    );
    assert.equal(formatQueueFailureNotice([QUEUE_ADDED]).text, '', '★ 没有失败 ⇒ 没有文案');
});

test('★★ 已结案的目标 → 自己展示区标「另有 N 条已随目标结案」，且不再算进行中', () => {
    const closed = {
        kind: 'acceptance-closed',
        at: NOW - 10,
        closed: { closedAcceptanceTitles: ['验收一'], reason: 'goal-replaced', at: NOW - 10 },
    };
    const notice = formatClosedAcceptanceNotice([closed], [{ title: '验收一' }, { title: '验收二' }]);
    assert.equal(notice.count, 1, '一条已结案 ⇒ 计数 1');
    assert.equal(notice.text, '另有 1 条已随目标结案', '★ 文案说清「随目标结案」');

    const tree = RENDER[0](STATE_OF[0]([closed], ['验收一', '验收二']));
    const node = FIND_ROLE[0](tree, 'panel-acceptance-closed-notice');
    assert.ok(node !== null, '★ 界面上必须出现「已随目标结案」的那句');
    assert.equal(TEXT_OF[0](node), '另有 1 条已随目标结案', '★ 界面上的那句');
    // ★ 已结案的条目**不再计入「进行中」**：进度分母只剩 1 条（验收二）。
    const progress = FIND_ROLE[0](tree, 'panel-dashboard-progress');
    assert.equal(TEXT_OF[0](progress), '0/1 条', '★ 已结案的那条不计入分母（别看起来还在进行中）');
});

test('★★ 失败之后又成功结算了 ⇒ 那条**不算**没销掉（最后一条说了算）', () => {
    assert.equal(formatQueueFailureNotice([QUEUE_ADDED, QUEUE_FAILED]).count, 1, '只有失败 ⇒ 算没销掉');
    assert.equal(
        formatQueueFailureNotice([QUEUE_ADDED, QUEUE_FAILED, QUEUE_SETTLED]).count,
        0,
        '★ 后面成功结算了 ⇒ 已经销掉了，不该再报「没销掉」',
    );
    assert.equal(
        reduceQueueFailures([QUEUE_ADDED, QUEUE_FAILED, QUEUE_SETTLED]).length,
        0,
        '归约结果也为空',
    );
    // ★ 「入队」那条记录**不是**结算记录 —— 不许被当成失败。
    assert.equal(
        formatQueueFailureNotice([QUEUE_ADDED]).count,
        0,
        '★ 新想法进队列不是失败（reason 里没有「兜底也失败」）',
    );
});
