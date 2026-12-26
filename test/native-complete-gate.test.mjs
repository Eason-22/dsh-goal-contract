// task-37：原生 `update_goal` 的「宣布完成」必须被闸拒掉 ——
// ★ 完成与否由**用户**判断，模型不能自己宣布收尾。
//
// ★★ 2026-11-15 复核打回后的修正（第一版只认 `status`，是**错的键**）：
//   宿主原生 `update_goal` 的真实参数形状是
//   `{ goal_id, revision, action, objective?, max_goal_rounds?, blocked_reason? }`，
//   `action ∈ edit | pause | resume | complete | blocked` —— **宿主没有 `status` 这个参数**。
//   模型真要「宣布完成」时发的是 `action:'complete'`；第一版只拦 `status` ⇒ 真路径反而放行。
//   现在两个键都认（`action` 是真键，`status` 是历史键名，一并挡住）。
//
// ★ 本文件用 `import * as rules`（命名空间导入）：这样在 HEAD 版本上跑时
//   报的是**断言失败**（`nativeGoalSetsComplete is not a function`），
//   而不是「模块链接失败」——后者看起来像「文件没找到」，那是假红。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as rules from '../src/rules.js';
import { apply } from '../src/index.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/native-complete-gate.test.mjs' });

const SESSION_ID = 'session-native-complete-0001';

/** 假 llm（插件启动时只会拿它当流用）。 */
function fakeLlm() {
    return {
        stream: async function* stream() {
            yield { type: 'text-delta', text: '{}' };
        },
    };
}

/**
 * 起一个真插件（跟 test/goal-change-gate.test.mjs 的 routeBoot 同一套壳）。
 * @param {{withContract?: boolean}} options 是否给这个会话写一条目标契约。
 */
