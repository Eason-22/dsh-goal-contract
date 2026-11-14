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

test('源码里两条注入通道都收敛到 helper', () => {
    const source = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
    const calls = source.match(/injectedSessionMessage\(/g) || [];
    assert.equal(calls.length, 3, '期望 3 处（定义 + 两个注入点）');
    assert.ok(source.includes('id: randomUUID()'), 'helper 里必须用 randomUUID 生成 id');
    assert.ok(/import \{[^}]*randomUUID[^}]*\} from 'node:crypto'/.test(source), '必须从 node:crypto 导入 randomUUID');
});

