/**
 * injection-v4-settings：2026-12-19 v4 注入整改 —— 设置页与设置路由的守卫。
 *
 * ★ 守的是 docs/plans/2026-12-19-injection-v4-merge.md §4.3 / §4.4 / §5：
 *   ① 事件类按类开关只剩六个事件类（与服务端 rules.js 逐字同序），旧九行与「安全提醒」卡消失；
 *   ② 「轮次控制」卡：A 区「只提醒（不拦）」四行（toolFail / loop / textRepeat / idle），
 *      B 区「强制打断（会停）」只剩文本重复一行；没有卡头总闸、没有 zone 总闸、没有节奏档位；
 *   ③ 保存只发 v2 的 `soft` / `hard`，带出本机旧值 6 / 5 / 50；回读服务端完整 v2；
 *   ④ state-route：GET state.stuck 是 v2；POST stuck-config 只透传 {soft?,hard?}，
 *      响应 {ok:true, stuck:<完整 v2>}；/idle-rhythm 与 /locks 路由退场；
 *   ⑤ 旧写锁残项（createDebtLockSection 等）与旧导出常量不再存在；
 *   ⑥ dist/client.js 与 src/client.js 同步。
 *
 * ★ 不写命名 function 声明 —— 辅助函数一律 const 箭头（与同目录设置页测试同一套路）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as CLIENT from '../src/client.js';
import {
    createStuckCardSection,
    ROUND_CONTROL_SOFT_KINDS,
    HARD_INTERRUPT_KINDS,
    INJECTION_TOGGLE_KEYS,
    INJECTION_TOGGLE_CARDS,
    STUCK_CONFIG_ROUTE_PATH as CLIENT_STUCK_ROUTE,
    INTERRUPT_CHECK_IDS,
    INTERRUPT_TITLES,
    SETTINGS_DETECTOR_NOTE,
    renderInjectionToggleCards,
    checkClientArtifact,
} from '../src/client.js';
import * as STATE from '../src/state-route.js';
import {
    createStateRouteHandler,
    buildStatePayload,
    STUCK_CONFIG_ROUTE_PATH,
    readInjectionTogglesFile,
    writeInjectionTogglesFile,
} from '../src/state-route.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { INJECTION_TOGGLE_CLASSES } from '../src/rules.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/injection-v4-settings.test.mjs' });

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const DIST = fs.readFileSync(path.join(ROOT, 'dist', 'client.js'), 'utf8');

// ── 假 React 树工具（内联箭头常量） ─────────────────────────────────────────
const flatten = (node, out = []) => {
    if (Array.isArray(node)) { for (const one of node) flatten(one, out); return out; }
    if (!node || typeof node !== 'object') return out;
    out.push(node);
    for (const child of node.children ?? []) flatten(child, out);
    return out;
};
const rolesOf = (nodes) => nodes.map((one) => one?.props?.['data-role']).filter(Boolean);
const textOf = (node, out = []) => {
    if (typeof node === 'string') { out.push(node); return out; }
    if (Array.isArray(node)) { for (const one of node) textOf(one, out); return out; }
    if (!node || typeof node !== 'object') return out;
    for (const child of node.children ?? []) textOf(child, out);
    return out;
};
const optionValuesOf = (select) => (select?.children ?? [])
    .filter((one) => one && one.type === 'option')
    .map((one) => one.props.value);

/**
 * 有状态的假 React：useState 落槽位并在 setState 时同步重渲染；useEffect 按依赖是否变化执行。
 * ★ 足够测「服务端 v2 回填」「取消勾选再点保存」「保存成功回读」这几条交互路径。
 */
