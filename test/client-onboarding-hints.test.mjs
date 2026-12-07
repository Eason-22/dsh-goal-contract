/**
 * task-176：客户端那八件事的行为级用例（`src/client.js`）。
 *
 * ① **红条按会话过滤**（这条最容易做错，钉死）：
 *    状态路由的 `entries` 里**含相关会话（子代理）的条目**；
 *    用户口径：子代理被打断只通知主代理，**不弹前端** ⇒
 *    子代理那条 `idle-interrupted` **不许**出现在用户的红条上，
 *    而**当前会话自己**的那条必须出现。
 * ② **首次引导浮窗**：shouldShow=true 时出现；那**一个**按钮写「已看过」；
 *    点完之后**不再出现**；**不挡干活**（不抢焦点 / 不拦操作 / 不用定位）。
 * ③ **设置页两条横幅**：抽取模型没单独配过；二审当前是「只用代码核对」。
 * ④ **四处提示**：强制打断总闸的小字 / 自定义服务商的凭据提示 /
 *    二审「最近一次没有评审」/ 空转拦截关着。
 * ⑤ **铃铛首次出现**给一句说明，**只出现一次**。
 *
 * ★ 假 React 的用法照抄 test/panel.test.mjs：状态按钩子顺序喂进去，
 *   setter 记下来好断言。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    CRITIC_UNREVIEWED_REASONS,
    INTERRUPT_CHECK_IDS,
    INTERRUPT_TITLES,
    ONBOARDING_ACK_LABEL,
    ONBOARDING_BODY,
    ONBOARDING_ROUTE_PATH,
    ONBOARDING_TITLE,
    PENDING_BELL_HINT,
    collectInterruptRecords,
    createGoalPanel,
    createInterruptBanner,
    createOnboardingCard,
    createPendingBellHint,
    createRouteExtractCardSection,
    createStuckCardSection,
    criticUnreviewedNoteOf,
    formatCriticUnreviewedNote,
    interruptRecordsForSession,
    isOnboardingSeenLocally,
    markOnboardingSeenLocally,
    resetOnboardingSeenLocally,
    resetPendingBellHintSeen,
    routeExtractFollowsCritic,
    shouldShowOnboardingCard,
} from '../src/client.js';

/* ── 假 React（只喂初值的那一种） ────────────────────────────────────────── */

const makePlainReact = (preset = []) => {
    let cursor = 0;
    return {
        createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
        useState: (initial) => {
            const index = cursor++;
            const value = index < preset.length && preset[index] !== undefined
                ? preset[index]
                : (typeof initial === 'function' ? initial() : initial);
            return [value, () => {}];
        },
        useEffect: () => {},
        useRef: () => ({ current: null }),
    };
};

/** 摊平一棵假 React 树（节点 + 文字）。 */
const flattenTree = (node, out = { nodes: [], texts: [] }) => {
    if (Array.isArray(node)) {
        for (const one of node) flattenTree(one, out);
        return out;
    }
    if (typeof node === 'string' || typeof node === 'number') {
        out.texts.push(String(node));
        return out;
    }
    if (!node || typeof node !== 'object') return out;
    out.nodes.push(node);
    for (const child of node.children ?? []) flattenTree(child, out);
    return out;
};

/**
 * 把「函数型组件」也**真的调用一遍**（假 React 不会自动渲染子组件）。
 *
 * ★ 只有需要跑 effect 的组件才用得上（红条那条）。
 */
const deepRender = (node) => {
    if (Array.isArray(node)) return node.map((one) => deepRender(one));
    if (!node || typeof node !== 'object') return node;
    if (typeof node.type === 'function') return deepRender(node.type(node.props ?? {}));
    return {
        type: node.type,
        props: node.props ?? {},
        children: (node.children ?? []).map((one) => deepRender(one)),
    };
};

/* ══════════════════════════════════════════════════════════════════════════
 * ① 红条：只显示当前会话自己的打断记录（子代理那条不许出现）
 * ══════════════════════════════════════════════════════════════════════════ */

