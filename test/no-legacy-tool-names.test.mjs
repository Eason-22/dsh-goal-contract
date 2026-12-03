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

/** 已下线、对外不再存在的工具名。新增下线时把名字加到这里。 */
const LEGACY_NAMES = Object.freeze([
    'goal_declare', 'goal_state', 'goal_ack', 'goal_settle', 'goal_settle_queue',
    'goal_milestone', 'goal_owe', 'goal_debts', 'goal_amend', 'goal_route',
    'goal_history', 'goal_complete', 'goal_acknowledge', 'goal_remind',
]);

/** 这一行是不是注释（行注释 / 块注释续行 / 块开头）。 */
function isCommentLine(line) {
    const t = line.trim();
    return t.startsWith('//') || t.startsWith('*') || t.startsWith('/*');
}

test('★★★ 守卫：src 的活代码里不出现已下线工具名（注释不算）', () => {
    const hits = [];
    for (const name of fs.readdirSync(srcDir)) {
        if (!name.endsWith('.js')) continue;
        const file = path.join(srcDir, name);
        const lines = fs.readFileSync(file, 'utf8').split('\n');
        lines.forEach((line, i) => {
            if (isCommentLine(line)) return;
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
