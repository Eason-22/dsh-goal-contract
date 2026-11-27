/**
 * lane-ui3：「目标追踪」面板里**验收条 + 里程碑被渲染了两遍**（2026-11-26 用户报障，有截图）。
 *
 * ★ 用户现象（原文 + 截图）：「验收条 + 里程碑**在卡片内正确显示了一遍**，然后
 *   **在卡片外面又整段重播了一遍纯文本**（缺陷修复：欠账 id/豁免、参数编码、证据模板 /
 *   捕获文案盲测干净复跑通过 / 死代码与注入瘦身 … 每条下面还列着它的里程碑标题）」。
 *   用户猜是「历史的旧 UI 残留代码」。
 *
 * ★ 根因（已用真实渲染取证，见本文件 ⑤）：
 *   2026-11-24 把契约卡（contract-card）搬进仪表盘左列 panel-col-next 后，
 *   这一列**原来那份「接下来做什么」纯文本清单没跟着撤** —— 于是同一份 acceptance 数据
 *   在**同一个卡片里被渲染了两遍**：一遍在契约卡内（带勾选框、带进度），
 *   一遍在卡片外（panel-next-item / panel-next-milestone，纯文本，没有勾选框）。
 *   ⇒ 是「**两个组件各渲染一遍**」，不是「同一个组件被渲染两次」。
 *
 * ★ 修法：**只删卡片外那份重播**（卡片内那份一个字都不动）。
 *   - 删：`panel-next-item` / `panel-next-milestone` / `dash-next-` / `dashboardNext`；
 *   - 留：契约卡内的验收条 + 里程碑（acceptance-list / acceptance-item / acceptance-milestones），
 *         以及这一列**空态那句话**（它的职责是分清「没声明过验收 / 都做完了」，不是条目重播）。
 *
 * ★ 本文件是**源码守卫 + 渲染取证**（不起服务、不连宿主）：
 *   ① 源码里只有**一处**在渲染验收条目列表（计数 == 1）；
 *   ② 卡片外那份「把验收条 + 里程碑重播成纯文本」的写法**已消失**（特征串钉死）；
 *   ③ 对照组：卡片内那条渲染路径**仍在**（稳定标识见下）；
 *   ④ 面板结构没退化：验收条**标题**的渲染入口仍在，渲染出来的标题一字不差；
 *   ⑤ 用户看到的：验收条与里程碑在面板里**只出现一次**。
 *
 * ★ 稳定标识（下面钉的就是它 —— 全在 src/client.js 里）：
 *   - acceptance-list          契约卡内「里程碑 / 阶段」那一组的容器
 *   - acceptance-item          契约卡内的**一个验收条目**（渲染入口，一处）
 *   - acceptance-item-text     该条目的**标题**（用户看的那行字）
 *   - acceptance-milestones    该条目下面挂里程碑的容器
 *   - acceptance-milestone-text 里程碑的标题（用户看的那行字；源码里是三元的一支）
 *   —— 下面是**被删掉**那份的特征串（它们出现 = 重播又回来了）：
 *   - panel-next-item / panel-next-milestone / dash-next- / dashboardNext
 *
 * ★ 注意（2026-11-26 更新）：内联编辑区（goal-inline-edit）已按用户拍板 **UI-2=A**
 *   整个撤掉（它本来**不是**「卡片外重播」，但用户决定不保留这个入口）——
 *   所以本文件 ② 的断言从「milestones 拼接**恰好 1 处**、且那处必须在内联编辑区里」
 *   改成「**0 处** + 内联编辑区不许回来」。
 *   ★ 为什么这个数字会变（免得将来有人问「这条为什么从 1 变成 0」）：
 *     `joins.length === 1` 记的是**当时**的事实 —— 唯一那处就在内联编辑区里；
 *     用户拍板 **UI-2=A** 撤掉内联编辑区后，那个「唯一一处」**本身就不该存在了**，
 *     所以正确断言是 0，而不是 1。
 *   ★ 语义**没有放松**：原来守的是「面板主体里不许再拼一遍里程碑」（那正是「重播」），
 *     现在守得更严 —— 全仓一处都不许拼；并额外拦住「内联编辑区被加回来」。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createGoalPanel } from '../src/client.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SOURCE = fs.readFileSync(path.join(HERE, '..', 'src', 'client.js'), 'utf8');

// ★ 三条验收条**每条都带里程碑**（没有里程碑的条目会被自动包一个同名验收点，
//   那是卡片内的设计，不是重播 —— 计数时必须排除这种干扰）。
const CONTRACT = {
    objective: '把目标面板按 A 仪表盘重排',
    allow: [],
    deny: [],
    acceptance: [
        {
            title: '缺陷修复：欠账 id/豁免、参数编码、证据模板',
            milestones: [{ title: '子里程碑甲' }, { title: '子里程碑乙' }],
        },
        { title: '捕获文案盲测干净复跑通过', milestones: [{ title: '子里程碑丙' }] },
        { title: '死代码与注入瘦身', milestones: [{ title: '子里程碑丁' }] },
    ],
};
const STATE = { contract: CONTRACT, revision: 2, entries: [], debts: [], critic: {} };

// 假 React：createElement 只记录结构（**不调用**子组件 ⇒ 子组件的钩子不参与喂状态），
// useState 按调用顺序返回预设，useEffect 不跑。（与 lane-ui2-popover.test.mjs 同一套假 React。）
const makeReact = (preset) => {
    const hooks = [];
    return {
        createElement: (type, props, ...children) => ({ type, props, children }),
        useState: (initial) => {
            hooks.push(initial);
            return [hooks.length === 1 ? preset : initial, () => {}];
        },
        useEffect: () => {},
    };
};

/** 渲染面板，返回摊平后的节点数组（数组 children 也要摊平，否则 map() 出来的子树会丢）。 */
const renderPanel = () => {
    const root = createGoalPanel(makeReact(STATE))({ sessionId: 'ui3-dup-render' });
    const nodes = [];
    const walk = (node) => {
        if (Array.isArray(node)) {
            for (const one of node) walk(one);
            return;
        }
        if (!node || typeof node !== 'object') return;
        nodes.push(node);
        for (const child of node.children ?? []) walk(child);
    };
    walk(root);
    return nodes;
};