const mountStuckCard = (initialProps = {}) => {
    const slots = [];
    const effectSlots = [];
    let cursor = 0;
    let effectCursor = 0;
    let pendingEffects = [];
    let tree = null;
    let props = initialProps;
    let Card = null;
    const render = () => {
        cursor = 0;
        effectCursor = 0;
        pendingEffects = [];
        tree = flatten(Card(props));
        const toRun = pendingEffects;
        pendingEffects = [];
        for (const effect of toRun) {
            const previous = effectSlots[effect.slot] ?? null;
            const deps = effect.deps;
            const changed = previous === null
                || deps === undefined
                || previous.length !== deps.length
                || deps.some((value, index) => !Object.is(value, previous[index]));
            if (!changed) continue;
            effectSlots[effect.slot] = deps === undefined ? null : [...deps];
            effect.fn();
        }
    };
    const react = {
        createElement: (type, p, ...children) => ({ type, props: p ?? {}, children }),
        useState: (initial) => {
            const index = cursor++;
            if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
            const set = (next) => {
                const value = typeof next === 'function' ? next(slots[index]) : next;
                if (Object.is(value, slots[index])) return;
                slots[index] = value;
                render();
            };
            return [slots[index], set];
        },
        useEffect: (fn, deps) => {
            const slot = effectCursor++;
            pendingEffects.push({ slot, fn, deps });
        },
    };
    Card = createStuckCardSection(react);
    render();
    return {
        nodes: () => tree,
        find: (role) => tree.find((one) => one?.props?.['data-role'] === role),
    };
};

const FULL_V2 = {
    version: 2,
    soft: {
        toolFail: { enabled: true, max: 6 },
        loop: { enabled: true, max: 5 },
        textRepeat: { enabled: true },
        idle: { enabled: true },
    },
    hard: {
        textRepeat: { enabled: true, max: 50 },
    },
};

// ── ① 事件类开关：只留六个，与服务端逐字同序 ─────────────────────────────────
test('v4 事件类开关：INJECTION_TOGGLE_KEYS 只剩六个事件类且与服务端逐字同序', () => {
    assert.deepEqual([...INJECTION_TOGGLE_KEYS], [
        'subagent-interrupt',
        'recall',
        'closing-list',
        'milestone-reminder',
        'goal-create-reminder',
        'goal-ask-followup',
    ]);
    assert.deepEqual([...INJECTION_TOGGLE_KEYS], [...INJECTION_TOGGLE_CLASSES], '客户端与服务端六类逐字同序');
    for (const old of [
        'repeat-correction', 'repeat-soft', 'idle-guard', 'round-control',
        'detector-notice', 'unhandled-message', 'session-status-line', 'pending-question', 'task-notice',
    ]) {
        assert.ok(!INJECTION_TOGGLE_KEYS.includes(old), `旧类 ${old} 不应再在按类开关里`);
    }
});

test('v4 插话开关卡：只有 event 一张卡、六行；「安全提醒」整张卡消失', () => {
    assert.equal(INJECTION_TOGGLE_CARDS.length, 1, '只剩插话开关（事件类）一张卡');
    const card = INJECTION_TOGGLE_CARDS[0];
    assert.equal(card.id, 'event');
    assert.equal(card.title, '插话开关（事件类）');
    assert.deepEqual(card.rows.map((one) => one.key), [...INJECTION_TOGGLE_KEYS]);
    assert.deepEqual(card.rows.map((one) => one.label), [
        '子代理被打断提示',
        '备忘召回',
        '收尾清单',
        '里程碑更新提醒',
        '目标创建提醒',
        '待用户决定提醒',
    ]);
    assert.ok(!INJECTION_TOGGLE_CARDS.some((one) => one.id === 'safety'), '没有 safety 卡');

    const h = (type, p, ...children) => ({ type, props: p ?? {}, children });
    const nodes = flatten(renderInjectionToggleCards({ h, toggles: {}, draft: {} }));
    const roles = rolesOf(nodes);
    assert.equal(roles.filter((one) => one === 'injection-toggle-card-event').length, 1);
    assert.ok(!roles.some((one) => one === 'injection-toggle-card-safety'), '渲染结果里没有安全提醒卡');
    assert.equal(roles.filter((one) => /^injection-toggle-row-/.test(one)).length, 6, '只有六行开关');
    assert.ok(!roles.some((one) => one === 'injection-toggle-row-round-control' || one === 'injection-toggle-row-idle-guard'));
});

test('v4 设置页底部口径：轮次控制与自动续跑只有你能关；模型侧没有开关', () => {
    assert.equal(SETTINGS_DETECTOR_NOTE, '轮次控制与自动续跑只有你能关；模型侧没有开关。');
    assert.ok(!SETTINGS_DETECTOR_NOTE.includes('空转拦截'));
});

