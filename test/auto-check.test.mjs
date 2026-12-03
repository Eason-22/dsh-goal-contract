/**
 * 未完结事项 · 自动核对（用户 2026-12-03 拍板的修法）。
 *
 * 病灶：活干完了却没记一笔 → 系统当成「还没做完」→ 空转一轮轮空跑。
 * 修法：**有证据就自动核对，过了算完成；判不了归「待核对」，不算"还有活"**。
 *
 * ★ 这个文件守的是三条硬口径（缺一条都会退化成原来的病）：
 *   ① 过 = **全部**证据都过（不许"部分通过就勾"）；
 *   ② 判不了（无证据 / 无执行器 / 环境失败 / 超时 / 抛错）**既不假装完成、也不当成还有活**；
 *   ③ 执行器出任何事都不许抛穿（抛出去 = 一轮任务直接崩）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    AUTO_CHECK_REASONS,
    collectOpenMilestones,
    isAutoCheckable,
    runAutoCheck,
    formatAutoCheckNotice,
} from '../src/auto-check.js';

/** 造一条里程碑（默认未完成 + 带一条命令证据）。 */
function ms(title, { done = false, evidence = [{ kind: 'command', command: 'node --test x.mjs' }] } = {}) {
    return { id: title, title, done, evidence };
}

test('① collectOpenMilestones：只收没完成的，并带上证据', () => {
    const contract = {
        acceptance: [
            { title: 'A', milestones: [ms('a1'), ms('a2', { done: true })] },
            { title: 'B', milestones: [ms('b1')] },
        ],
    };
    const open = collectOpenMilestones(contract);
    assert.deepEqual(open.map((m) => m.title), ['a1', 'b1']);
    assert.equal(open[0].index, 1, '验收序号从 1 起');
    assert.equal(open[1].index, 2);
});

test('② 全部证据通过 → 进「已自动完成」，不进待核对', async () => {
    const result = await runAutoCheck({
        milestones: [ms('全过')],
        runCommand: async () => ({ exitCode: 0 }),
    });
    assert.deepEqual(result.passed.map((m) => m.title), ['全过']);
    assert.equal(result.pending.length, 0);
});

test('★★ ③ 一条证据失败 → 整条不算过（不许"部分通过就勾"）', async () => {
    const twoEvidence = ms('两条证据', {
        evidence: [
            { kind: 'command', command: 'echo ok' },
            { kind: 'command', command: 'echo bad' },
        ],
    });
    const result = await runAutoCheck({
        milestones: [twoEvidence],
        // 第一条过、第二条失败
        runCommand: async (cmd) => ({ exitCode: cmd.includes('bad') ? 1 : 0 }),
    });
    assert.equal(result.passed.length, 0, '有任意一条没过，就不许进「已完成」');
    assert.equal(result.pending.length, 1);
    assert.equal(result.pending[0].reason, AUTO_CHECK_REASONS.failed);
    assert.equal(result.pending[0].exitCode, 1, '失败要把真实退出码带出来');
});

test('★★ ④ 环境失败 / 超时 → 归「待核对」，既不算过也不算失败', async () => {
    const env = await runAutoCheck({
        milestones: [ms('环境失败')],
        runCommand: async () => ({ exitCode: 1, envFailed: true }),
    });
    assert.equal(env.passed.length, 0);
    assert.equal(env.pending[0].reason, AUTO_CHECK_REASONS.envFailed);

    const timeout = await runAutoCheck({
        milestones: [ms('超时')],
        runCommand: async () => ({ exitCode: 1, timedOut: true }),
    });
    assert.equal(timeout.pending[0].reason, AUTO_CHECK_REASONS.timedOut);
});

test('★ ⑤ 没写证据 → 待核对（no-evidence），不当成"还有活"也不假装完成', async () => {
    const result = await runAutoCheck({
        milestones: [ms('没证据', { evidence: [] })],
        runCommand: async () => ({ exitCode: 0 }),
    });
    assert.equal(result.passed.length, 0);
    assert.equal(result.pending[0].reason, AUTO_CHECK_REASONS.noEvidence);
});

test('★ ⑥ 没有执行器 → 全部待核对（no-runner），不抛错', async () => {
    const result = await runAutoCheck({ milestones: [ms('x')], runCommand: null });
    assert.equal(result.passed.length, 0);
    assert.equal(result.pending[0].reason, AUTO_CHECK_REASONS.noRunner);
});

test('★★ ⑦ 执行器抛错 → 归待核对（runner-error），绝不抛穿', async () => {
    const result = await runAutoCheck({
        milestones: [ms('炸了')],
        runCommand: async () => { throw new Error('执行器内部炸了'); },
    });
    assert.equal(result.passed.length, 0);
    assert.equal(result.pending[0].reason, AUTO_CHECK_REASONS.error);
    assert.match(result.pending[0].detail, /执行器内部炸了/);
});

test('★ ⑧ isAutoCheckable：只有 file 路径、没有命令的证据也算"有证据"', () => {
    assert.equal(isAutoCheckable({ evidence: [{ kind: 'file', path: 'docs/a.md' }] }), true);
    assert.equal(isAutoCheckable({ evidence: [{ kind: 'command', command: '  ' }] }), false);
    assert.equal(isAutoCheckable({ evidence: [] }), false);
});