test('★ 红条：idle-interrupted 在白名单里，标题与另外三条同风格', () => {
    assert.ok(
        INTERRUPT_CHECK_IDS.includes('idle-interrupted'),
        '★ idle-interrupted 必须在 INTERRUPT_CHECK_IDS 里（否则红条认不出它）',
    );
    assert.equal(
        INTERRUPT_TITLES['idle-interrupted'],
        '⚠️ 已强制打断：连续空转没有进展',
        '★ 标题文案必须是这一句',
    );
    for (const one of Object.values(INTERRUPT_TITLES)) {
        assert.match(String(one), /^⚠️ 已强制打断：/, '★ 标题与现有三条同风格');
    }
});

test('★ 红条：账本条目捞出来时**带自己的归属**（goalId），不许再写成空串', () => {
    const records = collectInterruptRecords({
        entries: [
            {
                kind: 'owe',
                goalId: 'sess-main',
                at: 100,
                debt: { id: 'd1', check: 'idle-interrupted', content: '主代理这条', status: 'open' },
            },
            {
                kind: 'owe',
                goalId: 'sess-sub',
                at: 200,
                debt: { id: 'd2', check: 'idle-interrupted', content: '子代理这条', status: 'open' },
            },
        ],
    });
    assert.equal(records.length, 2, '★ 两条都捞得到');
    const main = records.find((one) => one.id === 'd1');
    const sub = records.find((one) => one.id === 'd2');
    assert.equal(main.sessionId, 'sess-main', '★ 主代理那条的归属 = sess-main');
    assert.equal(sub.sessionId, 'sess-sub', '★ 子代理那条的归属 = sess-sub（不许是空串）');
});

test('★ 红条：按会话过滤 —— 子代理那条被丢掉，当前会话自己那条留下', () => {
    const records = collectInterruptRecords({
        entries: [
            {
                kind: 'owe',
                goalId: 'sess-main',
                at: 100,
                debt: { id: 'd1', check: 'idle-interrupted', content: '主代理这条', status: 'open' },
            },
            {
                kind: 'owe',
                goalId: 'sess-sub',
                at: 200,
                debt: { id: 'd2', check: 'idle-interrupted', content: '子代理这条', status: 'open' },
            },
        ],
    });
    const kept = interruptRecordsForSession(records, 'sess-main');
    assert.deepEqual(
        kept.map((one) => one.id),
        ['d1'],
        '★ 只留当前会话自己那条（子代理那条被丢掉）',
    );
    assert.equal(
        kept.some((one) => String(one.content).includes('子代理')),
        false,
        '★ 子代理的打断记录不许出现在用户那条红条上',
    );
});

test('★ 红条（渲染级）：子代理会话的打断记录不出现在红条上，当前会话的那条显示', async () => {
    // ── 假 fetch：状态路由回**两条**（主代理 + 子代理），欠账路由回空的 ──
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (url) => {
        const body = String(url).includes('debts')
            ? { ok: true, debts: [] }
            : {
                ok: true,
                entries: [
                    {
                        kind: 'owe',
                        goalId: 'sess-main',
                        at: 100,
                        debt: { id: 'd1', check: 'idle-interrupted', content: '主代理这条被打断', status: 'open' },
                    },
                    {
                        kind: 'owe',
                        goalId: 'sess-sub',
                        at: 200,
                        debt: { id: 'd2', check: 'idle-interrupted', content: '子代理这条被打断', status: 'open' },
                    },
                ],
            };
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
    };
    try {
        // ── 有状态的假 React（setState 会立刻重渲染）──
        const slots = [];
        const effects = [];
        let cursor = 0;
        let tree = null;
        const react = {
            createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
            useState: (initial) => {
                const index = cursor++;
                if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
                const set = (next) => {
                    slots[index] = typeof next === 'function' ? next(slots[index]) : next;
                    render();
                };
                return [slots[index], set];
            },
            useEffect: (fn) => { effects.push(fn); },
            useRef: () => ({ current: null }),
        };
        const Banner = createInterruptBanner(react, null);
        function render() {
            cursor = 0;
            tree = deepRender(Banner({ sessionId: 'sess-main' }));
        }
        render();
        for (const fn of effects) fn();
        // 让 fetch 那一轮 Promise 跑完（setState 在 then 里 ⇒ 会自动重渲染）。
        await new Promise((resolve) => { setTimeout(resolve, 0); });

        const flat = flattenTree(tree);
        const text = flat.texts.join('\n');
        assert.ok(
            text.includes('主代理这条被打断'),
            '★ 当前会话自己的那条打断记录要显示出来',
        );
        assert.equal(
            text.includes('子代理这条被打断'),
            false,
            '★★ 子代理会话的打断记录不许出现在用户那条红条上（用户口径：只通知主代理，不弹前端）',
        );
        const titles = flat.nodes
            .filter((one) => one.props?.['data-role'] === 'interrupt-banner-title')
            .map((one) => one.children?.[0]);
        assert.ok(
            titles.some((one) => String(one).includes('连续空转没有进展')),
            '★ 标题用的是 idle-interrupted 那一条',
        );
    } finally {
        globalThis.fetch = originalFetch;
    }
});

