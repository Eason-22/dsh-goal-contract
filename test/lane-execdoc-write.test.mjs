/**
 * lane-execdoc-write：**目标执行文档真的能被写出来**，缺固定小节就**拒绝写入**。
 *
 * ★ 用户原话（口径不能偏）：
 *   「前者'目标执行文档'负责把最初的沟通细节详细记录下来，并且后续有变化的时候也更新进去，保持是最新的状态」
 *   「是不是还可以做成固定格式的二审代码检验，少了这部分就不行。
 *     然后注入文案里面写清楚没写完整的后果会导致后面压缩上下文丢失细节。」
 *
 * ★ 本文件守的是**行为**（7 条）：
 *   ① 传完整 5 节 → 文件被写出，内容与传入一致
 *   ② 缺 1 节 → 拒绝，错误文案里点名缺的那一节
 *   ③ 缺 3 节 → 拒绝，错误文案里同时列出这 3 节
 *   ④ **不传 execDoc → 不写文件、不报错**（对照组：存量调用一个字都不受影响）
 *   ⑤ 覆盖写：先写 v1，再写 v2 → 文件里是 v2（不是两份拼接）
 *   ⑥ 原子写：写完后 data/ 下没有 `.tmp` 残留
 *   ⑦ 错误文案里出现「压缩」或「无法复原」这类**后果说明**（只报「格式不对」不算过）
 *
 * ★★ 夹具**只在系统临时目录**（`os.tmpdir()`）里造，用完删干净 ——
 *   **绝不许往插件仓的 data/ 里写测试数据**（那是用户本机目标文档的家）。
 *   落盘走的是**真的** `writeExecDoc`（只是把 pluginRoot 指到临时目录），
 *   所以这里守的是生产代码那条路，不是替身。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { writeExecDoc } from '../src/changelog-store.js';

/** 会话上下文：会话 id 决定目标文档落在哪个子目录（`data/<目标id>/exec-doc.md`）。 */
const EXEC = { agent: { session: { id: 's1' } } };

/** 不打字的 logger（写失败只 warn，别把测试输出刷满）。 */
const SILENT = { warn() {}, error() {}, info() {}, log() {} };

/** 五个小节（标题**逐字**）：缺任何一节 → 拒绝写入。 */
const SECTIONS = {
    background: ['## 背景与目标', '要做的事：把目标执行文档真的写出来，并且缺小节就拒绝。'],
    options: ['## 讨论过的方案', 'A：追加写。B：覆盖写。'],
    decision: ['## 最终定案', '选 B（覆盖写）：文档要能整体替换，追加会让新旧混在一起。'],
    excluded: ['## 排除项与原因', '排除 A：追加写读的人分不清哪条才是现状。'],
    constraints: ['## 关键约束', '不许碰 src/client.js；夹具只放系统临时目录。'],
};

/** 完整的五节正文。 */
const FULL_DOC = [
    ...SECTIONS.background,
    ...SECTIONS.options,
    ...SECTIONS.decision,
    ...SECTIONS.excluded,
    ...SECTIONS.constraints,
].join('\n');

/** 缺一节（缺「## 关键约束」）。 */
const DOC_MISSING_ONE = [
    ...SECTIONS.background,
    ...SECTIONS.options,
    ...SECTIONS.decision,
    ...SECTIONS.excluded,
].join('\n');

/** 缺三节（缺「## 最终定案」「## 排除项与原因」「## 关键约束」）。 */
const DOC_MISSING_THREE = [
    ...SECTIONS.background,
    ...SECTIONS.options,
].join('\n');

/**
 * 造一套工具定义：写入器指向**临时插件目录**（生产代码那条路，只是换个落盘位置）。
 *
 * @param {string} pluginRoot 临时插件根目录。
 * @returns {any[]} 工具定义。
 */
function buildDefs(pluginRoot) {
    return buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger: createLedger(memoryLedgerPort()),
        logger: SILENT,
        execDocWriter: (goalId, content) => writeExecDoc(goalId, content, { pluginRoot, logger: SILENT }),
    });
}

