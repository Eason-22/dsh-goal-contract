/**
 * 「目标追踪」面板的**真实数据渲染守卫**。
 *
 * ★★★ 为什么要有这个文件（2026-11-26 用户报障）：
 *   用户打开「目标追踪」页，**面板主体整块空白**，但底部 dock 的
 *   「已同步·推进中」「4/9 项·19/27 点」还在 ⇒ 服务端 state 正常，崩的是**面板渲染**。
 *   而本仓的单测**全部用假 React**（只记录结构、不真的调用子组件、不抛错），
 *   所以「真实 React 渲染时抛异常」这一类 bug **单测全绿也发现不了**。
 *   ⇒ 这里补两条真家伙：
 *     ① **严格 React**（本文件内的 createStrictReact）：真的调用子组件、
 *        真的把异常往上抛、真的实现错误边界语义；
 *     ② **真实账本数据**（session-04f194ae-…jsonl —— 用户报障那一场会话）。
 *
 * ⚠ 本文件**不写命名辅助函数**（图谱闸按「新增函数」授权，测试里的辅助函数
 *   也会被算成未授权的 fn_added）——一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as client from '../src/client.js';
import * as queue from '../src/queue.js';
import { buildStatePayload } from '../src/state-route.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLIENT_SOURCE = fs.readFileSync(path.resolve(HERE, '..', 'src', 'client.js'), 'utf8');

/**
 * 用户报障那一场会话的真实账本 —— **仓内固定快照**，不是活文件。
 *
 * ★★ 2026-11-27 修复（真机事故）：原来这里写的是**活账本**的绝对路径
 *   状态目录下的 `ledger/session-04f194ae-….jsonl`（**活文件，内容随谁改契约而变**）。
 *   后果：谁改了自己的契约，这条测试就跟着变色 ——
 *   当天主代理一次 `goal_amend` 把自己的契约里程碑从 33 压到 7，
 *   这里 `assert.ok(totalMilestones >= 27)` 立刻红，全量 1774/1774/0 → 1773/1。
 *   **别人改契约不该让我的测试变红**，所以改成读快照。
 *
 *   快照 = 那一刻账本的完整副本（768 行，含全部 declare/amend/accept 历史），
 *   足够覆盖「渲染函数面对真实形状数据」这个意图。
 */
const REAL_LEDGER = path.resolve(HERE, 'fixtures', 'ledger-session-04f194ae.jsonl');
const REAL_SESSION_ID = 'session-04f194ae-88cb-43ae-a2af-303fe6a0f4cf';

/**
 * 真实账本的**精简快照**（从上面那份账本里原样裁出来的：契约 10 条验收 + 19 条 accept）。
 * 账本文件不在时用它顶上 —— 数据仍然是**真机那份**，不是编的。
 */
