/**
 * ★★★ t196（机制三 / 错误路径必须表态）——
 *   **每个 catch 块都必须显式表态**：
 *   ① **fail-closed**：把失败说出去（返回失败 / 说清「读不到 ≠ 没有」/ 标 degraded）；
 *   ② **degrade**：就地标了 `// degrade: <理由>`（降级，理由写在那儿）。
 *   两者都没有 ⇒ **静默吞** ⇒ 红。
 *
 * ★ 为什么要有这条机制（用户 2026-12-11 拍板「只修机制」）：
 *   「读失败当 0」「失败当成功」这两类病**今天单独修了 4 次** —— 每次都是
 *   「某个 catch 忘了表态」被真机撞上 ⇒ 光修那 4 个点是**堵洞**，不是修机制。
 *   ⇒ 现在把「表态」变成**机制**：漏表态当场红，且**红得早**（提交前，不是真机撞上时）。
 *
 * ★ 口径（两条，都写在用例里，别改错）：
 *   · **fail-closed 的形态是客观的**：块体里出现「把失败说出去」的写法
 *     （ok:false / error: / status:'error' / readable=false / readDegraded / envFailed /
 *      degraded:true / unreadable / failed:true / success:false / throw）。
 *   · **degrade 的理由必须 ≥ 8 字**（太短的等于没写；「同上」这种也不行）。
 *
 * ★ **扫描必须递归**（含 src/upstream/ 那几个子目录）⇒ 本用例断言扫到的文件里
 *   **确实有** src/upstream/ 的文件；非递归 ⇒ 那几个文件全绿（今天修过一次的病）。
 * ★ **数量不许写死**：文件数与 catch 数都从**实际目录**算出来，再与扫描结果对账。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { BARE_AWAIT_BASELINE, listJsFiles, scanBareLedgerAwaits, scanErrorPaths } from './_error-path-scan.mjs';
import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { EVIDENCE_SLOT, EVIDENCE_SLOT_TOKENS, MODEL_TEXT, NEXT_STEPS } from '../src/accept-precheck.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/error-path-policy.test.mjs' });

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = path.join(ROOT, 'src');

test('★★★ t196 机制一：src 的每个 catch 都表态了（fail-closed 或 degrade+理由）', () => {
    const actualFiles = listJsFiles(SRC);
    const scan = scanErrorPaths(SRC);

    // ① **扫描范围必须递归**（src/upstream/ 这类子目录必须进来）。
    assert.ok(actualFiles.some((one) => one.includes(`${path.sep}upstream${path.sep}`)),
        `★★ 扫描范围必须递归（src/upstream 必须在内；实际扫到 ${actualFiles.length} 个文件）`);
    // ② **报告扫了几个文件**，且数字与实际一致（不许写死）。
    assert.equal(scan.fileCount, actualFiles.length,
        `★★ 报告的文件数必须与实际一致（报告 ${scan.fileCount}／实际 ${actualFiles.length}）`);
    assert.ok(scan.fileCount > 30, `★★ src 下的 .js 至少 30 个（实际 ${scan.fileCount}）`);
    // ③ catch 块数也必须是**算出来的**（不许写死一个数）。
    assert.ok(scan.catchCount > 100, `★ catch 块至少 100 个（实际 ${scan.catchCount}）`);
    assert.equal(scan.entries.length, scan.catchCount,
        '★ 每个 catch 块都要有一条判定记录');

    // ④ **没有任何一个静默吞**。
    assert.deepEqual(scan.violations, [],
        `★★ 这些 catch 没有表态（静默吞 ⇒ 读失败会被说成「没有」）：\n`
        + scan.violations.map((one) => `  ${one.file}:${one.line} ${one.body.slice(0, 120)}`).join('\n'));

    // ⑤ degrade 的理由必须 ≥ 8 字（太短的等于没写）。
    const badReason = scan.entries.filter((one) => one.stance === 'degrade-bad-reason');
    assert.deepEqual(badReason, [],
        `★★ degrade 的理由必须写清（≥8 字）：\n${badReason.map((one) => `  ${one.file}:${one.line}`).join('\n')}`);
});

test('★★★ t196 机制一（反证）：把某个 catch 的表态去掉 ⇒ 守卫必须报出来', () => {
    // ★ 在**临时副本**上做变异（不动真仓库文件）—— 变异自证的通用做法。
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-t196-mutate-'));
    try {
        const copy = path.join(dir, 'src');
        fs.cpSync(SRC, copy, { recursive: true });
        const before = scanErrorPaths(copy);
        assert.equal(before.violations.length, 0, '★ 前置：副本本身必须是干净的');

        // 变异：把**一处 degrade 标记**删掉（模拟「新加的 catch 忘了表态」）。
        const files = listJsFiles(copy);
        let mutated = '';
        for (const file of files) {
            const src = fs.readFileSync(file, 'utf8');
            const hit = /degrade:/u.exec(src);
            if (hit === null) continue;
            const lineStart = src.lastIndexOf('\n', hit.index) + 1;
            const lineEnd = src.indexOf('\n', hit.index);
            const line = src.slice(lineStart, lineEnd < 0 ? src.length : lineEnd);
            fs.writeFileSync(file, src.slice(0, lineStart) + src.slice(lineEnd < 0 ? src.length : lineEnd), 'utf8');
            mutated = path.relative(copy, file);
            break;
        }
        assert.notEqual(mutated, '', '★ 变异必须真的改到一处（副本里没有 degrade 标记 ⇒ 判据失效）');

        const after = scanErrorPaths(copy);
        assert.equal(after.violations.length, before.violations.length + 1,
            `★★ 去掉表态后守卫必须报出**多一处**未表态（实际 ${after.violations.length}／改前 ${before.violations.length}）`);
        assert.ok(after.violations.some((one) => one.file.endsWith(mutated.replace(/\\/gu, '/'))),
            '★★ 报出来的那一处必须就是被变异的那一处');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ t196 机制一：扫描范围里的子目录文件**真的被扫到**（漏扫子目录 ⇒ 当场红）', () => {
    const scan = scanErrorPaths(SRC);
    const upstream = scan.files.filter((one) => one.includes(`${path.sep}upstream${path.sep}`));
    assert.ok(upstream.length >= 4,
        `★★ src/upstream 下的文件必须被扫到（实际 ${upstream.length} 个：${upstream.map((one) => path.basename(one)).join('、')}）`);

    // ★ **内容也真的被扫了**（不是只把文件名列出来）——
    //   判据：在副本里给 src/upstream 的某个文件塞一个**没表态的 catch** ⇒ 扫描必须报出来。
    //   （今天修过的那个病正是「非递归 ⇒ src/upstream 全绿」。）
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-t196-subdir-'));
    try {
        const copy = path.join(dir, 'src');
        fs.cpSync(SRC, copy, { recursive: true });
        const before = scanErrorPaths(copy);
        assert.equal(before.violations.length, 0, '★ 前置：副本本身必须是干净的');

        const upstreamCopy = fs.readdirSync(path.join(copy, 'upstream'))
            .filter((one) => one.endsWith('.js'));
        assert.ok(upstreamCopy.length >= 4, '★ 副本里的 upstream 目录必须还在');
        const target = path.join(copy, 'upstream', upstreamCopy[0]);
        fs.appendFileSync(target, '\nexport function __t196Probe() {\n    try { return 1; } catch { return 0; }\n}\n', 'utf8');

        const after = scanErrorPaths(copy);
        assert.equal(after.violations.length, before.violations.length + 1,
            '★★ 子目录里塞一个没表态的 catch ⇒ 扫描必须报出来（漏扫子目录 ⇒ 这里会少一条）');
        assert.ok(after.violations.some((one) => one.file.includes(`${path.sep}upstream${path.sep}`)),
            '★★ 报出来的那一处必须在 src/upstream 里');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t196（机制三）：**本轮三条发现 ⇒ 机制的用例**（不单独打补丁）。
//   ① 示例静默丢判据：示例里的 judge/checks 被静默丢掉 ⇒ 机制必须当场抓出来；
//   ② 守卫漏扫子目录：非递归 ⇒ src/upstream 全绿（已由上面那条守住，这里钉住「改成非递归会怎样」）；
//   ③ 占位符误判：正当命令里的 <b> 被说成占位符 ⇒ 理由指错方向。
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t196 机制三 · 发现①：示例里的判据被静默丢掉 ⇒ 机制当场抓出来（不放过）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
    const exec = { agent: { session: { id: 't196-m3-1' } } };
    const lifecycle = defs.find((one) => one.name === 'goal_lifecycle');

    // ① **正例**：示例（判据挂在验收条目层）⇒ 真调必须成，且**一个字段都不许少**。
    const good = MODEL_TEXT.examples.find((one) => one.expectReject === false);
    assert.ok(good !== undefined, '★ 文案表里必须有正例');
    const declared = await lifecycle.execute({ ...good.args, objective: 't196 机制三：示例不许静默丢判据' }, exec);
    assert.equal(declared?.ok, true, `★ 正例必须能声明成功（实际：${String(declared?.message ?? '')}）`);
    const stored = (await ledger.read(exec.agent.session.id))?.milestones ?? [];
    const entry = stored[0]?.acceptance?.[0];
    assert.ok(entry !== undefined, '★ 契约里必须真的有那条验收条目');
    assert.equal(entry.judge, 'machine', '★ 示例里的 judge 必须原样落库（不许静默丢）');
    assert.equal(entry.checks?.length, 1, '★ 示例里的 checks 必须原样落库（不许静默丢）');
    assert.equal(entry.claim, good.args.milestones[0].acceptance[0].claim, '★ claim 必须原样落库');

    // ② **反例**（判据挂在里程碑层）⇒ 必须**当场被拒**并点名那个字段
    //   （静默丢掉判据 = 示例「照抄即用」变成假话）。
    const bad = MODEL_TEXT.examples.find((one) => one.expectReject === true);
    assert.ok(bad !== undefined, '★ 文案表里必须有反例');
    const rejected = await lifecycle.execute({ ...bad.args, objective: 't196 机制三：反例必须被拒' }, exec);
    assert.equal(rejected?.ok, false, '★★ 反例必须被当场拒（静默丢判据 ⇒ 照抄即用是假话）');
    assert.match(String(rejected?.message ?? ''), /不认识的字段/u,
        `★★ 拒绝理由要说是「不认识的字段」（实际：${String(rejected?.message ?? '')}）`);
});

test('★★★ t196 机制三 · 发现②：守卫漏扫子目录 ⇒ 机制当场抓出来', () => {
    // ★ 判据：**递归**那一档必须比**非递归**那一档多（子目录进来了）。
    const recursive = listJsFiles(SRC).length;
    const nonRecursive = fs.readdirSync(SRC).filter((one) => one.endsWith('.js')).length;
    assert.ok(recursive > nonRecursive,
        `★★ 递归必须比非递归多扫到文件（递归 ${recursive}／非递归 ${nonRecursive}）`
        + '—— 少了就是子目录漏扫（守卫会全绿）');
    // ★ 而且**那多出来的文件必须真有内容被扫到**（不是只列名）。
    const scan = scanErrorPaths(SRC);
    const upstream = scan.files.filter((one) => one.includes(`${path.sep}upstream${path.sep}`));
    assert.equal(upstream.length, recursive - nonRecursive,
        `★★ 多出来的文件数必须与「递归 − 非递归」一致（实际 ${upstream.length}）`);
});

test('★★★ t196 机制三 · 发现③：占位符误判 ⇒ 正当命令里的尖括号不许被说成占位符', async () => {
    const { evidencePlaceholderReasonOf } = await import('../src/tools.js');
    // ① 插件自己发的槽位（**单一常量清单**里的）必须被认出来。
    assert.ok(EVIDENCE_SLOT_TOKENS.length > 1, '★ 槽位清单必须是一份常量清单');
    assert.match(evidencePlaceholderReasonOf(EVIDENCE_SLOT), /占位符/u,
        '★ 插件自己给的槽位必须被认成占位符');
    // ② **正当命令**里的尖括号片段不许被说成占位符（理由会指错方向：模型去删字符）。
    assert.equal(evidencePlaceholderReasonOf('node -e "console.log(\'<b>x</b>\')"'), '',
        '★★ 正当命令里的 <b> 不许被说成占位符');
    assert.equal(evidencePlaceholderReasonOf('node -e "console.log(\'<你好>\')"'), '',
        '★★ 正当命令里的 <你好> 不许被说成占位符');
    // ③ 认出来的那些槽位**必须都在那份常量清单里**（不许又冒出启发式）。
    const unknown = EVIDENCE_SLOT_TOKENS.filter((token) => evidencePlaceholderReasonOf(token) === '');
    assert.deepEqual(unknown, [],
        `★★ 清单里的每一份都必须被认成占位符（没被认出来的：${unknown.join('、')}）`);
    // ④ 回落表与服务端是**同一份**（机制一：面板那份不许手抄第二份）。
    assert.ok(NEXT_STEPS !== undefined && Object.keys(NEXT_STEPS).length > 0,
        '★ 服务端那份回落表必须存在');
});

/* ═══════════════════════════════════════════════════════════════════════════
 * ★★★ t222（同一个错误出现第二次 ⇒ 修机制，不只补这一个点）
 *
 * ★ 病根：t196 的「错误路径必须表态」扫的是 **catch 块** —— 有 catch 才谈得上表态。
 *   而 t220/t222 撞上的两次逃逸**根本没有 catch**：
 *     `const current = await ledger.read(goalId);`（complete）
 *     `revision: await ledger.currentRevision(goalId)`（note 三条路）
 *   账本一抛错，异常**直飞宿主**，模型连一句回执都拿不到（真机读数：收到回执＝无）。
 * ⇒ 新增这一档：**工具 handler 里的 `await ledger.*` 必须落在带 catch 的 try 内**。
 *   存量 41 处按「冻结基线、只减不增」登记（见 _error-path-scan.mjs 的 BARE_AWAIT_BASELINE），
 *   新增一处即红、修好一处不删登记也红。
 * ═══════════════════════════════════════════════════════════════════════════ */

