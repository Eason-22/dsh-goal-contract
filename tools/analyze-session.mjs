#!/usr/bin/env node
/**
 * 会话回放分析器 —— 把真实的 DSH 会话记录（`session.v4.jsonl.zstd`）读成读数。
 *
 * 用途：回答「插件注入的那些提示，模型到底有没有跟着做」这类问题。
 * 不靠猜、不靠回忆，只用真实会话里的三类事实：
 *   ① 每个回合里出现过哪些工具调用
 *   ② 哪些 user/message 是**注入**（`injected: true` 或 `source.kind === 'system'`）
 *   ③ 注入之后的下一个 / 下两个回合里，有没有出现 goal_* 工具
 *
 * ★ 为什么要有这个工具（而不是临时脚本）：
 *   这类「引导有没有生效」的判断，凭印象答最容易错 —— 同一个提示有时起作用、
 *   有时被跳过，只有把**全部**历史会话统计一遍才知道比例。
 *   临时脚本用完就丢，下次还得重写；固化下来，问一次跑一次。
 *
 * ★ 它**只读**会话文件，不写任何东西、不改插件状态。
 *
 * 用法：
 *   node tools/analyze-session.mjs                  # 最近 3 天，人读格式
 *   node tools/analyze-session.mjs --days 7         # 最近 7 天
 *   node tools/analyze-session.mjs --json           # 机器可读（JSON.parse 可用）
 *   node tools/analyze-session.mjs --root <目录>    # 指定会话根目录（默认按 cwd 推）
 *   node tools/analyze-session.mjs --top 20         # 每个榜单只显示前 N 条
 *
 * 退出码：0 = 正常跑完（哪怕扫到 0 个会话）；1 = 参数错 / 根目录不存在。
 */

import fs from 'node:fs';
import path from 'node:path';
import z from 'node:zlib';

/** 已知的注入标记 —— 出现即认为「这段 user 消息是插件注入的」。 */
export const MARKERS = [
    ['capture', '【捕获】'],
    ['goalTip', '【干活前先定目标】'],
    ['reportFmt', '汇报进度用表格'],
    ['goalDone', '【目标已完成】'],
    ['debt', '【欠账提醒】'],
    ['roundStall', '【轮次控制】'],
    ['roundStop', '⛔ 已连续'],
    ['toolFail', '本轮工具失败'],
    ['lock', '【写锁】'],
    ['truncated', '【开工前注入已截断】'],
];

/** 会被算作「跟着做了」的工具。 */
export const GOAL_TOOLS = /^(goal_accept|goal_amend|goal_declare|goal_route|goal_settle|goal_round|goal_complete)$/;

/**
 * DSH 把会话按**工作区根**分目录，目录名是 `--<转义后的绝对路径>--`。
 *
 * ★ 转义规则是「把**连续的** `:` `\` `/` 全部折叠成一个 `-`」——
 *   所以 `C:\Users\x` → `C-Users-x`（不是 `C--Users-x`）。
 *   实测目录名：`--C-Users-Administrator-Documents-deepseek-harness-default-workspace--`
 */
export function escapeWorkspace(p) {
    return String(p).replace(/[:\\/]+/g, '-').replace(/-+$/, '');
}

/**
 * 找**工作区根**：从 cwd 往上找第一个「像工作区」的目录。
 *
 * ★ 为什么不能直接用 cwd：插件仓通常在工作区下的 `plugins/<name>/`，
 *   而 DSH 是按**工作区根**存会话的。在插件目录里跑这个工具，
 *   直接用 cwd 会推出一个不存在的目录（实测踩过：推成 `...-plugins-dsh-goal-contract--`）。
 */
export function findWorkspaceRoot(start = process.cwd()) {
    let cur = path.resolve(start);
    for (;;) {
        // 工作区特征：自己或相邻一级里有 plugins/ 且没有更上层的 .git 把范围扩大
        if (fs.existsSync(path.join(cur, 'plugins')) && fs.statSync(path.join(cur, 'plugins')).isDirectory()) return cur;
        if (fs.existsSync(path.join(cur, 'pnpm-workspace.yaml'))) return cur;
        const up = path.dirname(cur);
        if (up === cur) return path.resolve(start);
        cur = up;
    }
}

/** 从工作区根推出默认的会话根目录（可用 --root 覆盖）。 */
export function defaultRoot(workspace = findWorkspaceRoot()) {
    const home = process.env.DSH_HOME || path.join(process.env.USERPROFILE || process.env.HOME || '', '.dsh');
    return path.join(home, 'sessions', `--${escapeWorkspace(workspace)}--`);
}

