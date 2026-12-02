// task-35 临时脚本（用完即删）：把测试里「按旧工具名找定义 + 直接 execute」的写法改成新入口。
// 规则：
//   1) 变量绑定：<var> = defs.find((x) => x.name === 'goal_old')
//      → 把 'goal_old' 换成新入口名；
//   2) 调用：<var>.execute({ ... }) → 在参数对象最前面插入 action/what 判别键
//      （找**最近的前一次**绑定 ⇒ 作用域正确）；
//   3) goal_route → goal_contract：action 原样传下去（老 route 的 action 值
//      append/queue/skip/reopen/add/replace 在新入口里都合法）⇒ 不注入。
import fs from 'node:fs';
import path from 'node:path';

const TEST_DIR = process.argv[2];

// old → [newName, discriminatorKey|null, discriminatorValue|null]
const MAP = {
    goal_declare: ['goal_lifecycle', 'action', 'declare'],
    goal_complete: ['goal_lifecycle', 'action', 'complete'],
    goal_amend: ['goal_contract', 'action', 'amend'],
    goal_route: ['goal_contract', null, null],
    goal_ack: ['goal_claim', null, null],
    goal_contract_claim: ['goal_claim', null, null],
    goal_owe: ['goal_todo', 'action', 'owe'],
    goal_settle: ['goal_todo', 'action', 'settle'],
    goal_settle_queue: ['goal_todo', 'action', 'settleQueue'],
    goal_accept: ['goal_item', 'action', 'accept'],
    goal_milestone: ['goal_item', 'action', 'milestone'],
    goal_round: ['goal_item', 'action', 'round'],
    goal_status: ['goal_query', 'what', 'status'],
    goal_history: ['goal_query', 'what', 'history'],
    goal_debts: ['goal_query', 'what', 'debts'],
};

const report = [];

for (const file of fs.readdirSync(TEST_DIR).filter((f) => f.endsWith('.mjs')).sort()) {
    const full = path.join(TEST_DIR, file);
    const original = fs.readFileSync(full, 'utf8');
    let text = original;

    // ── 步骤 1：逐个 .execute( 调用，回溯找最近的前一次绑定 ──────────────
    const execRe = /(\w+)\.execute\(\s*\{/g;
    const edits = [];
    let m;
    while ((m = execRe.exec(text)) !== null) {
        const varName = m[1];
        const head = text.slice(0, m.index);
        const bindRe = new RegExp(
            `${varName}\\s*=\\s*[^;]*?\\.find\\(\\s*\\(?\\s*(\\w+)\\s*\\)?\\s*=>\\s*\\1\\.name\\s*===\\s*'(goal_\\w+)'`,
            'g',
        );
        let last = null;
        let b;
        while ((b = bindRe.exec(head)) !== null) {
            if (MAP[b[2]]) last = b[2];
        }
        if (!last) continue;
        const [, key, value] = MAP[last];
        if (!key) continue;
        edits.push({ at: m.index + m[0].length - 1, insert: `${key}: '${value}', ` });
    }
    // 从后往前插，避免偏移量失效
    for (const e of edits.reverse()) {
        text = text.slice(0, e.at) + e.insert + text.slice(e.at);
    }

    // ── 步骤 2：把所有 `.name === 'goal_old'` 换成新入口名 ───────────────
    text = text.replace(/(\.name\s*===\s*')(goal_\w+)(')/g, (whole, pre, name, post) => {
        if (!MAP[name]) return whole;
        return `${pre}${MAP[name][0]}${post}`;
    });

    if (text !== original) {
        fs.writeFileSync(full, text, 'utf8');
        report.push(`${file}: 注入 ${edits.length} 处判别键`);
    }
}

console.log(report.join('\n'));
console.log(`\n共改 ${report.length} 个文件。`);