/* ══════════════════════════════════════════════════════════════════════════
 * ② 首次引导浮窗
 * ══════════════════════════════════════════════════════════════════════════ */

test('★ 引导浮窗：shouldShow=true 时出现，只剩「我知道了」那一个按钮；shouldShow=false 时不出现', () => {
    resetOnboardingSeenLocally();
    const Card = createOnboardingCard(makePlainReact());
    const flat = flattenTree(Card({ onboarding: { shouldShow: true, seen: false, seenAt: 0 } }));
    const roles = flat.nodes.map((one) => one.props?.['data-role']).filter(Boolean);
    assert.ok(roles.includes('onboarding-card'), '★ 引导卡出现了');
    const buttons = flat.nodes.filter((one) => one.type === 'button');
    assert.equal(buttons.length, 1, '★★ 卡片上只有一个按钮');
    assert.equal(buttons[0].props?.['data-role'], 'onboarding-ack', '★ 那一个按钮是「我知道了」');
    const text = flat.texts.join('\n');
    assert.ok(text.includes(ONBOARDING_TITLE), '★ 标题在');
    assert.ok(text.includes(ONBOARDING_BODY), '★ 正文在');
    assert.ok(
        text.includes('用的是你的主模型') && text.includes('又慢又贵'),
        '★ 正文要说清「抽取模型用的是你的主模型、又慢又贵」',
    );
    assert.ok(text.includes(ONBOARDING_ACK_LABEL), '★ 按钮文案「我知道了」');
    assert.equal(text.includes('现在去换'), false, '★★ 旧那个按钮的文案不许再出现');
    assert.equal(text.includes('晚点再说'), false, '★★ 旧那个按钮的文案不许再出现');

    const hidden = flattenTree(Card({ onboarding: { shouldShow: false, seen: true, seenAt: 1 } }));
    assert.equal(
        hidden.nodes.some((one) => one.props?.['data-role'] === 'onboarding-card'),
        false,
        '★ shouldShow=false ⇒ 不出现',
    );
    resetOnboardingSeenLocally();
});

test('★ 引导浮窗：那**一个**按钮写「已看过」（POST onboarding，不带 sessionId）', () => {
    resetOnboardingSeenLocally();
    const calls = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (url, init) => {
        calls.push({ url: String(url), init });
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ ok: true }) });
    };
    try {
        calls.length = 0;
        resetOnboardingSeenLocally();
        const Card = createOnboardingCard(makePlainReact());
        const flat = flattenTree(Card({
            onboarding: { shouldShow: true, seen: false, seenAt: 0 },
        }));
        const button = flat.nodes.find((one) => one.props?.['data-role'] === 'onboarding-ack');
        assert.ok(button, '★ 「我知道了」那个按钮在');
        button.props.onClick();
        assert.equal(calls.length, 1, '★ 点了要发一次「已看过」');
        assert.equal(calls[0].url, ONBOARDING_ROUTE_PATH, '★ 走 onboarding 那条路由');
        assert.equal(calls[0].init.method, 'POST', '★ 用 POST');
        const body = JSON.parse(calls[0].init.body);
        assert.equal(
            Object.prototype.hasOwnProperty.call(body, 'sessionId'),
            false,
            '★ 请求体**不带 sessionId**（这份状态是机器级的）',
        );
        assert.equal(isOnboardingSeenLocally(), true, '★ 点过之后本地记一笔「已看过」');
    } finally {
        globalThis.fetch = originalFetch;
        resetOnboardingSeenLocally();
    }
});

