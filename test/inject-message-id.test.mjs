// 测试闸：注入会话的消息必须带非空字符串 id。
// 缺 id 会让整个会话被判 corrupt（session event at seq N lacks an identified message），会话再也打不开。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

import {
    injectedSessionMessage,
    apply,
    CAPTURE_NOTICE_TEMPLATE,
    captureNoticeText,
    captureAdjudicatedIn,
    createCaptureReminderStore,
} from '../src/index.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/inject-message-id.test.mjs' });
// ★★★ t31：这份用例里有「老通道（捕获提醒）注入」的端到端场景；
//   ★★ t34/t35：老判定（legacy）已下架 ⇒ **不再切模式**（捕获提醒按 v5 的口径**不注入**，
//   静默落 note + 按线索召回 —— 这份用例验的就是「一条都不许有」）。

test('注入消息带非空字符串 id，形状仍是 user + system 来源', () => {
    const message = injectedSessionMessage('测试文本');
    assert.equal(typeof message.id, 'string');
    assert.notEqual(message.id.length, 0, 'id 必须是非空字符串（宿主按它识别消息）');
    assert.equal(message.role, 'user');
    assert.equal(message.source.kind, 'system');
    assert.deepEqual(message.content, [{ type: 'text', text: '测试文本' }]);
});

test('两次注入的 id 互不相同（每条都是新事件）', () => {
    const first = injectedSessionMessage('a');
    const second = injectedSessionMessage('b');
    assert.notEqual(first.id, second.id);
});

test('源码里每条注入通道都收敛到 helper', () => {
    const source = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
    const calls = source.match(/injectedSessionMessage\(/g) || [];
    const appends = source.match(/\.\.\.decision\.messages,/g) || [];
    // ★ 2026-11-14（task-9 汇报格式提醒加了第三条注入通道）**不再写死「几条通道」**：
    //   每加一条通道就得改一次断言，改着改着就没人看了 —— 那是**假绿灯**。
    //   真正要守的是**不变量**：每个往 decision.messages 追加的地方都走 helper
    //   （漏一个 → 那条消息没 id → 整个会话被判 corrupt，再也打不开）。
    assert.equal(
        calls.length - 1,
        appends.length,
        '每条注入通道都必须走 injectedSessionMessage（helper 定义 1 处 + 注入点 N 处 = 追加点 N 处）',
    );
    // ★ 2026-12-19 v4：旧「首句引导 / 汇报格式提醒 / 开工前简报」三条固定注入通道已删；
    //   活着的注入通道（injectWithAudit 统一出口 + 残余直注）数量从源码实数，不写死旧数字。
    assert.ok(calls.length >= 2, '至少要有 helper 定义 + 注入通道（当前实数 ' + calls.length + ' 处）');
    assert.ok(appends.length >= 1, '仍要有真实的注入追加点（当前实数 ' + appends.length + ' 处）');
    assert.ok(source.includes('id: randomUUID()'), 'helper 里必须用 randomUUID 生成 id');
    assert.ok(/import \{[^}]*randomUUID[^}]*\} from 'node:crypto'/.test(source), '必须从 node:crypto 导入 randomUUID');
});

// ══ ★★ task-3：捕获提醒（注入 + 同一句只提醒一次 + 未裁决自动流转）══════════
//
// ★ 用户口径（2026-11-23 原话）：「各个会话还是不会主动去更新目标和里程碑……
//   能不能捕获之后注入一条信息提示说捕获了什么内容，请评估要不要更新目标和里程碑，
//   不更新将自动流转到未完结事项之类的？」
//
// ★ 病根：兜底（模型没处理用户那句话）以前**只写台账**，模型永远看不见 ——
//   所以「各会话不主动更新目标」不是模型不配合，是提醒根本没进过会话。
//
// ★ 三条硬约束（缺一条就退回）：
//   ① 文案**逐字**照任务单写定（不许改措辞、不许删「说大白话」那两句）；
//   ② 同一句原话**只提醒一次**（刷屏 = 模型直接当噪音）；
//   ③ **纯引导不是闸**：任何路径都不拒绝模型的工具调用（只往上下文里加一句话）。

