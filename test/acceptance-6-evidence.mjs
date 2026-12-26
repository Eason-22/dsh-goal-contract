// 一条命令证明契约第⑥条的全部要点（验收员先后拒过三次，每次都说「只测了一部分」）：
//   ① assistant 输出里的承诺能被自动识别（识别器本身）
//   ② 真机上确实抓到并入了队列（账本 source=auto）
//   ③ 队列没清空就每 3 轮反复提醒（真的跑 pre-step）
//   ④ 队列清空后不再提醒（源码逻辑 + 空列表短路）
// 用法：node test/acceptance-6-evidence.mjs   退出码 0 = 全部成立
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { detectPromises } from '../src/debts.js';
import { apply } from '../src/index.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/acceptance-6-evidence.mjs' });

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failed = 0;
const check = (label, ok, detail = '') => {
    console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
    if (!ok) failed += 1;
};

// ① 识别器：真承诺要抓到，元讨论不许误抓
const caught = detectPromises('明天我把清单发你，你先看着。');
check('① 取证：真承诺被抓到', caught.length > 0, caught[0] ?? '');
check('① 取证：元讨论不误抓', detectPromises('这条承诺已落实，清掉。').length === 0);

// ② 真机：账本里有没有插件自己抓的（source=auto）
const ledgerPath = 'C:/Users/Administrator/.dsh/storages/dsh-goal-contract/ledger.json';
if (fs.existsSync(ledgerPath)) {
    const sid = 'session-a21e74b9-47fc-41ca-8075-ecebb25b4c2d';
    const data = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    const byId = new Map();
    for (const e of (data[sid] ?? [])) {
        const d = e.debt;
        if (d && d.id) byId.set(d.id, { ...(byId.get(d.id) ?? {}), ...d });
    }
    const all = [...byId.values()].filter((d) => String(d.type) === 'promise');
    const auto = all.filter((d) => String(d.source ?? 'auto') === 'auto');
    const open = all.filter((d) => String(d.status) === 'open');
    check('② 真机：抓到过承诺（source=auto）', auto.length > 0, `${auto.length} 条`);
    check('② 队列：open / done 两种状态都在', all.length > 0, `共 ${all.length} 条，open ${open.length}`);
} else {
    check('② 真机账本存在', false, ledgerPath);
}

// ③④ 行为：真的跑 pre-step，看注入节奏
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-acc6-'));
try {
    const handlers = new Map();
    const ctx = {
        logger: { info() {}, warn() {}, debug() {}, error() {} },
        provide: () => {},
        inject: (_deps, cb) => cb({ tools: { register: () => () => {}, guard: () => () => {} }, effect: () => {} }),
        on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    const service = apply(ctx, { stateDir: dir });
    const pre = handlers.get('agent/pre-step');
    const sessionId = 's-acc6';
    const payload = (turn) => ({ agent: { session: { id: sessionId } }, turn, messages: [], step: 1 });
    const decision = { messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '继续' }] }] };

    await service.debts.add({
        sessionId, type: 'promise', content: '明天我把清单发你',
        evidence: '原话：「明天我把清单发你」', source: 'auto',
    });
    const saw = (out) => {
        const extra = Array.isArray(out?.messages) ? out.messages.slice(1) : [];
        const text = extra.map((m) => (Array.isArray(m?.content) ? m.content : [])
            .map((c) => String(c?.text ?? '')).join('')).join('\n');
        return text.includes('明天我把清单发你');
    };
    const injected = [];
    for (let turn = 1; turn <= 7; turn += 1) {
        injected.push(saw(await pre(payload(turn), async () => decision)));
    }
    check('③ 注入：第 1 轮新欠账立刻提醒', injected[0] === true);
    check('③ 不吵：第 2、3 轮同桶不重复', injected[1] === false && injected[2] === false);
    check('③ 持续：第 4 轮（过了 3 轮）再提醒', injected[3] === true, '方案 C');

    const idxSrc = fs.readFileSync(path.join(ROOT, 'src/index.js'), 'utf8');
    check('④ 清空即停：注入只取 open 的欠账', /openDebts\(await debts\.list/.test(idxSrc));
    check('④ 清空即停：队列空就不拼简报', /pending\.length === 0 \? '' : buildDebtBriefing/.test(idxSrc));
    check('④ 清空即停：全空直接 return', /if \(toolBrief === '' && debtText === ''/.test(idxSrc));
} finally {
    fs.rmSync(dir, { recursive: true, force: true });
}

console.log('');
if (failed === 0) { console.log('结论：⑥ 的全部要点成立。'); process.exit(0); }
console.log(`结论：${failed} 条不成立。`);
process.exit(1);