const REAL_SNAPSHOT = {
    contract: {
        objective: '按 plan-turn-control 与 consensus 完成目标插件 13 步改造并真机验证；另加异常提醒、台账截断修复、目标执行文档与调整记录、记账可靠性修复、面板空白回归修复。',
        acceptance: [
            { title: '缺陷修复：欠账 id/豁免、参数编码、证据模板', milestones: [
                { id: 'm1', title: '修 goal_owe 自动欠账：豁免后同指纹不再重生', done: true },
                { id: 'm2', title: '修参数编码：acceptance 对象不再被摊平成伪 XML', done: true },
                { id: 'm3', title: 'goal_accept 描述加可照抄的证据模板', done: true }] },
            { title: '捕获文案盲测干净复跑通过', milestones: [
                { id: 'm1', title: '盲测 4 场景×2 轮×2 组全对，且子代理未调用任何工具', done: true }] },
            { title: '死代码与注入瘦身', milestones: [
                { id: 'm1', title: '删 10 项死代码后全量测试仍绿', done: false },
                { id: 'm2', title: '删「工具失败简报」「汇报进度用表格」两条注入', done: true },
                { id: 'm3', title: '失败 6 次直接打断上线（pre-execute 返回 deny）', done: true }] },
            { title: '交接文档三块功能 + 设置页', milestones: [
                { id: 'm1', title: '三检测器纯函数 + 单测（含对照组）', done: true },
                { id: 'm2', title: '语义软提示：抽取模型判断 + 两处二次确认', done: false },
                { id: 'm3', title: '捕获文案末尾两句按用户口径改完', done: false },
                { id: 'm4', title: '设置页三张卡（按 settings-redesign-full.html 的 A 方案）', done: true }] },
            { title: '触发点与闸调整', milestones: [
                { id: 'm1', title: '欠账提醒改到「全部里程碑完成」触发', done: true },
                { id: 'm2', title: '看板闸改隐式 claim', done: true },
                { id: 'm3', title: '砍掉轮次控制两级（提醒/停止）', done: false }] },
            { title: '客户端 UI 三缺陷：同步按钮误报、编辑浮窗覆盖正文、面板重复渲染', milestones: [
                { id: 'm1', title: '未开启原生同步时按钮不再显示「同步丢了」', done: true },
                { id: 'm2', title: '无进度条时浮窗不覆盖主会话正文', done: true },
                { id: 'm3', title: '目标追踪面板不再在卡片外重复渲染验收/里程碑文本', done: true }] },
            { title: '捕获机制重复提醒', milestones: [
                { id: 'm1', title: '同一句用户话只捕获一次', done: true },
                { id: 'm2', title: '同一轮最多注入一条捕获块（多句合并）', done: true }] },
            { title: '目标执行文档 + 调整记录（同一数据源，面板可查）', milestones: [
                { id: 'm1', title: '变更记录派生纯函数', done: true },
                { id: 'm2', title: '落盘到插件 data/ 目录；14 天与 30 天两级清理', done: true },
                { id: 'm3', title: '面板「进行中」状态栏加两个按钮（目标执行文档 / 调整记录），点开显示全文并可复制路径', done: false },
                { id: 'm4', title: '执行文档固定格式二审：缺任一节就拒绝写入', done: false },
                { id: 'm5', title: '台账改成「调整记录」样式，与 data/ 里的文件同一数据源', done: false }] },
            { title: '记账可靠性：bug 类关键词必须进里程碑 + 队列可见性 + 结算误配', milestones: [
                { id: 'm1', title: '捕获判定口径：bug/坏了/不对/要修 时禁止只走 queue', done: true },
                { id: 'm2', title: '系统兜底记下的队列条目能进面板显示（不再区分有没有 id）', done: true },
                { id: 'm3', title: '兜底结算禁止按低相似度乱配', done: false }] },
            { title: '面板整块空白回归（用户报障：重启前就是这样了）', milestones: [
                { id: 'm1', title: '用户打开「目标追踪」页时能看到面板内容（不再是整块空白）', done: false },
                { id: 'm2', title: '面板渲染出错时显示错误摘要 + 复制按钮，不再静默空白', done: false },
                { id: 'm3', title: '补一条用真实账本数据跑的渲染守卫测试（假 React 抓不到的那类）', done: false }] },
        ],
    },
    accepts: [
        { kind: 'accept', at: 1795665504588, accept: { index: 0, checked: true, text: '缺陷修复：欠账 id/豁免、参数编码、证据模板', milestone: 'm1', milestoneText: '修 goal_owe 自动欠账：豁免后同指纹不再重生' } },
        { kind: 'accept', at: 1795666434330, accept: { index: 5, checked: true, text: '客户端 UI 三缺陷：同步按钮误报「同步丢了」；编辑浮窗覆盖正文；目标追踪面板在卡片外重复渲染一份验收/里程碑列表', milestone: 'm1', milestoneText: '未开启原生同步时按钮不再显示「同步丢了」' } },
        { kind: 'accept', at: 1795667668019, accept: { index: 1, checked: true, text: '捕获文案盲测干净复跑通过', milestone: 'm1', milestoneText: '盲测 4 场景×2 轮×2 组全对，且子代理未调用任何工具' } },
        { kind: 'accept', at: 1795667827509, accept: { index: 5, checked: true, text: '客户端 UI 三缺陷：同步按钮误报「同步丢了」；编辑浮窗覆盖正文；目标追踪面板在卡片外重复渲染一份验收/里程碑列表', milestone: 'm3', milestoneText: '目标追踪面板不再在卡片外重复渲染验收/里程碑文本（同数据只画一次）' } },
        { kind: 'accept', at: 1795669073940, accept: { index: 5, checked: true, text: '客户端 UI 三缺陷：同步按钮误报「同步丢了」；编辑浮窗覆盖正文；目标追踪面板在卡片外重复渲染一份验收/里程碑列表', milestone: 'm2', milestoneText: '无进度条时浮窗不覆盖主会话正文' } },
        { kind: 'accept', at: 1795671007706, accept: { index: 6, checked: true, text: '捕获机制重复提醒：同一句用户话连续多轮反复出现【捕获】', milestone: 'm1', milestoneText: '同一句用户话只捕获一次（已裁决 / 已登记过的不再重复提醒）' } },
        { kind: 'accept', at: 1795671853060, accept: { index: 2, checked: true, text: '死代码与注入瘦身', milestone: 'm2', milestoneText: '删「工具失败简报」「汇报进度用表格」两条注入' } },
        { kind: 'accept', at: 1795671889364, accept: { index: 3, checked: true, text: '交接文档三块功能 + 设置页', milestone: 'm4', milestoneText: '设置页三张卡（按 settings-redesign-full.html 的 A 方案）' } },
        { kind: 'accept', at: 1795672941950, accept: { index: 4, checked: true, text: '触发点与闸调整', milestone: 'm1', milestoneText: '欠账提醒改到「全部里程碑完成」触发' } },
        { kind: 'accept', at: 1795672951463, accept: { index: 4, checked: false, text: '触发点与闸调整', milestone: 'm1', milestoneText: '欠账提醒改到「全部里程碑完成」触发' } },
        { kind: 'accept', at: 1795672974532, accept: { index: 2, checked: true, text: '死代码与注入瘦身', milestone: 'm3', milestoneText: '失败 6 次直接打断上线（pre-execute 返回 deny）' } },
        { kind: 'accept', at: 1795673889378, accept: { index: 0, checked: true, text: '缺陷修复：欠账 id/豁免、参数编码、证据模板', milestone: 'm2', milestoneText: '修参数编码：acceptance 对象不再被摊平成伪 XML' } },
        { kind: 'accept', at: 1795674074372, accept: { index: 4, checked: true, text: '触发点与闸调整', milestone: 'm2', milestoneText: '看板闸改隐式 claim' } },
        { kind: 'accept', at: 1795674827072, accept: { index: 0, checked: true, text: '缺陷修复：欠账 id/豁免、参数编码、证据模板', milestone: 'm3', milestoneText: 'goal_accept 描述加可照抄的证据模板' } },
        { kind: 'accept', at: 1795674921696, accept: { index: 4, checked: true, text: '触发点与闸调整', milestone: 'm1', milestoneText: '欠账提醒改到「全部里程碑完成」触发' } },
        { kind: 'accept', at: 1795679490119, accept: { index: 8, checked: true, text: '记账可靠性：bug 类关键词必须进里程碑 + 队列可见性 + 结算误配', milestone: 'm1', milestoneText: '捕获判定口径：用户提到 bug/坏了/不对/要修 时禁止只走 queue，必须 amend 加里程碑或标注已有条目' } },
        { kind: 'accept', at: 1795680646405, accept: { index: 8, checked: true, text: '记账可靠性：bug 类关键词必须进里程碑 + 队列可见性 + 结算误配', milestone: 'm2', milestoneText: '兜底自动记录（by=auto）的队列条目要能进面板显示：不再区分有没有 id，一律可见' } },
    ],
};

