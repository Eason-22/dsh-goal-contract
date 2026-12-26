#!/usr/bin/env node
/**
 * ★★★ t209（机制四 / 六接线）：**验证报告校验的自证演练** ——
 *   证明「坏报告必红、好报告必绿」是真的，而不是「看起来会拦」。
 *
 * ★ 为什么要演练（AGENTS.md §15：每条机制必须带一条「故意改坏 ⇒ 必红」的用例）：
 *   一道只会红的脚本没用（可能恒红），一道只会绿的脚本更没用（形同虚设）。
 *   ⇒ 造 **六份坏报告**（缺模型配置行 / 模型配置不符 / 缺 lock 结论 / 样本缺冻结证据 /
 *     声称通过但字节失效 / 自相矛盾）+ **两份应当放行的报告**
 *     （声称通过且有效；如实记录失败但没有声称通过），逐个跑**真实子进程**看真实退出码。
 *   ★ t222 的关键场景：**诚实记录失败不许让 CI 变红**（否则下一个人会学「别写失效」）。
 *     所以 ③「如实记录失败」必须是 **exit 0 + 输出注明「记录性报告，不作为通过依据」**。
 *   另演 **F5 的 profile 分档**：档位对不上时，输出里必须能看出**是哪一侧**。
 *
 * ★ 全部在**临时目录**里造（不碰真实例、不碰真基准、不碰真报告）——
 *   演练要故意把东西弄坏，在真仓里做就是自伤。
 *   为什么必须自带基准与实例：本机真值钉进演练，换台机器就假红。
 *
 * 用法：
 *     node scripts/verify-report-drill.mjs [--keep]
 *
 * 退出码：0 = 全部符合预期；1 = 有场景不符合预期（机制坏了）；
 *         2 = 演练自己跑不起来（环境问题）。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSandboxOnce } from '../test/_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({
    kind: 'test',
    owner: 'dsh-goal-contract',
    label: 'scripts/verify-report-drill.mjs',
});

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHECK_REPORT = path.join(HERE, 'verify-report-check.mjs');
const CHECK_ENV = path.join(HERE, 'env-parity-check.mjs');
const KEEP = process.argv.includes('--keep');

/** 演练里固定的模型配置（与任何机器无关 —— 演练自带）。 */
const EXTRACTION = { provider: 'extraction-provider', model: 'small-model', reasoningEffort: 'low' };
const REVIEW = { provider: 'review-provider', model: 'big-model', reasoningEffort: 'low' };
/** 一份报告里正确的那一行。 */
const GOOD_LINE = `本次模型配置：抽取 ${EXTRACTION.provider}/${EXTRACTION.model}（强度 ${EXTRACTION.reasoningEffort}）｜评审 ${REVIEW.provider}/${REVIEW.model}（强度 ${REVIEW.reasoningEffort}）`;

/**
 * 跑一个脚本子进程（真实退出码 + 合并输出）。
 *
 * ★ `DSH_PROFILE` 一律清空：演练自己用 `--profile` 控制档位，
 *   否则本机环境变量会把「认不出 profile」的场景悄悄变成「认得出」。
 *
 * @param {string} script 脚本绝对路径。
 * @param {string[]} args 参数。
 * @returns {{code: number, out: string}}
 */
function run(script, args) {
    try {
        const out = execFileSync(process.execPath, [script, ...args], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
            env: { ...process.env, DSH_PROFILE: '' },
        });
        return { code: 0, out: String(out) };
    } catch (error) {
        return {
            code: Number(error?.status ?? 1),
            out: `${String(error?.stdout ?? '')}${String(error?.stderr ?? '')}`,
        };
    }
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-report-drill-'));
const results = [];
let failed = 0;

/**
 * 记一条场景读数。
 *
 * @param {string} name 场景名。
 * @param {boolean} ok 是否符合预期。
 * @param {string} detail 读数摘要。
 * @returns {void}
 */
function record(name, ok, detail) {
    results.push({ name, ok, detail });
    if (!ok) failed += 1;
}

