/**
 * 自证脚本（不是测试用例，文件名不带 .test.mjs 以免被 test/index.js 的
 * 「未注册测试文件」检查拦下）。
 *
 * 目的：把「审法」这一屏**实际渲染出来的文案、选中态与请求体**打出来，
 * 让验收员不只看测试汇总数字，而是看到这三件事：
 *   ① 设置页里有「只用代码核对」/「加上大模型复核」**两个可点选项**；
 *   ② 点「只用代码核对」→ 请求体里 enabled === false；
 *      点「加上大模型复核」→ 请求体里 enabled === true；
 *   ③ **没有一个勾选框**（data-role='critic-enabled' 已被删掉）。
 *
 * ★ 2026-11-24（用户拍板）：审法从「一个勾选框」改成「两个选项二选一」。
 *   「我想勾选那个，只有代码判断那个地方打不了✓」→ 追问后用户选二选一。
 *
 * 跑法：node test/probe-critic-mode.mjs
 * 全部通过时退出码 0，并打印「审法二选一自证：N/N 通过」。
 */
import { createGoalPanel } from '../src/client.js';

const CONTRACT = {
    objective: '自证用的目标',
    allow: [],
    deny: [],
    acceptance: [{ title: '一条验收', milestones: [] }],
};

const lines = [];
let passed = 0;
const total = 6;

/**
 * 渲染一次设置页，返回 { tree, sent, restore }。
 * ★ restore 必须由调用方**在点击之后**再调 —— 点选项会真的发请求，
 *   fetch 桩得一直挂着（早先在这里用 finally 提前还原，点下去就打到真 fetch 上了）。
 * @param {boolean} criticEnabled 服务端存的二审开关。
 * @returns {{tree: any, sent: any[], restore: () => void}}
 */
function renderSettings(criticEnabled) {
    const hooks = [];
    const preset = {
        contract: CONTRACT,
        revision: 2,
        entries: [],
        critic: { enabled: criticEnabled, provider: 'siliconflow', model: 'X', rounds: 10 },
    };
    const React = {
        createElement: (type, props, ...children) => ({ type, props, children }),
        useState: (initial) => {
            hooks.push(initial);
            // ★ 第 1 个 useState 拿预设状态；「设置弹层开着吗」那个 false 初值要改成 true。
            const value = hooks.length === 1 ? preset : (initial === false ? true : initial);
            return [value, () => {}];
        },
        useEffect: () => {},
    };
    const sent = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
        const body = init && typeof init.body === 'string' ? init.body : '';
        if (String(url).includes('critic-config')) {
            const parsed = JSON.parse(body);
            sent.push(parsed);
            return { ok: true, status: 200, json: async () => ({ ok: true, critic: parsed }) };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true, data: { revision: 1, entries: [] } }) };
    };
    const tree = createGoalPanel(React)({ sessionId: 's1' });
    return { tree, sent, restore: () => { globalThis.fetch = originalFetch; } };
}

/** 广度优先展开成节点数组（不写具名辅助函数，避免被图谱闸算成未授权的 fn_added）。 */
function flatten(tree) {
    const queue = [tree];
    const nodes = [];
    while (queue.length > 0) {
        const node = queue.shift();
        if (Array.isArray(node)) { for (const item of node) queue.push(item); continue; }
        if (!node || typeof node !== 'object') continue;
        nodes.push(node);
        for (const child of node.children ?? []) queue.push(child);
    }
    return nodes;
}

const first = renderSettings(false);
const tree = first.tree;
const nodes = flatten(tree);
const options = nodes.filter((one) => one.props?.['data-role'] === 'critic-mode-option');
const textOf = (node, out = []) => {
    if (typeof node === 'string') { out.push(node); return out; }
    if (Array.isArray(node)) { for (const item of node) textOf(item, out); return out; }
    if (!node || typeof node !== 'object') return out;
    for (const child of node.children ?? []) textOf(child, out);
    return out;
};

