#!/usr/bin/env node
/**
 * ★★★ t197（机制四 / P1）①：**写区自动核对**（审计第 10 项）。
 * ★★★ t210：**按单归属**（`--base` / `--snapshot-base`）—— 并行改动不再算越界。
 *
 * ★ 为什么要有它：写区越界**追认了 8 次**，每次都要队长人工看一遍 diff。
 *   ⇒ 现在：收口时反查**实际改动**（`git diff --name-only` + 未跟踪文件），
 *     与任务声明的写区比对；**差集非空 ⇒ 必须有显式追认记录**（谁批的、为什么），
 *     否则这条命令**非零退出** ⇒ 该任务不算完成。
 *
 * ★ 目录写区覆盖它下面的全部文件（旧口径只认字面 ⇒ 声明 `test` 反而把
 *   `test/x.test.mjs` 判成越界 ⇒ 每次都要人工追认）。
 *
 * ★★★ t210：**为什么必须按单归属**（t206 实测）：
 *   以前只有「跟 HEAD 比」这一个口径 ⇒ 同一个 worktree 里 5 个单并行改代码时，
 *   别的单的在飞改动全被算成本单「越界」，**一次误报 9 个**。
 *   ⇒ 现在开工时先拍一张**起点快照**（记 HEAD + 当时已脏的文件与内容哈希），
 *     收口时只把「快照之后才变脏」的文件算本单；当时就脏的属别的单，**不计入**。
 *   ★ 什么起点都没给 ⇒ 不会静默误报，而是**明确打印「无法按单归属」**并退回旧行为。
 *
 * 用法：
 *     # ① 开工时（一次）：拍本单起点快照
 *     node scripts/write-scope-check.mjs --snapshot-base --task t210
 *     # ② 收口时：按快照归属
 *     node scripts/write-scope-check.mjs --scope "src/tools.js,test" --base .work/task-base.json
 *     # ③ 也可以只给 commit（别的单若已提交，天然被排除）
 *     node scripts/write-scope-check.mjs --scope "src/tools.js" --base HEAD~1
 *     # ④ 起点时就脏、但确实是本单改的文件：显式认领
 *     node scripts/write-scope-check.mjs --scope "…" --base .work/task-base.json --claim "src/x.js"
 *
 * 追认记录文件（JSON 数组，每条 {file, approvedBy, why, taskId}）：
 *     [{ "file": "dist/client.js", "approvedBy": "队长", "why": "产物必须与源码逐字一致", "taskId": "t180" }]
 */
import fs from 'node:fs';
import path from 'node:path';
import {
    BASE_MANIFEST_REL,
    checkWriteScope,
    readBaseManifest,
    snapshotBase,
} from './agent-mechanisms.mjs';

const argv = process.argv.slice(2);
const arg = (name, fallback = '') => {
    const at = argv.indexOf(`--${name}`);
    return at >= 0 && at + 1 < argv.length ? argv[at + 1] : fallback;
};
const flag = (name) => argv.includes(`--${name}`);
const listArg = (name) => arg(name, '').split(',').map((one) => one.trim()).filter((one) => one !== '');

const repo = path.resolve(arg('repo', process.cwd()));

/* ── ① 拍本单起点快照（开工时跑一次） ── */
if (flag('snapshot-base')) {
    const manifest = snapshotBase({
        repo,
        taskId: arg('task', ''),
        file: arg('base', BASE_MANIFEST_REL),
    });
    const file = path.resolve(repo, arg('base', BASE_MANIFEST_REL));
    console.log(`起点快照已写：${file}`);
    console.log(`  · 单号：${manifest.taskId === '' ? '（没给 --task）' : manifest.taskId}｜HEAD ${manifest.head.slice(0, 8)}｜${manifest.at}`);
    console.log(`  · 当时已脏的文件 ${manifest.dirtyCount} 个（这些默认**不计入本单**，属别的单的在飞改动）`);
    for (const one of manifest.dirty) console.log(`      - ${one.file}`);
    console.log('结论：本单起点已记下 ⇒ 收口时用 `--base <这张快照>` 就只统计本单的改动。');
    process.exit(0);
}

/* ── ② 收口核对 ── */
const scope = listArg('scope');
const baseArg = arg('base', '');
// ★ `--base` 可以给 commit，也可以直接给一张快照 JSON（人最容易记的就是这一条参数）。
const isManifestPath = baseArg !== '' && /\.json$/iu.test(baseArg);
const manifestFile = arg('base-manifest', isManifestPath ? baseArg : '');
const baseManifest = manifestFile !== '' ? readBaseManifest(path.resolve(repo, manifestFile)) : null;
if (manifestFile !== '' && baseManifest === null) {
    console.error(`起点快照读不出来：${path.resolve(repo, manifestFile)}`
        + '（不存在 / 不是 JSON / 坏了）—— 先用 `--snapshot-base --task <单号>` 拍一张。');
    process.exit(2);
}
const base = isManifestPath ? '' : baseArg;
const claims = listArg('claim');

const waiverFile = arg('waivers', '');
let waivers = [];
if (waiverFile !== '') {
    const file = path.resolve(waiverFile);
    if (!fs.existsSync(file)) {
        console.error(`追认记录文件不存在：${file}`);
        process.exit(2);
    }
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    waivers = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.waivers) ? parsed.waivers : []);
}

const result = checkWriteScope({ repo, scope, waivers, base, baseManifest, claims });
if (flag('json')) {
    console.log(JSON.stringify(result, null, 2));
} else {
    console.log(result.report);
    for (const one of result.waived) {
        console.log(`  · 已追认：${one.file}（${one.approvedBy}：${one.why}${one.taskId === '' ? '' : `；单号 ${one.taskId}`}）`);
    }
    for (const one of result.uncovered) {
        console.log(`  · ✘ 没追认：${one}`);
    }
}
process.exit(result.ok ? 0 : 1);
