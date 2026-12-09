// ★ lane-capture-merge：同一轮捕获到多条提醒 → **合并成一条**注入（不许一句一条刷屏）。
//
// ★ 改前现状（2026-11-26 动手前查清）：src/index.js 的捕获提醒注入点是
//   `for (const item of captureStep.remind) { ... injectedSessionMessage(item.text) }`
//   —— **每条各造一条 system message**。三句捕获 = 三条【捕获】连着刷屏，
//   模型会直接当噪音，一条都不判。⇒ 必须合并。
//
// ★ 改后口径（这一份用例钉的就是它）：
//   ① 同一轮捕获到 N 句 → **只注入 1 条** system message；
//   ② N > 5 时只列前 5 句 + 「另有 N 条，见面板」（不许注入无限长）；
//   ③ **判定口径一点不少**：C1 模板那四条判据逐字保留（改的是「几句一条」，
//      不是「管不管」——合并是为了少刷屏，不是为了少管事）；
//   ④ 单句捕获的文案与行为**一个字都不变**；
//   ⑤ 0 句捕获 → **不注入**（不许出现一条空的【捕获】）。
//
// ★ 这份用例怎么造出「多条待提醒」：
//   捕获仓库（createCaptureReminderStore）的状态机是 captured → ready → reminded。
//   ① 先 register N 句（都是 captured）；
//   ② step(turnEndPending=true) → N 句一起进 ready（这一轮先让回合末提醒说）；
//   ③ step(turnEndPending=false) → N 句**一起**进 reminded → remind 里有 N 条。
//   这是**仓库自己的真实行为**，不是手工拼出来的假数组 —— remind 数组
//   在真实运行时确实可能一次带 N 条，所以注入侧必须能一次处理 N 条。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';

import {
    apply,
    captureMergedNoticeText,
    captureNoticeText,
    createCaptureReminderStore,
    injectedSessionMessage,
    CAPTURE_MERGE_MAX_QUOTES,
    CAPTURE_NOTICE_TEMPLATE,
} from '../src/index.js';
// ★★★ t31：这份用例测的是**老通道**（捕获提醒），必须显式把它切到 legacy 再挂插件
//   （默认模式已是 active —— 提醒通道归新检测器；见用例内那一段注释）。
import { writeSentinelMode } from '../src/state-route.js';

/** 取一条消息的正文。 */
const messageText = (message) => String(message?.content?.[0]?.text ?? '');
/** 挑出「捕获提醒」那种消息（只认正文形状，不认位置）。 */
const captureMessages = (decision) => (decision?.messages ?? [])
    .filter((one) => messageText(one).startsWith('【捕获】'));

/**
 * 用**真实的**捕获仓库造出「这一轮要提醒的 N 条」。
 *
 * ★ 见文件头：这是仓库自己的状态机走出来的，不是伪造的数组。
 *
 * @param {string[]} quotes 用户的原话（逐句不同）。
 * @param {string} [sessionId] 会话 id。
 * @returns {object[]} 这一轮该注入的提醒条目（真实 remind 数组）。
 */
function remindItemsFor(quotes, sessionId = 'lane-capture-merge-unit') {
    const store = createCaptureReminderStore();
    for (const quote of quotes) {
        assert.ok(store.register(sessionId, quote), `★ 登记成功：${quote}`);
    }
    // ① 这一轮回合末提醒还要说 → 捕获提醒推迟一轮（captured → ready）。
    const first = store.step(sessionId, [], { turnEndPending: true });
    assert.equal(first.remind.length, 0, '★ 回合末提醒这一轮，捕获提醒不重复出');
    // ② 下一轮回合末提醒说完了 → N 句**一起**给出去（ready → reminded）。
    const second = store.step(sessionId, [], { turnEndPending: false });
    return second.remind;
}

