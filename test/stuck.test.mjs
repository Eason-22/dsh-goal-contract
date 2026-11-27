import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
    DEFAULT_STUCK_CONFIG,
    INTERRUPT_KINDS,
    MAX_STUCK_THRESHOLD,
    STUCK_ACTIONS,
    detectStuck,
    normalizeStuckConfig,
    stuckFingerprint,
    stuckInstruction,
} from '../src/stuck.js';

test('★ 轮次控制配置：非法值一律退回默认，不许让插件装不上', () => {
    const fallback = normalizeStuckConfig(undefined);
    assert.equal(fallback.threshold, DEFAULT_STUCK_CONFIG.threshold);
    assert.equal(fallback.action, DEFAULT_STUCK_CONFIG.action);
    assert.equal(fallback.note, '', '没配置时不该有告警');

    // 阈值非法
    for (const bad of [0, -3, 1.5, 'abc', null]) {
        const cfg = normalizeStuckConfig({ threshold: bad });
        assert.equal(cfg.threshold, DEFAULT_STUCK_CONFIG.threshold, `threshold=${bad} 应退回默认`);
        assert.match(cfg.note, /threshold/, '退回默认时要说明原因');
    }

    // 阈值超上限要压到上限（防止配成 100 等于关掉）
    const tooBig = normalizeStuckConfig({ threshold: 999 });
    assert.equal(tooBig.threshold, MAX_STUCK_THRESHOLD);
    assert.match(tooBig.note, /上限/);

    // 动作非法
    const badAction = normalizeStuckConfig({ action: 'auto-fix' });
    assert.equal(badAction.action, DEFAULT_STUCK_CONFIG.action);
    assert.match(badAction.note, /action/);

    // 合法值原样保留
    const ok = normalizeStuckConfig({ threshold: 3, action: 'report-only' });
    assert.equal(ok.threshold, 3);
    assert.equal(ok.action, 'report-only');
    assert.equal(ok.note, '');
});

test('★ 轮次控制指纹：同一个错误的不同样貌必须算同一个（路径/行号/数字不能把它拆开）', () => {
    const a = stuckFingerprint('pwsh', "Error: Cannot find module './package.json' at C:\\Users\\a\\x.cjs:12:5");
    const b = stuckFingerprint('pwsh', "Error: Cannot find module './package.json' at D:\\b\\y.cjs:99:1");
    assert.equal(a, b, '★ 只有路径和行号不同 → 必须归一化成同一个指纹');

    const c = stuckFingerprint('pwsh', 'Error: 执行失败 0x80004005 code=1234');
    const d = stuckFingerprint('pwsh', 'Error: 执行失败 0x90005005 code=9999');
    assert.equal(c, d, '★ 只有哈希和数字不同 → 同一个指纹');

    // 不同工具 / 不同错误形状 → 不同指纹
    assert.notEqual(stuckFingerprint('write', 'permission denied'), stuckFingerprint('edit', 'permission denied'),
        '★ 工具名不同就是不同的问题');
    assert.notEqual(stuckFingerprint('write', 'permission denied'), stuckFingerprint('write', 'not found'),
        '★ 错误形状不同就是不同的问题');

    // 信息不足时返回空串，不参与判定
    assert.equal(stuckFingerprint('', 'whatever'), '');
});

test('★ 轮次控制判定：连续才算卡住，中间断过就不算（防止「换了个问题也算」）', () => {
    const fp = stuckFingerprint('write', 'permission denied');
    const other = stuckFingerprint('write', 'disk full');

    // 连续 3 轮同一指纹，阈值 2 → 命中
    const consecutive = detectStuck(
        [{ fingerprint: fp, turn: 1 }, { fingerprint: fp, turn: 2 }, { fingerprint: fp, turn: 3 }],
        { threshold: 2 },
    );
    assert.equal(consecutive.hit, true);
    assert.equal(consecutive.streak, 3, '连续次数要如实报出');
    assert.deepEqual(consecutive.turns, [1, 2, 3]);

    // 中间断过 → 不命中
    const broken = detectStuck(
        [{ fingerprint: fp, turn: 1 }, { fingerprint: other, turn: 2 }, { fingerprint: fp, turn: 3 }],
        { threshold: 2 },
    );
    assert.equal(broken.hit, false, '★ 中间换过问题就不算「连续没进展」');

    // 阈值 2 但只有 1 轮 → 不命中
    const once = detectStuck([{ fingerprint: fp, turn: 1 }], { threshold: 2 });
    assert.equal(once.hit, false);

    // 同一轮里多次失败只算一轮（否则一轮连试三次就触发了）
    const sameTurn = detectStuck(
        [{ fingerprint: fp, turn: 5 }, { fingerprint: fp, turn: 5 }, { fingerprint: fp, turn: 5 }],
        { threshold: 2 },
    );
    assert.equal(sameTurn.streak, 1, '★ 同一 turn 内多次失败只算一轮');
    assert.equal(sameTurn.hit, false);
});

