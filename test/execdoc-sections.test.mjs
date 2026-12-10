/**
 * execdoc-sections：**目标执行文档「五节二审」**的行为级用例。
 *
 * ★ 守的是什么（用户原话：「执行文档要固定格式」「少了这部分就不行」）：
 *   src/tools.js 的 goal_lifecycle / goal_amend 在**写账本之前**先做一次二审：
 *   传了 execDoc → 五个小节标题必须逐字齐、且各自**独占一行**；
 *   缺任何一节 → 这次调用被拒（返回失败 + 文案点名缺哪一节 + 账本一个字都不许写）。
 *   不传 execDoc → 完全不参与（存量调用一个字都不受影响）。
 *
 * ★ 本文件只走**工具层**（goal_lifecycle / goal_amend 的 execute），
 *   不直接调 missingExecDocSections / execDocRejectionMessage：
 *   二审要是哪天被摘掉，**工具层的行为**才会变 ——
 *   直接测那两个纯函数会「照样绿」，等于什么也没守住。
 *
 * ★ 夹具**不落盘**：execDocWriter 注入的是**只记账不写文件**的探针 ——
 *   免得测试数据写进插件仓的 data/（那是用户本机目标文档的家）。
 *
 * ★ 不硬编码可变的计数：账本条数一律用「前后对比」（before/after），
 *   不写「应该是 N 条」——那种写法一改实现就误红。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildGoalToolDefinitions, EXEC_DOC_SECTIONS } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

/** 会话上下文：会话 id 决定账本落在哪个 key 下。 */
const EXEC = { agent: { session: { id: 's1' } } };
const GOAL_ID = 's1';

/** 不打字的 logger（别把测试输出刷满）。 */
const SILENT = { warn() {}, error() {}, info() {}, log() {} };

/**
 * 五个小节标题（**逐字**）。
 *
 * ★ 这里**写死字面量**，不从实现里 import 过来当常量用：
 *   那样实现一改，这份用例会跟着改 —— 守的就不是「五节逐字」这件事了。
 *   （下面另有一条用例专门拿实现里的 EXEC_DOC_SECTIONS 对账。）
 */
const SECTIONS = Object.freeze([
    '## 背景与目标',
    '## 讨论过的方案',
    '## 最终定案',
    '## 排除项与原因',
    '## 关键约束',
]);

/**
 * 造一份执行文档正文：每个标题**独占一行**（后面跟一行正文）。
 *
 * @param {string[]} titles 要包含的小节标题。
 * @returns {string} 文档正文。
 */
function docOf(titles) {
    return titles.map((title) => `${title}\n<${title} 的正文>`).join('\n');
}

/** 五节齐全的文档。 */
const fullDoc = () => docOf(SECTIONS);

/**
 * 缺掉某些节的文档（其余节照常独占一行）。
 *
 * @param {...string} missing 要故意漏掉的小节标题。
 * @returns {string} 文档正文。
 */
const docMissing = (...missing) => docOf(SECTIONS.filter((s) => !missing.includes(s)));

/**
 * 造一套工具定义：账本在内存里，执行文档写入器是**只记账不落盘**的探针。
 *
 * @returns {{ledger: any, writes: any[], declare: any, amend: any}}
 */
function buildHarness() {
    const ledger = createLedger(memoryLedgerPort());
    /** 记下每一次「本来要写文档」的调用（不真的写）。 */
    const writes = [];
    const defs = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger,
        logger: SILENT,
        execDocWriter: (goalId, content) => {
            writes.push({ goalId, content });
            return null;
        },
    });
    return {
        ledger,
        writes,
        declare: defs.find((d) => d.name === 'goal_lifecycle'),
        amend: defs.find((d) => d.name === 'goal_lifecycle'),
    };
}

/**
 * 从拒绝文案里抽出「点名缺了哪几节」那一段。
 *
 * ★ 只取「—— 缺 …」到「（本次没有写入账本」之间的部分：
 *   文案后面还附了一份**可照抄的骨架**，骨架里五个标题全都出现了 ——
 *   直接拿整篇文案去 match，会把「骨架里出现过」误当成「被点名」。
 *
 * @param {string} message 工具返回的 message。
 * @returns {string} 被点名的那几节（形如「「## 关键约束」」）；抽不到 → 空串。
 */
