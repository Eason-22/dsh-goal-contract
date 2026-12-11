/**
 * 面板三块（施工总纲 §15.5 / t56）：勾不上诊断 + 设置页检测器开关 + 偏差单展示。
 *
 * ★ 假 React 的用法照抄 test/panel.test.mjs：状态按钩子顺序喂进去，
 *   setter 记下来好断言（失败时「模式没切」就是这么钉的）。
 * ★ 本文件只测**面板这一侧**（读账本 → 徽标/为什么/下一步、模式切换、偏差单展开）。
 *   服务端那份权威诊断（src/accept-precheck.js）由 test/sentinel-accept-precheck.test.mjs 守着。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import {
    DEVIATION_STATUS_LABELS,
    REJECT_BADGE_BY_CATEGORY,
    REJECT_NEXT_STEPS_BY_CATEGORY,
    SENTINEL_ERROR_REASONS,
    SENTINEL_MODE_LABELS,
    SENTINEL_MODE_ROUTE,
    buildSentinelModeRequestInit,
    createDeviationList,
    createRejectDiagnosisSection,
    createSentinelModeCard,
    describeSentinelError,
    describeSentinelMode,
    formatRejectBadge,
    formatRejectDiagnosis,
    reduceDeviationRows,
    reduceRejectDiagnoses,
} from '../src/client.js';
// ★ 服务端那份**权威**诊断（t80：面板的回落表必须与服务端一字不差 ⇒ 用例直接拿它当尺子）。
import { classifyReject, EVIDENCE_REQUIRED_RULE } from '../src/accept-precheck.js';

/**
 * ★★★ t191（R1）：**这条参数提示与「规则常量」一致吗** —— 守卫的判据。
 *
 * ★ 为什么要有它（第八轮审查 R1）：
 *   面板回落表与服务端 NEXT_STEPS 以前**各手抄一份**规则文案
 *   （「这条验收条目声明了判据就不用再交证据」），而那条规则**是错的**
 *   （judge=model + rubric≠claim 的老迁移件按它做**当场被拒**）。
 *   ★ 原来那道守卫是「**两份一字不差**」⇒ **两份一起过期时它照样绿** —— 正是这个坑。
 *   ⇒ 现在改成「**与规则常量一致**」：拿服务端那条**唯一规则**（EVIDENCE_REQUIRED_RULE）去核。
 *
 * @param {string} params 一条下一步的参数提示。
 * @returns {boolean} true = 与现行规则一致（或这一条根本不讲规则）。
 */
function ruleAgreesWithConstant(params) {
    const text = String(params ?? '');
    // ① **旧措辞**（手抄那份，已被判错）一律不许再出现。
    if (text.includes('声明了判据就不用再交证据')) return false;
    if (text.includes('声明了判据（checks / judge）')) return false;
    if (text.includes('声明了判据（checks/judge）')) return false;
    // ② 讲到「要不要交 evidence」的那一步 ⇒ 必须**逐字**带现行规则常量。
    if (text.includes('要不要交 evidence')) return text.includes(EVIDENCE_REQUIRED_RULE);
    return true;
}

/**
 * ★★★ t191（R1）：**这张回落表里有哪几条与规则常量不一致**（守卫的判据，作用在整张表上）。
 *
 * @param {any} table 回落表（类别 → 三条下一步）。
 * @returns {string[]} 不一致的条目（`类别/条目 id`）；空数组 = 全部一致。
 */
function ruleViolationsInTable(table) {
    const bad = [];
    for (const [category, steps] of Object.entries(table ?? {})) {
        for (const step of steps ?? []) {
            if (!ruleAgreesWithConstant(step?.params)) bad.push(`${category}/${step?.id}`);
        }
    }
    return bad;
}

/** 一条被拒的账本记录（形状 = 服务端写进账本的 reject 行）。 */
const REJECT_ENV = {
    kind: 'reject',
    reason: '证据命令跑不起来：找不到命令',
    at: 1796700000000,
    accept: { index: 0, checked: false, text: '装插件能成功', evidence: 'pytest --cov', exitCode: 127 },
};
const REJECT_REAL = {
    kind: 'reject',
    reason: '证据没通过（退出码 1）：node --test test/a.test.mjs',
    at: 1796700001000,
    accept: { index: 1, checked: false, text: '测试全绿', evidence: 'node --test test/a.test.mjs', exitCode: 1 },
};
const REJECT_MISMATCH = {
    kind: 'reject',
    reason: '验收员说证据不够：缺一条可核对的读数',
    at: 1796700002000,
    accept: { index: 2, checked: false, text: '失败时给出可粘贴的改法', evidence: 'node --test test/a.test.mjs', exitCode: -1 },
};
const REJECT_REPEAT = {
    kind: 'reject',
    reason: '这条证据跟上次原样重交，没有跑新东西',
    at: 1796700003000,
    accept: { index: 3, checked: false, text: '老提醒不再注入', evidence: 'node --test test/b.test.mjs', exitCode: 1 },
};
const REJECT_REVIEWER = {
    kind: 'reject',
    reason: '复核超时，二审没能给出结论',
    at: 1796700004000,
    accept: { index: 4, checked: false, text: '二审给出结论', evidence: 'node --test test/c.test.mjs', exitCode: 0 },
};
const REJECT_BRITTLE = {
    kind: 'reject',
    reason: '多条证据里有 1 条没通过：· 命令：command —— 退出码 1',
    at: 1796700005000,
    accept: { index: 5, checked: false, text: '界面能打开', evidence: '命令：command', exitCode: 1 },
};