test('★ 引导浮窗：点过那个按钮之后**不再出现**（已看过就永远不弹）', () => {
    resetOnboardingSeenLocally();
    const Card = createOnboardingCard(makePlainReact());
    assert.ok(
        flattenTree(Card({ onboarding: { shouldShow: true, seen: false, seenAt: 0 } }))
            .nodes.some((one) => one.props?.['data-role'] === 'onboarding-card'),
        '★ 第一次要看得到',
    );
    markOnboardingSeenLocally();
    assert.equal(
        flattenTree(Card({ onboarding: { shouldShow: true, seen: false, seenAt: 0 } }))
            .nodes.some((one) => one.props?.['data-role'] === 'onboarding-card'),
        false,
        '★ 看过之后不再出现',
    );
    assert.equal(shouldShowOnboardingCard({ shouldShow: true }), false, '★ 判据函数也这么说');
    assert.equal(
        shouldShowOnboardingCard({ shouldShow: true }),
        false,
        '★ 再问一次还是不再出现（同一会话不重复弹）',
    );
    resetOnboardingSeenLocally();
    assert.equal(shouldShowOnboardingCard({ shouldShow: true }), true, '★ 清掉本地标记后才重新算');
});

test('★ 引导浮窗：**不挡干活**（不抢焦点 / 不拦操作 / 不用定位）', () => {
    resetOnboardingSeenLocally();
    const Card = createOnboardingCard(makePlainReact());
    const flat = flattenTree(Card({ onboarding: { shouldShow: true, seen: false, seenAt: 0 } }));
    const json = JSON.stringify(flat.nodes.map((one) => one.props ?? {}));
    assert.equal(json.includes('autoFocus'), false, '★ 不许 autoFocus（不许抢焦点）');
    assert.equal(json.includes('onKeyDown'), false, '★ 不许挂键盘拦截');
    assert.equal(json.includes('preventDefault'), false, '★ 不许 preventDefault（不拦操作）');
    assert.equal(json.includes('fixed'), false, '★ 不许 fixed 定位');
    assert.equal(json.includes('absolute'), false, '★ 不许 absolute 定位');
    resetOnboardingSeenLocally();
});

/* ══════════════════════════════════════════════════════════════════════════
 * ③④ 设置页：两条横幅 + 四处提示
 * ══════════════════════════════════════════════════════════════════════════ */

test('★ 设置页横幅①：抽取模型**没单独配过**时，卡片上方给一句；配过了就不给', () => {
    assert.equal(routeExtractFollowsCritic({ enabled: true }), true, '★ 没有 routeExtract ⇒ 跟着主模型');
    assert.equal(routeExtractFollowsCritic({ routeExtract: {} }), true, '★ 空对象也是没配过');
    assert.equal(
        routeExtractFollowsCritic({ routeExtract: { provider: 'siliconflow', model: 'Qwen/Qwen3-8B' } }),
        false,
        '★ 配过 ⇒ 不再跟着主模型',
    );
    assert.equal(routeExtractFollowsCritic(null), false, '★ 读不到状态 ⇒ 不提示（不知道就别乱说）');

    const Card = createRouteExtractCardSection(makePlainReact());
    const base = {
        critic: { available: true, enabled: true, provider: 'p', model: 'm' },
        input: { routeExtract: { provider: 'p', model: 'm', source: '', reasoningEffort: '' } },
        catalog: { loaded: true, unavailable: false, options: [], notice: '' },
    };
    const withBanner = flattenTree(Card({ ...base, followsCritic: true }));
    assert.ok(
        withBanner.nodes.some((one) => one.props?.['data-role'] === 'route-extract-follows-banner'),
        '★ 没配过时那句要在',
    );
    assert.ok(
        withBanner.texts.join('\n').includes('跟着二审的主模型'),
        '★ 那句话要说清「跟着二审的主模型跑」',
    );
    const withoutBanner = flattenTree(Card({ ...base, followsCritic: false }));
    assert.equal(
        withoutBanner.nodes.some((one) => one.props?.['data-role'] === 'route-extract-follows-banner'),
        false,
        '★ 配过了就不给这句',
    );
});

