// ── 真实分片回归夹具（2026-11-28 真机事故）──────────────────────────────────
//
// 为什么要有这个文件：插件自己的 docs/text-repeat-verification-boundary.md 写着
// 「真机触发层无法主动构造，验证做不了」。这次不用再靠运气 —— 会话日志里有三轮
// **真实**的流式分片可以直接当夹具，一次跑完就知道判据还灵不灵。
//
// 三轮真机读数（我独立核过，用的就是这份日志）：
//   turn=458 step=1  ：reasoning 2400 片、整段 6346 字 → 尾部同一单元连续 699 次  → 必须命中
//   turn=459 step=11 ：reasoning 3347 片、整段 8444 字 → 尾部同一单元连续 920 次  → 必须命中
//   turn=460 step=9  ：reasoning  202 片、整段  487 字 → 尾部同一单元连续  24 次  → 必须**不**命中
//
// ★ 断言口径：
//   · 增量 breaker 在跨过阈值那一瞬间就切流，所以 `detail.count` 只会报**阈值**（30），
//     不是真实连续次数。真实次数必须对**整段拼好的文本**调 `detectCycleRepeat` 才拿得到。
//   · 真实次数只断言「≥600 / ≥900 / <30」这种下界/上界，**不**死绑 699 / 920 ——
//     重复单元的相位会随切片方式变，写死具体数字将来必假。
//
// ★ 纪律：
//   · 日志**只读**；夹具不在仓库里生成任何文件。
//   · 日志文件不存在（换台机器）时用 `t.skip()` 而不是失败 —— 这份用例必须能到处跑。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import {
  createStreamBreaker,
  detectCycleRepeat,
  DEFAULT_DELTA_REPEAT_MAX,
} from '../src/stream-breaker.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/**
 * 真实会话日志（zstd 压缩的行分隔 JSON）。
 *
 * 路径是**本机专属**的：换台机器上它不存在 ⇒ 用例 skip，不会把验收命令跑红。
 */
const LOG_PATH = 'C:/Users/Administrator/.dsh/sessions/'
  + '--C-Users-Administrator-Documents-deepseek-harness-default-workspace--/'
  + 'session-04f194ae-88cb-43ae-a2af-303fe6a0f4cf/session.v4.jsonl.zstd';

/** 要抓的三轮真机分片 + 各自的期望。 */
const CASES = [
  { key: '458:1', turn: 458, step: 1, hit: true, minCount: 600 },
  { key: '459:11', turn: 459, step: 11, hit: true, minCount: 900 },
  { key: '460:9', turn: 460, step: 9, hit: false, maxCount: 29 },
];

// ── 读日志（只读）──────────────────────────────────────────────────────────

/**
 * 把一轮真实 `data.stream` 还原成 breaker 认识的 chunk 序列。
 *
 * 只还原三种：block-start / block-end / (reasoning|text)-delta。
 * `usage`、`finish`、`tool-call` 块一律**不还原**：
 *   · `finish` 是那一轮**正常**结束时的收尾，还原进来会让「有没有被截断」这个断言失真；
 *   · `tool-call` 块开着的时候按契约本来就**不许切**（见 buildTerminal 约束①），
 *     留着它，460 那个负例就变成「因为不能切所以没切」，不再是「因为不够长所以没切」。
 *
 * @param {any} data assistant/message 事件的 data
 * @returns {{chunks: any[], reasoningText: string}}
 */
function buildTurn(data) {
  const chunks = [];
  const reasoningParts = [];
  for (const el of data?.stream ?? []) {
    if (el?.type === 'chunk') {
      const c = el.chunk ?? {};
      if (c.type === 'block-start' && (c.blockType === 'text' || c.blockType === 'reasoning')) {
        chunks.push({ type: 'block-start', index: c.index, blockType: c.blockType });
      } else if (c.type === 'block-end' && (c.block?.type === 'text' || c.block?.type === 'reasoning')) {
        chunks.push({ type: 'block-end', index: c.index });
      }
      continue;
    }
    if (el?.type === 'reasoning-chunks') {
      for (const text of el.texts ?? []) {
        reasoningParts.push(text);
        chunks.push({ type: 'reasoning-delta', index: el.index, text });
      }
      continue;
    }
    if (el?.type === 'text-chunks') {
      for (const text of el.texts ?? []) {
        chunks.push({ type: 'text-delta', index: el.index, text });
      }
    }
  }
  return { chunks, reasoningText: reasoningParts.join('') };
}

/**
 * 扫一遍日志，只取要的三轮。
 *
 * 只在 `"assistant/message"` 出现的地方切行，不把整份 180MB 日志 split 成数组。
 */
