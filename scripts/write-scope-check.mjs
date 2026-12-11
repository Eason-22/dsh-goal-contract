#!/usr/bin/env node
/**
 * ★★★ t197（机制四 / P1）①：**写区自动核对**（审计第 10 项）。
 *
 * ★ 为什么要有它：写区越界**追认了 8 次**，每次都要队长人工看一遍 diff。
 *   ⇒ 现在：收口时反查**实际改动**（`git diff --name-only` + 未跟踪文件），
 *     与任务声明的写区比对；**差集非空 ⇒ 必须有显式追认记录**（谁批的、为什么），
 *     否则这条命令**非零退出** ⇒ 该任务不算完成。
 *
 * ★ 目录写区覆盖它下面的全部文件（旧口径只认字面 ⇒ 声明 `test` 反而把
 *   `test/x.test.mjs` 判成越界 ⇒ 每次都要人工追认）。
 *
 * 用法：
 *     node scripts/write-scope-check.mjs --scope "src/tools.js,test" [--waivers <file.json>] [--base HEAD] [--repo .] [--json]
 *
 * 追认记录文件（JSON 数组，每条 {file, approvedBy, why, taskId}）：
 *     [{ "file": "dist/client.js", "approvedBy": "队长", "why": "产物必须与源码逐字一致", "taskId": "t180" }]
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkWriteScope } from './agent-mechanisms.mjs';

const argv = process.argv.slice(2);
const arg = (name, fallback = '') => {
    const at = argv.indexOf(`--${name}`);
    return at >= 0 && at + 1 < argv.length ? argv[at + 1] : fallback;
};
const flag = (name) => argv.includes(`--${name}`);

const repo = path.resolve(arg('repo', process.cwd()));
const scope = arg('scope', '').split(',').map((one) => one.trim()).filter((one) => one !== '');
const base = arg('base', 'HEAD');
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

const result = checkWriteScope({ repo, scope, waivers, base });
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
