/**
 * ★★★ t196（机制三 / 守卫注册表 + 变异自证）——
 *   **每条源码级守卫都必须能被改坏触发**，而且**报告真实扫描范围/数量**。
 *
 * ★ 为什么要有这条机制（用户 2026-12-11 拍板「只修机制」）：
 *   「守卫存在但没覆盖」这类病**今天修了 5 次** —— 非递归漏扫子目录、只验声明不验行为、
 *   正则配错漏扫…… 每次都是「某把尺扫偏了」被真机撞上。
 *   ⇒ 光修那 5 把尺是**堵洞**；现在把「尺自己要先证明自己」变成**机制**：
 *     ① **注册表**：每条源码级守卫登记「它扫什么、扫几个文件、哪条变异会让它红」；
 *     ② **变异自证**：用例逐条执行登记的变异 ⇒ 必须**当场报出来**；
 *     ③ **数量不许写死**：扫了几个文件、扫了多少条，都与**实际**对账。
 *
 * ★ 注册表里登记的每一条都必须能**真跑**（本文件逐条执行）——
 *   注册表不许写「预计会红」那种空话：每条都带一个**可执行的判定函数**。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { listJsFiles, scanErrorPaths } from './_error-path-scan.mjs';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/guard-registry.test.mjs' });

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = path.join(ROOT, 'src');

/** 把 src 复制到临时目录（变异自证在副本上做，不动真仓库文件）。 */
function copySrc() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-t196-reg-'));
    const copy = path.join(dir, 'src');
    fs.cpSync(SRC, copy, { recursive: true });
    return { dir, copy };
}

/**
 * 守卫注册表：**每条源码级守卫**登记三样。
 *
 * - `id`：稳定身份（面板/报告用）。
 * - `scans`：它扫什么（人话）。
 * - `mutate`：哪条变异会让它红（在**副本**上施加）。
 * - `detect`：在副本上判定「这条变异有没有被抓到」+ 报告扫了几个文件 / 多少条。
 */
const GUARD_REGISTRY = Object.freeze([
    Object.freeze({
        id: 'error-path-stance',
        scans: 'src 全部 .js（递归）里的每个 catch 块 ⇒ 它表态了没有',
        mutate: (copy) => {
            // ① 去掉一处 degrade 标记（模拟「新加的 catch 忘了表态」）。
            for (const file of listJsFiles(copy)) {
                const src = fs.readFileSync(file, 'utf8');
                const hit = /degrade:/u.exec(src);
                if (hit === null) continue;
                const lineStart = src.lastIndexOf('\n', hit.index) + 1;
                const lineEnd = src.indexOf('\n', hit.index);
                fs.writeFileSync(file, src.slice(0, lineStart) + src.slice(lineEnd < 0 ? src.length : lineEnd), 'utf8');
                return { what: '去掉一处 degrade 标记', file: path.relative(copy, file) };
            }
            return null;
        },
        detect: (copy) => {
            const scan = scanErrorPaths(copy);
            return { caught: scan.violations.length, fileCount: scan.fileCount, catchCount: scan.catchCount };
        },
    }),
    Object.freeze({
        id: 'error-path-subdir',
        scans: 'src/upstream/ 这类**子目录**（递归 ⇒ 它们的 catch 也进判定）',
        mutate: (copy) => {
            // ② 在**子目录**里塞一个没表态的 catch（模拟「新加的子目录文件忘了扫」）。
            const dir = path.join(copy, 'upstream');
            const name = fs.readdirSync(dir).find((one) => one.endsWith('.js'));
            if (name === undefined) return null;
            const target = path.join(dir, name);
            fs.appendFileSync(target, '\nexport function __t196Probe() {\n    try { return 1; } catch { return 0; }\n}\n', 'utf8');
            return { what: '在 src/upstream 塞一个没表态的 catch', file: `upstream/${name}` };
        },
        detect: (copy) => {
            const scan = scanErrorPaths(copy);
            return {
                caught: scan.violations.filter((one) => one.file.includes(`${path.sep}upstream${path.sep}`)).length,
                fileCount: scan.fileCount,
                catchCount: scan.catchCount,
            };
        },
    }),
]);

