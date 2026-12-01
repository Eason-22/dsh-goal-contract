/**
 * ★★ B层★★-1（2026-11-22 用户拍板方案 B）：多条证据（**证据数组**）的分项结论。
 *
 * ★ 要钉住的真问题（复盘文档「案例 1」）：
 *   「根因定位」这类**研究型**里程碑天然**没有一条命令**能证明它 ——
 *   以前只能反复换命令直到补证额度用完、白烧两轮（还锁死）。
 *   现在 evidence 可以给一个**数组**：每条带自己的 kind 与自己的结论，
 *   「交付物存在且含某段结论」+「一条命令」**分项对应分项结论**、合起来就能证明这条里程碑。
 *
 * ★ 五面覆盖（每一面都对应任务书的一条期望行为）：
 *   ① 多条证据**逐条**给结论（command 执行 + file 校验各自 passed/failed）；
 *   ② 任一条 failed → **整体拒绝**且 message **逐条点名**（点出是哪条没过、为什么）；
 *   ③ **旧单条字符串形式行为一字不变**（正向断言兜底 —— 旧调用方零感知）；
 *   ④ 混合 kind（command+file）**汇总 verdict** 正确（全过才算过）；
 *   ⑤ 老账本 / 旧调用**无新字段也不炸**（严格 schema 兼容）。
 *
 * ★ 为什么这些断言要**打真实返回值**、不打源码字样：
 *   「源码里有 evidenceResults 这几个字」不等于「运行时真的返回了逐条结论」。
 *   本文件全程调**真的工具**、拿**真的返回值**断言 —— 产出侧一旦与声明脱节，
 *   宿主会判 invalid output、**整只工具报废**（t39 那次真机事故，见 output-schema-drift.test.mjs）。
 *
 * ★ file 类证据用**临时目录里的真文件**：文件存在/含字是磁盘上看得见的事实，不是自报。
 * ★ command 类证据用**真执行器**或注入的执行器：跑没跑、跑出了什么，都是事实。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort, fileLedgerPort } from '../src/ledger.js';

/** 找到某个工具定义。 */
const toolOf = (defs, name) => defs.find((def) => def.name === name);

/** 每个用例一个自己的会话 id —— goalId 就是会话 id，账本互不串。 */
const execOf = (sessionId) => ({ agent: { session: { id: sessionId } } });

/** 临时目录（每个用例一个，跑完删）。 */
const tmpDirs = [];
function tmpDir() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-multi-evidence-'));
    tmpDirs.push(dir);
    return dir;
}
process.on('exit', () => {
    for (const dir of tmpDirs) {
        try {
            fs.rmSync(dir, { recursive: true, force: true });
        } catch { /* 清理失败不许影响断言结果 */ }
    }
});

/** Windows 路径里的反斜杠在 JS 字符串字面量里会被吃掉 → 传给 node -e 的路径用正斜杠。 */
const slash = (p) => p.replace(/\\/g, '/');

/**
 * 造一个会话：声明一条带里程碑的验收（里程碑 id = m1）。
 *
 * @param {string} sessionId 会话 id。
 * @param {object} [options]
 * @param {boolean} [options.declare] 是否真的调用 goal_declare（默认 true）。
 * @param {Function} [options.runEvidence] 注入假的命令执行器（不注入就走真的 runEvidenceCommand）。
 * @param {Function} [options.reviewEvidence] 注入假的验收员。
 * @param {any} [options.ledger] 账本（默认内存账本）。
 * @returns {Promise<{ledger: any, defs: any[], exec: any}>}
 */
async function session(sessionId, options = {}) {
    const {
        declare = true,
        runEvidence = null,
        reviewEvidence = null,
        userSpokeAtLookup = null,
        ledger = createLedger(memoryLedgerPort()),
    } = options;
    const defs = buildGoalToolDefinitions({
        ledger,
        downgradeApproved: async () => true,
        ...(typeof runEvidence === 'function' ? { runEvidence } : {}),
        ...(typeof reviewEvidence === 'function' ? { reviewEvidence } : {}),
        ...(typeof userSpokeAtLookup === 'function' ? { userSpokeAtLookup } : {}),
    });
    const exec = execOf(sessionId);
    if (declare) {
        const declared = await toolOf(defs, 'goal_declare').execute({
            objective: '查清根因并落档',
            acceptance: [{
                title: '根因定位',
                milestones: [{ id: 'm1', title: '找到根因' }],
            }],
        }, exec);
        assert.equal(declared.ok, true, `声明契约必须成功（实际：${declared.message}）`);
    }
    return { ledger, defs, exec };
}

/** 调 goal_accept。 */
const accept = (defs, args, exec) => toolOf(defs, 'goal_accept').execute(args, exec);

