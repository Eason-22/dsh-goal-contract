/**
 * lane-c1：goal_accept 的**工具描述**里必须有一段「可照抄的证据模板」。
 *
 * 缺口：模型常把「测试通过了」这种**结论**当证据交上来，宿主根本没法执行它；
 *   光说「要一条能跑的命令」没用 —— 模型会自己编字段名（evidenceType / filePath…），
 *   字段名一错就被拒。工具描述里给了**真字段名**的成品示例，它就能照抄。
 *
 * 本文件盯四件事（对应施工单的验收）：
 *   ① 三种证据形态各有一行示例，字段名用**真名**（kind:"command" / kind:"file" / kind:"semantic"）；
 *   ② 有一行点明证据命令里不许出现 ; | &（分隔符会被拒）；
 *   ③ 有一行点明「一次只标一条」（别攒批）；
 *   ④ 整个 description 仍不超 700 码点（test/tool-descriptions.test.mjs 的硬约束 ——
 *      加东西进来之前必须先看这个预算，模板只留三样就是被它逼的）。
 *
 * ★ ①~③ 是**源码守卫**（纯读文件 + 字符串匹配，不起服务）；
 *   ④ 是**运行时读数**（import tools.js/ledger.js，与 tool-descriptions.test.mjs 同一口径：
 *   断言打在宿主真正注册给模型看的那份 description 上）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOLS_JS = path.join(HERE, '..', 'src', 'tools.js');

const SRC = fs.readFileSync(TOOLS_JS, 'utf8');

/** 取 goal_accept 这条工具定义的源码片段（到下一条工具定义为止）。 */
function goalAcceptBlock(src) {
    const start = src.indexOf("name: 'goal_accept'");
    assert.ok(start > 0, '★ src/tools.js 里必须有 goal_accept 的工具定义');
    const next = src.indexOf("\n            name: '", start + 1);
    return src.slice(start, next > 0 ? next : src.length);
}

const BLOCK = goalAcceptBlock(SRC);

/** 模板段的起始标记。 */
const MARKER = '★★ 可照抄的证据模板';

test('★ 三种证据形态各有可照抄的示例（字段名用真名）', () => {
    for (const literal of ['kind:"command"', 'kind:"file"', 'kind:"semantic"']) {
        assert.ok(SRC.includes(literal), `★ src/tools.js 里必须出现 ${literal}`);
        assert.ok(BLOCK.includes(literal), `★ goal_accept 的工具描述里必须有 ${literal} 的示例`);
    }
});

test('★ 必须点明：证据命令里不许出现 ; | &', () => {
    const candidates = BLOCK
        .split('\n')
        .filter((line) => line.includes(';') && line.includes('|') && line.includes('&'));
    assert.ok(
        candidates.length > 0,
        '★ goal_accept 的工具描述里必须有一行同时点到 ; | & 三个分隔符',
    );
    assert.ok(
        candidates.some((line) => /不许|禁止/u.test(line)),
        `★ 那行必须是**禁用**提示（不许 / 禁止），不能只是举例：\n${candidates.join('\n')}`,
    );
});

test('★ 必须点明「一次只标一条」，不许攒批', () => {
    assert.ok(
        BLOCK.includes('一次只标一条'),
        '★ goal_accept 的工具描述里必须写清「一次只标一条」（一条里程碑一次调用，别攒批）',
    );
});

test('★ 模板段不超过 10 行', () => {
    const start = BLOCK.indexOf(MARKER);
    assert.ok(start > 0, `★ goal_accept 的工具描述里必须有「${MARKER}」这段`);
    const end = BLOCK.indexOf('parameters: strictObject({', start);
    assert.ok(end > start, '★ 模板段之后必须接 parameters（description 到此为止）');
    const addedLines = BLOCK.slice(start, end)
        .split('\n')
        .filter((line) => /^\s*\+\s*'/.test(line));
    assert.ok(
        addedLines.length <= 10,
        `★ 追加的模板行数不许超过 10 行，实际 ${addedLines.length} 行`,
    );
});

test('★ 运行时读数：整个 description 仍不超 700 码点', () => {
    const definitions = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger: createLedger(memoryLedgerPort()),
    });
    const text = definitions.find((d) => d.name === 'goal_accept').description;
    const length = Array.from(text).length;
    assert.ok(
        length <= 700,
        `★ goal_accept 的 description 有 ${length} 码点，超过 700（加模板前必须先看这个预算）`,
    );
    // 模板三样都得在**运行时**那一份里（模型看到的就是它，不是源码切片）。
    for (const literal of ['kind:"command"', 'kind:"file"', 'kind:"semantic"']) {
        assert.ok(text.includes(literal), `★ 运行时 description 里必须有 ${literal}`);
    }
    assert.ok(text.includes('一次只标一条'), '★ 运行时 description 里必须有「一次只标一条」');
    assert.ok(text.includes('; | &'), '★ 运行时 description 里必须点到 ; | &');
});
