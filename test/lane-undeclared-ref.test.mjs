/**
 * ★★ 守卫：`xxxRef.current` 用到的 ref **必须真的声明过**。
 *
 * 为什么单独立这一条（2026-11-26 事故）：
 *   面板整块空白，真正原因是 `tableRef.current` —— 而 `tableRef` **从来没声明过**。
 *   → `ReferenceError: tableRef is not defined`
 *   → effect 在挂载后跑，一跑就抛
 *   → React 拆掉整棵子树 → 用户看到一片纯白。
 *
 * 为什么现有测试全绿也抓不到：
 *   1. 本仓单测用**假 React**，`useEffect` 是空实现 —— effect 根本不跑；
 *   2. `node --check` 只查语法，**不查未定义标识符**；
 *   3. 人眼审查时最容易漏的就是「看起来像已有变量」的名字。
 *
 * 所以这条守卫是**纯静态扫描**：不依赖 React、不依赖 effect 会不会跑。
 * 它当初就能直接抓到这个 bug —— 前提是有人想到写它。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLIENT = path.join(HERE, '..', 'src', 'client.js');

/** 读源码（每次现读，避免模块级缓存掩盖改动）。 */
function readClient() {
    return fs.readFileSync(CLIENT, 'utf8');
}

/**
 * 找出源码里所有 `xxxRef.current` 的**引用**，返回去重后的名字集合。
 *
 * ★ 只认 `标识符.current` 这种形状（本仓 ref 命名一律以 `Ref` 结尾）；
 *   `foo.current` 若 foo 不以 Ref 结尾也可能是别的对象，但那不归这条守卫管。
 * ★ 跳过注释里的出现：注释里提到 `tableRef.current` 不该被当成真引用。
 */
function collectRefUsages(source) {
    // 先把注释整段抠掉（块注释 + 行注释），避免把说明文字当成代码。
    const withoutBlock = source.replace(/\/\*[\s\S]*?\*\//g, '');
    const withoutLine = withoutBlock.replace(/(^|[^:])\/\/.*$/gm, '$1');
    const names = new Set();
    for (const match of withoutLine.matchAll(/\b([A-Za-z_$][\w$]*Ref)\s*\.\s*current\b/g)) {
        names.add(match[1]);
    }
    return names;
}

/** 判断某个名字在源码里有没有 `const/let/var` 声明（含解构与函数参数位置）。 */
function isDeclared(source, name) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // ① 普通声明：`const tableRef =` / `let tableRef;` / `var tableRef=`
    if (new RegExp(`\\b(?:const|let|var)\\s+${escaped}\\b`).test(source)) return true;
    // ② 解构：`const { tableRef } = ...`
    if (new RegExp(`\\{[^}]*\\b${escaped}\\b[^}]*\\}\\s*=`).test(source)) return true;
    // ③ 函数参数：`function f(tableRef)` / `(tableRef) =>`
    if (new RegExp(`[(,]\\s*${escaped}\\s*[,)]`).test(source)) return true;
    return false;
}

test('★★ 每个 usageRef.current 都用到了「真的声明过」的 ref', () => {
    const source = readClient();
    const usages = [...collectRefUsages(source)];
    assert.ok(usages.length > 0, '一个 ref 用法都没扫到 —— 扫描器本身可能坏了，先去查正则');
    const undeclared = usages.filter((name) => !isDeclared(source, name));
    assert.deepEqual(
        undeclared,
        [],
        `这些 ref 被 \`.current\` 引用了但从没声明过（真 React 里会直接 ReferenceError → 整块面板白）：${undeclared.join('、')}`,
    );
});

test('★ 对照组：扫描器对「故意未声明」的假输入要能报出来', () => {
    const fake = [
        'const declaredRef = React.useRef(null);',
        'const a = declaredRef.current;',
        'const b = ghostRef.current;',
    ].join('\n');
    const usages = [...collectRefUsages(fake)];
    assert.deepEqual(usages.sort(), ['declaredRef', 'ghostRef']);
    const undeclared = usages.filter((name) => !isDeclared(fake, name));
    assert.deepEqual(undeclared, ['ghostRef'], '扫描器必须能认出假输入里的 ghostRef');
});

test('★ 注释里提到的 xxxRef.current 不算引用（不能因此误报）', () => {
    const fake = [
        '// 这里只是解释：原来写了 tableRef.current 但没声明',
        '/* 块注释里的 ghostRef.current 也不该算 */',
        'const realRef = { current: null };',
        'const x = realRef.current;',
    ].join('\n');
    assert.deepEqual([...collectRefUsages(fake)], ['realRef']);
});