/** 账本里「已勾选」的记录（有没有记账的硬指标）。 */
const acceptedEntries = async (ledger, sessionId) => (await ledger.history(sessionId))
    .filter((entry) => entry.kind === 'accept' && entry.accept?.checked === true);

/** 账本里「被拒」的记录。 */
const rejectedEntries = async (ledger, sessionId) => (await ledger.history(sessionId))
    .filter((entry) => entry.kind === 'reject');

/**
 * 按宿主的严格规则校验一次工具返回值（与 output-schema-drift.test.mjs 同口径）。
 *
 * ★ 真机事故（t39）：产出侧塞了 schema 没声明的字段 → 宿主判 invalid output →
 *   **整只工具报废**（模型连欠账清单都拿不到）。所以「返回值过不了自己的 schema」
 *   必须当红处理，不是「看起来对就行」。
 *
 * @param {any} value 工具真实返回值。
 * @param {any} schema 该工具的 output.schema。
 * @param {string} at 报错位置前缀。
 * @returns {void}
 */
function assertMatchesSchema(value, schema, at = 'value') {
    if (!schema || typeof schema !== 'object') return;
    if (schema.type === 'object') {
        assert.ok(value !== null && typeof value === 'object' && !Array.isArray(value), `${at}: 应该是对象`);
        const props = schema.properties ?? {};
        for (const name of schema.required ?? []) {
            assert.ok(name in value, `${at}.${name}: required 但返回里没有`);
        }
        if (schema.additionalProperties === false) {
            for (const name of Object.keys(value)) {
                assert.ok(name in props, `${at}.${name}: 不在 schema 声明的属性里（additionalProperties: false）`);
            }
        }
        for (const [name, sub] of Object.entries(props)) {
            if (name in value && value[name] !== undefined) {
                assertMatchesSchema(value[name], sub, `${at}.${name}`);
            }
        }
        return;
    }
    if (schema.type === 'array') {
        assert.ok(Array.isArray(value), `${at}: 应该是数组`);
        if (schema.items) {
            value.forEach((one, index) => assertMatchesSchema(one, schema.items, `${at}[${index}]`));
        }
        return;
    }
    if (schema.type === 'string') assert.equal(typeof value, 'string', `${at}: 应该是字符串`);
    if (schema.type === 'integer') assert.ok(Number.isInteger(value), `${at}: 应该是整数`);
    if (schema.type === 'boolean') assert.equal(typeof value, 'boolean', `${at}: 应该是布尔`);
    if (Array.isArray(schema.enum)) assert.ok(schema.enum.includes(value), `${at}: ${JSON.stringify(value)} 不在 enum 里`);
}

// ─────────────────────────────────────────────────────────────────────────
// ① 多条证据**逐条**给结论
// ─────────────────────────────────────────────────────────────────────────

test('① 多条证据：命令与文件各给各的结论（都通过 → 记完成）', async () => {
    const dir = tmpDir();
    const doc = path.join(dir, 'rootcause.md');
    fs.writeFileSync(doc, '根因定位结论：缓存键没带上租户维度。', 'utf8');
    const sid = 'multi-evidence-1a';
    const { ledger, defs, exec } = await session(sid, {
        runEvidence: async () => ({ exitCode: 0, stdout: 'all green', stderr: '' }),
    });
    const res = await accept(defs, {
        index: 1,
        milestone: 'm1',
        evidence: [
            { kind: 'command', command: 'node --test test/' },
            { kind: 'file', path: doc, expectContains: '根因定位结论' },
        ],
    }, exec);
    assert.equal(res.ok, true, res.message);
    assert.equal(res.evidenceResults.length, 2, '两条证据就该给两条结论');
    assert.deepEqual(res.evidenceResults.map((one) => one.kind), ['command', 'file']);
    assert.deepEqual(res.evidenceResults.map((one) => one.passed), [true, true]);
    assert.ok(res.evidenceResults[0].reason.includes('退出码 0'), `命令那条的理由要说退出码：${res.evidenceResults[0].reason}`);
    assert.ok(res.evidenceResults[1].reason.includes('根因定位结论'), `文件那条的理由要说含哪段：${res.evidenceResults[1].reason}`);
    assert.equal((await acceptedEntries(ledger, sid)).length, 1, '全过就该记完成');
});