const nodes = renderPanel();
const byRole = (role) => nodes.filter((one) => one.props?.['data-role'] === role);
const ownText = (node) => (node?.children ?? [])
    .filter((one) => typeof one === 'string')
    .join('');
/** 整棵树里的全部文字（摊平后的字符串叶子）。 */
const allText = nodes.map((one) => ownText(one)).join('');
/** 数一个子串在整棵树文字里出现几次。 */
const occurrences = (needle) => allText.split(needle).length - 1;
// ★ 源码里有没有某个 data-role 字面量（只认带引号的完整 role 串）。
const hasRoleLiteral = (role) => SOURCE.includes(`'${role}'`);

test('★ UI-3 ①：源码里只有**一处**在渲染验收条目列表（计数 == 1）', () => {
    // ★ 稳定标识：契约卡内的验收条目渲染入口 = data-role 'acceptance-item'。
    const entryRenderers = SOURCE.match(/'data-role':\s*'acceptance-item'/g) ?? [];
    assert.equal(entryRenderers.length, 1,
        `★ 渲染验收条目列表的地方必须**只有一处**（现在 ${entryRenderers.length} 处）——两处就是重播`);

    const lists = SOURCE.match(/'data-role':\s*'acceptance-list'/g) ?? [];
    assert.equal(lists.length, 1,
        `★ 验收清单容器（acceptance-list）必须**只有一处**（现在 ${lists.length} 处）`);
});

