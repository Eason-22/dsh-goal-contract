/**
 * ★ t71 复审 t70 的修复：一次性实跑取证脚本（**只读**：只 import 仓库代码，不写任何仓库文件）。
 *
 * 跑法：node reports/2026-12-08-t71-verify.mjs
 * 退出码：0 = 全部通过；1 = 有项不过。
 *
 * 它证明什么（每一行都是实跑读数，不是文字自述）：
 *   F1  偏差单里写的分类 == 同一次调用的诊断分类 == 真实失败类型（真失败 / 原样重交各跑一遍）
 *   F2  后来补证通过 ⇒ 不留 open 的偏差单；读侧合成一张 closed、不算逾期
 *   F3  垫片自检：test/ 目录下每份 *.test.mjs 都被 test/index.js 引用（缺一份就红）
 *   O1  goal_todo 不再声明永不产出的 deviation/deviations；goal_query 仍声明（严格节点）
 *   O2  五个新字段「声明在、产出侧也在」
 *   1~6 六个审查点逐条重核
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort, countRejections, reduceAcceptanceChecks } from '../src/ledger.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const EXEC = { agent: { session: { id: 't71-verify' } } };
const toolOf = (defs, name) => defs.find((d) => d.name === name);
let failures = 0;
const check = (label, cond, detail = '') => {
    if (!cond) failures += 1;
    console.log(`${cond ? 'PASS' : 'FAIL'} | ${label}${detail ? ' | ' + detail : ''}`);
};

const newSession = () => ({ agent: { session: { id: 't71-verify-' + Math.random().toString(36).slice(2, 8) } } });

/** 造一个可控的验收环境：plan 里的 1 = 失败，0 = 通过。 */
async function makeEnv(plan, extra = {}) {
    const ledger = createLedger(memoryLedgerPort());
    const exec = newSession();
    let n = 0;
    const defs = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger,
        runEvidence: async () => {
            const code = plan[Math.min(n, plan.length - 1)];
            n += 1;
            return code === 1
                ? { exitCode: 1, stdout: '', stderr: 'assertion failed: 3 !== 4', failureKind: 'failed', envFailed: false, timedOut: false, errorCode: '' }
                : { exitCode: 0, stdout: 'ok', stderr: '', failureKind: 'ok', envFailed: false, timedOut: false, errorCode: '' };
        },
        ...extra,
    });
    await toolOf(defs, 'goal_lifecycle').execute({ action: 'declare', objective: '看板目标', acceptance: ['跑通测试套件'] }, exec);
    return { ledger, defs, exec };
}

// ═══════════════ F1：偏差单里写的分类 == 真实失败类型 ═══════════════
console.log('\n【F1】偏差单里写的分类 vs 真实失败类型');
{
    const { ledger, defs, exec } = await makeEnv([1, 1, 1, 1]);
    const accept = toolOf(defs, 'goal_item');
    const outs = [];
    for (const cmd of ['node --test test/f1-a.test.mjs', 'node --test test/f1-b.test.mjs', 'node --test test/f1-c.test.mjs']) {
        outs.push(await accept.execute({ action: 'accept', index: 1, evidence: cmd }, exec));
    }
    const h = await ledger.history(exec.agent.session.id);
    const rej = h.filter((e) => e.kind === 'reject');
    const dev = h.filter((e) => e.kind === 'deviation')[0];
    const lastRej = rej[rej.length - 1];
    const diagCat = outs[2].diagnosis?.category;
    const devCat = dev?.deviation?.reason.match(/最近一次分类 ([a-z-]+)/)?.[1];
    console.log('   真实失败读数: 退出码=' + lastRej.accept.exitCode + ' 证据=' + lastRej.accept.evidence);
    console.log('   同一次调用的诊断 category=' + diagCat);
    console.log('   偏差单里写的分类=' + devCat);
    check('F1 真失败 → 偏差单写 real-failure（不是 repeat-evidence）', diagCat === 'real-failure' && devCat === 'real-failure', `诊断=${diagCat} 偏差单=${devCat}`);
    check('F1 偏差单写的分类 == 同一次调用的诊断分类', devCat === diagCat);
}
{
    // 原样重交 ⇒ 偏差单应写 repeat-evidence（也是实话）
    const { ledger, defs, exec } = await makeEnv([1, 1, 1, 1]);
    const accept = toolOf(defs, 'goal_item');
    for (let i = 0; i < 3; i += 1) {
        await accept.execute({ action: 'accept', index: 1, evidence: 'node --test test/same.test.mjs' }, exec);
    }
    const h = await ledger.history(exec.agent.session.id);
    const dev = h.filter((e) => e.kind === 'deviation')[0];
    const devCat = dev?.deviation?.reason.match(/最近一次分类 ([a-z-]+)/)?.[1];
    console.log('   原样重交场景：偏差单里写的分类=' + devCat);
    check('F1 原样重交 → 偏差单写 repeat-evidence', devCat === 'repeat-evidence', String(devCat));
}