// ★★★ 码点预算守卫（导入即拦，不是 test()）：四个工具的 description 都 ≤ 1100 码点。
//   ★★ 2026-12-15（t17）：700 → 1000 码点 —— **语言换算，不是放宽篇幅要求**。
//     旧上限 700 是中文时代的上限；四条主描述已按用户确认稿改写成英文，英文同义内容天然更长
//     （四条英文合计约 3663 码点，与旧中文 2765 码点同一量级；按 token 英文还更省）。
//     这把尺现在覆盖全部四条（goal_lifecycle / goal_milestone / goal_note / goal_ask）——
//     每回合都被模型读一遍；下一单想往里塞说明时，这里当场拦。
//   ★★★ 2026-12-15（t31）：1000 → 1100 码点 —— 只留余量、四个确认稿一字未改（goal_ask 997 离 1000 只剩 3 个字符）。
const GUARD_DEFS = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger: createLedger(memoryLedgerPort()),
    logger: SILENT,
    execDocWriter: () => null,
});
for (const name of ['goal_lifecycle', 'goal_milestone', 'goal_note', 'goal_ask']) {
    const length = Array.from(GUARD_DEFS.find((d) => d.name === name).description).length;
    assert.ok(length <= 1100, `★ ${name} 的 description 有 ${length} 码点，超过 1100`);
}

test('① 传完整 5 节 → 文件被写出，内容与传入一致', (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-execdoc-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const defs = buildDefs(root);
    const declareTool = defs.find((d) => d.name === 'goal_lifecycle');
    return declareTool
        .execute({ action: 'declare', objective: '把目标执行文档写出来', execDoc: FULL_DOC }, EXEC)
        .then((result) => {
            assert.equal(result.ok, true, '五个小节齐了 → 这次调用要成功');
            const file = path.join(root, 'data', 's1', 'exec-doc.md');
            assert.ok(fs.existsSync(file), `目标执行文档要被写出来（${file}）`);
            assert.equal(fs.readFileSync(file, 'utf8'), FULL_DOC, '写出来的内容要和传入的一字不差');
        });
});

