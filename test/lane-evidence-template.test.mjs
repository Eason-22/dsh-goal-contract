/**
 * lane-evidence-template：goal_accept 的**可照抄证据模板**必须照抄就能用。
 *
 * 缺口（上一轮留下的）：
 *   - 工具 description 里只有三行**示意**（command / file / semantic），
 *     缺「多份证据的数组写法」，也缺三条**真会被拒**的禁令；
 *   - 尤其 `kind:"semantic"` 被摆在「可照抄的证据模板」标题下 ——
 *     而审法默认「只用代码核对」（critic.enabled 默认 false），语义断言会被退回。
 *     模型照抄 → 被拒 → 白烧一次补证次数。这就是这条 lane 要补的坑。
 *
 * 本文件盯四件事（对应施工单的验收）：
 *   ① 三种形态（一条命令 / 一条文件 / 多份证据的数组）各有一行**照抄即用**的例子；
 *   ② 明确写出「evidence 必须是字符串或数组」（裸对象会被拒）；
 *   ③ 明确写出 `semantic` 在「只用代码核对」下会被退回（改用 command / file / record）；
 *   ④ 码点守门：每条工具 description ≤ 700 码点
 *      （与 test/tool-descriptions.test.mjs **同一口径**）。
 *
 * ★ 模板落在**参数 schema 的 description**（goal_accept 的 evidence 参数），不是工具 description：
 *   工具 description 只剩 11 码点余量（689/700），长规格塞进去必然把那条测试弄红；
 *   参数说明同样每轮可见、调用前必读（它就贴在 evidence 这个参数旁边）。
 *   ④ 就是这道预算的守门 —— 顺带证明模板**真的**不在工具 description 里。
 *
 * ★ 断言打在**运行时真值**上（import tools.js 后取 buildGoalToolDefinitions 产出的
 *   goal_accept.parameters.properties.evidence.description）——
 *   模型看到的就是它，不是源码切片。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { buildGoalToolDefinitions, EVIDENCE_TEMPLATE } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

/** 每条工具 description 的码点上限（与 test/tool-descriptions.test.mjs 同一口径）。
 * ★ 2026-12-15（t17）：四条主描述换成英文确认稿 ⇒ 700 → 1000 码点（语言换算，不是放宽篇幅要求）。
 * ★★ 2026-12-15（t31 / 0.5.3 第三轮 t7）：1000 → 1100 —— 与 test/tool-descriptions.test.mjs 的
 *   MAX_CODEPOINTS 同一把尺；goal_lifecycle 恢复用户确认的原文＋complete/restart 必要改动后 1078 码点。 */
const MAX_CODEPOINTS = 1100;

const definitions = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger: createLedger(memoryLedgerPort()),
});

const acceptDef = definitions.find((d) => d.name === 'goal_milestone');
assert.ok(acceptDef, '★ 工具表里必须有 goal_item（第十四周：accept 已并进来）');

/** 模板所在处：evidence 参数的 schema description。 */
const TEMPLATE = acceptDef.parameters.properties.evidence.description;

/** 取含某个关键词的那一行（模板一行一条禁令，逐条断言）。 */
const lineWith = (text, ...needles) => text
    .split('\n')
    .find((line) => needles.every((n) => line.includes(n)));

test('① 三种形态各有可照抄的例子：一条命令 / 一条文件 / 多份证据的数组', () => {
    // 一条命令：evidence:"<一条宿主能重跑的命令>"
    assert.match(
        TEMPLATE,
        /evidence:"[^"]*node --test[^"]*"/u,
        `★ 模板里必须有「一条命令」的照抄例子（evidence:"..."）：\n${TEMPLATE}`,
    );
    // 一条文件：evidence:[{kind:"file",path:"...",expectContains:"..."}]
    assert.match(
        TEMPLATE,
        /evidence:\[\{kind:"file",path:"[^"]+",expectContains:"[^"]+"\}\]/u,
        `★ 模板里必须有「一条文件」的照抄例子（kind/path/expectContains）：\n${TEMPLATE}`,
    );
    // 多份证据：evidence:[{...},{...}] —— 至少两条并列
    assert.match(
        TEMPLATE,
        /evidence:\[\{[^}]*\},\{[^}]*\}\]/u,
        `★ 模板里必须有「多份证据」的数组写法（一个数组里并列两条）：\n${TEMPLATE}`,
    );
});

test('② 模板明确写出：evidence 必须是字符串或数组（裸对象会被拒）', () => {
    assert.ok(
        TEMPLATE.includes('字符串或数组'),
        `★ 模板里必须写明 evidence 只收「字符串或数组」：\n${TEMPLATE}`,
    );
    assert.ok(
        /必须是/u.test(TEMPLATE),
        `★ 模板里必须出现「必须是」这个判据词（不许只说「只收」）：\n${TEMPLATE}`,
    );
    assert.ok(
        TEMPLATE.includes('裸对象'),
        `★ 模板里必须点名「裸对象」（模型最容易犯的错就是直接把对象当 evidence 传）：\n${TEMPLATE}`,
    );
    assert.ok(
        /会被拒/u.test(TEMPLATE),
        `★ 模板里必须写明裸对象「会被拒」：\n${TEMPLATE}`,
    );
});

test('③ 模板明确写出：semantic 在「只用代码核对」下会被退回（改用 command / file / record）', () => {
    const line = lineWith(TEMPLATE, 'semantic', '只用代码核对');
    assert.ok(
        line,
        `★ 模板里必须有一行同时点到「semantic」与「只用代码核对」：\n${TEMPLATE}`,
    );
    assert.ok(
        /会被退回/u.test(line),
        `★ 那行必须写明 semantic 在该审法下「会被退回」：\n${line}`,
    );
    for (const alt of ['command', 'file', 'record']) {
        assert.ok(
            TEMPLATE.includes(alt),
            `★ 那行必须点名可改用的 kind=${alt}：\n${line}`,
        );
    }
});

test('④ 码点守门：每条工具 description ≤ 1100 码点（模板不吃这个预算；英文语言换算后的上限）', () => {
    for (const d of definitions) {
        const length = Array.from(d.description ?? '').length;
        assert.ok(
            length <= MAX_CODEPOINTS,
            `${d.name} 的 description 有 ${length} 码点，超过 ${MAX_CODEPOINTS}`,
        );
    }
    // goal_accept 是本单最紧的那条：689/700，余量 11 —— 模板没进去，所以余量没变。
    const acceptLength = Array.from(acceptDef.description ?? '').length;
    assert.ok(
        acceptLength <= MAX_CODEPOINTS,
        `goal_accept 的 description 有 ${acceptLength} 码点，超过 ${MAX_CODEPOINTS}`,
    );
    // 反证：模板真的落在**参数说明**里，不在工具 description 里。
    assert.ok(
        !acceptDef.description.includes('三条禁令'),
        '★ 可照抄模板不许出现在工具 description 里（它只有 11 码点余量）',
    );
    assert.ok(
        acceptDef.parameters.properties.evidence.description.includes('kind:"semantic"'),
        '★ 证据参数说明里那三行示意必须仍在（不许被本单弄丢）',
    );
    // 导出的常量与运行时渲染出来的那份必须是同一段（不许模板与参数说明各写各的）。
    assert.ok(
        TEMPLATE.includes(EVIDENCE_TEMPLATE),
        '★ 参数说明里必须原样包含 EVIDENCE_TEMPLATE（单一真相）',
    );
});
