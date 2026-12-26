/**
 * ★★ task-120：承诺的**显示标记**（「（共享）」/「（无期限）」）—— 文案与判重。
 *
 * ★ 为什么这两条必须钉死（合并验收发现的漏洞）：
 *   ① **标记会稀释 G6 判重**。账本的 content 带着显示用的标记尾巴，而 content 会
 *      **回流进判重种子**（`promiseKnownSeed` 把已有欠账的 content 并进 known，
 *      G6 拿它判重）。标记是给人看的后缀，不是承诺的一部分 —— 让它参与判重，
 *      「同一句话别记两遍」就会被悄悄稀释掉（实测：「我把清单发你」vs
 *      「我把清单发你了」本该判 G6 重复，种子带上「（无期限）」后就判不出来了，
 *      差异率被标记撑到 20% 以上）。
 *      ⇒ 代码里有一层对冲（种子先 `stripPromiseFlagMarkers` 再进 G6），
 *        **但没有任何测试守着它**：以后谁改一下标记文案，判重会静默失效，
 *        而全量测试照样全绿。
 *   ② **标记文案本身**是用户看得见的东西：面板上那条承诺尾巴上写着什么，
 *      是用户直接读到的文案，不是内部字段。
 *
 * ★ 这份用例怎么钉：
 *   - 判重那条走**真实捕获链路**（`apply` → `session/event` → `agent/turn-stopping`），
 *     不重写一遍「剥标记」的逻辑 —— 重写一遍的话，代码里的对冲被删了用例也发现不了。
 *   - 每条都带**对照组**：同一句话在「账本里没有那条承诺」时必须真的被记进去。
 *     没有对照组的话，「没记第二遍」有可能只是因为那句话压根没被捕获（恒真断言）。
 */
import '../src/ledger.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { apply } from '../src/index.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/promise-flag-marker.test.mjs' });

/**
 * 假宿主：事件处理器收进 Map，工具定义收进数组。
 *
 * ★ 照 test/turn-end-tip.test.mjs 里那条**已验证**的配方抄的（那里也驱动
 *   `agent/pre-step` / `agent/turn-stopping`），别自己另发明。
 *
 * ★ 这里**不给 llm**：承诺改写那步（`rewritePromiseSentence`）拿不到模型就退回原句，
 *   于是 content 里的可读正文 == 捕获到的原句 —— 断言可以逐字写死，不必依赖模型输出。
 */
