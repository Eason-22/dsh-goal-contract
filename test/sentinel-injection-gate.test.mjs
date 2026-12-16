/**
 * 检测器**注入唯一性**（注入门）的验收用例（t31 · 施工总纲 §5.2 / §9）。
 *
 * ★★★ t34：老判定（legacy）下架 ⇒ 这份用例只留**与模式无关**的那一半：
 *   ① 注入门：同一回合**最多一个来源**注入（谁先谁占，后来者让路）；
 *   ② 运行层**不再提供**任何改模式的接口（`setMode` / `switchMode` / …）。
 *
 * ★ 「模式开关 / 切模式路由 / 模式 UI」那几条旧用例已删（它们验证的东西不存在了），
 *   旧配置迁移那几条在 `test/sentinel-legacy-migration.test.mjs`。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createDetectRuntime } from '../src/detect-runtime.js';

/** 不吵的 logger（用例里不想看 warn 刷屏，但保留可查）。 */
const quiet = { debug() {}, info() {}, warn() {}, error() {} };

/** 造一块临时状态目录。 */
function makeStateDir() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-gate-'));
}

// ══ ① 注入门：同一回合最多一个来源 ═════════════════════════════════════════
test('① 注入门：sentinel 先认领 ⇒ 别的来源被拒；同来源重复问放行', () => {
    const dir = makeStateDir();
    try {
        const runtime = createDetectRuntime({ stateDir: dir, logger: quiet, now: () => 1000 });
        // 先让 sentinel 认领这一回合。
        assert.equal(runtime.noteInjection('s1', 'sentinel'), true, '第一个来源要能拿到门');
        // 同一回合别的来源再问 —— 必须被拒（这就是「不会双注入」的那道保证）。
        assert.equal(runtime.noteInjection('s1', 'waiting-human'), false, '同一回合第二个来源必须被拒');
        assert.equal(runtime.injectionOwner('s1'), 'sentinel');
        // 同一个来源重复问 → 放行（幂等，不算冲突）。
        assert.equal(runtime.noteInjection('s1', 'sentinel'), true, '同来源重复认领不算冲突');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('① 注入门：别的来源先认领 ⇒ 同来源重复放行、sentinel 被拒', () => {
    const dir = makeStateDir();
    try {
        const runtime = createDetectRuntime({ stateDir: dir, logger: quiet, now: () => 1000 });
        assert.equal(runtime.noteInjection('s2', 'waiting-human'), true);
        assert.equal(runtime.noteInjection('s2', 'waiting-human'), true, '同来源幂等');
        assert.equal(runtime.noteInjection('s2', 'sentinel'), false, '换来源必须被拒');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ══ ② 运行层不再提供任何改模式的接口 ═══════════════════════════════════════
test('② 运行层没有 setMode（只有一个判定 ⇒ 没有档位可切）', async () => {
    const source = await import('node:fs').then((fs) => fs.readFileSync(new URL('../src/detect-runtime.js', import.meta.url), 'utf8'));
    for (const name of ['setMode', 'switchMode', 'useMode', 'toggleMode', 'getMode']) {
        assert.ok(!new RegExp(`\\b${name}\\b`).test(source), `运行层不许提供 ${name}`);
    }
});