test('★★★ t222 机制：handler 里的裸 await ledger.* 不许逃到宿主（存量冻结、新增即红）', () => {
    const scan = scanBareLedgerAwaits(ROOT);
    // ① 扫描面必须真的覆盖到东西（数量现算，不许写死）。
    assert.ok(scan.fileCount > 30, `★ 必须递归扫 src（实际 ${scan.fileCount} 个文件）`);
    assert.ok(scan.handlerCount >= 14,
        `★ 必须认出工具 handler（实际 ${scan.handlerCount} 个 handleXxx）`);
    assert.ok(scan.awaitCount >= 80,
        `★ 必须扫到足够多的账本调用（实际 ${scan.awaitCount} 处 —— 太少说明函数体没定位对）`);
    assert.ok(scan.guardedCount >= 40,
        `★ 已有护栏的那批要数得出来（实际 ${scan.guardedCount} 处已在 try 内）`);
    // ② 判据：新增一处裸调用 ⇒ 红。
    assert.deepEqual(scan.violations, [],
        '★★ 有**新增**的裸 await ledger.*（不在带 catch 的 try 里）⇒ 账本一抛错异常直飞宿主，'
        + '模型拿不到回执。要么包 try/catch 给回执，要么用安全包装函数（如 revisionOrZero）。\n'
        + scan.violations.map((one) => `  ${one.file}:${one.line} ${one.handler} ${one.call}#${one.ordinal}`).join('\n'));
    // ③ 基线棘轮：修好一处却不删登记 ⇒ 也红（否则基线只会越积越宽）。
    assert.deepEqual(scan.staleWhitelist, [],
        '★★ 基线里有条目已经扫不到了（那处被包进 try 或被删）⇒ 请把那一行删掉（基线只减不增）\n'
        + scan.staleWhitelist.map((one) => `  ${one.file} ${one.handler} ${one.call}#${one.ordinal}`).join('\n'));
    // ④ 基线本身不许是空话：每条都得有 ≥8 字理由；条数必须与扫描读数对得上。
    assert.ok(BARE_AWAIT_BASELINE.length > 0, '★ 基线不能为空（否则等于把存量当不存在）');
    for (const one of BARE_AWAIT_BASELINE) {
        assert.ok(String(one.why ?? '').trim().length >= 8,
            `★★ 基线条目必须写清理由（≥8 字）：${JSON.stringify(one)}`);
    }
    assert.equal(scan.whitelistedCount, BARE_AWAIT_BASELINE.length,
        `★ 基线条数（${BARE_AWAIT_BASELINE.length}）必须与扫描命中的条数（${scan.whitelistedCount}）一致`);
    console.log(`  ✔ t222 读数：扫了 ${scan.fileCount} 个 src 文件 / ${scan.handlerCount} 个 handler；`
        + `账本调用 ${scan.awaitCount} 处（已在 try 内 ${scan.guardedCount} / 冻结基线 ${scan.whitelistedCount} / 新增违规 ${scan.violations.length}）`);
});