/** 假 React：记录树 + 按顺序喂状态 + 记住 setter。 */
const makeReact = (preset = []) => {
    const setters = [];
    const calls = [];
    let index = 0;
    return {
        calls,
        setters,
        React: {
            createElement: (type, props, ...children) => ({
                type,
                props: props ?? {},
                children: children.flat().filter((one) => one !== null && one !== undefined && one !== false),
            }),
            useState: (initial) => {
                const value = index < preset.length
                    ? preset[index]
                    : (typeof initial === 'function' ? initial() : initial);
                index += 1;
                const setter = (next) => { calls.push(next); };
                setters.push(setter);
                return [value, setter];
            },
            useEffect: () => {},
        },
    };
};

/** 在树里按 data-role 找第一个节点。 */
const findByRole = (tree, role) => {
    if (!tree || typeof tree !== 'object') return null;
    if (tree.props && tree.props['data-role'] === role) return tree;
    for (const child of Array.isArray(tree.children) ? tree.children : []) {
        const hit = findByRole(child, role);
        if (hit !== null) return hit;
    }
    return null;
};

/** 在树里按 data-role 找全部节点。 */
const findAllByRole = (tree, role, out = []) => {
    if (!tree || typeof tree !== 'object') return out;
    if (tree.props && tree.props['data-role'] === role) out.push(tree);
    for (const child of Array.isArray(tree.children) ? tree.children : []) {
        findAllByRole(child, role, out);
    }
    return out;
};

/** 把树里的文字按顺序拼起来（断言「逐字出现」用）。 */
const textOf = (tree) => {
    if (tree === null || tree === undefined || tree === false) return '';
    if (typeof tree === 'string' || typeof tree === 'number') return String(tree);
    if (Array.isArray(tree)) return tree.map((one) => textOf(one)).join('');
    return textOf(tree.children);
};

/* ── ① 勾不上诊断 ─────────────────────────────────────────────── */

test('t56 诊断：每条被拒的验收条目给出徽标 + 一句为什么 + 三个下一步（带工具与参数）', () => {
    const diagnoses = reduceRejectDiagnoses(
        [REJECT_ENV, REJECT_REAL, REJECT_MISMATCH, REJECT_REPEAT, REJECT_REVIEWER, REJECT_BRITTLE],
        null,
    );
    assert.equal(diagnoses.length, 6);
    const byCategory = Object.fromEntries(diagnoses.map((one) => [one.category, one]));
    assert.equal(byCategory.env.badge, '环境失败');
    assert.equal(byCategory['brittle-evidence'].badge, '证据太脆');
    assert.equal(byCategory['evidence-mismatch'].badge, '证据与结论不对应');
    assert.equal(byCategory['repeat-evidence'].badge, '原样重交');
    assert.equal(byCategory['reviewer-down'].badge, '二审没评审');
    assert.equal(byCategory['real-failure'].badge, '真没干完');
    for (const one of diagnoses) {
        assert.equal(typeof one.why, 'string');
        assert.notEqual(one.why.trim(), '');
        assert.equal(one.nextSteps.length, 3, '每条诊断固定三个下一步');
        const actions = new Set(one.nextSteps.map((step) => step.action));
        assert.equal(actions.size, 3, '三个下一步的动作互不相同');
        for (const step of one.nextSteps) {
            assert.notEqual(step.label.trim(), '');
            assert.notEqual(step.tool.trim(), '');
            assert.notEqual(step.params.trim(), '');
        }
    }
});

test('t56 诊断：徽标只有七种说法，且与服务端类别同名', () => {
    assert.equal(REJECT_BADGE_BY_CATEGORY.env, '环境失败');
    assert.equal(REJECT_BADGE_BY_CATEGORY['brittle-evidence'], '证据太脆');
    assert.equal(REJECT_BADGE_BY_CATEGORY['evidence-mismatch'], '证据与结论不对应');
    assert.equal(REJECT_BADGE_BY_CATEGORY['real-failure'], '真没干完');
    assert.equal(REJECT_BADGE_BY_CATEGORY['reviewer-down'], '二审没评审');
    assert.equal(REJECT_BADGE_BY_CATEGORY['repeat-evidence'], '原样重交');
    // 写得太硬的三类（复合 / 实现细节 / 不可证）**共用**一个徽标。
    assert.equal(REJECT_BADGE_BY_CATEGORY.compound, '验收写太硬');
    assert.equal(REJECT_BADGE_BY_CATEGORY['implementation-detail'], '验收写太硬');
    assert.equal(REJECT_BADGE_BY_CATEGORY.unprovable, '验收写太硬');
    assert.equal(formatRejectBadge('不认识的类别'), '读不出来');
});

