/**
 * ★ 对外说明的「读数句」守卫（task-102）
 *
 * 背景（用户 2026-12-05 拍板的口径，写进了 docs/measurements/README.md 与发版 skill）：
 *
 *   「每次实测必须留下文档数据，然后才能写进对外说明；没有实测文档数据的一律不写。」
 *
 * 这条规矩以前只靠人记。真实教训：说明里写过「1866 条测试全通过」「平均每个目标被打回
 * 4.9 次（最惨一个 74 次）」，那两个数在整个仓库历史里从来没有出处，最后只能删掉。
 * 本测试把这条规矩变成一条**会红的测试**：README.md / README.en.md / CHANGELOG.md 里
 * 凡是带读数的句子，都必须能对上一份 docs/measurements/ 下的实测记录；对不上就红，
 * 并且点名是哪一句、缺哪个数字。
 *
 * 本文件只读不改任何东西：不改 README / README.en.md / CHANGELOG，不改 docs/，
 * 不补记录、不加 skip、不放宽判据。红了就是红了 —— 红了由人决定「补记录」还是「改文案」。
 *
 * ══════════════════════════════════════════════════════════════════════════
 * 判据一：什么算「带读数的句子」
 * ══════════════════════════════════════════════════════════════════════════
 * 收集单位 = 行；正文行再按「。！？」切成句子（表格行整行算一句）。
 *
 * 一行（句）被收录，当且仅当同时满足：
 *   (1) 含 ≥1 个「读数型数字」；
 *   (2) 含 ≥1 个「读数语境标记」；**或者**它含的是「百分比 / 时长 / 比值 / 对照」型
 *       数字 —— 这几类天生就是读数，不看语境也要收。
 *
 * 「读数型数字」（数字紧跟后面的单位/词才算；单位表见 READING_UNITS）：
 *   R1 百分比   数字 + % / ％
 *   R2 时长     数字 + ms / 毫秒 / 秒
 *   R3 比值     形如 A / B（36 / 36、1917 / 0、9/9）
 *   R4 对照     形如 A → B（1758 → 1774、14027ms → 694ms）
 *   R5 计数     数字 + 条 / 次 / 道 / 个 / 项 / 字 / 倍 / 轮
 *   R6 通过失败 数字 + 通过 / 失败 / passed / failed / fail
 *   R7 体积     数字 + MB / KB / GB / 字节
 *
 *   R1/R2/R3/R4/R6/R7 = 无条件读数（自带语境）。
 *   R5（计数）= 需要语境标记，否则「连续 3 轮」「补证 2 次」这类行为参数会被误收。
 *
 * 「读数语境标记」= 这一行（或它所在表格的表头）里出现下列任一词：
 *   实测 / 读数 / 覆盖率 / 准确率 / 延迟 / 耗时 / 盲测 / 盲判 / 全量 / 扫描 / 评测 /
 *   重跑 / 复跑 / 实跑 / 通过率 / 误拦 / 误报 / 条测试 / 测试通过 / 全部通过 /
 *   验证 / 断言 / 留档 / 条数 /
 *   measured / measurement / readings / coverage / accuracy / latency / benchmark /
 *   blind test / false block / passed / failed / full suite / verified / scan
 *
 * 表格行会**继承所在表格的表头**（表头由「|---|---|」那一行确定，上一行就是表头）。
 * 这样「| 打回总次数 | **1,462 次** |」能借表头「| 项目 | 读数 |」的「读数」收到，
 * 而「| 循环检测 | 3 | **真硬** |」借不到语境标记，收不到。
 *
 * ══════════════════════════════════════════════════════════════════════════
 * 判据二：排除规则（哪些是「纯结构性数字」，不算读数）
 * ══════════════════════════════════════════════════════════════════════════
 *   E1 标题行（`#` 开头）整行排除 —— 章节编号（`### 3.`）、标题里的版本号都在标题里。
 *   E2 围栏代码块（``` … ```）内的行排除 —— 命令、配置片段、目录树不是说明句。
 *   E3 HTML 注释行排除。
 *   E4 版本号 / 日期 / 模型型号 / commit hash / 文件行号里的数字不算读数型数字：
 *      它们的下一个字符是 `.` `-` 或字母，不匹配 R1–R7 任何一条（`8B` 不算体积，
 *      体积只认 MB / KB / GB；`0.3.0` / `2026-12-03` / `Qwen3-8B` / `822ada9` 同理）。
 *   E5 平凡小整数 0 与 1 不算「关键数字」—— 任何一份记录里都必然出现，拿它们去匹配
 *      等于没校验。它们仍然是读数型数字（决定这句话收不收），只是不参与出处核对。
 *   E6 「工具个数 / 章节编号 / 步骤编号」这类结构性计数收不到：
 *      「## 7 个工具一览」是标题（E1）；「**第 1 步 · 声明目标。**」的 1 后面跟的是
 *      「步」，步不在 R5 的单位表里；配置默认值（`maxGoalRounds` = 256、
 *      `card.timeoutMs` = 15000）后面没有任何读数单位，也收不到。
 *   E7 配置阈值变更不算读数：一行里出现反引号包的全大写常量名（`[A-Z][A-Z0-9_]{2,}`）
 *      时，这一行的箭头对照（X → Y）按「配置项改值」处理。例如
 *      「`MAX_TEXT_REPEAT_THRESHOLD` raised `30 -> 100` (default stays 30)」
 *      —— 那是配置值，不是实测读数，不该被人去找实测记录。
 *
 * ══════════════════════════════════════════════════════════════════════════
 * 判据三：出处怎么算对上
 * ══════════════════════════════════════════════════════════════════════════
 *   一句的**全部**关键数字，必须落在**同一份**记录文件里
 *   （docs/measurements/<日期>-<主题>.md）。
 *   · 按**数字**匹配，不按整句字符串匹配 —— 中英表述不同，数字是一样的。
 *   · 数字先去掉千分位逗号（`1,462` → `1462`），再按数值归一（`0843` → `843`、
 *     `84.30` → `84.3`）。
 *   · 记录侧抽数字时排除标识符里的数字：前后紧挨字母 / `.` / `-` 的数字一律不算
 *     （版本号、日期、commit hash、模型型号都因此不会污染记录的读数集合）。
 *   · `docs/measurements/README.md` 是模板不是记录，不参与匹配 —— 口径与
 *     `docs/measurements/check-records-fields.mjs` 一致（那份脚本同样排除它）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..'); // 插件仓根 = plugins/dsh-goal-contract/
const MEASUREMENTS_DIR = path.join(ROOT, 'docs', 'measurements');
const DOC_FILES = ['README.md', 'README.en.md', 'CHANGELOG.md'];

// ── 单位表（R5 计数单位）────────────────────────────────────────────────
const READING_UNITS = [
  '％', '%',            // R1 百分比
  'ms', '毫秒', '秒',   // R2 时长
  'MB', 'KB', 'GB', '字节', // R7 体积
  '通过', '失败',        // R6 通过/失败
  'passed', 'failed', 'fail',
  '条', '次', '道', '个', '项', '字', '倍', '轮', // R5 计数
];

// 不看语境也必须收的单位（R1/R2/R3/R4/R6/R7）
const UNCONDITIONAL_UNITS = new Set([
  '％', '%', 'ms', '毫秒', '秒', 'MB', 'KB', 'GB', '字节',
  '通过', '失败', 'passed', 'failed', 'fail',
]);

// 「读数语境标记」
const CONTEXT_MARKERS = [
  '实测', '读数', '覆盖率', '准确率', '延迟', '耗时', '盲测', '盲判', '全量',
  '扫描', '评测', '重跑', '复跑', '实跑', '通过率', '误拦', '误报', '条测试',
  '测试通过', '全部通过', '验证', '断言', '留档', '条数',
  'measured', 'measurement', 'readings', 'coverage', 'accuracy', 'latency',
  'benchmark', 'blind test', 'false block', 'passed', 'failed', 'full suite',
  'verified', 'scan',
];

// 数字 + 单位（R1/R2/R5/R6/R7）
const UNIT_RE = new RegExp(
  `(\\d+(?:\\.\\d+)?)\\s*(${READING_UNITS.map((u) => u.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`,
  'g',
);
// 比值（A / B）
const RATIO_RE = /(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)/g;
// 对照（A → B）
const ARROW_RE = /(\d+(?:\.\d+)?)\s*(?:→|->|~|～|–|—|至)\s*(\d+(?:\.\d+)?)/g;

// ── 小工具 ────────────────────────────────────────────────────────────

/** 去掉千分位逗号（`1,462` → `1462`），数字才能按值匹配。 */
function stripThousands(text) {
  let out = text;
  let prev;
  do {
    prev = out;
    out = out.replace(/(\d)[,，](\d)/g, '$1$2');
  } while (out !== prev);
  return out;
}

