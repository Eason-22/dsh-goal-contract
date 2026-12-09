/**
 * ★ t58 审查 t56 的取证脚本（**只读**：只 import 仓库代码，不写任何仓库文件）。
 *
 * 跑法：node reports/2026-12-08-t58-verify.mjs
 * 退出码：0 = 5 条验收条全部成立；1 = 有条不过。
 *
 * 覆盖：① 面板徽标分类与**服务端权威分类**逐条对照（用服务端自己的场景样本）；
 *      ② 检测器卡：读走 GET / 写走 POST / 失败有中文原因 / 不显示假状态；
 *      ③ 偏差单在未完结事项区可见可展开；
 *      ④ 面板结构没回归（诊断区没拒绝时一个节点都不加 / 三列 / 铃铛 / 设置卡位置）；
 *      ⑤ dist 与 src 同步。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { classifyReject } from './../src/accept-precheck.js';
import {
    classifyRejectForBadge,
    formatRejectBadge,
    formatRejectDiagnosis,
    reduceRejectDiagnoses,
    reduceDeviationRows,
    REJECT_NEXT_STEPS_BY_CATEGORY,
    SENTINEL_MODE_ROUTE,
    SENTINEL_MODE_LABELS,
    SENTINEL_ERROR_REASONS,
    describeSentinelMode,
    buildSentinelModeRequestInit,
    describeSentinelError,
} from './../src/client.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
let failures = 0;
const check = (label, cond, detail = '') => {
    if (!cond) failures += 1;
    console.log(`${cond ? 'PASS' : 'FAIL'} | ${label}${detail ? ' | ' + detail : ''}`);
};
const note = (label, detail = '') => console.log(`NOTE | ${label}${detail ? ' | ' + detail : ''}`);

const REJECT_TEMPLATE = (reason, accept, extra = {}) => ({
    kind: 'reject',
    reason,
    accept: { index: 0, checked: false, text: '', evidence: '', exitCode: -1, ...accept },
    ...extra,
});

// ═════════ ① 面板徽标 vs 服务端权威分类（拿服务端自己的场景样本对照） ═════════
console.log('\n【①】面板徽标分类 vs 服务端权威分类（同一批账本 reject 记录）');
{
    const samples = [
        ['① 环境 · 命令不存在(127)', REJECT_TEMPLATE('找不到命令', { evidence: 'x', exitCode: 127, text: 'a' })],
        ['① 环境 · 中断(129)', REJECT_TEMPLATE('npm run e2e', { evidence: 'x', exitCode: 129, text: 'a' })],
        ['① 环境 · 退出码 128', REJECT_TEMPLATE('命令被中止', { evidence: 'x', exitCode: 128, text: 'a' })],
        ['② 证据脆 · 引号未闭合', REJECT_TEMPLATE('引号未闭合', { evidence: 'x', exitCode: 1, text: 'a' })],
        ['③ 二审说不够 · 普通', REJECT_TEMPLATE('二审说证据不够', { evidence: 'x', exitCode: 0, text: 'a' })],
        ['④ 标准不可证 · 复合', REJECT_TEMPLATE('二审说证据不够', { evidence: 'x', exitCode: 0, text: 'a 并且 b' })],
        ['④ 实现细节', REJECT_TEMPLATE('二审说证据不够', { evidence: 'x', exitCode: 0, text: 'flag 是 false' })],
        ['④ 不可证 · 主观', REJECT_TEMPLATE('二审说证据不够', { evidence: 'x', exitCode: 0, text: '体验更好' })],
        ['⑤ 真失败', REJECT_TEMPLATE('证据命令真的跑了并失败了', { evidence: 'x', exitCode: 1, text: 'a' })],
        ['⑥ 说不清的文案', REJECT_TEMPLATE('说不清的文案', { evidence: 'x', exitCode: -1, text: 'a' })],
        ['⑦ 二审挂了 · 复核超时', REJECT_TEMPLATE('复核超时', { evidence: 'x', exitCode: 0, text: 'a' })],
        ['⑧ 原样重交', REJECT_TEMPLATE('原样重交', { evidence: 'x', exitCode: 1, text: 'a' })],
        ['⑨ 验收被整段替换', REJECT_TEMPLATE('整段替换', { evidence: 'x', exitCode: 0, text: 'a' })],
        ['⑩ 环境 · EPERM', REJECT_TEMPLATE('命令跑不起来（EPERM）', { evidence: 'x', exitCode: -1, text: 'a' })],
        ['⑪ 复合（并且）', REJECT_TEMPLATE('证据命令真的跑了并失败了', { evidence: 'x', exitCode: 1, text: '登录能成功并且能退出' })],
        ['⑫ 脆 · 路径不对', REJECT_TEMPLATE('路径不对', { evidence: 'x', exitCode: 1, text: 'a' })],
        ['真实拒因 · 环境(EPERM)', REJECT_TEMPLATE('证据命令没跑起来（EPERM）', { evidence: 'x', exitCode: -1, text: 'a' })],
        ['真实拒因 · 超时', REJECT_TEMPLATE('证据命令超时（超过 120000ms 没跑完，按失败计）：node --test test/a.test.mjs', { evidence: 'x', exitCode: -1, text: 'a' })],
        ['真实拒因 · 退出码非 0', REJECT_TEMPLATE('证据没通过（退出码 1）', { evidence: 'x', exitCode: 1, text: 'a' })],
        ['真实拒因 · 二审说不够', REJECT_TEMPLATE('验收员说证据不够：证据不够充分', { evidence: 'x', exitCode: 0, text: 'a' })],
        ['真实拒因 · 原样重交', REJECT_TEMPLATE('这条证据和之前被拒的那条一模一样（已经连续被拒 2 次），再跑一遍不会有新结果', { evidence: 'x', exitCode: -1, text: 'a' })],
        ['真实拒因 · 多条没过', REJECT_TEMPLATE('多条证据里有 2 条没通过：cmd1、cmd2', { evidence: 'x', exitCode: 1, text: 'a' })],
        ['空记录（缺字段）', { kind: 'reject' }],
    ];
    let same = 0;
    const diffs = [];
    for (const [label, record] of samples) {
        const server = classifyReject(record).category;
        const panel = classifyRejectForBadge(record, record.accept?.text ?? '');
        if (server === panel) same += 1;
        else diffs.push(`${label}: 服务端=${server} 面板=${panel}`);
        console.log('   ' + label + ' ⇒ 服务端=' + server + ' / 面板=' + panel + ' / 徽标=' + formatRejectBadge(panel));
    }
    console.log('   一致 ' + same + '/' + samples.length);
    check('① 面板与服务端在 ' + samples.length + ' 条样本上全一致', diffs.length === 0, diffs.join(' | '));
    // 服务端给了 diagnosis 时面板必须直接用它
    const withDiag = { ...REJECT_TEMPLATE('证据命令真的跑了并失败了', { evidence: 'x', exitCode: 1, text: 'a' }), diagnosis: { category: 'env' } };
    check('① 记录里带 diagnosis.category 时面板直接用服务端口径', classifyRejectForBadge(withDiag, 'a') === 'env');
    // 真失败：面板永不给「可以勾」
    const realDiag = formatRejectDiagnosis(REJECT_TEMPLATE('证据命令真的跑了并失败了', { evidence: 'x', exitCode: 1, text: 'a' }), 'a');
    check('① 真失败 canMark=false 且下一步里无「勾」', realDiag.canMark === false && !JSON.stringify(realDiag.nextSteps).includes('勾'));
}

// ═════════ ①b 诊断列表只认账本里的 reject 记录 ═════════
console.log('\n【①b】诊断区数据源 = 账本里的 reject 记录');
{
    const entries = [
        { kind: 'declare', revision: 1 },
        REJECT_TEMPLATE('引号未闭合', { evidence: 'x', exitCode: 1, text: '跑通测试' }),
        { kind: 'accept', accept: { index: 0, checked: true, text: '跑通测试', evidence: 'x', exitCode: 0 } },
    ];
    const rows = reduceRejectDiagnoses(entries, [{ title: '跑通测试', milestones: [] }]);
    check('①b 有拒绝 ⇒ 出一条诊断', rows.length === 1, JSON.stringify(rows.map((r) => r.category)));
    check('①b 诊断带徽标 + 三个下一步', rows.length === 1 && rows[0].badge !== '' && rows[0].nextSteps.length === 3);
    check('①b 没有拒绝 ⇒ 一条都不出', reduceRejectDiagnoses([{ kind: 'declare' }], [{ title: '跑通测试' }]).length === 0);
    check('①b 契约里没有的验收原文不出现（文本即身份）', reduceRejectDiagnoses(entries, [{ title: '别的条目' }]).length === 0);
}

// ═════════ ② 检测器卡：路由 / 失败中文原因 / 不显示假状态 ═════════
console.log('\n【②】设置页检测器卡');
{
    check('② 路由与服务端一致（api/dsh-goal-contract/sentinel）', SENTINEL_MODE_ROUTE === 'api/dsh-goal-contract/sentinel', SENTINEL_MODE_ROUTE);
    check('② 模式标签两档', SENTINEL_MODE_LABELS.active === '新判定' && SENTINEL_MODE_LABELS.legacy === '老判定');
    const init = buildSentinelModeRequestInit('legacy', 's-1');
    check('② 写请求是 POST + 带 mode/sessionId', init.method === 'POST' && JSON.stringify(init.body).includes('legacy') && JSON.stringify(init.body).includes('s-1'), JSON.stringify(init.body));
    const src = fs.readFileSync(path.join(ROOT, 'src', 'client.js'), 'utf8');
    check('② 卡片真的 fetch 那条路由（GET + POST）', /fetch\(SENTINEL_MODE_ROUTE, \{ method: 'GET' \}\)/.test(src) && /fetch\(SENTINEL_MODE_ROUTE, buildSentinelModeRequestInit/.test(src));
    check('② 失败有中文原因（认不出的码也说清「这次没切」）', /这次没切/u.test(String(SENTINEL_ERROR_REASONS[Object.keys(SENTINEL_ERROR_REASONS)[0]] ?? '')) && /这次没切/u.test(describeSentinelError('some-unknown-code')), describeSentinelError('some-unknown-code'));
    check('② 模式描述：认不出的模式不编一个假状态', describeSentinelMode('garbage').mode !== 'garbage', JSON.stringify(describeSentinelMode('garbage')));
}

// ═════════ ③ 偏差单展示 ═════════
console.log('\n【③】偏差单在未完结事项区');
{
    const entries = [
        { kind: 'deviation', at: 10, revision: 1, deviation: { reason: '标准不可证', compensation: '已有落档证据', dueAt: 1000, status: 'open', createdAt: 10 } },
        { kind: 'deviation', at: 20, revision: 1, deviation: { reason: '另一条', compensation: '', dueAt: 9000, status: 'reviewed', createdAt: 20 } },
        { kind: 'reject', at: 30, reason: '不是偏差单' },
    ];
    const rows = reduceDeviationRows(entries, { now: 2000 });
    check('③ 只认 kind=deviation', rows.length === 2, String(rows.length));
    check('③ 状态与到期可见', rows[0].status === 'open' && rows[0].overdue === true && rows[1].overdue === false, JSON.stringify(rows.map((r) => ({ s: r.status, o: r.overdue }))));
    check('③ 没有偏差单 ⇒ 空', reduceDeviationRows([{ kind: 'reject' }], { now: 1 }).length === 0);
    const src = fs.readFileSync(path.join(ROOT, 'src', 'client.js'), 'utf8');
    check('③ 未完结事项区挂了偏差单组件', /panel-deviation-group/.test(src) && /reduceDeviationRows\(/.test(src));
}

// ═════════ ④ 结构没回归 ═════════
console.log('\n【④】面板结构回归');
{
    const src = fs.readFileSync(path.join(ROOT, 'src', 'client.js'), 'utf8');
    check('④ 诊断区是展开数组（没拒绝就不渲染节点）', /rejectDiagnoses\.length === 0\s*\n?\s*\?\s*\[\]/u.test(src) && /dashboardDeviations\.length === 0/u.test(src), src.match(/rejectDiagnoses\.length === 0[^)]*\)?/u)?.[0] ?? '');
    check('④ 三列结构还在（接下来做什么列）', /接下来做什么/u.test(src));
    check('④ 设置卡位置：检测器卡与二审/抽取模型/轮次控制并列', /sentinel-card/u.test(src));
    check('④ 面板里没有自己写一套「切换成功」的假状态', !/mode-switched-ok/u.test(src));
}

// ═════════ ⑤ dist 与 src 同步 ═════════
console.log('\n【⑤】dist 与 src 同步');
{
    const distPath = path.join(ROOT, 'dist', 'client.js');
    const exists = fs.existsSync(distPath);
    check('⑤ dist/client.js 存在', exists);
    if (exists) {
        const dist = fs.readFileSync(distPath, 'utf8');
        check('⑤ dist 里含 t56 新增的三块（诊断区 / 检测器卡 / 偏差单）', /sentinel-card/u.test(dist) && /panel-deviation-group/u.test(dist) && /classifyRejectForBadge/u.test(dist));
        check('⑤ dist 里含与 src 相同的路由常量', dist.includes('api/dsh-goal-contract/sentinel'));
    }
}

// ═════════ ①c 三个下一步：面板表 vs 服务端权威表 ═════════
console.log('\n【①c】三个下一步：面板自己那张表 vs 服务端权威 nextSteps');
{
    const stepSamples = {
        env: { kind: 'reject', reason: '证据命令没跑起来（EPERM）', accept: { index: 0, checked: false, text: 'a', evidence: 'x', exitCode: -1 } },
        'brittle-evidence': { kind: 'reject', reason: '引号未闭合', accept: { index: 0, checked: false, text: 'a', evidence: 'x', exitCode: 1 } },
        'evidence-mismatch': { kind: 'reject', reason: '验收员说证据不够：证据不够充分', accept: { index: 0, checked: false, text: 'a', evidence: 'x', exitCode: 0 } },
        compound: { kind: 'reject', reason: '证据没通过（退出码 1）', accept: { index: 0, checked: false, text: 'a 并且 b', evidence: 'x', exitCode: 1 } },
        'implementation-detail': { kind: 'reject', reason: '证据没通过（退出码 1）', accept: { index: 0, checked: false, text: 'flag 是 false', evidence: 'x', exitCode: 1 } },
        unprovable: { kind: 'reject', reason: '证据没通过（退出码 1）', accept: { index: 0, checked: false, text: '体验更好', evidence: 'x', exitCode: 1 } },
        'real-failure': { kind: 'reject', reason: '证据没通过（退出码 1）', accept: { index: 0, checked: false, text: 'a', evidence: 'x', exitCode: 1 } },
        'reviewer-down': { kind: 'reject', reason: '复核超时', accept: { index: 0, checked: false, text: 'a', evidence: 'x', exitCode: 0 } },
        'repeat-evidence': { kind: 'reject', reason: '原样重交', accept: { index: 0, checked: false, text: 'a', evidence: 'x', exitCode: 1 } },
        'acceptance-replaced': { kind: 'reject', reason: '整段替换', accept: { index: 0, checked: false, text: 'a', evidence: 'x', exitCode: 0 } },
        unknown: { kind: 'reject', reason: '说不清的文案', accept: { index: 0, checked: false, text: 'a', evidence: 'x', exitCode: -1 } },
    };
    let diff = 0;
    for (const [cat, rec] of Object.entries(stepSamples)) {
        const server = classifyReject(rec).nextSteps.map((s) => s.action);
        const panel = REJECT_NEXT_STEPS_BY_CATEGORY[cat].map((r) => r[0]);
        const same = server.join('|') === panel.join('|');
        if (!same) diff += 1;
        console.log('   ' + (same ? '一致 ' : '★不同') + ' ' + cat + ' | 服务端=' + server.join('/') + ' | 面板=' + panel.join('/'));
    }
    console.log('   不一致 ' + diff + '/' + Object.keys(stepSamples).length + ' 类');
    note('F2：面板的三个下一步是**另写的一张表**（REJECT_NEXT_STEPS_BY_CATEGORY），与服务端权威 nextSteps 有 ' + diff + ' 类不一致', '即使记录里带了服务端 diagnosis.nextSteps，面板也仍用自己的表');
}

console.log('\n══════ 总结：' + (failures === 0 ? '5 条验收条全部成立' : failures + ' 项不过') + ' ══════');
process.exit(failures === 0 ? 0 : 1);