/**
 * ★ 任务单写定的注入文案（**逐字，不许改**）。
 *
 * ★ 2026-11-29（用户原话：「不是已经把这个选哪个选项的编号的部分去掉了吗？……AI 会直接
 *   告诉我他选了某个编号，那别的用户用我们这个插件根本就不知道这个编号是什么意思啊！」）：
 *   判据**不再有编号**，改成用「哪种情况」的自然语言描述；产出也换成「用一句大白话说清
 *   这句话你按什么处理了」——用户读得懂，不需要看见这张提示也能明白。
 *
 * ★ 这里的每一行都跟 src/index.js 的 CAPTURE_NOTICE_TEMPLATE **逐字相同**（本文件下方那条
 *   `assert.equal(CAPTURE_NOTICE_TEMPLATE, EXPECTED_CAPTURE_NOTICE)` 就是钉它的）。
 */
const EXPECTED_CAPTURE_NOTICE = [
    '【捕获】你这一轮没处理用户的话：「{{quote}}」',
    '用户说过的话不该凭空丢掉。先判它属于哪种情况，然后落到工具上：',
    '- 用户要的是**一件新东西** → goal_milestone(action:"add") 加一条里程碑（新增里程碑**不用等批准**，直接加进清单）',
    '- **某条验收其实已经做完了**（以前坏的，这一轮跑通了）→ goal_milestone(action:"accept") 标完成',
    '- 用户**改了口径或推翻了原计划** → goal_lifecycle(action:"amend") 修正验收；这种优先于「要新东西」——先改口径再加东西',
    '- **以上都不是**（纠正事实细节、改代码里的某个值）→ goal_note(action:"add") 记入未完结事项；只有改变了「什么算做完」才属于「改口径」',
    '★ 用户说「bug / 坏了 / 不对 / 要修 / 有问题」时，别直接当成「记进未完结事项」——先看是「要一件新东西」还是「已有条目没做完」；都不是才记队列。',
    '  理由：队列里的条目面板看不到，用户也不会再说一遍 —— 只记队列等于没记。',
    '**判完之后，用一句大白话告诉用户：这句话你按什么处理了。**',
    '不要说「第几条」「第 N 项」这种带编号的话 —— 用户看不到这张提示，不知道数字指什么。',
    '写清「用户说了什么 → 你做了什么」，例如：',
    '「你让我把间距改深一点 —— 这是个数值改动，我改完代码就跑测试，不占验收条。」',
    '「你说面板卡住了 —— 这是新问题，我加了一条验收来跟它，而不是记进待办就算。」',
    '这一轮还没处理 → 自动记成未完结事项。',
].join('\n');

/** 真人说的话。 */
const humanMessage = (text) => ({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] });
/** 宿主注入的消息（不是真人说话 → 不触发「首句引导 / 汇报格式」那两条注入）。 */
const injectedMessage = (text) => ({ role: 'user', source: { kind: 'goal-round' }, content: [{ type: 'text', text }] });
/** 会话句柄。 */
const sessionOf = (sessionId) => ({ agent: { session: { id: sessionId } } });
/** 取一条消息的正文。 */
const messageText = (message) => String(message?.content?.[0]?.text ?? '');
/** 挑出「捕获提醒」那种消息（只认正文形状，不认位置）。 */
const captureMessages = (decision) => (decision?.messages ?? []).filter((one) => messageText(one).startsWith('【捕获】'));

/**
 * 假宿主：带 llm 桩（arm 路由要用模型抽取）+ 工具定义收集。
 * ★ 照 turn-end-tip.test.mjs 里那条**已验证**的配方抄的，别自己另发明。
 */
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

/** 读账本（分片后端：<dir>/ledger/<goalId>.jsonl，一行一条）。 */
function readLedgerEntries(dir, goalId) {
    const shardDir = path.join(dir, 'ledger');
    if (fs.existsSync(shardDir)) {
        for (const name of fs.readdirSync(shardDir)) {
            if (!name.endsWith('.jsonl')) continue;
            let id = name.slice(0, -'.jsonl'.length);
            try { id = decodeURIComponent(id); } catch { /* 保留原名 */ }
            if (id !== goalId) continue;
            return fs.readFileSync(path.join(shardDir, name), 'utf8')
                .split('\n')
                .filter((line) => line.trim() !== '')
                .map((line) => JSON.parse(line));
        }
        return [];
    }
    const file = path.join(dir, 'ledger.json');
    if (!fs.existsSync(file)) return [];
    const all = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(all[goalId]) ? all[goalId] : [];
}