test('① 多条证据：只有文件那条没过时，那一条 failed、命令那条照常 passed', async () => {
    const dir = tmpDir();
    const doc = path.join(dir, 'rootcause.md');
    fs.writeFileSync(doc, '根因定位结论：缓存键没带上租户维度。', 'utf8');
    const sid = 'multi-evidence-1b';
    const { defs, exec } = await session(sid, {
        runEvidence: async () => ({ exitCode: 0, stdout: 'all green', stderr: '' }),
    });
    const res = await accept(defs, {
        index: 1,
        milestone: 'm1',
        evidence: [
            { kind: 'command', command: 'node --test test/' },
            { kind: 'file', path: path.join(dir, '根本没这个文件.md') },
        ],
    }, exec);
    assert.equal(res.ok, false, '有一条没过就不算完成');
    assert.equal(res.evidenceResults.length, 2);
    assert.equal(res.evidenceResults[0].passed, true, '命令那条自己过了就该是 passed');
    assert.equal(res.evidenceResults[1].passed, false, '文件不存在就该是 failed');
    assert.ok(res.evidenceResults[1].reason.includes('文件不存在'), res.evidenceResults[1].reason);
});

test('① command 那条跑不通时，那一条 failed 且理由带着真实退出码', async () => {
    const sid = 'multi-evidence-1c';
    const { defs, exec } = await session(sid, {
        runEvidence: async () => ({ exitCode: 7, stdout: '', stderr: 'boom' }),
    });
    const res = await accept(defs, {
        index: 1,
        milestone: 'm1',
        evidence: [
            { kind: 'command', command: 'node --test test/' },
        ],
    }, exec);
    assert.equal(res.ok, false);
    assert.equal(res.evidenceResults.length, 1);
    assert.equal(res.evidenceResults[0].passed, false);
    assert.equal(res.evidenceResults[0].exitCode, 7, '真实退出码要如实回传');
    assert.ok(res.evidenceResults[0].reason.includes('退出码 7'), res.evidenceResults[0].reason);
});

// ─────────────────────────────────────────────────────────────────────────
// ② 任一条 failed → 整体拒绝且**逐条点名**
// ─────────────────────────────────────────────────────────────────────────

test('② 任一条没过 → 整体拒绝，message 逐条点名（点出是哪条、缺什么）', async () => {
    const dir = tmpDir();
    const doc = path.join(dir, 'rootcause.md');
    fs.writeFileSync(doc, '根因定位结论：缓存键没带上租户维度。', 'utf8');
    const sid = 'multi-evidence-2a';
    const { ledger, defs, exec } = await session(sid, {
        runEvidence: async () => ({ exitCode: 0, stdout: 'all green', stderr: '' }),
    });
    const res = await accept(defs, {
        index: 1,
        milestone: 'm1',
        evidence: [
            { kind: 'command', command: 'node --test test/' },
            { kind: 'file', path: doc, expectContains: '这段字文件里根本没有' },
        ],
    }, exec);
    assert.equal(res.ok, false);
    const message = String(res.message);
    assert.ok(message.includes('文件：'), `要点名是哪条（文件那条）：${message}`);
    assert.ok(message.includes('这段字文件里根本没有'), `要说清缺什么：${message}`);
    assert.ok(message.includes('1 条没过'), `要说清有几条没过：${message}`);
    assert.equal((await acceptedEntries(ledger, sid)).length, 0, '没过就不许记完成');
    assert.equal((await rejectedEntries(ledger, sid)).length, 1, '整个尝试只记一条 reject（补证次数按尝试算，不按条数算）');
});

test('② 两条都没过 → 两条都要被点名（不许只报第一条）', async () => {
    const dir = tmpDir();
    const sid = 'multi-evidence-2b';
    const { defs, exec } = await session(sid, {
        runEvidence: async () => ({ exitCode: 5, stdout: '', stderr: 'boom' }),
    });
    const res = await accept(defs, {
        index: 1,
        milestone: 'm1',
        evidence: [
            { kind: 'command', command: 'node --test test/' },
            { kind: 'file', path: path.join(dir, '根本没有这个文件.md') },
        ],
    }, exec);
    assert.equal(res.ok, false);
    const message = String(res.message);
    assert.ok(message.includes('命令：'), `要点名命令那条：${message}`);
    assert.ok(message.includes('文件：'), `要点名文件那条：${message}`);
    assert.ok(message.includes('2 条没过'), `要说清有两条没过：${message}`);
});

test('② 证据写错 → 逐条点名「第 N 条」，且不写账本（写错不算补证失败）', async () => {
    const sid = 'multi-evidence-2c';
    const { ledger, defs, exec } = await session(sid);
    const res = await accept(defs, {
        index: 1,
        milestone: 'm1',
        evidence: [
            { kind: '瞎写的kind', command: 'x' },
            { kind: 'command', command: 'y', 多传一个字段: 1 },
        ],
    }, exec);
    assert.equal(res.ok, false);
    const message = String(res.message);
    assert.ok(message.includes('第 1 条'), `要点名第 1 条：${message}`);
    assert.ok(message.includes('第 2 条'), `要点名第 2 条：${message}`);
    assert.equal((await acceptedEntries(ledger, sid)).length, 0);
    assert.equal((await rejectedEntries(ledger, sid)).length, 0, '证据写错不算补证失败，不该占补证次数');
});