function readFixture() {
  const raw = zlib.zstdDecompressSync(fs.readFileSync(LOG_PATH));
  const text = raw.toString('utf8');
  const wanted = new Set(CASES.map((c) => c.key));
  const found = new Map();
  const NEEDLE = '"assistant/message"';
  let pos = 0;
  for (;;) {
    const at = text.indexOf(NEEDLE, pos);
    if (at === -1) break;
    const lineStart = text.lastIndexOf('\n', at) + 1;
    let lineEnd = text.indexOf('\n', at);
    if (lineEnd === -1) lineEnd = text.length;
    pos = lineEnd;
    const line = text.slice(lineStart, lineEnd);
    let ev;
    try { ev = JSON.parse(line); } catch { continue; }
    if (ev?.type !== 'assistant/message') continue;
    const key = `${ev.data?.turn}:${ev.data?.step}`;
    if (!wanted.has(key) || found.has(key)) continue;
    found.set(key, buildTurn(ev.data));
  }
  return found;
}

let fixtureCache;
let fixtureLoaded = false;

/**
 * 取夹具。日志不在本机 ⇒ 返回 null（调用方 t.skip()）。
 * @returns {Map<string, {chunks: any[], reasoningText: string}> | null}
 */
function loadFixture() {
  if (fixtureLoaded) return fixtureCache;
  fixtureLoaded = true;
  if (!fs.existsSync(LOG_PATH)) {
    fixtureCache = null;
    return null;
  }
  fixtureCache = readFixture();
  return fixtureCache;
}

/** 造一个假的 next()：把给定 chunk 数组当成流吐出来。 */
const streamOf = (chunks) => () => (async function* () {
  for (const c of chunks) yield c;
})();

/** 收集一个 async iterable 的全部产出。 */
const collect = async (iterable) => {
  const out = [];
  for await (const c of iterable) out.push(c);
  return out;
};

/**
 * 把一轮真实分片喂给 breaker。
 * @returns {Promise<{out: any[], detail: any}>} 产出 + 命中回调收到的 detail
 */
async function runBreaker(chunks, sessionId) {
  let detail = null;
  const onStream = createStreamBreaker({
    getAgent: () => ({}),
    max: DEFAULT_DELTA_REPEAT_MAX,
    onBreak: (_agent, d) => { detail = d; },
  });
  const out = await collect(onStream({ sessionId }, streamOf(chunks)));
  return { out, detail };
}

// ── 用例 ───────────────────────────────────────────────────────────────────

test('真实分片 458 step=1：reasoning 把同一个单元连刷 699 次 → 必须命中并截断', async (t) => {
  const fx = loadFixture();
  if (fx === null) {
    t.skip(`本机没有这份会话日志（${LOG_PATH}），换台机器也能跑`);
    return;
  }
  const turn = fx.get('458:1');
  assert.ok(turn !== undefined, '日志里找不到 turn=458 step=1 这一轮（夹具漂移了？）');
  assert.ok(turn.chunks.length > 1000, `真实分片应当有上千片（实测 ${turn.chunks.length}）`);

  // ★ 真实连续次数：对整段拼好的文本调 detectCycleRepeat 才拿得到。
  const real = detectCycleRepeat(turn.reasoningText);
  assert.ok(real !== null, '整段文本尾部必须能测出周期重复');
  assert.ok(
    real.count >= 600,
    `真实连续重复次数必须 ≥ 600（实测 ${real.count}）—— 这就是 2026-11-28 那次事故的规模`,
  );
  t.diagnostic(`turn=458 step=1 命中：reasoning ${turn.reasoningText.length} 字，尾部同一单元连续 ${real.count} 次`);

  // 端到端：真实分片喂进去必须被截断。
  const { out, detail } = await runBreaker(turn.chunks, 'fixture-458');
  const finishes = out.filter((c) => c.type === 'finish');
  assert.equal(finishes.length, 1, '真实刷屏必须触发截断');
  assert.equal(finishes[0].reason.kind, 'stop', 'finish 原因必须是 stop（约束③）');
  assert.equal(detail?.kind, 'cycle', '必须由「尾部连续周期」判据命中');
  assert.equal(detail?.count, DEFAULT_DELTA_REPEAT_MAX, '命中时报的是阈值（跨过阈值就切流），不是真实连续次数');
});