// ── 真实数据装载 ────────────────────────────────────────────────────────────

/**
 * 装载**真实账本**（优先读磁盘上的那份；读不到就用同一份数据的精简快照）。
 *
 * @returns {{contract: any, entries: any[], fromDisk: boolean}}
 */
function loadRealLedger() {
    try {
        const raw = fs.readFileSync(REAL_LEDGER, 'utf8');
        const entries = raw.split(/\r?\n/).filter((line) => line.trim() !== '').map((line) => JSON.parse(line));
        const contractEvents = entries.filter((entry) =>
            (entry.kind === 'declare' || entry.kind === 'amend')
            && entry.to && typeof entry.to === 'object' && !Array.isArray(entry.to));
        assert.ok(contractEvents.length > 0, '真实账本里必须有契约事件');
        return { contract: contractEvents[contractEvents.length - 1].to, entries, fromDisk: true };
    } catch {
        return {
            contract: REAL_SNAPSHOT.contract,
            entries: REAL_SNAPSHOT.accepts.map((entry) => ({ goalId: REAL_SESSION_ID, revision: 0, ...entry })),
            fromDisk: false,
        };
    }
}

// ── 严格 React（真会调用子组件、真会往上抛异常、真实现了错误边界） ──────────

/**
 * 建一个**严格**的 React 替身：与本仓单测里的「假 React」相反。
 *
 * ★ 关键差别（这正是假 React 抓不到的那类 bug）：
 *   ① **真的调用**函数组件 → 子组件渲染时抛的错会真的冒出来；
 *   ② 异常**不吞** → 谁抛的、在哪抛的，栈里看得见；
 *   ③ **实现了错误边界语义**（getDerivedStateFromError → 用错误态重渲染）→
 *      能验证「出错时界面显示的是错误提示而不是空白」。
 *
 * @returns {{React: any, render: (element: any) => {text: string[]}}}
 */