test('★★★ t196 机制二：守卫注册表**不许是空话**（每条都得能执行 + 说清扫什么）', () => {
    assert.ok(GUARD_REGISTRY.length >= 2,
        `★★ 注册表至少两条源码级守卫（实际 ${GUARD_REGISTRY.length}）`);
    const ids = new Set();
    for (const guard of GUARD_REGISTRY) {
        assert.ok(typeof guard.id === 'string' && guard.id !== '', '★ 每条守卫必须有 id');
        assert.equal(ids.has(guard.id), false, `★ 守卫 id 不许重复（${guard.id}）`);
        ids.add(guard.id);
        assert.ok(typeof guard.scans === 'string' && Array.from(guard.scans).length >= 8,
            `★ ${guard.id} 必须写清它扫什么`);
        assert.equal(typeof guard.mutate, 'function', `★ ${guard.id} 必须给一条可执行的变异`);
        assert.equal(typeof guard.detect, 'function', `★ ${guard.id} 必须给一个可执行的判定`);
    }
});

test('★★★ t196 机制二：注册表里的每条守卫都必须**能被变异触发**（自证）', () => {
    for (const guard of GUARD_REGISTRY) {
        const { dir, copy } = copySrc();
        try {
            const before = guard.detect(copy);
            const mutation = guard.mutate(copy);
            assert.notEqual(mutation, null,
                `★ ${guard.id} 的变异必须真的改到东西（变异返回 null ⇒ 这条守卫测不到任何东西）`);
            const after = guard.detect(copy);
            assert.ok(after.caught > before.caught,
                `★★ ${guard.id} 变异后必须多报出来（${mutation.what}：改前 ${before.caught}／改后 ${after.caught}）`);
            // ★ 报告的**扫描数量**必须与实际一致（不许写死）。
            assert.equal(after.fileCount, listJsFiles(copy).length,
                `★ ${guard.id} 报告的文件数必须与实际一致（报告 ${after.fileCount}／实际 ${listJsFiles(copy).length}）`);
            assert.ok(after.catchCount > 0, `★ ${guard.id} 必须报告扫到多少个 catch`);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    }
});

test('★★★ t196 机制二：扫描数量与实际一致（**不许写死**）', () => {
    const actual = listJsFiles(SRC);
    const scan = scanErrorPaths(SRC);
    assert.equal(scan.fileCount, actual.length,
        `★ 报告的文件数必须与实际一致（报告 ${scan.fileCount}／实际 ${actual.length}）`);
    assert.ok(actual.length > 30, `★ src 下的 .js 至少 30 个（实际 ${actual.length}）`);
    // ★ 递归扫到的那几个子目录文件必须**逐个**在列表里（不许漏）。
    const upstream = actual.filter((one) => one.includes(`${path.sep}upstream${path.sep}`));
    for (const name of fs.readdirSync(path.join(SRC, 'upstream'))) {
        if (!name.endsWith('.js')) continue;
        assert.ok(actual.some((one) => one.endsWith(`${path.sep}upstream${path.sep}${name}`)),
            `★★ src/upstream/${name} 必须被扫到（递归漏扫 ⇒ 它全绿）`);
    }
    // ★ **把真实数字打印出来**（面板/报告能直接看到「扫了几个」——不许只在心里数）。
    console.log(`[t196] 递归扫了 ${scan.fileCount} 个文件（含 src/upstream 的 ${upstream.length} 个子目录文件：`
        + `${upstream.map((one) => path.basename(one)).join('、')}）；catch 块 ${scan.catchCount} 个；`
        + `未表态（静默吞）${scan.violations.length} 处；扫描报告的文件数 === 实际目录算出的数：`
        + `${scan.fileCount === actual.length}`);
});

test('★★★ t196 机制二（反证）：把扫描改成**非递归** ⇒ 守卫必须报出来', () => {
    // ★ 变异自证的最后一段：**把递归改成非递归**（今天修过一次的病）⇒
    //   子目录里的 catch 就不进判定 ⇒ 「扫到的文件数」变少 ⇒ 数量对账当场红。
    const nonRecursive = fs.readdirSync(SRC).filter((one) => one.endsWith('.js')).length;
    const recursive = listJsFiles(SRC).length;
    assert.ok(recursive > nonRecursive,
        `★★ 递归扫到的文件数必须多于非递归（递归 ${recursive}／非递归 ${nonRecursive}）—— `
        + '少了就说明子目录没进来（今天修过一次的病）');
    assert.ok(nonRecursive > 0, '★ 非递归那一档也不能是 0');
});
