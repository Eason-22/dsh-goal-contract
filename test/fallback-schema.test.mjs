// 兜底 schemastery 的**形状**必须和真包一致。
//
// 为什么要有这个文件：2026-11-06 一天里，兜底构造器连着被真机抓出四个洞 ——
//   ① 没有 const          → `schemastery.const is not a function`，插件加载即崩
//   ② object 只写 properties → 宿主读 Config.dict 是 undefined，设置页空白
//   ③ 默认值只在 defaultValue → 宿主读 meta.default 是 undefined，测试与设置页都拿不到
//   ④ union 丢掉候选项     → 三选一下拉框变空框
// 四次都是「兜底自己能跑，但**对外的形状**和真包不一样」。而这个洞在我本机测不出来 ——
// 工作区恰好解析得到真包，永远走不到兜底；只有验收器换了执行目录才暴露。
//
// 所以：兜底路径必须有**独立的形状测试**，不依赖真包在不在。
import test from 'node:test';
import assert from 'node:assert/strict';

const { fallbackSchemastery } = await import('../src/index.js');

test('★ 兜底构造器必须提供 const（缺了插件加载即崩）', () => {
  const z = fallbackSchemastery();
  assert.equal(typeof z.const, 'function', '必须有 const —— 配置里用了 schemastery.const(...)');
  const leaf = z.const('report-only');
  assert.equal(leaf.value, 'report-only', 'const 要记住它的值');
  assert.equal(leaf.meta?.default, 'report-only', 'const 的默认值也要进 meta（与真包一致）');
});

test('★ 兜底 object 必须有 dict（宿主读 Config.dict 渲染设置页）', () => {
  const z = fallbackSchemastery();
  const schema = z.object({ a: z.string().default('x') });
  assert.ok(schema.dict && typeof schema.dict === 'object', 'object schema 必须有 dict');
  assert.ok('a' in schema.dict, 'dict 里要有声明的字段');
});

test('★ 兜底的 default / description / volatile 必须写进 meta（与真包一致）', () => {
  const z = fallbackSchemastery();
  const leaf = z.number().default(256).volatile().description('最多几轮');
  assert.equal(leaf.meta?.default, 256, 'meta.default 要被宿主和测试读到');
  assert.equal(leaf.meta?.volatile, true, 'meta.volatile 决定设置页能不能改');
  assert.equal(leaf.meta?.description, '最多几轮', 'meta.description 是设置页的说明文字');
});

test('★ 兜底 union 必须保留候选项（否则下拉框是空的）', () => {
  const z = fallbackSchemastery();
  const schema = z.union([z.const('a'), z.const('b'), z.const('c')]);
  assert.equal(Array.isArray(schema.variants), true, '必须有 variants');
  assert.equal(schema.variants.length, 3, '三个候选项一个都不能丢');
});

test('★ 兜底的 object 仍然能补默认值（功能不能因为形状改动而坏）', () => {
  const z = fallbackSchemastery();
  const schema = z.object({ n: z.number().default(7), s: z.string().default('d') });
  const out = schema['~standard'].validate({});
  assert.equal(out.value.n, 7, '没给值就用默认值');
  assert.equal(out.value.s, 'd');
  const kept = schema['~standard'].validate({ n: 3, extra: 1 }).value;
  assert.equal(kept.n, 3, '给了合法值就用它');
  assert.equal(kept.extra, 1, '没声明的键原样保留（老配置不丢字段）');
});