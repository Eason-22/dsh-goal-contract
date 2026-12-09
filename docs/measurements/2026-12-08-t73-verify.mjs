/**
 * ★ t73 审查 t72 的取证脚本（**只读**：只 import 仓库代码，不写任何仓库文件）。
 *
 * 跑法：node reports/2026-12-08-t73-verify.mjs
 * 退出码：0 = 5 条验收条全部成立；1 = 有条不过。
 *
 * 覆盖：① 两种标签形态都能结案、无假 open/假逾期；② 不误关别的验收 / 同条别的里程碑；
 *      ③ 环境类不登记不结案；④ 老单（无锚点）回落标签匹配仍能结案；
 *      ⑤ 偏差单带 accept 身份锚点**不污染任何老读数**；
 *      ＋ file:line 机械核对；＋ 观察项（同名验收的误关，口径问题，不计失败）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort, countRejections, reduceAcceptanceChecks } from '../src/ledger.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const toolOf = (defs, name) => defs.find((d) => d.name === name);
let failures = 0;
const check = (label, cond, detail = '') => {
    if (!cond) failures += 1;
    console.log(`${cond ? 'PASS' : 'FAIL'} | ${label}${detail ? ' | ' + detail : ''}`);
};
const note = (label, detail = '') => console.log(`NOTE | ${label}${detail ? ' | ' + detail : ''}`);

const ACC_MILESTONES = [
    { title: '跑通测试', milestones: [{ id: 'm1', title: '子任务一' }, { id: 'm2', title: '子任务二' }] },
    { title: '更新文档', milestones: [] },
];

/** 造一个可控环境：前 3 次失败，第 4 次起通过；acceptance 可指定。 */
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

const fail3 = async (defs, exec, { index = 1, milestone = null } = {}) => {
    for (const c of ['node --test test/s1.test.mjs', 'node --test test/s2.test.mjs', 'node --test test/s3.test.mjs']) {
        const args = { action: 'accept', index, evidence: c };
        if (milestone) args.milestone = milestone;
        await toolOf(defs, 'goal_item').execute(args, exec);
    }
};

// ═════════ ① 两种标签形态都能结案 ═════════
console.log('\n【①】两种标签形态都能结案（无假 open / 假逾期）');
{
    const { defs, exec } = await makeEnv('t73-A', ACC_MILESTONES);
    await fail3(defs, exec, { milestone: null });
    const before = await toolOf(defs, 'goal_query').execute({ what: 'status' }, exec);
    const res = await toolOf(defs, 'goal_item').execute({ action: 'accept', index: 1, milestone: 'm1', evidence: 'node --test test/s4.test.mjs' }, exec);
    const after = await toolOf(defs, 'goal_query').execute({ what: 'status' }, exec);
    console.log('   A 通过前=' + JSON.stringify(before.deviations.map((d) => d.status)) + ' → 通过后=' + JSON.stringify(after.deviations.map((d) => ({ status: d.status, overdue: d.overdue }))));
    check('A 失败不带 ms + 通过带 ms ⇒ 结案 closed', res.ok === true && after.deviations.length === 1 && after.deviations[0].status === 'closed');
    check('A 结案后不算逾期', after.deviations.every((d) => d.overdue === false));
    check('A message 到期待复审 0 张', String(after.message).includes('到期待复审 0 张'), after.message);
}
{
    const { defs, exec } = await makeEnv('t73-B', ACC_MILESTONES);
    await fail3(defs, exec, { milestone: 'm1' });
    const res = await toolOf(defs, 'goal_item').execute({ action: 'accept', index: 1, evidence: 'node --test test/s4.test.mjs' }, exec);
    const after = await toolOf(defs, 'goal_query').execute({ what: 'status' }, exec);
    console.log('   B 通过后=' + JSON.stringify(after.deviations.map((d) => ({ status: d.status, overdue: d.overdue }))));
    check('B 失败带 ms + 通过不带 ms ⇒ 结案 closed', res.ok === true && after.deviations.length === 1 && after.deviations[0].status === 'closed');
}