// ══ ① 3 句捕获 → 只注入 1 条，3 句原文都在 ══════════════════════════════
test('① 3 句捕获 → 注入的【捕获】消息只有 1 条，且里面含 3 句原文', () => {
    const quotes = ['顺便把部署说明也补了', '面板导出再支持一下 CSV', '评审那条再收紧一档'];
    const remind = remindItemsFor(quotes);
    // ★ 先钉住前提：仓库这一轮**真的**有 3 条待提醒（不是 1 条）。
    assert.equal(remind.length, 3, `★★ 这一轮确实有 3 条待提醒（实际 ${remind.length}）`);

    // ★ 注入侧做的事：把 N 条合成**一条**文案，再走 injectedSessionMessage 造一条消息。
    const text = captureMergedNoticeText(remind.map((item) => item.quote));
    const messages = [injectedSessionMessage(text)];

    const notices = messages.filter((one) => messageText(one).startsWith('【捕获】'));
    assert.equal(notices.length, 1, `★★ 3 句捕获 → 只许有 1 条【捕获】消息（实际 ${notices.length}）`);
    assert.equal(messages.length, 1, '★★ 这一轮只往会话里加 1 条消息');
    // ★ 消息体形状不变（走 injectedSessionMessage：带稳定 id、source.kind=system）。
    assert.equal(notices[0].source?.kind, 'system', '★★ 走 injectedSessionMessage → source.kind=system');
    assert.equal(typeof notices[0].id, 'string', '★★ 注入消息带稳定 id');
    assert.ok(String(notices[0].id).length > 0, '★★ id 不许是空串（空了整段会话会被判 corrupt）');
    // ★ 3 句原文一句都不许丢。
    for (const quote of quotes) {
        assert.ok(
            messageText(notices[0]).includes(`「${quote}」`),
            `★★ 合并后的消息里必须有这句原文：${quote}`,
        );
    }
    // ★ 头部要写清「这一轮有几句」（模型才知道要判几句）。
    assert.ok(messageText(notices[0]).includes('这一轮有 3 句话'), '★★ 头部要写清这一轮有几句');
});

// ══ ①b 注入侧那一行只造一条消息（不许一条一句循环造）═══════════════════════
test('①b 注入侧那一行只造一条消息（不许一句一句循环造）', () => {
    const source = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
    // ★ 锚点：回合末提醒那一段**之前**的最后一个「捕获提醒」标题 —— 模块级那块同名标题
    //   在文件更早处，用 lastIndexOf 才是 pre-step 里真正注入的那段。
    const end = source.indexOf('回合末提醒：上一轮');
    assert.ok(end > 0, '★ 找到回合末提醒那一段');
    const start = source.lastIndexOf('捕获提醒（写台账 → 注入会话 → 未裁决自动流转）', end);
    assert.ok(start > 0 && start < end, '★ 找到 pre-step 里捕获提醒那块代码');
    // ★ 只看**真代码**：注释里会**逐字引用改动前那段循环**（那是变更说明，不是代码），
    //   不去掉注释就会把注释当成「又写回循环了」—— 假红灯。
    const block = source.slice(start, end)
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:])\/\/.*$/gm, '$1');
    // ★ 核心不变量：这一块**只许有一处**注入调用 —— N 条待提醒合并成 1 条消息。
    assert.equal(
        (block.match(/injectedSessionMessage\(/g) || []).length,
        1,
        '★★ 捕获提醒这一块只许有一处注入调用（多条 → 合并成一条）',
    );
    // ★ 不许再出现「一条一句各造一条消息」的循环。
    assert.doesNotMatch(
        block,
        /for\s*\([^)]*\bof\s+captureStep\.remind\b/,
        '★★ 不许一条一句各造一条消息（那正是刷屏的来源）',
    );
    // ★ 注入前必须先合并。
    assert.match(block, /captureMergedNoticeText\(/, '★★ 注入前必须先合并（captureMergedNoticeText）');
});

// ══ ② 对照组：1 句捕获 → 仍是 1 条，内容含那 1 句 ═════════════════════════
test('② 对照组：1 句捕获 → 仍是 1 条，内容含那 1 句（且文案一个字都没变）', () => {
    const quote = '顺便把部署说明也补了';
    const remind = remindItemsFor([quote]);
    assert.equal(remind.length, 1, '★ 单句捕获 → 这一轮就 1 条');

    const text = captureMergedNoticeText(remind.map((item) => item.quote));
    // ★ 判定能力一点不少：单条时与改动前**逐字一致**。
    assert.equal(text, captureNoticeText(quote), '★★ 单句捕获的文案一个字都不许变');

    const messages = [injectedSessionMessage(text)];
    const notices = messages.filter((one) => messageText(one).startsWith('【捕获】'));
    assert.equal(notices.length, 1, '★★ 单句捕获仍然只注入 1 条');
    assert.ok(messageText(notices[0]).includes(`「${quote}」`), '★★ 内容含那 1 句原文');
});

// ══ ③ 7 句捕获 → 只列 5 句 + 「另有 2 条」 ════════════════════════════════
test('③ 7 句捕获 → 只列前 5 句 + 「另有 2 条，见面板」', () => {
    const quotes = ['第一句原话', '第二句原话', '第三句原话', '第四句原话', '第五句原话', '第六句原话', '第七句原话'];
    const remind = remindItemsFor(quotes);
    assert.equal(remind.length, 7, '★ 这一轮确实有 7 条待提醒');

    const text = captureMergedNoticeText(remind.map((item) => item.quote));
    // ★ 前 5 句在。
    for (const quote of quotes.slice(0, CAPTURE_MERGE_MAX_QUOTES)) {
        assert.ok(text.includes(`「${quote}」`), `★★ 前 ${CAPTURE_MERGE_MAX_QUOTES} 句里必须有：${quote}`);
    }
    // ★ 第 6、7 句**不许**进注入（注入不许无限长）。
    assert.ok(!text.includes('「第六句原话」'), '★★ 第 6 句不许出现在注入里');
    assert.ok(!text.includes('「第七句原话」'), '★★ 第 7 句不许出现在注入里');
    // ★ 但必须写明「还有几条」（一句都不许悄悄丢掉，模型知道要去面板看）。
    assert.ok(text.includes('另有 2 条，见面板'), `★★ 必须写明还有几条（实际文案：${text.split('\n')[3]}）`);
    // ★ 头部写的是**总数**（7），不是列出来的条数（5）。
    assert.ok(text.includes('这一轮有 7 句话'), '★★ 头部要写清这一轮共有几句');
});

