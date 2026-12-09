/**
 * ★ t60 验证 V1 的本地 harness（**只读仓库代码；只写自己的临时 stateDir**）。
 *
 * 跑法：node docs/measurements/2026-12-08-sentinel-detection-harness.mjs
 *
 * 它做什么（逐条对应验收）：
 *   A. active 模式 → 真的产出注入文本（提醒被注入）
 *   B. legacy 模式 → **只写审计、不注入**
 *   C. 注入门：① 新判定先认领 ⇒ 老检测器被拒；② 老检测器先认领 ⇒ 新判定不注入（同一回合只一条）
 *   D. 等待态（层1）/ 终态（层2）/ 重复层（层3）各一条真实输入命中
 *   E. 审计字段齐全；同句 30 分钟内不重复；**跨重启**（新实例 + 同一个 stateDir）去重仍生效
 *   F. 老账本目录运行前后 sha256 一致（只读哈希，不写）
 *
 * ★ 全程用**临时 stateDir**：老账本目录（本机 profile 的 storages/dsh-goal-contract/ledger）
 *   只被**读哈希**，一个字节都不会被写。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

import {
    createDetectRuntime,
    DETECT_MODE_ACTIVE,
    DETECT_MODE_LEGACY,
    INJECT_SOURCE_LEGACY,
    INJECT_SOURCE_SENTINEL,
} from '../../src/detect-runtime.js';

const OLD_LEDGER_DIR = 'C:/Users/Administrator/.dsh/storages/dsh-goal-contract/ledger';
const NOW = 1_735_000_000_000;
const results = [];
const record = (name, pass, detail) => {
    results.push({ name, pass, detail });
    console.log(`${pass ? 'PASS' : 'FAIL'} | ${name}${detail ? ' | ' + detail : ''}`);
};
const quiet = { warn() {}, error() {}, log() {}, info() {}, debug() {} };

const preStep = (sessionId, quote, turn = 1) => ({
    sessionId,
    turn,
    decision: { messages: quote === '' ? [] : [{ role: 'user', content: quote }] },
});
const turnStopping = (sessionId, turn = 1) => ({ sessionId, turn: { id: String(turn) } });
const assistantEvent = (text, turn = 1) => ({ type: 'assistant/message', data: { turn, message: { content: [{ text }] } } });

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-v1-'));
let dirSeq = 0;
const newStateDir = () => {
    dirSeq += 1;
    return path.join(tmpRoot, `state-${dirSeq}`);
};
const readAudit = (stateDir) => {
    const file = path.join(stateDir, 'sentinel', 'audit.jsonl');
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l));
};
const makeRuntime = (stateDir, over = {}) => createDetectRuntime({
    stateDir,
    mode: DETECT_MODE_ACTIVE,
    now: () => NOW,
    logger: quiet,
    idleEnabled: false,
    ...over,
});

// ── F 的工具：老账本目录的递归 sha256（只读） ────────────────────────────
const hashTree = (dir) => {
    const files = [];
    const walk = (current) => {
        for (const name of fs.readdirSync(current).sort()) {
            const full = path.join(current, name);
            const stat = fs.statSync(full);
            if (stat.isDirectory()) walk(full);
            else files.push([path.relative(dir, full).split(path.sep).join('/'), fs.readFileSync(full), stat.mtimeMs, stat.size]);
        }
    };
    if (fs.existsSync(dir)) walk(dir);
    const agg = crypto.createHash('sha256');
    for (const [rel, buf] of files) {
        agg.update(rel);
        agg.update(crypto.createHash('sha256').update(buf).digest('hex'));
    }
    return { agg: agg.digest('hex'), count: files.length, files };
};

console.log('═══ t60 验证 V1 · 检测链路本地 harness ═══');
console.log('临时 stateDir 根目录：' + tmpRoot);
console.log('老账本目录（只读哈希）：' + OLD_LEDGER_DIR);

// ═════════ F-1：老账本运行前快照 ═════════
const ledgerBefore = hashTree(OLD_LEDGER_DIR);
console.log(`\n【F】老账本运行前：${ledgerBefore.count} 个文件，聚合 sha256=${ledgerBefore.agg.slice(0, 16)}…`);

// ═════════ A：active 模式真的注入 ═════════
console.log('\n【A】active 模式 → 产出注入');
{
    const dir = newStateDir();
    const rt = makeRuntime(dir, { mode: DETECT_MODE_ACTIVE });
    rt.onUserMessage(preStep('s1', '帮我把周报发给张三', 1));
    const decision = rt.onTurnEnd(turnStopping('s1', 1));
    console.log('   injected=' + decision.injected + ' | source=' + decision.source + ' | verdict=' + decision.verdict);
    console.log('   注入文本：' + String(decision.text).slice(0, 80).replace(/\n/g, ' '));
    record('A active 模式产出了注入文本', decision.injected === true && String(decision.text).trim() !== '', 'text=' + String(decision.text).slice(0, 40));
    record('A 注入归属是 sentinel', decision.source === INJECT_SOURCE_SENTINEL, String(decision.source));
}

// ═════════ B：legacy 只写审计、不注入 ═════════
console.log('\n【B】legacy 模式 → 只写审计不注入');
{
    const dir = newStateDir();
    const rt = makeRuntime(dir, { mode: DETECT_MODE_LEGACY });
    rt.onUserMessage(preStep('s2', '帮我把周报发给张三', 1));
    const decision = rt.onTurnEnd(turnStopping('s2', 1));
    const audit = readAudit(dir);
    console.log('   injected=' + decision.injected + ' | text=' + JSON.stringify(String(decision.text)));
    console.log('   审计行数=' + audit.length + ' | mode=' + audit.map((l) => l.mode).join(','));
    record('B legacy 模式不注入', decision.injected === false && String(decision.text).trim() === '');
    record('B legacy 模式仍然写审计', audit.length >= 1 && audit.every((l) => l.mode === DETECT_MODE_LEGACY), '行数=' + audit.length);
    record('B legacy 模式没有产生任何 legacy 目录外的写', fs.existsSync(path.join(dir, 'sentinel')) && !fs.existsSync(path.join(dir, 'ledger')));
}

// ═════════ C：注入门（同一回合只一个来源） ═════════
console.log('\n【C】注入门：新判定先认领 / 老检测器先认领');
{
    const dirC1 = newStateDir();
    const rt1 = makeRuntime(dirC1, { mode: DETECT_MODE_ACTIVE });
    rt1.onUserMessage(preStep('s3', '帮我把周报发给张三', 1));
    const d1 = rt1.onTurnEnd(turnStopping('s3', 1));
    const legacyAllowed = rt1.noteInjection('s3', INJECT_SOURCE_LEGACY);
    console.log('   C1 新判定先注入（injected=' + d1.injected + '）⇒ 老检测器 noteInjection=' + legacyAllowed + ' | owner=' + rt1.injectionOwner('s3'));
    record('C1 新判定先认领 ⇒ 老检测器被拒（不许第二条注入）', d1.injected === true && legacyAllowed === false);
    record('C1 归属仍是 sentinel', rt1.injectionOwner('s3') === INJECT_SOURCE_SENTINEL, String(rt1.injectionOwner('s3')));
}
{
    const dirC2 = newStateDir();
    const rt2 = makeRuntime(dirC2, { mode: DETECT_MODE_ACTIVE });
    rt2.onUserMessage(preStep('s4', '帮我把周报发给张三', 1));
    const legacyAllowed = rt2.noteInjection('s4', INJECT_SOURCE_LEGACY);
    const d2 = rt2.onTurnEnd(turnStopping('s4', 1));
    const audit = readAudit(dirC2);
    const messageLine = audit.find((l) => l.kind === 'message');
    console.log('   C2 老检测器先认领（noteInjection=' + legacyAllowed + '）⇒ 新判定 injected=' + d2.injected + ' | reason=' + String(d2.reason).slice(0, 40));
    console.log('   C2 审计 message 行 action=' + String(messageLine?.action) + ' | ' + String(messageLine?.reason).slice(0, 60));
    record('C2 老检测器先认领 ⇒ 新判定这一回合不注入', legacyAllowed === true && d2.injected === false);
    record('C2 审计里这一回合记成 skip（不是 inject）', messageLine?.action === 'skip', String(messageLine?.action));
}

// ═════════ D：等待态 / 终态 / 重复层 ═════════
console.log('\n【D】等待态（层1）/ 终态（层2）/ 重复层（层3）');
{
    const dirD1 = newStateDir();
    const rt = makeRuntime(dirD1, { mode: DETECT_MODE_ACTIVE, teamTasks: () => [{ id: 't1', status: 'open' }] });
    rt.onUserMessage(preStep('s5', '帮我把周报发给张三', 1));
    rt.onTurnEnd(turnStopping('s5', 1));
    const idleLine = readAudit(dirD1).find((l) => l.kind === 'idle');
    console.log('   D1 等待态 verdict=' + idleLine?.verdict + ' layer=' + idleLine?.layer + ' | evidence=' + JSON.stringify(idleLine?.evidence));
    record('D1 等待态命中（verdict=waiting，层1）', idleLine?.verdict === 'waiting' && Number(idleLine?.layer) === 1, String(idleLine?.verdict));
}
{
    const dirD2 = newStateDir();
    const rt = makeRuntime(dirD2, {
        mode: DETECT_MODE_ACTIVE,
        milestones: () => [{ title: '把周报发出去', done: true }],
        ownTasks: () => [],
        teamTasks: () => [],
    });
    rt.onUserMessage(preStep('s6', '帮我把周报发给张三', 1));
    rt.onTurnEnd(turnStopping('s6', 1));
    const idleLine = readAudit(dirD2).find((l) => l.kind === 'idle');
    console.log('   D2 终态 verdict=' + idleLine?.verdict + ' layer=' + idleLine?.layer + ' | evidence=' + JSON.stringify(idleLine?.evidence));
    record('D2 终态命中（verdict=terminal，层2）', idleLine?.verdict === 'terminal' && Number(idleLine?.layer) === 2, String(idleLine?.verdict));
}
{
    const dirD3 = newStateDir();
    const rt = makeRuntime(dirD3, { mode: DETECT_MODE_ACTIVE, idleEnabled: true });
    // ① 第 1 回合：用户发话 + 模型正文回答 ⇒ 已处理（不产生消息提醒）
    rt.onUserMessage(preStep('s7', '帮我把周报发给张三', 1));
    rt.onAssistantText({ id: 's7' }, assistantEvent('已经发完了。', 1));
    rt.onTurnEnd(turnStopping('s7', 1));
    // ② 之后几回合：自说自话 + 同一个失败工具 ⇒ 层3「同一动作→同一报错反复」
    let hit = null;
    for (let turnNo = 2; turnNo <= 10 && hit === null; turnNo += 1) {
        rt.onUserMessage(preStep('s7', '', turnNo));
        rt.onToolCall({ sessionId: 's7', name: 'ops_grep', args: { pattern: 'x' } }, { content: '同样的报错', isError: true });
        rt.onTurnEnd(turnStopping('s7', turnNo));
        const line = readAudit(dirD3).filter((l) => l.kind === 'idle' && l.turnNo === turnNo).pop();
        if (line && Number(line.layer) === 3) hit = line;
    }
    console.log('   D3 重复层 verdict=' + hit?.verdict + ' layer=' + hit?.layer + ' | evidence=' + JSON.stringify(hit?.evidence));
    record('D3 重复层命中（verdict=idle，层3）', hit?.verdict === 'idle' && Number(hit?.layer) === 3, String(hit?.verdict));
}

// ═════════ E：审计字段 / 同句 30 分钟不重复 / 跨重启去重 ═════════
console.log('\n【E】审计字段齐全 + 同句 30 分钟不重复 + 跨重启去重');
{
    const dirE = newStateDir();
    const rt = makeRuntime(dirE, { mode: DETECT_MODE_ACTIVE });
    rt.onUserMessage(preStep('s8', '帮我把周报发给张三', 1));
    const first = rt.onTurnEnd(turnStopping('s8', 1));
    const audit = readAudit(dirE);
    const required = ['at', 'sessionId', 'turnNo', 'kind', 'layer', 'verdict', 'evidence', 'action', 'mode', 'reason'];
    const missing = [];
    for (const line of audit) {
        for (const key of required) if (!(key in line)) missing.push(key);
    }
    console.log('   E1 审计行数=' + audit.length + ' | 一行=' + JSON.stringify(audit[0]));
    record('E1 审计字段齐全（每行十项都在）', audit.length >= 1 && missing.length === 0, '缺=' + missing.join(','));

    // ② 同一句再来一次（同一实例，30 分钟内）⇒ 不该重复提醒
    rt.onUserMessage(preStep('s8', '帮我把周报发给张三', 2));
    const second = rt.onTurnEnd(turnStopping('s8', 2));
    const repeated = String(second.text).includes('未处理的消息');
    console.log('   E2 同句第二回合 injected=' + second.injected + ' | 又是提醒=' + repeated + ' | text=' + JSON.stringify(String(second.text).slice(0, 40)));
    record('E2 同句 30 分钟内不重复提醒', repeated === false);
    record('E2 seen.json 已落盘', fs.existsSync(path.join(dirE, 'sentinel', 'seen.json')));

    // ③ 跨重启：新实例 + 同一个 stateDir ⇒ 去重仍生效
    const rt2 = makeRuntime(dirE, { mode: DETECT_MODE_ACTIVE });
    rt2.onUserMessage(preStep('s8', '帮我把周报发给张三', 3));
    const third = rt2.onTurnEnd(turnStopping('s8', 3));
    const repeatedAfterRestart = String(third.text).includes('未处理的消息');
    console.log('   E3 重启后同一句 injected=' + third.injected + ' | 又是提醒=' + repeatedAfterRestart);
    record('E3 跨重启去重仍生效（不重复提醒）', repeatedAfterRestart === false);
    record('E3 状态树里只有 sentinel/（没有 ledger/）', fs.existsSync(path.join(dirE, 'sentinel')) && !fs.existsSync(path.join(dirE, 'ledger')));
    console.log('   E3 状态树：' + fs.readdirSync(path.join(dirE, 'sentinel')).join(', '));
}

// ═════════ F-2：老账本运行后快照 ═════════
console.log('\n【F】老账本运行后（再算一次 sha256）');
const ledgerAfter = hashTree(OLD_LEDGER_DIR);
console.log(`   老账本运行后：${ledgerAfter.count} 个文件，聚合 sha256=${ledgerAfter.agg.slice(0, 16)}…`);
record('F 老账本目录运行前后 sha256 一致（零写入）', ledgerBefore.agg === ledgerAfter.agg,
    `before=${ledgerBefore.agg.slice(0, 12)} after=${ledgerAfter.agg.slice(0, 12)} files ${ledgerBefore.count}→${ledgerAfter.count}`);

console.log('\n═══ 汇总：' + results.filter((r) => r.pass).length + '/' + results.length + ' 条通过 ═══');
for (const r of results) if (!r.pass) console.log('   FAIL: ' + r.name + ' | ' + r.detail);

// 临时目录留着不删（删要过隔离区闸）；打印位置供人工清理
console.log('\n（临时 stateDir 留在：' + tmpRoot + '）');
process.exit(results.every((r) => r.pass) ? 0 : 1);
