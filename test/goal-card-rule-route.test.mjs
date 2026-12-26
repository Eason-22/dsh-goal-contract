/**
 * ★★★ t202（t203）：**归属判定改规则版**（不调模型）+ 模型版做对照组 + 抽取失败必须落点。
 *
 * 用户拍板（2026-12-11）：
 *   ① 保留「这句话挂哪条验收」这个用途，但**改用规则**（不再每轮调一次模型）；
 *   ② **保留模型版做对照组**（同一入口可切 `rule | model`，默认 rule）——
 *      同一批样本两边各跑一遍比准确率；
 *   ③ 无论规则还是模型，**挂得不准这个功能就不该留**（准确率不达标即下线，见施工总纲 §7）；
 *   ④ **新增硬门**：抽取失败（无模型 / 超时 / 非法 JSON / 字段缺失）**也必须落点** ——
 *      真机 6 次里 5 次「抽取不可用」且既没卡也没队列，那句话等于**没有落点**。
 *
 * 本文件钉五件事：
 *   一、规则版五类线索（点名 / 刚 accept / 关键词 / 路径 / 否定词）+ 判不出就进队列；
 *   二、两档可切换、产物格式一致（同一批样本可比准确率）；
 *   三、**规则版真的不调模型**（端到端数调用次数 = 0）；
 *   四、抽取失败四种情况**都落一条 queue**（含**变异反证**：把失败分支改成直接返回 ⇒ 必红）；
 *   五、老硬门一条不改（原话接地 / 挂不上必须进队列 / 不抛错 / 不改契约状态）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    CARD_ROUTE_KINDS,
    CARD_ROUTE_MODE_DEFAULT,
    ROUTE_MODES,
    RULE_CLUE_WEIGHTS,
    contractCheckTexts,
    extractByRules,
    matchAcceptanceByRules,
    parseCardExtraction,
    resolveRouteMode,
    routeExtraction,
} from '../src/goal-card.js';
import { reduceGoalCard, reduceGoalQueue } from '../src/ledger.js';
import { apply } from '../src/index.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/goal-card-rule-route.test.mjs' });

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/u, '$1'));
const SRC_INDEX = path.resolve(HERE, '..', 'src', 'index.js');

/** 读账本目录下的全部条目（与 collectors.test.mjs 同一读法）。 */
function entriesUnder(dir) {
    const out = [];
    const shardDir = path.join(dir, 'ledger');
    const files = fs.existsSync(shardDir) ? fs.readdirSync(shardDir).filter((one) => one.endsWith('.jsonl')) : [];
    for (const file of files) {
        for (const line of fs.readFileSync(path.join(shardDir, file), 'utf8').split('\n')) {
            if (line.trim() === '') continue;
            try {
                out.push(JSON.parse(line));
            } catch {
                // degrade: 坏行跳过（演练用例只关心能解析的条目）
            }
        }
    }
    return out;
}

/** 两个验收条目（父 = 里程碑，v5 两层结构）。 */
const ITEMS = [
    { index: 1, title: '跑通测试', checked: false, milestones: [] },
    { index: 2, title: '把面板按钮改大', checked: false, milestones: [] },
];

/** 与 items 同序的可搜文本（claim + checks）。 */
const CHECK_TEXTS = [
    ['npm test 必须 0 fail', 'test/smoke.test.mjs'],
    ['src/client.js 的按钮高度改成 40'],
];

/* ═══════════════ 一、档位解析（默认 rule，认不出也回落 rule） ═══════════════ */

test('★★★ t202：归属档位默认 = rule（不调模型）；model 只做对照组', () => {
    assert.deepEqual([...ROUTE_MODES], ['rule', 'model']);
    assert.equal(CARD_ROUTE_MODE_DEFAULT, 'rule');
    assert.equal(resolveRouteMode({}), 'rule', '★★ 不给配置 ⇒ 规则版（不再默认调模型）');
    assert.equal(resolveRouteMode({ mode: 'model' }), 'model');
    assert.equal(resolveRouteMode({ mode: 'RULE' }), 'rule', '★ 大小写不敏感');
    assert.equal(resolveRouteMode({ routeMode: 'model' }), 'model', '★ 面板/老配置的写法也认');
    assert.equal(resolveRouteMode({ mode: '瞎写' }), 'rule', '★ 认不出的值 → 回落 rule（不抛错）');
    assert.equal(resolveRouteMode(null), 'rule');
});

/* ═══════════════ 二、五类线索（可解释：分数 = 命中的线索权重） ═══════════════ */