test('★ 轮次控制文案：三种动作必须给出不同且可执行的指令，非法动作返回空串', () => {
    const detail = { count: 3, toolName: 'write', reason: 'permission denied' };
    const texts = {};
    for (const action of STUCK_ACTIONS) {
        const text = stuckInstruction(action, detail);
        assert.ok(text.length > 20, `${action} 的指令不能是空话`);
        assert.match(text, /轮次控制/, `${action} 必须自报身份`);
        assert.match(text, /连续 3 轮/, `${action} 必须给出真实轮数读数`);
        texts[action] = text;
    }
    // 三种文案必须真的不同（否则「配置了三种动作」就是假的）
    assert.notEqual(texts['report-only'], texts.research);
    assert.notEqual(texts.research, texts['research-after']);
    assert.notEqual(texts['report-only'], texts['research-after']);

    // 三种动作**都要**要求留痕：连「停下汇报」也要把结论写进账本 ——
    // 否则汇报只存在于这一轮的上下文里，下一轮又忘了刚才查过什么（这是真实踩过的坑）。
    for (const action of STUCK_ACTIONS) {
        assert.match(texts[action], /写进账本/, `★ ${action} 必须要求把结论写进账本，不能只活在上下文里`);
    }
    assert.match(texts['research-after'], /汇报/, 'research-after 必须同时要求汇报');

    assert.equal(stuckInstruction('auto-fix', detail), '', '非法动作返回空串，由调用方决定怎么办');
});

test('★ 轮次控制：同一回合里同一错误连续失败 6 次也算卡住（专治子代理原地重试）', () => {
    // 用户原话：「记得要覆盖子代理，因为我昨天就遇到过一个子代理自己一直重试了几十次，耗时 1 小时」。
    // 原来的判据只认「跨轮」，同轮内的重复失败会被去重合并 → streak 永远到不了阈值。
    const sameTurn = [];
    for (let i = 0; i < 6; i += 1) sameTurn.push({ fingerprint: 'write::t h r o w', turn: 3 });
    const hit = detectStuck(sameTurn, { threshold: 2 });
    assert.equal(hit.hit, true, '★ 6 次同轮失败必须触发');
    assert.equal(hit.reason, 'same-turn', '★ 必须标明是「同轮」而不是「跨轮」');
    assert.equal(hit.streak, 6);

    const five = sameTurn.slice(0, 5);
    assert.equal(detectStuck(five, { threshold: 2 }).hit, false, '5 次还没到 6，不触发');

    // 跨轮判据仍然有效（不能被同轮判据顶掉）
    const crossTurn = [
        { fingerprint: 'write::t h r o w', turn: 1 },
        { fingerprint: 'write::t h r o w', turn: 2 },
    ];
    const cross = detectStuck(crossTurn, { threshold: 2 });
    assert.equal(cross.hit, true, '跨轮判据不许被同轮判据顶掉');
    assert.notEqual(cross.reason, 'same-turn');
});

test('★ 轮次控制 · 强制打断配置：缺省与老配置都走默认（三项默认关闭；阈值 工具失败 6 / 循环 3 / 文本重复 30）', () => {
    // 默认值本身（UI 与运行时读的是它）
    assert.deepEqual(DEFAULT_STUCK_CONFIG.interrupt, {
        toolFail: { enabled: false, max: 6 },
        loop: { enabled: false, max: 3 },
        textRepeat: { enabled: false, max: 30 },
    });

    // 空配置 → 三个检测器都是默认
    const empty = normalizeStuckConfig({});
    assert.deepEqual(empty.interrupt, {
        toolFail: { enabled: false, max: 6 },
        loop: { enabled: false, max: 3 },
        textRepeat: { enabled: false, max: 30 },
    });
    assert.equal(empty.note, '', '没配置时不该有告警');

    // ★ 老配置（完全没有 interrupt）→ 用默认，且**不报错、不告警**
    const legacy = normalizeStuckConfig({
        enabled: true,
        threshold: 3,
        action: 'research-after',
        sameTurnMax: 6,
        sameTurnAction: 'research-docs',
    });
    assert.deepEqual(legacy.interrupt, {
        toolFail: { enabled: false, max: 6 },
        loop: { enabled: false, max: 3 },
        textRepeat: { enabled: false, max: 30 },
    });
    assert.equal(legacy.note, '', '★ 老配置读进来不许报错');
    assert.deepEqual(legacy.notes, [], '★ 老配置读进来不许有告警条目');

    // 只读常量：UI 与运行时遍历用同一份，不再各写一份字符串
    assert.ok(Object.isFrozen(INTERRUPT_KINDS), 'INTERRUPT_KINDS 必须是只读的');
    assert.deepEqual([...INTERRUPT_KINDS], ['toolFail', 'loop', 'textRepeat']);
});