// ── ② 轮次控制卡：A 区 4 行 + B 区 1 行 ──────────────────────────────────────
test('v4 轮次控制卡结构：只提醒 4 行各有勾选、前两项带阈值；强制打断只剩文本重复', () => {
    assert.deepEqual(ROUND_CONTROL_SOFT_KINDS.map((one) => one.kind), ['toolFail', 'loop', 'textRepeat', 'idle']);
    assert.deepEqual(ROUND_CONTROL_SOFT_KINDS.map((one) => one.label), [
        '工具连续报同一个错',
        '循环检测',
        '文本重复提醒',
        '空转提醒',
    ]);
    assert.deepEqual(HARD_INTERRUPT_KINDS.map((one) => one.kind), ['textRepeat']);

    const mounted = mountStuckCard({ stuck: null });
    const nodes = mounted.nodes();
    const roles = rolesOf(nodes);
    assert.ok(roles.includes('stuck-card'));
    assert.ok(textOf(nodes).join('').includes('轮次控制'));

    // 旧总闸 / 旧节奏 / 旧区角色全部消失
    for (const oldRole of [
        'stuck-enabled', 'stuck-interrupt-enabled', 'stuck-interrupt-master-hint',
        'stuck-idle-disabled-note', 'stuck-idle-rhythm',
        'stuck-interrupt-toolFail-enabled', 'stuck-interrupt-toolFail-max',
        'stuck-interrupt-loop-enabled', 'stuck-interrupt-loop-max',
        'stuck-interrupt-idle-row', 'stuck-interrupt-idle-enabled', 'stuck-interrupt-textRepeat-enabled',
        'stuck-interrupt-textRepeat-max',
    ]) {
        assert.ok(!roles.includes(oldRole), `旧 data-role 不应存在：${oldRole}`);
    }

    // A 区：标题/徽章/副标题
    const softTitle = nodes.find((one) => one?.props?.['data-role'] === 'round-control-soft-zone-title');
    assert.ok(softTitle, '只提醒区有标题');
    assert.ok(textOf(softTitle).join('').includes('只提醒（不拦）'));
    const softBadge = nodes.find((one) => one?.props?.['data-role'] === 'round-control-soft-badge');
    assert.equal(textOf(softBadge).join(''), '不拦');
    const softSubtitle = nodes.find((one) => one?.props?.['data-role'] === 'round-control-soft-subtitle');
    assert.ok(textOf(softSubtitle).join('').includes('不拒绝调用'));
    assert.ok(textOf(softSubtitle).join('').includes('不停轮'));

    // A 区四行：复选框齐全；阈值下拉只给 toolFail(3..10) / loop(1..6)
    const softRows = nodes.filter((one) => /^soft-[A-Za-z]+-row$/.test(String(one?.props?.['data-role'] ?? '')));
    assert.deepEqual(
        softRows.map((one) => one.props['data-role']),
        ['soft-toolFail-row', 'soft-loop-row', 'soft-textRepeat-row', 'soft-idle-row'],
        '只提醒区按固定顺序四行',
    );
    for (const kind of ['toolFail', 'loop', 'textRepeat', 'idle']) {
        assert.ok(roles.includes(`soft-${kind}-enabled`), `soft-${kind}-enabled 勾选框在`);
    }
    assert.deepEqual(optionValuesOf(nodes.find((one) => one?.props?.['data-role'] === 'soft-toolFail-max')), ['3', '4', '5', '6', '7', '8', '9', '10']);
    assert.deepEqual(optionValuesOf(nodes.find((one) => one?.props?.['data-role'] === 'soft-loop-max')), ['1', '2', '3', '4', '5', '6']);
    assert.ok(!roles.includes('soft-textRepeat-max'), '文本重复提醒没有阈值下拉');
    assert.ok(!roles.includes('soft-idle-max'), '空转提醒没有节奏/阈值下拉');
    assert.equal(roles.filter((one) => /^soft-.+-max$/.test(one)).length, 2, '只提醒区只有 toolFail / loop 两个阈值下拉');

    // 每行说明都是真话：只提醒、不拒绝调用、不停轮
    for (const kind of ['toolFail', 'loop', 'textRepeat', 'idle']) {
        const row = nodes.find((one) => one?.props?.['data-role'] === `soft-${kind}-row`);
        const rowText = textOf(row).join('');
        assert.ok(rowText.includes('只提醒'), `soft-${kind}-row 说明要写明只提醒`);
        assert.ok(rowText.includes('不拒绝调用'), `soft-${kind}-row 说明要写明不拒绝调用`);
        assert.ok(rowText.includes('不停轮'), `soft-${kind}-row 说明要写明不停轮`);
    }

    // B 区：只剩文本重复一行（勾选 + 15/30/50/75/100 档位），文案明确会停
    const hardRows = nodes.filter((one) => /^hard-.*-row$/.test(String(one?.props?.['data-role'] ?? '')));
    assert.equal(hardRows.length, 1, '强制打断区只剩一行');
    assert.equal(hardRows[0].props['data-role'], 'hard-textRepeat-row');
    const hardRowText = textOf(hardRows[0]).join('');
    assert.ok(hardRowText.includes('文本重复'));
    assert.ok(hardRowText.includes('截断'));
    assert.ok(hardRowText.includes('停下'));
    assert.ok(roles.includes('hard-textRepeat-enabled'), '强制打断的勾选框在');
    assert.deepEqual(
        optionValuesOf(nodes.find((one) => one?.props?.['data-role'] === 'hard-textRepeat-max')),
        ['15', '30', '50', '75', '100'],
        '文本重复保留 15/30/50/75/100 五档',
    );
    const hardZoneTitle = nodes.find((one) => one?.props?.['data-role'] === 'stuck-interrupt-zone-title');
    assert.ok(textOf(hardZoneTitle).join('').includes('强制打断'));
    assert.ok(textOf(hardZoneTitle).join('').includes('会停'));
    const hardSubtitle = nodes.find((one) => one?.props?.['data-role'] === 'stuck-interrupt-subtitle');
    assert.ok(textOf(hardSubtitle).join('').includes('停下'));

    // 旧文案全部消失
    const allText = textOf(nodes).join('\n');
    for (const oldText of [
        '总闸', '四项', '空转拦截', '节奏档',
        '由抽取模型判断，不靠关键词', '同一段输出按固定周期',
    ]) {
        assert.ok(!allText.includes(oldText), `旧文案不应出现：${oldText}`);
    }
});

