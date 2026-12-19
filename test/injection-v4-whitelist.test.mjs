/**
 * 2026-12-19 v4 注入白名单守卫（t6）—— 真实扫描生产源码，不是只比常量。
 *
 * 最终口径（用户最新指令：旧 shortfall「轮次控制 · 软提示」整条删除）：
 *   · 允许的按类开关事件类恰好六项：subagent-interrupt / recall / closing-list /
 *     milestone-reminder / goal-create-reminder / goal-ask-followup；
 *   · 唯一的内部软提示审计 class：round-control（只由各 soft.*.enabled 触发器控制，
 *     不查旧 injection-toggles）；软提示文案工厂只剩 5 条，文案头统一；
 *   · 被删旧注入类 repeat-correction / repeat-soft / idle-guard / detector-notice /
 *     unhandled-message / task-notice / pending-question / session-status-line 不得复活
 *     （idle-guard 仅允许作为 `./idle-guard.js` 模块路径出现；pending-question 仅允许
 *     作为待答卡 data-role / 清理原因，不得作为注入 class）；
 *   · 旧 shortfall 整套：模块不在、源码/产物 0 命中、配置/UI/导出都不含 shortfall；
 *   · 旧固定句（旧空转三句、旧 118 字 shortfall 长文、旧 stuck 指令、写锁通知）源码与产物 0 命中；
 *   · 变异自证：把合法 className 改成被删类名 ⇒ 扫描函数必须报出违规；滚动注入点里冒出新名字也报出。
 *
 * 读数打印：扫描文件数 / 检查项数 / 命中数（见每条测试的 console.log 与断言里的实数）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as rules from '../src/rules.js';
import * as client from '../src/client.js';
import * as soft from '../src/round-control-soft.js';
import * as indexNs from '../src/index.js';
import { MILESTONE_REMINDER_CLASS } from '../src/milestone-reminder.js';
import { GOAL_CREATE_REMINDER_CLASS } from '../src/goal-create-reminder.js';
import { GOAL_ASK_FOLLOWUP_CLASS } from '../src/goal-ask-followup.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC_DIR = path.join(ROOT, 'src');
const DIST_CLIENT = path.join(ROOT, 'dist', 'client.js');
const CORE_FILES = ['index.js', 'rules.js', 'state-route.js', 'client.js'];
const ALL_SRC_FILES = fs.readdirSync(SRC_DIR).filter((name) => name.endsWith('.js')).sort();

const ALLOWED_EVENT_CLASSES = Object.freeze([
    'subagent-interrupt', 'recall', 'closing-list',
    'milestone-reminder', 'goal-create-reminder', 'goal-ask-followup',
]);
const ALLOWED_INTERNAL_CLASSES = Object.freeze(['round-control']);
const RETIRED_RAW_CLASSES = Object.freeze([
    'repeat-correction', 'repeat-soft', 'detector-notice', 'unhandled-message',
    'task-notice', 'session-status-line',
]);
const RETIRED_ALL = Object.freeze([
    'repeat-correction', 'repeat-soft', 'idle-guard', 'detector-notice',
    'unhandled-message', 'task-notice', 'pending-question', 'session-status-line',
]);

/** 去注释（保留字符串；行注释避开 URL 里的 `//`）。 */
const stripComments = (source) => String(source ?? '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');

const readCore = () => Object.fromEntries(CORE_FILES.map((name) => [name, fs.readFileSync(path.join(SRC_DIR, name), 'utf8')]));
const readAllProduction = () => {
    const out = ALL_SRC_FILES.map((name) => ({ name: `src/${name}`, text: fs.readFileSync(path.join(SRC_DIR, name), 'utf8') }));
    out.push({ name: 'dist/client.js', text: fs.readFileSync(DIST_CLIENT, 'utf8') });
    return out;
};

/** className 标识符能解析出的真实值（注入点用常量表达类名时）。 */
const IDENT_VALUES = new Map([
    ['ROUND_CONTROL_SOFT_CLASS', soft.ROUND_CONTROL_SOFT_CLASS],
    ['MILESTONE_REMINDER_CLASS', MILESTONE_REMINDER_CLASS],
    ['GOAL_CREATE_REMINDER_CLASS', GOAL_CREATE_REMINDER_CLASS],
    ['GOAL_ASK_FOLLOWUP_CLASS', GOAL_ASK_FOLLOWUP_CLASS],
]);

