import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    lastTurnAssistantText,
    readLastTurnAssistantText,
    textOfAssistantData,
    SESSION_LOG_FILE,
} from '../src/sessionlog.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/sessionlog.test.mjs' });

test('★ 会话日志取证：只取「最后一轮」的助手输出，历史轮次一句话都不许混进来', () => {
    // 一轮里有多个 step（模型说了几段）、历史轮次有别的承诺 —— 必须只收敛到最大 turn。
    const jsonl = [
        { type: 'user/message', data: { turn: 1, message: { role: 'user', content: [{ type: 'text', text: '开工' }] } } },
        { type: 'assistant/message', data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'reasoning', text: '历史轮次：我明天问你转正' }] } } },
        { type: 'assistant/message', data: { turn: 2, step: 1, message: { role: 'assistant', content: [{ type: 'reasoning', text: '本轮第一段' }] } } },
        { type: 'tool/call', data: { turn: 2, name: 'pwsh' } },
        { type: 'assistant/message', data: { turn: 2, step: 2, message: { role: 'assistant', content: [{ type: 'text', text: '本轮第二段：我下轮来补' }] } } },
    ].map((event) => JSON.stringify(event)).join('\n');

    const first = lastTurnAssistantText(jsonl);
    assert.equal(first.turn, 2, '★ 必须锁定最大 turn');
    assert.match(first.text, /本轮第一段/, '★ 同一轮的多个 step 全都要收');
    assert.match(first.text, /本轮第二段/, '★ 后一个 step 也要收');
    assert.equal(first.text.includes('明天问你转正'), false, '★ 历史轮次的话一个字都不许混进来');
});

test('★ 会话日志取证：坏行 / 半行 / 非消息事件一律跳过，不许整段失败', () => {
    // 日志是追加写的，末行很可能只写了一半 —— 那不该让整次读取报废。
    const jsonl = [
        JSON.stringify({ type: 'assistant/message', data: { turn: 7, message: { role: 'assistant', content: [{ type: 'text', text: '完整的一行' }] } } }),
        '{"type":"assistant/message","data":{"turn":7,"message":{"role":"assis',
    ].join('\n');
    const result = lastTurnAssistantText(jsonl);
    assert.equal(result.turn, 7);
    assert.match(result.text, /完整的一行/, '★ 半行被跳过，完整的那行必须还在');
});

test('★ 会话日志取证：读不到日志时返回空结果而不是抛错（不许拖累回合结束）', async () => {
    const missing = await readLastTurnAssistantText('session-not-exist', {
        sessionsRoot: 'Z:\\definitely-not-here',
    });
    assert.equal(missing.turn, -1);
    assert.equal(missing.text, '');
    assert.equal(missing.file, null);

    // 文件能读到、但解压失败 —— 同样不许抛。
    const broken = await readLastTurnAssistantText('session-x', {
        sessionsRoot: 'X:\\nope',
        readFile: async () => Buffer.from('not zstd'),
        decompress: () => {
            throw new Error('boom');
        },
    });
    assert.equal(broken.text, '', '★ 解压失败也要安全返回空');
});

test('★ 会话日志取证：能从注入的「假日志」里端到端读到最后一轮（含 zstd 之外的注入路径）', async () => {
    const jsonl = [
        { type: 'assistant/message', data: { turn: 3, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '我马上给你回信' }] } } },
    ].map((event) => JSON.stringify(event)).join('\n');

    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-sessionlog-'));
    try {
        const sessionId = 'session-fake';
        const sessionDir = path.join(dir, 'some-workspace', sessionId);
        fs.mkdirSync(sessionDir, { recursive: true });
        fs.writeFileSync(path.join(sessionDir, SESSION_LOG_FILE), 'placeholder');

        const result = await readLastTurnAssistantText(sessionId, {
            sessionsRoot: dir,
            readFile: async () => Buffer.from('irrelevant'),
            decompress: () => Buffer.from(jsonl, 'utf8'),
        });
        assert.equal(result.turn, 3);
        assert.match(result.text, /马上给你回信/, '★ 端到端必须读到注入的内容');
        assert.ok(String(result.file).endsWith(SESSION_LOG_FILE), '★ 要报告读的是哪个文件（便于排查）');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★ 会话日志取证：内容数组里 reasoning 与 text 都要收（承诺可能说在任一处）', () => {
    const data = {
        message: {
            role: 'assistant',
            content: [
                { type: 'reasoning', text: '思考：这件事我下轮处理' },
                { type: 'text', text: '正文：明天问你转正' },
            ],
        },
    };
    const text = textOfAssistantData(data);
    assert.match(text, /下轮处理/, '★ reasoning 里的也要收');
    assert.match(text, /明天问你转正/, '★ text 里的也要收');
    assert.equal(textOfAssistantData({}), '', '★ 没有 content 时返回空串');
});

test('★★★ t46 修②：会话目录名带 session- 前缀时也必须找得到（当前版本 DSH 的真实形态）', async () => {
    const { findSessionLog } = await import('../src/sessionlog.js');
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-sesslog-prefix-'));
    try {
        const sessionId = '1df31e27-d69b-4bdf-80c2-b99def972699';
        // ★ 真机形态：<sessionsRoot>/<workspace>/session-<sessionId>/session.v4.jsonl.zstd
        const prefixed = path.join(dir, 'ws-prefixed', 'session-' + sessionId);
        fs.mkdirSync(prefixed, { recursive: true });
        fs.writeFileSync(path.join(prefixed, SESSION_LOG_FILE), 'x');
        const found = await findSessionLog(sessionId, dir);
        assert.ok(found, '★ 带 session- 前缀的目录必须找得到（找不到 ⇒ 三轮窗口恒为空 ⇒ 方案 A 永远不跑）');
        assert.ok(
            found.endsWith(path.join('session-' + sessionId, SESSION_LOG_FILE)),
            '★ 要找的正是那个前缀目录：' + found,
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ t46 修②：老版本形态（裸 sessionId 目录）仍然找得到（不许为了修新的把老的弄坏）', async () => {
    const { findSessionLog } = await import('../src/sessionlog.js');
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-sesslog-bare-'));
    try {
        const sessionId = '0091976c-54f7-4380-af41-aedb231b8cf1';
        const bare = path.join(dir, 'ws-bare', sessionId);
        fs.mkdirSync(bare, { recursive: true });
        fs.writeFileSync(path.join(bare, SESSION_LOG_FILE), 'x');
        const found = await findSessionLog(sessionId, dir);
        assert.ok(found, '★ 裸 sessionId 目录必须仍然找得到');
        assert.ok(found.endsWith(path.join(sessionId, SESSION_LOG_FILE)), '★ 要找的正是那个裸目录：' + found);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
