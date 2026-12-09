/**
 * ★ t77 审查 t76 的取证脚本（**只读**：只 import 仓库代码，不写任何仓库文件）。
 *
 * 跑法：node reports/2026-12-08-t77-verify.mjs
 * 退出码：0 = 5 条验收条全部成立；1 = 有条不过。
 *
 * 覆盖：① 同名验收正反两种顺序都正确；② 不同验收 / 不同里程碑不误关；③ 老单仍可结案；
 *      ④ 身份锚点不污染老读数（回归）；⑤ 环境类不登记不结案（回归）；
 *      ＋ file:line 机械核对；＋ 观察项（序号优先 vs 契约被改后序号漂移）。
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

// ═════════ ① 同名验收：正反两种顺序 ═════════
console.log('\n【①】同名验收：第 2 条成功不关、第 1 条成功才关');
{
    const { defs, exec } = await makeEnv('t77-A', SAME_TITLE);
    await failThree(defs, exec, { index: 1 });
    const before = await toolOf(defs, 'goal_query').execute({ what: 'status' }, exec);
    const second = await toolOf(defs, 'goal_item').execute({ action: 'accept', index: 2, evidence: 'node --test test/s4.test.mjs' }, exec);
    const middle = await toolOf(defs, 'goal_query').execute({ what: 'status' }, exec);
    console.log('   第 1 条失败后=' + JSON.stringify(before.deviations.map((d) => d.status)) + ' → 第 2 条成功后=' + JSON.stringify(middle.deviations.map((d) => d.status)));
    check('A 第 2 条成功**不关**第 1 条的偏差单', second.ok === true && middle.deviations.length === 1 && middle.deviations[0].status === 'open');
    const first = await toolOf(defs, 'goal_item').execute({ action: 'accept', index: 1, evidence: 'node --test test/s5.test.mjs' }, exec);
    const after = await toolOf(defs, 'goal_query').execute({ what: 'status' }, exec);
    console.log('   第 1 条也成功后=' + JSON.stringify(after.deviations.map((d) => ({ status: d.status, overdue: d.overdue }))));
    check('A 第 1 条成功 ⇒ 偏差单关掉', first.ok === true && after.deviations.length === 1 && after.deviations[0].status === 'closed');
    check('A 关掉后不算逾期', after.deviations.every((d) => d.overdue === false));
}
{
    // 反序：先让**第 2 条**失败登记，再让第 1 条成功 ⇒ 不该关；第 2 条成功才关
    const { defs, exec } = await makeEnv('t77-B', SAME_TITLE);
    await failThree(defs, exec, { index: 2 });
    const first = await toolOf(defs, 'goal_item').execute({ action: 'accept', index: 1, evidence: 'node --test test/s4.test.mjs' }, exec);
    const middle = await toolOf(defs, 'goal_query').execute({ what: 'status' }, exec);
    console.log('   第 2 条失败、第 1 条成功 ⇒ 读侧=' + JSON.stringify(middle.deviations.map((d) => d.status)));
    check('B 反序：第 1 条成功**不关**第 2 条的偏差单', first.ok === true && middle.deviations.length === 1 && middle.deviations[0].status === 'open');
    await toolOf(defs, 'goal_item').execute({ action: 'accept', index: 2, evidence: 'node --test test/s5.test.mjs' }, exec);
    const after = await toolOf(defs, 'goal_query').execute({ what: 'status' }, exec);
    check('B 反序：第 2 条自己成功 ⇒ 关掉', after.deviations.length === 1 && after.deviations[0].status === 'closed');
}

// ═════════ ② 不同验收 / 不同里程碑不误关 ═════════
console.log('\n【②】不同验收 / 不同里程碑不误关');
{
    const { defs, exec } = await makeEnv('t77-C', TWO_ITEMS);
    await failThree(defs, exec, { index: 1 });
    await toolOf(defs, 'goal_item').execute({ action: 'accept', index: 2, evidence: 'node --test test/s4.test.mjs' }, exec);
    const after = await toolOf(defs, 'goal_query').execute({ what: 'status' }, exec);
    console.log('   不同验收成功 ⇒ 读侧=' + JSON.stringify(after.deviations.map((d) => d.status)));
    check('C 别的验收成功不误关', after.deviations.length === 1 && after.deviations[0].status === 'open');
}
{
    const { defs, exec } = await makeEnv('t77-D', TWO_ITEMS);
    await failThree(defs, exec, { index: 1, milestone: 'm1' });
    await toolOf(defs, 'goal_item').execute({ action: 'accept', index: 1, milestone: 'm2', evidence: 'node --test test/s4.test.mjs' }, exec);
    const after = await toolOf(defs, 'goal_query').execute({ what: 'status' }, exec);
    console.log('   同条下另一个里程碑成功 ⇒ 读侧=' + JSON.stringify(after.deviations.map((d) => d.status)));
    check('D m2 成功不关 m1 的偏差单', after.deviations.length === 1 && after.deviations[0].status === 'open');
}

// ═════════ ③ 老单（无身份锚点）仍可结案 ═════════
console.log('\n【③】老偏差单（无身份锚点）仍能结案');
{
    const { ledger, defs, exec } = await makeEnv('t77-F', TWO_ITEMS, 0);
    const contract = await ledger.read('t77-F');
    const oldReason = '补证锁死：验收条《跑通测试》连续 3 次未通过｜最近一次分类 real-failure';
    await ledger.append({
        goalId: 't77-F', revision: await ledger.currentRevision('t77-F'), at: Date.now(), kind: 'deviation',
        from: contract, to: contract, reason: `正式偏差单：${oldReason}`, by: 'model',
        deviation: { reason: oldReason, compensation: '老单', dueAt: Date.now() + 604800000, status: 'open', createdAt: Date.now() },
    });
    await toolOf(defs, 'goal_item').execute({ action: 'accept', index: 1, evidence: 'node --test test/s4.test.mjs' }, exec);
    const after = await toolOf(defs, 'goal_query').execute({ what: 'status' }, exec);
    console.log('   老单读侧=' + JSON.stringify(after.deviations.map((d) => d.status)));
    check('F 无锚点老单仍被结案（回落标签匹配）', after.deviations.length === 1 && after.deviations[0].status === 'closed');
}

// ═════════ ④ 身份锚点不污染老读数（回归） ═════════
console.log('\n【④】身份锚点不污染老读数（回归）');
{
    const { ledger, defs, exec } = await makeEnv('t77-G', TWO_ITEMS);
    await failThree(defs, exec, { index: 1 });
    const h = await ledger.history('t77-G');
    const contract = await ledger.read('t77-G');
    const devs = h.filter((e) => e.kind === 'deviation');
    console.log('   锚点落盘=' + JSON.stringify(devs[0].accept));
    check('G 锚点 checked=false', devs.length === 1 && devs[0].accept?.checked === false);
    check('G 账本里 kind=accept 记录数=0', h.filter((e) => e.kind === 'accept').length === 0);
    check('G reduceAcceptanceChecks 不被点亮', [...reduceAcceptanceChecks(h, contract.acceptance).values()].every((v) => v.checked === false));
    check('G countRejections 只数 3 条真拒绝', countRejections(h.filter((e) => e.kind !== 'owe'), 0, '') === 3, String(countRejections(h.filter((e) => e.kind !== 'owe'), 0, '')));
    check('G 契约未被偏差单改', JSON.stringify(contract.acceptance).includes('跑通测试'));
}

// ═════════ ⑤ 环境类不登记不结案（回归） ═════════
console.log('\n【⑤】环境类不登记、不结案（回归）');
{
    const ledger = createLedger(memoryLedgerPort());
    const exec = { agent: { session: { id: 't77-H' } } };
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
    const h = await ledger.history('t77-H');
    const after = await toolOf(defs, 'goal_query').execute({ what: 'status' }, exec);
    check('H 环境类诊断 category=env', envRes.diagnosis?.category === 'env');
    check('H 环境类不写 reject', h.filter((e) => e.kind === 'reject').length === 3, String(h.filter((e) => e.kind === 'reject').length));
    check('H 环境类不新登记偏差单', h.filter((e) => e.kind === 'deviation').length === 1, String(h.filter((e) => e.kind === 'deviation').length));
    check('H 环境类不结案已有 open 单', after.deviations.length === 1 && after.deviations[0].status === 'open');
}

// ═════════ 观察：序号优先 vs 契约被改后序号漂移 ═════════
console.log('\n【观察】契约被改（插一条）后序号漂移');
{
    const { defs, exec } = await makeEnv('t77-I', ['A 项', 'B 项']);
    await failThree(defs, exec, { index: 2 });          // 第 2 条（B 项，序号 1）失败
    await toolOf(defs, 'goal_contract').execute({
        action: 'amend', reason: '这是一段足够长的理由文本', objective: '新目标文本',
        acceptance: ['新插入项', 'A 项', 'B 项'],
    }, exec);
    const after = await toolOf(defs, 'goal_query').execute({ what: 'status' }, exec);
    console.log('   插入一条后读侧=' + JSON.stringify(after.deviations.map((d) => d.status)), '（B 项的序号已从 1 漂到 2）');
    note('序号优先的代价之一：契约被 amend 后序号会漂移 ⇒ 偏差单可能关不掉（宁可留一张待复审，也不误关）', '方向是安全的');
}
{
    // 反向：契约被改后**别的条目**挪到同一序号 ⇒ 序号对齐会把「仍在失败的那条」的偏差单误关
    const { defs, exec } = await makeEnv('t77-J', ['A 项', 'B 项']);
    await failThree(defs, exec, { index: 1 });          // 第 1 条（A 项，序号 0）失败 ⇒ 锚点 index=0
    await toolOf(defs, 'goal_contract').execute({
        action: 'amend', reason: '这是一段足够长的理由文本', objective: '新目标文本',
        acceptance: ['X 项', 'A 项', 'B 项'],           // A 项从序号 0 挪到序号 1，X 项占了序号 0
    }, exec);
    await toolOf(defs, 'goal_item').execute({ action: 'accept', index: 1, evidence: 'node --test test/s4.test.mjs' }, exec);
    const after = await toolOf(defs, 'goal_query').execute({ what: 'status' }, exec);
    const closed = after.deviations.every((d) => d.status === 'closed');
    console.log('   （新）序号 0 的 X 项通过后读侧=' + JSON.stringify(after.deviations.map((d) => ({ status: d.status, reason: d.reason.slice(0, 22) }))));
    note('序号优先的代价之二：契约被 amend 后**别的条目挪到同一序号** ⇒ A 项（仍在序号 1、仍未通过）的偏差单被误关', closed ? '已复现（F2，低危：只影响复审提醒，不影响完成度）' : '未复现');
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
        ['认单纯函数（序号优先）', 'src/tools.js', 'const deviationBelongsToAccept = (entry, payload, want = {}) => {'],
        ['① 两侧都有序号 → 按序号对齐', 'src/tools.js', '// ① 两侧都有序号 → **按序号对齐**（同名验收靠序号区分）。'],
        ['结案入口（带 index 参数）', 'src/tools.js', "const closeDeviationsForAccept = async ({ goalId, itemText = '', index = null"],
        ['成功路径传序号 · byUser', 'src/tools.js', "closeDeviationsForAccept({ goalId, itemText: text, index: zeroIndex, milestone, how: '用户当面确认' })"],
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
    for (const needle of ['同名验收 —— 第 2 条成功**不关**', '没有序号的**老偏差单**仍能按原文匹配关掉']) {
        check('新用例存在：' + needle, devTest.includes(needle));
    }
}

console.log('\n══════ 总结：' + (failures === 0 ? '5 条验收条全部成立' : failures + ' 项不过') + ' ══════');
process.exit(failures === 0 ? 0 : 1);
