/**
 * ★★ 路由 / 操作名常量：客户端与服务端**两端一致性守卫**（T14 · 架构优化 O2）。
 *
 * ★ 为什么要有这个文件（**别把两端写法不同当成 bug**）：
 *   `src/client.js` 是**独立打包给渲染进程**的客户端，**零 import**
 *   （`grep -c '^import ' src/client.js` = 0）—— 它**不能**引用服务端模块，
 *   所以「客户端与服务端各有一份同名常量」是**结构上必须的**，**合并不了**。
 *   但「各有一份」不等于「各写各的没问题」：
 *   路径常量两端写法**故意不同** —— 客户端不带前导斜杠（相对路径才能解析到当前页面），
 *   服务端带前导斜杠（路由匹配要用）。**两边都不是 bug**。
 *   真正的风险是**哪天有人改了其中一边，另一边不会跟着变** →
 *   客户端 POST 到一个服务端不认的路径 → 界面**静默失联**
 *   （报错还落在服务端，跟客户端没关系，现场极难定位）。
 *   这种事靠人记不住 → 必须由机制钉。
 *
 * ★ 这份守卫钉三件事：
 *   ① **路径常量**（`*_ROUTE_PATH`）：客户端值与服务端值**去掉前导斜杠后逐字相同**。
 *      ★ 两边**都**去前导斜杠再比 —— 因为 `client.js` 里 `LOCATE_ROUTE_PATH` 本身就带
 *        前导斜杠（其余六个不带），只去服务端一侧的斜杠会把这一对判成「不一致」。
 *        去斜杠只影响「是不是同一个路由」，**不影响**相对/绝对的语义（那是各端的自由）。
 *   ② **操作名常量**（`*_OP`）：客户端值与服务端值**逐字完全相同**（操作名没有斜杠可去）。
 *   ③ **内联 op 字面量**（`op: '...'`）：客户端发出去的每一个，服务端都得认。
 *
 * ★ ★ 防「假守卫」两道锁（与 test/no-circular-import.test.mjs 同一套思路）：
 *   ① **解析不出东西时判失败**（常量对数不得塌到 0，且预期名单里的名字一个都不许少）
 *      —— 正则一旦写坏（例如漏认 `export` 前缀），常量对就会塌成 0，
 *      这份守卫从此**永远绿、永远不报警**。
 *   ② **合成一对不一致的常量喂给同一套比对逻辑，必须报出不一致**（本文件最后三条用例）
 *      —— 光说「现在一致」不算证明，必须证明**「不一致时它真的会响」**。
 *
 * @module dsh-goal-contract/test/route-path-consistency
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC_DIR = path.resolve(HERE, '..', 'src');
const CLIENT_FILE = path.join(SRC_DIR, 'client.js');
const SERVER_FILE = path.join(SRC_DIR, 'state-route.js');

// ── 预期钉住的常量对（**改名/删除一边就要来改这里**，不许悄悄少钉） ──────────
/** 两端都必须存在的路径常量（服务端多出来的 `LOCKS_ROUTE_PATH` 客户端不用，不算一对）。 */
const EXPECTED_PATH_PAIRS = [
    'CRITIC_CONFIG_ROUTE_PATH',
    'DEBTS_ROUTE_PATH',
    'LOCATE_ROUTE_PATH',
    'MODEL_CATALOG_ROUTE_PATH',
    'NATIVE_SYNC_ROUTE_PATH',
    'STATE_ROUTE_PATH',
    'STUCK_CONFIG_ROUTE_PATH',
];
/** 两端都必须存在的操作名常量。 */
const EXPECTED_OP_PAIRS = [
    'APPROVAL_DECISION_OP',
    'GOAL_ASK_ANSWER_OP',
];

// ── 常量声明的解析（正则） ──────────────────────────────────────────────────
/**
 * `export const NAME = 'value';`（也吃没有 `export` 的，以及双引号字面量）。
 *
 * ★ 为什么要求行首是「空白 + export/const」：注释里的 `// export const X = 'y';`
 *   行首是 `//`，匹配不上 → 不会把注释里的举例当成真声明。
 */
