#!/usr/bin/env node
/**
 * ★★★ t201（机制六）：**验证环境一致性** ——
 *   过去 18 轮真机的结论，全都建立在「实例跑的是什么环境」上，
 *   但我们**从来没记录过模型配置** ⇒ 用户发现 web 端的抽取模型是大模型、与客户端不一致，
 *   一批「模型行为」结论（抽卡 / 归属判断 / 是否用 appendMilestones）当场失效。
 *
 * ★ 这条机制干什么：
 *   ① 读实例/profile 的**实际**模型配置（`<stateDir>/critic-config.json` 原文）；
 *   ② 打印**抽取模型**与**评审模型**（provider / model / 强度 / **来源**：配置还是回落还是默认）；
 *   ③ 与**期望环境**（`scripts/env-baseline.json`，可配）**逐项**比对；
 *   ④ 不一致 ⇒ **非零退出** + 一句话结论「**环境不一致，本轮结论不可信**」。
 *
 * ★ 为什么回落顺序必须照抄服务端（src/critic.js 的 resolveRouteExtractConfig）：
 *   抽取模型那一路的回落是「自己配的 → 二审主模型 → profile 的 card 配置 → 常量」；
 *   自己抄一份顺序 ⇒ 脚本报的「实际模型」跟实例真用的不是同一个 ⇒ 机制白做。
 *
 * 用法：
 *     node scripts/env-parity-check.mjs [--state-dir <dir>] [--baseline <file>] [--json]
 *
 * ★ 报告里要贴的那一行（本脚本会打出来，验证报告必须原样贴上）：
 *     本次模型配置：抽取 provider/model（强度 …）｜评审 provider/model（强度 …）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** 插件状态目录里的二审/抽取配置覆盖文件（服务端 src/index.js 的 CRITIC_OVERRIDE_FILE_NAME）。 */
export const CONFIG_FILE_NAME = 'critic-config.json';

/**
 * 插件的**出厂默认**（与服务端常量一致：critic.js 的 CRITIC_DEFAULT_*、client.js 的 ROUTE_EXTRACT_DEFAULT_*）。
 * ★ 来源要写清楚是「默认」—— 因为「默认」与「配置」在结论上**不是一回事**。
 */
export const BUILTIN_DEFAULTS = Object.freeze({
    extraction: Object.freeze({ provider: 'siliconflow', model: 'Qwen/Qwen3-8B', reasoningEffort: '' }),
    review: Object.freeze({ provider: 'deepseek-account', model: 'deepseek-flash', reasoningEffort: '' }),
});

const text = (value) => (typeof value === 'string' ? value.trim() : '');

/** 默认的插件状态目录（`<DSH_HOME>/storages/dsh-goal-contract`）。 */
export function defaultStateDir() {
    const home = process.env.DSH_HOME && process.env.DSH_HOME.trim() !== ''
        ? process.env.DSH_HOME.trim()
        : path.join(os.homedir(), '.dsh');
    return path.join(home, 'storages', 'dsh-goal-contract');
}

/** 读实例的模型配置原文（读不到 / 坏了 ⇒ 如实说，不猜）。 */
export function readInstanceConfig(stateDir) {
    const file = path.join(stateDir, CONFIG_FILE_NAME);
    if (!fs.existsSync(file)) {
        return { file, exists: false, broken: false, source: {}, error: '' };
    }
    try {
        const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
        const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
        return { file, exists: true, broken: false, source, error: '' };
    } catch (error) {
        return { file, exists: true, broken: true, source: {}, error: String(error?.message ?? error) };
    }
}

/**
 * 按**服务端的回落顺序**算出两路模型实际是谁 + 这个值是**从哪来的**。
 *
 * @param {any} source critic-config.json 的原文。
 * @returns {{extraction: object, review: object}}
 */
export function resolveEnvModels(source = {}) {
    const cfg = source && typeof source === 'object' && !Array.isArray(source) ? source : {};
    const route = cfg.routeExtract && typeof cfg.routeExtract === 'object' && !Array.isArray(cfg.routeExtract)
        ? cfg.routeExtract
        : {};
    const fallback = cfg.fallback && typeof cfg.fallback === 'object' && !Array.isArray(cfg.fallback)
        ? cfg.fallback
        : {};

    // —— 评审模型（= critic 那一组）——
    const reviewProvider = text(cfg.provider);
    const reviewModel = text(cfg.model);
    const review = {
        provider: reviewProvider !== '' ? reviewProvider : BUILTIN_DEFAULTS.review.provider,
        model: reviewModel !== '' ? reviewModel : BUILTIN_DEFAULTS.review.model,
        reasoningEffort: text(cfg.reasoningEffort),
        source: reviewProvider !== '' || reviewModel !== ''
            ? '配置'
            : '默认（没配 ⇒ 用出厂默认）',
    };

    // —— 抽取模型（= routeExtract 那一组；回落：自己配的 → 二审主模型 → profile card 配置 → 常量）——
    const routeProvider = text(route.provider);
    const routeModel = text(route.model);
    const hasRouteEffort = route.reasoningEffort !== undefined && route.reasoningEffort !== null;
    const extractionProvider = routeProvider !== ''
        ? routeProvider
        : (reviewProvider !== '' ? reviewProvider : (text(fallback.provider) !== '' ? text(fallback.provider) : BUILTIN_DEFAULTS.extraction.provider));
    const extractionModel = routeModel !== ''
        ? routeModel
        : (reviewModel !== '' ? reviewModel : (text(fallback.model) !== '' ? text(fallback.model) : BUILTIN_DEFAULTS.extraction.model));
    const extraction = {
        provider: extractionProvider,
        model: extractionModel,
        reasoningEffort: hasRouteEffort ? text(route.reasoningEffort) : text(fallback.reasoningEffort),
        source: routeProvider !== '' || routeModel !== ''
            ? '配置（routeExtract）'
            : (reviewProvider !== '' || reviewModel !== ''
                ? '回落二审主模型（没单独配抽取模型）'
                : (text(fallback.provider) !== '' || text(fallback.model) !== ''
                    ? '回落 profile 的 card 配置'
                    : '默认（没配 ⇒ 用出厂默认）')),
    };
    return { extraction, review };
}