function namedMissing(message) {
    const m = /——\s*缺\s*([^\n（]*)/.exec(String(message ?? ''));
    return m ? m[1] : '';
}

// ── ① 五节齐全 → 通过 ─────────────────────────────────────────────────────

test('① 五节齐全（每个标题独占一行）→ goal_lifecycle 成功，文档照写、账本照记', async () => {
    const h = buildHarness();
    const result = await h.declare.execute({ action: 'declare', objective: '把执行文档五节写全', execDoc: fullDoc() },
        EXEC,
    );
    assert.equal(result.ok, true, `五个小节齐了 → 这次调用要成功（实际：${result.message ?? ''}）`);
    assert.equal(h.writes.length, 1, '五节齐全 → 文档要被写出去一次（不许写两次）');
    assert.ok((await h.ledger.history(GOAL_ID)).length > 0, '成功的那次调用要留下账本记录');
});

test('①b 五个小节标题逐字不变（实现里的常量必须跟用户要的那五个一致）', () => {
    assert.deepEqual(
        [...EXEC_DOC_SECTIONS],
        [...SECTIONS],
        '★ 执行文档的小节标题是**逐字**约定：改一个字就等于换了一套格式（二审会跟着放行新格式）',
    );
});

// ── ② 缺一节 → 拒绝（五节各一次，共 5 条）─────────────────────────────────
//   每条都断言三件事：返回失败 / 文案点名缺的是哪一节 / 账本没有被写入。

for (const missingTitle of SECTIONS) {
    test(`② 缺「${missingTitle}」→ 拒绝：失败 + 点名缺的那一节 + 账本没有被写入`, async () => {
        const h = buildHarness();

        const result = await h.declare.execute({ action: 'declare', objective: `故意缺「${missingTitle}」`, execDoc: docMissing(missingTitle) },
            EXEC,
        );

        // (1) 返回的是**失败**，不是成功。
        assert.equal(result.ok, false, '缺一节 → 这次调用要被拒');
        assert.equal(result.status, 'error', '被拒的调用状态要是 error');

        // (2) 拒绝文案里**点名缺的是哪一节**（不能只写笼统的「缺章节」）。
        const named = namedMissing(result.message);
        assert.ok(
            named.includes(`「${missingTitle}」`),
            `文案要点名缺的那一节「${missingTitle}」（实际点名段：${named || '(没抽到)'}）`,
        );
        for (const other of SECTIONS.filter((s) => s !== missingTitle)) {
            assert.ok(
                !named.includes(`「${other}」`),
                `不缺的小节「${other}」不许被列进「缺」清单（实际点名段：${named}）`,
            );
        }
        assert.match(String(result.message ?? ''), /缺\s*1\s*个小节/, '文案要说清缺了几个');
        assert.match(String(result.message ?? ''), /没有写入账本/, '文案要讲清「什么都没写」');

        // (3) **账本没有被写入** —— 这是「先于写账本」的关键含义：
        //     被拒时不能留下半截记录。
        const entries = await h.ledger.history(GOAL_ID);
        assert.equal(entries.length, 0, '被拒的调用不许写账本（一条都不许留）');
        const contract = await h.ledger.read(GOAL_ID);
        assert.equal(contract ?? null, null, '被拒的调用不许留下契约');
        assert.equal(h.writes.length, 0, '被拒的调用不许写文档');
    });
}

// ── ③ 整行才算数 → 拒绝 ───────────────────────────────────────────────────