test('t56 诊断：**真失败不给「可以勾」**（canMark=false，下一步里没有「勾」字）', () => {
    const result = formatRejectDiagnosis(REJECT_REAL, '测试全绿');
    assert.equal(result.category, 'real-failure');
    assert.equal(result.canMark, false);
    assert.equal(JSON.stringify(result.nextSteps).includes('勾'), false, '真失败的下一步里不许出现「勾」字');
    // 非真失败一律 null（面板永远不给「可以勾」这个动作）。
    const env = formatRejectDiagnosis(REJECT_ENV, '装插件能成功');
    assert.equal(env.canMark, null);
});

test('t56 诊断：每一类的下一步表都是**恰好三条**且动作互不相同', () => {
    for (const [category, spec] of Object.entries(REJECT_NEXT_STEPS_BY_CATEGORY)) {
        assert.equal(spec.length, 3, category + ' 必须三条');
        assert.equal(new Set(spec.map((one) => one.action)).size, 3, category + ' 的动作要互不相同');
        for (const one of spec) {
            assert.notEqual(one.id.trim(), '');
            assert.notEqual(one.tool.trim(), '');
            assert.notEqual(one.params.trim(), '');
            assert.notEqual(one.detail.trim(), '');
        }
    }
});

test('t56 诊断：没有拒绝时**不渲染空区块**（一个节点都不画）', () => {
    const fake = makeReact();
    assert.equal(createRejectDiagnosisSection(fake.React, { diagnoses: [] }), null);
    assert.equal(createRejectDiagnosisSection(fake.React, {}), null);
});

test('t56 诊断：有拒绝时渲染出徽标 / 为什么 / 三个下一步（结构化节点）', () => {
    const fake = makeReact();
    const diagnoses = reduceRejectDiagnoses([REJECT_REAL], null);
    const tree = createRejectDiagnosisSection(fake.React, { diagnoses });
    assert.notEqual(tree, null);
    assert.equal(tree.props['data-role'], 'panel-reject-diagnosis');
    const badges = findAllByRole(tree, 'panel-diagnosis-badge');
    assert.equal(badges.length, 1);
    assert.equal(textOf(badges[0]), '真没干完');
    const why = findByRole(tree, 'panel-diagnosis-why');
    assert.notEqual(why, null);
    assert.notEqual(textOf(why).trim(), '');
    const steps = findAllByRole(tree, 'panel-diagnosis-step');
    assert.equal(steps.length, 3);
    const all = textOf(tree);
    assert.equal(all.includes('补证'), true);
    assert.equal(all.includes('改措辞'), true);
    // ★ 真失败那三条（与服务端对齐）：补证 / 改措辞 / 弃。
    assert.equal(all.includes('弃'), true);
    assert.equal(all.includes('偏差流程'), false, '真失败的第三步是「弃」，不是偏差流程');
    // 工具与参数提示也要在（面板上照着就能调工具）。
    assert.equal(all.includes('goal_milestone'), true);
    // ★★ t43：服务端的 NEXT_STEPS 已迁到新名（goal / milestone）—— 老名 goal_contract 已下线。
    assert.equal(/\bgoal_lifecycle\b/.test(all), true);
    // ★ 真失败那三条下一步里**不许出现「勾」字**（卡标题「勾不上诊断」不算 —— 那是这块的名字）。
    assert.equal(steps.map((one) => textOf(one)).join('').includes('勾'), false, '真失败的下一步里不许出现「勾」字');
});

test('t56 诊断：两层验收的子里程碑原文也参与判定（徽标按「父条｜子里程碑」判）', () => {
    const entry = {
        kind: 'reject',
        reason: '验收员说证据不够',
        accept: {
            index: 0,
            checked: false,
            text: '这条验收',
            milestone: 'm1',
            milestoneText: '并给出改动落在哪一行的行号',
            evidence: 'node --test test/a.test.mjs',
            exitCode: 0,
        },
    };
    const diagnoses = reduceRejectDiagnoses([entry], null);
    assert.equal(diagnoses.length, 1);
    assert.equal(diagnoses[0].category, 'implementation-detail');
    assert.equal(diagnoses[0].badge, '验收写太硬');
    assert.equal(diagnoses[0].milestoneText, '并给出改动落在哪一行的行号');
});

/* ── ② 设置页检测器开关 ───────────────────────────────────────── */

test('t56 检测器：模式说法只有两档，读不到 / 不认识的值一律按「新判定」', () => {
    assert.equal(describeSentinelMode('active').mode, 'active');
    assert.equal(describeSentinelMode('legacy').mode, 'legacy');
    assert.equal(describeSentinelMode('active').label, SENTINEL_MODE_LABELS.active);
    assert.equal(describeSentinelMode('legacy').label, SENTINEL_MODE_LABELS.legacy);
    assert.equal(describeSentinelMode('乱写的').mode, 'active');
    assert.equal(describeSentinelMode('').mode, 'active');
    assert.notEqual(describeSentinelMode('legacy').hint, '');
});