test('★ 设置页横幅②：二审当前是「只用代码核对」时给一句；开着大模型复核就不给', () => {
    // 钩子 0 = 面板读到的状态（预设）；钩子 11 = 设置弹层开着（settingsOpenRaw）。
    const states = [];
    let cursor = 0;
    const react = {
        createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
        useState: (initial) => {
            const index = cursor++;
            if (!(index in states)) {
                states[index] = index === 0
                    ? { contract: null, revision: 1, entries: [], critic: { enabled: false } }
                    : (typeof initial === 'function' ? initial() : initial);
            }
            if (index === 11) states[index] = true;   // 设置弹层开着
            return [states[index], () => {}];
        },
        useEffect: () => {},
        useRef: () => ({ current: null }),
    };
    const Panel = createGoalPanel(react);
    const off = flattenTree(Panel({ sessionId: 's1' }));
    assert.ok(
        off.nodes.some((one) => one.props?.['data-role'] === 'critic-code-only-banner'),
        '★ 二审关着（只用代码核对）⇒ 那句要在',
    );
    assert.ok(
        off.texts.join('\n').includes('只用代码核对'),
        '★ 那句话要说清现在是「只用代码核对」',
    );

    states[0] = { contract: null, revision: 1, entries: [], critic: { enabled: true } };
    const on = flattenTree(Panel({ sessionId: 's1' }));
    assert.equal(
        on.nodes.some((one) => one.props?.['data-role'] === 'critic-code-only-banner'),
        false,
        '★ 二审开着大模型复核 ⇒ 不给这句',
    );
});

test('★ 提示③：强制打断那个没字的复选框旁边补一行小字', () => {
    const Card = createStuckCardSection(makePlainReact());
    const flat = flattenTree(Card({}));
    const hint = flat.nodes.find((one) => one.props?.['data-role'] === 'stuck-interrupt-master-hint');
    assert.ok(hint, '★ 总闸旁边那行小字在');
    assert.equal(
        String(hint.children?.[0]),
        '总闸：关掉后下面四项全部不生效',
        '★ 文案逐字一致',
    );
});

test('★ 提示④：选「自定义服务商」时补一句（还要宿主里有凭据）', () => {
    const Card = createRouteExtractCardSection(makePlainReact());
    const base = {
        critic: { available: true, enabled: true, provider: 'p', model: 'm' },
        catalog: { loaded: true, unavailable: false, options: [], notice: '' },
    };
    const local = flattenTree(Card({
        ...base,
        input: { routeExtract: { provider: 'my', model: 'my-model', source: 'local-model', reasoningEffort: '' } },
    }));
    const hint = local.nodes.find((one) => one.props?.['data-role'] === 'route-extract-local-hint');
    assert.ok(hint, '★ 自定义服务商那句提示在');
    assert.ok(
        String(hint.children?.[0]).includes('凭据'),
        '★ 那句话要说清「还需要宿主里有这个服务商的凭据」',
    );
    const builtin = flattenTree(Card({
        ...base,
        input: { routeExtract: { provider: 'p', model: 'm', source: 'dsh-builtin', reasoningEffort: '' } },
    }));
    assert.equal(
        builtin.nodes.some((one) => one.props?.['data-role'] === 'route-extract-local-hint'),
        false,
        '★ 选「DSH 已配置模型」时不给这句',
    );
});