/** 数字归一：`0843` → `843`，`84.30` → `84.3`。 */
function normalizeNumber(raw) {
  return String(Number(raw));
}

/**
 * 一段文本里的「独立数字」集合。
 * 前后紧挨字母 / `.` / `-` 的数字一律不算（版本号、日期、commit hash、模型型号），
 * 免得它们污染记录的读数集合、让不存在的出处蒙混过关。
 */
function standaloneNumbers(text) {
  const set = new Set();
  let rest = stripThousands(text);
  // 先摘比值：A / B
  rest = rest.replace(/(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)/g, (_, a, b) => {
    set.add(normalizeNumber(a));
    set.add(normalizeNumber(b));
    return ' ';
  });
  // 再摘独立数字
  for (const m of rest.matchAll(/(?<![\w.-])(\d+(?:\.\d+)?)(?![\w.-])/g)) {
    set.add(normalizeNumber(m[1]));
  }
  return set;
}

/** 一句里的读数型数字（带单位 / 比值 / 对照）。 */
function readingNumbersOf(sentenceText) {
  const clean = stripThousands(sentenceText);
  const out = [];
  for (const m of clean.matchAll(UNIT_RE)) {
    const unit = m[2];
    out.push({
      value: normalizeNumber(m[1]),
      unit,
      kind: 'unit',
      unconditional: UNCONDITIONAL_UNITS.has(unit),
    });
  }
  for (const m of clean.matchAll(RATIO_RE)) {
    for (const side of [m[1], m[2]]) {
      out.push({ value: normalizeNumber(side), unit: '/', kind: 'ratio', unconditional: true });
    }
  }
  for (const m of clean.matchAll(ARROW_RE)) {
    for (const side of [m[1], m[2]]) {
      out.push({ value: normalizeNumber(side), unit: '→', kind: 'arrow', unconditional: true });
    }
  }
  return out;
}

