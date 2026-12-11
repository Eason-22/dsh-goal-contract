/**
 * ★★★ t181：模型可见文案里**不许再出现不存在的短工具名**（`goal` / `milestone` / `note` / `ask`）。
 *
 * ★ 为什么要有这道守卫（第八轮审查 R3 的真缺陷）：
 *   0.5.0 的对外工具面是**四个注册名**（goal_lifecycle / goal_milestone / goal_note / goal_ask），
 *   但 `src/rules.js` 与 `src/index.js` 里有 12+ 处**模型可见文案**把
 *   `goal({ action: "declare" … })`、`milestone({ action: "add" … })`、`note({ action: "add" … })`
 *   当成**真实存在的工具名**教给模型 ⇒ 模型照抄就会调一个**不存在的工具**。
 *   其中 `rules.js` 里那条「新增里程碑」的示例**照抄必被拒**（`reason` 不在 `add` 的白名单里），
 *   审查者实测复现过。
 *
 * ★ 判据（两种形状，任一命中就红）：
 *   ① **调用形状**：`短名(` 后面紧跟 `{` 或 `action` —— 这就是「把它当工具调用」的铁证；
 *   ② **工具语境**：短名后面紧跟「工具 / 入口 / description / 参数」——
 *      这是「把它当那个工具介绍」的铁证。
 *
 * ★★★ t184（F3）：**再加两种形态**（第九轮审查 F2/F3：这两种形态以前**认不出来**
 *   ⇒ rules.js 的「用 milestone 勾上」、tools.js/notes.js 的 `goal_note.list`
 *   都能在守卫**绿着**的情况下存在 —— 那就是它们漏网的原因）：
 *   ③ **中文动词 + 短名**：`用/调/调用/走/改用/请用/换成 milestone` 这种「拿它当工具用」的写法；
 *   ④ **注册名 + 点号 + 动作名**：`goal_note.list` / `goal_milestone.waive` 这种
 *      「看起来像调用、其实不是合法形状」的伪入口（正解是 `goal_note(action:"list")`）。
 *   ★ ③ 只查**活代码**（注释里「用 note 记账」这类历史叙述满仓都是，
 *     逐条登记豁免没有意义；活代码里的才是模型真会看到的死路）；
 *     ④ 查**全文**（注释里留一个假入口，下一个人就会照着它写调用）。
 *
 * ★ 口径（**注释也算**，与 `no-legacy-tool-names.test.mjs` 不同）：
 *   那道守卫管的是**已下线的长名**（goal_item / goal_query …）不许回到活代码里，
 *   注释里留历史是合理的；本道守卫管的是**不存在的短名**——
 *   哪怕写在注释里，下一个人也会照着它写调用（这正是 R3 那条缺陷的成因）。
 *   ⇒ 所以本道守卫**扫全文**（含注释），历史叙述必须**逐条登记豁免**。
 *
 * ★ 豁免怎么登记（逐条写明理由，不是一锅端）：
 *   每条豁免 = {file, contains, why}：`contains` 是该行里**逐字**存在的稳定片段
 *   （不用行号 —— 行号会漂；片段不会）。命中行里出现该片段 ⇒ 放行。
 *   ★ 豁免清单里每一条都必须写清「这是什么、为什么它不是工具名」。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

/** 本道守卫扫的文件（**只有这两个** —— 别的文件另有守卫管）。 */
const TARGETS = Object.freeze(['src/rules.js', 'src/index.js']);

/**
 * ★★★ t184（F3）：**新形态（③ 中文动词 + 短名 / ④ 注册名.动作）扫的文件** ——
 *   这两种形态是**死路的主要形态**，而 F2 那三处伪入口正落在
 *   `src/rules.js` / `src/tools.js` / `src/notes.js` 里 ⇒ 只扫 rules.js+index.js 抓不到它们。
 *   ★ 老的两种形态（① 调用形状 / ② 工具语境）**仍按原口径只扫 TARGETS**：
 *     它们在 tools.js 里几乎全是历史叙述（`goal` 的参数表 / `ask` 的工具说明……），
 *     逐条登记豁免没有意义；而**新形态**在活代码里零容忍（那是模型真会看到的死路）。
 */
const PSEUDO_ENTRY_TARGETS = Object.freeze([
    'src/rules.js',
    'src/index.js',
    'src/tools.js',
    'src/notes.js',
]);