test('真实分片 459 step=11：reasoning 连刷 920 次 → 必须命中并截断', async (t) => {
  const fx = loadFixture();
  if (fx === null) {
    t.skip(`本机没有这份会话日志（${LOG_PATH}），换台机器也能跑`);
    return;
  }
  const turn = fx.get('459:11');
  assert.ok(turn !== undefined, '日志里找不到 turn=459 step=11 这一轮（夹具漂移了？）');
  assert.ok(turn.chunks.length > 1000, `真实分片应当有上千片（实测 ${turn.chunks.length}）`);

  const real = detectCycleRepeat(turn.reasoningText);
  assert.ok(real !== null, '整段文本尾部必须能测出周期重复');
  assert.ok(
    real.count >= 900,
    `真实连续重复次数必须 ≥ 900（实测 ${real.count}）`,
  );
  t.diagnostic(`turn=459 step=11 命中：reasoning ${turn.reasoningText.length} 字，尾部同一单元连续 ${real.count} 次`);

  const { out, detail } = await runBreaker(turn.chunks, 'fixture-459');
  const finishes = out.filter((c) => c.type === 'finish');
  assert.equal(finishes.length, 1, '真实刷屏必须触发截断');
  assert.equal(finishes[0].reason.kind, 'stop', 'finish 原因必须是 stop（约束③）');
  assert.equal(detail?.kind, 'cycle', '必须由「尾部连续周期」判据命中');
});

test('真实分片 460 step=9：只连刷 24 次（< 阈值 30）→ 必须不命中、不截断', async (t) => {
  const fx = loadFixture();
  if (fx === null) {
    t.skip(`本机没有这份会话日志（${LOG_PATH}），换台机器也能跑`);
    return;
  }
  const turn = fx.get('460:9');
  assert.ok(turn !== undefined, '日志里找不到 turn=460 step=9 这一轮（夹具漂移了？）');

  // ★ 负例：用**生产阈值**去测，测不到就是测不到（不许拿宽松口径糊弄）。
  const atThreshold = detectCycleRepeat(turn.reasoningText, { minCount: DEFAULT_DELTA_REPEAT_MAX });
  assert.equal(
    atThreshold,
    null,
    `尾部重复次数达不到阈值 ${DEFAULT_DELTA_REPEAT_MAX}，必须测不到`,
  );
  // 再用最宽松的口径量一次真实次数：必须 < 阈值（实测 24）。
  const loose = detectCycleRepeat(turn.reasoningText);
  assert.ok(
    loose === null || loose.count < DEFAULT_DELTA_REPEAT_MAX,
    `尾部连续重复次数必须 < 阈值（实测 ${loose?.count ?? 0}）`,
  );
  t.diagnostic(`turn=460 step=9 不命中：reasoning ${turn.reasoningText.length} 字，尾部同一单元只连了 ${loose?.count ?? 0} 次（阈值 ${DEFAULT_DELTA_REPEAT_MAX}）`);

  // 端到端：整轮喂进去也不许截断（防误报）。
  const { out, detail } = await runBreaker(turn.chunks, 'fixture-460');
  assert.equal(
    out.filter((c) => c.type === 'finish').length,
    0,
    '不够长的重复不许截断（防误报）',
  );
  assert.equal(detail, null, '不该有命中回调');
});

test('夹具只读：跑完真实分片后，日志文件与仓库目录都没有被改动', async (t) => {
  // 动手前先拍两边的快照：仓库 test/ 目录的清单 + 日志文件的大小与修改时间。
  const repoBefore = fs.readdirSync(HERE).sort();
  const logExists = fs.existsSync(LOG_PATH);
  const logBefore = logExists ? fs.statSync(LOG_PATH) : null;

  const fx = loadFixture();
  if (fx === null) {
    t.skip(`本机没有这份会话日志（${LOG_PATH}），换台机器也能跑`);
    return;
  }
  // 把三轮都真跑一遍（读日志 + 喂 breaker）。
  for (const spec of CASES) {
    const turn = fx.get(spec.key);
    assert.ok(turn !== undefined, `日志里找不到 turn=${spec.turn} step=${spec.step}`);
    await runBreaker(turn.chunks, `fixture-readonly-${spec.key}`);
  }

  const repoAfter = fs.readdirSync(HERE).sort();
  assert.deepEqual(repoAfter, repoBefore, '夹具不许在仓库里生成任何文件');
  if (logBefore !== null) {
    const logAfter = fs.statSync(LOG_PATH);
    assert.equal(logAfter.size, logBefore.size, '日志文件不许被改动');
    assert.equal(logAfter.mtimeMs, logBefore.mtimeMs, '日志文件不许被改动（只读）');
  }
  t.diagnostic(`只读自检通过：仓库 test/ 目录 ${repoAfter.length} 个文件未变，日志未被改动`);
});
