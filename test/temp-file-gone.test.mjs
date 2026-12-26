/**
 * P0-2 回归：**temp-file 类欠账查询时要实时核对文件是否还在**。
 *
 * ★ 真机事故（2026-11-07 那个会话）：
 *   用户把 `.tmp` 下 44 个临时脚本**全部删掉**（核对两次：删前 11 个 → 删后 0 个），
 *   但 `goal_debts(kind="temp-file")` 仍返回 40 条，措辞还是「**本会话写过的临时文件还在**」，
 *   指向的文件全部已不存在 —— 账本在说谎，用户无法信任它。
 *
 * ★ 设计取舍（写进代码而不是只写在文档里）：
 *   查询时**不自动把状态改成 settled** —— 怕 evidence 路径写错就误清掉一条真欠账。
 *   只补一个「可清账」的标记 + 一句批量清理提示，**清不清由调用方决定**。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/temp-file-gone.test.mjs' });

/**
 * ★★ t37：每条用例一个**自己造的隔离根**（`os.tmpdir()` 下新建的 mkdtemp 目录）。
 *
 * 为什么不再用 `path.join(os.tmpdir(), `xxx-${process.pid}-${Date.now()}.sh`)`：
 *   ① 同一进程里两条用例在同一毫秒取名时会撞名，撞上就互相删文件；
 *   ② 名字是「猜」出来的，不保证那个位置干净 —— 残留会影响「文件仍在」类断言；
 *   ③ 断言只该依赖**本用例自己造的东西**，不该依赖机器上先前的状态。
 * 隔离根是新建的空目录，用完整棵删掉：用例之间零共享、零历史。
 *
 * @param {string} tag 用途标签（只用于目录名前缀，方便排查残留）。
 * @returns {{dir: string, cleanup: () => void}} 隔离根与清理函数。
 */
function isolatedRoot(tag) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `dsh-goal-contract-${tag}-`));
    return { dir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const SESSION = 'session-temp-file-0001';
const EXEC = { agent: { session: { id: SESSION } } };

/**
 * 造一个内存账本。
 *
 * @param {any[]} debts 账本里的欠账条目。
 * @returns {any} 账本。
 */
function ledgerWith(debts) {
    return {
        debts: async () => debts,
        append: async () => ({}),
        currentRevision: async () => 1,
        allDebts: async () => debts,
        list: async () => debts,
    };
}

/**
 * 造一条 temp-file 欠账（evidence 就是那个路径）。
 *
 * @param {string} filePath 文件路径。
 * @param {object} patch 覆盖字段。
 * @returns {any} 欠账。
 */
function tempDebt(filePath, patch = {}) {
    return {
        id: 'tmp-aaaa1111',
        type: 'temp-file',
        content: `本会话写过的临时文件还在：${filePath}`,
        evidence: filePath,
        status: 'open',
        at: Date.now() - 3600_000,
        sessionId: SESSION,
        source: 'auto',
        anchor: null,
        ...patch,
    };
}

/**
 * 拿 goal_debts 工具。
 *
 * @param {any} ledger 账本。
 * @returns {any} 工具定义。
 */
function debtsTool(ledger) {
    const tool = buildGoalToolDefinitions({ ledger }).find((item) => item.name === 'goal_note');
    assert.ok(tool, 'note 必须注册（欠账读侧归位到 goal_note(action:"list")）');
    return tool;
}

test('★ P0-2：文件已删除 → 标「文件已删」并给批量清账提示', async () => {
    const root = isolatedRoot('gone');
    const gone = path.join(root.dir, 'gone.sh');
    fs.rmSync(gone, { force: true }); // 确保它真的不存在

    const result = await debtsTool(ledgerWith([tempDebt(gone)])).execute({ action: 'list' }, EXEC);
    assert.equal(result.ok, true);
    assert.match(result.message, /文件已删/, '文件不在了就必须标出来，否则账本在说谎');
    assert.match(result.message, /note\(\{action:"settle"/, '要给一句怎么清账的话（用户不知道下一步做什么）');
});

test('★ P0-2：文件仍在 → 不标「文件已删」', async () => {
    const root = isolatedRoot('alive');
    const alive = path.join(root.dir, 'alive.sh');
    fs.writeFileSync(alive, 'echo hi', 'utf8');
    try {
        const result = await debtsTool(ledgerWith([tempDebt(alive)])).execute({ action: 'list' }, EXEC);
        assert.equal(result.ok, true);
        assert.ok(!result.message.includes('文件已删'), '文件还在就不许说它删了');
    } finally {
        root.cleanup();   // ★ t37：整棵隔离根一起删，不留残留
    }
});

test('★ P0-2：非 temp-file 类型不参与文件核对（不许误判）', async () => {
    // 一条 promise 欠账，evidence 里恰好是个不存在的路径 —— 它不该被标「文件已删」。
    const root = isolatedRoot('not-a-file');
    const fake = path.join(root.dir, 'not-a-file.txt');
    const result = await debtsTool(
        ledgerWith([
            {
                id: 'prm-bbbb2222',
                type: 'promise',
                content: '下次我把文档补上',
                evidence: `原话：「下次我把文档补上」；顺便提了一句 ${fake}`,
                status: 'open',
                at: Date.now() - 3600_000,
                sessionId: SESSION,
                source: 'model',
                anchor: null,
            },
        ]),
    ).execute({ action: 'list' }, EXEC);
    assert.equal(result.ok, true);
    assert.ok(!result.message.includes('文件已删'), '承诺类欠账的 evidence 不是路径，不许当文件核对');
});

test('★ P0-2：evidence 为空时不崩也不误标', async () => {
    const result = await debtsTool(ledgerWith([tempDebt('')])).execute({ action: 'list' }, EXEC);
    assert.equal(result.ok, true);
    assert.ok(!result.message.includes('文件已删'), '没有路径就没有「文件已删」这回事');
});

test('★ P0-2：混合场景 —— 一条已删、一条还在，只标已删的那条', async () => {
    const root = isolatedRoot('mix');
    const alive = path.join(root.dir, 'mix-alive.sh');
    const gone = path.join(root.dir, 'mix-gone.sh');
    fs.writeFileSync(alive, 'echo hi', 'utf8');
    fs.rmSync(gone, { force: true });
    try {
        const result = await debtsTool(
            ledgerWith([
                tempDebt(gone, { id: 'tmp-gone0001', content: '已删的那个' }),
                tempDebt(alive, { id: 'tmp-alive001', content: '还在的那个' }),
            ]),
        ).execute({ action: 'list' }, EXEC);
        assert.equal(result.ok, true);
        const goneLine = result.message.split('\n').find((line) => line.includes('已删的那个')) ?? '';
        const aliveLine = result.message.split('\n').find((line) => line.includes('还在的那个')) ?? '';
        assert.match(goneLine, /文件已删/, '已删的那条要标');
        assert.ok(!aliveLine.includes('文件已删'), '还在的那条不许标');
    } finally {
        root.cleanup();   // ★ t37：整棵隔离根一起删，不留残留
    }
});