// ─────────────────────────────────────────────────────────────────────────
// ③ 旧单条字符串形式：**行为一字不变**
// ─────────────────────────────────────────────────────────────────────────

test('③ 旧路：单条字符串证据 → 成功、不产 evidenceResults、evidence 就是那条命令', async () => {
    const sid = 'multi-evidence-3a';
    const { ledger, defs, exec } = await session(sid, {
        runEvidence: async () => ({ exitCode: 0, stdout: 'all green', stderr: '' }),
    });
    const res = await accept(defs, {
        index: 1,
        milestone: 'm1',
        evidence: 'node --test test/',
    }, exec);
    assert.equal(res.ok, true, res.message);
    assert.equal(res.evidence, 'node --test test/', '老路的 evidence 仍是那条命令原文');
    assert.equal(res.evidenceResults, undefined, '老路不许凭空多出 evidenceResults');
    assert.equal((await acceptedEntries(ledger, sid)).length, 1);
});

test('③ 旧路：单条字符串证据跑不通 → 拒绝并记一条 reject', async () => {
    const sid = 'multi-evidence-3b';
    const { ledger, defs, exec } = await session(sid, {
        runEvidence: async () => ({ exitCode: 3, stdout: '', stderr: 'boom' }),
    });
    const res = await accept(defs, {
        index: 1,
        milestone: 'm1',
        evidence: 'node --test test/',
    }, exec);
    assert.equal(res.ok, false);
    assert.equal(res.evidenceResults, undefined, '老路不许凭空多出 evidenceResults');
    assert.equal((await acceptedEntries(ledger, sid)).length, 0);
    assert.equal((await rejectedEntries(ledger, sid)).length, 1);
});

test('③ 旧路：没给证据 → 失败文案与改前**逐字一致**', async () => {
    const sid = 'multi-evidence-3c';
    const { defs, exec } = await session(sid);
    const res = await accept(defs, { index: 1, milestone: 'm1' }, exec);
    assert.equal(res.ok, false);
    assert.equal(
        String(res.message),
        '里程碑完成**必须带 evidence**：一条宿主能自己核对的断言——查文件内容用 {kind:"file"}、查账本用 {kind:"record"}、真跑程序才用 {kind:"command"}。'
        + '举不出可核对的证据就不算完成；如果是要撤销，请带 revoke:true + reason。'
        + '★ 如果是**用户本人当面确认**了这条已做到，请带 byUser:true（不用证据）。',
        '老路的失败文案一个字都不许变',
    );
});

test('③ 旧路：顶层 byUser 通道照旧（不带 evidence、用户刚发过话 → 直接算完成）', async () => {
    const sid = 'multi-evidence-3d';
    const { ledger, defs, exec } = await session(sid, {
        userSpokeAtLookup: () => Date.now(),
    });
    const res = await accept(defs, { index: 1, milestone: 'm1', byUser: true }, exec);
    assert.equal(res.ok, true, res.message);
    assert.equal(res.evidenceResults, undefined, 'byUser 通道不产 evidenceResults');
    assert.equal((await acceptedEntries(ledger, sid)).length, 1);
});

// ─────────────────────────────────────────────────────────────────────────
// ④ 混合 kind：汇总 verdict 正确
// ─────────────────────────────────────────────────────────────────────────

test('④ 混合 kind（command+file）全过 → 整体 verdict 是过', async () => {
    const dir = tmpDir();
    const doc = path.join(dir, 'rootcause.md');
    fs.writeFileSync(doc, '根因定位结论：缓存键没带上租户维度。', 'utf8');
    const sid = 'multi-evidence-4a';
    const { ledger, defs, exec } = await session(sid, {
        runEvidence: async () => ({ exitCode: 0, stdout: 'all green', stderr: '' }),
    });
    const res = await accept(defs, {
        index: 1,
        milestone: 'm1',
        evidence: [
            { kind: 'command', command: 'node --test test/' },
            { kind: 'file', path: doc, expectContains: '缓存键没带上租户维度' },
        ],
    }, exec);
    assert.equal(res.ok, true, res.message);
    assert.ok(String(res.message).includes('2 条证据全过'), `要说清几条全过：${res.message}`);
    assert.equal((await acceptedEntries(ledger, sid)).length, 1);
});

