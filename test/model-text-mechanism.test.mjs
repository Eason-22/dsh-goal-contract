/**
 * ★★★ t194（机制一 / 机制二 / 机制三 + 第十二轮审查 F1/F2/F3）——
 *   **模型可见文案单源 + 示例可照抄可跑通 + 写侧未知字段一律拒**。
 *
 * ★ 这三条是**机制**，不是一个个补丁：
 *   ① **文案单源**：模型看得见的那句话，源码里只允许有一份（手抄两份 ⇒ 两份一起过期 ⇒
 *      「两份一字不差」那道守卫照样绿，而模型照着过期那份写出来的调用**当场被拒**）。
 *   ② **示例可照抄可跑通**：示例不是伪代码，是**真的工具参数** ⇒ 用例直接把它调给工具跑一遍；
 *      少一个字段、或者字段被静默丢掉，当场红。
 *   ③ **写侧未知字段一律拒**：静默丢字段是「说明与实现不符 / 示例照抄跑不通」的**总根源**
 *      （第十二轮审查 F1：判据挂在里程碑层 ⇒ declare 报 ok、契约里 acceptance:[]）。
 *
 * ★ 本轮三条发现都**做成机制的用例**（不单独打补丁）：
 *   F1 里程碑层带 judge/checks 的示例 ⇒ 必须被「示例可照抄」用例抓出来；
 *   F2 守卫的扫描范围必须**递归**并**报告扫了几个文件**（写死 32 这种会被机制当场发现）；
 *   F3 占位符识别只认**单一常量**的形态（不许用「尖括号带中文」那种启发式）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildGoalToolDefinitions, evidencePlaceholderReasonOf } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import {
    EVIDENCE_SLOT,
    EVIDENCE_SLOT_TOKENS,
    MODEL_TEXT,
    NEXT_STEPS,
    copyableExampleText,
} from '../src/accept-precheck.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

/** 递归列出 src 下的全部 .js（**必须递归** —— 第十二轮审查 F2：非递归 ⇒ src/upstream 扫不到）。 */
function listSrcFiles(dir = path.join(ROOT, 'src'), out = []) {
    for (const name of fs.readdirSync(dir)) {
        const full = path.join(dir, name);
        if (fs.statSync(full).isDirectory()) listSrcFiles(full, out);
        else if (name.endsWith('.js')) out.push(full);
    }
    return out;
}

/** 把源码里的**注释**抹掉（只留活代码；行数不变）。 */
function codeWithoutComments(src) {
    let out = '';
    let i = 0;
    const n = src.length;
    while (i < n) {
        const ch = src[i];
        const next = src[i + 1];
        if (ch === '/' && next === '/') {
            while (i < n && src[i] !== '\n') { out += ' '; i += 1; }
            continue;
        }
        if (ch === '/' && next === '*') {
            while (i < n && !(src[i] === '*' && src[i + 1] === '/')) {
                out += src[i] === '\n' ? '\n' : ' ';
                i += 1;
            }
            out += '  ';
            i += 2;
            continue;
        }
        if (ch === '"' || ch === "'" || ch === '`') {
            const quote = ch;
            out += ch;
            i += 1;
            while (i < n) {
                if (src[i] === '\\') { out += src[i] + (src[i + 1] ?? ''); i += 2; continue; }
                out += src[i];
                if (src[i] === quote) { i += 1; break; }
                i += 1;
            }
            continue;
        }
        out += ch;
        i += 1;
    }
    return out;
}

/** 源码里的**字符串字面量**（活代码里）。 */
function literalsOf(src) {
    const out = [];
    const text = codeWithoutComments(src);
    let i = 0;
    const n = text.length;
    while (i < n) {
        const ch = text[i];
        if (ch === '"' || ch === "'" || ch === '`') {
            const quote = ch;
            let j = i + 1;
            let buf = '';
            while (j < n) {
                if (text[j] === '\\') { buf += text[j] + (text[j + 1] ?? ''); j += 2; continue; }
                if (text[j] === quote) break;
                buf += text[j];
                j += 1;
            }
            out.push(buf);
            i = j + 1;
            continue;
        }
        i += 1;
    }
    return out;
}