test('★★★ t202 线索①：明确点名（标题逐字 / 「第 N 条」/ 条目 id）⇒ 0.95', () => {
    const byTitle = matchAcceptanceByRules({ text: '跑通测试那条已经过了', items: ITEMS });
    assert.equal(byTitle.near, '跑通测试');
    assert.equal(byTitle.conf, RULE_CLUE_WEIGHTS.explicit);
    assert.ok(byTitle.clues.some((one) => one.includes('点名标题')), `线索要说清是点名：${byTitle.clues}`);

    const byOrdinal = matchAcceptanceByRules({ text: '第 2 条那个按钮再大一点', items: ITEMS });
    assert.equal(byOrdinal.near, '把面板按钮改大');
    assert.equal(byOrdinal.conf, RULE_CLUE_WEIGHTS.explicit);

    const byId = matchAcceptanceByRules({
        text: 'a2 这条还要补文档',
        items: [{ index: 1, id: 'a1', title: '跑通测试' }, { index: 2, id: 'a2', title: '把面板按钮改大' }],
    });
    assert.equal(byId.near, '把面板按钮改大');
    assert.equal(byId.conf, RULE_CLUE_WEIGHTS.explicit);
});

test('★★★ t202 线索②：本轮刚 accept 的条目 ⇒ 0.85（「嗯，再大一点」这种没头没尾的话）', () => {
    const result = matchAcceptanceByRules({
        text: '嗯，再大一点',
        items: ITEMS,
        recentAccept: '把面板按钮改大',
    });
    assert.equal(result.near, '把面板按钮改大');
    assert.equal(result.conf, RULE_CLUE_WEIGHTS.accepted);
    assert.ok(result.clues.some((one) => one.includes('本轮刚 accept')));
});

test('★★★ t202 线索③：关键词命中该条 claim / checks（**至少 2 个词**才算）', () => {
    const hit = matchAcceptanceByRules({ text: '按钮高度和 client 那边一起改', items: ITEMS, checkTexts: CHECK_TEXTS });
    assert.equal(hit.near, '把面板按钮改大', `关键词应该命中第 2 条（实际：${hit.near}）`);
    assert.equal(hit.conf, RULE_CLUE_WEIGHTS.keyword);

    // ★ 只命中 1 个词不算（精度优先：1 个词太容易误命中）。
    const weak = matchAcceptanceByRules({ text: '按钮', items: ITEMS, checkTexts: CHECK_TEXTS });
    assert.equal(weak.conf, 0, '★ 只命中一个词不算关键词线索');
});

test('★★★ t202 线索④：路径相似（src/client.js 这类两边都出现）', () => {
    const result = matchAcceptanceByRules({
        text: 'src/client.js 那块再调一下',
        items: ITEMS,
        checkTexts: CHECK_TEXTS,
    });
    assert.equal(result.near, '把面板按钮改大');
    assert.ok(result.conf >= RULE_CLUE_WEIGHTS.path, `路径线索要给分（实际 ${result.conf}）`);
    assert.ok(result.clues.some((one) => one.includes('路径相似')), `线索里要写清是路径：${result.clues}`);
});

test('★★★ t202 线索⑤：否定词（「不是这条 / 换一条」）⇒ 剔掉只靠「刚 accept」猜出来的那条', () => {
    // 没有否定词：刚 accept 的那条会被挂上。
    const plain = matchAcceptanceByRules({ text: '嗯，再大一点', items: ITEMS, recentAccept: '把面板按钮改大' });
    assert.equal(plain.near, '把面板按钮改大');

    // 有否定词：那条被剔掉 ⇒ 判不出来 ⇒ 进队列（不丢话，也不瞎挂）。
    const negated = matchAcceptanceByRules({ text: '不是这条，换一条', items: ITEMS, recentAccept: '把面板按钮改大' });
    assert.equal(negated.near, '', '★★ 否定词必须剔掉「刚 accept」猜出来的候选');
    assert.equal(negated.conf, 0);
    assert.ok(negated.clues.some((one) => one.includes('否定词')));

    // ★ 但明确点名的那条**不受**否定词影响（用户说「不是第 1 条，是第 2 条」）。
    const named = matchAcceptanceByRules({ text: '不是第 1 条，是第 2 条', items: ITEMS });
    assert.equal(named.near, '把面板按钮改大', '★★ 点名是强线索，否定词不许把点名结果也剔掉');
});