/** 正文行按「。！？」切句；表格行整行算一句。 */
function splitSentences(line, isTableRow) {
  if (isTableRow) return [{ text: line }];
  const parts = line
    .split(/(?<=[。！？!?])/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => ({ text: s }));
  return parts.length ? parts : [{ text: line }];
}

// ── 记录侧 ────────────────────────────────────────────────────────────

/** docs/measurements/ 下的实测记录（README.md 是模板，不算记录）。 */
function loadRecords() {
  if (!fs.existsSync(MEASUREMENTS_DIR)) {
    throw new Error(`找不到实测记录目录：${MEASUREMENTS_DIR}`);
  }
  const files = fs
    .readdirSync(MEASUREMENTS_DIR)
    .filter((f) => f.endsWith('.md') && f !== 'README.md')
    .sort();
  return files.map((f) => {
    const text = fs.readFileSync(path.join(MEASUREMENTS_DIR, f), 'utf8');
    return { file: f, path: `docs/measurements/${f}`, numbers: standaloneNumbers(text) };
  });
}

// ── 说明侧 ────────────────────────────────────────────────────────────

/** 扫一个对外说明文件，收出所有「带读数的句子」。 */
function collectClaims(fileName) {
  const text = fs.readFileSync(path.join(ROOT, fileName), 'utf8');
  const lines = text.split(/\r?\n/);
  const claims = [];
  let inFence = false;
  let tableHeader = '';

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (/^```/.test(line)) { // E2 围栏代码块
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (/^<!--/.test(line)) continue; // E3 HTML 注释
    if (/^#{1,6}\s/.test(line)) continue; // E1 标题行

    // 表格表头：`|---|---|` 那一行的上一行就是表头
    if (/^\|[\s:|-]+\|$/.test(line)) {
      tableHeader = lines[i - 1] || '';
      continue;
    }
    const isTableRow = line.startsWith('|');
    const contextText = (isTableRow ? `${tableHeader} ` : '') + line;
    // E7：这一行在讲配置常量（反引号包的全大写常量名）时，箭头对照（X → Y）按
    // 「配置阈值变更」处理，不是实测读数 —— 例如
    // 「`MAX_TEXT_REPEAT_THRESHOLD` raised `30 -> 100` (default stays 30)」。
    const isConfigChange = /`[A-Z][A-Z0-9_]{2,}`/.test(line);

    for (const sentence of splitSentences(line, isTableRow)) {
      const allNumbers = readingNumbersOf(sentence.text);
      const numbers = isConfigChange
        ? allNumbers.filter((n) => n.kind !== 'arrow')
        : allNumbers;
      if (numbers.length === 0) continue;
      const unconditional = numbers.some((n) => n.unconditional);
      const hasContext = CONTEXT_MARKERS.some((m) => contextText.includes(m));
      if (!unconditional && !hasContext) continue; // R5 计数必须借语境

      // E5：0 与 1 是平凡值，不参与出处核对
      const keyNumbers = [...new Set(numbers.map((n) => n.value))]
        .filter((v) => v !== '0' && v !== '1');
      if (keyNumbers.length === 0) continue;

      claims.push({
        file: fileName,
        lineNo: i + 1,
        text: sentence.text,
        keyNumbers,
      });
    }
  }
  return claims;
}

/** 一句的出处核对：必须有一份记录同时含住全部关键数字。 */
function checkBacking(records, claim) {
  let best = null;
  for (const rec of records) {
    const missing = claim.keyNumbers.filter((n) => !rec.numbers.has(n));
    if (missing.length === 0) return { record: rec, missing: [] };
    if (!best || missing.length < best.missing.length) best = { record: rec, missing };
  }
  const missingEverywhere = claim.keyNumbers.filter(
    (n) => !records.some((r) => r.numbers.has(n)),
  );
  return { record: best ? best.record : null, missing: best ? best.missing : claim.keyNumbers, missingEverywhere };
}

/** 报错正文：出处文件 + 行号 + 那句话原文 + 它缺哪个数字。 */
function reportUnbacked(unbacked, records) {
  const lines = [];
  lines.push(`对外说明里的读数句对不上实测记录（共 ${unbacked.length} 句）`);
  lines.push('');
  unbacked.forEach((c, idx) => {
    const r = checkBacking(records, c);
    lines.push(`  ${idx + 1}) ${c.file}:${c.lineNo}`);
    lines.push(`     原句：${c.text}`);
    lines.push(`     关键数字：${c.keyNumbers.join('、')}`);
    lines.push(
      `     缺：${r.missing.join('、')}`
      + `（docs/measurements/ 的 ${records.length} 份记录里一份都没有）`,
    );
    if (r.missingEverywhere.length > 0) {
      lines.push(
        `     其中 ${r.missingEverywhere.join('、')} 在任何一份记录里都找不到；`
        + `其余只在部分记录里出现（最接近的一份：${r.record ? r.record.path : '（无）'}）。`,
      );
    } else {
      lines.push(
        `     这些数字各自都能在某份记录里找到，但没有任何**一份**记录同时含住全部关键数字`
        + `（最接近的一份：${r.record ? r.record.path : '（无）'}）。`,
      );
    }
    lines.push('');
  });
  lines.push('处理办法二选一：补一份 docs/measurements/<日期>-<主题>.md 记录，');
  lines.push('或者把这句话里的读数删掉 / 改成不带读数的说法（不要凭记忆写数字）。');
  return lines.join('\n');
}

// ── 测试 ──────────────────────────────────────────────────────────────

const RECORDS = loadRecords();

for (const fileName of DOC_FILES) {
  test(`★ 读数句守卫：${fileName} 里带读数的句子必须能对上一份 docs/measurements/ 记录`, () => {
    const claims = collectClaims(fileName);
    const unbacked = claims
      .map((c) => ({ claim: c, ...checkBacking(RECORDS, c) }))
      .filter((x) => x.missing.length > 0)
      .map((x) => x.claim);

    console.log(
      `  ${fileName}：收 ${claims.length} 句读数句，`
      + `${claims.length - unbacked.length} 句有出处 / ${unbacked.length} 句没出处`,
    );

    assert.equal(
      unbacked.length,
      0,
      reportUnbacked(unbacked, RECORDS),
    );
  });
}

test('★ 读数句守卫 · 判据自检：判据没写窄、也没写成恒真', () => {
  const claims = DOC_FILES.flatMap(collectClaims);

  // (a) 判据没写窄：收得到足够多的读数句
  assert.ok(
    claims.length >= 50,
    `只收集到 ${claims.length} 句读数句 —— 判据可能写窄了（判据见本文件头注释）`,
  );

  const results = claims.map((c) => ({ claim: c, ...checkBacking(RECORDS, c) }));
  const backed = results.filter((r) => r.missing.length === 0);
  const unbacked = results.filter((r) => r.missing.length > 0);

  console.log(
    `  自检：当前 ${claims.length} 句读数句，${backed.length} 句有出处 / ${unbacked.length} 句没出处`
    + '（(c) 不看这个数字 —— 判据恒不恒真靠下面的变异自检证明）',
  );

  // (b) 出处核对这条路径真的能走通（有句子找得到记录）
  assert.ok(
    backed.length > 0,
    '没有任何一句读数句能对上一份记录 —— 要么判据错了，要么记录目录读空了',
  );

  // (c) 变异自检：判据没写成恒真 —— 造一句**注定对不上**的假句子，喂给同一套核对逻辑，
  //     断言它被判为「没出处」。
  //
  //     为什么改（2026-12-06）：原来这条断言写的是 `unbacked.length > 0`，也就是
  //     「当前仓库里必须存在一句对不上记录的读数句」。那是拿**仓库当前状态**去证明
  //     「判据没写成恒真」—— 一旦记录补齐了（上一张单把 67 句无出处读数清理干净，
  //     三个文件守卫全绿），这条断言就会自己转红，把「记录补齐了」误报成「守卫坏了」。
  //     证明「判据不是恒真」不该依赖仓库状态，应该用**变异**证明：造一句注定对不上
  //     记录的假句子喂给同一个 checkBacking，断言它被判为「没出处」。这样判据的红绿
  //     只由核对逻辑本身决定 —— 比「现在恰好有红的」更强，且不随清理进度失效。
  //
  //     假 claim 的形状照 collectClaims 的产出（file / lineNo / text / keyNumbers），
  //     keyNumbers 里放一个任何记录里都不可能出现的数。
  const MUTANT_NUMBER = '987654321';
  const mutantClaim = {
    file: '__mutant__.md',
    lineNo: 1,
    text: `变异自检用的假读数句：实测 ${MUTANT_NUMBER} 次。`,
    keyNumbers: [MUTANT_NUMBER],
  };
  const mutantBacking = checkBacking(RECORDS, mutantClaim);
  assert.ok(
    mutantBacking.missing.length > 0,
    '变异自检：喂一句注定无出处的句子，核对逻辑必须判它没出处 —— '
    + '这证明判据没有写成恒真，且不依赖仓库当前是否干净',
  );
  assert.ok(
    mutantBacking.missing.includes(MUTANT_NUMBER),
    `变异自检：核对逻辑把那句判成了「有出处」（缺 ${mutantBacking.missing.join('、') || '（空）'}），`
    + `但它应当点名缺 ${MUTANT_NUMBER} —— 这证明判据没有写成恒真，`
    + '且不依赖仓库当前是否干净',
  );
  // 前提自检：变异用的这个数必须真的在任何一份记录里都不存在，
  // 否则「注定无出处」这个前提不成立（这句在断言之后跑，是兜底不是主判据）。
  assert.ok(
    !RECORDS.some((r) => r.numbers.has(MUTANT_NUMBER)),
    `变异自检用的假数字 ${MUTANT_NUMBER} 竟然出现在某份实测记录里 —— `
    + '换一个任何记录里都不可能出现的数，否则「注定无出处」这个前提不成立',
  );

  // (d) 抽查：README 里那句真实退回数据必须被收进来、并且判为有出处
  const known = claims.find(
    (c) => c.file === 'README.md' && c.keyNumbers.includes('1462'),
  );
  assert.ok(
    known,
    'README.md 里「1,462 次」那句没有被收进来 —— 判据坏了',
  );
  const knownBacking = checkBacking(RECORDS, known);
  assert.equal(
    knownBacking.missing.length,
    0,
    `README.md:${known.lineNo}「${known.text}」明明有出处记录（`
    + `${knownBacking.record ? knownBacking.record.path : '（无）'}），却判成没出处：`
    + `缺 ${knownBacking.missing.join('、')}`,
  );

  // (e) 反向抽查：docs/measurements/ 里留了档的那些读数，说明里必须真的写了 ——
  //     这条证明「真读数确实被收进来了」，不是只证明集合不为空。
  //     注意只查「这个数本身有没有出处」，不查整句是否全绿 —— 整句里别的数缺了
  //     是另一码事（比如「36 / 36 = 100%」里的 100% 没留档，那正是本测试要报的）。
  for (const n of ['2856', '1462', '1232', '84.3', '13.8', '1866', '1917', '36']) {
    const hit = claims.find((c) => c.keyNumbers.includes(n));
    assert.ok(
      hit,
      `记录里留了 ${n}，但三份对外说明里一句都没提到它 —— 判据收窄了（判据见本文件头注释）`,
    );
    assert.ok(
      RECORDS.some((r) => r.numbers.has(n)),
      `记录侧抽数坏了：${n} 在 docs/measurements/ 的 ${RECORDS.length} 份记录里一份都找不到`,
    );
  }
});