// ── ③ 回填 + 保存：只发 v2 soft/hard，保留 6/5/50，回读服务端确认值 ─────────
test('v4 设置保存：回填本机旧值 6/5/50，POST 只带 {soft,hard}，回读完整 v2 并提示已保存', async () => {
    const mounted = mountStuckCard({ stuck: FULL_V2 });
    // 回填：4 个 soft 行 + hard 文本重复行
    assert.equal(mounted.find('soft-toolFail-enabled').props.checked, true);
    assert.equal(mounted.find('soft-toolFail-max').props.value, '6');
    assert.equal(mounted.find('soft-loop-max').props.value, '5');
    assert.equal(mounted.find('hard-textRepeat-enabled').props.checked, true);
    assert.equal(mounted.find('hard-textRepeat-max').props.value, '50');

    // 取消勾选「文本重复提醒」（只关提醒，不改硬截断）
    mounted.find('soft-textRepeat-enabled').props.onChange({ target: { checked: false } });
    assert.equal(mounted.find('soft-textRepeat-enabled').props.checked, false);

    const calls = [];
    const originalFetch = globalThis.fetch;
    const savedV2 = {
        ...FULL_V2,
        soft: { ...FULL_V2.soft, textRepeat: { enabled: false } },
    };
    globalThis.fetch = async (url, init) => {
        calls.push({ url: String(url), init });
        return { ok: true, json: async () => ({ ok: true, stuck: savedV2 }) };
    };
    try {
        await mounted.find('stuck-save').props.onClick();
    } finally {
        globalThis.fetch = originalFetch;
    }

    assert.equal(calls.length, 1, '保存只发一次 POST');
    assert.equal(calls[0].url, CLIENT_STUCK_ROUTE);
    assert.equal(calls[0].init.method, 'POST');
    const body = JSON.parse(calls[0].init.body);
    assert.deepEqual(Object.keys(body).sort(), ['hard', 'soft'], '只提交 v2 的 soft / hard');
    assert.deepEqual(Object.keys(body.soft), ['toolFail', 'loop', 'textRepeat', 'idle'], 'soft 只含四类');
    assert.deepEqual(body.soft, {
        toolFail: { enabled: true, max: 6 },
        loop: { enabled: true, max: 5 },
        textRepeat: { enabled: false },
        idle: { enabled: true },
    });
    assert.deepEqual(body.hard, { textRepeat: { enabled: true, max: 50 } });
    for (const oldKey of ['enabled', 'interrupt', 'idleRhythm', 'idleEnabled']) {
        assert.ok(!(oldKey in body), `请求体不应再带旧键 ${oldKey}`);
    }
    assert.equal(mounted.find('stuck-save-text')?.children?.[0], '已保存，下一轮就按新参数判断');
    assert.equal(mounted.find('soft-textRepeat-enabled').props.checked, false, '回读服务端确认值');
    assert.equal(mounted.find('hard-textRepeat-max').props.value, '50');
});