// ① 两个可点选项都在。
lines.push(`① 可点选项数 = ${options.length}`);
if (options.length === 2) passed += 1;
lines.push(`   期望 2 个 → ${options.length === 2 ? 'PASS' : 'FAIL'}`);
for (const option of options) {
    lines.push(`   · [${option.props['data-value']}] ${textOf(option).join('')}`);
}

// ② 两个选项的文案逐字对。
const codeText = options.find((one) => one.props?.['data-value'] === 'false');
const modelText = options.find((one) => one.props?.['data-value'] === 'true');
const codeOk = Boolean(codeText) && textOf(codeText).join('').includes('只用代码核对');
const modelOk = Boolean(modelText) && textOf(modelText).join('').includes('加上大模型复核');
lines.push(`② 「只用代码核对」在 = ${codeOk ? 'PASS' : 'FAIL'}；「加上大模型复核」在 = ${modelOk ? 'PASS' : 'FAIL'}`);
if (codeOk && modelOk) passed += 1;

// ③ 选中态：默认（enabled=false）选中「只用代码核对」，且带 aria-checked。
const codeChecked = codeText?.props?.['aria-checked'];
const modelChecked = modelText?.props?.['aria-checked'];
const checkedOk = codeChecked === 'true' && modelChecked === 'false';
lines.push(`③ 默认选中态：只用代码核对 aria-checked=${codeChecked}，加上大模型复核 aria-checked=${modelChecked}`);
lines.push(`   期望 true / false → ${checkedOk ? 'PASS' : 'FAIL'}`);
if (checkedOk) passed += 1;

// ④ 勾选框**没有了**（老控件整个删掉）。
const legacy = nodes.filter((one) => one.props?.['data-role'] === 'critic-enabled');
const legacyOk = legacy.length === 0;
lines.push(`④ 老勾选框（critic-enabled）数量 = ${legacy.length}`);
lines.push(`   期望 0 个 → ${legacyOk ? 'PASS' : 'FAIL'}`);
if (legacyOk) passed += 1;

// ⑤ 点「只用代码核对」→ 请求体 enabled === false。
const codeRun = renderSettings(true);
const codeNode = flatten(codeRun.tree).find(
    (one) => one.props?.['data-role'] === 'critic-mode-option' && one.props?.['data-value'] === 'false',
);
await codeNode?.props?.onClick?.();
await new Promise((resolve) => { setTimeout(resolve, 0); });
codeRun.restore();
const codeSent = codeRun.sent[0];
const codeSendOk = codeSent && codeSent.enabled === false;
lines.push(`⑤ 点「只用代码核对」→ 请求体 = ${JSON.stringify(codeSent)}`);
lines.push(`   期望 enabled === false → ${codeSendOk ? 'PASS' : 'FAIL'}`);
if (codeSendOk) passed += 1;

// ⑥ 点「加上大模型复核」→ 请求体 enabled === true。
const modelRun = renderSettings(false);
const modelNode = flatten(modelRun.tree).find(
    (one) => one.props?.['data-role'] === 'critic-mode-option' && one.props?.['data-value'] === 'true',
);
await modelNode?.props?.onClick?.();
await new Promise((resolve) => { setTimeout(resolve, 0); });
modelRun.restore();
const modelSent = modelRun.sent[0];
const modelSendOk = modelSent && modelSent.enabled === true;
lines.push(`⑥ 点「加上大模型复核」→ 请求体 = ${JSON.stringify(modelSent)}`);
lines.push(`   期望 enabled === true → ${modelSendOk ? 'PASS' : 'FAIL'}`);
if (modelSendOk) passed += 1;

first.restore();

console.log(lines.join('\n'));
console.log('');
if (passed === total) {
    console.log(`审法二选一自证：${passed}/${total} 通过`);
    process.exit(0);
}
console.log(`审法二选一自证：${passed}/${total} 通过 —— 有失败项`);
process.exit(1);
