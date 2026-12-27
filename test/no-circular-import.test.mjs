/**
 * ★★ 循环依赖守卫（t13 拆环的**防复发机制**）。
 *
 * ★ 为什么要有这个文件：t13 把 `src/rules.js` ↔ `src/ledger.js` 的环拆掉了
 *   （`contractIsEmpty` / `CONTRACT_FIELDS` 的真身搬到叶子模块 `src/contract-empty.js`，
 *   两个老文件都从它拿）。但**环这种东西靠人记不住** —— 下次谁图省事把
 *   `contractIsEmpty` 直接 import 回 `ledger.js`，环就长回来了，而运行时
 *   **不一定报错**（ESM 的环多半只是「某个导出在求值时拿到 undefined」），
 *   现场极难复现。所以必须由机制查：本文件把 `src/` 的依赖图静态建出来，
 *   环一回来当场变红。
 *
 * ★ 怎么查（**不靠运行时报错判断**）：用 fs 读 `src/` 下全部 `.js`，
 *   先把**注释抹掉**（否则注释里写的 `import ... from './x.js'` 会被当成真依赖），
 *   再用**正则**解析 import / export-from 语句建邻接表，最后做可达性遍历。
 *
 * ★ 正则解析器的几种写法都要覆盖（漏一种 = 漏一批边 = 假绿灯）：
 *   ① `import { a, b } from './x.js';`（**花括号可以跨行** —— 本仓 21 处是多行的）；
 *   ② `import x from './x.js';` / `import * as ns from './x.js';` / `import './x.js';`；
 *   ③ `export { a } from './x.js';` / `export * from './x.js';`（**转出也是依赖**）。
 *
 * ★ ★ 防「假守卫」两道锁：
 *   ① **解析不出东西时判失败**（语句数与边数都有下限）—— 正则一旦写坏（哪怕只是
 *      少认一种写法），边数就会塌到 0，于是这份守卫永远绿、永远不报警。
 *   ② **合成一个环喂给同一套检测逻辑，必须报出环**（本文件最后两条用例）——
 *      光说「现在没环」不算证明；必须证明**「有环时它真的会响」**。
 *
 * @module dsh-goal-contract/test/no-circular-import
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/no-circular-import.test.mjs' });

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
const SRC_DIR = path.join(REPO_ROOT, 'src');

/** 仓内相对路径统一用正斜杠（`src/rules.js`），跟 git 一致、跨平台可比。 */
function toPosix(p) {
    return p.split(path.sep).join('/');
}

/**
 * 把源码里的**注释**抹成等长空格（换行保留，行号不变）。
 *
 * 为什么必须抹：注释里也会写 `import { x } from './y.js'`（本仓就有几处，
 * 用来解释「为什么不能这么写」）。不抹就会凭空多出依赖边。
 *
 * 为什么抹的是注释、不是字符串：模块说明符（`'./x.js'`）**本身就是字符串**，
 * 抹掉字符串就没法解析了。字符串内部的 `//`（比如 `dsh-app://app/`）会被
 * 正确跳过 —— 扫描遇到引号就整段跳过，不会把 URL 当成行注释。
 *
 * @param {string} source 源码全文。
 * @returns {string} 注释已被空格替换的源码（长度与行数不变）。
 */
function maskComments(source) {
    const out = source.split('');
    const n = source.length;
    let i = 0;
    while (i < n) {
        const c = source[i];
        const c2 = source[i + 1];
        // 行注释
        if (c === '/' && c2 === '/') {
            while (i < n && source[i] !== '\n') {
                out[i] = ' ';
                i++;
            }
            continue;
        }
        // 块注释
        if (c === '/' && c2 === '*') {
            const start = i;
            i += 2;
            while (i < n && !(source[i] === '*' && source[i + 1] === '/')) i++;
            i = Math.min(i + 2, n);
            for (let k = start; k < i; k++) {
                if (out[k] !== '\n') out[k] = ' ';
            }
            continue;
        }
        // 字符串 / 模板字面量：整段跳过（内部的 // 与 /* 不是注释）
        if (c === "'" || c === '"' || c === '`') {
            const quote = c;
            i++;
            while (i < n) {
                if (source[i] === '\\') {
                    i += 2;
                    continue;
                }
                if (source[i] === quote) {
                    i++;
                    break;
                }
                i++;
            }
            continue;
        }
        i++;
    }
    return out.join('');
}

