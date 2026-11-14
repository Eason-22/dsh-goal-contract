// 测试闸：注入会话的消息必须带非空字符串 id。
// 缺 id 会让整个会话被判 corrupt（session event at seq N lacks an identified message），会话再也打不开。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { injectedSessionMessage } from '../src/index.js';

test('注入消息带非空字符串 id，形状仍是 user + system 来源', () => {
    const message = injectedSessionMessage('测试文本');
    assert.equal(typeof message.id, 'string');
    assert.notEqual(message.id.length, 0, 'id 必须是非空字符串（宿主按它识别消息）');
    assert.equal(message.role, 'user');
    assert.equal(message.source.kind, 'system');
    assert.deepEqual(message.content, [{ type: 'text', text: '测试文本' }]);
});

test('两次注入的 id 互不相同（每条都是新事件）', () => {
    const first = injectedSessionMessage('a');
    const second = injectedSessionMessage('b');
    assert.notEqual(first.id, second.id);
});

test('源码里每条注入通道都收敛到 helper', () => {
    const source = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
    const calls = source.match(/injectedSessionMessage\(/g) || [];
    const appends = source.match(/\.\.\.decision\.messages,/g) || [];
    // ★ 2026-11-14（task-9 汇报格式提醒加了第三条注入通道）**不再写死「几条通道」**：
    //   每加一条通道就得改一次断言，改着改着就没人看了 —— 那是**假绿灯**。
    //   真正要守的是**不变量**：每个往 decision.messages 追加的地方都走 helper
    //   （漏一个 → 那条消息没 id → 整个会话被判 corrupt，再也打不开）。
    assert.equal(
        calls.length - 1,
        appends.length,
        '每条注入通道都必须走 injectedSessionMessage（helper 定义 1 处 + 注入点 N 处 = 追加点 N 处）',
    );
    assert.ok(calls.length >= 4, '至少要有：helper 定义 + 三条注入通道（首句引导 / 汇报格式提醒 / 开工前简报）');
    assert.ok(source.includes('id: randomUUID()'), 'helper 里必须用 randomUUID 生成 id');
    assert.ok(/import \{[^}]*randomUUID[^}]*\} from 'node:crypto'/.test(source), '必须从 node:crypto 导入 randomUUID');
});