/**
 * 扫一段源码里的注入 className 表达式（字面量 + 允许的标识符）。
 * 不在白名单里的字面量 / 解析不出的标识符 ⇒ 违规。
 */
const injectionClassViolations = (sourceText, allowed = new Set([...ALLOWED_EVENT_CLASSES, ...ALLOWED_INTERNAL_CLASSES])) => {
    const live = stripComments(sourceText);
    const violations = [];
    const seen = [];
    for (const m of live.matchAll(/className\s*:\s*(?:'([^']+)'|"([^"]+)"|([A-Za-z_$][\w$]*))/g)) {
        const literal = m[1] ?? m[2];
        const ident = m[3];
        if (literal !== undefined) {
            seen.push(literal);
            if (!allowed.has(literal)) violations.push({ kind: 'literal', value: literal, snippet: m[0] });
        } else if (ident !== undefined) {
            const resolved = IDENT_VALUES.get(ident);
            seen.push(resolved ?? ident);
            if (resolved === undefined || !allowed.has(resolved)) violations.push({ kind: 'identifier', value: ident, resolved: resolved ?? null, snippet: m[0] });
        }
    }
    return { violations, seen };
};

/**
 * 扫已删类名在生产源码里的残留（去注释后的活代码）。
 * 仅两处清白例外由调用方在文本里先剔除/另判：
 *   · `./idle-guard.js` 模块路径（只剩 disarmNativeGoal）；
 *   · pending-question 仅作待答卡 data-role / cleared 原因（不作为注入 class，另外单独判）。
 */