// ═════════ ② 不误关别的验收 / 同条别的里程碑 ═════════
console.log('\n【②】不误关别的验收 / 同条别的里程碑');
{
    const { defs, exec } = await makeEnv('t73-C', ACC_MILESTONES);
    await fail3(defs, exec, { milestone: 'm1' });
    await toolOf(defs, 'goal_item').execute({ action: 'accept', index: 1, milestone: 'm2', evidence: 'node --test test/s4.test.mjs' }, exec);
    const after = await toolOf(defs, 'goal_query').execute({ what: 'status' }, exec);
    console.log('   C 同条下另一个里程碑成功 ⇒ 读侧=' + JSON.stringify(after.deviations.map((d) => d.status)));
    check('C m2 成功不关掉 m1 的偏差单', after.deviations.length === 1 && after.deviations[0].status === 'open');
}
{
    const { defs, exec } = await makeEnv('t73-D', ACC_MILESTONES);
    await fail3(defs, exec, { milestone: null });
    await toolOf(defs, 'goal_item').execute({ action: 'accept', index: 2, evidence: 'node --test test/s4.test.mjs' }, exec);
    const after = await toolOf(defs, 'goal_query').execute({ what: 'status' }, exec);
    console.log('   D 别的验收成功 ⇒ 读侧=' + JSON.stringify(after.deviations.map((d) => d.status)));
    check('D 别的验收成功不关掉本条偏差单', after.deviations.length === 1 && after.deviations[0].status === 'open');
}

// ═════════ ④ 老单（无身份锚点）回落标签匹配 ═════════
console.log('\n【④】老偏差单（无身份锚点）回落标签匹配');
{
    const { ledger, defs, exec } = await makeEnv('t73-F', ACC_MILESTONES, 0);
    const contract = await ledger.read('t73-F');
    const oldReason = '补证锁死：里程碑《子任务一》连续 2 次未通过｜最近一次分类 real-failure';
    await ledger.append({
        goalId: 't73-F', revision: await ledger.currentRevision('t73-F'), at: Date.now(), kind: 'deviation',
        from: contract, to: contract, reason: `正式偏差单：${oldReason}`, by: 'model',
        deviation: { reason: oldReason, compensation: '老单', dueAt: Date.now() + 604800000, status: 'open', createdAt: Date.now() },
    });
    await toolOf(defs, 'goal_item').execute({ action: 'accept', index: 1, milestone: 'm1', evidence: 'node --test test/s4.test.mjs' }, exec);
    const after = await toolOf(defs, 'goal_query').execute({ what: 'status' }, exec);
    console.log('   F 老单读侧=' + JSON.stringify(after.deviations.map((d) => d.status)));
    check('F 老单（无锚点）也能被结案（回落标签匹配）', after.deviations.length === 1 && after.deviations[0].status === 'closed');
}

// ═════════ ③ 环境类不登记不结案 ═════════
console.log('\n【③】环境类不登记、不结案');
{
    const ledger = createLedger(memoryLedgerPort());
    const exec = { agent: { session: { id: 't73-H' } } };
    let mode = 'fail';
    const defs = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger,
        runEvidence: async () => (mode === 'fail'
            ? { exitCode: 1, stdout: '', stderr: 'boom', failureKind: 'failed', envFailed: false, timedOut: false, errorCode: '' }
            : { exitCode: -1, stdout: '', stderr: 'EPERM', failureKind: 'env', envFailed: true, timedOut: false, errorCode: 'EPERM' }),
    });
    await toolOf(defs, 'goal_lifecycle').execute({ action: 'declare', objective: '看板目标', acceptance: ['跑通测试'] }, exec);
    await fail3(defs, exec, {});
    mode = 'env';
    const envRes = await toolOf(defs, 'goal_item').execute({ action: 'accept', index: 1, evidence: 'node --test test/s4.test.mjs' }, exec);
    const h = await ledger.history('t73-H');
    const after = await toolOf(defs, 'goal_query').execute({ what: 'status' }, exec);
    check('H 环境类诊断 category=env', envRes.diagnosis?.category === 'env');
    check('H 环境类不写 reject', h.filter((e) => e.kind === 'reject').length === 3, String(h.filter((e) => e.kind === 'reject').length));
    check('H 环境类不新登记偏差单', h.filter((e) => e.kind === 'deviation').length === 1, String(h.filter((e) => e.kind === 'deviation').length));
    check('H 环境类不结案已有 open 单', after.deviations.length === 1 && after.deviations[0].status === 'open');
}

