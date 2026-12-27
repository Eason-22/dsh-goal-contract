import assert from 'node:assert/strict';
import { test } from 'node:test';
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
    decompressSessionLog,
    splitZstdFrames,
    readLastTurnAssistantText,
    SESSION_LOG_FILE,
} from '../src/sessionlog.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/sessionlog-frames.test.mjs' });

// ★ t98：会话日志是**多帧 zstd 拼接**。
//   Node 自带的 zstd 解压在**部分版本上只解第一帧**（实测 Node v24.15.0 只解 43/120 字节，
//   流式也一样；Node v24.22.1 才能解全）⇒ 我们的兜底读取必须**自己逐帧解**。
//   只解第一帧 = 只解出会话头那一条 ⇒ 按日志统计「事件条数」恒为 0 条 ⇒ 假结论。

/** 造一帧（一次 zstd 压缩 = 一个独立帧）。 */
const frame = (text) => zstdCompressSync(Buffer.from(text, 'utf8'));

/** 数非空行（= 事件条数）。 */
const countLines = (text) => text.split('\n').filter((line) => line !== '').length;

test('★ t98：多帧 zstd 会话日志必须逐帧读全（只读第一帧 ⇒ 统计恒为 0 条 ⇒ 假结论）', async () => {
    const parts = [
        '{"type":"session","version":4,"id":"s-1"}\n',
        '{"type":"goal-contract/state","payload":1}\n',
        '{"type":"assistant/message","payload":2}\n',
    ];
    const buf = Buffer.concat(parts.map(frame));

    // 帧数必须数得出来（3 帧），且帧边界要落在整块上。
    const frames = splitZstdFrames(buf);
    assert.equal(frames.length, 3, '★ 必须认出 3 帧');
    assert.equal(frames[0].start, 0, '★ 第一帧从头开始');
    assert.equal(frames[frames.length - 1].end, buf.length, '★ 最后一帧到文件末尾');

    const text = await decompressSessionLog(buf);
    assert.equal(text, parts.join(''), '★ 三帧的内容必须一字不差地全在');
    assert.equal(countLines(text), 3, '★ 事件条数必须是 3 条');

    // ★ 钉住「改前的样子」：只解第一帧 = 只有会话头那一条 = 统计 0 条事件。
    const firstFrameText = zstdDecompressSync(buf.subarray(frames[0].start, frames[0].end)).toString('utf8');
    assert.equal(countLines(firstFrameText), 1, '★ 第一帧只有 1 条（会话头）');
    assert.equal((firstFrameText.match(/goal-contract\/state/g) || []).length, 0,
        '★ 只解第一帧时 goal-contract/state 事件恒为 0 条 —— 这正是上一轮的假结论');
    assert.equal((text.match(/goal-contract\/state/g) || []).length, 1,
        '★ 逐帧解之后 goal-contract/state 事件必须数得到（1 条）');
});

test('★ t98：单帧文件行为不变（内容与帧数都跟单独解一致）', async () => {
    const content = '{"type":"assistant/message","data":{"turn":1,"step":1,"message":{"role":"assistant","content":[{"type":"text","text":"我下轮来补"}]}}}\n';
    const buf = frame(content);
    assert.equal(splitZstdFrames(buf).length, 1, '★ 单帧文件就是 1 帧');
    assert.equal(await decompressSessionLog(buf), content, '★ 单帧文件内容必须一字不差');
});

test('★ t98：空文件 / 损坏文件不许抛（返回空串，不许把回合结束带崩）', async () => {
    assert.equal(await decompressSessionLog(Buffer.alloc(0)), '', '★ 空文件返回空串');
    assert.equal(await decompressSessionLog(Buffer.from('not zstd at all', 'utf8')), '',
        '★ 不是 zstd 的垃圾字节返回空串（不许抛）');
    // 只有一个帧头 + 两个字节（帧头没写完）
    const halfHeader = Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x00, 0x11]);
    const half = await decompressSessionLog(halfHeader);
    assert.equal(typeof half, 'string', '★ 半个帧头也不许抛未捕获异常');
    // 合法帧但内容被改坏 ⇒ 解不出来 ⇒ 空串（不许抛）
    const broken = frame('{"type":"session"}\n');
    broken[10] = broken[10] ^ 0xff;
    const brokenText = await decompressSessionLog(broken);
    assert.equal(typeof brokenText, 'string', '★ 坏帧也不许抛未捕获异常');
});

test('★ t98：尾巴没写完的半帧不许把前面写完的帧一起丢掉（fail-open）', async () => {
    const parts = [
        '{"type":"session","version":4,"id":"s-2"}\n',
        '{"type":"goal-contract/state","payload":1}\n',
        '{"type":"assistant/message","payload":2}\n',
    ];
    const buf = Buffer.concat(parts.map(frame));
    // 砍掉最后一帧的一部分（宿主边跑边追加时就是这个形态）
    const truncated = buf.subarray(0, buf.length - 12);
    const text = await decompressSessionLog(truncated);
    assert.ok(text.includes('goal-contract/state'), '★ 前面写完的帧必须保住');
    assert.ok(text.includes('"type":"session"'), '★ 会话头必须保住');
    // ★ 不写死行数：写完的那半帧能不能救回来取决于 Node 版本的流式实现
    //   （好版本能多读出那半帧的内容，坏版本只能给写完的帧）。
    //   **版本无关的硬要求是：写完的帧一条都不许丢。**
    assert.ok(countLines(text) >= 2, '★ 至少要保住前面写完的 2 帧');
});

test('★ t98：取证路径（readLastTurnAssistantText）默认解压也要逐帧读全', async () => {
    // 造一个多帧 zstd 会话日志文件：第 1 帧=会话头，第 2/3 帧=这一轮的对话。
    const lines = [
        '{"type":"session","version":4,"id":"s-3"}\n',
        '{"type":"user/message","data":{"turn":4,"message":{"role":"user","content":[{"type":"text","text":"开工"}]}}}\n',
        '{"type":"assistant/message","data":{"turn":4,"step":1,"message":{"role":"assistant","content":[{"type":"text","text":"我下轮来补"}]}}}\n',
    ];
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-frames-'));
    try {
        const sessionId = 'session-frames';
        const sessionDir = path.join(dir, 'some-workspace', sessionId);
        fs.mkdirSync(sessionDir, { recursive: true });
        fs.writeFileSync(path.join(sessionDir, SESSION_LOG_FILE), Buffer.concat(lines.map(frame)));

        const result = await readLastTurnAssistantText(sessionId, { sessionsRoot: dir });
        assert.equal(result.turn, 4, '★ 必须读到最后一轮（只读第一帧的话这里是 -1）');
        assert.match(result.text, /我下轮来补/, '★ 必须读到这一轮模型说的话');
        assert.ok(String(result.file).endsWith(SESSION_LOG_FILE), '★ 要报告读的是哪个文件');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
