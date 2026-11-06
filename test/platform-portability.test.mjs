// 「多端可跑」的确定性证据：**不依赖当前操作系统**。
//
// 目标契约里有一条「多端可跑」（桌面版 + hosted web）。对 goal-guard 来说，
// 真正的多端风险不是「跑不跑得起来」，而是**路径判断写死了一个平台的形状**：
// 在 Windows 上判对的绝对路径，到了 Linux 上判错 —— 于是允许清单形同虚设。
//
// 这条测试把「同一个函数在两种路径形状下都必须对」钉死，
// 不靠 process.platform（它在测试里改不了，也不该被改）。
import test from 'node:test';
import assert from 'node:assert/strict';

const { isAbsolutePath } = await import('../src/rules.js');

test('★ 多端：POSIX 绝对路径在任何平台都认（/home/… /tmp/…）', () => {
  for (const p of ['/home/fg/work', '/tmp', '/', '/a/b/c.js']) {
    assert.equal(isAbsolutePath(p), true, `POSIX 绝对路径必须认：${p}`);
  }
});

test('★ 多端：Windows 绝对路径在任何平台都认（C:\\… D:/…）', () => {
  for (const p of ['C:\\Users\\admin', 'D:/work/x.js', 'c:\\temp']) {
    assert.equal(isAbsolutePath(p), true, `Windows 绝对路径必须认：${p}`);
  }
});

test('★ 多端：UNC 路径必须认（\\\\server\\share）', () => {
  assert.equal(isAbsolutePath('\\\\server\\share\\dir'), true, 'UNC 也是绝对路径');
});

test('★ 多端：相对路径在任何平台都不认（否则闸就白设了）', () => {
  for (const p of ['src/foo', 'foo.js', './x', '../y', '']) {
    assert.equal(isAbsolutePath(p), false, `相对路径不该被当成绝对路径：${JSON.stringify(p)}`);
  }
});