test('★ 轮次控制 · 强制打断配置：三个检测器各自独立可调（关一个只关它自己）', () => {
    // ★ 2026-11-27 修正测法：三项默认都是 false（用户拍板「默认不打断」），
    //   所以「只关一个、看另一个是否还是 true」在默认值下无论连累与否都会得到 false —— 测不出独立性。
    //   改成：先把三个都显式打开，再只关一个 → 另两个必须仍然为 true，这才是可证的独立性。
    const cfg = normalizeStuckConfig({
        interrupt: {
            toolFail: { enabled: false },
            loop: { enabled: true },
            textRepeat: { enabled: true },
        },
    });
    assert.equal(cfg.interrupt.toolFail.enabled, false, '★ 只有显式 false 才算关');
    assert.equal(cfg.interrupt.loop.enabled, true, '★ 关一个不许连累另一个');
    assert.equal(cfg.interrupt.textRepeat.enabled, true, '★ 关一个不许连累另一个');
    assert.equal(cfg.interrupt.toolFail.max, 6, '关掉开关不许动阈值');
    assert.equal(cfg.interrupt.loop.max, 3);
    assert.equal(cfg.interrupt.textRepeat.max, 30);
    assert.equal(cfg.note, '', '合法配置不许有告警');

    // 对照组：只写 enabled、没写 max → max 仍走默认
    const partial = normalizeStuckConfig({ interrupt: { loop: { enabled: true } } });
    assert.equal(partial.interrupt.loop.max, 3);
});

test('★ 轮次控制 · 强制打断配置：非法阈值一律回默认并说明（0 / 99 / abc 三种分别）', () => {
    for (const bad of [0, 99, 'abc']) {
        const cfg = normalizeStuckConfig({ interrupt: { loop: { max: bad } } });
        assert.equal(cfg.interrupt.loop.max, 3, `interrupt.loop.max=${JSON.stringify(bad)} 应回默认 3`);
        assert.match(cfg.note, /interrupt\.loop\.max/, '退回默认时要说明是哪一项');
        assert.ok(cfg.notes.length > 0, '说明要能逐条拿出来');
    }

    // 非法只影响它自己：另两个检测器照旧
    const cfg = normalizeStuckConfig({ interrupt: { loop: { max: 99 } } });
    assert.equal(cfg.interrupt.toolFail.max, 6, '★ 非法不许连累别的检测器');
    assert.equal(cfg.interrupt.textRepeat.max, 30, '★ 非法不许连累别的检测器');
    assert.equal(cfg.interrupt.toolFail.enabled, false);
    assert.equal(cfg.interrupt.textRepeat.enabled, false);
});

test('★ 轮次控制 · 强制打断配置：合法值原样保留 + 返回值是深拷贝（改不动默认）', () => {
    // 对照组：合法值原样保留
    const cfg = normalizeStuckConfig({ interrupt: { textRepeat: { max: 5 } } });
    assert.equal(cfg.interrupt.textRepeat.max, 5, '★ 合法值原样保留');
    assert.equal(cfg.note, '', '合法值不许有告警');

    // 深拷贝：调用方改了返回值，不许污染 DEFAULT_STUCK_CONFIG
    cfg.interrupt.textRepeat.max = 99;
    cfg.interrupt.toolFail.enabled = false;
    assert.equal(DEFAULT_STUCK_CONFIG.interrupt.textRepeat.max, 30, '★ 默认值不许被返回值改坏');
    assert.equal(DEFAULT_STUCK_CONFIG.interrupt.toolFail.enabled, false, '★ 默认值不许被返回值改坏');

    // 两次归一化互不影响（各自一份深拷贝）
    const again = normalizeStuckConfig({});
    assert.equal(again.interrupt.textRepeat.max, 30);
    assert.equal(again.interrupt.toolFail.enabled, false);
});