// ═════════ ⑤ 身份锚点不污染老读数 ═════════
console.log('\n【⑤】偏差单带 accept 身份锚点 ⇒ 老读数一个字都不变');
{
    const { ledger, defs, exec } = await makeEnv('t73-G', ['跑通测试']);
    await fail3(defs, exec, {});
    const h = await ledger.history('t73-G');
    const contract = await ledger.read('t73-G');
    const devs = h.filter((e) => e.kind === 'deviation');
    console.log('   锚点落盘=' + JSON.stringify(devs[0].accept));
    check('G 锚点 checked=false', devs.length === 1 && devs[0].accept?.checked === false);
    check('G 锚点不是 accept 记录（kind=deviation、accept 记录数=0）', h.filter((e) => e.kind === 'accept').length === 0);
    check('G reduceAcceptanceChecks 不被点亮', [...reduceAcceptanceChecks(h, contract.acceptance).values()].every((v) => v.checked === false));
    check('G countRejections 只数 3 条真拒绝（偏差单没算成第 4 次）', countRejections(h.filter((e) => e.kind !== 'owe'), 0, '') === 3, String(countRejections(h.filter((e) => e.kind !== 'owe'), 0, '')));
    check('G 契约未被偏差单改', JSON.stringify(contract.acceptance).includes('跑通测试'));
}

// ═════════ 观察项（不计失败）：同名验收会误关 ═════════
console.log('\n【观察】同名两条验收');
{
    const { defs, exec } = await makeEnv('t73-I', ['跑通测试', '跑通测试']);
    await fail3(defs, exec, { index: 1 });
    await toolOf(defs, 'goal_item').execute({ action: 'accept', index: 2, evidence: 'node --test test/s4.test.mjs' }, exec);
    const after = await toolOf(defs, 'goal_query').execute({ what: 'status' }, exec);
    note('同名验收：第 2 条成功后的读侧=' + JSON.stringify(after.deviations.map((d) => d.status)), '认单只比验收条原文，不比 anchor 里的 index ⇒ 同名时会误关（F1，低危）');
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
        ['认单纯函数（按验收条原文匹配）', 'src/tools.js', 'const deviationBelongsToAccept = (entry, payload, want = {}) => {'],
        ['结案入口', 'src/tools.js', 'const closeDeviationsForAccept = async ({'],
        ['登记时写身份锚点', 'src/tools.js', '// ★★★ t72′（F2′ 结案按验收条原文认单）：**身份锚点**'],
        ['老语义：只认 accept', 'src/ledger.js', "if (entry.kind !== 'accept') continue;"],
        ['老语义：只认 reject', 'src/ledger.js', "if (entry.kind !== 'reject') break;"],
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
    for (const needle of ['F2′（正）', 'F2′（反）', '不许误关**别的验收**', '另一个里程碑', '环境类失败既不登记']) {
        check('新用例存在：' + needle, devTest.includes(needle));
    }
}

console.log('\n══════ 总结：' + (failures === 0 ? '5 条验收条全部成立' : failures + ' 项不过') + ' ══════');
process.exit(failures === 0 ? 0 : 1);
