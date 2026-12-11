#!/usr/bin/env node
/**
 * ★★★ t209（机制四 / 六接线）：**验证报告机器校验** —— 报告不合格，任务不许结单。
 *
 * ★ 为什么必须有它（t205 F3 的实证）：机制四（收口三件套）与机制六（环境一致性）
 *   写完之后**全仓零调用** —— 除了它们自己的脚本/测试/文档，没有任何地方会跑它们。
 *   t203 的测量文档自己就写着「lock/check 是读到用法之后补跑的」。
 *   **写了但没人会跑 = 机制不存在。**
 *   ⇒ 现在把「验证报告」本身变成可机器校验的东西：过了才能结单。
 *
 * ★ 三件事逐项查（缺一项就非零退出并**逐条点名**）：
 *   ① **本次模型配置**：必须有「本次模型配置：抽取 …｜评审 …」，且**与当前实际配置逐字一致**
 *      —— 用的是 `env-parity-check.mjs` 的**同一份实现**（`resolveEnvModels` / `modelLine`），
 *      不在这里另写一套回落顺序（抄一份就会与实例真用的漂开，机制白做）。
 *   ② **验证窗口结论**：必须有 lock/check 的结论行，含 **HEAD** 与「**字节有效** / 字节失效」。
 *      ★ 自己写「失效」的报告 ⇒ **直接判不合格**（它自己承认结论不可当依据）。
 *   ③ **样本先冻结**：样本类报告（提到「样本 / 标注 / 准确率」）必须有
 *      「标注先于运行」的证据 —— 样本文件的 **sha256**（64 位十六进制）或时间戳。
 *
 * 用法：
 *     node scripts/verify-report-check.mjs <报告.md> [--state-dir <dir>] [--baseline <file>] [--profile <id>] [--json]
 *     node scripts/verify-report-check.mjs --latest [--dir docs/measurements] [...]
 *
 *   ★ `--latest`：挑目录里**最新的一份报告**（按文件名日期，排除 README.md）。
 *     目录为空 / 一份报告都没有 ⇒ **退出码 0 + 打印跳过原因**（干净检出不该因此变红）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
    checkEnvParity,
    defaultStateDir,
    modelLine,
    resolveEnvModels,
} from './env-parity-check.mjs';

/** 报告里**必须**出现的那一行的标记。 */
export const REPORT_CONFIG_MARKER = '本次模型配置';

/** 「结论有效」的各种写法（人写报告时这几种都认，但**都必须带 HEAD**）。 */
const LOCK_VALID_PATTERN = /字节有效|验证结论[^\n]{0,12}有效/u;
/** 「结论失效」的写法 —— 报告自己写着失效 ⇒ 直接不合格。 */
const LOCK_STALE_PATTERN = /字节失效|验证结论[^\n]{0,12}失效/u;
/** HEAD：`HEAD abc1234` / `HEAD `abc…`` / 直接一段 40 位 sha。 */
const HEAD_PATTERN = /\bHEAD\s*`?\s*([0-9a-f]{7,40})/iu;
const BARE_SHA_PATTERN = /\b([0-9a-f]{40})\b/u;
/** 样本冻结证据：sha256（64 位十六进制）。 */
const SHA256_PATTERN = /\b[0-9a-f]{64}\b/u;
/** 样本类报告的判定词（命中 ≥2 个即算「样本类」）。 */
const SAMPLE_MARKERS = ['样本', '标注', '准确率'];

/**
 * 去掉行内 Markdown 记号（`…` / **…** / 首尾空白）—— 只剥**排版**，不动内容。
 *
 * ★ 为什么需要：真实报告常写成 `` `抽取 …｜评审 …` `` 或 `**抽取 …**`，
 *   不剥的话比较时会把反引号当成内容的一部分 ⇒ 明明一致却报「不符」。
 *
 * @param {string} value 原始片段。
 * @returns {string}
 */
function stripInlineMarkup(value) {
    return String(value ?? '')
        .replace(/[`*_~]+/gu, '')
        .trim();
}

/**
 * 把报告里的模型配置行解析出来（`抽取 a/b（强度 x）｜评审 c/d（强度 y）`）。
 *
 * ★ 为什么允许「值在标记的下面一两行」：真实报告常把标记写成小标题、
 *   值另起一行（t203 那份就是）。但只要**值本身**在，内容校验一样严 ——
 *   放宽的只是排版，不是内容。
 *
 * @param {string} text 报告全文。
 * @returns {{found: boolean, raw: string, extraction: string, review: string, lineNo: number}}
 */