test('t56 检测器：切换走 POST + JSON（body 里是目标模式与会话 id）', () => {
    const init = buildSentinelModeRequestInit('legacy', 's-1');
    assert.equal(init.method, 'POST');
    assert.equal(init.headers['content-type'], 'application/json');
    assert.deepEqual(JSON.parse(init.body), { mode: 'legacy', sessionId: 's-1' });
    assert.deepEqual(JSON.parse(buildSentinelModeRequestInit('active', '').body), { mode: 'active' });
});

test('t56 检测器：失败时显示**中文原因**（认不出来的码也说清「这次没切」）', () => {
    assert.equal(describeSentinelError('cross-origin'), SENTINEL_ERROR_REASONS['cross-origin']);
    assert.equal(describeSentinelError('mode-rejected').includes('只接受'), true);
    assert.equal(describeSentinelError('sentinel-config-write-failed').includes('没有生效'), true);
    assert.equal(describeSentinelError('不认识的码').includes('没切'), true);
    // 服务端自己给了中文原因时**优先用它**。
    assert.equal(describeSentinelError('mode-rejected', '服务端自己那句话'), '服务端自己那句话');
});

test('t56 检测器：卡上显示当前模式 + 口径说明 + 切换按钮', () => {
    const fake = makeReact(['legacy', true, false, '']);
    const Card = createSentinelModeCard(fake.React);
    const tree = Card({ sessionId: 's-1' });
    const mode = findByRole(tree, 'sentinel-card-mode');
    assert.notEqual(mode, null);
    assert.equal(textOf(mode).includes('老判定'), true);
    const hint = findByRole(tree, 'sentinel-card-hint');
    assert.notEqual(hint, null);
    assert.notEqual(textOf(hint).trim(), '');
    const button = findByRole(tree, 'sentinel-card-switch');
    assert.notEqual(button, null);
    assert.equal(button.props['data-mode'], 'active', '当前是老判定 ⇒ 按钮切到新判定');
    assert.equal(textOf(button), '切到新判定');
});

test('t56 检测器：点按钮 → POST 那条路由；服务端拒绝 → 显示中文原因、模式不变', async () => {
    const fake = makeReact(['active', true, false, '']);
    const Card = createSentinelModeCard(fake.React);
    const tree = Card({ sessionId: 's-1' });
    const button = findByRole(tree, 'sentinel-card-switch');
    assert.equal(button.props['data-mode'], 'legacy');

    const seen = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
        seen.push({ url, init });
        return {
            ok: false,
            status: 403,
            json: async () => ({ ok: false, error: 'cross-origin' }),
        };
    };
    try {
        await button.props.onClick();
    } finally {
        globalThis.fetch = originalFetch;
    }
    assert.equal(seen.length, 1);
    assert.equal(seen[0].url, SENTINEL_MODE_ROUTE);
    assert.equal(seen[0].init.method, 'POST');
    assert.deepEqual(JSON.parse(seen[0].init.body), { mode: 'legacy', sessionId: 's-1' });
    // setter 调用序列：busy=true → error='' → busy=false → error=中文原因
    const states = fake.calls.map((one) => (typeof one === 'function' ? one() : one));
    assert.equal(states.includes(true), true, '切换中要先把 busy 置上');
    assert.equal(states.some((one) => typeof one === 'string' && one.includes('不是同一个页面')), true, '失败要显示中文原因');
});

/* ── ③ 正式偏差单 ─────────────────────────────────────────────── */

test('t56 偏差单：从账本里归约出原因 / 补偿证据 / 期限 / 状态（到期要看得见）', () => {
    const entries = [
        {
            kind: 'deviation',
            at: 1796700000000,
            deviation: {
                reason: '这条补证到上限了',
                compensation: '已用另一条等价证据代替',
                dueAt: 1796700000000 + 7 * 24 * 3600 * 1000,
                status: 'open',
                createdAt: 1796700000000,
            },
        },
        {
            kind: 'deviation',
            at: 1796700001000,
            deviation: { reason: '过了期的单', compensation: '', dueAt: 1796600000000, status: 'open', createdAt: 1796700001000 },
        },
        { kind: 'reject', reason: '不是偏差单', accept: { text: 'x', exitCode: 1 } },
    ];
    const rows = reduceDeviationRows(entries, { now: 1796700000000 + 3 * 24 * 3600 * 1000 });
    assert.equal(rows.length, 2);
    assert.equal(rows[0].reason, '这条补证到上限了');
    assert.equal(rows[0].compensation, '已用另一条等价证据代替');
    assert.equal(rows[0].status, 'open');
    assert.equal(rows[0].statusLabel, DEVIATION_STATUS_LABELS.open);
    assert.equal(rows[0].overdue, false);
    assert.equal(rows[1].overdue, true, '过了期的偏差单要标出来');
    // 不给 now 就不瞎判到期。
    assert.equal(reduceDeviationRows(entries)[1].overdue, false);
});