/**
 * 0.5.0 的**现行注册名**（唯一真相在 src/tools.js 的注册表，这里只是抄一份给守卫用）。
 *
 * ★ 为什么写在这里而不是 import 工具注册表：`src/tools.js` 正在被另一张单（t183）改，
 *   本守卫不许依赖一个**正在变**的文件 —— 否则两处一动就互相打架。
 */
const LIVE_TOOL_NAMES = Object.freeze([
    'goal_lifecycle',
    'goal_milestone',
    'goal_note',
    'goal_ask',
]);

/** 不存在的短名（0.5.0 只有上面 4 个注册名）。 */
const SHORT_NAMES = Object.freeze(['goal', 'milestone', 'note', 'ask']);

/**
 * 检测 ①：调用形状 —— `短名(` 后面紧跟 `{` 或 `action`。
 *
 * ★ 为什么前后都排除 `-`：`dsh-goal-contract`（插件名）、`goal-gate`（诊断名）里
 *   也含 `goal` —— 它们**不是工具名**，不该被当成违规。
 */
const CALL_SHAPE = /(?<![\w-])(goal|milestone|note|ask)\s*\(\s*(?:\{|action\b)/g;

/** 检测 ②：短名后面紧跟「工具 / 入口 / description / 参数」这类工具语境词。 */
const SHORT_NAME = /(?<![\w-])(goal|milestone|note|ask)(?![\w-])/g;
const TOOL_CONTEXT = /(?:工具|入口|description|参数)/;

/**
 * ★★★ t184（F3）检测 ③：**中文动词 + 短名** —— 「用 milestone 勾上」「调 note 记账」这种
 *   「拿它当工具用」的写法（以前这道守卫认不出来 ⇒ F2 的 rules.js:4439 能在守卫绿着时存在）。
 *   ★ 只在**活代码**里查（注释里的历史叙述另行豁免，见 EXEMPTIONS）。
 */
const VERB_SHORT_NAME = /(?:用|调|调用|走|改用|请用|换成)\s*[`'"]?(goal|milestone|note|ask)(?![\w-])/g;

/**
 * ★★★ t184（F3）检测 ④：**注册名 + 点号 + 动作名** —— `goal_note.list` / `goal_milestone.waive`
 *   这种伪入口（看起来像调用，其实不是合法形状；正解是 `goal_note(action:"list")`）。
 *   ★ 查**全文**（注释里留一个假入口，下一个人就会照着它写调用）。
 */
const DOTTED_ACTION = /\b(?:goal_lifecycle|goal_milestone|goal_note|goal_ask)\.(?:add|accept|waive|list|settle|ask|void|declare|amend|complete|status)\b/g;

/**
 * 豁免清单（**逐条**：`contains` = 该行里逐字存在的稳定片段；`why` = 为什么它不是工具名）。
 *
 * ★ 这里面**没有**任何一条是「模型可见文案里的短工具名」——
 *   它们全是三类：
 *     ① **别的插件的参数名**（computer_control_goal 的 `goal` 参数）；
 *     ② **数据取值 / 键名**（note.cue 的线索字段名、账本条目的 kind、抽取用的候选键）；
 *     ③ **历史叙述**（合并期的旧入口名，写在注释里留痕）。
 */
const EXEMPTIONS = Object.freeze([
    // ── ① 别的插件的参数名（与本插件的工具面毫无关系）──
    {
        file: 'src/rules.js',
        contains: '于是**任何**带 goal 参数的第三方工具都被当成',
        why: '这是**第三方插件的工具参数名** `goal`（别的插件注册的工具），不是本插件的工具名',
    },
    {
        file: 'src/rules.js',
        contains: '换个第三方插件注册一个带 goal 参数的工具',
        why: '同上：第三方插件的**参数名**（本插件的工具面里没有 `goal` 这个注册名）',
    },
    {
        file: 'src/rules.js',
        contains: '把任何带 goal 参数的第三方工具误判成改目标',
        why: '同上：第三方插件的**参数名**',
    },
    {
        file: 'src/rules.js',
        contains: '**第三方工具带 goal 参数照样被误拦**',
        why: '同上：第三方插件的**参数名**',
    },
    {
        file: 'src/rules.js',
        contains: '第三方工具带 goal 参数一律放行',
        why: '同上：第三方插件的**参数名**',
    },
    // ── ② 数据取值 / 键名 ──
    {
        file: 'src/rules.js',
        contains: "['objective', 'goal', 'goalText', 'text']",
        why: "这是**从用户原话里抽取目标文本**的候选键名清单（键名，不是工具名）",
    },
    {
        file: 'src/rules.js',
        contains: "RECALL_CUE_KINDS = Object.freeze(['milestone', 'paths', 'keywords', 'at'])",
        why: "这是 **note.cue 的四个线索字段名**（召回口径的数据取值，不是工具名）",
    },
    {
        file: 'src/rules.js',
        contains: "if (noteCueMatches(note, { milestone: event?.milestone })) return 'milestone';",
        why: "同上：`milestone` 是**线索种类**的返回值（数据），不是工具名",
    },
    {
        file: 'src/rules.js',
        contains: "if (String(entry.kind ?? '') !== 'note') continue;",
        why: "`note` 是**账本条目的 kind 值**（数据），不是工具名",
    },
    // ── ③ 历史叙述（合并期的旧入口名，留在注释里是为了留痕）──
    {
        file: 'src/index.js',
        contains: '合并后的对外入口 `goal` 的**六个路由动作**（= 路由闸的出口）。',
        why: '历史叙述：0.4.x 合并期那段「六个路由动作」的记录（老入口名，已下线）',
    },
    {
        file: 'src/index.js',
        contains: '合并后的对外入口 `goal` 的**六个路由动作**也是出口',
        why: '历史叙述：同上一条（合并期的旧入口名，已下线）',
    },
    {
        file: 'src/index.js',
        contains: '这里报的是**真机对外可见**的那一份（`goal` 合并了',
        why: '历史叙述：合并期「老名字仍在定义里但不对外暴露」的留痕',
    },
    {
        file: 'src/index.js',
        contains: '`ask` + `goal`）—— 老名字仍在定义里，但不对外暴露。',
        why: '历史叙述：同上（老名字仍在定义里，但不对外暴露）',
    },
    {
        file: 'src/index.js',
        contains: '这里原来写着 `goal_status` / `note` / `goal_history` 三个只读工具',
        why: '历史叙述：t154 记录「这里原来写着哪三个已下线工具」',
    },
    // —— ④ 注册名.动作：**零豁免**（t185 起）——
    //   这一类（`goal_note.list` / `goal_milestone.waive` 这种伪入口）**一律改掉，不登记豁免**：
    //   豁免是给历史叙述兜底的，活代码里的点号写法就该改成「注册名 + action」的真实写法
    //   （`goal_note(action:"list")`）⇒ 宁可改文案，也不给它留一条豁免口子。
]);

/**
 * 扫一个文件，找出「把短名当工具名」的位置。
 *
 * @param {string} rel 仓库相对路径。
 * @returns {{file: string, line: number, text: string, why: string}[]} 命中位置
 */
function findShortToolNameHits(rel) {
    const file = path.join(ROOT, rel);
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    const hits = [];
    lines.forEach((line, i) => {
        const reasons = [];
        for (const m of line.matchAll(CALL_SHAPE)) {
            reasons.push(`调用形状「${m[0].trim()}」`);
        }
        for (const m of line.matchAll(SHORT_NAME)) {
            const after = line.slice(m.index + m[0].length).replace(/^[`'"“”\s]{0,3}/u, '');
            if (TOOL_CONTEXT.test(after.slice(0, 30))) {
                reasons.push(`工具语境「${m[0]}」`);
            }
        }
        if (reasons.length === 0) return;
        const exempted = EXEMPTIONS.find((one) => one.file === rel && line.includes(one.contains));
        if (exempted) return;
        hits.push({ file: rel, line: i + 1, text: line.trim(), why: reasons.join(' + ') });
    });
    return hits;
}