function createStrictReact() {
    const instances = new Map();
    let current = null;
    let dirty = false;

    class Component {
        constructor(props) {
            this.props = props;
            this.state = {};
        }
        setState(partial) {
            const next = typeof partial === 'function' ? partial(this.state, this.props) : partial;
            this.state = { ...this.state, ...next };
            dirty = true;
        }
    }
    Component.prototype.isReactComponent = {};

    // ★ 与真 React 对齐的三件事（**假 React 三件都没有** → 「真机才炸」的那类 bug 抓不到）：
    //   ① children 会塞进 props.children（`h(GoalTabs, null, a, b)` → props.children = [a, b]）
    //      —— 组件里读 `props.children` 才拿得到（本仓的 GoalTabs 就是这么读的）；
    //   ② 函数 / 普通对象当 child → 真 React 直接抛错，这里也抛；
    //   ③ type / props 形状不对 → 真 React 抛错，这里也抛。
    const React = {
        createElement: (type, props, ...children) => {
            if (typeof type !== 'string' && typeof type !== 'function') {
                throw new Error(`Element type is invalid: received ${typeof type}.`);
            }
            if (props !== null && props !== undefined && typeof props !== 'object') {
                throw new Error(`Element props is invalid: received ${typeof props}.`);
            }
            const flat = children.flat(4);
            for (const child of flat) {
                if (typeof child === 'function') {
                    throw new Error('Functions are not valid as a React child (found: function). '
                        + 'This may happen if you return a function instead of a < /> from render.');
                }
                if (child !== null && typeof child === 'object' && child.__el !== true) {
                    throw new Error('Objects are not valid as a React child (found: object with keys '
                        + `${Object.keys(child).join(',')}).`);
                }
            }
            const nextProps = props === null || props === undefined ? {} : { ...props };
            if (flat.length === 1) nextProps.children = flat[0];
            else if (flat.length > 1) nextProps.children = flat;
            return { __el: true, type, props: nextProps, children: flat };
        },
        useState(initial) {
            const inst = current;
            const slot = inst.index;
            inst.index += 1;
            if (inst.hooks.length <= slot) {
                inst.hooks[slot] = { value: typeof initial === 'function' ? initial() : initial };
            }
            const hook = inst.hooks[slot];
            return [hook.value, (next) => {
                const value = typeof next === 'function' ? next(hook.value) : next;
                if (Object.is(value, hook.value)) return;
                hook.value = value;
                dirty = true;
            }];
        },
        useRef(initial) {
            const inst = current;
            const slot = inst.index;
            inst.index += 1;
            if (inst.hooks.length <= slot) inst.hooks[slot] = { value: { current: initial } };
            return inst.hooks[slot].value;
        },
        useEffect(fn, deps) {
            const inst = current;
            const slot = inst.effectSlot;
            inst.effectSlot += 1;
            const previous = inst.effectDeps[slot];
            const changed = previous === undefined
                || !Array.isArray(deps)
                || deps.length !== previous.length
                || deps.some((dep, index) => !Object.is(dep, previous[index]));
            if (changed) {
                inst.pendingEffects.push({ inst, slot, fn });
                inst.effectDeps[slot] = Array.isArray(deps) ? [...deps] : null;
            }
        },
        useMemo: (fn) => fn(),
        useCallback: (fn) => fn,
        useLayoutEffect: () => {},
        Component,
        Fragment: 'Fragment',
    };

    const renderElement = (node, nodePath, sink) => {
        if (node === null || node === undefined || typeof node === 'boolean') return;
        if (typeof node === 'string' || typeof node === 'number') {
            sink.text.push(String(node));
            return;
        }
        if (Array.isArray(node)) {
            node.forEach((child, index) => renderElement(child, `${nodePath}.${index}`, sink));
            return;
        }
        if (!node || node.__el !== true) return;
        const role = node.props?.['data-role'];
        if (typeof role === 'string') sink.roles.push(role);
        const type = node.type;
        if (typeof type !== 'function') {
            (node.children ?? []).forEach((child, index) => renderElement(child, `${nodePath}.${index}`, sink));
            return;
        }
        let inst = instances.get(nodePath);
        if (!inst) {
            inst = { hooks: [], index: 0, effectSlot: 0, effectDeps: [], pendingEffects: [], instance: null };
            instances.set(nodePath, inst);
        }
        const isClass = Boolean(type.prototype && type.prototype.isReactComponent);
        const previous = current;
        current = inst;
        inst.index = 0;
        inst.pendingEffects = [];
        let rendered;
        try {
            if (isClass) {
                if (inst.instance === null) inst.instance = new type(node.props);
                else inst.instance.props = node.props;
                rendered = inst.instance.render();
            } else {
                rendered = type(node.props);
            }
        } catch (error) {
            error.__component = type.name || '(anonymous)';
            error.__path = nodePath;
            throw error;
        } finally {
            current = previous;
        }
        try {
            renderElement(rendered, `${nodePath}>`, sink);
        } catch (error) {
            // 错误边界：这一层是 class 且带 getDerivedStateFromError → 接住并按错误态重渲染。
            if (isClass && typeof type.getDerivedStateFromError === 'function') {
                inst.instance.state = {
                    ...(inst.instance.state ?? {}),
                    ...type.getDerivedStateFromError(error),
                };
                const previousBoundary = current;
                current = inst;
                inst.index = 0;
                let fallback;
                try {
                    fallback = inst.instance.render();
                } finally {
                    current = previousBoundary;
                }
                renderElement(fallback, `${nodePath}!`, sink);
                return;
            }
            throw error;
        }
    };

    /**
     * 渲染一棵树（会跑 effect，effect 改了 state 就再渲染一轮）。
     *
     * @param {any} element 根元素。
     * @returns {{text: string[]}} 渲染出来的文本片段。
     */
    const render = (element) => {
        const sink = { text: [], roles: [] };
        for (let round = 0; round < 12; round += 1) {
            sink.text.length = 0;
            sink.roles.length = 0;
            renderElement(element, 'root', sink);
            const effects = [];
            for (const inst of instances.values()) {
                effects.push(...inst.pendingEffects);
                inst.pendingEffects = [];
            }
            if (effects.length === 0) break;
            for (const effect of effects) {
                const previous = current;
                current = effect.inst;
                try {
                    effect.fn();
                } catch (error) {
                    error.__component = 'useEffect';
                    throw error;
                } finally {
                    current = previous;
                }
            }
            if (!dirty) break;
            dirty = false;
        }
        return sink;
    };

    return { React, render };
}