test('t56 偏差单：在「未完结事项」区可见，展开后能看到补偿证据与期限', () => {
    const fake = makeReact(['']);
    const List = createDeviationList(fake.React);
    const rows = reduceDeviationRows([
        {
            kind: 'deviation',
            at: 1796700000000,
            deviation: {
                reason: '这条补证到上限了',
                compensation: '已用另一条等价证据代替',
                dueAt: 1796700000000 + 7 * 24 * 3600 * 1000,
                status: 'open',
                createdAt: 1796700000000,
            },
        },
    ], { now: 1796700000000 });
    const tree = List({ deviations: rows });
    assert.notEqual(tree, null);
    assert.equal(tree.props['data-role'], 'panel-deviation-group');
    const reason = findByRole(tree, 'panel-deviation-reason');
    assert.notEqual(reason, null);
    assert.equal(textOf(reason), '这条补证到上限了');
    const toggle = findByRole(tree, 'panel-deviation-toggle');
    assert.notEqual(toggle, null);
    assert.equal(textOf(toggle), '展开');
    // 收起时看不到补偿证据与期限。
    assert.equal(findByRole(tree, 'panel-deviation-detail'), null);
    // 点一下「展开」⇒ 展开状态写进 state（组件自己的钩子）。
    toggle.props.onClick();
    assert.equal(fake.calls.length, 1);
});

test('t56 偏差单：没有偏差单时**不渲染**（空区块一条都不画）', () => {
    const fake = makeReact(['']);
    const List = createDeviationList(fake.React);
    assert.equal(List({ deviations: [] }), null);
    assert.equal(List({}), null);
});

/* ── t80：面板复审打回的三条（服务端口径优先 + 回落表对齐 + 兜底 unknown） ── */

test('t80 ①：账本记录里带了 diagnosis ⇒ 面板**优先用服务端的**分类/为什么/三个下一步', () => {
    const entry = {
        kind: 'reject',
        reason: '证据命令真的跑了并失败了',
        accept: { index: 0, checked: false, text: '测试全绿', evidence: 'node --test test/a.test.mjs', exitCode: 1 },
        // ★ 服务端写进账本的那份诊断（形状与服务端 classifyReject 的返回值一致）。
        diagnosis: {
            category: 'brittle-evidence',
            why: '服务端给的原因：路径写错了',
            confidence: 'high',
            canMark: null,
            countsAsRetryAttempt: true,
            nextSteps: [
                {
                    id: 'server-step-1',
                    action: '补证',
                    label: '服务端给的第一步',
                    tool: 'goal_milestone',
                    params: "action: 'accept'；evidence: [{kind:'file', path:'<文件路径>', expectContains:'<应含文字>'}]",
                    detail: '服务端给的第一步的说明',
                },
                {
                    id: 'server-step-2',
                    action: '改措辞',
                    label: '服务端给的第二步',
                    tool: 'goal_contract',
                    params: "action: 'amend'；acceptance 里改写这一条",
                    detail: '服务端给的第二步的说明',
                },
                {
                    id: 'server-step-3',
                    action: '偏差流程',
                    label: '服务端给的第三步',
                    tool: 'goal_contract',
                    params: "action: 'amend'；reason 写「补偿证据 + 到期复审时间」",
                    detail: '服务端给的第三步的说明',
                },
            ],
        },
    };
    const result = formatRejectDiagnosis(entry, '测试全绿');
    assert.equal(result.category, 'brittle-evidence', '分类用服务端的');
    assert.equal(result.badge, '证据太脆');
    assert.equal(result.why, '服务端给的原因：路径写错了', '为什么用服务端的');
    assert.equal(result.nextSteps.length, 3);
    assert.equal(result.nextSteps[0].id, 'server-step-1');
    assert.equal(result.nextSteps[0].label, '服务端给的第一步');
    assert.equal(result.nextSteps[0].tool, 'goal_milestone');
    assert.equal(result.nextSteps[0].params.includes('expectContains'), true);
    assert.equal(result.nextSteps[0].detail, '服务端给的第一步的说明');
    // 服务端说 canMark=null ⇒ 面板也不给「可以勾」。
    assert.equal(result.canMark, null);
});

test('t80 ①：服务端说 canMark=false ⇒ 面板照着「不许放行」，且下一步里没有「勾」字', () => {
    const entry = {
        kind: 'reject',
        reason: '证据命令真的跑了并失败了',
        accept: { index: 0, checked: false, text: '测试全绿', evidence: 'node --test test/a.test.mjs', exitCode: 1 },
        diagnosis: {
            category: 'real-failure',
            why: '服务端说：这次拒绝算模型的',
            canMark: false,
            nextSteps: [
                { id: 'a', action: '补证', label: '把活做完再跑一次', tool: 'goal_milestone', params: 'p', detail: 'd' },
                { id: 'b', action: '改措辞', label: '标准写错了才改', tool: 'goal_contract', params: 'p', detail: 'd' },
                { id: 'c', action: '弃', label: '经用户点头后去掉', tool: 'goal_contract', params: 'p', detail: 'd' },
            ],
        },
    };
    const result = formatRejectDiagnosis(entry, '测试全绿');
    assert.equal(result.category, 'real-failure');
    assert.equal(result.canMark, false);
    assert.equal(JSON.stringify(result.nextSteps).includes('勾'), false);
});