test('★★★ t202 判不出 ⇒ near 留空 ⇒ routeExtraction 送进队列（不丢话）', () => {
    const nothing = matchAcceptanceByRules({ text: '今天天气不错', items: ITEMS });
    assert.equal(nothing.near, '');
    assert.equal(nothing.conf, 0, '★ 零线索 ⇒ 置信度就是 0（不虚报）');
    const route = routeExtraction({ extraction: { quote: '今天天气不错', hint: '', near: '', conf: 0 }, items: ITEMS });
    assert.equal(route.route, 'queue', '★★ 判不出来必须进队列（绝不丢话）');
    assert.equal(route.kind, 'low_conf', '★ 置信度 0 低于门槛 ⇒ low_conf（进队列，不挂 note）');

    // ★ 另一条口径：模型版可以给「说得清但没命中任何一条」（near 空 + 高置信）⇒ unclear。
    const unclear = routeExtraction({ extraction: { quote: '说句话', hint: '', near: '', conf: 0.9 }, items: ITEMS });
    assert.equal(unclear.route, 'queue');
    assert.equal(unclear.kind, 'unclear', '★ 两类标签各有各的含义，都进队列');
});

test('★★★ t202 有分但低于门槛 ⇒ low_conf 进队列（带 near，但不算挂上）', () => {
    // 直接构造一个「有 near 但置信度低」的抽取结果，走同一条 routeExtraction。
    const route = routeExtraction({
        extraction: { quote: '按钮', hint: '', near: '把面板按钮改大', conf: 0.5 },
        items: ITEMS,
    });
    assert.equal(route.route, 'queue');
    assert.equal(route.kind, 'low_conf');
});

/* ═══════════════ 三、两档产物格式一致（同一批样本可比准确率） ═══════════════ */

test('★★★ t202：规则版产物与模型版**格式一致**（都是 {quote,hint,near,conf} 四个键）', () => {
    const rule = extractByRules({ userMessage: '第 2 条那个按钮再大一点', items: ITEMS, checkTexts: CHECK_TEXTS });
    assert.equal(rule.ok, true);
    assert.deepEqual(Object.keys(rule.extraction).sort(), ['conf', 'hint', 'near', 'quote']);

    const model = parseCardExtraction(JSON.stringify({ quote: '第 2 条那个按钮再大一点', hint: '界面', near: '把面板按钮改大', conf: 0.9 }));
    assert.deepEqual(Object.keys(model).sort(), ['conf', 'hint', 'near', 'quote'],
        '★★ 两档产物的键集合必须一致，否则对照组没法比准确率');

    // ★ 同一句样本，两边都能喂进同一个 routeExtraction（下游只有一条路）。
    const ruleRoute = routeExtraction({ extraction: rule.extraction, items: ITEMS });
    const modelRoute = routeExtraction({ extraction: model, items: ITEMS });
    assert.equal(ruleRoute.route, 'note');
    assert.equal(modelRoute.route, 'note');
});

test('★★★ t202：规则版 quote 就是**用户原话**（不编造引用 ⇒ 接地硬门恒过）', () => {
    const message = '第 2 条那个按钮再大一点';
    const result = extractByRules({ userMessage: message, items: ITEMS, checkTexts: CHECK_TEXTS });
    assert.equal(result.extraction.quote, message);
});

test('★★★ t202：契约里 checks 的可搜文本按**父条目顺序**对齐（canonical 与老形状都吃）', () => {
    const canonical = {
        milestones: [
            { title: '跑通测试', acceptance: [{ claim: '全绿', checks: [{ kind: 'command', command: 'npm test', expect: '0 fail' }] }] },
            { title: '改按钮', acceptance: [{ claim: '按钮大一点', checks: [{ kind: 'file', path: 'src/client.js', expect: '40' }] }] },
        ],
    };
    const texts = contractCheckTexts(canonical);
    assert.equal(texts.length, 2);
    assert.ok(texts[0].includes('npm test'), `第 1 条要带自己的 check：${texts[0]}`);
    assert.ok(texts[1].includes('src/client.js'), `第 2 条要带自己的 check：${texts[1]}`);
    assert.deepEqual(contractCheckTexts([{ title: 'x', milestones: [] }]), [[]], '★ 老形状：没有 checks ⇒ 空数组（不炸）');
    assert.deepEqual(contractCheckTexts(null), []);
});

/* ═══════════════ 四、端到端：规则版**真的不调模型** ═══════════════ */