// ═══════════════ F2：后来通过 ⇒ 不留 open 偏差单 ═══════════════
console.log('\n【F2】后来补证通过 ⇒ 偏差单结案 / 不留假记录');
{
    const { ledger, defs, exec } = await makeEnv([1, 1, 1, 0]);
    const accept = toolOf(defs, 'goal_item');
    for (const cmd of ['node --test test/f2-a.test.mjs', 'node --test test/f2-b.test.mjs', 'node --test test/f2-c.test.mjs']) {
        await accept.execute({ action: 'accept', index: 1, evidence: cmd }, exec);
    }
    const before = await ledger.history(exec.agent.session.id);
    const q1 = await toolOf(defs, 'goal_query').execute({ what: 'status' }, exec);
    check('F2 失败三次后有一张 open 偏差单', q1.deviations.length === 1 && q1.deviations[0].status === 'open');
    const ok = await accept.execute({ action: 'accept', index: 1, evidence: 'node --test test/f2-d.test.mjs' }, exec);
    const h = await ledger.history(exec.agent.session.id);
    const q2 = await toolOf(defs, 'goal_query').execute({ what: 'status' }, exec);
    console.log('   第 4 次 ok=' + ok.ok + ' | 账本 deviation 条目=' + h.filter((e) => e.kind === 'deviation').map((e) => e.deviation.status).join(','));
    console.log('   读侧=' + JSON.stringify(q2.deviations.map((d) => ({ status: d.status, overdue: d.overdue }))) + ' | message=' + q2.message);
    check('F2 通过后账本里有结案记录（closed）', h.filter((e) => e.kind === 'deviation').some((e) => e.deviation.status === 'closed'));
    check('F2 读侧合成一张且是 closed', q2.deviations.length === 1 && q2.deviations[0].status === 'closed');
    check('F2 closed 不算逾期', q2.deviations.every((d) => d.overdue === false));
    check('F2 message 里到期待复审 0 张', String(q2.message).includes('到期待复审 0 张'), q2.message);
    check('F2 结案不篡改当初的原因', h.filter((e) => e.kind === 'deviation')[1].deviation.reason === before.filter((e) => e.kind === 'deviation')[0].deviation.reason);
}
{
    const { ledger, defs, exec } = await makeEnv([1, 1, 0]);
    const accept = toolOf(defs, 'goal_item');
    for (const cmd of ['node --test test/f2x-a.test.mjs', 'node --test test/f2x-b.test.mjs', 'node --test test/f2x-c.test.mjs']) {
        await accept.execute({ action: 'accept', index: 1, evidence: cmd }, exec);
    }
    const h = await ledger.history(exec.agent.session.id);
    const q = await toolOf(defs, 'goal_query').execute({ what: 'status' }, exec);
    check('F2 第三次就通过 ⇒ 账本里一条偏差单都没有', h.filter((e) => e.kind === 'deviation').length === 0);
    check('F2 读侧也没有偏差单', q.deviations.length === 0);
    check('F2 message 里不出现「正式偏差单」', !String(q.message).includes('正式偏差单'), q.message);
}

