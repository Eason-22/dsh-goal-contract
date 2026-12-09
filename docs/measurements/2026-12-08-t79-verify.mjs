/**
 * ★ t79 审查 t78 的取证脚本（**只读**：只 import 仓库代码，不写任何仓库文件）。
 *
 * 跑法：node reports/2026-12-08-t79-verify.mjs
 * 退出码：0 = 5 条验收条全部成立；1 = 有条不过。
 *
 * 覆盖：① amend 挪位正反两向都正确；② 同名验收 F1 不回归；③ 老单仍可关；
 *      ④ 身份锚点不污染老读数 + 环境类不登记不结案（回归）；
 *      ＋ file:line 机械核对；＋ 观察项。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildGoalToolDefinitions } from './../src/tools.js';
import { createLedger, memoryLedgerPort, countRejections, reduceAcceptanceChecks } from './../src/ledger.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const toolOf = (defs, name) => defs.find((d) => d.name === name);
let failures = 0;
const check = (label, cond, detail = '') => {
    if (!cond) failures += 1;
    console.log(`${cond ? 'PASS' : 'FAIL'} | ${label}${detail ? ' | ' + detail : ''}`);
};
const note = (label, detail = '') => console.log(`NOTE | ${label}${detail ? ' | ' + detail : ''}`);

const SAME_TITLE = [
    { title: '跑通测试', milestones: [] },
    { title: '跑通测试', milestones: [] },
];
const TWO_ITEMS = [
    { title: '跑通测试', milestones: [{ id: 'm1', title: '子任务一' }, { id: 'm2', title: '子任务二' }] },
    { title: '更新文档', milestones: [] },
];

async function makeEnv(sessionId, acceptance, failCount = 3) {
    const ledger = createLedger(memoryLedgerPort());
    const exec = { agent: { session: { id: sessionId } } };
    let n = 0;
    const defs = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger,
        runEvidence: async () => {
            n += 1;
            return n <= failCount
                ? { exitCode: 1, stdout: '', stderr: 'boom', failureKind: 'failed', envFailed: false, timedOut: false, errorCode: '' }
                : { exitCode: 0, stdout: 'ok', stderr: '', failureKind: 'ok', envFailed: false, timedOut: false, errorCode: '' };
        },
    });
    await toolOf(defs, 'goal_lifecycle').execute({ action: 'declare', objective: '看板目标', acceptance }, exec);
    return { ledger, defs, exec };
}

const failThree = async (defs, exec, { index = 1, milestone = null } = {}) => {
    for (const c of ['node --test test/s1.test.mjs', 'node --test test/s2.test.mjs', 'node --test test/s3.test.mjs']) {
        const args = { action: 'accept', index, evidence: c };
        if (milestone) args.milestone = milestone;
        await toolOf(defs, 'goal_item').execute(args, exec);
    }
};

const amendTo = async (defs, exec, acceptance) => toolOf(defs, 'goal_contract').execute({
    action: 'amend', reason: '这是一段足够长的理由文本', objective: '新目标文本', acceptance,
}, exec);

// ═════════ ① amend 挪位：正反两向 ═════════
console.log('\n【①】amend 挪位：别的条目通过不关、挪过的那条自己通过才关');
{
    // 正向：['A 项','B 项'] → A 失败 3 次（锚点 index=0）→ amend ['X 项','A 项','B 项'] → X 通过（序号 0）不关 → A 通过（序号 1）才关
    const { defs, exec } = await makeEnv('t79-A', ['A 项', 'B 项']);
    await failThree(defs, exec, { index: 1 });
    const before = await toolOf(defs, 'goal_query').execute({ what: 'status' }, exec);
    const amend = await amendTo(defs, exec, ['X 项', 'A 项', 'B 项']);
    const x = await toolOf(defs, 'goal_item').execute({ action: 'accept', index: 1, evidence: 'node --test test/s4.test.mjs' }, exec);
    const middle = await toolOf(defs, 'goal_query').execute({ what: 'status' }, exec);
    console.log('   A 失败后=' + JSON.stringify(before.deviations.map((d) => d.status)) + ' → amend 后 X 通过=' + JSON.stringify(middle.deviations.map((d) => d.status)));
    check('A amend 成功', amend.ok === true);
    check('A 挪位后 X 通过**不关** A 的偏差单', x.ok === true && middle.deviations.length === 1 && middle.deviations[0].status === 'open');
    const a = await toolOf(defs, 'goal_item').execute({ action: 'accept', index: 2, evidence: 'node --test test/s5.test.mjs' }, exec);
    const after = await toolOf(defs, 'goal_query').execute({ what: 'status' }, exec);
    console.log('   A 自己通过后=' + JSON.stringify(after.deviations.map((d) => ({ status: d.status, overdue: d.overdue }))));
    check('A 挪位后 A 自己通过 ⇒ 关掉', a.ok === true && after.deviations.length === 1 && after.deviations[0].status === 'closed');
}
{
    // 反向：['A 项','B 项'] → B 失败 3 次（锚点 index=1）→ amend ['X 项','A 项','B 项'] → B 现在序号 2 → X（序号 0）/A（序号 1）通过都不该关 → B 通过才关
    const { defs, exec } = await makeEnv('t79-B', ['A 项', 'B 项']);
    await failThree(defs, exec, { index: 2 });
    await amendTo(defs, exec, ['X 项', 'A 项', 'B 项']);
    await toolOf(defs, 'goal_item').execute({ action: 'accept', index: 1, evidence: 'node --test test/s4.test.mjs' }, exec);
    const middle = await toolOf(defs, 'goal_query').execute({ what: 'status' }, exec);
    console.log('   反向：X 通过后读侧=' + JSON.stringify(middle.deviations.map((d) => d.status)));
    check('B 反向：X 通过**不关** B 的偏差单', middle.deviations.length === 1 && middle.deviations[0].status === 'open');
    await toolOf(defs, 'goal_item').execute({ action: 'accept', index: 3, evidence: 'node --test test/s5.test.mjs' }, exec);
    const after = await toolOf(defs, 'goal_query').execute({ what: 'status' }, exec);
    check('B 反向：B 自己通过 ⇒ 关掉', after.deviations.length === 1 && after.deviations[0].status === 'closed');
}

// ═════════ ② 同名验收 F1 不回归 ═════════
console.log('\n【②】同名验收 F1 不回归');
{
    const { defs, exec } = await makeEnv('t79-C', SAME_TITLE);
    await failThree(defs, exec, { index: 1 });
    const second = await toolOf(defs, 'goal_item').execute({ action: 'accept', index: 2, evidence: 'node --test test/s4.test.mjs' }, exec);
    const middle = await toolOf(defs, 'goal_query').execute({ what: 'status' }, exec);
    console.log('   同名：第 2 条成功 ⇒ 读侧=' + JSON.stringify(middle.deviations.map((d) => d.status)));
    check('C 同名：第 2 条成功**不关**第 1 条的偏差单', second.ok === true && middle.deviations.length === 1 && middle.deviations[0].status === 'open');
    await toolOf(defs, 'goal_item').execute({ action: 'accept', index: 1, evidence: 'node --test test/s5.test.mjs' }, exec);
    const after = await toolOf(defs, 'goal_query').execute({ what: 'status' }, exec);
    check('C 同名：第 1 条成功 ⇒ 关掉', after.deviations.length === 1 && after.deviations[0].status === 'closed');
}

// ═════════ ③ 老单仍可关 ═════════
console.log('\n【③】老偏差单（无身份锚点）仍能结案');
{
    const { ledger, defs, exec } = await makeEnv('t79-F', TWO_ITEMS, 0);
    const contract = await ledger.read('t79-F');
    const oldReason = '补证锁死：验收条《跑通测试》连续 3 次未通过｜最近一次分类 real-failure';
    await ledger.append({
        goalId: 't79-F', revision: await ledger.currentRevision('t79-F'), at: Date.now(), kind: 'deviation',
        from: contract, to: contract, reason: `正式偏差单：${oldReason}`, by: 'model',
        deviation: { reason: oldReason, compensation: '老单', dueAt: Date.now() + 604800000, status: 'open', createdAt: Date.now() },
    });
    await toolOf(defs, 'goal_item').execute({ action: 'accept', index: 1, evidence: 'node --test test/s4.test.mjs' }, exec);
    const after = await toolOf(defs, 'goal_query').execute({ what: 'status' }, exec);
    console.log('   老单读侧=' + JSON.stringify(after.deviations.map((d) => d.status)));
    check('F 无锚点老单仍被结案（标签回落）', after.deviations.length === 1 && after.deviations[0].status === 'closed');
}

// ═════════ ④ 回归：锚点不污染老读数 / 环境类不登记不结案 ═════════
console.log('\n【④】回归');
{
    const { ledger, defs, exec } = await makeEnv('t79-G', TWO_ITEMS);
    await failThree(defs, exec, { index: 1 });
    const h = await ledger.history('t79-G');
    const contract = await ledger.read('t79-G');
    const devs = h.filter((e) => e.kind === 'deviation');
    console.log('   锚点落盘=' + JSON.stringify(devs[0].accept));
    check('G 锚点 checked=false', devs.length === 1 && devs[0].accept?.checked === false);
    check('G 账本里 kind=accept 记录数=0', h.filter((e) => e.kind === 'accept').length === 0);
    check('G reduceAcceptanceChecks 不被点亮', [...reduceAcceptanceChecks(h, contract.acceptance).values()].every((v) => v.checked === false));
    check('G countRejections 只数 3 条真拒绝', countRejections(h.filter((e) => e.kind !== 'owe'), 0, '') === 3, String(countRejections(h.filter((e) => e.kind !== 'owe'), 0, '')));
    check('G 契约未被偏差单改', JSON.stringify(contract.acceptance).includes('跑通测试'));
}
{
    const ledger = createLedger(memoryLedgerPort());
    const exec = { agent: { session: { id: 't79-H' } } };
    let mode = 'fail';
    const defs = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger,
        runEvidence: async () => (mode === 'fail'
            ? { exitCode: 1, stdout: '', stderr: 'boom', failureKind: 'failed', envFailed: false, timedOut: false, errorCode: '' }
            : { exitCode: -1, stdout: '', stderr: 'EPERM', failureKind: 'env', envFailed: true, timedOut: false, errorCode: 'EPERM' }),
    });
    await toolOf(defs, 'goal_lifecycle').execute({ action: 'declare', objective: '看板目标', acceptance: ['跑通测试'] }, exec);
    await failThree(defs, exec, {});
    mode = 'env';
    const envRes = await toolOf(defs, 'goal_item').execute({ action: 'accept', index: 1, evidence: 'node --test test/s4.test.mjs' }, exec);
    const h = await ledger.history('t79-H');
    const after = await toolOf(defs, 'goal_query').execute({ what: 'status' }, exec);
    check('H 环境类诊断 category=env', envRes.diagnosis?.category === 'env');
    check('H 环境类不写 reject', h.filter((e) => e.kind === 'reject').length === 3, String(h.filter((e) => e.kind === 'reject').length));
    check('H 环境类不新登记偏差单', h.filter((e) => e.kind === 'deviation').length === 1, String(h.filter((e) => e.kind === 'deviation').length));
    check('H 环境类不结案已有 open 单', after.deviations.length === 1 && after.deviations[0].status === 'open');
}

// ═════════ 观察：同名 + 挪位同时发生 ═════════
console.log('\n【观察】同名 + 挪位同时发生');
{
    const { defs, exec } = await makeEnv('t79-I', ['同名项', '其它项']);
    await failThree(defs, exec, { index: 1 });
    await amendTo(defs, exec, ['X 项', '同名项', '其它项']);   // 「同名项」挪到序号 1；当前契约里「同名项」仍只有一处
    await toolOf(defs, 'goal_item').execute({ action: 'accept', index: 1, evidence: 'node --test test/s4.test.mjs' }, exec);
    const middle = await toolOf(defs, 'goal_query').execute({ what: 'status' }, exec);
    console.log('   X 通过后读侧=' + JSON.stringify(middle.deviations.map((d) => d.status)));
    check('I 挪位后 X 通过不关「同名项」的偏差单', middle.deviations.length === 1 && middle.deviations[0].status === 'open');
    await toolOf(defs, 'goal_item').execute({ action: 'accept', index: 2, evidence: 'node --test test/s5.test.mjs' }, exec);
    const after = await toolOf(defs, 'goal_query').execute({ what: 'status' }, exec);
    check('I 「同名项」自己通过 ⇒ 关掉', after.deviations.length === 1 && after.deviations[0].status === 'closed');
    note('t78 的 sameTextCount 口径：当前契约里这条原文只有一处 ⇒ 序号漂移也认得出来；同名不止一处 ⇒ 仍要求序号相同');
}

// ═════════ file:line 机械核对 ═════════
console.log('\n【file:line 机械核对】');
{
    const lineOf = (rel, needle) => {
        const lines = fs.readFileSync(path.join(ROOT, rel), 'utf8').split('\n');
        const idx = lines.findIndex((l) => l.includes(needle));
        return idx === -1 ? null : idx + 1;
    };
    const anchors = [
        ['认单纯函数', 'src/tools.js', 'const deviationBelongsToAccept = (entry, payload, want = {}) => {'],
        ['① 原文对不上 ⇒ 一定不关', 'src/tools.js', 'if (storedText !== acceptanceText) return false;'],
        ['② 序号对齐（同名才要求序号相同）', 'src/tools.js', 'sameTextCount !== 1) return false;'],
        ['sameTextCount 的算法', 'src/tools.js', 'const sameTextCount = acceptanceText ==='],
        ['老语义：只认 accept', 'src/ledger.js', "if (entry.kind !== 'accept') continue;"],
        ['面板：只认 accept', 'src/client.js', "if (entry.kind !== 'accept') continue;"],
    ];
    for (const [label, rel, needle] of anchors) {
        const n = lineOf(rel, needle);
        check('file:line 可核对 —— ' + label + '（' + rel + ':' + n + '）', n !== null, rel + ':' + n);
    }
    const devTest = fs.readFileSync(path.join(ROOT, 'test', 'deviation.test.mjs'), 'utf8');
    const cases = (devTest.match(/^test\(/gm) ?? []).length;
    const skips = (devTest.match(/test\.skip|test\.todo|\.only\(/g) ?? []).length;
    console.log('   test/deviation.test.mjs：' + cases + ' 例 / 跳过或待办标记 ' + skips + ' 处');
    check('用例文件没有 skip/todo', skips === 0);
    check('新用例存在：amend 挪位', devTest.includes('amend 挪位'));
}

console.log('\n══════ 总结：' + (failures === 0 ? '5 条验收条全部成立' : failures + ' 项不过') + ' ══════');
process.exit(failures === 0 ? 0 : 1);
