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
 * ★★ t209（F5）：每条差异都要**指出是哪一侧** ——
 *   旧口径只报「实际「A」≠ 期望「B」」，换一台机器就红，而且**指不出是哪边不对**
 *   （是基线钉死了别人机器的真值？还是实例真跑歪了？）。
 *   现在每条都带 `基线侧（profile=…）` 与 `实例侧`，并带上档位归属 ⇒ 一眼看出发散在哪边。
 *
 * @param {{extraction: object, review: object}} actual 实际两路模型。
 * @param {any} baseline 期望环境（{extraction:{...}, review:{...}}）。
 * @param {{profileId?: string, baselineProfile?: string}} [side] 两侧的档位标识（用于指认哪一侧）。
 * @returns {string[]} 差异描述（空 = 一致）。
 */
export function diffEnv(actual, baseline, side = {}) {
    const problems = [];
    const base = baseline && typeof baseline === 'object' && !Array.isArray(baseline) ? baseline : {};
    const baselineProfile = text(side.baselineProfile) !== '' ? `profile=${side.baselineProfile}` : '扁平基准';
    const instanceProfile = text(side.profileId) !== '' ? `profile=${side.profileId}` : 'profile 认不出';
    for (const role of ['extraction', 'review']) {
        const expected = base[role] && typeof base[role] === 'object' && !Array.isArray(base[role]) ? base[role] : {};
        const got = actual[role] ?? {};
        for (const field of ['provider', 'model', 'reasoningEffort']) {
            if (!Object.prototype.hasOwnProperty.call(expected, field)) continue;
            const want = text(expected[field]);
            const have = text(got[field]);
            if (want === have) continue;
            problems.push(
                `${role}.${field}：**基线侧**（${baselineProfile}）「${want}」 ≠ **实例侧**（${instanceProfile}）「${have}」`
                + ` —— ${side.baselineProfile !== '' && side.profileId !== '' && side.baselineProfile !== side.profileId
                    ? `两边档位不同（基线拿的是 ${side.baselineProfile} 这档，实例是 ${side.profileId}）⇒ 先确认基线档位对不对`
                    : '档位相同 ⇒ 差在**实例侧**（实例真跑的环境与基准不一致）'}`,
            );
        }
    }
    return problems;
}

/**
 * 从状态目录 / 环境变量 / 显式参数里认出**实例是哪个 profile**。
 *
 * ★ 为什么要认：F5 的病根是「基准钉死本机真值」—— 换机器（web 托管实例用的是另一个
 *   profile）就必红，而且指不出是哪一侧。认出来之后，基准可以**按 profile 分档**，
 *   两边对不上时能直接说「基线的 desktop 这档 ≠ 实例的 web 这档」。
 *
 * @param {{stateDir?: string, explicit?: string}} input
 * @returns {{id: string, source: string}}
 */