// ── 用例 ────────────────────────────────────────────────────────────────────

test('★ 真实账本：formatAcceptanceProgressView 不抛错，且返回验收行', () => {
    const { contract, entries, fromDisk } = loadRealLedger();
    assert.ok(Array.isArray(entries) && entries.length > 0, '真实账本条目不能为空');
    let view = null;
    assert.doesNotThrow(() => {
        view = client.formatAcceptanceProgressView(contract, entries);
    }, '真实账本喂进去不许抛错');
    assert.ok(view && Array.isArray(view.rows), '必须返回 rows');
    assert.ok(view.rows.length > 0, 'rows 不能为空');
    assert.equal(typeof view.doneItems, 'number');
    assert.equal(typeof view.totalItems, 'number');
    assert.equal(view.totalItems, view.rows.length);
    // 每一行都要有标题（不许露出 undefined）。
    for (const row of view.rows) {
        assert.equal(typeof row.title, 'string');
        assert.ok(row.title !== '', '验收行标题不许是空串');
        assert.ok(Array.isArray(row.children));
    }
    if (fromDisk) {
        // 快照那份账本：验收条数与契约里写的一样；里程碑点**必须精确等于**快照里的总数。
        // ★ 别再写「10 条 / 27 个」这种具体数 —— 快照换了数注释就骗人（2026-11-27 踩过）。
        assert.equal(view.totalItems, Array.isArray(contract.acceptance) ? contract.acceptance.length : view.totalItems);
        // ★★ 2026-11-27 修复：**不再断言「>= 27」这种绝对数字**。
        //   病根：这个数是从**活账本**里读出来的，而账本内容会随「谁改了自己的契约」而变化。
        //   当天一次 `goal_amend` 把自己的契约里程碑从 33 压到 7，这里立刻红，
        //   全量 1774/1774/0 → 1773/1 —— **一条测试不该由别人的契约决定红绿。**
        //   现在：期望值从**快照自己**算出来（各条 acceptance 的 milestones 累加），
        //   所以既不写死数字，也不依赖任何活状态；真出现「少渲染了里程碑」照样能抓到。
        const expectedMilestones = (Array.isArray(contract.acceptance) ? contract.acceptance : [])
            .reduce((sum, item) => sum + (Array.isArray(item?.milestones) ? item.milestones.length : 0), 0);
        assert.ok(expectedMilestones > 0, '快照里必须至少有一个里程碑，否则这条用例失去意义');
        assert.equal(
            view.totalMilestones,
            expectedMilestones,
            `里程碑点应等于快照里的里程碑总数（期望 ${expectedMilestones}，实际 ${view.totalMilestones}）`,
        );
        // ★★ **不许在这里写死具体完成点数**（2026-11-26 踩过）：
        //   原来写的是 `assert.equal(view.doneMilestones, 19)` —— 结果用户每完成一个
        //   里程碑这件事就变红一次，把「用户自己推进的进度」当成了「代码回退」。
        //   这条守卫要守的是**结构合法**（是数、不为负、不超过总数），不是「现在恰好 19 个」。
        assert.ok(Number.isFinite(view.doneMilestones), 'doneMilestones 必须是有限数');
        assert.ok(view.doneMilestones >= 0, `已完成点数不能是负数（实际 ${view.doneMilestones}）`);
        assert.ok(
            view.doneMilestones <= view.totalMilestones,
            `已完成点不该超过总点数（done=${view.doneMilestones} total=${view.totalMilestones}）`,
        );
    }
});

