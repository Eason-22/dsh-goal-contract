/**
 * allow 清单里的**类型前缀**（`file_changed:` / `before:` / `after:` …）不该被当成路径的一部分。
 *
 * ★ 这个 bug 的来源（2026-11-28 真机）：`pathMatchMode` 把整条
 *   `file_changed:plugins/x/src/client.js` 当成路径去比对，而真实目标是
 *   `plugins/x/src/client.js` —— 模式里多一截前缀，`suffix` 也兜不住，永远 `none`。
 *   后果：**按官方示例格式写 allow 清单会一直判「未授权」**，写裸路径才通过。
 *   子代理 panel-obj-title 实测被卡 6 次。
 *
 * ★ 最要紧的一条回归在最后一组：**Windows 盘符 `C:` 不能被当成前缀剥掉**。
 *   剥掉会把绝对路径降级成相对路径，比原 bug 更坏 —— 所以实现里用**白名单**
 *   而不是「任意 `xxx:`」。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { pathMatchMode } from '../src/rules.js';

const ROOT = 'C:/work/proj';
const OPTS = { root: ROOT, trustedRoot: false };
const HIT = new Set(['exact', 'expanded', 'suffix']);

test('带 file_changed: 前缀的模式能命中对应文件（就是原来失败的那条）', () => {
    const mode = pathMatchMode('file_changed:plugins/x/src/client.js', `${ROOT}/plugins/x/src/client.js`, OPTS);
    assert.ok(HIT.has(mode), `应命中，实际 ${mode}`);
});

test('带 before: / after: 前缀也能命中', () => {
    for (const prefix of ['before:', 'after:']) {
        const mode = pathMatchMode(`${prefix}src/a.js`, `${ROOT}/src/a.js`, OPTS);
        assert.ok(HIT.has(mode), `${prefix} 应命中，实际 ${mode}`);
    }
});

test('前缀大小写不敏感（File_Changed: 也认）', () => {
    const mode = pathMatchMode('File_Changed:src/a.js', `${ROOT}/src/a.js`, OPTS);
    assert.ok(HIT.has(mode), `应命中，实际 ${mode}`);
});

test('★ 回归：Windows 盘符 C: 绝不能被当类型前缀剥掉', () => {
    const abs = `${ROOT}/src/a.js`;
    // 绝对路径模式必须仍然走 exact（剥掉盘符会退化成 relative → 不再是 exact）
    assert.equal(pathMatchMode(abs, abs, OPTS), 'exact', '绝对模式应保持 exact');
    // 其它盘符同理
    assert.equal(pathMatchMode('D:/repo/a.js', 'D:/repo/a.js', OPTS), 'exact', 'D: 盘符也不许被剥');
});

test('无前缀的裸路径行为不变（无回归）', () => {
    assert.ok(HIT.has(pathMatchMode('src/a.js', `${ROOT}/src/a.js`, OPTS)), '裸相对路径仍命中');
});

test('★ 不能乱认前缀：不像类型前缀的冒号串要当成路径的一部分', () => {
    // `http:` 不在白名单里 → 不剥；这种模式下不应该命中一个完全无关的本地文件
    assert.equal(pathMatchMode('http:src/a.js', `${ROOT}/src/a.js`, OPTS), 'none', 'http: 不该被剥');
    // 未知类型名同理（将来 codekg 加新类型时要显式加进白名单，而不是被静默剥掉）
    assert.equal(pathMatchMode('fn_added:src/a.js', `${ROOT}/src/a.js`, OPTS), 'none', '未登记的类型名不该被剥');
});