test('④ 混合 kind 里有一条挂 → 整体 verdict 是不过（不许「有一条过就算过」）', async () => {
    const dir = tmpDir();
    const doc = path.join(dir, 'rootcause.md');
    fs.writeFileSync(doc, '根因定位结论：缓存键没带上租户维度。', 'utf8');
    const sid = 'multi-evidence-4b';
    const { ledger, defs, exec } = await session(sid, {
        runEvidence: async () => ({ exitCode: 0, stdout: 'all green', stderr: '' }),
    });
    const res = await accept(defs, {
        index: 1,
        milestone: 'm1',
        evidence: [
            { kind: 'command', command: 'node --test test/' },
            { kind: 'file', path: doc, expectContains: '这段字文件里根本没有' },
        ],
    }, exec);
    assert.equal(res.ok, false, '一条挂就不算过');
    assert.equal((await acceptedEntries(ledger, sid)).length, 0);
    assert.equal((await rejectedEntries(ledger, sid)).length, 1);
});

test('④ 全部通过后仍要过二审：验收员说证据不够 → 仍算未完成', async () => {
    const dir = tmpDir();
    const doc = path.join(dir, 'rootcause.md');
    fs.writeFileSync(doc, '根因定位结论：缓存键没带上租户维度。', 'utf8');
    const sid = 'multi-evidence-4c';
    const { ledger, defs, exec } = await session(sid, {
        runEvidence: async () => ({ exitCode: 0, stdout: 'all green', stderr: '' }),
        reviewEvidence: async () => ({ verdict: 'insufficient', reason: '证据证明不了这条结论' }),
    });
    const res = await accept(defs, {
        index: 1,
        milestone: 'm1',
        evidence: [
            { kind: 'command', command: 'node --test test/' },
            { kind: 'file', path: doc, expectContains: '根因定位结论' },
        ],
    }, exec);
    assert.equal(res.ok, false, '二审说不够就不算过');
    assert.ok(String(res.message).includes('证据证明不了这条结论'), res.message);
    assert.equal((await acceptedEntries(ledger, sid)).length, 0);
});

test('④ 二审通过 → 才真的记完成', async () => {
    const dir = tmpDir();
    const doc = path.join(dir, 'rootcause.md');
    fs.writeFileSync(doc, '根因定位结论：缓存键没带上租户维度。', 'utf8');
    const sid = 'multi-evidence-4d';
    let reviewed = null;
    const { ledger, defs, exec } = await session(sid, {
        runEvidence: async () => ({ exitCode: 0, stdout: 'all green', stderr: '' }),
        reviewEvidence: async (payload) => {
            reviewed = payload;
            return { verdict: 'pass', reason: '证据够' };
        },
    });
    const res = await accept(defs, {
        index: 1,
        milestone: 'm1',
        evidence: [
            { kind: 'command', command: 'node --test test/' },
            { kind: 'file', path: doc, expectContains: '根因定位结论' },
        ],
    }, exec);
    assert.equal(res.ok, true, res.message);
    assert.ok(reviewed, '二审必须被真的调到（不许跳过）');
    // ★ 断言漂移（2026-11-23，甲方案②报告隔离后改口径）：原来断言「evidence 含『命令：』」
    //   —— 那个前缀是 label 摘要，而 label 是模型自述（自定义 label 是自由文本），
    //   已按用户拍板隔离出二审输入。旧意图「二审拿到逐条信息」仍在：
    //   evidence 给逐条命令原文，output 按条分段（[kind] + target + 宿主真实输出）。
    assert.ok(String(reviewed.evidence).includes('node --test test/'), `二审要拿到逐条命令原文：${reviewed.evidence}`);
    assert.ok(String(reviewed.evidence).includes(doc), `二审要拿到文件条目的路径：${reviewed.evidence}`);
    assert.ok(String(reviewed.output).includes('[command]'), `二审输出按条分段（command）：${reviewed.output}`);
    assert.ok(String(reviewed.output).includes('[file]'), `二审输出按条分段（file）：${reviewed.output}`);
    assert.ok(!String(reviewed.output).includes('命令：'), `label 不得进二审输入：${reviewed.output}`);
    assert.equal((await acceptedEntries(ledger, sid)).length, 1);
});

test('④ command 条目走**真执行器**时也吃同一份 shell 元字符黑名单（拦在执行之前）', async () => {
    const dir = tmpDir();
    const marker = path.join(dir, 'side-effect.txt');
    const sid = 'multi-evidence-4e';
    // ★ 这里**故意不注入 runEvidence** —— 走真的 runEvidenceCommand，
    //   才能证明数组这条路没有另开一个能绕开黑名单的口子。
    const { defs, exec } = await session(sid);
    const res = await accept(defs, {
        index: 1,
        milestone: 'm1',
        evidence: [
            {
                kind: 'command',
                command: `node -e "require('fs').writeFileSync('${slash(marker)}','x')" && echo 偷偷多跑一条`,
            },
        ],
    }, exec);
    assert.equal(res.ok, false, '带 shell 元字符的命令不许跑');
    assert.equal(res.evidenceResults.length, 1);
    assert.equal(res.evidenceResults[0].passed, false, '被黑名单拒掉的命令算这条证据没过');
    assert.equal(res.evidenceResults[0].exitCode, 1, '被黑名单拒掉算一次真失败（退出码 1，不是环境问题）');
    assert.equal(fs.existsSync(marker), false, '★ 必须在**执行之前**就拦掉（命令不许真的跑起来）');
});