/**
 * 起一个真插件（假宿主），返回句柄。
 *
 * @param {{mode?: string, llm?: any}} options 档位与假 llm。
 * @returns {{dir: string, handlers: Map<string, Function>, registered: any[], calls: () => number, cleanup: () => void}}
 */
function mountPlugin({ mode = 'rule', llm = null } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-card-rule-'));
    const handlers = new Map();
    const registered = [];
    let calls = 0;
    const ctx = {
        logger: { info() {}, warn() {}, debug() {}, error() {} },
        provide: () => {},
        inject: (_deps, cb) => cb({
            tools: { register: (definition) => { registered.push(definition); return () => {}; }, guard: () => () => {} },
            effect: () => {},
        }),
        reflect: {
            get: (name) => (name === 'llm' && llm !== null ? {
                stream: (...args) => {
                    calls += 1;
                    return llm.stream(...args);
                },
            } : undefined),
        },
        on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    apply(ctx, { stateDir: dir, card: { mode } });
    return {
        dir,
        handlers,
        registered,
        calls: () => calls,
        cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
    };
}

/** 声明一个契约（两条验收条目）。 */
async function declareContract(mounted) {
    const declare = mounted.registered.find((one) => one.name === 'goal_lifecycle');
    assert.ok(declare, '★ 目标工具应该注册上了');
    const exec = { agent: { session: { id: 's-rule' } } };
    const declared = await declare.execute(
        { action: 'declare', objective: '把面板做完', acceptance: ['跑通测试', '把面板按钮改大'] },
        exec,
    );
    assert.equal(declared.ok, true, `声明契约必须成功（实际：${declared.message}）`);
    return exec;
}

test('★★★ t202 端到端：规则版**一次模型都不调**，照样出卡（点名的那个进 note）', async () => {
    const mounted = mountPlugin({ mode: 'rule', llm: { stream: () => { throw new Error('规则版绝不该调模型'); } } });
    try {
        const exec = await declareContract(mounted);
        await mounted.handlers.get('agent/pre-step')(exec, async () => ({
            messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '第 2 条那个按钮再大一点' }] }],
        }));
        for (let i = 0; i < 300; i += 1) {
            if (entriesUnder(mounted.dir).filter((one) => one.kind === 'card').length >= 1) break;
            await new Promise((resolve) => { setTimeout(resolve, 10); });
        }
        const entries = entriesUnder(mounted.dir);
        const cards = entries.filter((one) => one.kind === 'card');
        assert.equal(mounted.calls(), 0, '★★★ 规则版必须**零**模型调用');
        assert.equal(cards.length, 1, '★ 规则版照样生成卡片');
        assert.equal(cards[0].card.quote, '第 2 条那个按钮再大一点', '★ quote 就是用户原话');
        assert.equal(cards[0].card.notes.length, 1, '★★ 点名命中的那条要挂 note');
        assert.equal(cards[0].card.notes[0].title, '把面板按钮改大');
    } finally {
        mounted.cleanup();
    }
});

test('★★★ t202 端到端：「本轮刚 accept 的条目」线索走**真账本**也亮（不许是测试里手传参数才亮的死路）', async () => {
    // ★ 这条用例存在的理由：`recentAccept` 的取值必须与账本**真实形状**对齐。
    //   账本里 accept 载荷在 `entry.accept`（不是 entry.info），正文在 `.text` ——
    //   读错字段时，纯函数用例照样全绿，但真机上这条线索**永远不会亮**。
    const mounted = mountPlugin({ mode: 'rule' });
    try {
        const exec = await declareContract(mounted);
        const milestone = mounted.registered.find((one) => one.name === 'goal_milestone');
        assert.ok(milestone, '★ 拿到 goal_milestone 工具定义');
        const accepted = await milestone.execute({ action: 'accept', index: 2, evidence: 'node --version' }, exec);
        assert.equal(accepted.ok, true, `勾选必须成功（实际：${accepted.message}）`);

        // 这句话**没有点名**、没有关键词、没有路径 —— 唯一线索就是「刚 accept 的那条」。
        await mounted.handlers.get('agent/pre-step')(exec, async () => ({
            messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '嗯，再大一点' }] }],
        }));
        for (let i = 0; i < 300; i += 1) {
            if (entriesUnder(mounted.dir).filter((one) => one.kind === 'card').length >= 1) break;
            await new Promise((resolve) => { setTimeout(resolve, 10); });
        }
        const cards = entriesUnder(mounted.dir).filter((one) => one.kind === 'card');
        assert.equal(cards.length, 1, '★ 规则版照样出卡');
        assert.equal(cards[0].card.notes.length, 1, '★★ 刚 accept 的那条必须被挂上（真账本里读得到才叫接线）');
        assert.equal(cards[0].card.notes[0].title, '把面板按钮改大', '★ 挂的是第 2 条（刚 accept 的那条）');
        assert.equal(mounted.calls(), 0, '★★ 规则版零模型调用');
    } finally {
        mounted.cleanup();
    }
});