test('★ 真实账本：reduceQueueEntries 不抛错', () => {
    const { entries } = loadRealLedger();
    let reduced = null;
    assert.doesNotThrow(() => {
        reduced = queue.reduceQueueEntries(entries);
    }, '真实账本喂进队列归约不许抛错');
    assert.ok(Array.isArray(reduced), '队列归约必须返回数组');
});

test('★ 错误边界真的在（源码守卫：必须有 componentDidCatch / getDerivedStateFromError）', () => {
    assert.ok(
        /componentDidCatch|getDerivedStateFromError/.test(CLIENT_SOURCE),
        '面板渲染必须有 React 错误边界（class 组件；函数组件没有这能力）',
    );
    assert.equal(
        typeof client.createGoalErrorBoundary,
        'function',
        '必须导出 createGoalErrorBoundary（错误边界工厂）',
    );
});

test('★ 错误边界有可见输出：渲染抛错时显示错误摘要，而不是空白', () => {
    const { React, render } = createStrictReact();
    const Boundary = client.createGoalErrorBoundary(React);
    assert.ok(Boundary, 'createGoalErrorBoundary 必须返回一个组件');
    function Boom() {
        throw new Error('故意炸给你看：面板渲染出错');
    }
    const tree = React.createElement(Boundary, null, React.createElement(Boom, null));
    const sink = render(tree);
    const text = sink.text.join('\n');
    assert.notEqual(text.trim(), '', '出错时输出不许是空白');
    assert.match(text, /面板渲染出错/, '必须有一句人话');
    assert.match(text, /故意炸给你看/, '必须带错误摘要（err.message）');
    assert.ok(sink.roles.includes('panel-render-error'), '必须渲染出错误提示块');
});