test('t80 ①：服务端**没给** diagnosis ⇒ 回落本地表；本地表那三条照样带工具与参数提示', () => {
    // ★ 这条记录里**没有** diagnosis 字段 ⇒ 面板必须回落本地表（不是空、也不是 undefined）。
    const entry = {
        kind: 'reject',
        reason: '证据没通过（退出码 1）：node --test test/a.test.mjs',
        accept: { index: 0, checked: false, text: '测试全绿', evidence: 'node --test test/a.test.mjs', exitCode: 1 },
    };
    assert.equal(entry.diagnosis, undefined, '样本里确实没有 diagnosis');
    const result = formatRejectDiagnosis(entry, '测试全绿');
    assert.equal(result.category, 'real-failure');
    assert.equal(result.nextSteps.length, 3);
    // 回落的就是本地表那一行（与服务端逐条相等）。
    assert.deepEqual(
        result.nextSteps.map((one) => one.id),
        REJECT_NEXT_STEPS_BY_CATEGORY['real-failure'].map((one) => one.id),
        '没有服务端 diagnosis 时要回落本地表那一行',
    );
    // ★ 渲染出来的那三条**带工具名与参数提示**（面板上照着就能调工具）。
    const fake = makeReact();
    const diagnoses = reduceRejectDiagnoses([entry], null);
    const tree = createRejectDiagnosisSection(fake.React, { diagnoses });
    const steps = findAllByRole(tree, 'panel-diagnosis-step');
    assert.equal(steps.length, 3);
    for (const step of steps) {
        const text = textOf(step);
        // ★★ t43：工具名口径已迁到 v5 的 4 工具（goal / milestone / note / ask）+ ops_bash；
        //   老名（goal_item / goal_contract）在 t15 之后**已下线**，断言要认新名。
        assert.equal(/ops_bash|\bgoal_lifecycle\b|\bgoal_milestone\b|\bgoal_note\b|\bgoal_ask\b/.test(text), true, '每条下一步都要带工具名：' + text);
        assert.equal(text.includes('action:'), true, '每条下一步都要带参数提示：' + text);
    }
});