try {
    // ── 造一个「实例」：状态目录在 profiles/<id>/ 下（这样 profile 能认出来）──
    const makeInstance = (profileId, config) => {
        const stateDir = path.join(root, 'profiles', profileId, 'storages', 'dsh-goal-contract');
        fs.mkdirSync(stateDir, { recursive: true });
        fs.writeFileSync(path.join(stateDir, 'critic-config.json'), JSON.stringify(config, null, 2), 'utf8');
        return stateDir;
    };
    const desktopState = makeInstance('desktop', {
        provider: REVIEW.provider,
        model: REVIEW.model,
        reasoningEffort: REVIEW.reasoningEffort,
        routeExtract: { provider: EXTRACTION.provider, model: EXTRACTION.model, reasoningEffort: EXTRACTION.reasoningEffort },
    });

    // ── 基准：**分档**（desktop 与实例一致；web 故意不同 ⇒ 演「档位拿错」）──
    const baselineFile = path.join(root, 'env-baseline.json');
    fs.writeFileSync(baselineFile, JSON.stringify({
        note: '演练用基准',
        default: 'desktop',
        profiles: {
            desktop: { extraction: EXTRACTION, review: REVIEW },
            web: {
                extraction: { provider: 'web-extraction', model: 'web-small', reasoningEffort: 'low' },
                review: { provider: 'web-review', model: 'web-big', reasoningEffort: 'low' },
            },
        },
    }, null, 2), 'utf8');

    // ── 报告素材（好报告 / 四份坏报告）──
    const FROZEN = '样本文件 sha256 8b8378d5981285ab35d6238c5d901a6af2094e4ef2f63e25218ce53ad09efa1e';
    const LOCK_OK = '验证窗口已锁：HEAD fa644c964e90｜2026-12-11T15:57:38.517Z｜演练';
    const LOCK_CHECK_OK = '收口结论：验证结论**有效**（窗口内仓库没被动过）。';
    const report = (lines) => `# 演练报告\n\n${lines.join('\n')}\n`;
    // ★ t222：好报告必须**明说整轮通过**（只写「字节有效」不算声称通过，走的是中性那条路）。
    const goodFile = path.join(root, 'good.md');
    fs.writeFileSync(goodFile, report([
        `- ${GOOD_LINE}`,
        `- ${LOCK_OK}`,
        `- ${LOCK_CHECK_OK}`,
        `- 样本：25 句，标注先于运行；${FROZEN}（跑完后复核未变）`,
        '- 最终结论：验证通过（窗口字节有效、模型配置一致、样本已冻结）。',
    ]), 'utf8');
    const noConfigFile = path.join(root, 'no-config.md');
    fs.writeFileSync(noConfigFile, report([`- ${LOCK_OK}`, `- ${LOCK_CHECK_OK}`, `- 样本：${FROZEN}`]), 'utf8');
    const badConfigFile = path.join(root, 'bad-config.md');
    fs.writeFileSync(badConfigFile, report([
        `- 本次模型配置：抽取 ${EXTRACTION.provider}/${EXTRACTION.model}（强度 low）｜评审 someone-else/another-model（强度 high）`,
        `- ${LOCK_OK}`,
        `- ${LOCK_CHECK_OK}`,
        `- 样本：${FROZEN}`,
    ]), 'utf8');
    const noLockFile = path.join(root, 'no-lock.md');
    fs.writeFileSync(noLockFile, report([`- ${GOOD_LINE}`, `- 样本：${FROZEN}`]), 'utf8');
    // ② 声称通过、但窗口写着「字节失效」⇒ 必须红（不能拿失效证据结单）。
    const claimStaleFile = path.join(root, 'claim-stale.md');
    fs.writeFileSync(claimStaleFile, report([
        `- ${GOOD_LINE}`,
        `- ${LOCK_OK}`,
        '- 收口结论：**字节失效**（窗口内工作区内容变了）',
        `- 样本：${FROZEN}`,
        '- 最终结论：验证通过（本轮全部验收项都过了）。',
    ]), 'utf8');
    // ③ 如实记录失败（**没有**声称通过）⇒ 必须放行，并注明「记录性报告，不作为通过依据」。
    const recordFile = path.join(root, 'record-only.md');
    fs.writeFileSync(recordFile, report([
        `- ${GOOD_LINE}`,
        `- ${LOCK_OK}`,
        '- 收口结论：**字节失效**（窗口内工作区内容变了）',
        '- 本轮不能作为整窗通过依据，需在并行单落地后重跑。',
        `- 样本：${FROZEN}`,
    ]), 'utf8');
    // ④ 自相矛盾：同一份报告里既写着通过、又写着失效（且没有把它标成记录性报告）⇒ 必须红。
    const contradictionFile = path.join(root, 'contradiction.md');
    fs.writeFileSync(contradictionFile, report([
        `- ${GOOD_LINE}`,
        `- ${LOCK_OK}`,
        '- 结论：**通过**，但字节失效（既说通过又说失效，且没有标成记录性报告）。',
        `- 样本：${FROZEN}`,
    ]), 'utf8');
    // ★ 样本类报告，但**没有**「标注先于运行」的证据（既无 sha256，也无冻结措辞）。
    const noFreezeFile = path.join(root, 'no-freeze.md');
    fs.writeFileSync(noFreezeFile, report([
        `- ${GOOD_LINE}`,
        `- ${LOCK_OK}`,
        `- ${LOCK_CHECK_OK}`,
        // ★ 注意：正文里**不许**出现「标注先于运行」这几个字 —— 否则校验器会认为证据就在文里
        //   （这正是「造坏样本时要小心别把证据一起写进去」的坑）。
        '- 样本：25 句；准确率 78.9%；标注口径：一个不了解实现的人看完这句话判它挂哪条',
    ]), 'utf8');

    const check = (file, extra = []) => run(CHECK_REPORT, [file, '--state-dir', desktopState, '--baseline', baselineFile, '--profile', 'desktop', ...extra]);
    const tail = (one) => one.out.trim().split('\n').slice(-1)[0] ?? '';

    // ① 声称通过且字节有效 ⇒ 必须绿（且输出里看得见「声称整轮通过」）
    const good = check(goodFile);
    record(
        '① 声称通过且有效 ⇒ 绿',
        good.code === 0 && good.out.includes('报告校验通过') && good.out.includes('声称整轮通过'),
        `退出码 ${good.code}｜${tail(good)}`,
    );

    // ② 声称通过但字节失效 ⇒ 必须红（不能拿失效证据结单）
    const claimStale = check(claimStaleFile);
    record(
        '② 声称通过但字节失效 ⇒ 红（自相矛盾）',
        claimStale.code !== 0 && claimStale.out.includes('自相矛盾'),
        `退出码 ${claimStale.code}｜${tail(claimStale)}`,
    );

    // ③ 如实记录失败（没有声称通过）⇒ 必须绿 + 注明「记录性报告，不作为通过依据」
    const recordOnly = check(recordFile);
    record(
        '③ 如实记录失败 ⇒ 绿 + 注明记录性报告',
        recordOnly.code === 0 && recordOnly.out.includes('记录性报告，不作为通过依据'),
        `退出码 ${recordOnly.code}｜${tail(recordOnly)}`,
    );

    // ④ 自相矛盾（既说通过又说失效）⇒ 必须红
    const contradiction = check(contradictionFile);
    record(
        '④ 自相矛盾 ⇒ 红',
        contradiction.code !== 0 && contradiction.out.includes('自相矛盾'),
        `退出码 ${contradiction.code}｜${tail(contradiction)}`,
    );

    // ② 缺模型配置行 ⇒ 必须红并点名
    const noConfig = check(noConfigFile);
    record(
        '缺模型配置行 ⇒ 红（点名）',
        noConfig.code !== 0 && noConfig.out.includes('本次模型配置'),
        `退出码 ${noConfig.code}｜${tail(noConfig)}`,
    );

    // ③ 模型配置不符 ⇒ 必须红并点出哪一路不符
    const badConfig = check(badConfigFile);
    record(
        '模型配置不符 ⇒ 红（点名评审那一路）',
        badConfig.code !== 0 && badConfig.out.includes('模型配置不符（**评审**）'),
        `退出码 ${badConfig.code}｜${tail(badConfig)}`,
    );

    // ④ 缺 lock 结论 ⇒ 必须红（HEAD 与「有效」两者都不能缺）
    const noLock = check(noLockFile);
    record(
        '缺 lock 结论 ⇒ 红（点名）',
        noLock.code !== 0 && (noLock.out.includes('HEAD') || noLock.out.includes('字节有效')),
        `退出码 ${noLock.code}｜${tail(noLock)}`,
    );

    // ⑤b 样本类报告缺「标注先于运行」的证据 ⇒ 必须红并点名
    const noFreeze = check(noFreezeFile);
    record(
        '样本类缺「标注先于运行」证据 ⇒ 红（点名）',
        noFreeze.code !== 0 && noFreeze.out.includes('标注先于运行'),
        `退出码 ${noFreeze.code}｜${tail(noFreeze)}`,
    );

    // ⑥ F5：档位拿错（实例 desktop，却按 web 那档比）⇒ 红，且要说清是哪一侧
    const wrongTier = run(CHECK_ENV, ['--state-dir', desktopState, '--baseline', baselineFile, '--profile', 'web']);
    const namesBothSides = wrongTier.out.includes('基线侧') && wrongTier.out.includes('实例侧');
    record(
        'F5 档位拿错 ⇒ 红且指出哪一侧',
        wrongTier.code !== 0 && namesBothSides,
        `退出码 ${wrongTier.code}｜${tail(wrongTier)}`,
    );

    // ⑦ F5：基准里没有这个 profile ⇒ 红，且点名现有档位（不是含糊的「不一致」）
    const noTier = run(CHECK_ENV, ['--state-dir', desktopState, '--baseline', baselineFile, '--profile', 'nosuch']);
    record(
        'F5 基准缺这一档 ⇒ 红且列出现有档位',
        noTier.code !== 0 && noTier.out.includes('nosuch') && noTier.out.includes('desktop'),
        `退出码 ${noTier.code}｜${tail(noTier)}`,
    );

    // ⑧ 干净检出：有报告但**没有实例配置** ⇒ --latest 跳过（不是失败）
    const cleanState = path.join(root, 'clean-state');
    fs.mkdirSync(cleanState, { recursive: true });
    const cleanDir = path.join(root, 'clean-measurements');
    fs.mkdirSync(cleanDir, { recursive: true });
    fs.copyFileSync(goodFile, path.join(cleanDir, '2026-12-12-clean-checkout.md'));
    const cleanSkip = run(CHECK_REPORT, [
        '--latest', '--dir', cleanDir, '--state-dir', cleanState, '--baseline', baselineFile, '--profile', 'desktop',
    ]);
    record(
        '干净检出（无实例配置）⇒ --latest 跳过但不是失败',
        cleanSkip.code === 0 && cleanSkip.out.includes('跳过'),
        `退出码 ${cleanSkip.code}｜${tail(cleanSkip)}`,
    );

    // ⑨ --latest 在没有报告的目录里 ⇒ 跳过（退出码 0 + 打印原因）
    const emptyDir = path.join(root, 'empty-measurements');
    fs.mkdirSync(emptyDir, { recursive: true });
    const skipped = run(CHECK_REPORT, ['--latest', '--dir', emptyDir]);
    record(
        '干净目录 ⇒ 跳过但不是失败（打印原因）',
        skipped.code === 0 && skipped.out.includes('跳过'),
        `退出码 ${skipped.code}｜${tail(skipped)}`,
    );
} catch (error) {
    console.error(`演练自己跑不起来（环境问题，不是机制坏了）：${error?.message ?? error}`);
    if (!KEEP) fs.rmSync(root, { recursive: true, force: true });
    process.exit(2);
}

console.log(`演练目录：${root}`);
for (const one of results) {
    console.log(`  ${one.ok ? '✔' : '✘'} ${one.name}（${one.detail}）`);
}
if (!KEEP) fs.rmSync(root, { recursive: true, force: true });
console.log(failed === 0
    ? `演练结论：报告校验**真会拦**（${results.length} 个场景全过）。`
    : `演练结论：**${failed} 个场景不符合预期** —— 报告校验坏了。`);
process.exit(failed === 0 ? 0 : 1);