test('★★★ t223 端到端：**0.5.0 形状**（里程碑为父、验收条目为子）下「刚 accept」线索也要亮', async () => {
    // ★★★ 这条用例存在的理由（t203 独立读数查出的接线 bug）：
    //   上面那条 t202 端到端用的是**老形状** `acceptance: ['跑通测试', '把面板按钮改大']` ——
    //   老形状里 `accept.acceptanceText` **根本不存在** ⇒ 读取顺序退到 `.text` ⇒ 亮。
    //   但 0.5.0 的真实形状是「里程碑为父 + 验收条目为子」，此时：
    //     · `accept.text`           = 父条目（里程碑）标题 = 候选条目标题  ← 线索要比的就是它
    //     · `accept.acceptanceText` = 子条目（验收条目）claim
    //   读取顺序若把 `acceptanceText` 排最前 ⇒ 拿到 claim ⇒ 与候选标题**永不相等** ⇒ 线索死路。
    //   ⇒ 这条用例用**真实 0.5.0 形状**跑真账本，让那一行被覆盖到。
    const mounted = mountPlugin({ mode: 'rule' });
    try {
        const declare = mounted.registered.find((one) => one.name === 'goal_lifecycle');
        const milestone = mounted.registered.find((one) => one.name === 'goal_milestone');
        assert.ok(declare && milestone, '★ 拿到两个工具定义');
        const exec = { agent: { session: { id: 's-t223' } } };
        // ★ 标题与 claim **刻意不同**（这正是 0.5.0 的形状）：
        //   父标题「把面板按钮改大」，子条目 claim「按钮高度改成 40 像素」。
        //   ★ 带 checks ⇒ accept 载荷里 `text`（标题）与 `acceptanceText`（claim）**同时存在**
        //     —— 这正是「旧读取顺序会读错」的那个形状（不带 checks 时 acceptanceText 不出现）。
        const declared = await declare.execute({
            action: 'declare',
            objective: '把面板做完',
            milestones: [{
                id: 'm1',
                title: '跑通测试',
                acceptance: [{
                    id: 'a1', claim: '单测全部通过', judge: 'machine',
                    checks: [{ id: 'c1', kind: 'command', command: 'npm test', expect: { exit: 0 } }],
                }],
            }, {
                id: 'm2',
                title: '把面板按钮改大',
                acceptance: [{
                    id: 'a2', claim: '按钮高度改成 40 像素', judge: 'machine',
                    checks: [{ id: 'c2', kind: 'file', path: 'src/client.js', expect: { present: true } }],
                }],
            }],
        }, exec);
        assert.equal(declared.ok, true, `声明必须成功（实际：${declared.message}）`);
        const accepted = await milestone.execute(
            { action: 'accept', milestoneId: 'm2', acceptanceId: 'a2' },
            exec,
        );
        assert.equal(accepted.ok, true, `勾选必须成功（实际：${accepted.message}）`);

        // ★ 账本里 accept 载荷的真实形状（钉死：text 是标题、acceptanceText 是 claim）。
        const acceptEntry = [...entriesUnder(mounted.dir)].reverse().find((one) => one.kind === 'accept');
        assert.ok(acceptEntry, '★ 账本里必须有 accept 记录');
        assert.equal(acceptEntry.accept.text, '把面板按钮改大',
            `★ accept.text 是**父条目标题**（线索要比的那个）：${JSON.stringify(acceptEntry.accept.text)}`);
        assert.equal(acceptEntry.accept.acceptanceText, '按钮高度改成 40 像素',
            `★ accept.acceptanceText 是**子条目 claim**（不是标题）：${JSON.stringify(acceptEntry.accept.acceptanceText)}`);

        // 这句话没有点名 / 没有关键词 / 没有路径 —— 唯一线索就是「刚 accept 的那条」。
        await mounted.handlers.get('agent/pre-step')(exec, async () => ({
            messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '嗯，再大一点' }] }],
        }));
        for (let i = 0; i < 300; i += 1) {
            if (entriesUnder(mounted.dir).filter((one) => one.kind === 'card').length >= 1) break;
            await new Promise((resolve) => { setTimeout(resolve, 10); });
        }
        const cards = entriesUnder(mounted.dir).filter((one) => one.kind === 'card');
        assert.equal(cards.length, 1, '★ 规则版照样出卡');
        assert.equal(cards[0].card.notes.length, 1,
            '★★★ 0.5.0 形状下「刚 accept」线索必须亮（以前读 acceptanceText ⇒ 拿到子条目 claim ⇒ 永不相等）');
        assert.equal(cards[0].card.notes[0].title, '把面板按钮改大', '★ 挂的是父条目（刚 accept 的那条）');
        assert.equal(Number(cards[0].card.conf), 0.85, '★★ 线索② 的置信度就是 0.85');
        assert.equal(mounted.calls(), 0, '★★ 规则版零模型调用');
    } finally {
        mounted.cleanup();
    }
});