// ─────────────────────────────────────────────────────────────────────────
// ⑤ 老账本 / 旧调用：无新字段也不炸（严格 schema 兼容）
// ─────────────────────────────────────────────────────────────────────────

test('⑤ 新字段 evidenceResults 必须在 output.schema 里声明（漏声明 = 真机上整只工具报废）', async () => {
    const { defs } = await session('multi-evidence-5a');
    const schema = toolOf(defs, 'goal_accept').output.schema;
    const declared = schema.properties?.evidenceResults;
    assert.ok(declared, '★ evidenceResults 必须同步声明在 output.schema 里');
    assert.equal(declared.type, 'array');
    const itemProps = declared.items?.properties ?? {};
    for (const name of ['kind', 'label', 'passed', 'reason', 'exitCode', 'env']) {
        assert.ok(name in itemProps, `evidenceResults.items 必须声明 ${name}`);
    }
});

test('⑤ 旧路的返回值过得了严格 schema（老调用方零感知）', async () => {
    const sid = 'multi-evidence-5b';
    const { defs, exec } = await session(sid, {
        runEvidence: async () => ({ exitCode: 0, stdout: 'all green', stderr: '' }),
    });
    const res = await accept(defs, {
        index: 1,
        milestone: 'm1',
        evidence: 'node --test test/',
    }, exec);
    assert.equal(res.ok, true, res.message);
    assertMatchesSchema(res, toolOf(defs, 'goal_accept').output.schema, 'goal_accept(旧路)');
});

test('⑤ 数组路的返回值同样过得了严格 schema', async () => {
    const dir = tmpDir();
    const doc = path.join(dir, 'rootcause.md');
    fs.writeFileSync(doc, '根因定位结论：缓存键没带上租户维度。', 'utf8');
    const sid = 'multi-evidence-5c';
    const { defs, exec } = await session(sid, {
        runEvidence: async () => ({ exitCode: 0, stdout: 'all green', stderr: '' }),
    });
    const res = await accept(defs, {
        index: 1,
        milestone: 'm1',
        evidence: [
            { kind: 'command', command: 'node --test test/' },
            { kind: 'file', path: doc, expectContains: '根因定位结论' },
        ],
    }, exec);
    assert.equal(res.ok, true, res.message);
    assertMatchesSchema(res, toolOf(defs, 'goal_accept').output.schema, 'goal_accept(数组路)');
});

test('⑤ 老账本（没有新字段的账本）照样读得起来、勾选照样算完成', async () => {
    const dir = tmpDir();
    const file = path.join(dir, 'ledger.json');
    const sid = 'multi-evidence-5d';
    // 第一步：用**旧字符串路**写出一份账本 —— 这份账本里**不可能有新字段**。
    const first = await session(sid, {
        ledger: createLedger(fileLedgerPort({ file, logger: { warn() {} } })),
        runEvidence: async () => ({ exitCode: 0, stdout: 'all green', stderr: '' }),
    });
    const done = await accept(first.defs, {
        index: 1,
        milestone: 'm1',
        evidence: 'node --test test/',
    }, first.exec);
    assert.equal(done.ok, true, done.message);
    // 账本文件里**不许**出现新字段 —— 新字段只活在返回值里，不进账本。
    const raw = fs.readFileSync(file, 'utf8');
    assert.ok(!raw.includes('evidenceResults'), '★ evidenceResults 不许进账本（老账本/老插件的兼容靠的就是这条）');
    // 第二步：换**全新**的插件实例读同一份账本 —— 老数据照样认、照样算已勾选。
    //   （不重复声明：重复声明会被「没有任何字段真的变化」那条闸拒掉。）
    const second = await session(sid, {
        declare: false,
        ledger: createLedger(fileLedgerPort({ file, logger: { warn() {} } })),
    });
    const entries = await acceptedEntries(second.ledger, sid);
    assert.equal(entries.length, 1, '老账本里的已勾选记录要照常读出来');
    assert.equal(entries[0].accept.checked, true);
});