test('★★★ t181：src/rules.js / src/index.js 里不许出现把短名当工具名的写法', () => {
    const hits = [];
    for (const rel of TARGETS) hits.push(...findShortToolNameHits(rel));
    assert.deepEqual(
        hits,
        [],
        '模型可见文案里出现了**不存在的短工具名**（0.5.0 只有 goal_lifecycle / goal_milestone / '
        + 'goal_note / goal_ask）⇒ 模型照抄就会调一个不存在的工具。请改成注册名；'
        + '确实不是工具名（别的插件的参数名 / 数据取值 / 历史叙述）的，登记进 EXEMPTIONS 并写清理由：\n'
        + hits.map((one) => `  ${one.file}:${one.line} → ${one.why}\n    ${one.text}`).join('\n'),
    );
});

/**
 * 把源码里的**注释**抹掉（只留活代码）。
 *
 * ★ 为什么需要：有些注释会**逐字引用**旧文案当历史留痕（例如「这里原来写的是
 *   「让用户在面板上点完成」」），那是给人看的记录，不是给模型看的 ⇒ 不算违规。
 *   反过来，活代码里的同一句话就是**模型真会看到的死路** ⇒ 必须红。
 *
 * @param {string} src 源码。
 * @returns {string} 抹掉注释后的源码（行数不变，注释处换成空格）。
 */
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