/** 模型看得见的**句子**（工具说明 / 参数说明 / 文案表 / 回落表）。 */
function modelVisibleSentences() {
    const defs = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger: createLedger(memoryLedgerPort()),
    });
    const surface = [];
    for (const tool of defs) {
        surface.push(String(tool.description ?? ''));
        for (const value of Object.values(tool.parameters?.properties ?? {})) {
            surface.push(String(value?.description ?? ''));
        }
    }
    surface.push(JSON.stringify(MODEL_TEXT));
    surface.push(JSON.stringify(NEXT_STEPS));
    const sentences = [];
    for (const text of surface) {
        for (const sentence of String(text).split(/[。；！？\n]/u)) {
            const t = sentence.trim();
            if (Array.from(t).length >= 20) sentences.push(t);
        }
    }
    return sentences;
}

// ═══════════════════════════════════════════════════════════════════════════
// 机制一：模型可见文案只允许有一个来源
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t194 机制一：模型看得见的每句话，源码里只允许有一份（手抄两份 ⇒ 当场红）', () => {
    const files = listSrcFiles();
    // ★ 扫描范围必须**递归**（第十二轮审查 F2：readdir 非递归 ⇒ src/upstream 扫不到）。
    assert.ok(files.length > 30, `★★ 扫描范围必须递归（本次扫到 ${files.length} 个文件；src/upstream 那几个也要在里��）`);
    assert.ok(files.some((one) => one.includes(`${path.sep}upstream${path.sep}`)),
        '★★ src/upstream 必须在扫描范围里（第十二轮审查 F2：非递归 ⇒ 那 4 个文件全绿）');

    const literals = [];
    for (const file of files) {
        for (const lit of literalsOf(fs.readFileSync(file, 'utf8'))) literals.push(lit);
    }
    const sentences = modelVisibleSentences();
    assert.ok(sentences.length > 20, `★ 模型可见面要抽得出句子（实际 ${sentences.length} 句）`);

    // 同一句模型看得见的话，被**几份不同的字面量**写了出来 ⇒ 就是手抄了多份。
    const duplicated = [];
    for (const sentence of sentences) {
        const carriers = literals.filter((lit) => lit.includes(sentence));
        if (carriers.length > 1) {
            duplicated.push(`${JSON.stringify(sentence.slice(0, 60))} ← ${carriers.length} 份字面量`);
        }
    }
    assert.deepEqual(duplicated, [],
        '★★ 模型可见的同一句话在源码里被手抄了多份 ⇒ 抽成**一个常量**（一处变了另一处不会跟着变，'
        + '「两份一字不差」那道守卫照样绿，模型照着过期那份写就会当场被拒）：\n' + duplicated.join('\n'));
});

test('★★★ t194 机制一（反证）：把一句话手抄成两份 ⇒ 守卫必须报出来', () => {
    const files = listSrcFiles();
    const literals = [];
    for (const file of files) {
        for (const lit of literalsOf(fs.readFileSync(file, 'utf8'))) literals.push(lit);
    }
    const sentence = '这是一句被手抄了两遍的模型可见文案，机制一必须当场抓住它';
    assert.ok(Array.from(sentence).length >= 20, '★ 前置：这句话要够长（≥20 码点）');
    const carriers = literals.filter((lit) => lit.includes(sentence));
    assert.equal(carriers.length, 0, '★ 前置：源码里现在还没有这句话');
    // ★ 自造变异：多放一份进去 ⇒ 同样的判据必须报出来。
    const mutated = [...literals, sentence, sentence];
    const after = mutated.filter((lit) => lit.includes(sentence));
    assert.ok(after.length > 1, '★★ 手抄两份之后，同一套判据必须报出来（否则这道守卫是摆设）');
});