test('t80 ②：回落表与服务端 NEXT_STEPS **逐条对齐**（id/action/label/tool/params/detail 一字不差）', () => {
    // ★ 构造一条能落进每个类别的记录，取服务端 classifyReject 给的三个下一步。
    const cases = {
        env: { reason: '找不到命令', accept: { exitCode: 127, text: 'a' } },
        'brittle-evidence': { reason: '引号未闭合', accept: { exitCode: 1, text: 'a' } },
        'evidence-mismatch': { reason: '二审说证据不够', accept: { exitCode: 0, text: 'a' } },
        compound: { reason: '二审说证据不够', accept: { exitCode: 0, text: 'a 并且 b' } },
        'implementation-detail': { reason: '二审说证据不够', accept: { exitCode: 0, text: 'flag 是 false' } },
        unprovable: { reason: '二审说证据不够', accept: { exitCode: 0, text: '体验更好' } },
        'real-failure': { reason: '证据命令真的跑了并失败了', accept: { exitCode: 1, text: 'a' } },
        'reviewer-down': { reason: '复核超时', accept: { exitCode: 0, text: 'a' } },
        'repeat-evidence': { reason: '这条证据跟上次原样重交', accept: { exitCode: 1, text: 'a' } },
        'acceptance-replaced': { reason: '验收这条被整段替换了', accept: { exitCode: 0, text: 'a' } },
        unknown: { reason: '说不清的文案', accept: { exitCode: -1, text: 'a', evidence: '' } },
    };
    for (const [category, sample] of Object.entries(cases)) {
        const server = classifyReject({
            kind: 'reject',
            reason: sample.reason,
            accept: { index: 0, checked: false, ...sample.accept },
        });
        assert.equal(server.category, category, '样本要真落进 ' + category);
        const mine = REJECT_NEXT_STEPS_BY_CATEGORY[category];
        assert.ok(Array.isArray(mine), category + ' 的回落表要存在');
        assert.equal(mine.length, 3, category + ' 必须三条');
        assert.deepEqual(
            mine.map((one) => ({
                id: one.id,
                action: one.action,
                label: one.label,
                tool: one.tool,
                params: one.params,
                detail: one.detail,
            })),
            server.nextSteps.map((one) => ({
                id: one.id,
                action: one.action,
                label: one.label,
                tool: one.tool,
                params: one.params,
                detail: one.detail,
            })),
            category + ' 的回落表必须与服务端一字不差',
        );
    }
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t191（R1）：**回落表与服务端 NEXT_STEPS 都必须与「规则常量」一致** ——
//   守卫从「**两份一字不差**」升级成「**与规则常量一致**」。
//   ★ 为什么必须升级（第八轮审查 R1）：原来那道守卫只比「两份副本」⇒
//     **两份一起过期时它照样绿**（规则改了、两份都还讲旧规则 ⇒ 没人拦）—— 正是这个坑。
//   ★ 现在拿服务端那条**唯一规则**（src/accept-precheck.js 的 EVIDENCE_REQUIRED_RULE）去核：
//     ① 服务端 NEXT_STEPS 里讲到「要不要交 evidence」的那一步 ⇒ 逐字带规则常量；
//     ② 面板回落表（客户端那份副本）⇒ 同上；
//     ③ **旧措辞**（手抄那份、已被判错的）一处都不许再出现。
// ═══════════════════════════════════════════════════════════════════════════

test('t80 ②：五个点名的类别，第三步与复合/实现细节/不可证的顺序都对齐服务端', () => {
    // 服务端那边：real-failure 第三步 = 弃；env / evidence-mismatch / reviewer-down / repeat-evidence = 偏差流程。
    const serverSteps = (reason, accept) => classifyReject({
        kind: 'reject',
        reason,
        accept: { index: 0, checked: false, ...accept },
    }).nextSteps;
    const third = (category, reason, accept) => REJECT_NEXT_STEPS_BY_CATEGORY[category][2];
    assert.equal(third('real-failure', '证据命令真的跑了并失败了', { exitCode: 1, text: 'a' }).action,
        serverSteps('证据命令真的跑了并失败了', { exitCode: 1, text: 'a' })[2].action);
    for (const [category, reason, accept] of [
        ['env', '找不到命令', { exitCode: 127, text: 'a' }],
        ['evidence-mismatch', '二审说证据不够', { exitCode: 0, text: 'a' }],
        ['reviewer-down', '复核超时', { exitCode: 0, text: 'a' }],
        ['repeat-evidence', '这条证据跟上次原样重交', { exitCode: 1, text: 'a' }],
    ]) {
        assert.equal(third(category, reason, accept).action, serverSteps(reason, accept)[2].action, category + ' 第三步要对齐');
    }
    // 复合 / 实现细节 / 不可证：顺序与服务端一致（补证 → 改措辞 → 第三步）。
    for (const [category, reason, accept] of [
        ['compound', '二审说证据不够', { exitCode: 0, text: 'a 并且 b' }],
        ['implementation-detail', '二审说证据不够', { exitCode: 0, text: 'flag 是 false' }],
        ['unprovable', '二审说证据不够', { exitCode: 0, text: '体验更好' }],
    ]) {
        const mine = REJECT_NEXT_STEPS_BY_CATEGORY[category].map((one) => one.action);
        const server = serverSteps(reason, accept).map((one) => one.action);
        assert.deepEqual(mine, server, category + ' 的顺序要对齐');
    }
});

test('t80 兜底：读不出可判定的信号 ⇒ 落 unknown（徽标「读不出来」），**绝不当成真失败**', () => {
    const result = formatRejectDiagnosis({
        kind: 'reject',
        reason: '说不清的文案',
        accept: { index: 0, checked: false, text: 'a', evidence: '', exitCode: -1 },
    }, 'a');
    assert.equal(result.category, 'unknown');
    assert.equal(result.badge, '读不出来');
    assert.equal(result.canMark, null);
    assert.equal(result.nextSteps.length, 3);
    // 退出码 > 0（命令真的跑了并失败）仍然落真失败（与服务端同一口径）。
    const really = formatRejectDiagnosis({
        kind: 'reject',
        reason: '证据命令真的跑了并失败了',
        accept: { index: 0, checked: false, text: 'a', evidence: 'node --test test/a.test.mjs', exitCode: 1 },
    }, 'a');
    assert.equal(really.category, 'real-failure');
    assert.equal(really.canMark, false);
});

test('★★★ t191 R1：服务端 NEXT_STEPS 与面板回落表都**与规则常量一致**（旧措辞零残留）', async () => {
    // ① 服务端：那条「补证」的下一步参数提示必须逐字带规则常量。
    const server = classifyReject({
        kind: 'reject',
        reason: '引号未闭合',
        accept: { index: 0, checked: false, exitCode: 1, text: 'a' },
    });
    assert.equal(server.category, 'brittle-evidence', '样本要真落进 brittle-evidence');
    const fileEvidence = (server.nextSteps ?? []).find((one) => one?.id === 'file-evidence');
    assert.ok(fileEvidence, '★ 服务端要给出「补证」那一条');
    assert.ok(String(fileEvidence.params ?? '').includes(EVIDENCE_REQUIRED_RULE),
        '★ 服务端那一步必须逐字带**规则常量**（不许再手抄一份）');
    assert.equal(ruleAgreesWithConstant(fileEvidence.params), true,
        '★ 服务端那一步必须与规则常量一致');

    // ② 面板回落表（浏览器产物那份）同样必须一致。
    //   ★★★ 最硬的一道：**产物里的规则文字与服务端那一份逐字相等**。
    //     浏览器产物是单文件普通脚本 ⇒ import 必须消掉 ⇒ 构建段把
    //     `import { EVIDENCE_REQUIRED_RULE } from './accept-precheck.js'`
    //     **内联成服务端那一份的值**（仓里**没有第二份手抄**）⇒
    //     「两份不许一起过期」从此在结构上就不可能。
    const artifact = await readFile(new URL('../dist/client.js', import.meta.url), 'utf8');
    assert.ok(artifact.includes(EVIDENCE_REQUIRED_RULE),
        '★★ 浏览器产物里的规则文字必须与服务端那一份**逐字相等**（构建时内联，仓里没有第二份手抄）');
    const clientSource = await readFile(new URL('../src/client.js', import.meta.url), 'utf8');
    assert.match(clientSource, /import \{ EVIDENCE_REQUIRED_RULE \} from '\.\/accept-precheck\.js';/u,
        '★ src/client.js 必须**从服务端那一份 import**（不许再手抄第二份）');
    const mine = REJECT_NEXT_STEPS_BY_CATEGORY['brittle-evidence'] ?? [];
    const mineFileEvidence = mine.find((one) => one?.id === 'file-evidence');
    assert.ok(mineFileEvidence, '★ 面板回落表也要有「补证」那一条');
    assert.ok(String(mineFileEvidence.params ?? '').includes(EVIDENCE_REQUIRED_RULE),
        '★ 面板那份也必须逐字带**规则常量**（规则一改、它没跟着改就当场红）');

    // ③ **旧措辞**（讲的是已被判错的旧规则）一处都不许再出现 —— 两边都不许。
    for (const [where, steps] of [
        ['服务端', server.nextSteps ?? []],
        ['面板回落表', mine],
    ]) {
        for (const one of steps) {
            assert.doesNotMatch(String(one?.params ?? ''), /声明了判据/u,
                `★ ${where} 那一条还写着旧规则「声明了判据…」（已被判错：judge=model + rubric≠claim 的条目照它做必被拒）`);
        }
    }

    // ★★★ 反证：**规则一改、副本没跟着改 ⇒ 必须红**（这正是「两份一起过期」那个坑）。
    //   模拟「**两份副本同时**改成旧措辞」：服务端那一份与面板那一份都被换成过期文案 ——
    //   此时「两份一字不差」那道守卫**照样绿**（它们确实一样），
    //   但「**与规则常量一致**」这道守卫必须**报出违规**。
    const STALE_WORDING = '（这条验收条目声明了判据就不用再交证据）';
    const staleServer = (server.nextSteps ?? []).map((one) => ({
        ...one,
        params: String(one?.params ?? '').includes('要不要交 evidence')
            ? `action: 'accept'${STALE_WORDING}`
            : one?.params,
    }));
    const staleTable = Object.fromEntries(Object.entries(REJECT_NEXT_STEPS_BY_CATEGORY).map(
        ([category, steps]) => [category, (steps ?? []).map((one) => ({
            ...one,
            params: String(one?.params ?? '').includes('要不要交 evidence')
                ? `action: 'accept'${STALE_WORDING}`
                : one?.params,
        }))],
    ));
    // ① 先确认前提：**两份同时改成旧措辞 ⇒ 「两份一字不差」那道守卫照样绿**（它挡不住）。
    const sameStale = JSON.stringify(staleServer.map((one) => one.params))
        === JSON.stringify((staleTable['brittle-evidence'] ?? []).map((one) => one.params));
    assert.equal(sameStale, true, '★ 前提：两份同时过期时，「一字不差」照样成立（所以那道守卫挡不住）');
    // ② 再确认：**「与规则常量一致」那道守卫必须报出违规**。
    const staleViolations = ruleViolationsInTable(staleTable);
    // ★ 把「报红读数」印出来（证明这条反证真的跑到了违规那一步，不是空过）。
    console.log(`  ✔ 反证读数：两份副本同时改成旧措辞 ⇒ 违规条目 ${JSON.stringify(staleViolations)}`);
    assert.ok(staleViolations.length > 0,
        '★ 两份同时改成旧措辞 ⇒ 这道守卫必须报出违规（这才是「与规则常量一致」的价值）');
    assert.ok(staleServer.some((one) => !ruleAgreesWithConstant(one.params)),
        '★ 服务端那一份同样必须被判违规');
    //   对照：现行表**零违规**。
    assert.deepEqual(ruleViolationsInTable(REJECT_NEXT_STEPS_BY_CATEGORY), [],
        '★ 现行回落表必须零违规');
    //   再对照：逐字带现行常量 ⇒ 合格。
    assert.equal(ruleAgreesWithConstant('要不要交 evidence 看这条规则：' + EVIDENCE_REQUIRED_RULE), true,
        '★ 逐字带现行规则常量 ⇒ 合格');
    //   再对照：老手抄措辞 ⇒ 不合格。
    assert.equal(ruleAgreesWithConstant('（这条验收条目声明了判据就不用再交证据）'), false,
        '★ 老手抄措辞 ⇒ 不合格');
});
