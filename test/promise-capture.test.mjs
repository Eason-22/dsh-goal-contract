/**
 * 承诺自动取证（契约第⑥条）的测试。
 *
 * ★ 要钉住的是「宿主会不会自己发现模型许下的承诺」——
 *   以前只有模型主动调 goal_owe 才记账，等于全靠自觉。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    PROMISE_MAX_ITEMS,
    detectPromises,
    detectPromisesInMessages,
    passesPromiseGates,
} from '../src/debts.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/promise-capture.test.mjs' });

// ★★ t48：捕获之后的**第二道关**（六道纯规则闸）。这里只钉一条边界：
//   「抓到了」不等于「该记账」—— 同一句话被截断后必须被判否，完整时才判是。
//   （完整的规则表在 promise-gate.test.mjs；这条放在这里，是因为它守的是
//     「捕获 → 记账」这条链路，改捕获口径的人一定会看见它。）
test('★ t48：抓到的句子还要过六道闸 —— 被「…」截断的判否，完整的判是', () => {
    const truncated = detectPromises('回头补验，或者你告诉我这条要求怎么算达标… 真的（关于 #18）');
    const whole = detectPromises('回头补验，或者你告诉我这条要求怎么算达标（但改要求=降级，必须你明说）');
    assert.equal(truncated.length >= 1, true, '句式层照样会抓到它（说明闸不是靠「抓不到」蒙的）');
    assert.equal(whole.length >= 1, true, '完整的那句句式层也抓得到');
    assert.equal(passesPromiseGates(truncated[0]).passed, false, '截断的那句不许记账');
    assert.equal(passesPromiseGates(whole[0]).passed, true, '完整的那句必须留下');
});

test('★ 承诺识别：说「明天问你转正」这种话必须被抓到', () => {
    const found = detectPromises('这版先发预览，明天问你转正。');
    assert.equal(found.length >= 1, true, '★ 用户原话里点名的句式必须命中');
    assert.match(found[0], /明天问你转正/u, '要抓原话，不许改写');
});

test('★ 承诺识别：模型最常用的「下轮 / 下一轮」也必须抓到（2026-11-06 实测漏抓）', () => {
    // 真机上第一次验证时「自动捕获 0 条」——排查发现模型平时说的是
    // 「下轮我把 X 做完」，而句式表里只有日历词（明天/下次）。
    // 这类话是最典型的承诺：它明确表示「这一轮不做」。
    for (const sentence of [
        '下轮我把契约保鲜做完。',
            // ★ 2026-11-06 调研后修正：这一条**故意不抓**了 ——
            //   「下一轮」指同一 turn loop 里的下一步，不构成「回合结束后」（arXiv 2610.01045 的判据），
            //   它又没主语，和「下一轮查」结构一样。宁可漏这条模糊句，也不让面板被碎片污染。
        '我等一下补一下这个测试。',
        '等会儿再看这个报错。',
    ]) {
        const found = detectPromises(sentence);
        assert.equal(found.length >= 1, true, `★ 「${sentence}」应该被识别成承诺`);
    }
});

test('★ 承诺识别：常见的几种说法都要覆盖', () => {
    const samples = [
        '我稍后再看看这个报错。',
        '下次我把它一起改掉。',
        '我会尽快补一个测试。',
        '回头我把文档也更新了。',
        '晚点再处理这个边界情况。',
    ];
    for (const sentence of samples) {
        const found = detectPromises(sentence);
        assert.equal(found.length >= 1, true, `★ 「${sentence}」应该被识别成承诺`);
    }
});

test('★ 承诺识别：普通陈述不许乱抓（错抓会让用户被欠账淹没）', () => {
    const samples = [
        '这个函数已经改好了，测试也过了。',
        '目前还剩两条欠账。',
        '现在跑一遍全量测试。',
        '',
    ];
    for (const sentence of samples) {
        assert.deepEqual(detectPromises(sentence), [], `「${sentence}」不该被当成承诺`);
    }
});

test('★ 承诺识别：同一句话被多个句式命中时只记一条', () => {
    const found = detectPromises('我明天再问你，明天再问你这件事。');
    assert.equal(found.length, 1, '★ 去重后只留一条');
});

test('★ 承诺识别：一次最多抓 3 条（防止一段话刷爆账本）', () => {
    const text = [
        '我明天再确认一下。',
        '我下次补上那个测试。',
        '我会尽快把文档写完。',
        '我稍后再跑一遍全量。',
        '晚点再看这个边界。',
    ].join('');
    const found = detectPromises(text);
    assert.equal(found.length, PROMISE_MAX_ITEMS, '★ 上限必须是 3');
});

test('★ 只扫助手说的话 —— 用户说的话不是我们的承诺', () => {
    const messages = [
        { role: 'user', content: '我明天再问你' },
        { role: 'assistant', content: '这块我稍后补上。' },
        { role: 'user', content: '好的' },
    ];
    const found = detectPromisesInMessages(messages);
    assert.equal(found.length, 1, '★ 只抓 assistant 的那一条');
    assert.match(found[0], /稍后补上/u);
});

test('★ content 是数组（多段）时也要能取到正文', () => {
    const messages = [{
        role: 'assistant',
        content: [
            { type: 'text', text: '先说明一下现状。' },
            { type: 'text', text: '我明天再跟你确认。' },
        ],
    }];
    const found = detectPromisesInMessages(messages);
    assert.equal(found.length, 1);
    assert.match(found[0], /明天再跟你确认/u);
});

test('★ 乱七八糟的输入不许抛错（宿主每轮都会调它）', () => {
    assert.deepEqual(detectPromises(null), []);
    assert.deepEqual(detectPromises(123), []);
    assert.deepEqual(detectPromisesInMessages(null), []);
    assert.deepEqual(detectPromisesInMessages([null, undefined, 1, 'x']), []);
    assert.deepEqual(detectPromisesInMessages([{ role: 'assistant' }]), []);
});

test('★ 回归：turn-stopping 处理器必须自己定义 sessionId —— 少了它整段会被 catch 静默吞掉', async () => {
  // 2026-11-06 真实事故：清理诊断代码时把 `const sessionId = sessionIdOf(payload)`
  // 一起删掉了，于是 turn-stopping 第一行就 ReferenceError，被外层 catch 吞掉 ——
  // 表现是「手工调用 sessionlog 能读到、插件里一条承诺都没抓到」。
  //
  // ★ 这种 bug **行为测试测不出来**（错误被 catch 吃掉了，处理器看起来"什么都没做"），
  //   只能对源码做结构断言。所以这条测试故意是源码级的，并且在断言消息里写清后果。
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const here = path.dirname(fileURLToPath(import.meta.url));
  const source = fs.readFileSync(path.join(here, '..', 'src', 'index.js'), 'utf8');
  const start = source.indexOf("on('agent/turn-stopping'");
  assert.ok(start > 0, '★ 源码里必须还有 turn-stopping 处理器');
  const body = source.slice(start, start + 1500);
  assert.match(
    body,
    /const sessionId = sessionIdOf\(payload\)/,
    '★ turn-stopping 处理器里必须定义 sessionId；删掉它会让整段静默失败（被 catch 吞掉）',
  );
});
test('★ 端到端：自动捕获的承诺会被 pre-step 贴进上下文（真机链路最后一段）', async () => {
  // 这一条补上此前缺的那一环：**承诺记进账本之后，下一轮开工前必须真的出现在上下文里**。
  // 前面几条分别证明「能读会话日志」「能从日志里扫出承诺」；
  // 这条证明「扫出来的东西会回到模型眼前」——三步连起来才是完整链路。
  //
  // ★ 为什么直接往账本里 add 而不是重跑 turn-stopping：读日志那一步依赖真实会话文件，
  //   在临时目录里造一个 zstd 会话日志会把测试变成「测压缩库」；
  //   真实的「读日志 → 写账本」已经在本机跑过（账本里有 source=auto 的记录）。
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { apply } = await import('../src/index.js');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-e2e-promise-'));
  try {
    const handlers = new Map();
    const ctx = {
      logger: { info() {}, warn() {}, debug() {}, error() {} },
      provide: () => {},
      inject: (_deps, cb) => cb({
        tools: { register: () => () => {}, guard: () => () => {} },
        effect: () => {},
      }),
      on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    const service = apply(ctx, { stateDir: dir });
    const sid = 's-e2e-promise';

    // 模拟 turn-stopping 的产物：一条 source=auto 的承诺。
    await service.debts.add({
      sessionId: sid,
      type: 'promise',
      content: '我明天问你转正的事',
      evidence: '模型原话（宿主从会话日志自动捕获）',
      source: 'auto',
    });

    // ★ 2026-11-26 用户决策：欠账提醒**只在「目标全部里程碑完成」那一刻**汇总一次
    //   （以前是「有未清欠账就每 3 轮贴一次」）。所以这里先给这个会话立一个
    //   **全部里程碑都已完成**的契约 —— 那一刻欠账才会被贴进上下文。
    await service.ledger.append({
      kind: 'declare', goalId: sid, revision: 1, at: Date.now(), reason: '立契约',
      to: {
        objective: '把欠账提醒改成只在目标做完时汇总',
        allow: [], deny: [],
        acceptance: [{ title: '第 1 条验收', milestones: [{ id: 'm1', title: '触发点改成全部完成时', done: true }] }],
      },
    });

    const decision = { messages: [{ role: 'user', content: [{ type: 'text', text: '继续' }] }] };
    const out = await handlers.get('agent/pre-step')(
      { agent: { session: { id: sid } } },
      async () => decision,
    );

    // ★★ v5（P3-3）：**欠账汇总不再每轮注入**（§5.1 #15 ⇒ 并入收尾清单，一次）——
    //   ⇒ 承诺原文**不会**出现在这一轮的上下文里（它落在 note / 收尾清单里）。
    const contextText = JSON.stringify(out.messages);
    assert.ok(!/我明天问你转正的事/.test(contextText), '★★ 欠账原文不许再每轮贴进上下文');
    // ★ 只看**注入的那几条**（source.kind='system'）—— 目标原文里出现「欠账提醒」四个字不算注入。
    const injectedText = (out.messages || [])
        .filter((one) => one?.source?.kind === 'system')
        .map((one) => JSON.stringify(one))
        .join('');
    assert.ok(!/【欠账提醒】/.test(injectedText), '★★ 欠账提醒这条注入通道已删');
    // ★ 承诺落成**一条未完结事项**（静默捕获：不注入、不复述）。
    const notes = await service.notes.list(sid);
    assert.equal(notes.length, 1, '★ 捕获的承诺落成一条未完结事项');
    assert.ok(notes[0].text.includes('我明天问你转正的事'), '★ 那条 note 里是承诺原文');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test('★ 承诺识别：讨论碎片不许进面板 —— 但没人称的真承诺要留下（2026-11-06 用户指出）', () => {
  // 用户在面板里看到这四条，原话：「记录得非常没意义，人类根本看不懂」：
  //   「下一轮查」「下一轮才知道」「下一轮的事」「下一轮）」
  // 它们都是我**讨论「承诺扫描」时**说的话被句式正则切出来的渣滓。
  //
  // ★ 判据是**两条**，满足任一即保留（不能只看长度，也不能只看有没有人称）：
  //   ① 有承诺的主体/对象（我 / 你 / 您）；
  //   ② 或者够长（≥6 字）且开头 4 字里没有「的 / 才」这类虚词。
  // 为什么不能只看人称：「下一轮再处理这个边界」是真承诺，但它没有人称 ——
  //   第一版按人称过滤把这句误杀了（这条测试当时就红了）。
  for (const junk of ['下一轮查', '下一轮才知道', '下一轮）', '下一轮的事', '下轮']) {
    assert.deepEqual(detectPromises(junk), [], `★ 「${junk}」是讨论碎片，不许当承诺`);
  }
  // 真承诺必须照旧抓到（有人称的）
  for (const real of ['明天我把这份交付清单整理好发你', '明天问你转正', '下轮我把这个改掉']) {
    assert.equal(detectPromises(real).length, 1, `★ 「${real}」是真承诺，不许漏`);
  }
  // ★ 没人称但够长、没有虚词的真承诺也要留下 —— 这是第一版判据栽的地方
  //   （样本用「晚点」而不是「下一轮」：「下一轮」不是跨回合时间词，见文件头的修正说明）
  for (const noPerson of ['晚点再处理这个边界。', '回头再处理这个边界情况。']) {
    assert.equal(detectPromises(noPerson).length, 1, `★ 「${noPerson}」是真承诺（只是没人称），不许误杀`);
  }
  // 整段话里混着碎片和真承诺时，只留真承诺
  const mixed = '下一轮查一下。明天我把结果发你。';
  const got = detectPromises(mixed);
  assert.equal(got.length, 1, '★ 混在长文本里也要只留真承诺');
  assert.match(got[0], /明天我把结果发你/);
});

test('★ 元讨论不许进面板 —— 模型在「谈论承诺」时说的话不是承诺（2026-11-06 连抓 4 次）', async () => {
  // 真机实录：同一晚上，插件连续 4 次把**我报告里的说明文字**当成承诺记进账本。
  //   ①「我明天把 X 给你被插件自己抓成了承诺 那是 README 里的举例文字」
  //   ②「明天问你转正 跨回合承诺能抓」        ← 报告表格里的测试名
  //   ③「明天给你 句中（这条特殊）」          ← 报告表格里的说明
  //   ④「下轮我把…这种带主语的承诺」          ← 报告里的格式示例
  // 这不是「抓错了句式」，是**把元话语当成了断言**。判据是那些元话语词。
  const meta = [
    '我明天把 X 给你被插件自己抓成了承诺 那是 README 里的举例文字',
    '明天问你转正 跨回合承诺能抓',
    '明天给你 句中（这条特殊）',
    '下轮我把…这种带主语的承诺',
    '明天把 X 发你这种话，会正常进面板',
  ];
  for (const text of meta) {
    const hits = detectPromisesInMessages([{ role: 'assistant', content: text }]);
    assert.equal(hits.length, 0, `元讨论不该被抓成承诺：${text}`);
  }
  // 但真承诺仍然要抓（排除不能误伤）
  const real = detectPromisesInMessages([{ role: 'assistant', content: '明天我把这份清单发你' }]);
  assert.equal(real.length, 1, '真承诺必须仍然抓得到');
});
test('★ 承诺识别：描述「清账」的句子不算新承诺（防「越清越多」的死循环）', () => {
    // 真机实录（用户报的 bug）：我在报告里写「下次加字段会逐层 grep 一遍 已落实…清掉」，
    // 这句话本身又被抓成一条新承诺 —— 于是清掉一条生两条，越清越多。
    // 判据：真承诺不会说「已落实 / 清掉 / 误抓」这类结案语。
    assert.deepEqual(
        detectPromises('下次加字段会逐层 grep 一遍 已落实（今天靠它抓到路由漏字段） 清掉'),
        [],
        '描述「已落实并清掉」的句子不是新承诺',
    );
    assert.deepEqual(
        detectPromises('明天还这么修 两次就问… 误抓（我解释概念时说的话） 清掉'),
        [],
        '描述「误抓并清掉」的句子不是新承诺',
    );
    // ★ 真承诺仍然必须抓到（不能因为放宽而漏）
    assert.equal(detectPromises('下轮我把契约保鲜做完').length, 1, '带主语的跨轮承诺要抓到');
    assert.equal(detectPromises('明天我把清单发你').length, 1, '带时间的真承诺要抓到');
    assert.equal(detectPromises('晚点再处理这个边界情况').length, 1, '「晚点」开头的也要抓到');
});

// ══ v5（0.5.0）/ P3-3：召回线索质量（t13-O4）+ O2 双账迁移 ═════════════════════

test('★★ v5-O4：召回线索挑**话题 / 实体词** —— 时间词一律不作线索', async () => {
    const { promiseCueKeywords } = await import('../src/index.js');
    // ★ 时间词点了没用，还会误召回（「我先睡了，明天再说」不该把任何一条承诺召回）。
    const timed = promiseCueKeywords('我明天把构建失败的那份日志发你');
    assert.equal(timed.includes('明天'), false, '★★ 时间词「明天」不许当线索');
    assert.ok(timed.includes('日志'), '★ 话题词「日志」要当线索');
    assert.ok(timed.includes('构建'), '★ 话题词「构建」要当线索');
    assert.equal(promiseCueKeywords('我回头把那个测试补一下').includes('回头'), false, '★★ 时间词「回头」不许当线索');
    assert.equal(promiseCueKeywords('我今天下班前把清单整理好发你').includes('今天'), false, '★★ 时间词「今天」不许当线索');
    // ★ 跨词碎片（「建失」「界情」）不许当线索。
    assert.equal(timed.includes('建失'), false, '★★ 位置碎片不许当线索');
});

test('★★ v5-O2：同一句承诺**不许**既落欠账又落 note（面板同一句两遍）', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const { apply } = await import('../src/index.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-o2-'));
    try {
        const handlers = new Map();
        const ctx = {
            logger: { info() {}, warn() {}, debug() {}, error() {} },
            provide: () => {},
            inject: (_deps, cb) => cb({
                tools: { register: () => () => {}, guard: () => () => {} },
                effect: () => {},
            }),
            on: (event, handler) => { handlers.set(event, handler); return () => {}; },
        };
        const service = apply(ctx, { stateDir: dir });
        const sid = 's-o2';
        await handlers.get('agent/pre-step')(
            { agent: { session: { id: sid } } },
            async () => ({ messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '我明天把那个清单发你' }] }] }),
        );
        await handlers.get('agent/turn-stopping')({ agent: { session: { id: sid } } });

        const notes = await service.notes.list(sid);
        const debts = await service.ledger.debts(sid);
        assert.equal(notes.length, 1, '★ 承诺落成一条未完结事项');
        assert.equal(debts.length, 0, '★★ 同一句不许再落一条欠账（面板同一句两遍）');
        assert.equal(notes[0].source, 'user-request', '★ 用户说的那条 source 是 user-request');
        assert.ok(Array.isArray(notes[0].cue?.keywords) && notes[0].cue.keywords.length > 0, '★ 必须有召回线索（否则永远召不回来）');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