const makeCtx = () => {
    const handlers = new Map();
    const registered = [];
    const ctx = {
        logger: { info() {}, warn() {}, debug() {}, error() {} },
        provide: () => {},
        inject: (_deps, cb) => cb({
            tools: { register: (d) => { registered.push(d); return () => {}; }, guard: () => () => {} },
            effect: () => {},
        }),
        reflect: { get: () => undefined },
        on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    return { ctx, handlers, registered };
};

/**
 * 捕获到的承诺记录（**新口径**：承诺落成**一条未完结事项 note**；老口径是欠账）。
 *
 * ★ 为什么要两个都读：0.4.0 的承诺落成欠账，0.5.0 起落成 note（面板同一句不许两遍）。
 *   这里把两边的内容统一成 {content, source, type}，断言不用改口径。
 * ★ 顺带钉住 O2：同一句**不许**既在 note 又在欠账里（面板同一句两遍）。
 */
const promiseRecordsOf = async (service, sessionId) => {
    const notes = await service.notes.list(sessionId);
    // ★ 原话（reason 那一格）只在**账本的 note 事件**里 —— notes.list() 的投影没带它
    //   （notes.js 的 reduceNotes 不归约 reason ⇒ 面板侧看不到；账本侧查得到）。
    const noteEvents = await service.ledger.history(sessionId);
    const reasonOf = (id) => String(
        noteEvents.find((one) => String(one?.kind ?? '') === 'note'
            && String(one?.note?.id ?? '') === id)?.note?.reason ?? '',
    );
    const fromNotes = notes
        .filter((one) => one.source === 'user-request' || one.source === 'model-promise')
        .map((one) => ({
            content: String(one.text ?? ''),
            reason: reasonOf(String(one.id ?? '')),
            source: one.source === 'model-promise' ? 'auto-assistant' : 'auto',
            type: 'promise',
        }));
    const debts = (await service.ledger.debts(sessionId)).filter((one) => one.type === 'promise');
    return [...fromNotes, ...debts];
};

/** 把一句模型输出喂进这个会话的助手缓冲（真实链路：宿主推 `assistant/message` 事件）。 */
const feedAssistantText = (handlers, sessionId, text) => {
    handlers.get('session/event')({ id: sessionId }, {
        type: 'assistant/message',
        data: { message: { content: [{ type: 'text', text }] } },
    });
};

/**
 * ★★ task-126：把一句**用户说的话**喂进这个会话（真实链路：宿主推 `agent/pre-step`，
 *   上下文里带一条真人消息）。
 *
 * ★ 为什么必须有这条通道（task-126 之后）：
 *   规则层现在记**两本** —— 用户说的（`source='auto'`）与助手说的（`source='auto-assistant'`）。
 *   显示标记（共享 / 无期限）**只加在用户说的那一条上** ⇒ 断言标记文案必须走这条通道；
 *   助手那一条的标记**不许有**（另有专门用例钉死）。
 */
const feedUserText = async (handlers, sessionId, text) => {
    await handlers.get('agent/pre-step')(
        { agent: { session: { id: sessionId } } },
        async () => ({
            messages: [{
                role: 'user',
                source: { kind: 'user' },
                id: 'h1',
                content: [{ type: 'text', text }],
            }],
        }),
    );
};

// ══ ① G6 判重不被标记稀释 ═══════════════════════════════════════════════
//
// ★ 场景（真实发生过的那种）：模型说了一次「清单我回头发你」，规则层把它记进账本，
//   content 是改写后的可读正文「我会把清单发你」+ 显示标记尾巴。下一轮模型又说
//   「我把清单发给你」—— **同一件事**，不许再记一遍。
//
// ★★ task-126：模型说的话进的是**助手那一本**（`source='auto-assistant'`），
//   所以种子也必须是助手那本 —— 两组互不判重（用户组与助手组各判各的）。
//   ★ 这条用例现在钉的是「**同一本**里不许记两遍」，跨本不判重是另一条用例的事。
//
// ★ 关键点：账本里那条的 **evidence（原话）** 记的是「清单我回头发你」，跟本轮
//   候选句差得很远（G6 判不重）；**只有 content 那一项**跟候选句近 ——
//   而 content 尾巴上带着显示标记。于是「标记有没有被剥掉」直接决定判重成不成立。

/** 账本里那条承诺的可读正文（三种标记情形共用同一个正文，只差尾巴上的标记）。 */
// ★ t230：助手侧加了精度闸（必须有将来时间词），这两句都带上「明天」；
//   仍保留「换了个说法」（REPEAT 多了「这份」），G6 的编辑距离判重照旧成立。
const READABLE = '我明天把清单发给你';
/** 本轮模型说的那句（跟上面那句是同一件事，换了个说法）。 */
const REPEAT = '我明天把这份清单发给你';
/** 账本那条的 evidence 里的原话（跟 REPEAT 差得远 —— 判重只能靠 content 那一项）。 */
const ORIG_QUOTE = '清单我回头发你';

/** 三种标记情形：只有无期限 / 只有共享 / 两个都有。 */
const MARKER_CASES = [
    { label: '只有（无期限）', marker: '（无期限）' },
    { label: '只有（共享）', marker: '（共享）' },
    { label: '两个都有', marker: '（共享）（无期限）' },
];

for (const { label, marker } of MARKER_CASES) {
    test(`★★ task-120：账本里已有带${label}标记的承诺 → 同一件事再说一遍不许记第二遍`, async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-promise-flag-dup-'));
        try {
            const { ctx, handlers } = makeCtx();
            const service = apply(ctx, { stateDir: dir });
            const sid = 's-flag-dup';

            // ① 先把那条带标记的承诺记进账本（content = 可读正文 + 标记尾巴）。
            //   ★★ task-126：模型说的话进**助手那一本** ⇒ source='auto-assistant'
            //   （种子必须与本轮候选句同本，G6 才挡得住；跨本不判重是另一条用例的事）。
            const seeded = await service.notes.add({
                sessionId: sid,
                text: READABLE + marker,
                cue: { keywords: ['承诺'] },
                source: 'model-promise',
            });
            assert.equal(seeded.ok, true, '★ 前置：带标记的那条承诺必须先记进账本');

            // ② 模型这一轮又说了同一件事。
            feedAssistantText(handlers, sid, REPEAT);
            await handlers.get('agent/turn-stopping')({ agent: { session: { id: sid } } });

            const debts = await promiseRecordsOf(service, sid);
            const promiseDebts = debts.filter((one) => one.type === 'promise');
            assert.equal(
                promiseDebts.length,
                1,
                `★★ 同一件事不许记第二遍（账本里本该只有那一条带${label}标记的承诺）`,
            );
            assert.equal(
                promiseDebts[0].content,
                READABLE + marker,
                '★ 留下的必须还是原来那条（带标记的），不许被第二条顶掉',
            );
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
}

test('★★ task-120：对照组 —— 同一句话在账本里没有那条承诺时，它必须真的被记进去', async () => {
    // ★ 没有这条对照组，上面三条就可能是**恒真断言**：
    //   万一那句话压根没被捕获（句式层没抓到 / 被别的闸判否），
    //   「没记第二遍」照样成立 —— 那这条用例就什么也没钉住。
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-promise-flag-ctl-'));
    try {
        const { ctx, handlers } = makeCtx();
        const service = apply(ctx, { stateDir: dir });
        const sid = 's-flag-control';

        feedAssistantText(handlers, sid, REPEAT);
        await handlers.get('agent/turn-stopping')({ agent: { session: { id: sid } } });

        const promiseDebts = await promiseRecordsOf(service, sid);
        assert.equal(
            promiseDebts.length,
            1,
            '★ 对照组：账本里没有那条承诺时，这句话必须真的被记进去（否则上面的断言是恒真的）',
        );
        // ★★ task-126：模型说的话进**助手那一本** ⇒ 没有「用户承诺」的显示标记。
        assert.equal(
            promiseDebts[0].content,
            REPEAT,
            '★★ 助手说的那条不带用户承诺的标记尾巴（标记只加在用户说的那一条上）',
        );
        assert.equal(
            promiseDebts[0].source,
            'auto-assistant',
            '★★ 助手说的那条 source 必须是 auto-assistant（助手那一本）',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ task-126：对照组 —— 用户说的同一句话进**用户那一本**，并且带着自己的标记尾巴', async () => {
    // ★ 与上面那条对照：同一句话，**谁说的**决定进哪一本、要不要带标记。
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-promise-flag-user-'));
    try {
        const { ctx, handlers } = makeCtx();
        const service = apply(ctx, { stateDir: dir });
        const sid = 's-flag-user';

        // ★ t230：这一条钉的是**用户侧**「无期限」标记 —— 用户侧没有精度闸，
        //   所以照旧用没有时间词的那句（助手侧改了，用户侧必须零变化）。
        const userUndated = '我把清单发给你';
        await feedUserText(handlers, sid, userUndated);
        await handlers.get('agent/turn-stopping')({ agent: { session: { id: sid } } });

        const promiseDebts = await promiseRecordsOf(service, sid);
        assert.equal(
            promiseDebts.length,
            1,
            '★ 用户说的那句话必须真的被记进去（否则「用户那一本」是空的，标记无从谈起）',
        );
        assert.equal(
            promiseDebts[0].content,
            userUndated + '（无期限）',
            '★★ 用户说的那条必须带着自己的标记尾巴',
        );
        assert.equal(
            promiseDebts[0].source,
            'auto',
            '★★ 用户说的那条 source 必须是 auto（用户那一本）',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ══ ② 标记文案：四种情形 ═══════════════════════════════════════════════
//
// ★ 「共享」= 复数第一人称（我们 / 咱们）；「无期限」= 只有动作、没有说什么时候做。
//   两个都成立时两个标记都加（共享在前，固定顺序）；都不成立时**一个字符都不加**。
//
// ★★ task-126：标记是**用户承诺**的标记 ⇒ 这四条走**用户说的**那条通道
//   （助手那一条的标记由下面那组「助手那条不许有标记」钉死）。

/** 四种情形 → 期望的 content 尾巴。 */
const MARKER_TEXT_CASES = [
    { label: '共享（我们…）', said: '我们明天把面板导出功能补上', expect: '我们明天把面板导出功能补上（共享）' },
    { label: '无期限（只有动作、没说什么时候）', said: '我把面板导出功能补上', expect: '我把面板导出功能补上（无期限）' },
    { label: '两个都有', said: '我们把面板导出功能补上', expect: '我们把面板导出功能补上（共享）（无期限）' },
    { label: '都没有', said: '我明天把面板导出功能补上', expect: '我明天把面板导出功能补上' },
];

for (const { label, said, expect } of MARKER_TEXT_CASES) {
    test(`★★ task-120：标记文案 —— ${label}`, async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-promise-flag-text-'));
        try {
            const { ctx, handlers } = makeCtx();
            const service = apply(ctx, { stateDir: dir });
            const sid = 's-flag-text';

            await feedUserText(handlers, sid, said);
            await handlers.get('agent/turn-stopping')({ agent: { session: { id: sid } } });

            const debts = await promiseRecordsOf(service, sid);
            assert.equal(debts.length, 1, '★ 这句话必须被记成一条承诺');
            assert.equal(
                debts[0].content,
                expect,
                `★★ 标记文案必须是「${expect}」（尾巴上的标记是用户直接读到的文案）`,
            );
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
}

test('★★ task-126：助手说的那句话 —— 一条承诺也不许带用户承诺的标记', async () => {
    // ★ 「标记只加在用户说的那一条上」（用户拍板 B）：助手自己说的话进助手那一本，
    //   尾巴上**一个标记都不许有**（不然面板上分不清哪句是自己的、哪句是助手说的）。
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-promise-flag-assistant-'));
    try {
        const { ctx, handlers } = makeCtx();
        const service = apply(ctx, { stateDir: dir });
        const sid = 's-flag-assistant';

        feedAssistantText(handlers, sid, '我们明天把面板导出功能补上');
        await handlers.get('agent/turn-stopping')({ agent: { session: { id: sid } } });

        const debts = await promiseRecordsOf(service, sid);
        assert.equal(debts.length, 1, '★ 助手说的这句话仍要记进账本（只是进助手那一本）');
        assert.equal(
            debts[0].content,
            '我们明天把面板导出功能补上',
            '★★ 助手说的那条不许带「（共享）/（无期限）」',
        );
        assert.equal(debts[0].content.includes('（'), false, '★★ 助手说的那条不许出现任何全角括号');
        assert.equal(debts[0].source, 'auto-assistant', '★★ 助手说的那条 source 必须是 auto-assistant');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ task-120：标记文案 —— 都没有时尾巴上不许多加一个字符', async () => {
    // ★ 「空串」这条最容易被人写成「加个空括号」或「加个空格」——
    //   面板上就多出一截看不懂的东西。这条把「一个字都不许多」钉死。
    // ★★ task-126：走**用户说的**那条通道（标记就住在那一本上，助手那条根本没标记可加）。
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-promise-flag-none-'));
    try {
        const { ctx, handlers } = makeCtx();
        const service = apply(ctx, { stateDir: dir });
        const sid = 's-flag-none';

        await feedUserText(handlers, sid, '我明天把面板导出功能补上');
        await handlers.get('agent/turn-stopping')({ agent: { session: { id: sid } } });

        const debts = await promiseRecordsOf(service, sid);
        assert.equal(debts.length, 1, '★ 这句话必须被记成一条承诺');
        assert.equal(
            debts[0].content,
            '我明天把面板导出功能补上',
            '★★ 没有标记时 content 必须一字不多（不许多空格 / 多括号 / 多任何字符）',
        );
        assert.equal(
            debts[0].content.includes('（'),
            false,
            '★★ 没有标记时 content 里不许出现任何全角括号',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