// ═══════════════ F3：垫片自检 ═══════════════
console.log('\n【F3】垫片自检：test/ 下每份 *.test.mjs 都被 test/index.js 引用');
{
    const src = fs.readFileSync(path.join(ROOT, 'test', 'index.js'), 'utf8');
    const names = new Set(Array.from(src.matchAll(/['"]\.\/([^'"]+\.test\.mjs)['"]/g)).map((m) => path.basename(m[1])));
    const onDisk = fs.readdirSync(path.join(ROOT, 'test')).filter((f) => f.endsWith('.test.mjs'));
    const missing = onDisk.filter((f) => !names.has(f));
    check('F3 垫片自检：漏引用的用例数为 0', missing.length === 0, 'missing=' + missing.join(','));
    for (const f of ['accept-diagnosis.test.mjs', 'acceptance-preflight.test.mjs', 'deviation.test.mjs']) {
        check('F3 t70/t29 的用例已进验收命令：' + f, names.has(f));
    }
}

// ═══════════════ O1 / O2：schema 声明 ═══════════════
console.log('\n【O1 / O2】schema 声明');
{
    const { defs } = await makeEnv([1]);
    const todo = toolOf(defs, 'goal_todo');
    const query = toolOf(defs, 'goal_query');
    const item = toolOf(defs, 'goal_item');
    // ── O1 的 grep 读数：GOAL_TODO_OUTPUT 块里还有没有 deviation / deviations 的**字段声明行**
    const toolsSrc = fs.readFileSync(path.join(ROOT, 'src', 'tools.js'), 'utf8');
    const todoBlock = toolsSrc.slice(toolsSrc.indexOf('const GOAL_TODO_OUTPUT'), toolsSrc.indexOf('const GOAL_LIFECYCLE_OUTPUT'));
    const declHits = todoBlock.split('\n').filter((line) => /^\s*(deviation|deviations)\s*:/.test(line));
    console.log('   grep 读数：GOAL_TODO_OUTPUT 里 "deviation:" / "deviations:" 字段声明行数=' + declHits.length);
    console.log('   grep 读数：goal_todo 的 schema.properties 里 deviation=' + String(todo.output.schema.properties.deviation) + ' / deviations=' + String(todo.output.schema.properties.deviations));
    check('O1 goal_todo 的 schema 源码里已无 deviation/deviations 字段声明（grep 读数=0）', declHits.length === 0, declHits.join(' | '));
    check('O1 goal_todo 不再声明 deviation / deviations', todo.output.schema.properties.deviation === undefined && todo.output.schema.properties.deviations === undefined);
    check('O1 goal_query 仍声明 deviations（严格节点）', query.output.schema.properties.deviations?.items?.additionalProperties === false);
    // ── O2 的 grep 读数：硬断言用例文件里逐个点名了哪几个字段
    const diagTest = fs.readFileSync(path.join(ROOT, 'test', 'accept-diagnosis.test.mjs'), 'utf8');
    const five = ['props.diagnosis', 'props.needsHuman', 'props.reviewerAbstained', 'props.reviewNextStep', 'acceptancePreflight'];
    const covered = five.filter((needle) => diagTest.includes(needle));
    console.log('   grep 读数：硬断言用例点名的字段 ' + covered.length + '/' + five.length + ' → ' + covered.join(' / '));
    check('O2 硬断言覆盖五个字段', covered.length === five.length, covered.join('/'));
    for (const k of ['diagnosis', 'needsHuman', 'reviewerAbstained', 'reviewNextStep']) {
        check('O2 goal_item 声明 ' + k, item.output.schema.properties[k] !== undefined);
    }
    check('O2 goal_lifecycle / goal_contract 声明 acceptancePreflight', toolOf(defs, 'goal_lifecycle').output.schema.properties.acceptancePreflight !== undefined && toolOf(defs, 'goal_contract').output.schema.properties.acceptancePreflight !== undefined);
}

