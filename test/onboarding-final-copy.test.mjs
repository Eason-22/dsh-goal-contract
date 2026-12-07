/**
 * task-178：引导卡换成**用户本人逐字定稿**的文案 + **只留一个按钮「我知道了」**。
 *
 * ★ 用户原话：「按钮就留一个我知道了就可以了，因为『知道了』『晚点再说』其实效果是一样的」
 *   ⇒ 卡片上**不做任何跳转**，把「在哪儿、怎么走」用**文字**写清楚。
 *
 * 覆盖四件事（每条都是可判定的）：
 *   ① 标题与正文**逐字**一致（用户定稿，一个字不许改）；
 *   ② 「怎么改」那**三步**逐字一致，且用**有序列表**渲染（每步一行）；
 *   ③ 步骤里的**界面名加粗**（「目标追踪」「设置」「抽取模型」「保存」），其余不加粗；
 *   ④ 卡片上**只有一个按钮**，文案逐字是「我知道了」（搜不到「现在去换」「晚点再说」）。
 *
 * ★ 假 React 的用法照抄 test/client-onboarding-hints.test.mjs。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    ONBOARDING_ACK_LABEL,
    ONBOARDING_BODY,
    ONBOARDING_STEPS,
    ONBOARDING_TITLE,
    createOnboardingCard,
    onboardingStepSegments,
    resetOnboardingSeenLocally,
} from '../src/client.js';

/* ── 假 React（只喂初值的那一种） ────────────────────────────────────────── */

