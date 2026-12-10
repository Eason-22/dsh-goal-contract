/**
 * 守卫：已下线的工具名不许再出现在 **src 的活代码**里。
 *
 * 为什么需要它：工具合并（15 → 6）时旧名字会到处残留 —— 在正则里、在拒绝原因里、
 * 在面向模型/用户的提示里。留着它们的后果不是「不好看」，而是**后来的人会以为
 * 那个工具还在**，照它写调用、照它写文档，然后再踩一次同样的坑。
 *
 * ★ 口径（很重要，别改错）：
 *   - 只扫 `src/*.js`；`test/` 里出现旧名是正常的（那些测试测的正是「合并后的行为」）。
 *   - **注释里出现旧名不算违规** —— 合并历史要留痕，那些「goal_owe 合并进 goal_todo」
 *     的记录是有价值的；本条只针对会被执行/被注入的代码。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.join(here, '..', 'src');

/**
 * ★★★ 2026-12-10 用户拍板（t118）后的口径：
 *   **已下线的工具名不许回来** —— 但「已下线」这张表**逐条点名**，
 *   不再是「所有带 goal_ 的老名字一律禁」。
 *
 * ★ 为什么要改：新名字里有三个（`goal_lifecycle` / `goal_note` / `goal_ask`）
 *   本来就是 0.4.x 用过的名字，用户明确点头**复用**它们；
 *   如果继续按「老名字一律禁」扫，现行代码会被自己的守卫判违规。
 *   ★ 这**不是放松**：本条的**语义没变**（已下线的不许回到活代码里），
 *     只是把「已下线」从「一锅端的老名字」改成**逐条点名的名单**，
 *     并且白名单那侧由 tool-registry 用例钉住「恰好 4 个」。
 */
const LEGACY_NAMES = Object.freeze([
    // —— 用户拍板明确要禁的 5 个 ——
    'goal_claim', 'goal_contract', 'goal_item', 'goal_query', 'goal_todo',
    // —— 它们的兄弟别名 / 更早的老名字 ——
    'goal_declare', 'goal_state', 'goal_ack', 'goal_settle', 'goal_settle_queue',
    'goal_owe', 'goal_debts', 'goal_amend', 'goal_route', 'goal_history',
    'goal_complete', 'goal_acknowledge', 'goal_remind', 'goal_round', 'goal_accept',
    'goal_status', 'goal_contract_claim',
]);

/** 这一行是不是注释（行注释 / 块注释续行 / 块开头 / JSDoc 里 `- xxx` 这种条目）。 */
function isCommentLine(line) {
    const t = line.trim();
    return t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || t.startsWith('- ');
}

/**
 * 明确规定**允许在活代码里出现**的旧名位置（逐条写明理由，不是放行一片）。
 *
 * ★ 为什么需要它们：这两处不是「还在提供老工具」，而是**为了兼容老账本/老注入标记**
 *   不得已把旧名当**数据**留着 —— 它们不注册工具、也不对模型暴露。
 */
const LEGACY_NAME_EXEMPTIONS = Object.freeze([
    // 老账本里「只读工具」的兼容集合：读旧记录时要认得这个老名字（不注册、不暴露）。
    'const LEGACY_READ_ONLY_GOAL_TOOLS',
    // 注入标记的字面前缀（宿主注入过的文本原样保留，对账时能一眼对上）。
    "'<goal_round',",
]);

test('★★★ t118：已下线工具名（goal_claim / goal_query / goal_todo / goal_contract / goal_item 等）不许回到 src 活代码里（注释不算）', () => {
    const hits = [];
    for (const name of fs.readdirSync(srcDir)) {
        if (!name.endsWith('.js')) continue;
        const file = path.join(srcDir, name);
        const lines = fs.readFileSync(file, 'utf8').split('\n');
        lines.forEach((line, i) => {
            if (isCommentLine(line)) return;
            const exempted = LEGACY_NAME_EXEMPTIONS.some((one) => line.includes(one));
            if (exempted) return;
            for (const legacy of LEGACY_NAMES) {
                if (line.includes(legacy)) hits.push('src/' + name + ':' + (i + 1) + ' → ' + legacy);
            }
        });
    }
    assert.deepEqual(hits, [], '这些位置还写着已下线的工具名，请改用现行入口（注释里保留历史不算违规）：\n' + hits.join('\n'));
});

test('★ 反证：守卫本身能抓到东西（否则它只是摆设）', () => {
    // 拿一行真实代码形状喂进去，必须被判违规 —— 防「正则写错了永远是绿的」。
    const fake = "    tool: 'goal_ack',";
    const caught = LEGACY_NAMES.some((n) => fake.includes(n));
    assert.equal(caught, true, '守卫的正则必须能匹配到活代码里的旧名');
    // 注释行必须被放过，否则守卫会把合并历史也一起判违规。
    assert.equal(isCommentLine('// 旧名 goal_ack 已合并进 goal_todo'), true);
});