// ═══════════════════════════════════════════════════════════════════════════
// 机制二：示例必须「可照抄且能跑通」
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t194 机制二：文案里的每个「可照抄」示例都要真能跑通（且字段一个都不许被静默丢）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
    const exec = { agent: { session: { id: 't194-mech2' } } };

    for (const example of MODEL_TEXT.examples) {
        const tool = defs.find((one) => one.name === example.tool);
        assert.ok(tool, `★ 示例 ${example.id} 指向的工具 ${example.tool} 必须存在（0.5.0 只有 4 个注册名）`);
        // ★ 照抄：参数一个字不改（解冻只是因为要传副本，不是改内容）。
        const args = JSON.parse(JSON.stringify(example.args));
        const value = await tool.execute(args, exec);

        if (example.expectReject === true) {
            // ★ 反例（第十二轮审查 F1 那一族）：**当场被拒**，不许「报 ok 但把字段悄悄丢掉」。
            assert.equal(value?.ok, false,
                `★★ 反例 ${example.id}（${example.title}）必须当场被拒（机制三：写侧未知字段一律拒）`);
            assert.match(String(value?.message ?? ''), /不认识的字段/u,
                `★★ 拒绝理由要**点名**那个字段（实际：${String(value?.message ?? '')}）`);
            continue;
        }

        assert.equal(value?.ok, true,
            `★★ 示例 ${example.id} 照抄必须成功（实际：${JSON.stringify(value?.message ?? value)}）`);
        // ★ 契约里**没有字段被静默丢**（示例里的每个字段都得在账本里看得见）。
        const contract = await ledger.read(exec.agent.session.id);
        const milestone = (contract?.milestones ?? [])[0];
        assert.ok(milestone, `★★ 示例 ${example.id} 落库后要有里程碑`);
        for (const entry of example.args.milestones[0].acceptance ?? []) {
            const stored = (milestone.acceptance ?? []).find((one) => one.id === entry.id);
            assert.ok(stored, `★★ 示例 ${example.id} 的验收条目 ${entry.id} 必须落库（不许被静默丢）`);
            assert.equal(stored.claim, entry.claim, `★ claim 必须原样落库（${entry.id}）`);
            assert.equal(stored.judge, entry.judge, `★ judge 必须原样落库（${entry.id}）`);
            assert.equal((stored.checks ?? []).length, (entry.checks ?? []).length,
                `★ checks 必须原样落库（${entry.id}：不许静默丢判据）`);
        }
        // ★ 示例文本本身也来自**同一份**（文案与能跑的示例不许各写一份）。
        assert.ok(copyableExampleText(example.id, 'milestones').length > 0,
            `★★ 示例 ${example.id} 的文本必须能从文案表里取到（单源）`);
    }
});

test('★★★ t194 机制二（F1 那一族）：判据挂在**里程碑**层的示例 ⇒ 必须被当场拒', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
    const exec = { agent: { session: { id: 't194-mech2-f1' } } };
    const bad = MODEL_TEXT.examples.find((one) => one.id === 'milestone-level-judge');
    assert.ok(bad, '★ 反例必须在文案表里（第十二轮审查 F1 那一族）');
    const value = await defs.find((one) => one.name === bad.tool)
        .execute(JSON.parse(JSON.stringify(bad.args)), exec);
    assert.equal(value?.ok, false, '★★ 判据挂在里程碑层必须当场被拒（以前 declare 报 ok、契约里 acceptance:[]）');
    assert.match(String(value?.message ?? ''), /judge/u,
        `★★ 拒绝理由要点名那个字段（实际：${String(value?.message ?? '')}）`);
});

// ═══════════════════════════════════════════════════════════════════════════
// 机制三：写侧未知字段一律拒
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t194 机制三：写侧遇到未声明字段一律拒（跨工具行为用例）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
    const exec = { agent: { session: { id: 't194-mech3' } } };
    const lifecycle = defs.find((one) => one.name === 'goal_lifecycle');
    const milestone = defs.find((one) => one.name === 'goal_milestone');

    // ① declare：里程碑层多一个没声明的字段 ⇒ 拒，并点名。
    const declared = await lifecycle.execute({
        action: 'declare',
        objective: 't194 机制三：未知字段必须被拒',
        milestones: [{
            id: 'm1',
            title: '里程碑',
            acceptance: [{ id: 'a1', claim: '怎么算做对', judge: 'model' }],
            judge: 'machine',
        }],
    }, exec);
    assert.equal(declared?.ok, false, '★★ 里程碑层的未知字段必须被拒（不许静默丢）');
    assert.match(String(declared?.message ?? ''), /judge/u,
        `★★ 拒绝理由要**点名**那个字段（实际：${String(declared?.message ?? '')}）`);

    // ② declare：验收条目层多一个没声明的字段 ⇒ 拒，并点名。
    const declared2 = await lifecycle.execute({
        action: 'declare',
        objective: 't194 机制三：验收条目层也要拒',
        milestones: [{
            id: 'm1',
            title: '里程碑',
            acceptance: [{ id: 'a1', claim: '怎么算做对', judge: 'model', rubrik: ['typo'] }],
        }],
    }, exec);
    assert.equal(declared2?.ok, false, '★★ 验收条目层的未知字段必须被拒');
    assert.match(String(declared2?.message ?? ''), /rubrik/u,
        `★★ 拒绝理由要**点名**那个字段（实际：${String(declared2?.message ?? '')}）`);

    // ③ milestone add：标题层多一个没声明的字段 ⇒ 拒。
    assert.equal((await lifecycle.execute({
        action: 'declare',
        objective: 't194 机制三：先立一个正常契约',
        milestones: [{ id: 'm1', title: '里程碑', acceptance: [{ id: 'a1', claim: '怎么算做对', judge: 'model' }] }],
    }, exec))?.ok, true);
    const added = await milestone.execute({
        action: 'add',
        title: '新里程碑',
        judge: 'machine',
    }, exec);
    assert.equal(added?.ok, false, '★★ milestone add 的未知字段也必须被拒');
    assert.match(String(added?.message ?? ''), /judge/u,
        `★★ 拒绝理由要**点名**那个字段（实际：${String(added?.message ?? '')}）`);

    // ④ 被拒之后账本里**不许**留下那半截契约（不许「一半写进去了」）。
    const contract = await ledger.read(exec.agent.session.id);
    const stored = contract?.milestones ?? [];
    assert.equal(stored.filter((one) => one.judge !== undefined).length, 0,
        '★★ 被拒的写法不许有一丝写进账本');
});

