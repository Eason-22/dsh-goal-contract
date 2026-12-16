/**
 * ★★★ t225（t226）：`scripts/evidence-0.5.0.mjs` 的**用例覆盖**。
 *
 * ★ 为什么要有它：那份脚本是**交付物的复核入口**（别人一条命令就能复验 14 个子项）。
 *   入口本身没人测，就会出现「脚本绿、实际没测」这种最坏情况 ——
 *   所以这里钉三件事：
 *   ① **14 行都在**，且每行都以 `[n.m] ✔` 开头（判据式格式真的被遵守）；
 *   ② **exit 0**（全过时退出码必须是 0，否则验收员的机器读法永远判不过）；
 *   ③ **判据式退出的反证**：把源码改坏一处 ⇒ 必须有 `✘` 行且**非零退出**
 *     （否则「全 ✔」是假的，脚本只是在打印固定文本）；对迁移后的新验收项
 *     （[2.1] 执行方案移除、[2.3] 里程碑更新提醒冷却阈值）同样有独立反证。
 *   ④ **干净检出可跑**：只把 src / scripts / test / package.json 复制到一个**没有
 *     .git / .work / data** 的空目录里跑，同样 exit 0（不依赖任何本地残留）。
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'evidence-0.5.0.mjs');

/**
 * 跑证据脚本，把**退出码与输出**都收下来（不像 assert 那样只看一个）。
 *
 * @param {string} cwd 在哪个目录里跑。
 * @param {string} script 脚本绝对路径。
 * @returns {{code: number, stdout: string, stderr: string}}
 */
function runEvidence(cwd, script) {
    try {
        const stdout = execFileSync(process.execPath, [script], {
            cwd,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
            timeout: 180_000,
        });
        return { code: 0, stdout, stderr: '' };
    } catch (error) {
        return {
            code: typeof error?.status === 'number' ? error.status : 1,
            stdout: String(error?.stdout ?? ''),
            stderr: String(error?.stderr ?? ''),
        };
    }
}

/** 取一行一行的 `[n.m] ✔/✘` 读数行。 */
function readingLines(stdout) {
    return String(stdout ?? '').split('\n').filter((line) => /^\[\d+\.\d+\] [✔✘] /u.test(line));
}

test('★★★ t225：证据脚本跑出 14 行读数、全 ✔ 且 exit 0', () => {
    const run = runEvidence(ROOT, SCRIPT);
    const lines = readingLines(run.stdout);
    assert.equal(lines.length, 14,
        `★★ 必须**逐条**打印 14 行读数（实际 ${lines.length} 行）：\n${run.stdout}\n${run.stderr}`);
    const failedLines = lines.filter((line) => line.startsWith('✘') || /^\[\d+\.\d+\] ✘ /u.test(line));
    assert.deepEqual(failedLines, [],
        `★★ 不允许有 ✘ 行：\n${failedLines.join('\n')}`);
    // ★ 读数行里必须**真的有读数**：破折号后面不能是空的（否则「结论 —— 」等于没测）。
    for (const line of lines) {
        const reading = line.slice(line.indexOf('——') + 2).trim();
        assert.ok(reading.length >= 8, `★ 每行都必须带够长的读数（这一行只有 ${reading.length} 字）：${line}`);
    }
    assert.equal(run.code, 0, `★★ 全过时退出码必须是 0（实际 ${run.code}）`);
    assert.match(run.stdout, /合计 14 条：14 通过 \/ 0 未通过/u,
        `★ 末尾必须有汇总行（实际输出：\n${run.stdout}`);
});