test('★ UI-3 ②：卡片外那份「把验收条 + 里程碑重播成纯文本」的写法已消失（特征串钉死）', () => {
    // ★ 被删掉的那份的特征串：只要它回来，重播就又回来了。
    assert.ok(!SOURCE.includes('panel-next-item'),
        '★ 卡片外的纯文本验收条清单（panel-next-item）不许回来 —— 契约卡已经渲染过一遍了');
    assert.ok(!SOURCE.includes('panel-next-milestone'),
        '★ 卡片外的纯文本里程碑清单（panel-next-milestone）不许回来');
    assert.ok(!SOURCE.includes('dash-next-'),
        '★ 被删那份的 key 前缀（dash-next-）不许回来');
    assert.ok(!/\bdashboardNext\b/.test(SOURCE),
        '★ 被删那份的数据变量（dashboardNext）不许回来');

    // ★ 「把 milestones 拼成纯文本」**一处都不许有**（2026-11-26 用户拍板 UI-2=A 之后）。
    //   · 原来这里是 `joins.length === 1` —— 那记的是**当时**的事实：唯一那处就在**内联编辑区**里；
    //   · 用户拍板 **UI-2=A** 把内联编辑区整个撤掉了 ⇒ 那个「唯一一处」**本身就不该存在了**；
    //   · 所以正确断言是 **0**（而不是 1），并**额外加一条**「内联编辑区不许回来」
    //     —— 谁想把它加回来，测试会立刻拦。
    //   ★ 语义**没有放松**：原来守的是「面板主体里不许再拼一遍里程碑」（那正是「重播」），
    //     现在守得更严 —— 全仓一处都不许拼。
    const joins = SOURCE.match(/milestones\.join\(/g) ?? [];
    assert.equal(joins.length, 0,
        `★ 「把 milestones 拼成纯文本」一处都不许剩（现在 ${joins.length} 处）`);
    assert.ok(!SOURCE.includes('createGoalInlineEditSection'),
        '★ 内联编辑区（UI-2）已按用户拍板撤掉，不许回来');
    assert.ok(SOURCE.includes('export function createGoalPanel(React) {'),
        '★ 面板渲染函数还在（这条守卫守的是「重播」，不是「面板没了」）');
});

test('★ UI-3 ③ 对照组：卡片内那条渲染路径**仍在**（稳定标识 = acceptance-list / acceptance-item / acceptance-milestones）', () => {
    // ★ 稳定标识（源码层）：卡片内那几个节点都还在。
    for (const role of ['acceptance-list', 'acceptance-item', 'acceptance-milestones', 'acceptance-milestone-text']) {
        assert.ok(hasRoleLiteral(role),
            `★ 卡片内的渲染标识 ${role} 不许消失（它是「卡片内那一份」的锚点）`);
    }
    // ★ 稳定标识（渲染层）：真渲染一遍，卡片内那份**一条不少**。
    assert.equal(byRole('acceptance-list').length, 1, '★ 契约卡里的验收清单容器恰好一处');
    assert.equal(byRole('acceptance-item').length, CONTRACT.acceptance.length,
        `★ 契约卡里每条验收都渲染了一次（应为 ${CONTRACT.acceptance.length} 条）`);
    assert.equal(byRole('acceptance-milestones').length, CONTRACT.acceptance.length,
        `★ 每条验收下面都还挂着它的里程碑（应为 ${CONTRACT.acceptance.length} 组）`);
    assert.equal(byRole('acceptance-milestone-text').length, 4,
        '★ 四个里程碑标题一个不少（子里程碑甲/乙/丙/丁）');
});

test('★ UI-3 ④：面板结构没退化 —— 验收条**标题**的渲染入口仍在，渲染出来一字不差', () => {
    // ★ 稳定标识：acceptance-item-text = 用户看到的那行「验收条标题」。
    assert.ok(hasRoleLiteral('acceptance-item-text'),
        '★ 验收条标题的渲染入口不许消失（别为了去重把功能删了）');
    const titles = byRole('acceptance-item-text').map((one) => ownText(one));
    assert.deepEqual(titles, CONTRACT.acceptance.map((one) => one.title),
        '★ 契约卡里的验收条标题必须一字不差、顺序不变');
    // ★ 「里程碑 / 阶段」那一行还在（卡片内的分组标题）。
    assert.ok(SOURCE.includes("'里程碑 / 阶段'"),
        '★ 契约卡里的「里程碑 / 阶段」分组标题还在');
});

test('★ UI-3 ⑤ 用户看到的：验收条与里程碑在面板里**只出现一次**', () => {
    // ★ 这一条是报障本身：卡片内显示一遍、卡片外又重播一遍 ⇒ 每条标题出现两次。
    for (const entry of CONTRACT.acceptance) {
        assert.equal(occurrences(entry.title), 1,
            `★ 验收条「${entry.title}」在面板里只许出现一次（现在 ${occurrences(entry.title)} 次 —— 卡片外重播没删干净）`);
        for (const milestone of entry.milestones) {
            assert.equal(occurrences(milestone.title), 1,
                `★ 里程碑「${milestone.title}」在面板里只许出现一次（现在 ${occurrences(milestone.title)} 次）`);
        }
    }
    // ★ 卡片外那份节点一个都不许有。
    assert.equal(byRole('panel-next-item').length, 0, '★ 卡片外不许再有纯文本验收条节点');
    assert.equal(byRole('panel-next-milestone').length, 0, '★ 卡片外不许再有纯文本里程碑节点');
    // ★ 对照：契约卡那份还在（一条不多一条不少）。
    assert.equal(byRole('acceptance-item').length, CONTRACT.acceptance.length,
        '★ 契约卡里每条验收恰好渲染一次');
});