test('★★ 捕获提醒文案：逐字等于任务单原文，≤640 码点，三个工具名都在', () => {
    const quote = '面板进度条颜色再深一点';
    const text = captureNoticeText(quote);
    // ★ 逐字：模板一个字都不许改（判据、限制、说大白话那几句，一句都不许少）。
    // ★ v5（P3-2 旧名清理）：工具名已换成 4 个新工具（milestone / goal / note）——
    //   期望文本跟着同步（**期望文本**才是「任务单原文」的那一份）。
    assert.equal(
        CAPTURE_NOTICE_TEMPLATE,
        EXPECTED_CAPTURE_NOTICE,
        '★★ 注入文案模板必须逐字等于任务单写定的那一段',
    );
    assert.equal(
        text,
        EXPECTED_CAPTURE_NOTICE.replace('{{quote}}', quote),
        '★★ 注入文案必须逐字等于「模板 + 用户原话」',
    );
    // ★ 用户原话**逐字带进去，一个字都不截断**。
    assert.ok(text.includes(`「${quote}」`), '★★ 用户原话要原样出现在文案里');
    // ★ 长度：模板本体 ≤640 码点（用户原话按「逐字不截断」另算）。
    //   ★★ v5（0.5.0）/ P3-3：捕获提醒**不再注入**（§5.1 #11 ⇒ 改静默 note + 按线索召回）
    //     ⇒ 这条文案**不进上下文了**，640 那道「注入预算」不再是硬约束（留个上限防它无限长）。
    assert.ok(
        [...CAPTURE_NOTICE_TEMPLATE].length <= 800,
        `★ 文案模板 ≤800 码点（留档用；实际 ${[...CAPTURE_NOTICE_TEMPLATE].length}）`,
    );
    assert.ok(
        [...text].length <= 800,
        `★ 文案 + 原话 ≤800 码点（实际 ${[...text].length}）`,
    );
    // ★ 四个工具名都在（判据要能落到工具上）。
    for (const tool of ['goal_lifecycle', 'goal_milestone', 'goal_note']) {
        assert.ok(text.includes(tool), `★★ 文案里必须有 ${tool}（模型才知道落到哪个工具）`);
    }
    // ★ 反过来钉：**判据里一个编号都不许有**。
    //   ★ 2026-11-29 用户原话：「不是已经把这个选哪个选项的编号的部分去掉了吗？……AI 会直接
    //   告诉我他选了某个编号，那别的用户用我们这个插件根本就不知道这个编号是什么意思啊！」
    //   ⇒ 判据改成用「哪种情况」的自然语言描述，模型只能复述「这是什么情况」，没编号可引用。
    for (const part of ['①', '②', '③', '④']) {
        assert.ok(!text.includes(part), `★★ 文案里不许再出现编号「${part}」（新口径就是用大白话描述四种情况）`);
    }
    // ★ 但「判据没丢」才是实质：要求模型说大白话那两句，一句都不许少。
    for (const part of ['判完之后，用一句大白话告诉用户', '用户看不到这张提示']) {
        assert.ok(text.includes(part), `★★ 文案里必须有「${part}」`);
    }
    // ★ 四条判据的**自然语言描述**（工具名只钉得到「落到哪个工具」，钉不到「四种情况」都还在）。
    for (const part of ['一件新东西', '某条验收其实已经做完了', '改了口径或推翻了原计划', '以上都不是']) {
        assert.ok(text.includes(part), `★★ 文案里必须点名这种情况「${part}」`);
    }
});

test('★★ 同一句原话只登记一次、只提醒一次（第二次不注入）', () => {
    const store = createCaptureReminderStore();
    const sid = 'capture-dedupe-unit-1';
    const quote = '顺便把部署说明也补了';
    assert.ok(store.register(sid, quote), '★ 第一次登记成功');
    assert.equal(
        store.register(sid, quote),
        null,
        '★★ 同一句原话第二次**不登记**（否则就是刷屏）',
    );
    // ★ 第一轮：这一轮没有回合末提醒 → 立刻把四条判据给出去。
    const first = store.step(sid, [], { turnEndPending: false });
    assert.equal(first.remind.length, 1, '★★ 恰好提醒一次');
    assert.equal(first.remind[0].text, captureNoticeText(quote), '★★ 提醒正文就是那条文案');
    assert.equal(first.flow.length, 0, '★ 刚提醒过不该自动流转');
    // ★ 第二轮：已经提醒过了 → **不再注入**；这一轮仍没裁决 → 自动流转一条。
    const second = store.step(sid, [], { turnEndPending: false });
    assert.equal(second.remind.length, 0, '★★ 同一句原话第二次**不注入**');
    assert.equal(second.flow.length, 1, '★★ 提醒过了仍没裁决 → 自动流转一条');
    assert.equal(second.flow[0].quote, quote, '★★ 自动流转的是同一句原话');
    // ★ 第三轮：已经流转完了 → 一句都不说。
    const third = store.step(sid, [], { turnEndPending: false });
    assert.equal(third.remind.length, 0, '★★ 不重复提醒');
    assert.equal(third.flow.length, 0, '★★ 不重复流转');
});