function bump(o, k) { o[k] = (o[k] || 0) + 1; }

/** 解析命令行。只认长参数，遇到不认识的直接报错（不静默忽略）。 */
export function parseArgs(argv = process.argv.slice(2)) {
    const out = { days: 3, top: 40, json: false, root: null, help: false };
    for (let i = 0; i < argv.length; i += 1) {
        const a = argv[i];
        if (a === '--json') out.json = true;
        else if (a === '--help' || a === '-h') out.help = true;
        else if (a === '--days') out.days = Number(argv[++i]);
        else if (a === '--top') out.top = Number(argv[++i]);
        else if (a === '--root') out.root = argv[++i];
        else throw new Error(`不认识的参数：${a}`);
    }
    if (!Number.isFinite(out.days) || out.days <= 0) throw new Error('--days 必须是正数');
    if (!Number.isFinite(out.top) || out.top <= 0) throw new Error('--top 必须是正数');
    return out;
}

/** 扫一个会话文件，返回这个会话的统计。读不开 / 解析不了就返回 null（不抛）。 */
export function scanSession(file, markers = MARKERS) {
    let raw;
    try { raw = z.zstdDecompressSync(fs.readFileSync(file)).toString('utf8'); } catch { return null; }
    const lines = raw.split('\n').filter(Boolean);
    const turns = new Map();
    const get = (t) => {
        let x = turns.get(t);
        if (!x) { x = { human: false, inj: [], tools: [] }; turns.set(t, x); }
        return x;
    };
    let curTurn = 0;
    const toolCounts = {};
    const injectHits = {};
    const injectChars = {};
    for (const L of lines) {
        let e;
        try { e = JSON.parse(L); } catch { continue; }
        const t = e?.data?.turn;
        if (typeof t === 'number') curTurn = t;
        if (curTurn === 0) continue;
        const cur = get(curTurn);
        if (e.type === 'user/message') {
            const injected = e.data?.injected === true || e.data?.source?.kind === 'system';
            const text = (e.data?.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('');
            if (injected) {
                for (const [key, m] of markers) {
                    if (!text.includes(m)) continue;
                    cur.inj.push(key);
                    bump(injectHits, key);
                    injectChars[key] = (injectChars[key] || 0) + text.length;
                }
            } else cur.human = true;
        } else if (e.type === 'tool/call') {
            const nm = String(e.data?.name ?? '');
            bump(toolCounts, nm);
            cur.tools.push(nm);
        }
    }
    return { turns, toolCounts, injectHits, injectChars };
}

/** 把多个会话的扫描结果汇总成读数。 */
export function aggregate(scans, topN = 40) {
    const toolCounts = {};
    const injectHits = {};
    const injectChars = {};
    const acceptClass = {};
    const follow = {};
    let turnTotal = 0;
    let humanTurns = 0;

    for (const s of scans) {
        if (!s) continue;
        for (const [k, v] of Object.entries(s.toolCounts)) toolCounts[k] = (toolCounts[k] || 0) + v;
        for (const [k, v] of Object.entries(s.injectHits)) injectHits[k] = (injectHits[k] || 0) + v;
        for (const [k, v] of Object.entries(s.injectChars)) injectChars[k] = (injectChars[k] || 0) + v;

        const sorted = [...s.turns.keys()].sort((a, b) => a - b);
        turnTotal += sorted.length;
        for (const t of sorted) if (s.turns.get(t).human) humanTurns += 1;

        // goal_accept 归因：这次 accept 是「被哪条注入带出来的」，还是自主判断
        for (const t of sorted) {
            const cur = s.turns.get(t);
            if (!cur.tools.includes('goal_accept')) continue;
            const has = (k) => cur.inj.includes(k);
            let driver;
            if (has('capture')) driver = '捕获提醒';
            else if (has('reportFmt')) driver = '汇报格式提醒';
            else if (has('goalTip') || has('debt') || has('toolFail') || has('roundStall') || has('roundStop')) driver = '开工前合并段';
            else driver = '无注入(自主判断)';
            bump(acceptClass, `${driver} / ${cur.human ? '人类回合' : '自主轮'}`);
        }

        // 每条注入之后，同一个回合 / 下两个回合里有没有 goal_*
        for (let i = 0; i < sorted.length; i += 1) {
            const cur = s.turns.get(sorted[i]);
            for (const k of cur.inj) {
                if (!follow[k]) follow[k] = { n: 0, same: 0, next2: 0 };
                follow[k].n += 1;
                const did = (tools) => tools?.some((x) => GOAL_TOOLS.test(x));
                if (did(cur.tools)) follow[k].same += 1;
                const nxt = s.turns.get(sorted[i + 1]);
                const nxt2 = s.turns.get(sorted[i + 2]);
                if (did(nxt?.tools) || did(nxt2?.tools)) follow[k].next2 += 1;
            }
        }
    }

    const top = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, topN);
    return {
        turn_total: turnTotal,
        human_turns: humanTurns,
        tool_counts: top(toolCounts),
        goal_tool_counts: top(Object.fromEntries(Object.entries(toolCounts).filter(([k]) => k.startsWith('goal_')))),
        inject_markers: top(injectHits).map(([k, v]) => ({ marker: k, count: v, chars: injectChars[k] || 0, avg: Math.round((injectChars[k] || 0) / v) })),
        accept_attribution: top(acceptClass),
        marker_followup: top(follow).map(([k, v]) => ({ marker: k, n: v.n, same_turn: v.same, next2_turns: v.next2 })),
    };
}