/**
 * ★★★ t184（F3）：**扫「伪入口」两种新形态**（③ 中文动词 + 短名 / ④ 注册名.动作）。
 *
 * @param {string} rel 仓库相对路径。
 * @param {string} [textOverride] 直接给要扫的文本（默认读文件；反证用变异后的文本）。
 * @returns {{file: string, line: number, text: string, why: string}[]} 命中位置
 */
function findPseudoEntryHits(rel, textOverride = null) {
    const source = textOverride === null
        ? fs.readFileSync(path.join(ROOT, rel), 'utf8')
        : textOverride;
    const lines = source.split('\n');
    // ③ 只在活代码里查（把注释抹掉，但**行数不变**，好定位）。
    const liveLines = codeWithoutComments(source).split('\n');
    const hits = [];
    lines.forEach((line, i) => {
        const reasons = [];
        for (const m of liveLines[i].matchAll(VERB_SHORT_NAME)) {
            reasons.push(`中文动词 + 短名「${m[0].trim()}」`);
        }
        for (const m of line.matchAll(DOTTED_ACTION)) {
            reasons.push(`注册名 + 点号 + 动作「${m[0]}」`);
        }
        if (reasons.length === 0) return;
        const exempted = EXEMPTIONS.find((one) => one.file === rel && line.includes(one.contains));
        if (exempted) return;
        hits.push({ file: rel, line: i + 1, text: line.trim(), why: reasons.join(' + ') });
    });
    return hits;
}

test('★★★ t184 F3：伪入口的两种新形态也不许出现（中文动词 + 短名 / 注册名.动作）', () => {
    const hits = [];
    for (const rel of PSEUDO_ENTRY_TARGETS) hits.push(...findPseudoEntryHits(rel));
    assert.deepEqual(
        hits,
        [],
        '出现了**伪入口**：①「用/调 + 短名」把不存在的短名当工具用；'
        + '②「注册名.动作」不是合法调用形状（正解是 goal_note(action:"list") 这种）—— '
        + '模型照抄就会调一个不存在的工具 / 一个会被拒的形状。请改成注册名 + action 形状；'
        + '确实不是工具名的，登记进 EXEMPTIONS 并写清理由：\n'
        + hits.map((one) => `  ${one.file}:${one.line} → ${one.why}\n    ${one.text}`).join('\n'),
    );
});

test('★ t184 F3 反证：把这两种形态**塞回真文件**里，守卫必须报出来（守得住才算数）', () => {
    const rel = 'src/rules.js';
    const source = fs.readFileSync(path.join(ROOT, rel), 'utf8');

    // ① 注册名.动作：把真文件里的一处 `goal_note(action:"list")` 改成 `goal_note.list` ⇒ 必红。
    assert.ok(source.includes('goal_note(action:"list")'), '★ 前置：源文件里确实有这一处');
    const mutated = source.replace('goal_note(action:"list")', 'goal_note.list');
    assert.notEqual(mutated, source, '★ 前置：变异真的发生了');
    const dottedHits = findPseudoEntryHits(rel, mutated);
    assert.ok(dottedHits.length > 0,
        '★★ 把 goal_note(action:"list") 改成 goal_note.list 之后守卫必须报出来（注册名.动作 这种形态不许漏）');

    // ② 中文动词 + 短名：在真文件里塞一句「用 milestone 勾上」⇒ 必红。
    const withVerb = source.replace('MILESTONE_PLAN_SYNC_REQUIREMENT', '用 milestone 勾上对应的那一条');
    assert.notEqual(withVerb, source, '★ 前置：变异真的发生了');
    const verbHits = findPseudoEntryHits(rel, withVerb);
    assert.ok(verbHits.length > 0,
        '★★ 中文动词 + 短名（用 milestone 勾上）必须被抓住（这种形态以前认不出来）');

    // ③ 反向：注册名的**正确**写法不许被误判（守得准才有用）。
    assert.deepEqual(findPseudoEntryHits(rel, 'goal_note(action:"list") 的用法是对的'), [],
        '★ 合法写法不许被误判');
});

