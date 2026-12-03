#!/usr/bin/env node
/**
 * 空转哨兵 · 盲测跑分器
 *
 * ★ 为什么要有这个文件：单测只证明「代码按写的跑」，证明不了「模型判得准」。
 *   要证明判得准，必须有**对照组**：几个「该停」的场景 + 几个「不该停」的场景，
 *   场景里不写答案，看模型判出来的和期望对不对得上。
 *
 * 用法（三选一）：
 *   node scripts/idle-blind.mjs --list            只列出场景与期望（不调模型）
 *   node scripts/idle-blind.mjs --stub            用固定输出跑一遍，验证跑分器本身没坏
 *   node scripts/idle-blind.mjs --provider <名字> --model <名字> [--repeat 2]
 *                                                 真跑：用给定 provider/model 逐场景调模型
 *
 * ★ 真跑要能拿到 llm：本脚本不自己造 provider，它要求调用方传入一个
 *   `streamChat({system, messages, provider, model})` —— 见文件末尾的 hook。
 *   拿不到就明确报错退出，**绝不静默降级成假结果**（那是自欺）。
 */

import {
    judgeIdleTurn, IDLE_STOP_MESSAGE,
    IDLE_BLIND_SCENARIOS as SCENARIOS,
    scoreIdleBlindRow, formatIdleBlindTable as formatTable,
} from '../src/idle-guard.js';


/** 兼容旧名：打分直接复用源码里的同名实现。 */
export const scoreRow = scoreIdleBlindRow;

async function main(argv) {
    const arg = (name, dflt = '') => {
        const i = argv.indexOf('--' + name);
        return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
    };
    if (argv.includes('--list')) {
        console.log(SCENARIOS.map((s) => `${s.id}  期望=${s.expect === 'stop' ? '停' : '不停'}  ${s.lastAssistantText}`).join('\n'));
        return 0;
    }
    if (argv.includes('--stub')) {
        // 跑分器自检：假模型固定判「停」，只用来确认表格与打分逻辑没坏（不是真结论）。
        const llm = { stream: () => (async function* gen() { yield { type: 'text-delta', text: '{"idle":true,"why":"stub"}' }; })() };
        const rows = [];
        for (const s of SCENARIOS) rows.push(scoreRow(s, await judgeIdleTurn({ llm, routeConfig: { provider: 'p', model: 'm' }, ...s, logger: { debug() {} } })));
        console.log(formatTable(rows));
        console.log('\n⚠ 这是 --stub 自检，不是真结论（假模型固定判「停」）。');
        return 0;
    }
    const provider = arg('provider');
    const model = arg('model');
    const repeat = Math.max(1, Number(arg('repeat', '1')) || 1);
    if (!provider || !model) {
        console.error('真跑必须给 --provider 与 --model；否则只能 --list / --stub。');
        console.error('拿不到 llm 时**不会**静默降级成假结果 —— 宁可报错。');
        return 2;
    }
    const hook = globalThis.__dshBlindLlm;
    if (!hook || typeof hook.stream !== 'function') {
        console.error('没拿到 llm 通道：本脚本不能自己造 provider。');
        console.error('请在宿主内注入 globalThis.__dshBlindLlm = llm，或在插件里通过 serviceOf(ctx,"llm") 传进来。');
        return 3;
    }
    const rows = [];
    for (let round = 1; round <= repeat; round += 1) {
        for (const s of SCENARIOS) {
            const verdict = await judgeIdleTurn({ llm: hook, routeConfig: { provider, model }, ...s, logger: { debug() {} } });
            rows.push({ ...scoreRow(s, verdict), round });
        }
    }
    console.log(formatTable(rows));
    const bad = rows.filter((r) => !r.pass);
    console.log(`\n共 ${rows.length} 次，错 ${bad.length} 次。`);
    if (bad.length) console.log('错的：' + bad.map((r) => `${r.id}(第${r.round}轮)`).join('、'));
    console.log(`\n命中时正文应显示：${IDLE_STOP_MESSAGE}`);
    return bad.length === 0 ? 0 : 1;
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('idle-blind.mjs')) {
    main(process.argv.slice(2)).then((code) => process.exit(code));
}