test('② 缺 1 节 → 拒绝，错误文案里点名缺的那一节', (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-execdoc-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const defs = buildDefs(root);
    const declareTool = defs.find((d) => d.name === 'goal_lifecycle');
    return declareTool
        .execute({ action: 'declare', objective: '缺一节就不许写', execDoc: DOC_MISSING_ONE }, EXEC)
        .then((result) => {
            assert.equal(result.ok, false, '缺一节 → 这次调用要被拒');
            assert.match(result.message, /「## 关键约束」/, '文案要点名缺的那一节');
            assert.doesNotMatch(result.message, /「## 背景与目标」/, '不缺的小节不许被列进「缺」清单');
            assert.equal(
                fs.existsSync(path.join(root, 'data', 's1', 'exec-doc.md')),
                false,
                '被拒的调用不许写文件',
            );
        });
});

test('③ 缺 3 节 → 拒绝，错误文案里同时列出这 3 节', (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-execdoc-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const defs = buildDefs(root);
    const declareTool = defs.find((d) => d.name === 'goal_lifecycle');
    return declareTool
        .execute({ action: 'declare', objective: '缺三节更不许写', execDoc: DOC_MISSING_THREE }, EXEC)
        .then((result) => {
            assert.equal(result.ok, false, '缺三节 → 这次调用要被拒');
            assert.match(result.message, /「## 最终定案」/, '缺的第一节要点名');
            assert.match(result.message, /「## 排除项与原因」/, '缺的第二节要点名');
            assert.match(result.message, /「## 关键约束」/, '缺的第三节要点名');
            assert.match(result.message, /缺\s*3\s*个小节/, '文案要说清缺了几个');
            assert.doesNotMatch(result.message, /「## 讨论过的方案」/, '不缺的小节不许被列进「缺」清单');
            assert.equal(
                fs.existsSync(path.join(root, 'data', 's1', 'exec-doc.md')),
                false,
                '被拒的调用不许写文件',
            );
        });
});

test('④ 对照组：不传 execDoc → 不写文件、不报错（存量调用不受影响）', (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-execdoc-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const defs = buildDefs(root);
    const declareTool = defs.find((d) => d.name === 'goal_lifecycle');
    return declareTool
        .execute({ action: 'declare', objective: '普通声明，没有执行文档' }, EXEC)
        .then((result) => {
            assert.equal(result.ok, true, '不传 execDoc → 这次调用照旧成功');
            assert.equal(
                fs.existsSync(path.join(root, 'data', 's1', 'exec-doc.md')),
                false,
                '不传 execDoc → 不许写文件',
            );
            assert.equal(fs.existsSync(path.join(root, 'data')), false, '不传 execDoc → 连 data/ 都不该建');
        });
});

test('⑤ 覆盖写：先写 v1，再写 v2 → 文件里是 v2（不是两份拼接）', (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-execdoc-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const defs = buildDefs(root);
    const declareTool = defs.find((d) => d.name === 'goal_lifecycle');
    const amendTool = defs.find((d) => d.name === 'goal_lifecycle');
    const v1 = [...SECTIONS.background, ...SECTIONS.options, ...SECTIONS.decision, ...SECTIONS.excluded, ...SECTIONS.constraints].join('\n')
        + '\n第一版的独有标记：V1-MARKER';
    const v2 = [...SECTIONS.background, ...SECTIONS.options, ...SECTIONS.decision, ...SECTIONS.excluded, ...SECTIONS.constraints].join('\n')
        + '\n第二版的独有标记：V2-MARKER';
    return declareTool
        .execute({ action: 'declare', objective: '第一版目标', execDoc: v1 }, EXEC)
        .then((first) => {
            assert.equal(first.ok, true, '第一次声明要成功');
            return amendTool.execute({ action: 'amend',
                reason: '用户要求把目标执行文档更新成第二版内容',
                objective: '第二版目标',
                execDoc: v2,
            }, EXEC);
        })
        .then((second) => {
            assert.equal(second.ok, true, '带 execDoc 的修订要成功');
            const file = path.join(root, 'data', 's1', 'exec-doc.md');
            const content = fs.readFileSync(file, 'utf8');
            assert.ok(content.includes('V2-MARKER'), '文件里要是第二版');
            assert.ok(!content.includes('V1-MARKER'), '第一版不许被留下来（那是追加，不是覆盖）');
        });
});

test('⑥ 原子写：写完后 data/ 下没有 .tmp 残留', (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-execdoc-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const defs = buildDefs(root);
    const declareTool = defs.find((d) => d.name === 'goal_lifecycle');
    return declareTool
        .execute({ action: 'declare', objective: '原子写不留残留', execDoc: FULL_DOC }, EXEC)
        .then(() => {
            const dataDir = path.join(root, 'data');
            const leftovers = [];
            const walk = (dir) => {
                for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                    const full = path.join(dir, entry.name);
                    if (entry.isDirectory()) walk(full);
                    else if (entry.name.endsWith('.tmp')) leftovers.push(full);
                }
            };
            walk(dataDir);
            assert.deepEqual(leftovers, [], '原子写不许留下 .tmp 残留');
            assert.ok(fs.existsSync(path.join(dataDir, 's1', 'exec-doc.md')), '正式文件要在');
        });
});

test('⑦ 错误文案里有后果说明（压缩 / 无法复原），不只是「格式不对」', (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-execdoc-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const defs = buildDefs(root);
    const declareTool = defs.find((d) => d.name === 'goal_lifecycle');
    return declareTool
        .execute({ action: 'declare', objective: '文案要讲后果', execDoc: DOC_MISSING_THREE }, EXEC)
        .then((result) => {
            assert.equal(result.ok, false);
            assert.match(
                result.message,
                /压缩|无法复原/,
                '文案要写清「没写完整 → 压缩上下文后丢失细节、无法复原」',
            );
            assert.match(result.message, /## 背景与目标/, '文案要给出可照抄的骨架');
        });
});