test('③ 标题写在正文里（「详细见 ## 关键约束」，不独占一行）→ 判定为缺节 → 拒绝', async () => {
    const h = buildHarness();
    // 四节照常独占一行，第五节只在正文里被提到一次（**不是**小节标题）。
    const inlineDoc = docOf(SECTIONS.filter((s) => s !== '## 关键约束'))
        + '\n详细见 ## 关键约束（这里写的是正文，不是小节标题）';

    const result = await h.declare.execute({ action: 'declare', objective: '把标题写在正文里', execDoc: inlineDoc },
        EXEC,
    );

    assert.equal(result.ok, false, '标题不是整行 → 判定为缺节 → 这次调用要被拒');
    const named = namedMissing(result.message);
    assert.ok(
        named.includes('「## 关键约束」'),
        `要点名缺的是「## 关键约束」（实际点名段：${named || '(没抽到)'}）`,
    );
    assert.equal((await h.ledger.history(GOAL_ID)).length, 0, '被拒的调用不许写账本');
    assert.equal(h.writes.length, 0, '被拒的调用不许写文档');
});

test('③b 标题独占一行（带缩进也算整行）→ 算齐 → 通过', async () => {
    const h = buildHarness();
    // 判据是「整行等于标题」，不是「行首没有空格」—— 缩进后的标题仍然算数。
    const indentedDoc = SECTIONS.map((title) => `  ${title}\n<${title} 的正文>`).join('\n');

    const result = await h.declare.execute({ action: 'declare', objective: '标题带缩进但仍然独占一行', execDoc: indentedDoc },
        EXEC,
    );

    assert.equal(result.ok, true, `缩进不改变「独占一行」这件事（实际：${result.message ?? ''}）`);
});

// ── ④ 对照组：完全不传 execDoc → 通过 ─────────────────────────────────────

test('④ 对照组：完全不传 execDoc → 通过（存量调用不受影响：不写文档、不报错）', async () => {
    const h = buildHarness();
    const result = await h.declare.execute({ action: 'declare', objective: '普通声明，没有执行文档' }, EXEC);
    assert.equal(result.ok, true, `不传 execDoc → 这次调用照旧成功（实际：${result.message ?? ''}）`);
    assert.equal(h.writes.length, 0, '不传 execDoc → 不许写文档');
    assert.ok(
        (await h.ledger.history(GOAL_ID)).length > 0,
        '不传 execDoc → 这次调用照旧写账本（存量调用一个字都不受影响）',
    );
});

// ── ⑤ goal_amend 走同一道闸 ───────────────────────────────────────────────

test('⑤ goal_amend 传残缺 execDoc → 同样被拒（同一道闸：失败 + 点名 + 账本没变）', async () => {
    const h = buildHarness();

    // 前置：先立一个完整的目标（这样「账本没变」才有可比的前后值）。
    const declared = await h.declare.execute({ action: 'declare', objective: '先立一个完整的目标', execDoc: fullDoc() },
        EXEC,
    );
    assert.equal(declared.ok, true, '前置：完整声明要成功');
    const before = await h.ledger.history(GOAL_ID);
    const beforeContract = await h.ledger.read(GOAL_ID);
    const beforeWrites = h.writes.length;

    const result = await h.amend.execute({ action: 'amend',
            reason: '用户要求把目标执行文档更新成第二版内容，这一版漏写了一个小节',
            objective: '修订后的目标陈述',
            execDoc: docMissing('## 最终定案'),
        },
        EXEC,
    );

    // (1) 返回的是失败。
    assert.equal(result.ok, false, 'amend 传残缺 execDoc → 也要被拒');

    // (2) 文案点名缺的是哪一节。
    const named = namedMissing(result.message);
    assert.ok(
        named.includes('「## 最终定案」'),
        `要点名缺的是「## 最终定案」（实际点名段：${named || '(没抽到)'}）`,
    );

    // (3) 账本没有被写入（被拒的修订不许改契约、不许加记录）。
    const after = await h.ledger.history(GOAL_ID);
    assert.equal(after.length, before.length, '被拒的 amend 不许写账本（记录条数不变）');
    assert.deepEqual(
        await h.ledger.read(GOAL_ID),
        beforeContract,
        '被拒的 amend 不许改契约',
    );
    assert.equal(h.writes.length, beforeWrites, '被拒的 amend 不许写文档');
});