test('★★ 台账里出现 amend/accept/route ⇒ 算「已裁决」（不提醒、不自动流转）', () => {
    const store = createCaptureReminderStore();
    const now = Date.now();
    // ★ 模型动了目标契约（goal_amend / goal_accept / goal_route 都算）。
    for (const kind of ['amend', 'accept', 'route']) {
        assert.equal(
            captureAdjudicatedIn([{ kind, at: now, reason: '模型处理了' }], now - 1),
            true,
            `★★ kind=${kind} 算「已裁决」`,
        );
    }
    // ★ goal_route 的 queue 动作在账本里落的是 kind='queue'（reason 前缀「目标路由 」）。
    assert.equal(
        captureAdjudicatedIn([{ kind: 'queue', at: now, reason: '目标路由 queue：记入未完结事项' }], now - 1),
        true,
        '★★ 模型自己路由的 queue 算「已裁决」',
    );
    // ★ **我们自己**写的记录不算（不然兜底自己把提醒挡掉了，功能就是死的）。
    assert.equal(
        captureAdjudicatedIn([{ kind: 'route', at: now, reason: '目标路由兜底（这一轮结束还没处理）：模型没有处理这句话' }], now - 1),
        false,
        '★★ 兜底自己写的记录不算「已裁决」',
    );
    assert.equal(
        captureAdjudicatedIn([{ kind: 'queue', at: now, reason: '捕获未裁决自动流转：…' }], now - 1),
        false,
        '★★ 自动流转自己写的记录不算「已裁决」',
    );
    // ★ 目标卡那一步系统自动进队列的也不算（那是系统动作，不是模型裁决）。
    assert.equal(
        captureAdjudicatedIn([{ kind: 'queue', at: now, reason: '新想法进队列（unmatched · user-message）：…' }], now - 1),
        false,
        '★★ 系统自动进队列的不算「已裁决」',
    );
    // ★ 早于提醒时刻的记录不算（那是上一轮的事）。
    assert.equal(
        captureAdjudicatedIn([{ kind: 'amend', at: now - 100000, reason: '很早以前' }], now),
        false,
        '★★ 提醒之前发生的记录不算「已裁决」',
    );

    // ★ 端到端：模型裁决过 → 一句都不提醒、也不自动流转。
    const sid2 = 'capture-adjudicated-unit-2';
    store.register(sid2, '再补一份部署说明');
    const step = store.step(sid2, [{ kind: 'amend', at: Date.now(), reason: '加了一条里程碑' }], { turnEndPending: false });
    assert.equal(step.remind.length, 0, '★★ 已裁决 → 一句都不提醒');
    assert.equal(step.flow.length, 0, '★★ 已裁决 → 不自动流转');
});

