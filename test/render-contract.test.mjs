/**
 * ★★★ t57：**所有工具的 render 契约守卫**。
 *
 * 为什么要有这条：`goal_contract_claim` 的 render 曾经写成
 *   `render: (value) => '已对账…'`
 * ——一个形参（收到的是 args，不是 value）+ 返回**字符串**。宿主把它当内容数组、
 * 调 `content.some(...)`，真机直接抛 **`content.some is not a function`**。
 * 而 `output-schema-drift.test.mjs` 只检查 `{schema, render}` 两个键存在，
 * **完全放过**了这个 bug。
 *
 * 所以这里逐个工具、按真实调用形状 `(args, value)` 跑一遍 render，断言返回的是
 * **内容数组**（每项有 type 与 text），而不是字符串。
 */
import '../src/ledger.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { apply } from '../src/index.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/render-contract.test.mjs' });

/** 走真实注册路径：`apply()` 会把每个工具交给 `ctx.tools.register`。 */
function registeredTools(stateDir) {
    const registered = [];
    apply({
        logger: { info() {}, warn() {}, debug() {}, error() {} },
        provide: () => {},
        inject: (_deps, cb) => cb({
            tools: {
                register: (definition) => { registered.push(definition); return () => {}; },
                guard: () => () => {},
            },
            effect: () => {},
        }),
        on: () => () => {},
    }, { stateDir });
    return registered;
}

/** 给 render 一份形状齐全的最小样例（render 内部都是可选链，不会因此抛错）。 */
function minimalValueFor() {
    return {
        ok: true,
        status: 'ok',
        message: '样例',
        kind: 'promise',
        acked: true,
        board: { occupations: [] },
        claimed: { repo: '/tmp/repo', scope: ['src/a.js'] },
        debts: [],
        entries: [],
        milestones: [],
    };
}

test('★★★ t57 所有工具的 render 必须是内容数组（不许返回字符串）', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-render-'));
    try {
        const tools = registeredTools(dir);
        assert.equal(tools.length > 0, true, '★ 得先注册到工具才谈得上守卫');
        const offenders = [];
        for (const tool of tools) {
            const name = String(tool?.name ?? '(无名工具)');
            assert.equal(tool.output && typeof tool.output === 'object', true, `${name}: 必须有 output 契约`);
            assert.equal(typeof tool.output.render, 'function', `${name}: output.render 必须是函数`);
            // ★ 按**真实调用形状**喂两个参数：第一个是 args，第二个是 value。
            const args = { repo: '/tmp/repo', scope: ['src/a.js'] };
            const content = tool.output.render(args, minimalValueFor());
            if (!Array.isArray(content)) {
                offenders.push(`${name}: render 返回了 ${typeof content}（${JSON.stringify(content)?.slice(0, 60)}），不是数组`);
                continue;
            }
            assert.equal(content.length > 0, true, `${name}: 内容数组不许为空`);
            for (const [index, item] of content.entries()) {
                assert.equal(typeof item, 'object', `${name}: 第 ${index} 项必须是对象`);
                assert.equal(item.type, 'text', `${name}: 第 ${index} 项的 type 必须是 'text'`);
                assert.equal(typeof item.text, 'string', `${name}: 第 ${index} 项的 text 必须是字符串`);
                assert.equal(item.text.length > 0, true, `${name}: 第 ${index} 项的 text 不许为空`);
            }
        }
        assert.deepEqual(offenders, [], `★ render 契约被破坏（宿主会抛 content.some is not a function）：\n${offenders.join('\n')}`);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ t57 守卫确实能判出「返回字符串」这种写法（负向自检）', () => {
    // 造一个和当初 `goal_contract_claim` 一样写错的 render，确认这套断言判得出来。
    const broken = { name: 'goal_contract_claim', output: { render: (value) => `已对账：${value}` } };
    const content = broken.output.render({ repo: 'r', scope: [] }, { ok: true });
    assert.equal(typeof content, 'string', '（负向样例：这里确实是字符串）');
    assert.equal(Array.isArray(content), false, '★ 字符串不是内容数组 —— 守卫要在这里判红');
});