test('v4 设置保存：非法阈值不发请求并给出提示', async () => {
    const mounted = mountStuckCard({ stuck: FULL_V2 });
    mounted.find('hard-textRepeat-max').props.onChange({ target: { value: '40' } });
    const calls = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => { calls.push({ url, init }); return { ok: true, json: async () => ({ ok: true }) }; };
    try {
        await mounted.find('stuck-save').props.onClick();
    } finally {
        globalThis.fetch = originalFetch;
    }
    assert.equal(calls.length, 0, '非法阈值不提交');
    assert.ok(String(mounted.find('stuck-save-text')?.children?.[0] ?? '').includes('15 / 30 / 50 / 75 / 100'));
});

// ── ④ 路由：GET state.stuck v2 / POST stuck-config v2 / 旧路由退场 ──────────
const callRoute = async (handler, req) => {
    let body = '';
    const res = {
        statusCode: 0,
        setHeader() {},
        end(payload) { body = payload; return this; },
    };
    await handler(req, res);
    return { status: res.statusCode, body: body === '' ? null : JSON.parse(body) };
};
const SAME_ORIGIN_HEADERS = {
    host: '127.0.0.1:61289',
    origin: 'http://127.0.0.1:61289',
    'content-type': 'application/json',
};

test('v4 路由常量：stuck-config 路径保留，idle-rhythm / locks / parseInterruptPatch 等旧导出退场', () => {
    assert.equal(STUCK_CONFIG_ROUTE_PATH, '/api/dsh-goal-contract/stuck-config');
    assert.equal(CLIENT_STUCK_ROUTE, 'api/dsh-goal-contract/stuck-config');
    assert.equal(STATE.IDLE_RHYTHM_ROUTE_PATH, undefined);
    assert.equal(STATE.LOCKS_ROUTE_PATH, undefined);
    assert.equal(STATE.buildLocksPayload, undefined);
    assert.equal(STATE.setLocksReader, undefined);
    assert.equal(STATE.readLocksPayload, undefined);
    assert.equal(STATE.parseInterruptPatch, undefined);
    assert.equal(CLIENT.IDLE_RHYTHM_OPTIONS, undefined);
    assert.equal(CLIENT.IDLE_DEFAULT_RHYTHM_ID, undefined);
    assert.equal(CLIENT.IDLE_RHYTHM_ROUTE_PATH, undefined);
    assert.equal(CLIENT.STUCK_INTERRUPT_KINDS, undefined);
    assert.equal(CLIENT.createDebtLockSection, undefined);
});