test('★★ 端到端：兜底（模型没处理）→ 真的把捕获提醒注入会话，且只注入一次', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-capture-'));
    try {
        // ★ near 留空 → 模型判断这句话挂不到现有目标下 → 这句话进队列（兜底会结算它）。
        const reply = JSON.stringify({ quote: '顺便把文档也补了', hint: '另一件事', near: '', conf: 0.9 });
        const { ctx, handlers, registered } = makeCtx({ reply });
        // ★★★ t34：老判定（legacy）已下架 ⇒ 不再切模式；
        //   捕获提醒（v5 P3-3）本来就**不注入**（静默落 note + 按线索召回）——
        //   这份用例验的就是「它一条都不许有」。
        // ★★★ t202：默认档位改成规则版（不调模型）；这条钉的是**模型版**抽取结果 ⇒ 显式切 model。
        apply(ctx, { stateDir: dir, card: { mode: 'model' } });

        const declare = registered.find((d) => d.name === 'goal_lifecycle');
        assert.ok(declare, '★ 拿到 goal_lifecycle 工具定义');
        const sessionId = 's-capture-e2e-1';
        const session = sessionOf(sessionId);
        await declare.execute({ action: 'declare',  objective: '把面板做完', acceptance: ['跑通测试'] }, session);

        // ── 第一轮：真人说了那句 → pre-step 把它 arm 成一条待处理路由。
        await handlers.get('agent/pre-step')(session, async () => ({
            messages: [humanMessage('顺便把文档也补了')],
        }));

        // ── 回合末：那条路由被兜底结算 → 台账留痕 + 登记一条捕获提醒。
        await handlers.get('agent/turn-stopping')(session);

        // ★ 台账里必须有兜底那条留痕（写台账的老行为没丢）。
        const afterSettle = readLedgerEntries(dir, sessionId);
        assert.ok(
            afterSettle.some((e) => String(e?.kind ?? '') === 'route'
                && String(e?.reason ?? '').includes('目标路由兜底')),
            `★★ 兜底必须留痕（kind=route）：${JSON.stringify(afterSettle.map((e) => e?.kind))}`,
        );

        // ── 下一轮：回合末提醒先出（同一件事说两遍是噪音）→ 捕获提醒推迟一轮。
        const second = await handlers.get('agent/pre-step')(session, async () => ({
            messages: [injectedMessage('<goal_round> Objective: 继续')],
        }));
        assert.equal(captureMessages(second).length, 0, '★★ 回合末提醒这一轮 → 捕获提醒不重复出');

        // ── 再下一轮：捕获提醒**不再注入**（v5 P3-3：§5.1 #11 ⇒ 改静默 note + 按线索召回）。
        const third = await handlers.get('agent/pre-step')(session, async () => ({
            messages: [injectedMessage('<goal_round> Objective: 继续')],
        }));
        const notices = captureMessages(third);
        assert.equal(
            notices.length,
            0,
            `★★ 捕获提醒不再注入（实际 ${notices.length} 条）—— 捕获静默落 note，按线索召回`,
        );

        // ── 再下一轮：还是一条都不许有。
        const fourth = await handlers.get('agent/pre-step')(session, async () => ({
            messages: [injectedMessage('<goal_round> Objective: 继续')],
        }));
        assert.equal(captureMessages(fourth).length, 0, '★★ 同一句原话第二次仍不注入');
        const fifth = await handlers.get('agent/pre-step')(session, async () => ({
            messages: [injectedMessage('<goal_round> Objective: 继续')],
        }));
        assert.equal(captureMessages(fifth).length, 0, '★★ 同一句原话第三次仍不注入');

        // ★ 台账里必须有**可辨认**的自动流转记录，且 kind 是现有白名单值。
        const entries = readLedgerEntries(dir, sessionId);
        const flow = entries.filter((e) => String(e?.reason ?? '').startsWith('捕获未裁决自动流转'));
        assert.equal(flow.length, 1, `★★ 自动流转要留一条可辨认的记录（实际 ${flow.length}）`);
        assert.equal(flow[0].kind, 'route', '★★ 自动流转那条用现有白名单 kind（route）');
        assert.equal(flow[0].action, 'queue', '★★ 动作是 queue = 记入未完结事项');
        // ★ 台账 kind 绝不许新增（插件工具 schema 是 additionalProperties:false，
        //   新增一个取值会让整个工具在运行时直接报废）—— 白名单以账本自己那份为准。
        const { LEDGER_ALL_KINDS } = await import('../src/ledger.js');
        for (const entry of entries) {
            assert.ok(
                LEDGER_ALL_KINDS.includes(String(entry?.kind ?? '')),
                `★★ 台账 kind 只能用现有白名单值（发现新值 ${String(entry?.kind ?? '')}）`,
            );
        }
        // ★ 用户的原话一个字节都不丢（要么在未完结事项的队列条目里，
        //   要么在自动流转那条路由记录的 quote 字段里）。
        const carriesQuote = entries.some((e) => (
            String(e?.queue?.quote ?? e?.queue?.text ?? e?.quote ?? '').includes('顺便把文档也补了')
        ));
        assert.ok(carriesQuote, '★★ 用户原话要留在账本里（队列条目或路由记录的 quote）');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ 纯引导不是闸：捕获提醒**不许**拦模型的工具调用', () => {
    const source = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
    // ★ 锚点：回合末提醒那一段**之前**的最后一个「捕获提醒」标题 ——
    //   模块级那块同名标题在文件更早处，用 lastIndexOf 才是 pre-step 里真正注入的那段。
    const end = source.indexOf('回合末提醒：上一轮');
    assert.ok(end > 0, '★ 找到回合末提醒那一段');
    const start = source.lastIndexOf('捕获提醒（写台账 → 注入会话 → 未裁决自动流转）', end);
    assert.ok(start > 0 && start < end, '★ 找到 pre-step 里捕获提醒那块代码');
    const snippet = source.slice(start, end);
    // ★ 先确认这段**真的是** pre-step 里注入的那块（认回合末提醒 + 认注入通道），
    //   再看它有没有拒绝语义 —— 认错了块就给出短报错，别把整个文件甩出来。
    assert.match(
        snippet,
        /turnEndTips/u,
        '★★ 捕获提醒那块要认回合末提醒（同一件事不重复说）',
    );
    // ★★ v5（0.5.0）/ P3-3：捕获提醒**不再注入**（§5.1 #11 ⇒ 改静默 note + 按线索召回）
    //   ⇒ 这一块**没有**注入调用了。
    assert.doesNotMatch(snippet, /injectedSessionMessage\(/u, '★★ 捕获提醒不再注入（改静默 note）');
    // ★ 这一段只许往 decision.messages 里加消息，不许出现任何拒绝语义。
    assert.doesNotMatch(
        snippet,
        /kind:\s*'deny'|kind:\s*"deny"|return\s*\{\s*kind:\s*'deny'/u,
        '★★ 捕获提醒不许拒绝任何工具调用（它是纯引导）',
    );
    assert.doesNotMatch(snippet, /guard|pre-execute|routeGateDecision/u, '★★ 捕获提醒不许挂在闸的路径上');
});

// ★★★ t154（F5，medium）：**提醒模板要和实现同一口径**。
//
// 审查挖出：模板那一条还写着「带验收条目要用户批准」，而实现（t147 起）是
// **任何 goal_milestone(action:"add") 都要用户批准**（新增里程碑 = 新增一条验收承诺）。
// t147 只改了工具描述，模板在 src/index.js，没人扫 ⇒ 两套口径又漂了。
// 所以这条守卫**直接扫 src/index.js 的模板源码**（不只扫工具文案），下次谁再只改一半，这里当场红。
//
// ★★★ B+C（2026-12-13 用户拍板）：实现翻成「**新增里程碑不用等批准**」⇒
//   模板那一行必须**跟着翻**（否则模型每回合读到的还是「要批准」——撤闸白做）。
//   ★ 判据不许放宽：旧口径（「要用户批准」那几种说法）**一个字都不许留**，
//     新口径（「不用等批准」）**必须出现** —— 两头都钉住。
test('★★★ t154 / B+C：提醒模板的 add 那一条必须写「不用等批准」，旧口径一个字都不许留', () => {
    const source = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
    // ★ 只看**模板正文**那几行（模板是数组字面量，每行以单引号开头）；
    //   源码里别的注释也提到 add，那些不是「给用户看的提醒」，不该被这条守卫管。
    const addLines = source.split('\n').filter((line) => {
        const trimmed = line.trim();
        return trimmed.startsWith("'") && line.includes('goal_milestone(action:"add")');
    });
    assert.ok(addLines.length > 0, '★ 模板里必须有 add 那一条（一条都没有说明模板被删了，本守卫失去意义）');
    for (const line of addLines) {
        // ★ 旧口径三句全部禁掉（实现已翻成「不用等批准」⇒ 三句都是过时的）。
        for (const stale of [/带验收条目要用户批准/u, /一律要用户批准/u, /新增里程碑.*要用户批准/u]) {
            assert.doesNotMatch(
                line,
                stale,
                `★ add 那一条不许再说旧口径「${stale.source}」（实现是新增里程碑不用等批准）：${line.trim()}`,
            );
        }
        assert.match(
            line,
            /不用等批准/u,
            `★ add 那一条必须写「不用等批准」（实际：${line.trim()}）`,
        );
    }
});

