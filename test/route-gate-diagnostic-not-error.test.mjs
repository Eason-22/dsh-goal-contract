// ★ 2026-12-12：路由闸诊断**不许**当错误写进 apply-error.log。
//   改坏必红：把 `stage: 'route-gate'` 与 `new Error(` 同时写回同一个函数里 ⇒ 本用例红。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const SRC = path.resolve(import.meta.dirname, '..', 'src', 'index.js');

test('route-gate 诊断不写 apply-error.log（不制造假错误）', () => {
    const src = fs.readFileSync(SRC, 'utf8');
    const i = src.indexOf('const writeRouteGateDiagnostic = ');
    assert.ok(i > 0, '找不到 writeRouteGateDiagnostic');
    const body = src.slice(i, src.indexOf('\n    };', i) + 1);
    assert.ok(!/new Error\(/.test(body), '★ route-gate 又把诊断伪造成 Error 了');
});
