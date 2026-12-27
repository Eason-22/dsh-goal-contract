/**
 * ★★★ t34：老判定（legacy）下架 —— **旧配置自动迁到新判定** 的验收用例。
 *
 * ★ 钉住四件事（每条都是**看得见的行为**，不是实现细节）：
 *   ① 旧配置（`<stateDir>/sentinel/config.json` 里带 `mode:'legacy'` 的那份）
 *      在**挂载时**被自动迁掉：重写文件、去掉 `mode`、其余字段原样保留。
 *   ② **幂等**：迁过一次之后再迁 ⇒ 文件**一个字节都不动**（`migrated:false`）。
 *   ③ **不读坏**：文件不存在 / 坏 JSON / 不是对象 ⇒ **原样不动**，只如实回报原因。
 *   ④ 迁移后**运行只走新判定**：运行层没有「模式」这回事（传了 `mode` 也不认），
 *      旧的节奏档位仍走既有 `normalizeIdleRhythm` / 别名（认不出来才落默认档 r3-hint2-stop5）。
 *
 * ★ 「改回旧行为必红」：**第 ④ 条与第 ⑤ 条**就是判别力 ——
 *   把 `mode` 分支加回去（运行层认 `mode:'legacy'` ⇒ 只写审计不注入），
 *   或者把模式开关/路由/UI 加回去 ⇒ 这两条立刻红。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';

import {
    createDetectRuntime,
    detectConfigPath,
    migrateDetectConfig,
    DETECT_CONFIG_FILE_NAME,
    DETECT_STATE_DIR_NAME,
} from '../src/detect-runtime.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/sentinel-legacy-migration.test.mjs' });

/** 不吵的 logger（用例里不想看 warn 刷屏，但保留可查）。 */
const quiet = { debug() {}, info() {}, warn() {}, error() {} };

/** 造一块临时状态目录。 */
function makeStateDir() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-legacy-migrate-'));
}

/** 在状态目录里放一份「老配置」（带 mode 的那份）。 */
function writeLegacyConfig(dir, payload) {
    const file = detectConfigPath(dir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(payload, null, 2), 'utf8');
    return file;
}