// ═══════════════ 1~6 六个审查点重核 ═══════════════
console.log('\n【1~6】六个审查点重核');
{
    // ① 真失败不给「可以勾」；诊断只挂在失败路径
    const { ledger, defs, exec } = await makeEnv([1]);
    const accept = toolOf(defs, 'goal_item');
    const bad = await accept.execute({ action: 'accept', index: 1, evidence: 'node --test test/a.test.mjs' }, exec);
    check('① 真失败 canMark=false', bad.diagnosis?.canMark === false, bad.diagnosis?.category);
    check('① 真失败 nextSteps 里无「勾」', !JSON.stringify(bad.diagnosis?.nextSteps).includes('勾'));
    check('① 真失败 message 里无「可以勾」', !String(bad.message).includes('可以勾'));
    const hBad = await ledger.history(exec.agent.session.id);
    check('① 账本里没有 diagnosis 字样', !JSON.stringify(hBad).includes('diagnosis'));
    check('① reject 记录形状没变', Object.keys(hBad.filter((e) => e.kind === 'reject')[0].accept).sort().join(',') === 'checked,evidence,exitCode,index,text');
}
{
    const { defs, exec } = await makeEnv([0]);
    const good = await toolOf(defs, 'goal_item').execute({ action: 'accept', index: 1, evidence: 'node --test test/a.test.mjs' }, exec);
    check('① 成功路径不挂 diagnosis', good.ok === true && !('diagnosis' in good), Object.keys(good).join(','));
}
{
    const { defs, exec } = await makeEnv([0]);
    const d = await toolOf(defs, 'goal_lifecycle').execute({ action: 'declare', objective: '看板目标', acceptance: ['跑通测试并且更新 README，然后发版'] }, exec);
    const a = await toolOf(defs, 'goal_contract').execute({ action: 'amend', reason: '这是一段足够长的理由文本', objective: '新目标文本', acceptance: ['跑通测试并且更新 README'] }, exec);
    check('② 预检只提示不拦（declare ok / blocking=false）', d.ok === true && d.acceptancePreflight?.blocking === false, 'issues=' + d.acceptancePreflight?.issues?.length);
    check('② 预检只提示不拦（amend ok / blocking=false）', a.ok === true && a.acceptancePreflight?.blocking === false, 'issues=' + a.acceptancePreflight?.issues?.length);
    check('② message 说「这次声明已经生效」', String(d.message).includes('已经生效'));
}
{
    const { ledger, defs, exec } = await makeEnv([0, 0, 0, 0], {
        reviewEvidence: async () => ({ verdict: 'insufficient', reason: '证据不够充分' }),
    });
    const ins = await toolOf(defs, 'goal_item').execute({ action: 'accept', index: 1, evidence: 'node --test test/a.test.mjs' }, exec);
    check('④ insufficient 补一句可执行的下一步', typeof ins.reviewNextStep === 'string' && ins.reviewNextStep.includes('照着做不到'));
    check('④ insufficient 原文照留', String(ins.message).includes('证据不够充分'));
}
{
    const { ledger, defs, exec } = await makeEnv([0], {
        reviewEvidence: async () => ({ verdict: 'needs-human', reason: '这条只能由人定' }),
    });
    const nh = await toolOf(defs, 'goal_item').execute({ action: 'accept', index: 1, evidence: 'node --test test/a.test.mjs' }, exec);
    const h = await ledger.history(exec.agent.session.id);
    check('④ needs-human 显式弃权（needsHuman / reviewerAbstained）', nh.needsHuman === true && nh.reviewerAbstained === true);
    check('④ needs-human message 含【二审已弃权交人】', String(nh.message).includes('【二审已弃权交人】'));
    check('④ needs-human 只记 pause，不写 reject、不登记偏差单', h.filter((e) => e.kind === 'pause').length === 1 && h.filter((e) => e.kind === 'reject').length === 0 && h.filter((e) => e.kind === 'deviation').length === 0);
}
{
    // ⑤ 环境类失败
    const ledger = createLedger(memoryLedgerPort());
    const exec = newSession();
    const defs = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger,
        runEvidence: async () => ({ exitCode: -1, stdout: '', stderr: 'EPERM', failureKind: 'env', envFailed: true, timedOut: false, errorCode: 'EPERM' }),
    });
    await toolOf(defs, 'goal_lifecycle').execute({ action: 'declare', objective: '看板目标', acceptance: ['跑通测试套件'] }, exec);
    const accept = toolOf(defs, 'goal_item');
    const rs = [];
    for (const cmd of ['node --test test/e1.test.mjs', 'node --test test/e2.test.mjs', 'node --test test/e3.test.mjs']) {
        rs.push(await accept.execute({ action: 'accept', index: 1, evidence: cmd }, exec));
    }
    const h = await ledger.history(exec.agent.session.id);
    check('⑤ 环境类诊断 category=env', rs[0].diagnosis?.category === 'env');
    check('⑤ 环境类 countsAsRetryAttempt=false', rs[0].diagnosis?.countsAsRetryAttempt === false);
    check('⑤ 环境类不写 reject', h.filter((e) => e.kind === 'reject').length === 0);
    check('⑤ 环境类不登记偏差单', h.filter((e) => e.kind === 'deviation').length === 0);
    check('⑤ 环境类不占补证次数（三次都不 escalate）', rs.every((r) => r.escalated === undefined));
}
{
    // ③ 老账本语义 + 偏差单是新 kind
    const { ledger, defs, exec } = await makeEnv([1, 1, 1, 1]);
    const accept = toolOf(defs, 'goal_item');
    for (const cmd of ['node --test test/s1.test.mjs', 'node --test test/s2.test.mjs', 'node --test test/s3.test.mjs', 'node --test test/s4.test.mjs']) {
        await accept.execute({ action: 'accept', index: 1, evidence: cmd }, exec);
    }
    const h = await ledger.history(exec.agent.session.id);
    const contract = await ledger.read(exec.agent.session.id);
    const q = await toolOf(defs, 'goal_query').execute({ what: 'status' }, exec);
    check('③ 偏差单不写 accept', h.filter((e) => e.kind === 'accept').length === 0);
    check('③ 偏差单不改契约', JSON.stringify(contract.acceptance).includes('跑通测试套件'));
    check('③ reduceAcceptanceChecks 不被偏差单点亮', [...reduceAcceptanceChecks(h, contract.acceptance).values()].length === 0);
    check('③ countRejections 跳过 deviation 后仍连着数', countRejections(h.filter((e) => e.kind !== 'owe'), 0, '') === 4, String(countRejections(h.filter((e) => e.kind !== 'owe'), 0, '')));
    check('③ 偏差单是新 kind（账本里有 kind=deviation）', h.filter((e) => e.kind === 'deviation').length >= 1);
    check('③ 读侧 deviations 条目严格 8 键', JSON.stringify(Object.keys(q.deviations[0]).sort()) === JSON.stringify(['at', 'compensation', 'createdAt', 'dueAt', 'overdue', 'reason', 'revision', 'status']), Object.keys(q.deviations[0]).join(','));
}