const retiredClassHits = (entries) => {
    const hits = [];
    for (const { name, text } of entries) {
        const live = stripComments(text).replace(/['"`]\.\/idle-guard\.js['"`]/g, '');
        for (const cls of RETIRED_RAW_CLASSES) {
            if (live.includes(cls)) hits.push({ file: name, class: cls });
        }
        // idle-guard：剔除模块路径后按词边界判
        if (/(^|[^A-Za-z0-9_-])idle-guard([^A-Za-z0-9_-]|$)/.test(live)) hits.push({ file: name, class: 'idle-guard' });
        // pending-question：不得作为 class 赋值（className: 'pending-question' / class: 'pending-question'）
        if (/className\s*:\s*['"`]pending-question['"`]/.test(live) || /(^|[^A-Za-z0-9_$])class\s*:\s*['"`]pending-question['"`]/.test(live)) {
            hits.push({ file: name, class: 'pending-question' });
        }
    }
    return hits;
};

/** 源码任意位置（含注释；本仓 src 已无历史名）出现被删类名的原始命中，用来报告。 */
const rawClassHits = (entries, classes) => {
    const hits = [];
    for (const { name, text } of entries) {
        for (const cls of classes) {
            const n = text.split(cls).length - 1;
            if (n > 0) hits.push({ file: name, class: cls, count: n });
        }
    }
    return hits;
};

/** 旧固定句（旧空转三句 / 旧 118 字 shortfall / 旧 stuck 指令 / 写锁通知）。 */
const OLD_FIXED_PHRASES = Object.freeze([
    ['旧空转提示·第一次', '最近几轮看起来在重复同一件事，没有产生新的进展'],
    ['旧空转提示·第二次', '已经提醒过一次，最近几轮仍然没有新的进展'],
    ['旧空转升级', '已经连续多轮没有新的产出，两次提醒也用完了'],
    ['旧空转提醒头', '【空转提醒】'],
    ['旧空转第二次头', '【空转提醒·第二次】'],
    ['旧空转升级头', '【空转升级】'],
    ['旧空转暂停提示', '除了需要你拍板的内容，已经没有其他的工作需要处理'],
    ['旧停手句（WAITING_HUMAN_STOP_MESSAGE）', '二审说这条得你来定，目标已经停在这里等你拍板，不再空跑'],
    ['旧空转暂停语', '先暂停目标等你避免空转'],
    ['旧 shortfall 长文·第1句', '这件事累计已经没干好'],
    ['旧 shortfall 长文·第2句', '这是提醒，不是拦截：这一轮照常做事，不会被拦下'],
    ['旧 shortfall 长文·第3句', '请回看上面'],
    ['旧 shortfall 长文·第4句', '把那一条改对，而不是换个说法把同样的活再干一遍'],
    ['旧 shortfall 头', '【轮次控制 · 软提示 · 提醒】'],
    ['旧预警头', '【轮次控制·预警】'],
    ['旧拦截头', '【轮次控制 · 已拦截这一步】'],
    ['旧停轮头', '【轮次控制 · 已停止本轮】'],
    ['旧 stuck 头·同回合', '【轮次控制】同一个错误'],
    ['旧 stuck 头·跨轮', '【轮次控制】同一个问题'],
    ['旧 stuck 指令·停下汇报', '按当前配置：**立刻停下，向用户汇报**'],
    ['旧 stuck 指令·禁止原地重试', '不许再换参数试一次就当进展'],
    ['旧写锁通知头', '【写锁】'],
    ['旧写锁释放通知', '已释放（任务'],
]);

// ═══════════════════════════════════════════════════════════════════════════
// 一、生效表：事件类六项 + 唯一内部软提示 class round-control
// ═══════════════════════════════════════════════════════════════════════════

test('白名单①：rules/client 生效表恰好六个事件类 + 内部 class round-control；被删 8 类不在任何表里', () => {
    let checks = 0;
    const ok = (value, message) => { checks += 1; assert.ok(value, message); };

    assert.deepEqual([...rules.INJECTION_TOGGLE_CLASSES], [...ALLOWED_EVENT_CLASSES], 'rules 按类开关恰好六项（顺序固定）');
    assert.deepEqual([...client.INJECTION_TOGGLE_KEYS], [...ALLOWED_EVENT_CLASSES], 'client 镜像清单与 rules 逐字同序');
    assert.deepEqual(Object.keys(rules.INJECTION_TOGGLE_DEFAULTS).sort(), [...ALLOWED_EVENT_CLASSES].sort(), '默认表键 = 六类');
    assert.deepEqual([...rules.INJECTION_INTERNAL_CLASSES], [...ALLOWED_INTERNAL_CLASSES], '内部注入类只有 round-control');
    assert.equal(soft.ROUND_CONTROL_SOFT_CLASS, 'round-control', '软提示统一 class 是 round-control');
    assert.equal(Object.hasOwn(rules.INJECTION_TOGGLE_DEFAULTS, 'round-control'), false, 'round-control 不是用户可关的按类开关');
    for (const one of ALLOWED_EVENT_CLASSES) ok(rules.INJECTION_TOGGLE_DEFAULTS[one] === true, '六类默认开启：' + one);

    // round-control 无视旧 toggle（只由 soft.*.enabled 触发器控制）且仍有审计出口。
    ok(rules.injectionToggleEnabled({}, 'round-control') === true, '旧表为空时 round-control 放行');
    ok(rules.injectionToggleEnabled({ 'round-control': false, 'repeat-soft': false }, 'round-control') === true, '旧 round-control:false 残值不许压住 v4 软提示');
    ok(rules.injectionToggleEnabled({ recall: false }, 'recall') === false, '六事件类仍可关');
    ok(rules.injectionToggleEnabled({}, 'repeat-soft') === false, '已删旧类不在生效表');

    // client 的卡：只剩 event 一张，6 行；轮次控制 soft 只有 4 行、hard 只有 textRepeat。
    assert.equal(client.INJECTION_TOGGLE_CARDS.length, 1, '只有 event 一张按类卡（安全提醒卡已删）');
    assert.equal(client.INJECTION_TOGGLE_CARDS[0].id, 'event');
    assert.deepEqual(client.INJECTION_TOGGLE_CARDS[0].rows.map((one) => one.key), [...ALLOWED_EVENT_CLASSES], 'event 卡 6 行同序');
    assert.deepEqual(client.ROUND_CONTROL_SOFT_KINDS.map((one) => one.kind), ['toolFail', 'loop', 'textRepeat', 'idle'], '只提醒组恰好 4 项（无 shortfall）');
    assert.deepEqual(client.HARD_INTERRUPT_KINDS.map((one) => one.kind), ['textRepeat'], '强制打断只剩文本重复');
    for (const kind of ['toolFail', 'loop', 'textRepeat', 'idle']) ok(client.ROUND_CONTROL_SOFT_KINDS.some((one) => one.kind === kind), '只提醒组在：' + kind);
    ok(!client.ROUND_CONTROL_SOFT_KINDS.some((one) => /shortfall|交付没达到|用户驳回|自我验收/.test(String(one.kind) + String(one.label) + String(one.desc))), '只提醒组不得含 shortfall 行/文案');

    // 被删旧类不得在任何生效表/列表里。
    const tables = {
        INJECTION_TOGGLE_CLASSES: [...rules.INJECTION_TOGGLE_CLASSES],
        INJECTION_TOGGLE_DEFAULTS: Object.keys(rules.INJECTION_TOGGLE_DEFAULTS),
        INJECTION_INTERNAL_CLASSES: [...rules.INJECTION_INTERNAL_CLASSES],
        INJECTION_TOGGLE_KEYS: [...client.INJECTION_TOGGLE_KEYS],
        INJECTION_TOGGLE_CARD_KEYS: client.INJECTION_TOGGLE_CARDS.flatMap((card) => card.rows.map((row) => row.key)),
        ROUND_CONTROL_SOFT_KINDS: client.ROUND_CONTROL_SOFT_KINDS.map((one) => one.kind),
    };
    let forbiddenHits = 0;
    for (const [tableName, values] of Object.entries(tables)) {
        for (const gone of RETIRED_ALL) {
            if (values.includes(gone)) { forbiddenHits += 1; assert.fail(`生效表 ${tableName} 不得含被删类 ${gone}`); }
        }
    }
    for (const one of [...rules.INJECTION_TOGGLE_CLASSES, ...client.INJECTION_TOGGLE_KEYS]) ok(!RETIRED_ALL.includes(one), '开关类里出现被删名字：' + one);
    for (const one of Object.keys(rules.INJECTION_TOGGLE_DEFAULTS)) ok(!RETIRED_ALL.includes(one) && one !== 'round-control', '默认表含非法类：' + one);

    // 软提示工厂：只剩 5 条 + 2 常量，全部同一头（round-control）。
    assert.deepEqual(Object.keys(soft).sort(), [
        'ROUND_CONTROL_SOFT_CLASS', 'ROUND_CONTROL_SOFT_HEADER',
        'idleSoftText', 'loopSoftText', 'textRepeatBrokenSoftText', 'textRepeatWarningSoftText', 'toolFailSoftText',
    ].sort(), 'round-control-soft 导出表固定');
    for (const name of ['toolFailSoftText', 'loopSoftText', 'idleSoftText', 'textRepeatWarningSoftText', 'textRepeatBrokenSoftText']) {
        ok(soft[name]({ toolName: 'x', count: 1, limit: 2 }).startsWith(soft.ROUND_CONTROL_SOFT_HEADER), name + ' 用统一软提示头');
    }
    console.log(`  ✔ injection-v4-whitelist ①：生效表检查 ${checks} 项，违规命中 ${forbiddenHits}；事件类 ${ALLOWED_EVENT_CLASSES.length} + 内部类 ${ALLOWED_INTERNAL_CLASSES.length}`);
});

// ═══════════════════════════════════════════════════════════════════════════
// 二、className 白名单静态扫描 + 变异自证
// ═══════════════════════════════════════════════════════════════════════════

test('白名单②：静态扫 src/index.js 的 className 注入注册全部落在白名单；被删类名/旧类不得出现', () => {
    const core = readCore();
    const indexScan = injectionClassViolations(core['index.js']);
    assert.deepEqual(indexScan.violations, [], 'index.js 存在白名单外的注入 className：' + JSON.stringify(indexScan.violations));
    assert.ok(indexScan.seen.length > 0, '必须真的扫到 className 注入点（不是空扫）');
    for (const seen of indexScan.seen) {
        assert.ok([...ALLOWED_EVENT_CLASSES, ...ALLOWED_INTERNAL_CLASSES].includes(seen), 'index.js 注入 className 不在白名单：' + seen);
    }
    // 六类注入点真实存在：至少看到 recall / closing-list / subagent-interrupt 与统一软提示常量。
    for (const expected of ['recall', 'closing-list', 'subagent-interrupt', 'round-control']) {
        assert.ok(indexScan.seen.includes(expected), 'index.js 必须有合法注入点：' + expected);
    }

    // 生产源码里的旧类残留（去注释活代码；idle-guard 模块导入 / pending-question data-role 例外在扫描器里处理）。
    const entries = ALL_SRC_FILES.map((name) => ({ name: `src/${name}`, text: fs.readFileSync(path.join(SRC_DIR, name), 'utf8') }));
    entries.push({ name: 'dist/client.js', text: fs.readFileSync(DIST_CLIENT, 'utf8') });
    const hits = retiredClassHits(entries);
    assert.deepEqual(hits, [], '被删旧注入类仍在生产源码活代码/产物里出现：' + JSON.stringify(hits));

    // rules / client / state-route 也扫：不允许把旧类重新挂回 className 或表里。
    for (const file of ['rules.js', 'client.js', 'state-route.js']) {
        for (const gone of RETIRED_ALL) {
            const live = stripComments(core[file]);
            assert.equal(new RegExp(`className\\s*:\\s*['"\`]${gone}['"\`]`).test(live), false, `${file} 不得把 ${gone} 用作 className`);
        }
    }

    // 报告原始命中（含注释）：历史名可能只在注释里被说明（清白例外，测试按去注释后的活代码判定）。
    // 含注释原始命中不许静默：逐条列在读数里；活代码命中数 hits 必须为 0（上面已断言）。
    const rawHits = rawClassHits(entries, RETIRED_ALL);
    const rawHitFiles = [...new Set(rawHits.map((one) => `${one.file}:${one.class}`))];
    console.log(`  ✔ injection-v4-whitelist ②：扫描 ${entries.length} 个生产文件（src/*.js + dist/client.js）；index.js className 注入点 ${indexScan.seen.length} 处；活代码旧类命中 ${hits.length}；含注释历史名引用 ${rawHits.length} 处（已剔除/仅注释，例如 ${rawHitFiles.slice(0, 6).join('、')}）`);
    assert.equal(hits.length, 0, '去注释后的活代码旧类命中必须为 0');
});

test('白名单③（变异自证）：把合法注入点改成被删类名 / 未知标识符 ⇒ 同一个扫描函数必须报出', () => {
    const indexSource = readCore()['index.js'];
    const before = injectionClassViolations(indexSource);
    assert.deepEqual(before.violations, [], '前置：真实 index.js 必须干净');

    const needle = "className: 'recall'";
    assert.equal(indexSource.includes(needle), true, "前置：真实 index.js 必须有 className: 'recall' 这个注入点");
    const mutated = indexSource.replace(needle, "className: 'repeat-soft'");
    const after = injectionClassViolations(mutated);
    assert.equal(after.violations.length, before.violations.length + 1, '把 recall 改成已删类 repeat-soft ⇒ 必须多报一条违规');
    assert.equal(after.violations[0].value, 'repeat-soft');
    assert.equal(after.violations[0].kind, 'literal');

    const syntheticOld = "injectWithAudit(d, { className: 'idle-guard', text: '老注入', reason: 'x' });";
    const oldScan = injectionClassViolations(syntheticOld);
    assert.equal(oldScan.violations.length, 1, '合成旧注入点必须被报出');
    assert.equal(oldScan.violations[0].value, 'idle-guard');

    const syntheticUnknown = "injectWithAudit(d, { className: SOME_NEW_CLASS, text: '新通道', reason: 'x' });";
    const unknownScan = injectionClassViolations(syntheticUnknown);
    assert.equal(unknownScan.violations.length, 1, '未登记的新 className 标识符也必须被报出（白名单是封闭的）');
    assert.equal(unknownScan.violations[0].kind, 'identifier');

    // 合法的新软提示注入（round-control）与六事件类通过。
    const legal = injectionClassViolations("injectWithAudit(d, { className: 'goal-ask-followup', text: 'x' }); injectWithAudit(d, { className: ROUND_CONTROL_SOFT_CLASS, text: 'y' });");
    assert.deepEqual(legal.violations, []);
    assert.deepEqual(legal.seen, ['goal-ask-followup', 'round-control']);
});

// ═══════════════════════════════════════════════════════════════════════════
// 三、旧 shortfall 整套 0 命中（源码 / 产线产物 / 模块 / 配置 / UI 导出）
// ═══════════════════════════════════════════════════════════════════════════

test('白名单④：旧 shortfall 整条删除 —— 模块/测试文件不在、源码与 dist 0 命中、导出/配置/UI 无 shortfall', () => {
    assert.equal(fs.existsSync(path.join(SRC_DIR, 'shortfall.js')), false, 'src/shortfall.js 必须不存在');
    assert.equal(fs.existsSync(path.join(SRC_DIR, 'stuck.js')), false, 'src/stuck.js 必须不存在（旧 stuck 强制指令整路已删）');
    assert.equal(fs.existsSync(path.join(ROOT, 'src', 'stuck.js')), false, '旧 stuck 模块不得复活');
    for (const file of fs.readdirSync(HERE)) {
        assert.equal(/^shortfall.*\.test\.mjs$/i.test(file), false, '旧 shortfall 测试文件必须删除：' + file);
    }
    for (const file of fs.readdirSync(HERE).filter((name) => name.endsWith('.test.mjs'))) {
        const text = fs.readFileSync(path.join(HERE, file), 'utf8');
        assert.equal(/from\s+['"]\.\.\/src\/shortfall(?:\.js)?['"]/.test(text), false, '测试不得再 import 已删 shortfall 模块：' + file);
    }

    const production = readAllProduction();
    let scanHits = 0;
    for (const { name, text } of production) {
        for (const re of [/shortfall/i, /交付没达到/, /没达到预期/, /用户驳回/, /自我验收/, /soft-shortfall/]) {
            const m = text.match(new RegExp(re.source, 'g'));
            if (m !== null) scanHits += m.length;
            assert.equal(m === null, true, `${name} 仍命中旧 shortfall 文案/符号 ${re}：${m?.slice(0, 3).join(' / ')}`);
        }
    }

    // 运行时导出表：没有任何 shortfall / selfAccept 符号；配置默认值没有 soft.shortfall。
    const softNames = Object.keys(soft);
    for (const name of softNames) assert.equal(/shortfall|selfaccept/i.test(name), false, 'round-control-soft 不得导出 shortfall 符号：' + name);
    for (const name of Object.keys(indexNs)) assert.equal(/shortfall/i.test(name), false, 'index.js 不得再有 shortfall 导出：' + name);
    assert.equal('shortfallSoftText' in soft || 'selfAcceptSoftText' in soft, false, '旧文案工厂不得复活');
    assert.deepEqual(Object.keys(indexNs.ROUND_CONTROL_DEFAULT_CONFIG.soft).sort(), ['idle', 'loop', 'textRepeat', 'toolFail'], '默认配置 soft 只有四类');
    assert.equal(Object.hasOwn(indexNs.ROUND_CONTROL_DEFAULT_CONFIG.soft, 'shortfall'), false, '默认配置没有 soft.shortfall');
    assert.equal(Object.hasOwn(indexNs.ROUND_CONTROL_DEFAULT_CONFIG, 'shortfall'), false, '默认配置没有顶层 shortfall');

    // UI 清单 / 只提醒组没有 shortfall 行或旧「交付没达到预期」文案。
    const uiText = JSON.stringify({
        soft: client.ROUND_CONTROL_SOFT_KINDS,
        hard: client.HARD_INTERRUPT_KINDS,
        cards: client.INJECTION_TOGGLE_CARDS,
        detectorNote: client.SETTINGS_DETECTOR_NOTE,
    });
    for (const word of ['shortfall', '交付没达到', '没达到预期', '用户驳回', '自我验收', 'soft-shortfall']) {
        assert.equal(uiText.toLowerCase().includes(word.toLowerCase()), false, 'UI 生效表仍含旧 shortfall 迹象：' + word);
    }

    // 旧配置迁移后也不得带出 soft.shortfall（用户本机旧值 3 要丢弃，不复活）。
    const migrated = indexNs.migrateLegacyStuckConfig({
        enabled: true,
        threshold: 3,
        shortfall: { threshold: 3, enabled: true },
        interrupt: { toolFail: { enabled: true, max: 6 }, loop: { enabled: true, max: 5 }, textRepeat: { enabled: true, max: 50 } },
    });
    assert.equal(JSON.stringify(migrated).toLowerCase().includes('shortfall'), false, '旧配置迁移结果不得含 shortfall');
    assert.deepEqual(migrated.soft, { toolFail: { enabled: true, max: 6 }, loop: { enabled: true, max: 5 }, textRepeat: { enabled: true }, idle: { enabled: true } }, '迁移保留 6/5/50，四类 soft 无 shortfall');
    console.log(`  ✔ injection-v4-whitelist ④：扫描 ${production.length} 个生产文件 / ${production.reduce((n, one) => n + one.text.length, 0)} 字符；shortfall 系列命中 ${scanHits}；旧测试文件 0 个；导出/配置/UI 违规 0`);
});

// ═══════════════════════════════════════════════════════════════════════════
// 四、旧固定句 0 命中（旧空转三句 / 旧 118 字 shortfall / 旧 stuck 指令 / 写锁通知）
// ═══════════════════════════════════════════════════════════════════════════

test('白名单⑤：旧固定句在 src/*.js 与 dist/client.js 全 0 命中（含注释）；新软提示头仍在', () => {
    const production = readAllProduction();
    const hits = [];
    for (const { name, text } of production) {
        for (const [label, phrase] of OLD_FIXED_PHRASES) {
            if (text.includes(phrase)) hits.push(`${name} ← ${label}`);
        }
    }
    assert.deepEqual(hits, [], '旧固定句仍残留在生产源码/产物里：\n' + hits.join('\n'));
    // 新头/新句必须在（确保上面不是「因为源文件读不到所以全绿」）。
    const indexLive = stripComments(readCore()['index.js']);
    assert.ok(indexLive.includes('ROUND_CONTROL_SOFT_CLASS'), 'index.js 仍使用统一软提示 class 常量');
    assert.ok(indexLive.includes('idleSoftText'), 'index.js 仍用 idleSoftText 工厂');
    assert.ok(indexLive.includes('textRepeatWarningSoftText'), 'index.js 仍用截图前软提醒工厂');
    // 设置页/面板仍保留新软提示相关的新标签（不是旧「空转提醒」行）。
    assert.equal(readCore()['client.js'].includes("label: '工具连续报同一个错'"), true, '设置页仍保留只提醒组新标签');
    assert.equal(readCore()['client.js'].includes("label: '空转提醒'"), true, '设置页仍保留空转提醒新标签');
    console.log(`  ✔ injection-v4-whitelist ⑤：扫描 ${production.length} 个文件 × ${OLD_FIXED_PHRASES.length} 条旧固定句 = ${production.length * OLD_FIXED_PHRASES.length} 项；命中 ${hits.length}`);
});

// ═══════════════════════════════════════════════════════════════════════════
// 五、真实扫描读数汇总
// ═══════════════════════════════════════════════════════════════════════════

test('白名单⑥：扫描读数（实际扫到的文件数 / 检查项数 / 命中数）', () => {
    const core = readCore();
    const production = readAllProduction();
    const literalScan = injectionClassViolations(core['index.js']);
    const phraseChecks = production.length * OLD_FIXED_PHRASES.length;
    const classChecks = production.length * RETIRED_ALL.length;
    const totalChecks = literalScan.seen.length + phraseChecks + classChecks + (ALLOWED_EVENT_CLASSES.length + ALLOWED_INTERNAL_CLASSES.length);
    assert.ok(core['index.js'].length > 10000, '真实读了 src/index.js（不是空文件）');
    assert.ok(production.length >= 30, '扫描的 src/*.js 文件数是实数（实际 ' + production.length + ' 个含 dist）');
    assert.equal(literalScan.violations.length, 0);
    assert.equal(retiredClassHits(production).length, 0);
    const hits = literalScan.violations.length + retiredClassHits(production).length;
    assert.equal(hits, 0, '总命中必须为 0');
    assert.ok(totalChecks > 500, '检查项数是实际算出来的（实际 ' + totalChecks + ' 项）');
    console.log(`  ✔ injection-v4-whitelist ⑥：扫描文件 ${production.length} 个（src/*.js ${ALL_SRC_FILES.length} + dist/client.js 1）；className 注入点 ${literalScan.seen.length} 处；检查项 ${totalChecks} 项；命中 ${hits} 个`);
});