// ══ ① 旧配置自动迁到新判定 ═════════════════════════════════════════════════
test('① 旧配置（mode=legacy）⇒ 挂载时自动迁掉：重写文件、去掉 mode、其余字段原样保留', () => {
    const dir = makeStateDir();
    try {
        const file = writeLegacyConfig(dir, { mode: 'legacy', updatedAt: 1796700000000 });
        assert.ok(file.endsWith(DETECT_CONFIG_FILE_NAME), '配置在 sentinel/config.json');
        assert.ok(file.includes(DETECT_STATE_DIR_NAME), `配置在 sentinel/ 下：${file}`);

        const result = migrateDetectConfig(dir, { logger: quiet });
        assert.equal(result.migrated, true, '★ 带 mode 的旧配置必须被迁掉');
        assert.equal(result.removedMode, 'legacy');
        assert.equal(result.file, file);

        const after = JSON.parse(fs.readFileSync(file, 'utf8'));
        assert.equal('mode' in after, false, '★★ 迁完不许再留 mode（没有那个开关了）');
        assert.equal(after.updatedAt, 1796700000000, '★ 其余字段原样保留');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('① 旧配置（mode=active）也一样迁掉（那个开关同样不存在了）', () => {
    const dir = makeStateDir();
    try {
        const file = writeLegacyConfig(dir, { mode: 'active' });
        const result = migrateDetectConfig(dir, { logger: quiet });
        assert.equal(result.migrated, true);
        assert.equal('mode' in JSON.parse(fs.readFileSync(file, 'utf8')), false);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ══ ② 幂等 ═════════════════════════════════════════════════════════════════
test('② 幂等：迁过一次之后再迁 ⇒ 文件一个字节都不动（migrated:false）', () => {
    const dir = makeStateDir();
    try {
        const file = writeLegacyConfig(dir, { mode: 'legacy', updatedAt: 42 });
        assert.equal(migrateDetectConfig(dir, { logger: quiet }).migrated, true);

        const first = fs.readFileSync(file, 'utf8');
        const second = migrateDetectConfig(dir, { logger: quiet });
        assert.equal(second.migrated, false, '★ 第二次不许再迁（没得迁了）');
        assert.equal(second.reason, 'already-migrated');
        assert.equal(fs.readFileSync(file, 'utf8'), first, '★★ 文件必须逐字不变');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('② 本来就没有 mode 的配置 ⇒ 什么都不做（不重写、不报错）', () => {
    const dir = makeStateDir();
    try {
        const file = writeLegacyConfig(dir, { updatedAt: 7 });
        const before = fs.readFileSync(file, 'utf8');
        const result = migrateDetectConfig(dir, { logger: quiet });
        assert.equal(result.migrated, false);
        assert.equal(result.reason, 'already-migrated');
        assert.equal(fs.readFileSync(file, 'utf8'), before, '★ 文件必须逐字不变');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ══ ③ 不读坏 ═══════════════════════════════════════════════════════════════
test('③ 没有那份配置 ⇒ 什么都不做（reason=absent，不报错）', () => {
    const dir = makeStateDir();
    try {
        const result = migrateDetectConfig(dir, { logger: quiet });
        assert.equal(result.migrated, false);
        assert.equal(result.reason, 'absent');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('③ 坏 JSON ⇒ 原样不动（不许被迁移顺手抹掉），只如实回报原因', () => {
    const dir = makeStateDir();
    try {
        const file = detectConfigPath(dir);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, '{这不是 JSON', 'utf8');
        const result = migrateDetectConfig(dir, { logger: quiet });
        assert.equal(result.migrated, false);
        assert.equal(result.reason, 'invalid-json');
        assert.equal(fs.readFileSync(file, 'utf8'), '{这不是 JSON', '★★ 坏文件必须原样留着');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('③ 不是对象的 JSON（数组/字符串）⇒ 原样不动', () => {
    const dir = makeStateDir();
    try {
        for (const bad of ['[]', '"legacy"', 'null', '42']) {
            const file = detectConfigPath(dir);
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, bad, 'utf8');
            const result = migrateDetectConfig(dir, { logger: quiet });
            assert.equal(result.migrated, false, `「${bad}」不许被迁`);
            assert.equal(fs.readFileSync(file, 'utf8'), bad);
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('③ 没有状态目录 ⇒ 不做任何事（reason=no-state-dir）', () => {
    const result = migrateDetectConfig('', { logger: quiet });
    assert.equal(result.migrated, false);
    assert.equal(result.reason, 'no-state-dir');
});

// ══ ④ 判别力：运行只走新判定 ══════════════════════════════════════════════
test('④ 判别力：运行层没有模式 —— 传 mode=legacy 也被忽略；v4 不再有每回合消息提醒注入', async () => {
    const dir = makeStateDir();
    try {
        const runtime = createDetectRuntime({ stateDir: dir, logger: quiet, now: () => 1000, mode: 'legacy' });
        runtime.onUserMessage({ sessionId: 's1', turn: 7, decision: { messages: [{ role: 'user', content: '帮我把周报发给张三' }] } });
        const decision = await runtime.onTurnEnd({ sessionId: 's1', turn: { id: '7' } }, {});
        assert.equal('mode' in decision, false, '★★ 传 mode=legacy 也不认：运行层只有一个判定');
        assert.equal(decision.injected, false, '★ v4 旧「未处理消息」每回合提醒已删，第一回合不注入');
        assert.equal(decision.text, '', '★ 模型侧非空文本只可能来自 idleReminder');
        assert.equal(typeof decision.idleReminder, 'string');
        assert.equal(decision.idle?.stop, false, '空转永不停轮');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('④ 判别力：运行层的判定结果里**不再有 mode 字段**（只有一个判定 ⇒ 没有档位可言）', async () => {
    const dir = makeStateDir();
    try {
        const runtime = createDetectRuntime({ stateDir: dir, logger: quiet, now: () => 1000 });
        runtime.onUserMessage({ sessionId: 's2', turn: 7, decision: { messages: [{ role: 'user', content: '在吗' }] } });
        const decision = await runtime.onTurnEnd({ sessionId: 's2', turn: { id: '7' } }, {});
        assert.equal('mode' in decision, false, '★★ 判定结果里不许再有 mode');
        assert.equal(typeof runtime.getMode, 'undefined', '★★ 运行层不再提供 getMode');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ══ ⑤ 判别力：活代码里不再有「老判定」的入口 ══════════════════════════════
test('⑤ 判别力：src/ 里不再有模式开关 / 切模式路由 / 模式 UI（改回去必红）', () => {
    const read = (name) => readFileSync(new URL(`../src/${name}`, import.meta.url), 'utf8');
    const index = read('index.js');
    const route = read('state-route.js');
    const client = read('client.js');
    const runtime = read('detect-runtime.js');

    // ① index.js：模式变量、切换函数、旧常量、控制器注册、回调。
    for (const gone of [
        'sentinelMode',
        'sentinelRuntimeMode',
        'applySentinelMode',
        'canLegacyInject',
        'setSentinelController',
        'readSentinelMode',
        'onSentinelModeChanged',
        'DETECT_MODE_ACTIVE',
        'DETECT_MODE_LEGACY',
        'INJECT_SOURCE_LEGACY',
    ]) {
        assert.equal(index.includes(gone), false, `★★ src/index.js 里不许再有「${gone}」`);
    }
    // ② state-route.js：模式常量、读写接口、切模式路由。
    for (const gone of [
        'SENTINEL_MODE_ACTIVE',
        'SENTINEL_MODE_LEGACY',
        'SENTINEL_MODES',
        'readSentinelMode',
        'writeSentinelMode',
        'readSentinelState',
        'sentinelConfigPath',
        'setSentinelController',
        'onSentinelModeChanged',
        'SENTINEL_ROUTE_PATH',
    ]) {
        assert.equal(route.includes(gone), false, `★★ src/state-route.js 里不许再有「${gone}」`);
    }
    // ③ client.js：模式卡与它的请求构造。
    for (const gone of [
        'SENTINEL_MODE_LABELS',
        'SENTINEL_MODE_ROUTE',
        'describeSentinelMode',
        'buildSentinelModeRequestInit',
        'createSentinelModeCard',
    ]) {
        assert.equal(client.includes(gone), false, `★★ src/client.js 里不许再有「${gone}」`);
    }
    // ④ detect-runtime.js：模式常量与 mode 分支。
    for (const gone of ['DETECT_MODE_ACTIVE', 'DETECT_MODE_LEGACY', 'INJECT_SOURCE_LEGACY', 'runtimeMode']) {
        assert.equal(runtime.includes(gone), false, `★★ src/detect-runtime.js 里不许再有「${gone}」`);
    }
});