/** 列出窗口内要扫的会话文件。 */
export function listSessions(root, days, now = Date.now()) {
    const cut = now - days * 86400000;
    const files = [];
    for (const d of fs.readdirSync(root)) {
        const f = path.join(root, d, 'session.v4.jsonl.zstd');
        let st;
        try { st = fs.statSync(f); } catch { continue; }
        if (st.mtimeMs < cut) continue;
        files.push(f);
    }
    return files;
}

export function main(argv = process.argv.slice(2)) {
    let args;
    try { args = parseArgs(argv); } catch (e) { console.error(`[参数错误] ${e.message}`); return 1; }
    if (args.help) {
        console.log('用法：node tools/analyze-session.mjs [--days N] [--top N] [--json] [--root DIR]');
        return 0;
    }
    const root = args.root || defaultRoot();
    if (!fs.existsSync(root)) {
        console.error(`[会话目录不存在] ${root}`);
        console.error('  这不是「没有数据」，而是路径不对。用 --root <目录> 指到真正的 dsh/sessions 下那层。');
        return 1;
    }
    const files = listSessions(root, args.days);
    const scans = files.map((f) => scanSession(f));
    const ok = scans.filter(Boolean).length;
    const agg = aggregate(scans, args.top);

    if (args.json) {
        console.log(JSON.stringify({ root, days: args.days, sessions_scanned: files.length, sessions_readable: ok, ...agg }, null, 2));
        return 0;
    }

    const pct = (a, b) => (b === 0 ? 'n/a' : `${Math.round((a / b) * 100)}%`);
    console.log(`=== 会话目录 === ${root}`);
    console.log(`=== 窗口 === 最近 ${args.days} 天 | 扫到 ${files.length} 个会话，成功读入 ${ok} 个`);
    console.log(`=== 回合 === 共 ${agg.turn_total} 个，其中人类回合 ${agg.human_turns} 个（${pct(agg.human_turns, agg.turn_total)}）`);

    console.log(`\n=== 工具调用（前 ${args.top}）===`);
    for (const [k, v] of agg.tool_counts) console.log(String(v).padStart(6), k);

    console.log('\n=== goal_* 工具 ===');
    for (const [k, v] of agg.goal_tool_counts) console.log(String(v).padStart(6), k);

    console.log('\n=== 注入标记（次数 / 总字符 / 平均长度）===');
    for (const m of agg.inject_markers) console.log(String(m.count).padStart(6), m.marker, `chars=${m.chars}`, `avg=${m.avg}`);

    console.log('\n=== goal_accept 归因（这次 accept 是被什么带出来的）===');
    for (const [k, v] of agg.accept_attribution) console.log(String(v).padStart(6), k);

    console.log('\n=== 注入之后有没有跟着做（同回合 / 下两回合）===');
    for (const m of agg.marker_followup) {
        console.log(m.marker, `n=${m.n}`, `same=${m.same_turn}(${pct(m.same_turn, m.n)})`, `next2=${m.next2_turns}(${pct(m.next2_turns, m.n)})`);
    }
    return 0;
}

// 只有直接运行时才跑 main；被 test import 时不跑。
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1'))) {
    process.exit(main());
}