test('★ t181：拒绝文案不再指向不存在的面板入口（面板没有「完成」按钮）', () => {
    // ★ 这组短语每一个都把模型领到一条**不存在的路**上：
    //   0.5.0 面板的 28 个按钮里**批准类 0 个**（t128 实测），接口里也没有「完成」这个操作。
    const DEAD_PHRASES = Object.freeze([
        '让用户在面板上点完成',
        '在面板上点完成',
        '面板上点「完成」',
        '面板点击',
    ]);
    for (const rel of TARGETS) {
        // ★ 只看**活代码**（注释里逐字引用旧文案留痕是允许的）。
        const code = codeWithoutComments(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
        for (const phrase of DEAD_PHRASES) {
            assert.equal(code.includes(phrase), false,
                `★ ${rel} 的活代码里还写着「${phrase}」—— 那条入口**不存在**（面板没有这个按钮 / 那条通道已删）`);
        }
    }
    // ★ 改成的那条**真实可行路径**必须在（对话里拿到肯定答复 → 直接调收尾工具）。
    const rules = codeWithoutComments(fs.readFileSync(path.join(ROOT, 'src/rules.js'), 'utf8'));
    assert.ok(rules.includes('直接用 goal_lifecycle（action:"complete"）写清 reason'),
        '★ 必须给出真实可行的收尾路径（直接调 goal_lifecycle 的 complete，把用户原话写进 reason）');
});

test('★ t181 反证：这道守卫抓得住本次这个缺陷（把注册名退回收短名 ⇒ 必红）', () => {
    // ① 调用形状：照抄 R3 那条「照抄必被拒」的示例。
    const fakeCall = "            '   milestone({ action: \"add\", title: \"新增的里程碑标题\", reason: \"为什么新增\" })',";
    assert.ok(CALL_SHAPE.test(fakeCall), '★ 守卫必须能抓到「短名当调用」');
    CALL_SHAPE.lastIndex = 0;

    // ② 工具语境：把短名当工具介绍。
    const fakeProse = ' *   判据改挂 `ask` 工具的 description。';
    let caught = false;
    for (const m of fakeProse.matchAll(SHORT_NAME)) {
        const after = fakeProse.slice(m.index + m[0].length).replace(/^[`'"“”\s]{0,3}/u, '');
        if (TOOL_CONTEXT.test(after.slice(0, 30))) caught = true;
    }
    assert.equal(caught, true, '★ 守卫必须能抓到「短名当工具介绍」');

    // ③ 反向：注册名**不该**被误判（goal_lifecycle / goal_milestone / goal_note / goal_ask）。
    for (const live of LIVE_TOOL_NAMES) {
        const line = `  ${live}({ action: "declare", objective: "这次要交付什么" })`;
        assert.equal(CALL_SHAPE.test(line), false, `★ 注册名「${live}」不许被当成短名`);
        CALL_SHAPE.lastIndex = 0;
    }
});

test('★ t181：豁免清单逐条写明理由（每条都要有 why，且片段真在文件里）', () => {
    assert.ok(EXEMPTIONS.length > 0, '★ 豁免清单不许是空的（那说明口径写错了）');
    for (const one of EXEMPTIONS) {
        assert.ok(typeof one.why === 'string' && one.why.trim().length >= 6,
            `★ 豁免（${one.file} / ${one.contains}）必须写清理由`);
        const file = path.join(ROOT, one.file);
        const content = fs.readFileSync(file, 'utf8');
        assert.ok(content.includes(one.contains),
            `★ 豁免片段在 ${one.file} 里已经不存在了（代码改了 ⇒ 豁免要一起改）：${one.contains}`);
    }
    // 豁免不能是「一片放行」：同一个片段不许登记两次。
    const seen = new Set();
    for (const one of EXEMPTIONS) {
        const key = one.file + '::' + one.contains;
        assert.equal(seen.has(key), false, `★ 豁免重复登记：${key}`);
        seen.add(key);
    }
});