async function bootPlugin({ withContract = true } = {}) {
    const dir = fs.mkdtempSync(join(tmpdir(), 'dsh-native-complete-'));
    const handlers = new Map();
    const registered = [];
    const ctx = {
        logger: { info() {}, warn() {}, debug() {}, error() {} },
        provide: () => {},
        reflect: { get: (name) => (name === 'llm' ? fakeLlm() : undefined) },
        inject: (_deps, cb) => cb({
            tools: {
                register: (definition) => { registered.push(definition); return () => {}; },
                guard: () => () => undefined,
            },
            effect: () => {},
        }),
        on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    const service = await apply(ctx, { stateDir: dir });
    if (withContract) {
        await service.ledger.append({
            goalId: SESSION_ID,
            revision: 1,
            at: Date.now(),
            kind: 'declare',
            to: { objective: '原始目标', allow: [], deny: [], acceptance: ['跑通测试'] },
        });
    }
    assert.ok(
        registered.some((one) => one.name === 'goal_lifecycle'),
        '★ goal 必须真的注册上（否则模型没有出口，闸会锁死）',
    );
    return {
        dir,
        handlers,
        cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
    };
}

/** 走一次 tools/pre-execute；没被拦时返回 undefined，被拦时返回 { kind:'deny', reason }。 */
async function callTool(handlers, name, args) {
    return handlers.get('tools/pre-execute')(
        { name, args, agent: { session: { id: SESSION_ID } } },
        async () => undefined,
    );
}

test('① nativeGoalSetsComplete：action / status 两套键都认，只有归一化后等于 complete 才算「宣布完成」', () => {
    assert.equal(typeof rules.nativeGoalSetsComplete, 'function', '★ 必须真的导出 nativeGoalSetsComplete');
    const cases = [
        // ★ 真键：宿主 `action`（edit|pause|resume|complete|blocked）。
        [{ action: 'complete' }, true],
        [{ action: 'COMPLETE' }, true],
        [{ action: ' complete ' }, true],
        [{ action: 'edit' }, false],
        [{ action: 'pause' }, false],
        [{ action: 'resume' }, false],
        [{ action: 'blocked' }, false],
        // 历史键名（宿主并不认，但一并挡住）。
        [{ status: 'complete' }, true],
        [{ status: 'COMPLETE' }, true],
        [{ status: ' paused ' }, false],
        [{ status: 'active' }, false],
        // 两个键任意一个命中即算「宣布完成」。
        [{ action: 'complete', status: 'paused' }, true],
        [{ status: 'paused', action: 'complete' }, true],
        // 值不是字符串 → 不认。
        [{ action: ['complete'] }, false],
        [{ action: { value: 'complete' } }, false],
        [{ action: null }, false],
        [{}, false],
        [null, false],
        ['complete', false],
    ];
    for (const [args, expected] of cases) {
        const label = args === null ? 'null' : (typeof args === 'string' ? `'${args}'` : JSON.stringify(args));
        assert.equal(
            rules.nativeGoalSetsComplete(args),
            expected,
            `★ nativeGoalSetsComplete(${label}) 应为 ${expected}`,
        );
    }
    // ★ 只认「完成」这一种：暂停 / 继续 / 阻塞都不许被顺手拦掉（否则用户没法暂停）。
    assert.equal(rules.nativeGoalSetsComplete({ action: 'pause' }), false, '★ pause 必须放行');
    assert.equal(rules.nativeGoalSetsComplete({ action: 'resume' }), false, '★ resume 必须放行');
    assert.equal(rules.nativeGoalSetsComplete({ action: 'blocked' }), false, '★ blocked 必须放行');
    // ★ 与「改目标」那条判定**不是一回事**（内容 vs 状态）。
    assert.equal(rules.nativeGoalRewritesObjective({ action: 'complete' }), false, '★ 改状态不算改目标');
    assert.equal(rules.nativeGoalRewritesObjective({ status: 'complete' }), false, '★ 改状态不算改目标');
    assert.equal(rules.nativeGoalRewritesObjective({ objective: 'x' }), true, '★ 改内容才算改目标');
});

test('② 闸（本单靶心）：原生 update_goal(action=complete) 必须被拒 —— 完成由用户判断', async () => {
    const ctx = await bootPlugin();
    try {
        // ★ 用 `arguments` 键（宿主那边的原生工具就是这个形状），不带 args。
        const denied = await ctx.handlers.get('tools/pre-execute')(
            {
                name: 'update_goal',
                arguments: { goal_id: 'g-1', revision: 2, action: 'complete' },
                agent: { session: { id: SESSION_ID } },
            },
            async () => undefined,
        );
        assert.ok(denied, '★ update_goal(action=complete) 必须被拒（不能静默放行）');
        assert.equal(denied.kind, 'deny', '★ 必须是 deny');
        assert.match(denied.reason, /用户/, '★ 文案要说清「完成由用户判断」');
        assert.match(
            denied.reason,
            /milestone\(action="add"\)/,
            '★ 文案要教「还有活没干完 → 先 goal_contract(action="add")」',
        );
        // ★ 另一条参数形状（args 键）也要一样被拒。
        const denied2 = await callTool(ctx.handlers, 'update_goal', {
            goal_id: 'g-1', revision: 2, action: 'complete',
        });
        assert.equal(denied2?.kind, 'deny', '★ args 键同样要拒');
    } finally {
        ctx.cleanup();
    }
});

test('③ 历史键名 status=complete 也照样被拒（宿主若补上这个键也顺手挡住）', async () => {
    const ctx = await bootPlugin();
    try {
        const denied = await callTool(ctx.handlers, 'update_goal', {
            goal_id: 'g-1', revision: 2, status: 'complete',
        });
        assert.equal(denied?.kind, 'deny', '★ status=complete 必须被拒');
        assert.match(denied.reason, /用户/, '★ 文案要说清「完成由用户判断」');
    } finally {
        ctx.cleanup();
    }
});

test('④ 对照：action=pause / resume / blocked 照旧放行（用户要能暂停）', async () => {
    const ctx = await bootPlugin();
    try {
        for (const action of ['pause', 'resume', 'blocked']) {
            assert.equal(
                await callTool(ctx.handlers, 'update_goal', { goal_id: 'g-1', revision: 2, action }),
                undefined,
                `★ ${action} 不该被拦`,
            );
        }
    } finally {
        ctx.cleanup();
    }
});

test('⑤ 对照：status=paused / active 照旧放行（用户要能暂停）', async () => {
    const ctx = await bootPlugin();
    try {
        assert.equal(
            await callTool(ctx.handlers, 'update_goal', { goal_id: 'g-1', revision: 2, status: 'paused' }),
            undefined,
            '★ paused 不该被拦',
        );
        assert.equal(
            await callTool(ctx.handlers, 'update_goal', { goal_id: 'g-1', revision: 2, status: 'active' }),
            undefined,
            '★ active 不该被拦',
        );
    } finally {
        ctx.cleanup();
    }
});

test('⑥ action=edit + objective：走**既有**那条「改目标」拒绝，不是这条「宣布完成」', async () => {
    const ctx = await bootPlugin();
    try {
        const denied = await callTool(ctx.handlers, 'update_goal', {
            goal_id: 'g-1', revision: 2, action: 'edit', objective: '偷偷改目标',
        });
        assert.equal(denied?.kind, 'deny', '★ 带 objective 依然被拒');
        assert.match(denied.reason, /goal_lifecycle（action:"amend"/, '★ 应该指向 goal_lifecycle(action:"amend")（v5：改目标走它）');
        assert.doesNotMatch(
            denied.reason,
            /目标是否完成由用户判断/,
            '★ 改目标与宣布完成是两条闸，文案不许混',
        );
    } finally {
        ctx.cleanup();
    }
});

test('⑦ 拒绝文案：说清谁说了算 + 现在该做什么 + 后果，且不含威胁句式', () => {
    const text = rules.nativeGoalCompleteDenyText(true);
    assert.ok(text.length > 0, '★ 文案不许是空串');
    // ① 谁说了算。
    assert.match(text, /用户/, '★ 要说清「完成由用户判断」');
    // ② 现在该做什么（三种情形）。
    assert.match(text, /milestone\(action="add"\)/, '★ 要给出「还有活没干完」的出口');
    assert.match(text, /note/, "★ 要提醒「还没做的几件事」先落进目标或 note（v5：未完结事项）");
    assert.match(text, /还有没有什么要补充的？/, '★ 要教「直接问用户」');
    assert.match(text, /goal_lifecycle（action:"complete"）/, "★ 要给出「用户已点头」的出口（v5：goal_lifecycle(action:\"complete\")）");
    assert.match(text, /update_goal/, '★ 要点名「不要用原生 update_goal」');
    // ③ 后果。
    assert.match(text, /横幅/, '★ 要说清标成完成之后会发生什么');
    assert.match(text, /自动续跑/, '★ 要说清自动续跑会停');
    // ④ 不许用威胁句式（闸一拆，规矩就没人读了 —— 文案要教，不是吓）。
    assert.doesNotMatch(text, /否则拒绝|不建就|会被拦/, '★ 不许出现威胁句式');
    // ★ 长度上限（码点，不是 UTF-16 长度）。
    const codePoints = Array.from(text).length;
    assert.ok(codePoints <= 400, `★ 文案 ${codePoints} 码点，超过 400 上限`);
});

test('⑧ 死锁护栏：goal_route 自己永不被拦（模型必须有出口）', async () => {
    const ctx = await bootPlugin();
    try {
        const result = await callTool(ctx.handlers, 'goal_milestone', {
            action: 'add',
            appendText: '还没做完的事',
        });
        assert.equal(result, undefined, '★ milestone 是唯一出口，绝不能被这次改动拦掉');
    } finally {
        ctx.cleanup();
    }
});