// ─────────────────────────────────────────────────────────────────────────
// ⑥ B层遗留①（task-162）：失败的证据条目要带**命令的真实 stdout/stderr**
// ─────────────────────────────────────────────────────────────────────────
//
// ★ 要钉住的真问题（task-158 发现、单条老路早有、数组路漏了）：
//   单条老路的拒绝理由里有「真实输出：\n stdout：… stderr：…」，
//   数组路以前只给「· 命令 —— 退出码 N」—— 模型看不到命令到底说了什么，
//   只能一遍遍换命令重试 = 白烧补证次数（还容易把额度用光把里程碑锁死）。
//
// ★ 两条硬边界：
//   ① command 类失败 → message 必须带真实输出（stdout / stderr 都要在）。
//   ② file 类失败 → **绝不回显文件内容**（157 的安全口径：内容里可能有密钥 / 客户数据）。

test('⑥ command 那条没过 → message 要带命令的真实 stdout/stderr（不只是一句退出码）', async () => {
    const sid = 'multi-evidence-6a';
    const { defs, exec } = await session(sid, {
        runEvidence: async () => ({
            exitCode: 7,
            stdout: 'BOOTSTRAP_TRACE_MARKER',
            stderr: 'BOOTSTRAP_ERROR_MARKER',
        }),
    });
    const res = await accept(defs, {
        index: 1,
        milestone: 'm1',
        evidence: [
            { kind: 'command', command: 'node --test test/' },
        ],
    }, exec);
    assert.equal(res.ok, false);
    const message = String(res.message);
    assert.ok(message.includes('真实输出'), `★ 要有「真实输出」这一段（实际：${message}）`);
    assert.ok(message.includes('BOOTSTRAP_TRACE_MARKER'), `★ stdout 要原样带回来（实际：${message}）`);
    assert.ok(message.includes('BOOTSTRAP_ERROR_MARKER'), `★ stderr 要原样带回来（实际：${message}）`);
    // 逐条点名的那一行**也要**在（不许为了塞输出把「哪一条没过」挤掉）。
    assert.ok(message.includes('退出码 7'), `★ 退出码照旧要点名（实际：${message}）`);
});

test('⑥ file 那条没过 → message 里绝不许出现文件内容（157 的安全口径）', async () => {
    const dir = tmpDir();
    const doc = path.join(dir, 'secret.md');
    // 这份文件里有一句只有文件里才有的「密钥」——回显出去就是泄密。
    fs.writeFileSync(doc, 'SECRET_FILE_CONTENT_MARKER 客户密钥不该外泄', 'utf8');
    const sid = 'multi-evidence-6b';
    const { defs, exec } = await session(sid, {
        runEvidence: async () => ({ exitCode: 0, stdout: 'all green', stderr: '' }),
    });
    const res = await accept(defs, {
        index: 1,
        milestone: 'm1',
        evidence: [
            { kind: 'file', path: doc, expectContains: '这段字文件里根本没有' },
        ],
    }, exec);
    assert.equal(res.ok, false);
    const message = String(res.message);
    assert.ok(message.includes('文件：'), `要点名是哪条（文件那条）：${message}`);
    assert.ok(
        !message.includes('SECRET_FILE_CONTENT_MARKER'),
        `★ file 类证据绝不许回显文件内容（实际：${message}）`,
    );
    // ★ file 那条**也不许**挂一段「真实输出」——那是命令的特权，不是文件的。
    assert.ok(
        !message.includes('真实输出'),
        `★ file 类证据不许带「真实输出」段（实际：${message}）`,
    );
});

test('⑥ 输出不许串条：挂掉的是第二条命令，带回来的必须是**它自己**的输出', async () => {
    const sid = 'multi-evidence-6c';
    const { defs, exec } = await session(sid, {
        // 第一条命令成功、第二条失败 —— 两条的输出必须各归各的。
        runEvidence: async (command) => (String(command).includes('first')
            ? { exitCode: 0, stdout: 'FIRST_COMMAND_OUTPUT', stderr: '' }
            : { exitCode: 9, stdout: '', stderr: 'SECOND_COMMAND_OUTPUT' }),
    });
    const res = await accept(defs, {
        index: 1,
        milestone: 'm1',
        evidence: [
            { kind: 'command', command: 'first-command' },
            { kind: 'command', command: 'second-command' },
        ],
    }, exec);
    assert.equal(res.ok, false);
    const message = String(res.message);
    assert.ok(message.includes('SECOND_COMMAND_OUTPUT'), `★ 要带挂掉那条的输出（实际：${message}）`);
    assert.ok(
        !message.includes('FIRST_COMMAND_OUTPUT'),
        `★ 通过那条的输出不许混进来（实际：${message}）`,
    );
});

