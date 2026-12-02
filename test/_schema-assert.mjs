/**
 * 按 output.schema 校验工具返回值 —— **全仓唯一一份**。
 *
 * 为什么要有这个文件：这段逻辑以前被复制了 6 份（goal-status / debts-query /
 * debts-anomaly-split / multi-evidence / goal-new-goal-prompt / output-schema-drift），
 * 其中 4 份漏了「先看 additionalProperties 再核对字段」这一步 —— 于是遇到
 * `additionalProperties: true` 的宽松 schema（比如 goal_query：三条路字段形状不同）
 * 时，会把**所有**字段判成非法。修一处不改其余，同类问题就会在新测试里再犯一次。
 *
 * 判定口径（与宿主一致）：
 * - `additionalProperties: false` → 多出来的字段判非法；
 * - `additionalProperties: true` 或不写  → 多出来的字段放行（宿主不会炸）。
 */
import assert from 'node:assert/strict';

export function assertMatchesSchema(value, schema, at = 'value') {
    if (!schema || typeof schema !== 'object') return;

    if (Array.isArray(schema.oneOf)) {
        const errors = [];
        for (const branch of schema.oneOf) {
            try {
                assertMatchesSchema(value, branch, at);
                return;
            } catch (error) {
                errors.push(String(error?.message ?? ''));
            }
        }
        assert.fail(`${at}: 没有一个 oneOf 分支匹配（${errors.join(' | ')}）`);
    }

    if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
        assert.fail(`${at}: ${JSON.stringify(value)} 不在 enum 里`);
    }

    if (schema.const !== undefined && value !== schema.const) {
        assert.fail(`${at}: 期望 const ${JSON.stringify(schema.const)}`);
    }

    if (schema.type === 'object') {
        assert.ok(value !== null && typeof value === 'object' && !Array.isArray(value),
            `${at}: 应该是对象，实际是 ${value === null ? 'null' : typeof value}`);
        const props = schema.properties ?? {};
        for (const name of schema.required ?? []) {
            assert.ok(name in value, `${at}.${name}: required 但返回里没有`);
        }
        if (schema.additionalProperties === false) {
            for (const name of Object.keys(value)) {
                assert.ok(name in props,
                    `${at}.${name}: 不在 schema 声明的属性里（additionalProperties: false）`);
            }
        }
        for (const [name, sub] of Object.entries(props)) {
            if (name in value && value[name] !== undefined) {
                assertMatchesSchema(value[name], sub, `${at}.${name}`);
            }
        }
        return;
    }

    if (schema.type === 'array') {
        assert.ok(Array.isArray(value), `${at}: 应该是数组`);
        if (schema.items) {
            value.forEach((item, i) => assertMatchesSchema(item, schema.items, `${at}[${i}]`));
        }
        return;
    }

    if (schema.type === 'string') assert.equal(typeof value, 'string', `${at}: 应该是字符串`);
    if (schema.type === 'boolean') assert.equal(typeof value, 'boolean', `${at}: 应该是布尔`);
    if (schema.type === 'integer') assert.ok(Number.isInteger(value), `${at}: 应该是整数`);
    if (schema.type === 'number') assert.equal(typeof value, 'number', `${at}: 应该是数字`);
    if (schema.type === 'null') assert.equal(value, null, `${at}: 应该是 null`);
}