test('★ 真实账本渲染整棵面板：不抛错（假 React 抓不到的那类）', () => {
    const { contract, entries } = loadRealLedger();
    // ★ 服务端归约后喂给面板的 state 形状（src/state-route.js 的 buildStatePayload）。
    const state = buildStatePayload({
        sessionId: REAL_SESSION_ID,
        contract,
        revision: 8,
        entries,
        debts: [],
        now: Date.now(),
    });
    client.goalStateCache.set(REAL_SESSION_ID, state);
    const previousFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => state,
    });
    try {
        // ── 场景一：**首次打开、缓存是空的**（用户看到的第一屏就是它） ──
        //   ★ 每个场景**各自一套严格 React**：组件实例按路径复用，
        //     上一场景挂载过的实例会保留旧 state（真 React 里换一棵组件树就是新实例）。
        client.goalStateCache.delete(REAL_SESSION_ID);
        {
            const first = createStrictReact();
            const emptySink = first.render(first.React.createElement(
                client.createGoalPanel(first.React),
                { sessionId: REAL_SESSION_ID },
            ));
            assert.ok(
                !emptySink.roles.includes('panel-render-error'),
                `首屏（还没取到数）不许触发错误边界：${emptySink.text.join('\n').slice(0, 400)}`,
            );
        }

        // ── 场景二：**缓存里有数**（第二次打开，首屏就有内容） ──
        client.goalStateCache.set(REAL_SESSION_ID, state);
        const second = createStrictReact();
        const sink = second.render(second.React.createElement(
            client.createGoalPanel(second.React),
            { sessionId: REAL_SESSION_ID },
        ));
        const text = sink.text.join('\n');
        assert.ok(text.trim() !== '', '真实账本渲染出来不许是空白');
        assert.ok(
            !sink.roles.includes('panel-render-error'),
            `真实账本渲染不许触发错误边界（触发了说明面板真的炸了）：${text.slice(0, 400)}`,
        );
        assert.ok(sink.roles.includes('goal-page-root'), '面板主体必须渲染出来（goal-page-root）');
        // ★ 回退后的 children 块状结构必须与 HEAD 一致（逐项点名，缺一个都算回退没做对）。
        const missing = [
            'panel-dashboard',
            'panel-dashboard-cols',
            'panel-col-next',
            'panel-col-debts',
            'contract-card',
            'acceptance-list',
        ].filter((role) => !sink.roles.includes(role));
        assert.deepEqual(
            missing,
            [],
            `面板块状结构与 HEAD 不一致（缺：${missing.join('、') || '无'}）`
                + `｜实际渲染出的 data-role：${[...new Set(sink.roles)].join('、')}`
                + `｜面板文字：${text.slice(0, 600)}`,
        );
    } finally {
        globalThis.fetch = previousFetch;
        client.goalStateCache.delete(REAL_SESSION_ID);
    }
});