// ── import / export-from 的五种写法（每种一条正则） ─────────────────────────
// ① 花括号具名导入（花括号**可以跨行**：`[^}]*` 会吃到换行，但吃不到 `}`，
//    所以绝不越到下一条语句去）
const IMPORT_NAMED_RE = /^[ \t]*import\s+(?:[A-Za-z_$][\w$]*\s*,\s*)?\{[^}]*\}\s+from\s+(['"])([^'"]+)\1/gm;
// ② 默认导入
const IMPORT_DEFAULT_RE = /^[ \t]*import\s+[A-Za-z_$][\w$]*\s+from\s+(['"])([^'"]+)\1/gm;
// ③ 命名空间导入（`import * as ns from '...'`
const IMPORT_NAMESPACE_RE = /^[ \t]*import\s+(?:[A-Za-z_$][\w$]*\s*,\s*)?\*\s+as\s+[A-Za-z_$][\w$]*\s+from\s+(['"])([^'"]+)\1/gm;
// ④ 无绑定导入（`import './x.js';`）
const IMPORT_BARE_RE = /^[ \t]*import\s+(['"])([^'"]+)\1/gm;
// ⑤ 转出（`export { a } from './x.js';` / `export * from './x.js';`）
//    —— 转出**也是依赖**：被转出的那个模块照样会被加载。
const EXPORT_FROM_RE = /^[ \t]*export\s+(?:\{[^}]*\}|\*(?:\s+as\s+[A-Za-z_$][\w$]*)?)\s+from\s+(['"])([^'"]+)\1/gm;

/**
 * 从（已抹注释的）源码里解析出全部 import / export-from 语句。
 * @param {string} masked 抹掉注释后的源码。
 * @returns {Array<{spec: string, kind: string, start: number, multiline: boolean}>}
 */
function parseModuleStatements(masked) {
    const found = [];
    const seen = new Set();
    const collect = (re, kind) => {
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(masked)) !== null) {
            const key = `${m.index}:${m[2]}`;
            if (seen.has(key)) continue;
            seen.add(key);
            found.push({
                spec: m[2],
                kind,
                start: m.index,
                multiline: m[0].includes('\n'),
            });
        }
    };
    collect(IMPORT_NAMED_RE, 'import-named');
    collect(IMPORT_DEFAULT_RE, 'import-default');
    collect(IMPORT_NAMESPACE_RE, 'import-namespace');
    collect(IMPORT_BARE_RE, 'import-bare');
    collect(EXPORT_FROM_RE, 'export-from');
    found.sort((a, b) => a.start - b.start);
    return found;
}

/**
 * 递归列出目录下的全部 `.js` 文件（绝对路径，升序）。
 * @param {string} dir 目录。
 * @returns {string[]}
 */
function listJsFiles(dir) {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...listJsFiles(abs));
        else if (entry.isFile() && entry.name.endsWith('.js')) out.push(abs);
    }
    return out.sort();
}

/**
 * 把一个目录下的 `.js` 全部解析成依赖图。
 * @param {string} dir 源码目录。
 * @returns {{graph: Map<string, Set<string>>, statements: Array<object>, unresolved: string[], files: number}}
 */
function buildGraph(dir) {
    const graph = new Map();
    const statements = [];
    const unresolved = [];
    const files = listJsFiles(dir);
    for (const file of files) {
        const from = toPosix(path.relative(dir, file));
        const masked = maskComments(fs.readFileSync(file, 'utf8'));
        const deps = new Set();
        graph.set(from, deps);
        for (const stmt of parseModuleStatements(masked)) {
            statements.push({ from, ...stmt });
            // 只认相对说明符（`./x` / `../x`）——`node:fs` 之类是内置模块，不在本仓。
            if (!stmt.spec.startsWith('./') && !stmt.spec.startsWith('../')) continue;
            const target = path.resolve(path.dirname(file), stmt.spec);
            if (!fs.existsSync(target)) {
                unresolved.push(`${from} -> ${stmt.spec}`);
                continue;
            }
            deps.add(toPosix(path.relative(dir, target)));
        }
    }
    return { graph, statements, unresolved, files: files.length };
}

/**
 * 找出依赖图里的所有环（DFS 三色标记）。
 * @param {Map<string, Set<string>>} graph 依赖图。
 * @returns {string[]} 每个环一条 `a -> b -> ... -> a` 形状的描述。
 */
function findCycles(graph) {
    const WHITE = 0;
    const GRAY = 1;
    const BLACK = 2;
    const color = new Map();
    const stack = [];
    const cycles = [];
    const visit = (node) => {
        color.set(node, GRAY);
        stack.push(node);
        for (const next of graph.get(node) ?? []) {
            if (!graph.has(next)) continue;
            const state = color.get(next) ?? WHITE;
            if (state === GRAY) {
                cycles.push([...stack.slice(stack.indexOf(next)), next].join(' -> '));
            } else if (state === WHITE) {
                visit(next);
            }
        }
        stack.pop();
        color.set(node, BLACK);
    };
    for (const node of graph.keys()) {
        if ((color.get(node) ?? WHITE) === WHITE) visit(node);
    }
    return cycles;
}

/**
 * 从某个文件出发做可达性遍历（**不含起点自己**）。
 * @param {Map<string, Set<string>>} graph 依赖图。
 * @param {string} start 起点。
 * @returns {Set<string>} 可达到的其它文件。
 */
function reachableFrom(graph, start) {
    const seen = new Set();
    const stack = [...(graph.get(start) ?? [])];
    while (stack.length > 0) {
        const node = stack.pop();
        if (seen.has(node)) continue;
        seen.add(node);
        for (const next of graph.get(node) ?? []) stack.push(next);
    }
    return seen;
}

// ── 本仓真实的依赖图 ───────────────────────────────────────────────────────

const REAL = buildGraph(SRC_DIR);
/** @type {Map<string, Set<string>>} 仓内相对路径 → 它依赖的仓内相对路径集合。 */
const GRAPH = REAL.graph;
/** 解析出的全部 import / export-from 语句（每条一条，不去重）。 */
const STATEMENTS = REAL.statements;
/** 全部仓内依赖边（去重后的「谁 → 谁」对）。 */
const ALL_EDGES = [];
for (const [from, deps] of GRAPH) {
    for (const to of deps) ALL_EDGES.push(`${from} -> ${to}`);
}

// ═══════════════════════════════════════════════════════════════════════════
// 用例
// ═══════════════════════════════════════════════════════════════════════════

test('★★ 解析器自检：仓内 import/export-from 语句与依赖边不得塌到 0（防「正则写坏 → 守卫永远绿」）', (t) => {
    // ★ 现在的量级（写这份用例时实测）：29 个源文件 / 92 条 import·export-from 语句 /
    //   46 条去重后的仓内依赖边。下限取得比实测低得多（10），只为「正则彻底失灵」时能当场变红。
    assert.ok(STATEMENTS.length >= 10,
        `解析出的 import/export-from 语句只有 ${STATEMENTS.length} 条（应 ≥ 10）——`
        + '正则解析器多半已经失灵（写法覆盖不全或掩码写坏），这份守卫会变成永远绿的假守卫');
    assert.ok(ALL_EDGES.length >= 10,
        `解析出的仓内依赖边只有 ${ALL_EDGES.length} 条（应 ≥ 10）——`
        + '正则解析器多半已经失灵（写法覆盖不全或掩码写坏），这份守卫会变成永远绿的假守卫');
    assert.deepEqual(REAL.unresolved, [],
        `有相对说明符解析不到实际文件：${REAL.unresolved.join(', ')}`);

    t.diagnostic(`源文件 ${REAL.files} 个 / import·export-from 语句 ${STATEMENTS.length} 条 / `
        + `仓内依赖边 ${ALL_EDGES.length} 条（去重后）`);
});

test('★★ 解析器自检：多行花括号 import、export-from 转出都要被认出来（三种写法缺一种就漏一批边）', () => {
    const multiline = STATEMENTS.filter((s) => s.multiline);
    const exportFrom = STATEMENTS.filter((s) => s.kind === 'export-from');
    assert.ok(multiline.length >= 5,
        `只认出 ${multiline.length} 条跨行 import（应 ≥ 5）——多行花括号写法多半没被解析`);
    assert.ok(exportFrom.length >= 1,
        '一条 export-from 都没认出来——`export { a } from "./x.js"` 这种转出写法多半没被解析');

    // 钉住几条**确实存在**的边：证明解析器不是「碰巧对」，而是真读到了源码。
    const edgeSet = new Set(ALL_EDGES);
    for (const edge of [
        'rules.js -> rules.js', // 占位（下面会被真实断言覆盖；这里确保 Set 非空）
        'ledger.js -> rules.js',       // 多行花括号 import（t13 拆环后仍在）
        'ledger.js -> contract-empty.js', // 拆环后的新依赖（叶子模块）
        'rules.js -> contract-empty.js',  // 拆环后的新依赖（叶子模块）
        'rules.js -> goal-card.js',
        'index.js -> ledger.js',
    ].filter((e) => !e.endsWith('rules.js -> rules.js'))) {
        assert.ok(edgeSet.has(edge), `依赖图里缺这条已知边：${edge}（解析器多半漏了某种写法）`);
    }
});

test('★★ src/rules.js 不得 import ./ledger.js（t13 拆环的成果不许退回）', () => {
    const deps = GRAPH.get('rules.js') ?? new Set();
    assert.ok(!deps.has('ledger.js'),
        'src/rules.js 又 import 了 src/ledger.js —— 环回来了。'
        + '「契约是不是空的」请从叶子模块 src/contract-empty.js 取，别从 ledger.js 取');
});

test('★★ src/contract-empty.js 必须是真正的叶子（不 import 任何仓内文件）', () => {
    const deps = GRAPH.get('contract-empty.js') ?? new Set();
    assert.deepEqual([...deps], [],
        `src/contract-empty.js 依赖了仓内文件：${[...deps].join(', ')} —— `
        + '它是专门用来打断 rules.js ↔ ledger.js 环的叶子模块，必须零依赖');
});

test('★★ 从 src/ledger.js 出发不能绕回 src/ledger.js（可达性遍历不得回到起点）', () => {
    const reachable = reachableFrom(GRAPH, 'ledger.js');
    assert.ok(!reachable.has('ledger.js'),
        '从 src/ledger.js 出发能绕回 src/ledger.js —— 依赖图里有环');
    // 顺带钉住「遍历确实走起来了」（可达集合非空），否则「没绕回」可能只是图是空的。
    assert.ok(reachable.size >= 3,
        `从 src/ledger.js 可达的文件只有 ${reachable.size} 个 —— 遍历可能没真正走起来`);
});

test('★★ src/ 全域不得出现循环依赖（任何一对文件互相依赖都要当场变红）', () => {
    const cycles = findCycles(GRAPH);
    assert.deepEqual(cycles, [],
        `src/ 里出现了循环依赖：\n  ${cycles.join('\n  ')}`);
});

// ── 反证：证明这道守卫**真的会响**（光说「现在没环」不算证明） ───────────────

test('★★ 反证：合成一个环喂给同一套解析+检测逻辑，必须报出环（守卫不是摆设）', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't13b-cycle-'));
    try {
        // 与 t13 同形的环：a → b → a（正是 rules.js ↔ ledger.js 那种写法）
        fs.writeFileSync(path.join(dir, 'a.js'),
            "import { fromB } from './b.js';\nexport const fromA = 1;\n", 'utf8');
        fs.writeFileSync(path.join(dir, 'b.js'),
            "import { fromA } from './a.js';\nexport const fromB = 2;\n", 'utf8');
        const probe = buildGraph(dir);
        const cycles = findCycles(probe.graph);
        assert.ok(cycles.length >= 1,
            '造了一个 a.js ↔ b.js 的环，检测逻辑却没报出来 —— 这道守卫是假的（它永远不会响）');
        assert.ok(cycles.some((c) => c.includes('a.js') && c.includes('b.js')),
            `报出的环不对：${cycles.join(' | ')}`);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ 反证（对照组）：合成一对无环依赖喂给同一套逻辑，必须**不**报环（不许把任何东西都当成环）', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't13b-acyclic-'));
    try {
        fs.writeFileSync(path.join(dir, 'a.js'),
            "import { fromB } from './b.js';\nexport const fromA = 1;\n", 'utf8');
        fs.writeFileSync(path.join(dir, 'b.js'),
            'export const fromB = 2;\n', 'utf8');
        const probe = buildGraph(dir);
        assert.deepEqual(findCycles(probe.graph), [],
            '没有环的一对依赖被判成了环 —— 这道守卫会把正常依赖也当成环（假警报）');
        // 对照组顺带证明解析器在合成目录里也真读到了那条边（不是「因为没解析到所以没环」）。
        assert.ok(probe.graph.get('a.js')?.has('b.js'),
            '合成目录里的 a.js -> b.js 这条边没被解析出来 —— 「没报环」是因为压根没读到依赖');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