test('★ ⑨ formatAutoCheckNotice：空结果不刷屏；有结果时两类都点名', () => {
    assert.equal(formatAutoCheckNotice({ passed: [], pending: [] }), '');
    const text = formatAutoCheckNotice({
        passed: [{ title: '过了的那条' }],
        pending: [{ title: '判不了的那条', reason: AUTO_CHECK_REASONS.noEvidence }],
    });
    assert.match(text, /过了的那条/);
    assert.match(text, /判不了的那条/);
    assert.match(text, /没写证据命令/);
    assert.match(text, /待核对/, '必须明确说这不是"还有活"');
});

// ── 并进判定清单（第二处改动：待核对不算"还有活"） ──────────────────────────
import { applyAutoCheckToMilestones } from '../src/auto-check.js';
import { structuralIdleVerdict } from '../src/idle-guard.js';

test('★★ ⑩ 自动核对通过的 → 判定清单里算「已完成」', () => {
    const merged = applyAutoCheckToMilestones(
        [{ title: '过了的', done: false, needsHuman: false }],
        { passed: [{ title: '过了的' }], pending: [] },
    );
    assert.equal(merged[0].done, true);
    assert.equal(merged[0].autoCheck, 'passed');
});

test('★★ ⑪ 判不了的 → 算「待核对」（needsHuman），不算「还有活可做」', () => {
    const merged = applyAutoCheckToMilestones(
        [{ title: '判不了的', done: false, needsHuman: false }],
        { passed: [], pending: [{ title: '判不了的', reason: 'no-evidence' }] },
    );
    assert.equal(merged[0].done, false, '待核对**不许**被当成完成');
    assert.equal(merged[0].needsHuman, true, '待核对必须标成"等人/等确认"，否则空转判定会把它当活');
    assert.equal(merged[0].autoCheck, 'no-evidence');
});

test('★ ⑫ 已经勾过的不会被自动核对改回未完成', () => {
    const merged = applyAutoCheckToMilestones(
        [{ title: '早就勾了', done: true }],
        { passed: [], pending: [{ title: '早就勾了', reason: 'failed' }] },
    );
    assert.equal(merged[0].done, true);
});

test('★★★ ⑬ 回归：用户说的那个 bug —— 「做完了但没记录」不许再被当成"还有活"', () => {
    // 造两条：一条自动核对通过（代码做完、没人勾），一条判不了。
    const merged = applyAutoCheckToMilestones(
        [
            { title: '代码做完了但没勾', done: false, needsHuman: false },
            { title: '证据不足', done: false, needsHuman: false },
        ],
        {
            passed: [{ title: '代码做完了但没勾' }],
            pending: [{ title: '证据不足', reason: 'no-evidence' }],
        },
    );
    const verdict = structuralIdleVerdict({ milestones: merged, lastAssistantText: '这两条要你拍板，怎么定？' });
    assert.equal(verdict.idle, true,
        '两条都拿不出"我还能自己干"的理由 → 必须判成可以停，而不是继续空转：' + verdict.why);
});

test('★ ⑭ 反证：真有活没干时，仍然不许判停', () => {
    const merged = applyAutoCheckToMilestones(
        [
            { title: '还真没干', done: false, needsHuman: false },
            { title: '代码做完了但没勾', done: false, needsHuman: false },
        ],
        { passed: [{ title: '代码做完了但没勾' }], pending: [] },
    );
    const verdict = structuralIdleVerdict({ milestones: merged, lastAssistantText: '接下来我去做那条。' });
    assert.equal(verdict.idle, false, '还有真没干的活，不许判停');
});

// ── 真机数据形态（2026-12-03 踩到的坑）──────────────────────────────────────
import { normalizeEvidence } from '../src/auto-check.js';

test('★★ ⑮ 账本里 evidence 是**字符串**时也必须认（真机就是这样存的）', () => {
    assert.deepEqual(normalizeEvidence('node --test test/'), [{ kind: 'command', command: 'node --test test/' }]);
    assert.deepEqual(normalizeEvidence('   node --test test/  '), [{ kind: 'command', command: 'node --test test/' }]);
    assert.deepEqual(normalizeEvidence(''), [], '空串 = 没证据');
    assert.deepEqual(normalizeEvidence('   '), [], '纯空白 = 没证据');
    assert.deepEqual(normalizeEvidence(null), [], 'null = 没证据');
    const arr = [{ kind: 'command', command: 'x' }];
    assert.deepEqual(normalizeEvidence(arr), arr, '数组形态原样返回（老形状不回归）');
});

test('★★★ ⑯ 回归（真机 bug）：字符串证据的里程碑，证据通过时必须真的被勾成完成', async () => {
    // 真机现象：15 条未完成全进「待核对」、通过 0 —— 因为字符串证据被当成「没证据」。
    const contract = {
        acceptance: [{
            title: '验收条',
            milestones: [{ id: 'm1', title: '代码做完但没勾', evidence: 'node --test test/' }],
        }],
    };
    const open = collectOpenMilestones(contract);
    assert.equal(open[0].evidence.length, 1, '字符串证据必须被归一化成 1 条，否则自动勾永远不触发');

    const result = await runAutoCheck({
        milestones: open,
        runCommand: async () => ({ exitCode: 0 }),
    });
    assert.deepEqual(result.passed.map((m) => m.title), ['代码做完但没勾'],
        '证据通过 → 必须进「已自动完成」（这正是用户说的那个 bug 的修法）');
});