// ══ ④ 0 句捕获 → 不注入（不许出现空的【捕获】）═══════════════════════════
test('④ 0 句捕获 → 不注入（不许出现空的【捕获】）', () => {
    assert.equal(captureMergedNoticeText([]), '', '★★ 0 句 → 没有文案可注入');
    assert.equal(captureMergedNoticeText(['', '   ']), '', '★★ 空句当没有（原话为空的不许进注入）');
    assert.equal(captureMergedNoticeText(null), '', '★★ null → 没有文案可注入');
    assert.equal(captureMergedNoticeText(undefined), '', '★★ undefined → 没有文案可注入');
    // ★ 空文案 → 注入侧一个消息都不造。
    const text = captureMergedNoticeText([]);
    assert.equal(text === '' ? 0 : 1, 0, '★★ 空文案不许进会话');
});

// ══ ⑤ 判定口径没丢：amend / accept / queue 三条出路都还在 ═══════════════
test('⑤ 判定口径没丢：amend / accept / queue 三条出路都还在', () => {
    const text = captureMergedNoticeText(['第一句原话', '第二句原话', '第三句原话']);
    // ★ 工具名都在（★ task-A-6：goal_amend / goal_route 都并进了 goal_contract）。
    for (const tool of ['goal_contract', 'goal_item']) {
        assert.ok(text.includes(tool), `★★ 合并后的文案里必须有 ${tool}（模型才知道落到哪个工具）`);
    }
    // ★ 动作名都在（★ task-A-6：原来那个「route」动作变成了 goal_contract 的 action:"queue"）。
    for (const action of ['amend', 'accept', 'queue']) {
        assert.ok(text.includes(action), `★★ 合并后的文案里必须有 ${action}（C1 模板那几条出路）`);
    }
    // ★ 判据那几行必须与 C1 模板**逐字**一致（合并时改口径 = 弄丢判定能力）。
    const criteriaLines = CAPTURE_NOTICE_TEMPLATE.split('\n').slice(1);
    for (const line of criteriaLines) {
        assert.ok(text.includes(line), `★★ 判据必须逐字保留：${line}`);
    }
    // ★ 新口径：判据**不再有编号**（用户 2026-11-29 原话：编号对别的用户没意义，
    //   模型直接说「我选了 ①」别人根本不知道那指什么）——所以这里**反过来断言**。
    //   ★ 只钉**判据段**：合并文案里那几句原话前面仍有 ①②③④⑤ —— 那是给模型区分
    //   「这是第几句原话」用的编号（src/index.js 的 CAPTURE_MERGE_NUMBERS），
    //   不是判据编号，性质不同，不能一起禁掉。
    const criteriaStart = text.indexOf('用户说过的话不该凭空丢掉');
    assert.ok(criteriaStart >= 0, '★★ 合并后的文案里必须找得到判据段');
    const criteriaPart = text.slice(criteriaStart);
    for (const part of ['①', '②', '③', '④']) {
        assert.ok(!criteriaPart.includes(part), `★★ 判据段里不许再出现编号「${part}」`);
    }
    // ★ 但「判据没丢」才是实质：要求模型说大白话那两句，一句都不许少。
    for (const part of ['判完之后，用一句大白话告诉用户', '用户看不到这张提示']) {
        assert.ok(text.includes(part), `★★ 合并后的文案里必须有「${part}」`);
    }
});