test('★★★ t223 变异反证：把 recentAccept 退回「只读 acceptanceText」⇒ 上面那条用例必须红', () => {
    // ★ 判据（纯函数层，直接钉住「读取顺序」这一行带来的差别）：
    //   同一个模糊句子 + 同一批候选，只改 `recentAccept` 的取值来源 ⇒ 结论必须不同。
    //   · 新顺序（标题优先）：recentAccept = '把面板按钮改大'（accept.text）⇒ 挂上、conf 0.85
    //   · 旧顺序（claim 优先）：recentAccept = '按钮高度改成 40 像素'（accept.acceptanceText）⇒ 挂不上
    const ambiguous = '嗯，再大一点';
    const withTitle = matchAcceptanceByRules({
        text: ambiguous, items: ITEMS, checkTexts: CHECK_TEXTS, recentAccept: '把面板按钮改大',
    });
    assert.equal(withTitle.near, '把面板按钮改大', '★ 标题优先 ⇒ 必须挂到第 2 条（刚 accept 的那条）');
    assert.equal(withTitle.conf, 0.85, '★ 线索② 的置信度就是 0.85');
    assert.match(String(withTitle.reason ?? ''), /刚 accept/u, `★ 理由要点明「刚 accept」：${withTitle.reason}`);

    const withClaim = matchAcceptanceByRules({
        text: ambiguous, items: ITEMS, checkTexts: CHECK_TEXTS, recentAccept: '按钮高度改成 40 像素',
    });
    assert.equal(withClaim.near, '',
        '★★ 旧顺序（读 acceptanceText = 子条目 claim）⇒ **必须挂不上**（这就是那个接线 bug 的形状）');
    assert.equal(withClaim.conf, 0, '★ 挂不上 ⇒ conf 0');
    assert.match(String(withClaim.reason ?? ''), /没有刚 accept 的条目/u,
        `★★ 理由要说清「没有刚 accept 的条目」：${withClaim.reason}`);
});

test('★★★ t202 端到端：对照组（mode=model）**每轮调一次**模型，产物进同一条下游', async () => {
    const reply = JSON.stringify({ quote: '第 2 条那个按钮再大一点', hint: '界面细节', near: '把面板按钮改大', conf: 0.9 });
    const mounted = mountPlugin({
        mode: 'model',
        llm: {
            stream: () => ({
                async *[Symbol.asyncIterator]() {
                    yield { type: 'text-delta', text: reply };
                    yield { type: 'finish' };
                },
            }),
        },
    });
    try {
        const exec = await declareContract(mounted);
        await mounted.handlers.get('agent/pre-step')(exec, async () => ({
            messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '第 2 条那个按钮再大一点' }] }],
        }));
        for (let i = 0; i < 300; i += 1) {
            if (entriesUnder(mounted.dir).filter((one) => one.kind === 'card').length >= 1) break;
            await new Promise((resolve) => { setTimeout(resolve, 10); });
        }
        const cards = entriesUnder(mounted.dir).filter((one) => one.kind === 'card');
        assert.equal(mounted.calls(), 1, '★★ 对照组：每轮恰好一次（不翻倍）');
        assert.equal(cards.length, 1);
        assert.equal(cards[0].card.notes.length, 1, '★ 同一条下游：命中照样挂 note');
        assert.equal(cards[0].card.notes[0].title, '把面板按钮改大');
    } finally {
        mounted.cleanup();
    }
});

/* ═══════════════ 五、硬门：抽取失败**也必须落点** ═══════════════ */