export function parseConfigLine(text) {
    const lines = String(text ?? '').split(/\r?\n/u);
    const markerAt = lines.findIndex((one) => one.includes(REPORT_CONFIG_MARKER));
    if (markerAt < 0) return { found: false, raw: '', extraction: '', review: '', lineNo: 0 };
    // 值可能与标记同一行，也可能在其后 1~2 行（排版差异）。
    for (let at = markerAt; at <= Math.min(markerAt + 2, lines.length - 1); at += 1) {
        const line = lines[at];
        const hit = line.match(/抽取\s*(.+?)\s*｜\s*评审\s*(.+?)\s*$/u);
        if (hit !== null) {
            const extraction = stripInlineMarkup(hit[1]);
            const review = stripInlineMarkup(hit[2]);
            return {
                found: true,
                raw: `${extraction}｜${review}`,
                extraction,
                review,
                lineNo: at + 1,
            };
        }
    }
    return { found: false, raw: '', extraction: '', review: '', lineNo: markerAt + 1 };
}

/**
 * 判定一份报告是不是**样本类**（提到样本 / 标注 / 准确率里的至少两个）。
 *
 * @param {string} text 报告全文。
 * @returns {{sample: boolean, markers: string[]}}
 */
export function detectSampleReport(text) {
    const source = String(text ?? '');
    const markers = SAMPLE_MARKERS.filter((one) => source.includes(one));
    return { sample: markers.length >= 2, markers };
}

/**
 * 校验一份报告（**纯函数**：不进文件系统、不调模型，好写用例）。
 *
 * @param {{text: string, actual: {extraction: object, review: object}, file?: string}} input
 * @returns {{ok: boolean, problems: string[], lines: string[], conclusion: string, parsed: object}}
 */
export function checkReportText({ text, actual, file = '' }) {
    const source = String(text ?? '');
    const problems = [];
    const lines = [];
    // ① 本次模型配置行（且与实际一致）
    const parsed = parseConfigLine(source);
    if (!parsed.found) {
        problems.push(`缺「${REPORT_CONFIG_MARKER}：抽取 …｜评审 …」这一行（环境没记 ⇒ 结论无从判断能不能信）`);
    } else {
        const wantExtraction = modelLine(actual.extraction);
        const wantReview = modelLine(actual.review);
        if (parsed.extraction !== wantExtraction) {
            problems.push(`模型配置不符（**抽取**）：报告写「${parsed.extraction}」，实例实际是「${wantExtraction}」`);
        }
        if (parsed.review !== wantReview) {
            problems.push(`模型配置不符（**评审**）：报告写「${parsed.review}」，实例实际是「${wantReview}」`);
        }
        lines.push(`  · 模型配置行（第 ${parsed.lineNo} 行）：${parsed.raw}`);
    }
    // ② 验证窗口结论（含 HEAD + 字节有效/失效）
    const head = source.match(HEAD_PATTERN) ?? source.match(BARE_SHA_PATTERN);
    const hasValid = LOCK_VALID_PATTERN.test(source);
    const hasStale = LOCK_STALE_PATTERN.test(source);
    if (head === null) {
        problems.push('缺 lock/check 的结论行里的 **HEAD**（没有 HEAD 就说不清验的是哪一份字节）');
    }
    if (hasStale) {
        problems.push('报告自己写着**结论失效**（字节失效）—— 这份结论不能当通过依据');
    } else if (!hasValid) {
        problems.push('缺 lock/check 的结论行（要有「字节有效 / 验证结论有效」这样的字样）');
    }
    if (head !== null && hasValid && !hasStale) {
        lines.push(`  · 窗口结论：HEAD ${String(head[1]).slice(0, 12)}｜有效`);
    }
    // ③ 样本类报告必须有「标注先于运行」的证据
    const sample = detectSampleReport(source);
    if (sample.sample) {
        const hasSha = SHA256_PATTERN.test(source);
        const hasFreezeWording = /标注先于运行|先写死[、，]?\s*后跑|先冻结|跑完后复核[^\n]{0,4}未变/u.test(source);
        if (!hasSha && !hasFreezeWording) {
            problems.push(`样本类报告（命中 ${sample.markers.join(' / ')}）缺「标注先于运行」的证据（样本文件 sha256 或时间戳）`);
        } else {
            lines.push(`  · 样本冻结证据：${hasSha ? 'sha256' : '时间戳/措辞'}（${sample.markers.join(' / ')}）`);
        }
    }
    const ok = problems.length === 0;
    return {
        ok,
        problems,
        lines,
        parsed,
        sample,
        conclusion: ok
            ? `报告校验通过${file === '' ? '' : `（${file}）`}：模型配置行、窗口结论、样本冻结三项齐全。`
            : `**报告不合格**（${problems.length} 项）—— 这份报告不许结单。`,
    };
}

/**
 * 校验一份报告文件（读文件 → 读实例环境 → 调纯函数）。
 *
 * @param {{file: string, stateDir?: string, baselineFile?: string, profile?: string, allowSkipWithoutInstance?: boolean}} input
 *        `allowSkipWithoutInstance`：**只有 CI 的 `--latest` 用**（干净检出里没有实例配置 ⇒
 *        没法核对「报告里的模型配置行」⇒ 跳过并打印原因，而不是把 CI 判红）。
 *        给了具体文件就必须硬校验（本机跑 `check:report <报告.md>` 是硬门）。
 * @returns {object} checkReportText 的返回值 + env 信息。
 */