// ══ ★ 真机链路（apply() 端到端）：单句 → 恰好 1 条【捕获】；没捕获 → 一条都没有 ══
//
// ★ 假宿主：带 llm 桩（arm 路由要用模型抽取）+ 工具定义收集。
//   配方照 test/inject-message-id.test.mjs 里那条**已验证**的抄的，别自己另发明。
const makeCtx = ({ reply }) => {
    const handlers = new Map();
    const registered = [];
    const logs = [];
    const ctx = {
        logger: {
            info() {},
            warn(m) { logs.push(String(m)); },
            debug(m) { logs.push(String(m)); },
            error(m) { logs.push(String(m)); },
        },
        provide: () => {},
        inject: (_deps, cb) => cb({
            tools: { register: (d) => { registered.push(d); return () => {}; }, guard: () => () => {} },
            effect: () => {},
        }),
        reflect: {
            get: (name) => (name === 'llm' ? {
                stream: () => ({
                    async *[Symbol.asyncIterator]() {
                        yield { type: 'text-delta', text: reply };
                        yield { type: 'finish' };
                    },
                }),
            } : undefined),
        },
        on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    return { ctx, handlers, registered, logs };
};

/** 真人说的话。 */
const humanMessage = (text) => ({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] });
/** 宿主注入的消息（不是真人说话 → 不触发「首句引导 / 汇报格式」那两条注入）。 */
const injectedMessage = (text) => ({ role: 'user', source: { kind: 'goal-round' }, content: [{ type: 'text', text }] });
/** 会话句柄。 */
const sessionOf = (sessionId) => ({ agent: { session: { id: sessionId } } });

test('★ 真机链路：捕获到 1 句 → 注入里恰好 1 条【捕获】；没捕获 → 一条都没有', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-capture-merge-'));
    try {
        // ★ near 留空 → 模型判断这句话挂不到现有目标下 → 这句话进队列（兜底会结算它）。
        const reply = JSON.stringify({ quote: '顺便把文档也补了', hint: '另一件事', near: '', conf: 0.9 });
        const { ctx, handlers, registered } = makeCtx({ reply });
        // ★★★ t31：这份用例测的是**老通道**（捕获提醒）—— 必须先显式切到 legacy。
        //   为什么：检测器默认模式已是 **active**（用户 2026-12-08 拍板），
        //   active 下**提醒通道归新检测器**，老捕获提醒按契约不注入（施工总纲 §5.2「注入权唯一」）。
        //   不写这一行，「老通道的文案/时序」就会被新通道接管 —— 那时断言红是对的，
        //   但**红的原因不是老通道坏了**，而是这份用例没说自己测的是哪条通道。
        //   ★ 用生产用的那个写盘函数（不是手工拼 JSON）：顺带把「配置读得回来」也验了。
        writeSentinelMode(dir, 'legacy', { logger: { warn() {}, debug() {}, info() {}, error() {} } });
        apply(ctx, { stateDir: dir });

        const declare = registered.find((d) => d.name === 'goal_lifecycle');
        assert.ok(declare, '★ 拿到 goal_lifecycle 工具定义');
        const sessionId = 's-capture-merge-e2e-1';
        const session = sessionOf(sessionId);
        await declare.execute({ action: 'declare',  objective: '把面板做完', acceptance: ['跑通测试'] }, session);

        // ── 对照组（先）：这一轮**还没有**任何捕获 → 注入里一条【捕获】都没有。
        const before = await handlers.get('agent/pre-step')(session, async () => ({
            messages: [injectedMessage('<goal_round> Objective: 继续')],
        }));
        assert.equal(
            captureMessages(before).length,
            0,
            `★★ 没捕获时一条【捕获】都不许注入（实际 ${captureMessages(before).length}）`,
        );

        // ── 第一轮：真人说了那句 → pre-step 把它 arm 成一条待处理路由。
        await handlers.get('agent/pre-step')(session, async () => ({
            messages: [humanMessage('顺便把文档也补了')],
        }));
        // ── 回合末：那条路由被兜底结算 → 台账留痕 + 登记一条捕获提醒。
        await handlers.get('agent/turn-stopping')(session);
        // ── 下一轮：回合末提醒先出（同一件事说两遍是噪音）→ 捕获提醒推迟一轮。
        const second = await handlers.get('agent/pre-step')(session, async () => ({
            messages: [injectedMessage('<goal_round> Objective: 继续')],
        }));
        assert.equal(captureMessages(second).length, 0, '★★ 回合末提醒这一轮 → 捕获提醒不重复出');
        // ── 再下一轮：模型还没动目标 → 四条判据给出去（**恰好一条**）。
        const third = await handlers.get('agent/pre-step')(session, async () => ({
            messages: [injectedMessage('<goal_round> Objective: 继续')],
        }));
        const notices = captureMessages(third);
        assert.equal(notices.length, 1, `★★ 恰好注入 1 条捕获提醒（实际 ${notices.length}）`);
        assert.equal(notices[0].source?.kind, 'system', '★★ 走 injectedSessionMessage → source.kind=system');
        assert.equal(typeof notices[0].id, 'string', '★★ 注入消息带稳定 id');
        assert.ok(String(notices[0].id).length > 0, '★★ id 不许是空串');
        // ★ 单条时文案与改动前**逐字一致**（判定能力一点没少）。
        assert.equal(
            messageText(notices[0]),
            captureNoticeText('顺便把文档也补了'),
            '★★ 注入正文 = 四条判据那条文案（带用户原话），与改动前逐字一致',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
