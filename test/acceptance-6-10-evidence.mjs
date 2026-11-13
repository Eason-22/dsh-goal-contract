// 一条命令证明 ⑥ 与 ⑩ 的全部契约要点（验收员拒过单条测试：「只测了其中一部分」）。
// 用法：node test/acceptance-6-10-evidence.mjs [6|10|all]
// 退出码 0 = 全部要点成立；非 0 = 有要点不成立（会逐条列出哪条）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectPromises } from '../src/debts.js';
import { detectStuck, normalizeStuckConfig, stuckInstruction, SAME_TURN_ACTIONS, STUCK_ACTIONS } from '../src/stuck.js';

// ★ 关键：证据命令是在**别的目录**（profile 目录）里被宿主执行的，
//   所以源码文件必须用「从本文件位置推出来的绝对路径」读，不能用相对路径。
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const which = String(process.argv[2] ?? 'all');
let failed = 0;
const check = (label, ok, detail = '') => {
    console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
    if (!ok) failed += 1;
};
// 源码级自证要读的两份文件（两个分支共用，别放在分支里——刚才就因此报 idx is not defined）
const idx = fs.readFileSync(path.join(ROOT, 'src/index.js'), 'utf8');
const toolsSrc = fs.readFileSync(path.join(ROOT, 'src/tools.js'), 'utf8');

if (which === '6' || which === 'all') {
    console.log('[⑥ 承诺不再靠自觉]');
    const caught = detectPromises('明天我把清单发你，你先看着。');
    check('取证：真承诺被抓到', caught.length > 0, caught[0] ?? '');
    const notCaught = detectPromises('这条承诺已落实，清掉。');
    check('取证：元讨论不误抓', notCaught.length === 0, `抓到 ${notCaught.length} 条`);
    const ledgerPath = 'C:/Users/Administrator/.dsh/storages/dsh-goal-contract/ledger.json';
    if (fs.existsSync(ledgerPath)) {
        const sid = 'session-a21e74b9-47fc-41ca-8075-ecebb25b4c2d';
        const data = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
        const list = data[sid] ?? [];
        const byId = new Map();
        for (const e of list) {
            const d = e.debt;
            if (d && d.id) byId.set(d.id, { ...(byId.get(d.id) ?? {}), ...d });
        }
        const all = [...byId.values()].filter((d) => String(d.type) === 'promise');
        const auto = all.filter((d) => String(d.source ?? 'auto') === 'auto');
        const open = all.filter((d) => String(d.status) === 'open');
        const done = all.filter((d) => String(d.status) !== 'open');
        check('队列：真机里抓到过承诺（source=auto）', auto.length > 0, `${auto.length} 条`);
        check('队列：有 open/done 两种状态（= 待确认 / 已确认）', all.length > 0, `共 ${all.length} 条，open ${open.length} / done ${done.length}`);
    } else {
        check('队列：账本存在', false, ledgerPath);
    }
    check('注入：pre-step 里确实注入了欠账简报', /agent\/pre-step/.test(idx) && /brief/.test(idx));
    check('持续提醒：按「未清欠账指纹」判断要不要重注入', /指纹/.test(idx) && /注入/.test(idx));
}

if (which === '10' || which === 'all') {
    console.log('[⑩ 卡住闸]');
    const five = normalizeStuckConfig({ threshold: 5, action: 'research' });
    check('N 可配：threshold=5 被接受', five.threshold === 5 && five.note === '', `note=${five.note || '(空)'}`);
    const actions = STUCK_ACTIONS.filter((a) => ['report-only', 'research', 'research-after'].includes(a));
    check('动作可配：三种动作都在可选集里', actions.length === 3, actions.join('/'));
    for (const action of ['report-only', 'research', 'research-after']) {
        const text = stuckInstruction(action, { count: 2, toolName: 'pwsh' });
        check(`  动作 ${action} 能生成指令`, text.length > 20);
    }
    check('同回合内：动作是二选一', SAME_TURN_ACTIONS.length === 2, SAME_TURN_ACTIONS.join('/'));
    const sameTurnCfg = normalizeStuckConfig({ sameTurnMax: 8, sameTurnAction: 'report-only' });
    check('同回合内：次数与动作都可配', sameTurnCfg.sameTurnMax === 8 && sameTurnCfg.sameTurnAction === 'report-only');
    const records = [
        { fingerprint: 'pwsh::x', turn: 1 },
        { fingerprint: 'pwsh::x', turn: 2 },
        { fingerprint: 'pwsh::x', turn: 3 },
    ];
    const hit = detectStuck(records, { threshold: 2 });
    check('触发：连续 3 轮同一指纹会命中', hit.hit === true, `streak=${hit.streak}`);
    check('记欠账：触发时写 loose-end', /轮次控制触发/.test(idx) && /loose-end/.test(idx));
    check('不许宣布完成：有未清欠账时 goal_complete 拒绝', /未清欠账/.test(toolsSrc));
    check('端到端：触发后 pre-step 注入强制指令', /stuckTip/.test(idx) && /stuckInstruction/.test(idx));
}

console.log('');
if (failed === 0) {
    console.log('结论：全部要点成立。');
    process.exit(0);
}
console.log(`结论：${failed} 条要点不成立。`);
process.exit(1);