const makePlainReact = () => {
    let cursor = 0;
    return {
        createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
        useState: (initial) => {
            const index = cursor++;
            const value = typeof initial === 'function' ? initial() : initial;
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

/** 取一棵子树里的全部文字（**不加分隔符** —— 用来还原一整句）。 */
const textOf = (node, out = []) => {
    if (Array.isArray(node)) {
        for (const one of node) textOf(one, out);
        return out.join('');
    }
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (!node || typeof node !== 'object') return '';
    const parts = [];
    for (const child of node.children ?? []) parts.push(textOf(child, []));
    return parts.join('');
};

/** 读 src/client.js 源码（静态扫描用）。 */
const readClientSource = () => fs.readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'client.js'),
    'utf8',
);

/* ══════════════════════════════════════════════════════════════════════════
 * ① 标题与正文逐字一致
 * ══════════════════════════════════════════════════════════════════════════ */

test('★ 引导卡标题与正文**逐字**是用户定稿那两句', () => {
    assert.equal(ONBOARDING_TITLE, '抽取模型现在用的是你的主模型', '★ 标题逐字一致');
    assert.equal(
        ONBOARDING_BODY,
        '「抽取模型」是插件每轮都要调一次的小模型，负责把你说的话归到目标上。现在它用的是你的主模型 —— 又慢又贵。建议换成一个小模型（比如硅基流动的 Qwen3-8B），又快又准且免费。',
        '★ 正文逐字一致',
    );
    resetOnboardingSeenLocally();
    const Card = createOnboardingCard(makePlainReact());
    const flat = flattenTree(Card({ onboarding: { shouldShow: true, seen: false, seenAt: 0 } }));
    const text = flat.texts.join('\n');
    assert.ok(text.includes(ONBOARDING_TITLE), '★ 标题渲染出来了');
    assert.ok(text.includes(ONBOARDING_BODY), '★ 正文渲染出来了');
    resetOnboardingSeenLocally();
});

/* ══════════════════════════════════════════════════════════════════════════
 * ② 三步逐字一致 + 有序列表渲染（每步一行）
 * ══════════════════════════════════════════════════════════════════════════ */

test('★ 「怎么改」那**三步**逐字一致，且用**有序列表**渲染（每步一行）', () => {
    assert.equal(ONBOARDING_STEPS.length, 3, '★ 正好三步');
    assert.equal(ONBOARDING_STEPS[0].text, '点会话上方的「目标追踪」页签', '★ 第一步逐字一致');
    assert.equal(ONBOARDING_STEPS[1].text, '点面板右上角的「设置」按钮', '★ 第二步逐字一致');
    assert.equal(
        ONBOARDING_STEPS[2].text,
        '找到第二张卡「抽取模型」，选好服务商和模型后，点那张卡下面的「保存」',
        '★ 第三步逐字一致',
    );

    resetOnboardingSeenLocally();
    const Card = createOnboardingCard(makePlainReact());
    const flat = flattenTree(Card({ onboarding: { shouldShow: true, seen: false, seenAt: 0 } }));
    const list = flat.nodes.find((one) => one.props?.['data-role'] === 'onboarding-steps');
    assert.ok(list, '★ 那三步用一个有序列表渲染（不是塞成一整段）');
    assert.equal(list.type, 'ol', '★ 那个列表是 <ol>（有序）');
    const items = list.children ?? [];
    assert.equal(items.length, 3, '★ 列表里正好三项（每步一行）');
    for (const item of items) {
        assert.equal(item.type, 'li', '★ 每一步是列表里的一项');
        assert.equal(item.props?.['data-role'], 'onboarding-step', '★ 每一步都有 data-role');
    }
    // ★ 三句原文**逐字**出现在渲染结果里（不许改一个字、不许改标点）。
    for (const step of ONBOARDING_STEPS) {
        const rendered = items.map((item) => textOf(item)).join('\n');
        assert.ok(rendered.includes(step.text), `★ 这一步逐字渲染出来了：${step.text}`);
    }
    resetOnboardingSeenLocally();
});

/* ══════════════════════════════════════════════════════════════════════════
 * ③ 界面名加粗，其余不加粗
 * ══════════════════════════════════════════════════════════════════════════ */

test('★ 步骤里的**界面名加粗**（「目标追踪」「设置」「抽取模型」「保存」），其余不加粗', () => {
    assert.deepEqual(
        ONBOARDING_STEPS.map((one) => one.bold),
        [['「目标追踪」'], ['「设置」'], ['「抽取模型」', '「保存」']],
        '★ 加粗的正是那四个界面名',
    );
    // ★ 纯函数层：拆出来的片段拼起来仍是原句，且加粗片段逐字是界面名。
    for (const step of ONBOARDING_STEPS) {
        const segments = onboardingStepSegments(step);
        assert.equal(segments.map((one) => one.text).join(''), step.text, '★ 拆片段拼回来还是原句');
        const bolds = segments.filter((one) => one.bold).map((one) => one.text);
        assert.deepEqual(bolds, step.bold, '★ 加粗的就是那几个界面名');
    }

    resetOnboardingSeenLocally();
    const Card = createOnboardingCard(makePlainReact());
    const flat = flattenTree(Card({ onboarding: { shouldShow: true, seen: false, seenAt: 0 } }));
    const strongs = flat.nodes.filter((one) => one.type === 'strong');
    const boldTexts = strongs.map((one) => textOf(one));
    assert.deepEqual(
        boldTexts,
        ['「目标追踪」', '「设置」', '「抽取模型」', '「保存」'],
        '★ 渲染出来加粗的正是那四个界面名（顺序一致）',
    );
    // ★ 句子里其余的字**不加粗**（不许整句加粗）。
    const firstStepText = textOf(flat.nodes.find((one) => one.props?.['data-role'] === 'onboarding-step'));
    assert.ok(firstStepText.includes('点会话上方的'), '★ 句子里其余的字还在');
    assert.equal(
        flat.nodes.filter((one) => one.type === 'strong').some((one) => textOf(one).includes('点会话上方的')),
        false,
        '★ 句子里其余的字不许加粗',
    );
    resetOnboardingSeenLocally();
});

/* ══════════════════════════════════════════════════════════════════════════
 * ④ 只剩一个按钮「我知道了」
 * ══════════════════════════════════════════════════════════════════════════ */

test('★ 卡片上**只有一个按钮**，文案逐字是「我知道了」', () => {
    assert.equal(ONBOARDING_ACK_LABEL, '我知道了', '★ 按钮文案逐字一致');
    resetOnboardingSeenLocally();
    const Card = createOnboardingCard(makePlainReact());
    const flat = flattenTree(Card({ onboarding: { shouldShow: true, seen: false, seenAt: 0 } }));
    const buttons = flat.nodes.filter((one) => one.type === 'button');
    assert.equal(buttons.length, 1, '★★ 卡片上只有一个按钮');
    assert.equal(buttons[0].props?.['data-role'], 'onboarding-ack', '★ 那一个按钮是「我知道了」');
    assert.equal(textOf(buttons[0]), '我知道了', '★ 按钮上的字逐字是「我知道了」');
    const text = flat.texts.join('\n');
    assert.equal(text.includes('现在去换'), false, '★★ 搜不到「现在去换」');
    assert.equal(text.includes('晚点再说'), false, '★★ 搜不到「晚点再说」');
    resetOnboardingSeenLocally();
});

test('★ 源码里也搜不到那两个旧按钮与那套跳转逻辑', () => {
    const source = readClientSource();
    for (const gone of [
        '现在去换',
        '晚点再说',
        'ONBOARDING_GO_LABEL',
        'ONBOARDING_LATER_LABEL',
        'setOnboardingSettingsOpener',
        'getOnboardingSettingsOpener',
        'ONBOARDING_SETTINGS_PATH_HINT',
        'route-extract-highlight',
        'onboarding-settings-path-hint',
        'openOnboardingSettings',
        'onboardingHighlight',
        'onGoToSettings',
        'onboarding-go',
        'onboarding-later',
    ]) {
        assert.equal(
            source.includes(gone),
            false,
            `★★ 源码里不许再有「${gone}」（旧按钮与跳转那一整套已删干净）`,
        );
    }
});
