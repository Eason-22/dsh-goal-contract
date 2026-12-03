// plugins/dsh-goal-contract/test/amend-scope-boundary.test.mjs
//
// task-36：钉住 goal_amend description 里「改代码里的某个值」与「改验收条」的边界。
//
// ★ 为什么要单独一个文件（不塞进 test/tool-descriptions.test.mjs）：
//   那份是 task-31 建的，钉的是「改已有目标 vs 另一件事」这一层判据；
//   本单补的是**下一层**判据：用户要改的是代码里的某个值 / 某段实现时，
//   那属于干活的细节，不该动验收条、也不该调 goal_amend。
//   两层是不同的话，分开钉，以后改其中一层不会把另一层的契约弄丢。
//
// ★ 为什么直接 import 工具定义，而不是 fs.readFileSync('src/tools.js') 按源码切段：
//   buildGoalToolDefinitions() 产出的就是宿主真正注册给模型看的那份 description。
//   断言打在**运行时真值**上 —— 换行怎么拼都不影响断言，换模型看到的内容才会红。
//   （与 test/tool-descriptions.test.mjs 同一口径。）
//
// ★ 为什么「既有内容仍在」用「HEAD 全文 ⊆ 当前全文」的包含关系钉：
//   本单只追加、不改写既有四段。所以「既有内容还在」= HEAD 那 311 个码点
//   原封不动地出现在当前 description 里（而不是「抽查几个锚点还在」）——
//   包含关系一断就红，不给「顺手删了两句话」留缝。
//   HEAD_DESCRIPTION 是从 HEAD 版 src/tools.js 的运行时真值逐字抄下来的快照
//   （HEAD = 2947a66 "feat(goal): suggest a new goal when every milestone is done (milestone 15)"）。

import test from 'node:test';
import assert from 'node:assert/strict';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

// HEAD（2947a66）里 goal_amend description 的逐字快照（运行时真值，311 码点）。
// ★ 2026-11-23 #85：只把「queue 排进想法队列」这一句换成新口径「记入未完结事项（新想法）」，
//   其余四段一字未动 —— 快照随之更新，回归守卫的作用不变（再有人删既有段落就会红）。
const HEAD_DESCRIPTION =
    '修订目标契约。必须写清理由（至少 8 个字符）：没有理由的修订不算数，也不会写进账本。修订会让修订号 +1，并把变更前后都记进 append-only 台账。'
    + '★★ 什么时候用：用户是在**改你已有的目标** —— 加一条里程碑、修正某条验收、补充一条约束，这时用本工具。'
    + '✗ 反例：用户提的是**另一件事**、跟当前目标无关（比如顺手让你查一份日志），这时用 goal_route：'
    + 'append 并入目标末尾，还是记入未完结事项（新想法），由你判断哪个更贴切。'
    + '★ 后果：修订号 +1 是预期的；**换掉整个 acceptance 数组**会让旧里程碑的勾选丢失，'
    + '所以改完再调一次 goal_query（what:"status"）核对，缺的补勾上。';

// 本次新增段落的起始标记（写进文案里，本身就是契约的一部分 —— 切段点是文案，不是拼接顺序）。
const NEW_SEGMENT_MARKER = '✗ 反例：用户要改的是';

// 威胁句式：只会让模型敷衍地摆个空句应付，而不是照着做。
// 作用域**只限本次新增的段落**：既有文案本来就含「必须写清理由」。
const THREAT = /必须|否则拒绝|不建就|会被拦/;

// description 每轮都被模型读到，太长会被前面的内容挤掉。
// ★ 上限取 700（不是 900）：既有 test/tool-descriptions.test.mjs 钉的就是 700，
//   两边口径一致，将来谁把 description 写长都会先撞这一条。
const MAX_CODEPOINTS = 700;

const definitions = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger: createLedger(memoryLedgerPort()),
});

const amendText = () => definitions.find((d) => d.name === 'goal_amend').description;

test('goal_amend 的 description：既有四段逐字仍在（HEAD 全文 ⊆ 当前全文）', () => {
    const text = amendText();
    // ★ 第十二组下线 goal_route 时，这一句反例文案必须跟着改名 ——
    //   否则模型会照抄一个已经不存在的老工具名（宿主会报「未知工具」）。
    //   除了这一处**有记录的改名**，其余仍然逐字比对，一个字都不许删。
    const normalized = text.replace('这时用 goal_contract：', '这时用 goal_route：');
    assert.ok(
        normalized.includes(HEAD_DESCRIPTION),
        'goal_amend 的既有文案一个字都不许删：HEAD 的整段 description 必须仍是当前 description 的子串（仅允许 goal_route→goal_contract 这一处改名）',
    );
});

test('goal_amend 的 description：把「改代码里的某个值」与「改验收条」分开', () => {
    const text = amendText();
    const at = text.indexOf(NEW_SEGMENT_MARKER);
    assert.ok(at >= 0, 'goal_amend 的 description 要有「用户要改的是代码里的某个值」那段反例');
    const segment = text.slice(at);

    // ① 判据：看契约里那条验收本身要不要增删改，不是看用户是不是在说这个项目。
    assert.ok(segment.includes('判据'), '新增段落要写清判据');
    assert.ok(segment.includes('契约里那条验收本身'), '判据要落在「契约里那条验收本身要不要增删改」上');
    assert.ok(segment.includes('不是看用户是不是在说这个项目'), '判据要排除「用户提到这个项目就当目标」这种误判');

    // ①b 契约的其它部分（里程碑 / 约束 / 目标陈述）也算「契约本身要改」。
    //     少了这句，「补一条约束」「再加一条里程碑」会被误判成「不是改验收条 → 不该 amend」。
    for (const keyword of ['里程碑', '约束', '目标陈述']) {
        assert.ok(segment.includes(keyword), `判据要写明「${keyword}」也算契约本身要改`);
    }
    assert.ok(segment.includes('也算契约本身要改'), '判据要写明里程碑、约束、目标陈述也算契约本身要改');

    // ② 反例：改的是代码里的某个值 / 某段实现 → 干活的细节，直接改代码。
    assert.ok(segment.includes('代码里的某个值或某段实现'), '反例要点名「代码里的某个值或某段实现」');
    assert.ok(segment.includes('别动验收条'), '反例要说清：这种情况不要动验收条');
    assert.ok(segment.includes('别调本工具'), '反例要说清：这种情况不要调 goal_amend');

    // ③ 边界一句话：只有契约本身要增删改，才用 goal_amend。
    assert.ok(
        segment.includes('只有契约本身要增删改，才用 goal_amend'),
        '边界要一句话点明：只有契约本身要增删改才用 goal_amend',
    );

    // ④ 冲突排序：两件事都要时（既要改验收、又要改代码），先 amend 再改代码。
    assert.ok(segment.includes('两件事都有时'), '要写清冲突时的排序前提「两件事都有时」');
    assert.ok(
        segment.includes('先用本工具改验收，再去改代码'),
        '要写清冲突时的顺序：先用本工具改验收，再去改代码',
    );

    assert.ok(
        !THREAT.test(segment),
        `新增段落不许出现威胁句式（${THREAT.source}）：${segment}`,
    );
});

test('goal_amend 的 description：整体不超 700 码点', () => {
    const length = Array.from(amendText()).length;
    assert.ok(
        length <= MAX_CODEPOINTS,
        `goal_amend 的 description 有 ${length} 码点，超过 ${MAX_CODEPOINTS}`,
    );
});