// ═══════════════ ⑥ 产出侧 ↔ schema ═══════════════
console.log('\n【⑥】产出侧 ↔ strict schema 双向校验');
{
    const { defs, exec } = await makeEnv([1]);
    const item = toolOf(defs, 'goal_item');
    const produced = await item.execute({ action: 'accept', index: 1, evidence: 'node --test test/a.test.mjs' }, exec);
    const walk = (schema, value, at, out) => {
        if (!schema || typeof schema !== 'object') return;
        if (schema.type === 'object' && value && typeof value === 'object' && !Array.isArray(value)) {
            const props = schema.properties ?? {};
            if (schema.additionalProperties === false) {
                for (const k of Object.keys(value)) if (!(k in props)) out.push(at + ': 多出未声明的键 ' + k);
            }
            for (const req of (schema.required ?? [])) if (!(req in value)) out.push(at + ': 缺 required 键 ' + req);
            for (const [k, sub] of Object.entries(props)) if (k in value) walk(sub, value[k], at + '.' + k, out);
        }
        if (schema.type === 'array' && Array.isArray(value) && schema.items) {
            value.forEach((one, i) => walk(schema.items, one, at + '[' + i + ']', out));
        }
    };
    const out = [];
    walk(item.output.schema, produced, 'goal_item(accept 失败)', out);
    check('⑥ goal_item 产出侧无未声明键 / required 齐', out.length === 0, out.join(' | '));
    console.log('   goal_item(accept 失败) 返回键=' + Object.keys(produced).join(','));
}