/**
 * 起一个 model 档插件，让抽取按指定方式失败。
 *
 * @param {'no-llm'|'timeout'|'bad-json'|'missing-field'} how 失败方式。
 * @returns {Promise<{dir: string, cleanup: () => void}>}
 */
async function runExtractionFailure(how) {
    const llm = how === 'no-llm' ? null : {
        stream: () => ({
            async *[Symbol.asyncIterator]() {
                if (how === 'timeout') {
                    await new Promise(() => {});
                    return;
                }
                if (how === 'bad-json') {
                    yield { type: 'text-delta', text: '这不是 JSON' };
                } else {
                    // ★ 字段缺失：只有 quote，没有 hint / near / conf。
                    yield { type: 'text-delta', text: JSON.stringify({ quote: '说句话' }) };
                }
                yield { type: 'finish' };
            },
        }),
    };
    const mounted = mountPlugin({ mode: 'model', llm });
    try {
        const exec = await declareContract(mounted);
        await mounted.handlers.get('agent/pre-step')(exec, async () => ({
            messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '说句话' }] }],
        }));
        await mounted.handlers.get('agent/turn-stopping')(exec);
        for (let i = 0; i < 400; i += 1) {
            if (reduceGoalQueue(entriesUnder(mounted.dir)).length >= 1) break;
            await new Promise((resolve) => { setTimeout(resolve, 10); });
        }
        return { dir: mounted.dir, cleanup: mounted.cleanup };
    } catch (error) {
        mounted.cleanup();
        throw error;
    }
}

test('★★★ t202 硬门：无模型 / 超时 / 非法 JSON / 字段缺失 —— 四种**都落一条 queue**（原话不丢）', async () => {
    const kinds = ['no-llm', 'timeout', 'bad-json', 'missing-field'];
    const readings = [];
    for (const how of kinds) {
        const { dir, cleanup } = await runExtractionFailure(how);
        try {
            const entries = entriesUnder(dir);
            const queue = reduceGoalQueue(entries);
            assert.equal(queue.length, 1, `★★ ${how}：抽取失败必须落**一条** queue（实际 ${queue.length}）`);
            assert.equal(queue[0].source, 'extract_unavailable', `★★ ${how}：来源标签要说清是哪一类失败`);
            assert.equal(queue[0].text, '说句话', `★★ ${how}：队列里必须是**用户原话**`);
            assert.equal(entries.filter((one) => one.kind === 'card').length, 0, `★ ${how}：不写半截卡片`);
            readings.push(`${how}→${queue[0].source}`);
        } finally {
            cleanup();
        }
    }
    console.log(`✔ t202 硬门读数：四种抽取失败都落点 —— ${readings.join(' | ')}`);
});

test('★★★ t202 硬门：`extract_unavailable` 是登记过的路由标签（不是野字符串）', () => {
    assert.ok([...CARD_ROUTE_KINDS].includes('extract_unavailable'),
        `★★ 新来源标签必须登记在 CARD_ROUTE_KINDS 里：${[...CARD_ROUTE_KINDS].join(' / ')}`);
});

/**
 * 检查「抽取失败分支」里到底有没有写 queue。
 *
 * ★ 为什么要有它：光有行为用例不够 —— 下一个人完全可能把那段 `ledger.append` 删掉
 *   而行为用例正好没覆盖到（比如他又加了一条早退）。这里直接读源码**定位那个分支**，
 *   要求它在 `return` 之前**必须**出现 `kind: 'queue'`。
 *
 * @param {string} source src/index.js 的源码文本。
 * @returns {string[]} 违规说明（空数组 = 通过）。
 */
function extractionFailureViolations(source) {
    const start = source.indexOf('if (generated.ok !== true) {');
    if (start < 0) return ['找不到「抽取失败」那个分支（if (generated.ok !== true)）'];
    const end = source.indexOf("outcome.early = 'no-extraction';", start);
    if (end < 0) return ['抽取失败分支里找不到 outcome.early = \'no-extraction\'（分支形状变了）'];
    const branch = source.slice(start, end);
    const problems = [];
    if (!branch.includes("kind: 'queue'")) {
        problems.push('抽取失败分支在 return 之前**没有写 queue**（原话会丢）');
    }
    if (!branch.includes('extract_unavailable')) {
        problems.push('抽取失败分支没有用 extract_unavailable 这个来源标签');
    }
    return problems;
}