test('v4 状态载荷：state.stuck 原样返回 v2（含 soft 四行 + hard.textRepeat）', async () => {
    assert.deepEqual(buildStatePayload({ stuck: FULL_V2 }).stuck, FULL_V2);
    assert.equal(buildStatePayload({}).stuck, null);
    const ledger = createLedger(memoryLedgerPort());
    await ledger.append({
        goalId: 's1',
        revision: 1,
        at: 1000,
        kind: 'declare',
        from: null,
        to: { objective: '做设置页', allow: ['src/**'], deny: [], acceptance: ['测试通过'] },
        reason: '首次声明目标契约',
        by: 'model',
    });
    const handler = createStateRouteHandler({
        ledger,
        isKnownSession: () => true,
        stuck: () => FULL_V2,
    });
    const res = await callRoute(handler, {
        method: 'GET',
        url: '/api/dsh-goal-contract/state?sessionId=s1',
        headers: {},
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.deepEqual(res.body.stuck, FULL_V2);
    assert.ok(!('idleRhythm' in res.body), '状态载荷不再有独立 idleRhythm 字段');
    assert.ok(!('idleEnabled' in res.body), '状态载荷不再有独立 idleEnabled 字段');
});

test('v4 POST stuck-config：只透传 {soft?,hard?}；响应 {ok:true, stuck:<完整 v2>}；旧字段忽略', async () => {
    const patches = [];
    const ledger = createLedger(memoryLedgerPort());
    const handler = createStateRouteHandler({
        ledger,
        isKnownSession: () => true,
        stuck: () => FULL_V2,
        updateStuckConfig: (patch) => {
            patches.push(patch);
            // 模拟 index 的合并语义：省略字段沿用当前值。
            const next = JSON.parse(JSON.stringify(FULL_V2));
            if (patch.soft && typeof patch.soft === 'object') {
                for (const kind of Object.keys(patch.soft)) {
                    if (!next.soft[kind] || typeof patch.soft[kind] !== 'object') continue;
                    next.soft[kind] = { ...next.soft[kind], ...patch.soft[kind] };
                }
            }
            if (patch.hard && typeof patch.hard === 'object') {
                for (const kind of Object.keys(patch.hard)) {
                    if (!next.hard[kind] || typeof patch.hard[kind] !== 'object') continue;
                    next.hard[kind] = { ...next.hard[kind], ...patch.hard[kind] };
                }
            }
            return next;
        },
    });
    const partial = { soft: { toolFail: { max: 7 }, idle: { enabled: false } } };
    const res = await callRoute(handler, {
        method: 'POST',
        url: STUCK_CONFIG_ROUTE_PATH,
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify(partial),
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.deepEqual(patches.at(-1), partial, '路由只透传出现的 soft/hard');
    assert.equal(res.body.stuck.version, 2);
    assert.equal(res.body.stuck.soft.toolFail.max, 7);
    assert.equal(res.body.stuck.soft.toolFail.enabled, true);
    assert.equal(res.body.stuck.soft.loop.max, 5, '没提交的旧值 5 不丢');
    assert.equal(res.body.stuck.soft.idle.enabled, false);
    assert.equal(res.body.stuck.hard.textRepeat.max, 50, '没提交的旧值 50 不丢');
    assert.ok(!('idleRhythm' in res.body) && !('idleEnabled' in res.body), '不再回 idleRhythm/idleEnabled');

    // 旧字段（enabled / interrupt / idleRhythm / idleEnabled）一律忽略、不做双读
    const legacy = {
        enabled: false,
        interrupt: { toolFail: { enabled: false, max: 9 } },
        idleRhythm: 'r3-hint2-stop5',
        idleEnabled: false,
        soft: { loop: { max: 4 } },
    };
    const res2 = await callRoute(handler, {
        method: 'POST',
        url: STUCK_CONFIG_ROUTE_PATH,
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify(legacy),
    });
    assert.equal(res2.status, 200);
    assert.deepEqual(patches.at(-1), { soft: { loop: { max: 4 } } }, '旧顶层键不进 patch');
    assert.equal(res2.body.stuck.soft.loop.max, 4);
    assert.equal(res2.body.stuck.hard.textRepeat.max, 50);

    // 仅 hard.textRepeat 的补丁也支持
    const res3 = await callRoute(handler, {
        method: 'POST',
        url: STUCK_CONFIG_ROUTE_PATH,
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({ hard: { textRepeat: { enabled: false, max: 100 } } }),
    });
    assert.equal(res3.status, 200);
    assert.deepEqual(patches.at(-1), { hard: { textRepeat: { enabled: false, max: 100 } } });
    assert.equal(res3.body.stuck.hard.textRepeat.enabled, false);
    assert.equal(res3.body.stuck.hard.textRepeat.max, 100);
});

test('v4 POST stuck-config：拒绝路径（非法值 400 / 形状不对 400 / 非同源 403 / 非 POST 405）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    let mode = 'reject';
    const handler = createStateRouteHandler({
        ledger,
        isKnownSession: () => true,
        stuck: () => FULL_V2,
        updateStuckConfig: () => (mode === 'reject' ? null : FULL_V2),
    });
    const rejected = await callRoute(handler, {
        method: 'POST',
        url: STUCK_CONFIG_ROUTE_PATH,
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({ soft: { toolFail: { max: 999 } } }),
    });
    assert.equal(rejected.status, 400);
    assert.deepEqual(rejected.body, { ok: false, error: 'stuck-config-rejected' });

    const badSoft = await callRoute(handler, {
        method: 'POST',
        url: STUCK_CONFIG_ROUTE_PATH,
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({ soft: [] }),
    });
    assert.equal(badSoft.status, 400);
    assert.deepEqual(badSoft.body, { ok: false, error: 'stuck-config-rejected' });

    const badBody = await callRoute(handler, {
        method: 'POST',
        url: STUCK_CONFIG_ROUTE_PATH,
        headers: SAME_ORIGIN_HEADERS,
        body: '[]',
    });
    assert.equal(badBody.status, 400);
    assert.deepEqual(badBody.body, { ok: false, error: 'stuck-config-rejected' });

    const crossOrigin = await callRoute(handler, {
        method: 'POST',
        url: STUCK_CONFIG_ROUTE_PATH,
        headers: { ...SAME_ORIGIN_HEADERS, origin: 'http://evil.example' },
        body: JSON.stringify({}),
    });
    assert.equal(crossOrigin.status, 403);

    const getNotAllowed = await callRoute(handler, {
        method: 'GET',
        url: STUCK_CONFIG_ROUTE_PATH,
        headers: {},
    });
    assert.equal(getNotAllowed.status, 405);

    mode = 'ok';
    const empty = await callRoute(handler, {
        method: 'POST',
        url: STUCK_CONFIG_ROUTE_PATH,
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({}),
    });
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.body, { ok: true, stuck: FULL_V2 });
});

test('v4 旧路由退场：GET/POST /idle-rhythm 与 GET /locks 都是 404', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const handler = createStateRouteHandler({ ledger, isKnownSession: () => true, stuck: () => FULL_V2 });
    for (const [method, url] of [
        ['GET', '/api/dsh-goal-contract/idle-rhythm'],
        ['POST', '/api/dsh-goal-contract/idle-rhythm'],
        ['GET', '/api/dsh-goal-contract/locks'],
    ]) {
        const res = await callRoute(handler, { method, url, headers: SAME_ORIGIN_HEADERS, body: '{}' });
        assert.equal(res.status, 404, `${method} ${url} 应该 404`);
    }
});

// ── ⑤ 事件类开关文件：只写六个事件类键；旧键读时忽略 ────────────────────────
test('v4 injection-toggles.json：写只落六个事件类键，旧类键读时忽略', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gc-v4-toggles-'));
    try {
        assert.equal(writeInjectionTogglesFile(dir, {
            'subagent-interrupt': false,
            recall: true,
            'round-control': false,
            'task-notice': false,
            'repeat-soft': false,
            'idle-guard': false,
        }), true);
        const raw = JSON.parse(fs.readFileSync(path.join(dir, 'injection-toggles.json'), 'utf8'));
        assert.deepEqual(Object.keys(raw).sort(), [...INJECTION_TOGGLE_CLASSES].sort(), '文件里只落六类');
        assert.equal(raw['subagent-interrupt'], false);
        assert.equal(raw.recall, true);
        for (const old of ['round-control', 'task-notice', 'repeat-soft', 'idle-guard']) {
            assert.ok(!(old in raw), `旧键 ${old} 不写进文件`);
        }
        const readBack = readInjectionTogglesFile(dir);
        assert.deepEqual(readBack, {
            'subagent-interrupt': false,
            recall: true,
            'closing-list': true,
            'milestone-reminder': true,
            'goal-create-reminder': true,
            'goal-ask-followup': true,
        });

        // 磁盘上已有旧键（历史文件）⇒ 读时只取合法六键
        fs.writeFileSync(path.join(dir, 'injection-toggles.json'), JSON.stringify({
            'round-control': false,
            'idle-guard': false,
            'task-notice': false,
            'repeat-correction': false,
            'repeat-soft': false,
            'detector-notice': false,
            'unhandled-message': false,
            'session-status-line': false,
            'pending-question': false,
            recall: false,
        }), 'utf8');
        const legacyRead = readInjectionTogglesFile(dir);
        assert.deepEqual(Object.keys(legacyRead).sort(), [...INJECTION_TOGGLE_CLASSES].sort());
        assert.equal(legacyRead.recall, false);
        assert.equal(legacyRead['round-control'], undefined);
        assert.equal(legacyRead['task-notice'], undefined);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ── ⑥ 其它旧项：常驻告警条只认文本重复；dist 与源码同步 ──────────────────────
test('v4 常驻告警条只认文本重复；旧 toolFail/loop/空转的「已强制打断」不再宣传', () => {
    assert.deepEqual([...INTERRUPT_CHECK_IDS], ['text-repeat-interrupted']);
    assert.deepEqual(Object.keys(INTERRUPT_TITLES), ['text-repeat-interrupted']);
    assert.equal(INTERRUPT_TITLES['text-repeat-interrupted'], '⚠️ 已强制打断：输出连续重复');
    for (const old of ['tool-fail-interrupted', 'loop-interrupted', 'idle-interrupted']) {
        assert.ok(!INTERRUPT_CHECK_IDS.includes(old));
        assert.ok(!(old in INTERRUPT_TITLES));
    }
});

test('v4 dist/client.js 与源码同步，且产物里没有旧卡片文案/旧数据角色', async () => {
    const checked = await checkClientArtifact({
        sourcePath: path.join(ROOT, 'src', 'client.js'),
        outPath: path.join(ROOT, 'dist', 'client.js'),
    });
    assert.equal(checked.ok, true, checked.reason ?? 'dist 应与源码同步');
    for (const old of [
        'stuck-idle-rhythm',
        'stuck-interrupt-idle-row',
        'stuck-interrupt-toolFail-row',
        'stuck-interrupt-loop-row',
        'stuck-interrupt-master-hint',
        'stuck-interrupt-enabled',
        'IDLE_RHYTHM_OPTIONS',
        'STUCK_INTERRUPT_KINDS',
        'injection-toggle-card-safety',
        '安全提醒（这两项只影响提醒）',
        '总闸：关掉后下面四项全部不生效',
        '空转拦截当前是关的',
        '检测器（轮次控制 / 自动续跑 / 空转拦截）',
        'api/dsh-goal-contract/idle-rhythm',
    ]) {
        assert.ok(!DIST.includes(old), `dist/client.js 里不应再有旧项：${old}`);
    }
    assert.ok(DIST.includes('soft-${one.kind}-enabled'), '产物包含新的只提醒行');
    assert.ok(DIST.includes('hard-${one.kind}-enabled'), '产物包含新的强制打断行');
    for (const label of ['工具连续报同一个错', '循环检测', '文本重复提醒', '空转提醒']) {
        assert.ok(DIST.includes(label), `产物包含只提醒行：${label}`);
    }
    assert.equal(DIST.split('soft-${one.kind}-row').length - 1, 1, '只提醒行是遍历四行生成的（模板只出现一次）');
});

test('v4 不复活守卫：源码与产物都不再出现旧「没达到预期」软提示文案，抽取模型只负责三件事', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src', 'client.js'), 'utf8');
    for (const banned of ['没达到预期', '轮次控制的软提示']) {
        assert.ok(!src.includes(banned), `src/client.js 不应再出现：${banned}`);
        assert.ok(!DIST.includes(banned), `dist/client.js 不应再出现：${banned}`);
    }
    const threeJobs = '抽取模型今天负责三件事：把用户这一轮的话归到某条验收条上（自动目标卡）、判断用户这句话是不是在回答某条挂起的问题、判断这一轮是不是空转（空转哨兵）';
    assert.ok(src.includes(threeJobs), 'src/client.js 的抽取模型说明是「三件事」且只列三项');
    assert.ok(DIST.includes(threeJobs), 'dist/client.js 同步到「三件事」文案');
    assert.ok(!src.includes('抽取模型今天负责四件事'), '「四件事」旧说法已删');
    assert.ok(!DIST.includes('抽取模型今天负责四件事'), 'dist 里「四件事」旧说法已删');
});