test('★★★ t225 反证：把源码改坏一处 ⇒ 必须有 ✘ 行且**非零退出**（判据式退出是真的）', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-t225-mutate-'));
    try {
        // ★ 只搬「干净检出里会有的东西」：src / scripts / test / package.json。
        for (const name of ['src', 'scripts', 'test']) {
            fs.cpSync(path.join(ROOT, name), path.join(dir, name), { recursive: true });
        }
        fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(dir, 'package.json'));

        // ① 前置：副本本身必须是 14/14 + exit 0（否则下面的反证说明不了什么）。
        const before = runEvidence(dir, path.join(dir, 'scripts', 'evidence-0.5.0.mjs'));
        assert.equal(readingLines(before.stdout).filter((line) => /^\[\d+\.\d+\] ✔ /u.test(line)).length, 14,
            `★ 前置：干净副本必须 14 条全 ✔（实际输出：\n${before.stdout}\n${before.stderr}）`);
        assert.equal(before.code, 0, '★ 前置：干净副本必须 exit 0');

        // ② 变异：`goal_ask` 的动作表少一个（4 工具 13 动作 那条必须当场红）。
        const toolsPath = path.join(dir, 'src', 'tools.js');
        const source = fs.readFileSync(toolsPath, 'utf8');
        const mutated = source.replace("['ask', 'void']", "['ask']");
        assert.notEqual(mutated, source, '★ 变异必须真的改到源码（锚点没变才说明反证有效）');
        fs.writeFileSync(toolsPath, mutated, 'utf8');

        const after = runEvidence(dir, path.join(dir, 'scripts', 'evidence-0.5.0.mjs'));
        const failed = readingLines(after.stdout).filter((line) => /^\[\d+\.\d+\] ✘ /u.test(line));
        assert.ok(failed.length >= 1,
            `★★ 改坏一处之后必须出现 ✘ 行（实际输出：\n${after.stdout}\n${after.stderr}）`);
        assert.ok(failed.some((line) => line.startsWith('[4.1]') || line.includes('13 个动作')),
            `★★ 报红的必须就是被改坏的那一条（4 工具 13 动作），实际：${failed.join(' / ')}`);
        assert.notEqual(after.code, 0,
            '★★ 有 ✘ 时退出码必须非零（否则「判据式退出」就是句空话）');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ t225 反证：破坏迁移后的新验收（方案标识符回流 / 冷却阈值改坏）⇒ [2.1] 与 [2.3] 必须红且非零退出', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-t225-migrate-'));
    try {
        for (const name of ['src', 'scripts', 'test']) {
            fs.cpSync(path.join(ROOT, name), path.join(dir, name), { recursive: true });
        }
        fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(dir, 'package.json'));
        const script = path.join(dir, 'scripts', 'evidence-0.5.0.mjs');

        const baseline = runEvidence(dir, script);
        assert.equal(readingLines(baseline.stdout).filter((line) => /^\[\d+\.\d+\] ✔ /u.test(line)).length, 14,
            `★ 前置：干净副本必须 14 条全 ✔（实际输出：\n${baseline.stdout}\n${baseline.stderr}）`);
        assert.equal(baseline.code, 0, '★ 前置：干净副本必须 exit 0');

        // ① 迁移验收 [2.1]：往 src 里塞回已移除机制的标识符（注释也算残留）⇒ 源码零残留判据必须红。
        const notesPath = path.join(dir, 'src', 'notes.js');
        const notesOrig = fs.readFileSync(notesPath, 'utf8');
        fs.writeFileSync(notesPath, notesOrig + '\n// workItemId\n', 'utf8');
        const planRun = runEvidence(dir, script);
        const planFailed = readingLines(planRun.stdout).filter((line) => /^\[\d+\.\d+\] ✘ /u.test(line));
        assert.ok(planFailed.some((line) => line.startsWith('[2.1]')),
            `★★ 已移除标识符回流 ⇒ [2.1] 必须报红（实际失败行：${planFailed.join(' / ') || '（无）'}）`);
        assert.notEqual(planRun.code, 0, '★★ [2.1] 有 ✘ 时退出码必须非零');
        fs.writeFileSync(notesPath, notesOrig, 'utf8');

        // ② 迁移验收 [2.3]：把里程碑提醒的 step 冷却阈值改坏（24 → 0）⇒ 23 步冷却判据必须红。
        const reminderPath = path.join(dir, 'src', 'milestone-reminder.js');
        const reminderOrig = fs.readFileSync(reminderPath, 'utf8');
        const mutated = reminderOrig.replace(
            'export const MILESTONE_REMINDER_MIN_STEPS = 24;',
            'export const MILESTONE_REMINDER_MIN_STEPS = 0;',
        );
        assert.notEqual(mutated, reminderOrig, '★ 变异必须真的改到源码（锚点没变才说明反证有效）');
        fs.writeFileSync(reminderPath, mutated, 'utf8');
        const reminderRun = runEvidence(dir, script);
        const reminderFailed = readingLines(reminderRun.stdout).filter((line) => /^\[\d+\.\d+\] ✘ /u.test(line));
        assert.ok(reminderFailed.some((line) => line.startsWith('[2.3]')),
            `★★ 冷却阈值被改坏 ⇒ [2.3] 必须报红（实际失败行：${reminderFailed.join(' / ') || '（无）'}）`);
        assert.notEqual(reminderRun.code, 0, '★★ [2.3] 有 ✘ 时退出码必须非零');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ t225：干净检出可跑（没有 .git / .work / data 的副本里同样 exit 0）', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-t225-clean-'));
    try {
        // ★ 只放**版本库会带走的东西**：src / scripts / test / package.json。
        //   一个 `.git`、一个 `.work`、一个 `data/` 都不给 —— 脚本要是偷偷依赖它们就会炸。
        for (const name of ['src', 'scripts', 'test']) {
            fs.cpSync(path.join(ROOT, name), path.join(dir, name), { recursive: true });
        }
        fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(dir, 'package.json'));
        for (const absent of ['.git', '.work', 'data', 'node_modules']) {
            assert.equal(fs.existsSync(path.join(dir, absent)), false,
                `★ 前置：副本里不许有 ${absent}（否则这条证明不了「干净检出可跑」）`);
        }
        const run = runEvidence(dir, path.join(dir, 'scripts', 'evidence-0.5.0.mjs'));
        assert.equal(run.code, 0, `★★ 干净检出必须 exit 0（实际 ${run.code}）：\n${run.stdout}\n${run.stderr}`);
        assert.equal(readingLines(run.stdout).length, 14, `★ 干净检出也必须打印 14 行：\n${run.stdout}`);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