// ═══════════════ 6 点逐条结论 + file:line（机械核对：那一行必须真的写着那句话） ═══════════════
console.log('\n【6 点逐条结论 · file:line 机械核对】');
{
    const lineOf = (rel, needle) => {
        const lines = fs.readFileSync(path.join(ROOT, rel), 'utf8').split('\n');
        const idx = lines.findIndex((l) => l.includes(needle));
        return idx === -1 ? null : idx + 1;
    };
    const anchors = [
        ['① 诊断构造', 'src/tools.js', 'const buildRejectDiagnosis = (input = {}) => {'],
        ['① message 短段（不复述证据原文）', 'src/tools.js', 'const diagnosisLines = (diagnosis) => {'],
        ['① 真失败不许勾（canMark=false）', 'src/accept-precheck.js', "canMark: category === 'real-failure' ? false : null,"],
        ['② 预检内核（blocking 恒 false）', 'src/accept-precheck.js', 'export function preflightAcceptance(acceptance) {'],
        ['③ 偏差单登记（F1/F2 的核心）', 'src/tools.js', 'const recordDeviationAtLock = async ({'],
        ['③ 偏差单结案（F2）', 'src/tools.js', 'const closeDeviationsForAccept = async ({'],
        ['③ 读侧合成（F2）', 'src/tools.js', 'function collapseDeviations(rows) {'],
        ['③ 新 kind 白名单', 'src/ledger.js', "export const LEDGER_DEVIATION_KINDS = Object.freeze(['deviation']);"],
        ['③ 补证计数跳过偏差单', 'src/ledger.js', 'if (LEDGER_DEVIATION_KINDS.includes(entry.kind)) continue;'],
        ['③ 老语义：只认 accept', 'src/ledger.js', "if (entry.kind !== 'accept') continue;"],
        ['③ 老语义：契约只认 declare/amend', 'src/ledger.js', "entry?.kind === 'declare' || entry?.kind === 'amend'"],
        ['④ 二审理由可执行判定', 'src/critic.js', 'export function judgeReasonActionable(reason) {'],
        ['④ 二审弃权交人', 'src/critic.js', 'export function executableReviewerReason(review, options = {}) {'],
        ['⑤ 环境类判定（优先于真失败）', 'src/accept-precheck.js', "'env',"],
        ['⑥ 新字段声明 · acceptancePreflight', 'src/tools.js', "acceptancePreflight: { type: 'object' },"],
        ['⑥ 新字段声明 · diagnosis', 'src/tools.js', "diagnosis: { type: 'object' },"],
        ['⑥ 新字段声明 · deviationsReadable', 'src/tools.js', "deviationsReadable: { type: 'boolean' },"],
    ];
    for (const [label, rel, needle] of anchors) {
        const n = lineOf(rel, needle);
        check('file:line 可核对 —— ' + label + '（' + rel + ':' + n + '）', n !== null, rel + ':' + n);
    }
}

// ═══════════════ 写区外 3 份用例文件的核对 ═══════════════
console.log('\n【写区外 3 份用例文件】');
{
    for (const rel of ['test/deviation.test.mjs', 'test/accept-diagnosis.test.mjs', 'test/accept-env-failure.test.mjs']) {
        const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
        const cases = (text.match(/^test\(/gm) ?? []).length;
        const skips = (text.match(/test\.skip|test\.todo|\.only\(/g) ?? []).length;
        const prodWrites = (text.match(/writeFileSync|appendFile|mkdirSync|rmSync/g) ?? []).length;
        console.log('   ' + rel + '：' + text.split('\n').length + ' 行 / ' + cases + ' 例 / 跳过或待办标记 ' + skips + ' 处 / 写文件动作 ' + prodWrites + ' 处');
        check(rel + '：没有把用例改成跳过或待办', skips === 0);
        check(rel + '：没有写文件的动作（只读生产代码）', prodWrites === 0);
    }
    const diag = fs.readFileSync(path.join(ROOT, 'test', 'accept-diagnosis.test.mjs'), 'utf8');
    const env = fs.readFileSync(path.join(ROOT, 'test', 'accept-env-failure.test.mjs'), 'utf8');
    const dev = fs.readFileSync(path.join(ROOT, 'test', 'deviation.test.mjs'), 'utf8');
    check('test/deviation.test.mjs 里有 F1 与 F2 的回归用例', dev.includes('F1：真失败') && dev.includes('F2：后来补证通过') && dev.includes('F2：补证通过后没有留下任何 open'));
    check('test/accept-diagnosis.test.mjs 里有 O2 硬断言用例', diag.includes('删掉声明必须变红'));
    check('test/accept-env-failure.test.mjs 里有「环境类不登记偏差单」用例', env.includes('环境类失败**不登记**正式偏差单'));
}

console.log('\n══════ 总结：' + (failures === 0 ? '全部通过' : failures + ' 项不过') + ' ══════');
process.exit(failures === 0 ? 0 : 1);