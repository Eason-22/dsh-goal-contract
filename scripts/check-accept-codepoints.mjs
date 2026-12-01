#!/usr/bin/env node
// goal_accept 说明的码点自检：测试里 700 是硬上限，超了整条测试会红。
// 为什么单独做成脚本：700 只剩极少余量，改文案时靠"感觉"必翻车（本会话已翻过一次）。
// 用法：node scripts/check-accept-codepoints.mjs   （超过 700 退出码 1）

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

const MAX = 700;
const defs = await buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger: createLedger(memoryLedgerPort()),
});
const d = defs.find((x) => x.name === 'goal_accept');
if (!d) {
    console.error('★ 找不到 goal_accept');
    process.exit(1);
}
const cp = [...d.description].length;
const head = d.description.slice(0, d.description.indexOf('；') + 1);
console.log(`goal_accept description: ${cp} / ${MAX}`);
console.log(`第一句: ${head}`);
if (cp > MAX) {
    console.error(`★ 超了 ${cp - MAX} 码点 —— 测试会红，先删点冗余`);
    process.exit(1);
}
console.log(`✅ 在 ${MAX} 内，余量 ${MAX - cp} 码点`);