test('★ 提示⑤：二审「最近一次没有评审」——四个原因各一句人话；审过了就不显示', () => {
    assert.equal(formatCriticUnreviewedNote(null), '', '★ 没有未评审 ⇒ 空串');
    assert.equal(formatCriticUnreviewedNote(''), '', '★ 空串 ⇒ 空串');
    assert.equal(formatCriticUnreviewedNote('乱写的'), '', '★ 不认识的原因 ⇒ 空串（不许瞎说）');
    for (const reason of ['disabled', 'unavailable', 'timeout', 'invalid-output']) {
        const note = formatCriticUnreviewedNote(reason);
        assert.ok(note.startsWith('最近一次没有评审：'), `★ ${reason} ⇒ 那句话以「最近一次没有评审：」开头`);
        assert.ok(note.length > '最近一次没有评审：'.length, `★ ${reason} ⇒ 后面有人话`);
        assert.equal(
            CRITIC_UNREVIEWED_REASONS[reason].length > 0,
            true,
            `★ ${reason} 有人话`,
        );
    }
    assert.ok(
        formatCriticUnreviewedNote('timeout').includes('超时'),
        '★ timeout 那句要说清是超时',
    );
    assert.ok(
        formatCriticUnreviewedNote('invalid-output').includes('JSON'),
        '★ invalid-output 那句要说清是返回的不是合法 JSON',
    );
    assert.equal(criticUnreviewedNoteOf({}), '', '★ 载荷里没这个键 ⇒ 空串');
    assert.equal(
        criticUnreviewedNoteOf({ criticUnreviewed: { reason: null, at: 0 } }),
        '',
        '★ reason=null（审过了）⇒ 空串',
    );
    assert.ok(
        criticUnreviewedNoteOf({ criticUnreviewed: { reason: 'disabled', at: 5 } }).includes('最近一次没有评审：'),
        '★ 载荷里带原因 ⇒ 那句话在',
    );
});

test('★ 提示⑥：空转拦截**当前是关的**时，轮次控制卡顶部挂一句', () => {
    // 钩子顺序：turnEnabled / turnSaveText / shortfallThreshold / interruptEnabled /
    //           interruptKinds / idleRhythm / idleEnabled（索引 6）。
    const Card = createStuckCardSection(makePlainReact([true, '', '3', true, {}, 'r3-hint2-stop5', false]));
    const flat = flattenTree(Card({}));
    const note = flat.nodes.find((one) => one.props?.['data-role'] === 'stuck-idle-disabled-note');
    assert.ok(note, '★ 那句提示在');
    assert.equal(String(note.children?.[0]), '空转拦截当前是关的', '★ 文案逐字一致');

    const on = flattenTree(createStuckCardSection(makePlainReact())({}));
    assert.equal(
        on.nodes.some((one) => one.props?.['data-role'] === 'stuck-idle-disabled-note'),
        false,
        '★ 空转拦截开着 ⇒ 不给这句',
    );
});

/* ══════════════════════════════════════════════════════════════════════════
 * ⑤ 铃铛首次出现时给一句说明（只出现一次）
 * ══════════════════════════════════════════════════════════════════════════ */

test('★ 铃铛说明：第一次出现有那句话，看过之后不再出现', () => {
    resetPendingBellHintSeen();
    const Hint = createPendingBellHint(makePlainReact());
    const first = flattenTree(Hint({}));
    assert.ok(
        first.nodes.some((one) => one.props?.['data-role'] === 'pending-bell-hint'),
        '★ 铃铛第一次出现时那句说明在',
    );
    assert.ok(first.texts.join('\n').includes(PENDING_BELL_HINT), '★ 那句话逐字一致');
    assert.ok(
        PENDING_BELL_HINT.includes('模型挂起的问题') && PENDING_BELL_HINT.includes('点开回答'),
        '★ 那句话要说清「模型挂起的问题在这里，点开回答」',
    );
    // 看过之后（标记已打上）⇒ 下一个实例不再显示。
    const second = flattenTree(createPendingBellHint(makePlainReact())({}));
    assert.equal(
        second.nodes.some((one) => one.props?.['data-role'] === 'pending-bell-hint'),
        false,
        '★ 只出现一次（第二次不再出现）',
    );
});
