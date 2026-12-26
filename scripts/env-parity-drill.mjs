#!/usr/bin/env node
/**
 * ★★★ t201（机制六）**自证演练**：证明「环境不一致 ⇒ 脚本必红；一致 ⇒ 必绿」是真的。
 *
 * ★ 为什么要演练（AGENTS.md §15「每条新机制必须带一条『故意改坏 ⇒ 必红』的用例」）：
 *   一道只会红的脚本没有用（可能是恒红），一道只会绿��脚本更没有用（形同虚设）。
 *   ⇒ 两个场景都跑：① 不一致 ⇒ 退出码 1 + 结论含「环境不一致，本轮结论不可信」；
 *     ② 一致 ⇒ 退出码 0 + 结论含「环境一致」。
 *
 * ★ 在**临时目录**里造环境（不碰真实例、不碰真基准）。
 *
 * 用法：
 *     node scripts/env-parity-drill.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createSandboxOnce } from '../test/_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({
    kind: 'test',
    owner: 'dsh-goal-contract',
    label: 'scripts/env-parity-drill.mjs',
});

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHECK = path.join(HERE, 'env-parity-check.mjs');

/** 跑一次 env-parity-check，返回 {code, out}。 */
function runCheck(stateDir, baselineFile) {
    try {
        const out = execFileSync(process.execPath, [
            CHECK,
            '--state-dir', stateDir,
            '--baseline', baselineFile,
        ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
        return { code: 0, out };
    } catch (error) {
        return {
            code: typeof error?.status === 'number' ? error.status : 1,
            out: `${String(error?.stdout ?? '')}${String(error?.stderr ?? '')}`,
        };
    }
}

const failures = [];
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-env-drill-'));
try {
    // —— 场景①：配置与基准**不一致** ⇒ 必须红 ——
    const badDir = path.join(dir, 'bad');
    fs.mkdirSync(badDir, { recursive: true });
    fs.writeFileSync(path.join(badDir, 'critic-config.json'), JSON.stringify({
        provider: 'opencode-go',
        model: 'deepseek-v4.1-flash',
        reasoningEffort: 'low',
        routeExtract: { provider: 'opencode-go', model: 'big-model' },
    }, null, 2), 'utf8');
    const badBaseline = path.join(dir, 'bad-baseline.json');
    fs.writeFileSync(badBaseline, JSON.stringify({
        extraction: { provider: 'siliconflow', model: 'Qwen/Qwen3-8B' },
        review: { provider: 'opencode-go', model: 'deepseek-v4.1-flash' },
    }, null, 2), 'utf8');
    const bad = runCheck(badDir, badBaseline);
    if (bad.code === 0) failures.push('场景①：配置与基准不一致，脚本却退出了 0（机制没拦住）');
    if (!bad.out.includes('环境不一致，本轮结论不可信')) {
        failures.push(`场景①：结论里没有「环境不一致，本轮结论不可信」（实际输出：\n${bad.out}）`);
    }
    if (!bad.out.includes('本次模型配置：')) {
        failures.push('场景①：输出里没有「本次模型配置」那一行（验证报告要贴的就是它）');
    }
    console.log(`场景① 配置与基准不一致 ⇒ 退出码 ${bad.code}（期望 1）`);

    // —— 场景②：配置与基准**一致** ⇒ 必须绿 ——
    const goodDir = path.join(dir, 'good');
    fs.mkdirSync(goodDir, { recursive: true });
    fs.writeFileSync(path.join(goodDir, 'critic-config.json'), JSON.stringify({
        provider: 'opencode-go',
        model: 'deepseek-v4.1-flash',
        reasoningEffort: 'low',
        routeExtract: { provider: 'siliconflow', model: 'Qwen/Qwen3-8B' },
    }, null, 2), 'utf8');
    const goodBaseline = path.join(dir, 'good-baseline.json');
    fs.writeFileSync(goodBaseline, JSON.stringify({
        extraction: { provider: 'siliconflow', model: 'Qwen/Qwen3-8B' },
        review: { provider: 'opencode-go', model: 'deepseek-v4.1-flash', reasoningEffort: 'low' },
    }, null, 2), 'utf8');
    const good = runCheck(goodDir, goodBaseline);
    if (good.code !== 0) failures.push(`场景②：配置与基准一致，脚本却退出了 ${good.code}（实际输出：\n${good.out}）`);
    if (!good.out.includes('环境一致')) failures.push('场景②：结论里没有「环境一致」');
    console.log(`场景② 配置与基准一致 ⇒ 退出码 ${good.code}（期望 0）`);

    // —— 场景③：实例**没有**配置文件 ⇒ 走出厂默认 ⇒ 与基准不一致时必须红（不许当「没配＝随便」）——
    const emptyDir = path.join(dir, 'empty');
    fs.mkdirSync(emptyDir, { recursive: true });
    const empty = runCheck(emptyDir, badBaseline);
    if (empty.code === 0) failures.push('场景③：实例没有配置文件（取出厂默认），脚本却退出了 0');
    console.log(`场景③ 实例没有配置文件 ⇒ 退出码 ${empty.code}（期望 1）`);
} finally {
    fs.rmSync(dir, { recursive: true, force: true });
}

if (failures.length > 0) {
    console.error('演练失败：');
    for (const one of failures) console.error(`  · ${one}`);
    process.exit(1);
}
console.log('演练通过：环境不一致必红、一致必绿、缺配置按默认也不放过。');
process.exit(0);