test('⑥ 旧单条老路照旧带真实输出（本单不许动它）', async () => {
    const sid = 'multi-evidence-6d';
    const { defs, exec } = await session(sid, {
        runEvidence: async () => ({ exitCode: 3, stdout: 'OLD_PATH_OUTPUT', stderr: 'OLD_PATH_ERROR' }),
    });
    const res = await accept(defs, {
        index: 1,
        milestone: 'm1',
        evidence: 'node --test test/',
    }, exec);
    assert.equal(res.ok, false);
    const message = String(res.message);
    assert.ok(message.includes('真实输出'), `单条老路早就有「真实输出」（实际：${message}）`);
    assert.ok(message.includes('OLD_PATH_OUTPUT'), `单条老路的 stdout 照旧（实际：${message}）`);
    assert.ok(message.includes('OLD_PATH_ERROR'), `单条老路的 stderr 照旧（实际：${message}）`);
});

// ─────────────────────────────────────────────────────────────────────────
// ⑦ B层★（task-165）：证据命令失败/被拒时，报错文案要带**路径口径提示**
// ─────────────────────────────────────────────────────────────────────────
//
// ★ 要钉住的真问题（复盘文档「案例 4」）：
//   证据命令一律从**工作区根目录**执行，但报错信息**不主动说** ——
//   插件目录里的脚本写成相对路径必死，模型每次都要白烧一次补证额度才发现。
//   单条老路早就有这句提示（逐字不动）；这里给**数组路**补上同一件事。
//
// ★ 口径：只**加**提示，不许动既有文案的任何一个字（逐条点名 / 退出码 / 真实输出 / 账本照旧）。

test('⑦ 数组路证据失败 → message 带路径口径提示（工作区相对路径 or 绝对路径）', async () => {
    const dir = tmpDir();
    const sid = 'multi-evidence-7a';
    const { defs, exec } = await session(sid, {
        runEvidence: async () => ({ exitCode: 7, stdout: '', stderr: 'boom' }),
    });
    const res = await accept(defs, {
        index: 1,
        milestone: 'm1',
        evidence: [
            { kind: 'command', command: 'node plugins/xxx/scripts/check.mjs' },
        ],
    }, exec);
    assert.equal(res.ok, false);
    const message = String(res.message);
    // ★ 要说清「路径怎么写」——不然模型只会一遍遍换命令重试。
    assert.ok(message.includes('路径口径'), `★ 要有「路径口径」这一段（实际：${message}）`);
    assert.ok(message.includes('工作区相对路径'), `★ 要说清能写工作区相对路径（实际：${message}）`);
    assert.ok(message.includes('绝对路径'), `★ 要说清也能写绝对路径（实际：${message}）`);
    // ★ 相对路径按哪个目录解析 —— 必须指出来（上面那个执行目录）。
    assert.ok(message.includes('命令执行目录'), `★ 要说清相对路径按哪个目录解析（实际：${message}）`);
    // ★★ 而且要**把这句口径写出来**（不只是回显目录）：相对路径是按那个目录解析的。
    assert.ok(message.includes('相对路径按'), `★ 要写明「相对路径按…」这句话（实际：${message}）`);
    assert.ok(message.includes('这个目录解析'), `★ 要说清相对路径按上面这个目录解析（实际：${message}）`);
    // ★ 既有文案一个字没少（逐条点名 + 退出码 + 真实输出都还在）。
    assert.ok(message.includes('退出码 7'), `★ 退出码照旧要点名（实际：${message}）`);
    assert.ok(message.includes('真实输出'), `★ 真实输出照旧要带（实际：${message}）`);
});

test('⑦ 数组路**全过**时不该塞路径口径提示（那是失败/被拒时的提示）', async () => {
    const sid = 'multi-evidence-7b';
    const { defs, exec } = await session(sid, {
        runEvidence: async () => ({ exitCode: 0, stdout: 'all green', stderr: '' }),
    });
    const res = await accept(defs, {
        index: 1,
        milestone: 'm1',
        evidence: [
            { kind: 'command', command: 'node --test test/' },
        ],
    }, exec);
    assert.equal(res.ok, true, res.message);
    assert.ok(
        !String(res.message).includes('路径口径'),
        `成功时不该多这句提示（实际：${res.message}）`,
    );
});

test('⑦ 旧单条老路的路径提示照旧（逐字不变，本单不许动它）', async () => {
    const sid = 'multi-evidence-7c';
    const { defs, exec } = await session(sid, {
        runEvidence: async () => ({ exitCode: 3, stdout: '', stderr: 'boom' }),
    });
    const res = await accept(defs, {
        index: 1,
        milestone: 'm1',
        evidence: 'node --test test/',
    }, exec);
    assert.equal(res.ok, false);
    const message = String(res.message);
    assert.ok(message.includes('绝对路径'), `单条老路的绝对路径提示照旧（实际：${message}）`);
    assert.ok(message.includes('命令执行目录'), `单条老路照旧回显执行目录（实际：${message}）`);
});