test('★★★ t202 硬门：源码级守卫 —— 抽取失败分支必须在 return 之前写 queue（带变异反证）', () => {
    const source = fs.readFileSync(SRC_INDEX, 'utf8');
    assert.deepEqual(extractionFailureViolations(source), [], '★★ 真源码必须过（失败分支写 queue）');

    // ★ 变异反证：把那一行改成「直接返回」（模拟有人把硬门删掉）⇒ 守卫必须报出来。
    const mutated = source.replace(/kind: 'queue',/u, "kind: 'card',");
    assert.notEqual(mutated, source, '★ 变异必须真的改动源码（否则反证是假的）');
    const violations = extractionFailureViolations(mutated);
    assert.ok(violations.length >= 1, '★★ 把失败分支的 queue 删掉 ⇒ 守卫必须变红');
    assert.ok(violations.some((one) => one.includes('没有写 queue')), `★ 报错要说清原因：${violations}`);
});

/* ═══════════════ 六、老硬门一条不改 ═══════════════ */

test('★★★ t202 老硬门①：原话不接地 ⇒ **0 卡 0 队列**（这条一个字都没放宽）', async () => {
    const reply = JSON.stringify({ quote: '没看到', hint: '占位词', near: '', conf: 0.9 });
    const mounted = mountPlugin({
        mode: 'model',
        llm: {
            stream: () => ({
                async *[Symbol.asyncIterator]() {
                    yield { type: 'text-delta', text: reply };
                    yield { type: 'finish' };
                },
            }),
        },
    });
    try {
        const exec = await declareContract(mounted);
        await mounted.handlers.get('agent/pre-step')(exec, async () => ({
            messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '说句话' }] }],
        }));
        await mounted.handlers.get('agent/turn-stopping')(exec);
        for (let i = 0; i < 300; i += 1) {
            await new Promise((resolve) => { setTimeout(resolve, 10); });
        }
        const entries = entriesUnder(mounted.dir);
        assert.equal(entries.filter((one) => one.kind === 'card').length, 0, '★★ 编造的 quote 不许写卡');
        assert.equal(entries.filter((one) => one.kind === 'queue').length, 0,
            '★★ 也不许写队列（这条硬门 t202 一个字没放宽）');
    } finally {
        mounted.cleanup();
    }
});

test('★★★ t202 老硬门②：挂不上必须进队列；不抛错；契约状态一个字不改', async () => {
    const mounted = mountPlugin({ mode: 'rule' });
    try {
        const exec = await declareContract(mounted);
        const before = entriesUnder(mounted.dir)
            .filter((one) => one.kind === 'contract')
            .map((one) => JSON.stringify(one.contract ?? one));
        await mounted.handlers.get('agent/pre-step')(exec, async () => ({
            messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '今天天气不错' }] }],
        }));
        await mounted.handlers.get('agent/turn-stopping')(exec);
        for (let i = 0; i < 400; i += 1) {
            if (reduceGoalQueue(entriesUnder(mounted.dir)).length >= 1) break;
            await new Promise((resolve) => { setTimeout(resolve, 10); });
        }
        const entries = entriesUnder(mounted.dir);
        const queue = reduceGoalQueue(entries);
        assert.equal(queue.length, 1, '★★ 挂不上必须进队列（不丢话）');
        assert.equal(queue[0].text, '今天天气不错', '★ 队列里是用户原话');
        assert.ok(['low_conf', 'unclear'].includes(queue[0].source),
            `★ 规则版判不出来 ⇒ 进队列（来源标签要说清是哪一类「判不出」，实际 ${queue[0].source}）`);
        const after = entries.filter((one) => one.kind === 'contract')
            .map((one) => JSON.stringify(one.contract ?? one));
        assert.deepEqual(after, before, '★★ 归属判定**不改契约状态**（一条契约记录都不许多写）');
    } finally {
        mounted.cleanup();
    }
});

test('★★★ t202：规则版遇到空话 / 空清单不炸（返回 ok:false 或直接进队列）', () => {
    const empty = extractByRules({ userMessage: '', items: ITEMS });
    assert.equal(empty.ok, false, '★ 用户没说话 ⇒ 没有可归属的原话');
    assert.equal(extractByRules({ userMessage: '说句话', items: [] }).extraction.near, '', '★ 没有验收条目 ⇒ 判不出（由调用方进队列）');
    const nothing = matchAcceptanceByRules({ text: '说句话', items: [] });
    assert.equal(nothing.conf, 0);
    assert.match(nothing.reason, /没有可挂的验收条目/u);
});