export function detectProfile({ stateDir = '', explicit = '' } = {}) {
    const said = text(explicit);
    if (said !== '') return { id: said, source: '--profile' };
    const env = text(process.env.DSH_PROFILE);
    if (env !== '') return { id: env, source: 'DSH_PROFILE' };
    // `~/.dsh/profiles/<id>/storages/…` ⇒ 取 <id>
    const hit = String(stateDir ?? '').replace(/\\/gu, '/').match(/\/profiles\/([^/]+)\//u);
    if (hit !== null) return { id: hit[1], source: '状态目录路径' };
    return { id: '', source: '认不出（既没 --profile，状态目录也不在 profiles/<id>/ 下）' };
}

/**
 * 从基准文件里选出**这个 profile 的那一档**（兼容老的扁平形状）。
 *
 * ★ 两种形状都吃：
 *   · 新：`{ profiles: { desktop: {extraction,review}, web: {...} }, default: 'desktop' }`
 *   · 老：`{ extraction: {...}, review: {...} }`（= 不分档，等价于只有一档）
 *
 * @param {any} baseline 基准原文。
 * @param {string} profileId 实例 profile。
 * @returns {{tier: 'profiles'|'flat', selected: any, profileId: string, available: string[], problem: string}}
 */
export function selectBaselineTier(baseline, profileId = '') {
    const base = baseline && typeof baseline === 'object' && !Array.isArray(baseline) ? baseline : {};
    const profiles = base.profiles && typeof base.profiles === 'object' && !Array.isArray(base.profiles)
        ? base.profiles
        : null;
    if (profiles === null) {
        // 老形状：整份就是一个档位。
        return {
            tier: 'flat',
            selected: base,
            profileId: '',
            available: [],
            problem: '',
        };
    }
    const available = Object.keys(profiles);
    const wanted = text(profileId);
    if (wanted !== '' && Object.prototype.hasOwnProperty.call(profiles, wanted)) {
        return { tier: 'profiles', selected: profiles[wanted], profileId: wanted, available, problem: '' };
    }
    const fallbackId = text(base.default);
    // ★★ 只在**实例 profile 认不出来**时才用 default。
    //   认得出来但基准里没有这一档 ⇒ 必须报出来（否则「换台机器」会被悄悄当成 desktop
    //   去比，正是 F5 要修的那个坑：必红/必绿都指不出是哪一侧）。
    if (wanted === '' && fallbackId !== '' && Object.prototype.hasOwnProperty.call(profiles, fallbackId)) {
        return {
            tier: 'profiles',
            selected: profiles[fallbackId],
            profileId: fallbackId,
            available,
            problem: `实例 profile 认不出 ⇒ 按基准里的 default（${fallbackId}）比；本机若不是这一档，结论请写明适用 profile`,
        };
    }
    return {
        tier: 'profiles',
        selected: null,
        profileId: wanted,
        available,
        problem: `基准里没有 profile「${wanted === '' ? '（认不出）' : wanted}」这一档（现有：${available.join(' / ')}）—— 请补这一档，或确认实例该用哪一档`,
    };
}

/**
 * 机制本体：读实例 + 读基准 + 比对 + 出结论。
 *
 * @param {object} options
 * @param {string} [options.stateDir] 实例状态目录。
 * @param {string} [options.baselineFile] 期望环境基准文件。
 * @returns {object} {ok, conclusion, problems, lines, actual, baseline, scanned}
 */
export function checkEnvParity({ stateDir = defaultStateDir(), baselineFile = '', profile = '' } = {}) {
    const baseFile = baselineFile !== '' && baselineFile !== null
        ? path.resolve(baselineFile)
        : path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'env-baseline.json');
    const instance = readInstanceConfig(stateDir);
    // ★★ t209（F5）：先认出实例是**哪个 profile** —— 基准按 profile 分档要靠它。
    const profileInfo = detectProfile({ stateDir, explicit: profile });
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
    // ★★ t209（F5）：**按 profile 选档**，再逐项比 —— 每条差异都带「基线侧 / 实例侧」。
    const tier = selectBaselineTier(baseline, profileInfo.id);
    if (baselineExists && tier.problem !== '') problems.push(tier.problem);
    if (baselineExists && tier.selected !== null) {
        problems.push(...diffEnv(actual, tier.selected, {
            profileId: tier.tier === 'profiles' ? profileInfo.id : '',
            baselineProfile: tier.tier === 'profiles' ? tier.profileId : '',
        }));
    }
    const ok = problems.length === 0;
    const configLine = `本次模型配置：抽取 ${modelLine(actual.extraction)}｜评审 ${modelLine(actual.review)}`;
    const lines = [
        `环境一致性核对（读了 1 份实例配置：${instance.file}${instance.exists ? '' : '（不存在）'}）`,
        `  抽取模型：provider=${actual.extraction.provider}｜model=${actual.extraction.model}｜强度=${actual.extraction.reasoningEffort === '' ? '（模型默认）' : actual.extraction.reasoningEffort}｜来源=${actual.extraction.source}`,
        `  评审模型：provider=${actual.review.provider}｜model=${actual.review.model}｜强度=${actual.review.reasoningEffort === '' ? '（模型默认）' : actual.review.reasoningEffort}｜来源=${actual.review.source}`,
        configLine,
        `  实例 profile：${profileInfo.id === '' ? `认不出（${profileInfo.source}）` : `${profileInfo.id}（来自 ${profileInfo.source}）`}`,
        `  期望环境基准：${baseFile}（${
            tier.tier === 'flat'
                ? '扁平基准：不分档'
                : `分档基准：用「${tier.profileId}」这一档，现有 ${tier.available.join(' / ')}`
        }）`,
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
            profile: profileInfo.id,
            profileSource: profileInfo.source,
            baselineTier: tier.tier,
            baselineProfile: tier.profileId,
            baselineTiers: tier.available,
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
        profile: arg('profile', ''),
    });
    if (flag('json')) {
        console.log(JSON.stringify(result, null, 2));
    } else {
        for (const line of result.lines) console.log(line);
        console.log(result.conclusion);
    }
    process.exit(result.ok ? 0 : 1);
}