const CONST_DECL_RE = /^[ \t]*(?:export[ \t]+)?const[ \t]+([A-Z][A-Z0-9_]*)[ \t]*=[ \t]*(['"])([^'"\n]*)\2[ \t]*;/gm;

/**
 * 把源码里全部「字符串字面量的全大写常量」解析成 名字 → 值 的表。
 *
 * @param {string} source 源码全文。
 * @returns {Map<string, string>} 名字 → 字面量值（同名取第一次出现）。
 */
function extractStringConstants(source) {
    const out = new Map();
    CONST_DECL_RE.lastIndex = 0;
    let m;
    while ((m = CONST_DECL_RE.exec(source)) !== null) {
        if (!out.has(m[1])) out.set(m[1], m[3]);
    }
    return out;
}

/**
 * 取表里所有以某个后缀结尾的名字（升序）。
 * @param {Map<string, string>} table 名字 → 值。
 * @param {string} suffix 后缀。
 * @returns {string[]}
 */
function namesEndingWith(table, suffix) {
    return [...table.keys()].filter((name) => name.endsWith(suffix)).sort();
}

// ── 两套比对逻辑（**反证用例喂的就是这两套**，不许另写一份） ──────────────────

/**
 * 去掉前导斜杠（客户端相对、服务端绝对，写法不同但指的是同一个路由）。
 * @param {any} value 原始值。
 * @returns {string}
 */
function stripLeadingSlash(value) {
    return String(value ?? '').replace(/^\/+/, '');
}

/**
 * 比对一对路径常量。
 *
 * @param {any} clientValue 客户端那一端的值。
 * @param {any} serverValue 服务端那一端的值。
 * @returns {null | {client: any, server: any, clientNormalized: string, serverNormalized: string}}
 *   一致返回 `null`；不一致返回可读的差异描述。
 */
function pathMismatch(clientValue, serverValue) {
    const clientNormalized = stripLeadingSlash(clientValue);
    const serverNormalized = stripLeadingSlash(serverValue);
    if (clientNormalized === serverNormalized) return null;
    return { client: clientValue, server: serverValue, clientNormalized, serverNormalized };
}

/**
 * 比对一对操作名常量（逐字相同，没有斜杠可去）。
 *
 * @param {any} clientValue 客户端那一端的值。
 * @param {any} serverValue 服务端那一端的值。
 * @returns {null | {client: any, server: any}}
 */
function opMismatch(clientValue, serverValue) {
    if (clientValue === serverValue) return null;
    return { client: clientValue, server: serverValue };
}

// ── 本仓真实的源码 ───────────────────────────────────────────────────────────

const CLIENT_SOURCE = fs.readFileSync(CLIENT_FILE, 'utf8');
const SERVER_SOURCE = fs.readFileSync(SERVER_FILE, 'utf8');
const CLIENT_CONSTS = extractStringConstants(CLIENT_SOURCE);
const SERVER_CONSTS = extractStringConstants(SERVER_SOURCE);

/**
 * 两端**都存在**的常量对（只有一端有的没法比 —— 那不是「漂移」，是「只有一处在用」）。
 * @param {string} suffix 常量名后缀。
 * @returns {Array<{name: string, client: string, server: string}>}
 */
function pairsEndingWith(suffix) {
    const names = namesEndingWith(CLIENT_CONSTS, suffix)
        .filter((name) => SERVER_CONSTS.has(name));
    return names.map((name) => ({ name, client: CLIENT_CONSTS.get(name), server: SERVER_CONSTS.get(name) }));
}

const PATH_PAIRS = pairsEndingWith('_ROUTE_PATH');
const OP_PAIRS = pairsEndingWith('_OP');

/** 只在一端出现的常量（报告用，不判失败 —— 客户端不用某个服务端路由是正常的）。 */
const CLIENT_ONLY = namesEndingWith(CLIENT_CONSTS, '_ROUTE_PATH')
    .filter((name) => !SERVER_CONSTS.has(name));
const SERVER_ONLY = namesEndingWith(SERVER_CONSTS, '_ROUTE_PATH')
    .filter((name) => !CLIENT_CONSTS.has(name));

// ── 内联 op 字面量（客户端 `op: '...'` 发出去的，服务端都得认） ────────────────

/**
 * 把源码里的**注释**抹成等长空格（换行保留，行号不变）。
 *
 * ★ 抄自 test/no-circular-import.test.mjs（同一个仓库里没有共享的测试工具模块，
 *   两份测试各带一份是本仓既有做法）。不抹注释的话，注释里写的
 *   `` `op: 'add'` `` 会被当成真 op —— 那是举例，不是代码。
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
        if (c === '/' && c2 === '/') {
            while (i < n && source[i] !== '\n') {
                out[i] = ' ';
                i++;
            }
            continue;
        }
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

/** 对象字面量里的请求体 op：`{ op: 'settle', … }`。 */
const OP_REQUEST_RE = /(?:^|[^\w$])op[ \t]*:[ \t]*(['"])([a-z][a-z0-9-]*)\1/g;
/** 服务端认 op 的地方：`op === 'add'` / `op !== 'settle'` / `probe.op === 'acceptance'`。 */
const OP_COMPARE_RE = /(?:^|[^\w$])op[ \t]*(?:===|!==|==|!=)[ \t]*(['"])([a-z][a-z0-9-]*)\1/g;

/**
 * 取出一份源码里出现的全部 op 字面量（升序、去重）。
 * @param {string} source 源码全文。
 * @param {RegExp} re 取字面量的正则（带捕获组 2 = 字面量）。
 * @returns {string[]}
 */
function extractOpLiterals(source, re) {
    const masked = maskComments(source);
    const found = new Set();
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(masked)) !== null) found.add(m[2]);
    return [...found].sort();
}

/** 客户端请求体里发出的 op（`op: '...'`）。 */
const CLIENT_INLINE_OPS = extractOpLiterals(CLIENT_SOURCE, OP_REQUEST_RE);
/** 服务端认得的 op（比较式；服务端也有 `op: '...'` 的写法，一并收进来）。 */
const SERVER_INLINE_OPS = [
    ...new Set([
        ...extractOpLiterals(SERVER_SOURCE, OP_COMPARE_RE),
        ...extractOpLiterals(SERVER_SOURCE, OP_REQUEST_RE),
    ]),
].sort();

// ═══════════════════════════════════════════════════════════════════════════
// 用例
// ═══════════════════════════════════════════════════════════════════════════

test('★★ 解析器自检：两端解析出的常量对不得塌到 0（防「正则写坏 → 守卫永远绿」）', (t) => {
    assert.ok(PATH_PAIRS.length > 0,
        `两端解析出的路径常量对只有 ${PATH_PAIRS.length} 对（应 > 0）——`
        + '正则多半已经失灵，这份守卫会变成永远绿的假守卫');
    assert.ok(OP_PAIRS.length > 0,
        `两端解析出的操作名常量对只有 ${OP_PAIRS.length} 对（应 > 0）——`
        + '正则多半已经失灵，这份守卫会变成永远绿的假守卫');
    assert.ok(PATH_PAIRS.length + OP_PAIRS.length > 0,
        '两端解析出的常量对总数为 0 —— 这份守卫什么也没钉');

    // ★ 预期名单里的名字**一个都不许少**（只钉「有若干对」不够：少钉一对照样绿）。
    const missingPaths = EXPECTED_PATH_PAIRS.filter((name) => !PATH_PAIRS.some((p) => p.name === name));
    assert.deepEqual(missingPaths, [],
        `这些路径常量在两端不再是「同名的一对」了：${missingPaths.join(', ')} —— `
        + '要么某一边被改名/删了，要么它不再是一对路径常量（要改就同步改本文件的预期名单）');
    const missingOps = EXPECTED_OP_PAIRS.filter((name) => !OP_PAIRS.some((p) => p.name === name));
    assert.deepEqual(missingOps, [],
        `这些操作名常量在两端不再是「同名的一对」了：${missingOps.join(', ')} —— `
        + '要么某一边被改名/删了，要么它不再是一对操作名常量（要改就同步改本文件的预期名单）');

    // ★ 顺带证明「解析到的值真是源码里的字面量」（不是正则自己编出来的）。
    for (const pair of [...PATH_PAIRS, ...OP_PAIRS]) {
        assert.ok(CLIENT_SOURCE.includes(`'${pair.client}'`) || CLIENT_SOURCE.includes(`"${pair.client}"`),
            `客户端源码里找不到 ${pair.name} 的字面量 '${pair.client}' —— 解析器多半认错了行`);
        assert.ok(SERVER_SOURCE.includes(`'${pair.server}'`) || SERVER_SOURCE.includes(`"${pair.server}"`),
            `服务端源码里找不到 ${pair.name} 的字面量 '${pair.server}' —— 解析器多半认错了行`);
    }

    t.diagnostic(`路径常量对 ${PATH_PAIRS.length} 对：${PATH_PAIRS.map((p) => p.name).join(', ')}`);
    t.diagnostic(`操作名常量对 ${OP_PAIRS.length} 对：${OP_PAIRS.map((p) => p.name).join(', ')}`);
    t.diagnostic(`只在一端出现的路径常量：`
        + `客户端独有 ${CLIENT_ONLY.length > 0 ? CLIENT_ONLY.join(', ') : '（无）'} / `
        + `服务端独有 ${SERVER_ONLY.length > 0 ? SERVER_ONLY.join(', ') : '（无）'}`);
    t.diagnostic(`内联 op 字面量：客户端发出 ${CLIENT_INLINE_OPS.join(', ')} / `
        + `服务端认得 ${SERVER_INLINE_OPS.join(', ')}`);
});

test('★★ 路径常量：客户端与服务端必须一致（去掉前导斜杠后逐字相同）', () => {
    for (const pair of PATH_PAIRS) {
        const mismatch = pathMismatch(pair.client, pair.server);
        assert.equal(mismatch, null,
            `路由常量 ${pair.name} 两端不一致：`
            + `客户端 '${pair.client}' vs 服务端 '${pair.server}'`
            + `（归一化后 '${mismatch?.clientNormalized}' vs '${mismatch?.serverNormalized}'）—— `
            + '客户端与服务端各有一份常量是结构上必须的（client.js 零 import，合并不了），'
            + '但**改了一边必须同步改另一边**，否则界面静默失联');
    }
});

test('★★ 操作名常量：客户端与服务端必须逐字完全相同', () => {
    for (const pair of OP_PAIRS) {
        const mismatch = opMismatch(pair.client, pair.server);
        assert.equal(mismatch, null,
            `操作名常量 ${pair.name} 两端不一致：客户端 '${pair.client}' vs 服务端 '${pair.server}' —— `
            + '同一个操作名两端必须一模一样（客户端发的 op 服务端就得认）');
    }
});

test('★★ 内联 op 字面量：客户端发出去的每一个，服务端都得认', () => {
    assert.ok(CLIENT_INLINE_OPS.length > 0,
        `客户端一条内联 op 都没解析出来（${CLIENT_INLINE_OPS.length} 条）—— 解析器多半失灵了`);
    const unknown = CLIENT_INLINE_OPS.filter((op) => !SERVER_INLINE_OPS.includes(op));
    assert.deepEqual(unknown, [],
        `客户端发出的 op 服务端不认：${unknown.join(', ')} —— `
        + `服务端认得的是 ${SERVER_INLINE_OPS.join(', ')}（改了一边必须同步改另一边）`);
});

// ── 反证：证明这道守卫**真的会响**（光说「现在一致」不算证明） ───────────────

test('★★ 反证：合成一对不一致的路径喂给同一套比对逻辑，必须报出不一致', () => {
    const mismatch = pathMismatch(
        'api/dsh-goal-contract/state',
        '/api/dsh-goal-contract/state-v2',
    );
    assert.notEqual(mismatch, null,
        '造了一对不一样的路径，比对逻辑却说它一致 —— 这道守卫是假的（它永远不会响）');
    assert.equal(mismatch.client, 'api/dsh-goal-contract/state');
    assert.equal(mismatch.server, '/api/dsh-goal-contract/state-v2');
    assert.equal(mismatch.clientNormalized, 'api/dsh-goal-contract/state');
    assert.equal(mismatch.serverNormalized, 'api/dsh-goal-contract/state-v2');
});

test('★★ 反证（对照组）：只差前导斜杠的一对必须判为一致（不许把写法差异当成不一致）', () => {
    assert.equal(pathMismatch('api/dsh-goal-contract/state', '/api/dsh-goal-contract/state'), null,
        '只差一个前导斜杠的一对被判成了不一致 —— 这道守卫会把「客户端相对 / 服务端绝对」'
        + '这个**故意为之**的写法差异当成 bug（假警报）');
    assert.equal(pathMismatch('/api/dsh-goal-contract/locate', '/api/dsh-goal-contract/locate'), null,
        '两端都带前导斜杠的一对被判成了不一致 —— 比对逻辑多半不是「去斜杠后比」');
});

test('★★ 反证：合成一对不一致的操作名喂给同一套比对逻辑，必须报出不一致', () => {
    const mismatch = opMismatch('goal-ask-answer', 'goal-ask-answer-v2');
    assert.notEqual(mismatch, null,
        '造了一对不一样的操作名，比对逻辑却说它一致 —— 这道守卫是假的（它永远不会响）');
    assert.equal(mismatch.client, 'goal-ask-answer');
    assert.equal(mismatch.server, 'goal-ask-answer-v2');
});