/** 把一行模型写成「provider/model（强度 X）」的短句。 */
export function modelLine(one) {
    const effort = one.reasoningEffort === '' ? '默认' : one.reasoningEffort;
    return `${one.provider}/${one.model}（强度 ${effort}）`;
}

/**
 * 与基准逐项比对（**基准里没写的字段不比** —— 基准可以只钉要紧的那几项）。
 *
 * @param {{extraction: object, review: object}} actual 实际两路模型。
 * @param {any} baseline 期望环境（{extraction:{...}, review:{...}}）。
 * @returns {string[]} 差异描述（空 = 一致）。
 */
export function diffEnv(actual, baseline) {
    const problems = [];
    const base = baseline && typeof baseline === 'object' && !Array.isArray(baseline) ? baseline : {};
    for (const role of ['extraction', 'review']) {
        const expected = base[role] && typeof base[role] === 'object' && !Array.isArray(base[role]) ? base[role] : {};
        const got = actual[role] ?? {};
        for (const field of ['provider', 'model', 'reasoningEffort']) {
            if (!Object.prototype.hasOwnProperty.call(expected, field)) continue;
            const want = text(expected[field]);
            const have = text(got[field]);
            if (want === have) continue;
            problems.push(`${role}.${field}：实际「${have}」≠ 期望「${want}」`);
        }
    }
    return problems;
}

/**
 * 机制本体：读实例 + 读基准 + 比对 + 出结论。
 *
 * @param {object} options
 * @param {string} [options.stateDir] 实例状态目录。
 * @param {string} [options.baselineFile] 期望环境基准文件。
 * @returns {object} {ok, conclusion, problems, lines, actual, baseline, scanned}
 */
export function checkEnvParity({ stateDir = defaultStateDir(), baselineFile = '' } = {}) {
    const baseFile = baselineFile !== '' && baselineFile !== null
        ? path.resolve(baselineFile)
        : path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'env-baseline.json');
    const instance = readInstanceConfig(stateDir);
    let baseline = {};
    let baselineExists = true;
    if (fs.existsSync(baseFile)) {
        try {
            baseline = JSON.parse(fs.readFileSync(baseFile, 'utf8'));
        } catch (error) {
            baselineExists = false;
            baseline = { parseError: String(error?.message ?? error) };
        }
    } else {
        baselineExists = false;
    }
    const actual = resolveEnvModels(instance.source);
    const problems = [];
    if (!instance.exists) problems.push(`实例没有 ${CONFIG_FILE_NAME}（${instance.file}）—— 取的是出厂默认`);
    if (instance.broken) problems.push(`实例配置读坏了（${instance.file}：${instance.error}）—— 取的是出厂默认`);
    if (!baselineExists) problems.push(`期望环境基准文件不存在或读不了（${baseFile}）`);
    if (baselineExists) problems.push(...diffEnv(actual, baseline));
    const ok = problems.length === 0;
    const configLine = `本次模型配置：抽取 ${modelLine(actual.extraction)}｜评审 ${modelLine(actual.review)}`;
    const lines = [
        `环境一致性核对（读了 1 份实例配置：${instance.file}${instance.exists ? '' : '（不存在）'}）`,
        `  抽取模型：provider=${actual.extraction.provider}｜model=${actual.extraction.model}｜强度=${actual.extraction.reasoningEffort === '' ? '（模型默认）' : actual.extraction.reasoningEffort}｜来源=${actual.extraction.source}`,
        `  评审模型：provider=${actual.review.provider}｜model=${actual.review.model}｜强度=${actual.review.reasoningEffort === '' ? '（模型默认）' : actual.review.reasoningEffort}｜来源=${actual.review.source}`,
        configLine,
        `  期望环境基准：${baseFile}`,
        ...(problems.length === 0 ? [] : problems.map((one) => `  · ✘ ${one}`)),
    ];
    const conclusion = ok
        ? '环境一致（与基准逐项相符）—— 本轮结论可作依据。'
        : '环境不一致，本轮结论不可信。';
    return {
        ok,
        conclusion,
        problems,
        lines,
        actual,
        baseline,
        scanned: {
            configFile: instance.file,
            configExists: instance.exists,
            configBroken: instance.broken,
            baselineFile: baseFile,
            baselineExists,
            checkedFields: ['extraction.provider', 'extraction.model', 'extraction.reasoningEffort', 'review.provider', 'review.model', 'review.reasoningEffort'],
        },
    };
}

/* ══════════════════════════ CLI ══════════════════════════ */

/**
 * ★ 只在**被直接当命令跑**时走 CLI（被别的脚本 import 时只给函数 ✔）。
 *   （t199 的 close-out.mjs 要 import 这里的 checkEnvParity ⇒ 不能一 import 就跑 CLI。）
 */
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

    const result = checkEnvParity({
        stateDir: arg('state-dir', defaultStateDir()),
        baselineFile: arg('baseline', ''),
    });
    if (flag('json')) {
        console.log(JSON.stringify(result, null, 2));
    } else {
        for (const line of result.lines) console.log(line);
        console.log(result.conclusion);
    }
    process.exit(result.ok ? 0 : 1);
}