export function checkReportFile({
    file,
    stateDir = defaultStateDir(),
    baselineFile = '',
    profile = '',
    allowSkipWithoutInstance = false,
} = {}) {
    const full = path.resolve(file);
    if (!fs.existsSync(full)) {
        return {
            ok: false,
            problems: [`报告文件不存在：${full}`],
            lines: [],
            conclusion: '**报告不合格**（文件不存在）—— 这份报告不许结单。',
            env: null,
            file: full,
        };
    }
    const text = fs.readFileSync(full, 'utf8');
    const env = checkEnvParity({ stateDir, baselineFile, profile });
    // ★ 干净检出（CI）里没有实例配置 ⇒ 「与实际配置一致」这一项**无从核对**。
    //   这时跳过比判红诚实：判红等于让每一台没配过插件的机器永远红，
    //   而那个红与报告质量无关（正是 t205 F3 说的「机制变成噪音」）。
    if (allowSkipWithoutInstance && env.scanned?.configExists !== true) {
        return {
            ok: true,
            skipped: true,
            skipReason: `干净检出里没有实例配置（${env.scanned?.configFile ?? '（未知）'}）⇒ 无法核对「本次模型配置」那一行；本地跑 check:report <报告.md> 才是硬门。`,
            problems: [],
            lines: [`报告校验：跳过（${full}）`],
            conclusion: '报告校验：跳过（没有实例配置，无从核对模型配置行）—— 不算失败。',
            env,
            file: full,
        };
    }
    const actual = env.actual ?? resolveEnvModels({});
    const checked = checkReportText({ text, actual, file: full });
    const lines = [
        `报告校验：${full}`,
        `  扫了 ${text.split(/\r?\n/u).length} 行｜实例配置：${env.scanned?.configFile ?? '（未知）'}`,
        ...(env.scanned?.profile ? [`  实例 profile：${env.scanned.profile}`] : []),
        ...checked.lines,
        ...checked.problems.map((one) => `  · ✘ ${one}`),
    ];
    return { ...checked, lines, env, file: full };
}

/**
 * 挑目录里**最新的一份报告**（按文件名日期，排除 README.md）。
 *
 * @param {string} dir 目录（相对仓库根或绝对路径）。
 * @returns {string|null} 最新报告的绝对路径；没有则 null。
 */
export function latestReport(dir) {
    const full = path.resolve(dir);
    if (!fs.existsSync(full)) return null;
    const names = fs.readdirSync(full)
        .filter((one) => one.endsWith('.md'))
        .filter((one) => one.toLowerCase() !== 'readme.md')
        .filter((one) => /^\d{4}-\d{2}-\d{2}-/u.test(one));
    if (names.length === 0) return null;
    names.sort();
    return path.join(full, names[names.length - 1]);
}

/* ══════════════════════════ CLI ══════════════════════════ */

function isMainModule() {
    const entry = process.argv[1];
    if (typeof entry !== 'string' || entry === '') return false;
    try {
        return pathToFileURL(path.resolve(entry)).href === import.meta.url;
    } catch {
        return false;
    }
}

if (isMainModule()) {
    const argv = process.argv.slice(2);
    const arg = (name, fallback = '') => {
        const at = argv.indexOf(`--${name}`);
        return at >= 0 && at + 1 < argv.length ? argv[at + 1] : fallback;
    };
    const flag = (name) => argv.includes(`--${name}`);
    const json = flag('json');

    const target = flag('latest')
        ? latestReport(arg('dir', path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'measurements')))
        : (argv.find((one) => !one.startsWith('--') && argv[argv.indexOf(one) - 1] !== '--dir'
            && argv[argv.indexOf(one) - 1] !== '--state-dir'
            && argv[argv.indexOf(one) - 1] !== '--baseline'
            && argv[argv.indexOf(one) - 1] !== '--profile') ?? '');

    if (flag('latest') && target === null) {
        // ★ 干净检出 / 还没有任何报告 ⇒ **不算失败**，但必须说清为什么跳过。
        console.log('报告校验：跳过（docs/measurements 里还没有任何 `<日期>-<主题>.md` 报告）');
        console.log('跳过的原因：没有可校验的报告 —— 干净检出不该因此变红；一旦写了第一份报告，这条检查就会开始管它。');
        process.exit(0);
    }
    if (target === '' || target === null) {
        console.error('用法：node scripts/verify-report-check.mjs <报告.md> | --latest [--dir docs/measurements]');
        process.exit(2);
    }
    const result = checkReportFile({
        file: target,
        stateDir: arg('state-dir', defaultStateDir()),
        baselineFile: arg('baseline', ''),
        profile: arg('profile', ''),
        // ★ 只有 --latest（CI 那条路）允许「没有实例配置就跳过」；点名一份文件时永远硬校验。
        allowSkipWithoutInstance: flag('latest'),
    });
    if (json) {
        console.log(JSON.stringify(result, null, 2));
    } else {
        for (const line of result.lines) console.log(line);
        console.log(result.conclusion);
    }
    process.exit(result.ok ? 0 : 1);
}
