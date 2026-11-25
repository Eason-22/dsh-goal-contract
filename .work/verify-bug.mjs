// 「目标已完成却不提示」修复的机器可验证据（goal_accept 用）。
// 用法：node plugins/dsh-goal-contract/.work/verify-bug.mjs <bug-1|bug-2>
import fs from 'node:fs';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const src = fs.readFileSync(path.join(here, '..', 'src', 'index.js'), 'utf8');

// 截出这次新增的那一段（从注释锚点之后 3000 字符内），只在这段里做判断，
// 避免撞上文件里别处的 goalCompletion / contractComplete 用法。
const anchor = src.indexOf('目标已完成提醒（2026-11-25 用户报障）');
const block = anchor >= 0 ? src.slice(anchor, anchor + 3000) : '';
// ★ 只扫**代码行**：注释里会提到旧实现用了 outcome.completed / refreshGoalCard
//   （那是在说明「以前错在哪」），扫注释会误判。教训：源码取证脚本必须先剥注释。
const codeOnly = block
    .split('\n')
    .filter((line) => {
        const t = line.trim();
        return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*');
    })
    .join('\n');

const checks = {
    // 完成态从账本纯计算，不经过路由抽取模型
    'bug-1': [
        ['注入段存在', () => block !== ''],
        ['用 ledger.goalCompletion 纯计算', () => codeOnly.includes('goalCompletion(doneHistory, doneContract.acceptance)')],
        ['代码里没有从 outcome 读完成态', () => !codeOnly.includes('outcome')],
        ['代码里没有调用抽取/模型', () => !codeOnly.includes('refreshGoalCard') && !codeOnly.includes('critic')],
    ],
    // 目标已完成 + 用户发新话 → 主动注入一次
    'bug-2': [
        ['注入段存在', () => block !== ''],
        ['文案带「【目标已完成】」', () => block.includes('【目标已完成】')],
        ['说清重开还是新增', () => block.includes('reopen') && block.includes('goal_amend')],
        ['真的注入（injectedSessionMessage）', () => block.includes('injectedSessionMessage(goalDoneText)')],
        ['按回合去重（一个用户回合只说一次）', () => block.includes('completedGoalSeen')],
    ],
};

const id = process.argv[2];
const list = checks[id];
if (!list) {
    console.error(`未知 id: ${id}（可用：${Object.keys(checks).join(' / ')}）`);
    process.exit(2);
}

let bad = 0;
for (const [label, fn] of list) {
    const ok = fn() === true;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
    if (!ok) bad += 1;
}
process.exit(bad === 0 ? 0 : 1);
