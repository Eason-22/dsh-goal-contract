import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { apply } from '../src/index.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/apply.test.mjs' });

/**
 * `apply()` 这一层的接线用例（2026-12-12 性能清亮 · T2）。
 *
 * ★ 为什么要有这个文件：
 *   任务单的验收里写着「`test/apply.test.mjs` 仍绿」—— 但**这个文件在仓库里从来不存在**
 *   （主检出与本工作树都没有）。所以这里补上一个**真能跑**的版本：
 *   把「apply 之后插件还能不能正常起来」和「可见水位闸接在生产路径上」钉住，
 *   免得以后有人改接线时把闸改成「状态发不出去」而没人发现。
 *
 * ★ 口径（与 test/publisher-gate.test.mjs 一致）：
 *   可见水位 = 该会话最近一条**可见**账本条目的 at；
 *   水位没变 ⇒ 不构建；水位取不到 / 抛错 ⇒ 照旧构建（fail-open）。
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, '..', 'src', 'index.js');

/**
 * 假宿主（照 turn-end-tip.test.mjs 里那条**已验证**的配方抄的，别自己另发明）。
 *
 * @returns {{ctx: object, handlers: Map<string, Function>, registered: object[]}}
 */
const makeCtx = () => {
    const handlers = new Map();
    const registered = [];
    const ctx = {
        logger: {
            info() {},
            warn() {},
            debug() {},
            error() {},
        },
        provide: () => {},
        inject: (_deps, cb) => cb({
            tools: { register: (d) => { registered.push(d); return () => {}; }, guard: () => () => {} },
            effect: () => {},
        }),
        reflect: { get: () => undefined },
        on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    return { ctx, handlers, registered };
};

test('★ apply() 之后插件照旧起来（这次改动没打断接线）', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-apply-gate-'));
    try {
        const { ctx, registered } = makeCtx();
        apply(ctx, { stateDir: dir });
        const names = registered.map((d) => d?.name).filter((n) => typeof n === 'string');
        assert.ok(names.includes('goal_lifecycle'), `★ 拿到 goal_lifecycle 工具（实际：${names.join(',')}）`);
        assert.ok(names.length > 0, '★ 插件注册了工具（没被这次改动打成哑巴）');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★ 源码级：publishGoalContractState 走的是「可见水位闸 + 发布器」这条', () => {
    const src = fs.readFileSync(SRC, 'utf8');
    const publishAt = src.indexOf('publishGoalContractState = (sessionId) => {');
    assert.ok(publishAt > 0, '★ 找到发布器接线点');
    const block = src.slice(publishAt, publishAt + 3000);
    assert.match(block, /goalContractGatedPublisher\s*=\s*createGatedGoalContractPublisher\(/u,
        '★★ 发布器外面套着可见水位闸');
    assert.match(block, /return goalContractGatedPublisher\(sessionId\)/u,
        '★★ 发布走的是闸包住的那个函数');
    // ★ 闸必须在**构建之前**判：闸自己那一层里，判在前、构建在后。
    const gateAt = src.indexOf('export function createGatedGoalContractPublisher(');
    assert.ok(gateAt > 0, '★ 找到闸的实现');
    const gateBlock = src.slice(gateAt, gateAt + 2000);
    const skipAt = gateBlock.indexOf("reason: 'unchanged'");
    const buildAt = gateBlock.indexOf('await publish(sessionId)');
    assert.ok(skipAt > 0 && buildAt > 0, '★ 闸里既有「跳过」也有「构建」');
    assert.ok(skipAt < buildAt, '★★ 闸必须**先判水位、后构建**（没变就不许构建）');
});

test('★ 源码级：每次 apply 都把水位清零（换账本 ⇒ 旧水位不作数 ⇒ 第一轮照旧构建）', () => {
    const src = fs.readFileSync(SRC, 'utf8');
    assert.match(src, /lastPublishedVisibleAt\.clear\(\)/u, '★ apply() 开头要清一次水位');
});