test('★★★ t222 机制（反证）：把一处 try/catch 删掉 ⇒ 判据必须当场红', () => {
    // ★ 在**临时副本**上做变异（不动真仓库 —— 并行 worktree 里改坏源码会影响别人的读数）。
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-t222-mutate-'));
    try {
        const copy = path.join(dir, 'src');
        fs.cpSync(SRC, copy, { recursive: true });
        const before = scanBareLedgerAwaits(dir);
        assert.equal(before.violations.length, 0, '★ 前置：副本本身必须是干净的');

        // 变异：把 list 那一路的 `try { contract = await ledger.read(goalId); } catch {…}`
        // 拆成裸调用（模拟「有人把护栏删了」）。
        const toolsPath = path.join(copy, 'tools.js');
        const source = fs.readFileSync(toolsPath, 'utf8');
        const mutated = source.replace(
            /let contract = null;\n        try \{\n            contract = await ledger\.read\(goalId\);\n        \} catch \(error\) \{/u,
            'let contract = null;\n        contract = await ledger.read(goalId);\n        if (false) {',
        );
        assert.notEqual(mutated, source, '★ 变异必须真的改动源码（否则反证是假的）');
        fs.writeFileSync(toolsPath, mutated, 'utf8');

        const after = scanBareLedgerAwaits(dir);
        assert.equal(after.violations.length, before.violations.length + 1,
            `★★ 删掉一处 try/catch 后必须多报出**一处**（实际 ${after.violations.length}／改前 ${before.violations.length}）`);
        assert.ok(after.violations.some((one) => one.call === 'ledger.read' && one.handler === 'handleMilestoneList'),
            `★★ 报出来的那一处必须就是被变异的那一处（实际：${JSON.stringify(after.violations.map((one) => `${one.handler}:${one.call}`))}）`);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
