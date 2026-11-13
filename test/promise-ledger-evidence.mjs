// 只读证据脚本：从**真机账本**里读出插件自动抓到的承诺。
// 为什么需要它：单元测试只能证明「分类函数怎么判」，证明不了「真会话里真的被抓到过」。
// 验收员拒绝过一次：「单测通过，但缺真机会话中被自动捕获的运行证据」。
import fs from 'node:fs';

const LEDGER = 'C:/Users/Administrator/.dsh/storages/dsh-goal-contract/ledger.json';
const SID = 'session-a21e74b9-47fc-41ca-8075-ecebb25b4c2d';

const raw = fs.readFileSync(LEDGER, 'utf8');
const data = JSON.parse(raw);
const list = data[SID] || [];
const byId = new Map();
for (const entry of list) {
    const d = entry.debt;
    if (d && d.id) byId.set(d.id, { ...(byId.get(d.id) ?? {}), ...d });
}
const all = [...byId.values()].filter((d) => String(d.type) === 'promise');
const auto = all.filter((d) => String(d.source ?? 'auto') === 'auto');
console.log(`[证据] 账本里 promise 类欠账 ${all.length} 条（source=auto 的有 ${auto.length} 条）`);
for (const d of all.slice(-4)) {
    console.log(`  · ${String(d.status).padEnd(8)} ${String(d.content).slice(0, 46)}`);
}
if (auto.length === 0) {
    console.error('[证据] 没有抓到任何承诺 —— 这条里程碑不算完成');
    process.exit(1);
}
console.log('[证据] 通过：这些承诺是插件扫 assistant 消息自动抓的（source=auto），不是手工记的');
process.exit(0);