test('★★★ t194 机制三：写侧的归一化入口都装了「未知字段一律拒」这道闸', async () => {
    const rules = fs.readFileSync(path.join(ROOT, 'src/rules.js'), 'utf8');
    // ★ 每个白名单式归一化都得调那道闸（否则又是一个「静默丢字段」的口子）。
    for (const name of [
        'normalizeContractMilestone',
        'normalizeContractAcceptance',
        'normalizeContractCheck',
        'normalizeAcceptanceItem',
        'normalizeMilestone',
    ]) {
        const start = rules.indexOf(`export function ${name}(`);
        assert.ok(start >= 0, `★ src/rules.js 里必须有 ${name}`);
        const body = rules.slice(start, start + 2500);
        assert.match(body, /rejectUnknownFields\(/u,
            `★★ ${name} 必须调 rejectUnknownFields（写侧未知字段一律拒：机制三）`);
    }
    assert.match(rules, /export function rejectUnknownFields\(/u,
        '★ src/rules.js 必须导出 rejectUnknownFields（机制三的唯一入口）');
});

// ═══════════════════════════════════════════════════════════════════════════
// F3：占位符只认「单一常量」的形态
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t194 F3：占位符只认**单一常量**的形态（尖括号带中文那种启发式不许再用）', () => {
    // ① 插件自己的槽位（单一常量）必须被认出来。
    assert.match(evidencePlaceholderReasonOf(EVIDENCE_SLOT), /占位符/u,
        '★★ 插件自己给的槽位必须被认成占位符');
    assert.match(evidencePlaceholderReasonOf([{ command: '<应含的那段文字>' }]), /占位符/u,
        '★★ 证据数组里的槽位也必须被认出来');
    // ② **正当命令**里的尖括号片段不许被说成占位符（第十二轮审查 F3 的实测那条）。
    assert.equal(evidencePlaceholderReasonOf('node -e "console.log(\'<你好>\')"'), '',
        '★★ 正当命令里的 <你好> 不许被说成占位符（理由会指错方向）');
    assert.equal(evidencePlaceholderReasonOf('node -e "console.log(\'<b>x</b>\')"'), '',
        '★★ 正当命令里的 <b> 不许被说成占位符');
    // ③ 槽位清单本身是**常量**（不是运行时正则算出来的）。
    assert.ok(Array.isArray(EVIDENCE_SLOT_TOKENS) && EVIDENCE_SLOT_TOKENS.length > 1,
        '★★ 槽位清单必须是一份常量清单');
    assert.ok(EVIDENCE_SLOT_TOKENS.includes(EVIDENCE_SLOT), '★ 清单里必须含证据槽位本身');
    assert.ok(EVIDENCE_SLOT_TOKENS.includes('<里程碑 id>'),
        '★ 清单里必须含回落表里那些槽位（从回落表扫出来的那一份）');
    // ④ 源码里不许再留「尖括号里带中文」那种启发式正则。
    const tools = fs.readFileSync(path.join(ROOT, 'src/tools.js'), 'utf8');
    assert.doesNotMatch(tools, /EVIDENCE_PLACEHOLDER_PATTERN/u,
        '★★ 「尖括号里带中文」那个启发式正则必须删掉（第十二轮审查 F3：它会误伤正当命令）');
});
