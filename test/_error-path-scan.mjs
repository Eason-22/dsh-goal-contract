/**
 * 错误路径扫描器（t196 机制三 / 机制二共用的一份真相）。
 *
 * ★ 它回答两个问题（两个都是**运行时算出来的**，不许写死）：
 *   ① **扫了几个文件**（递归，含 src/upstream/ 这类子目录）；
 *   ② 每个 catch 块**表态了没有** —— 属不属于这两类之一：
 *      · **fail-closed**：把失败说出去（返回失败 / 说清「读不到 ≠ 没有」/ 标 degraded）；
 *      · **degrade**：就地标了 `// degrade: <理由>`（降级，且理由写在那儿）。
 *   两者都没有 ⇒ **静默吞** ⇒ 红。
 *
 * ★ 为什么单独抽成模块（不写在用例里）：
 *   「守卫自己必须能被改坏触发」（变异自证）需要在**别的目录**上重跑同一套判定 ——
 *   用例把源码复制到临时目录、施加变异、再调这份扫描器 ⇒ 守卫变红 ⇒ 证明它真的在扫。
 *
 * ★ 口径（**为什么这么判**，别改错）：
 *   · **fail-closed 的形态**是**客观**的：块体里出现「把失败说出去」的写法
 *     （`ok:false` / `error:` / `status:'error'` / `readable=false` / `readDegraded` /
 *     `envFailed` / `degraded:true` / `unreadable` / `failed:true` / `throw`）。
 *   · **degrade 的标记**必须**就地**写在 catch 块里（`// degrade: <理由>`），
 *     理由 ≥ 8 字（太短的等于没写）。
 *   · 注释行里的 `catch`（举例、说明文字）**不算** catch 块。
 */

import fs from 'node:fs';
import path from 'node:path';

/** 递归收集目录下的 .js 文件（**含子目录** —— src/upstream/ 这类必须进来）。 */
export function listJsFiles(rootDir) {
    const out = [];
    const walk = (dir) => {
        let entries = [];
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                walk(full);
                continue;
            }
            if (entry.isFile() && entry.name.endsWith('.js')) out.push(full);
        }
    };
    walk(rootDir);
    return out;
}

/** fail-closed 的**客观**形态（把失败说出去）。 */
const FAIL_CLOSED_SHAPE = /\bok:\s*false\b|\berror\s*:|\bstatus:\s*'error'|\breadable\s*=\s*false|\breadDegraded\b|\benvFailed\b|\bdegraded:\s*true|\bunreadable\b|\bfailed:\s*true|\bsuccess:\s*false|\bthrow\s/;

/**
 * ★★★ t218（F3）：**可见表态**（promise `.catch` 也认这一套）——
 *   把失败摆到**有人看得见**的地方：日志（含可选链 `logger?.warn?.(...)`）、
 *   控制台、或 UI 状态（`setErrors` / `setFailed` / `setCopyHint` …）。
 *   ★ 这与 {@link FAIL_CLOSED_SHAPE} 是**并列**的两档，不是放宽：
 *     什么表态都没有的 `.catch(() => null)` 仍然算静默吞（要逐条登记理由）。
 */
const VISIBLE_DISPOSITION = /logger\??\.(?:warn|error|debug|info)\??\.\(|console\.(?:warn|error|debug|info|log)\(|(?:^|[^.\w$])(?:warn|error)\s*\(|\bset[A-Z][\w$]*\s*\(/u;

/** degrade 标记（就地）：`// degrade: <理由>`。 */
const DEGRADE_MARK = /degrade:/;

/**
 * 取一个 catch 块的**块体文本**（从 `catch` 后面的 `{` 到配对的 `}`）。
 *
 * @param {string} src 整个文件文本。
 * @param {number} at `catch` 关键字的位置（索引）。
 * @returns {string} 块体文本（找不到配对的 `}` 时返回空串）。
 */
export function catchBodyAt(src, at) {
    const open = src.indexOf('{', at);
    if (open < 0) return '';
    let depth = 0;
    let inString = '';
    let inLineComment = false;
    let inBlockComment = false;
    for (let i = open; i < src.length; i++) {
        const ch = src[i];
        const next = src[i + 1];
        if (inLineComment) {
            if (ch === '\n') inLineComment = false;
            continue;
        }
        if (inBlockComment) {
            if (ch === '*' && next === '/') { inBlockComment = false; i++; }
            continue;
        }
        if (inString) {
            if (ch === '\\') { i++; continue; }
            if (ch === inString) inString = '';
            continue;
        }
        if (ch === '/' && next === '/') { inLineComment = true; i++; continue; }
        if (ch === '/' && next === '*') { inBlockComment = true; i++; continue; }
        if (ch === '"' || ch === "'" || ch === '`') { inString = ch; continue; }
        if (ch === '{') depth++;
        else if (ch === '}') {
            depth--;
            if (depth === 0) return src.slice(open + 1, i);
        }
    }
    return '';
}

/**
 * 扫一个目录下的所有 catch 块并逐个判定**表态了没有**。
 *
 * @param {string} rootDir 要扫的目录（递归）。
 * @returns {{files: string[], fileCount: number, catchCount: number, entries: Array<{file: string, line: number, stance: string, reason: string}>, violations: Array<{file: string, line: number, body: string}>}}
 */
export function scanErrorPaths(rootDir) {
    const files = listJsFiles(rootDir);
    const entries = [];
    const violations = [];
    let catchCount = 0;
    for (const file of files) {
        const src = fs.readFileSync(file, 'utf8');
        const lines = src.split('\n');
        let offset = 0;
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            const lineStart = offset;
            offset += line.length + 1;
            if (/^\s*(\/\/|\*|\/\*)/.test(line)) continue;
            // ★ **promise 的 `.catch(...)` 不是 catch 块**（那是函数调用）——
            //   `(?<![.\w$])` 把带点的写法排除掉（`.catch(` / `obj.catch(`）。
            const at = line.search(/(?<![.\w$])catch\s*[({]/u);
            if (at < 0) continue;
            catchCount++;
            const body = catchBodyAt(src, lineStart + at);
            const degrade = DEGRADE_MARK.exec(body);
            if (degrade !== null) {
                const reason = body.slice(degrade.index + 'degrade:'.length).split('\n')[0].trim();
                entries.push({
                    file,
                    line: i + 1,
                    stance: reason.length >= 8 ? 'degrade' : 'degrade-bad-reason',
                    reason,
                });
                if (reason.length < 8) {
                    violations.push({ file, line: i + 1, body: body.slice(0, 160) });
                }
                continue;
            }
            if (FAIL_CLOSED_SHAPE.test(body)) {
                entries.push({ file, line: i + 1, stance: 'fail-closed', reason: '' });
                continue;
            }
            entries.push({ file, line: i + 1, stance: 'silent', reason: '' });
            violations.push({ file, line: i + 1, body: body.slice(0, 160) });
        }
    }
    return {
        files,
        fileCount: files.length,
        catchCount,
        entries,
        violations,
    };
}

/**
 * ★★★ t218（F3）：**promise 的 `.catch(...)` 也要表态** —— 以前它整个在口径外。
 *
 * ★ 为什么这是洞：机制三只扫 `catch {}` 块，而 `.catch(() => ...)` 是**函数调用**，
 *   被 `(?<![.\w$])catch` 主动排除了。真实代码里这类有 32 处，其中确实有「吞掉」的
 *   （例：追加失败只 `.catch(() => {})`）—— 审查用变异证明了：把 block 改成 promise 链，
 *   守卫就不报了。
 *
 * ★ 口径（三档，**必须表态**）：
 *   · `degrade`  —— 处理体里就地写了 `// degrade: <理由 ≥8 字>`；
 *   · `fail-closed` —— 处理体里出现「把失败说出去」的写法（{@link FAIL_CLOSED_SHAPE}），
 *     或者交给**具名处理器**（`.catch(failed)`，处理逻辑在名字指的那个函数里）；
 *   · `whitelisted` —— 显式常量回退（`() => null` / `() => false` …）与其余已知情形，
 *     逐条登记在 {@link PROMISE_CATCH_WHITELIST} 并写清理由（键是 **file + 处理体文本**，
 *     不绑行号 —— 行号一动就失效，那种白名单等于没有）。
 *   三档都不是 ⇒ **静默吞** ⇒ 红。
 *
 * @param {string} rootDir 要扫的目录（递归）。
 * @returns {{fileCount: number, promiseCatchCount: number, entries: object[], violations: object[]}}
 */

/** 逐条登记：键 = `<相对路径>::<处理体文本>`（行号不入键，挪代码不会让白名单失效）。 */
export const PROMISE_CATCH_WHITELIST = [
    {
        file: 'client.js',
        catch: '() => null',
        why: '显式常量回退：拉取失败 ⇒ null（上层按「没有数据」渲染空态）；拿到的是**明确的值**，不是把异常吞在链里',
    },
    {
        file: 'idle-guard.js',
        catch: "() => 'error'",
        why: '竞速探测：失败 ⇒ 字面量 error（状态机的一档，随后按「不健康」处理）',
    },
    {
        file: 'index.js',
        catch: "() => 'error'",
        why: '竞速探测：失败 ⇒ 字面量 error（与 idle-guard 同一口径，结果直接进状态判定）',
    },
    {
        file: 'index.js',
        catch: '() => undefined',
        why: '模型信息探测是尽力而为：失败 ⇒ undefined，调用方按「没有强度信息」继续（不阻断切换）',
    },
    {
        file: 'state-route.js',
        catch: '() => false',
        why: '有界追加链的成败标记：失败 ⇒ false（「这次没写成」），链条本身继续往下排',
    },
];

/** 从 `.catch(` 起，取到配对的 `)`（括号配对，跳过字符串 / 注释）。 */
export function promiseCatchBodyAt(src, at) {
    const open = src.indexOf('(', at);
    if (open < 0) return '';
    let depth = 0;
    let inString = '';
    let inLineComment = false;
    let inBlockComment = false;
    for (let i = open; i < src.length; i++) {
        const ch = src[i];
        const next = src[i + 1];
        if (inLineComment) { if (ch === '\n') inLineComment = false; continue; }
        if (inBlockComment) { if (ch === '*' && next === '/') { inBlockComment = false; i++; } continue; }
        if (inString) {
            if (ch === '\\') { i++; continue; }
            if (ch === inString) inString = '';
            continue;
        }
        if (ch === '/' && next === '/') { inLineComment = true; i++; continue; }
        if (ch === '/' && next === '*') { inBlockComment = true; i++; continue; }
        if (ch === '"' || ch === "'" || ch === '`') { inString = ch; continue; }
        if (ch === '(') depth++;
        else if (ch === ')') {
            depth--;
            if (depth === 0) return src.slice(open + 1, i);
        }
    }
    return '';
}

/**
 * 扫一个目录下**所有** `.catch(...)` 并逐个判定表态了没有。
 *
 * @param {string} rootDir 要扫的目录（递归）。
 * @returns {{fileCount: number, promiseCatchCount: number, entries: object[], violations: object[]}}
 */
export function scanPromiseCatches(rootDir, whitelist = PROMISE_CATCH_WHITELIST) {
    const files = listJsFiles(rootDir);
    const entries = [];
    const violations = [];
    let promiseCatchCount = 0;
    const allow = new Map((Array.isArray(whitelist) ? whitelist : []).map((one) => [
        `${one.file}::${one.catch}`,
        one,
    ]));
    for (const file of files) {
        const src = fs.readFileSync(file, 'utf8');
        const rel = path.relative(rootDir, file).split(path.sep).join('/');
        const lines = src.split('\n');
        let offset = 0;
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            const lineStart = offset;
            offset += line.length + 1;
            if (/^\s*(\/\/|\*|\/\*)/.test(line)) continue;
            let idx = line.indexOf('.catch(');
            while (idx >= 0) {
                promiseCatchCount += 1;
                const body = promiseCatchBodyAt(src, lineStart + idx).trim();
                // ★ 行尾也要看：`.catch(() => {}); // degrade: 理由` 的标记在括号**外面**。
                const lineEndAt = src.indexOf("\n", lineStart + idx);
                const lineTail = lineEndAt < 0 ? src.slice(lineStart + idx) : src.slice(lineStart + idx, lineEndAt);
                const judged = body + "\n" + lineTail;
                const key = `${rel}::${body}`;
                const entry = { file: rel, line: i + 1, handler: body.slice(0, 120) };
                if (judged.includes('degrade:')) {
                    const reason = judged.slice(judged.indexOf('degrade:') + 8).split('\n')[0].trim();
                    entries.push({ ...entry, stance: reason.length >= 8 ? 'degrade' : 'degrade-bad-reason' });
                    if (reason.length < 8) violations.push({ ...entry, why: 'degrade 理由太短（<8 字）' });
                } else if (FAIL_CLOSED_SHAPE.test(judged) || VISIBLE_DISPOSITION.test(judged)) {
                    entries.push({ ...entry, stance: 'fail-closed' });
                } else if (/^[A-Za-z_$][\w$]*$/.test(body)) {
                    // ★ 具名处理器：处理逻辑在名字指的那个函数里（不是这里吞掉）。
                    entries.push({ ...entry, stance: 'named-handler' });
                } else if (allow.has(key)) {
                    entries.push({ ...entry, stance: 'whitelisted' });
                } else {
                    entries.push({ ...entry, stance: 'silent' });
                    violations.push({ ...entry, why: '既没 fail-closed、也没 degrade 标记、也没登记理由' });
                }
                idx = line.indexOf('.catch(', idx + 1);
            }
        }
    }
    return { fileCount: files.length, promiseCatchCount, entries, violations };
}

/* ══════════════════════════════════════════════════════════════════════════
 * ★★★ t222（同族第二处）：**handler 里的裸 `await ledger.*`**
 *
 * ★ 为什么要有这一档（这是机制漏掉的第三类入口）：
 *   t196 的「错误路径必须表态」扫的是 **catch 块**（有 catch 才谈得上表态）；
 *   t220 修 `complete` 时发现真正的洞在**根本没有 catch** 的地方 ——
 *   `const current = await ledger.read(goalId);` 裸调用，账本一抛错，异常**直飞宿主**，
 *   模型连一句回执都拿不到（真机读数：「收到回执＝无 / host store down」）。
 *   t220 修完 `complete`，**`goal_note` 又犯了同一件事**（`ledger.currentRevision` 裸调用）。
 *   同一个问题出现两次 ⇒ 不许再一个个补，扫描器必须能抓这一族。
 *
 * ★ 判据：**工具 handler**（`buildGoalToolDefinitions` 里的 `handleXxx`）里出现的
 *   `await ledger.<method>(...)`，必须落在**一个有 catch 的 try 块内**。
 *   不在 ⇒ 红（要么包 try/catch 给回执，要么逐条登记理由进白名单）。
 *
 * ★ 口径边界（写清楚，别让人以为漏扫）：
 *   · 只看 `handle*` 这些**工具 handler**（模型直接调的那一层）；
 *     `src/index.js` 的接线层不该抛（宿主兜底），不在这一档的射程内。
 *   · 只认 `await ledger.<name>(` 这种形状（本仓账本调用的唯一写法）。
 *     其它异步（`fetch` / `llm.stream`）不在这一档 —— 它们各有各的既有口径。
 * ══════════════════════════════════════════════════════════════════════════ */

/**
 * 白名单：**逐条写理由**（键 = 文件 + handler + 账本方法 + 出现序号）。
 *
 * ★ 为什么允许白名单：有些调用即使抛了也不会「模型拿不到回执」——
 *   例如它在一条**已经包了 try/catch 的调用链**里，或者它本身就在 `failure()` 之后
 *   （`ok:false` 已经定下来了）。这类逐条登记，**理由不到 8 字直接红**。
 * ★ 白名单是**封闭**的：登记了却扫不到 ⇒ 也红（防止「白名单变宽就没人管」）。
 */
/**
 * ★★★ t222：**裸 await 的存量基线**（冻结快照，**只减不增**）。
 *
 * ★ 为什么是基线而不是白名单：真实读数 41 处裸 await 都在**本单写区之外**（declare / amend /
 *   accept / milestoneXxx / complete 的成功路径），本单只修了 note 那一族（4 处）。
 *   把它们逐条写成「理由」等于给自己开 41 张空头许可；而**基线棘轮**是另一回事：
 *   · 扫描结果必须与这份名单**逐条相等** —— 新增任何一处裸 await ⇒ 红（这就是防复发）；
 *   · 名单里有、代码里没了（修好了）⇒ 也红，**强制把那一行删掉**（基线只能缩）；
 *   · 所以它不会变宽：谁想加一条，必须先让判据变红，再解释。
 *
 * ★ 每条 why 用同一个常量：这是**存量**事实（不是各自的正当理由）——
 *   真正的「为什么可以裸」一条都没有，剩下的都应该在某次重构里包进 try 并从这里删掉。
 */
const BASELINE_WHY = 't222 之前的存量（本单写区外；基线棘轮：只减不增，修一处删一行）';

export const BARE_AWAIT_BASELINE = [
{ file: 'src/tools.js', handler: 'handleDeclare', call: 'ledger.read', ordinal: 1, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleDeclare', call: 'ledger.currentRevision', ordinal: 3, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleDeclare', call: 'ledger.history', ordinal: 4, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleDeclare', call: 'ledger.append', ordinal: 5, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleAmend', call: 'ledger.read', ordinal: 2, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleAmend', call: 'ledger.currentRevision', ordinal: 6, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleAmend', call: 'ledger.history', ordinal: 7, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleAmend', call: 'ledger.append', ordinal: 8, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleAccept', call: 'ledger.read', ordinal: 1, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleAccept', call: 'ledger.currentRevision', ordinal: 2, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleAccept', call: 'ledger.append', ordinal: 3, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleAccept', call: 'ledger.currentRevision', ordinal: 4, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleAccept', call: 'ledger.append', ordinal: 5, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleAccept', call: 'ledger.history', ordinal: 6, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleAccept', call: 'ledger.currentRevision', ordinal: 7, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleAccept', call: 'ledger.append', ordinal: 8, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleAccept', call: 'ledger.history', ordinal: 15, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleAccept', call: 'ledger.history', ordinal: 20, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleAccept', call: 'ledger.currentRevision', ordinal: 21, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleAccept', call: 'ledger.append', ordinal: 22, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleAccept', call: 'ledger.currentRevision', ordinal: 23, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleAccept', call: 'ledger.append', ordinal: 24, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleAcceptByFrozenJudgment', call: 'ledger.history', ordinal: 1, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleAcceptByFrozenJudgment', call: 'ledger.currentRevision', ordinal: 2, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleAcceptByFrozenJudgment', call: 'ledger.append', ordinal: 3, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleComplete', call: 'ledger.currentRevision', ordinal: 3, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleComplete', call: 'ledger.currentRevision', ordinal: 6, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleComplete', call: 'ledger.history', ordinal: 7, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleComplete', call: 'ledger.currentRevision', ordinal: 10, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleComplete', call: 'ledger.history', ordinal: 11, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleComplete', call: 'ledger.append', ordinal: 12, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleComplete', call: 'ledger.currentRevision', ordinal: 13, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleComplete', call: 'ledger.history', ordinal: 16, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleMilestoneList', call: 'ledger.currentRevision', ordinal: 3, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleMilestoneAdd', call: 'ledger.read', ordinal: 1, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleMilestoneAdd', call: 'ledger.currentRevision', ordinal: 2, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleMilestoneAdd', call: 'ledger.history', ordinal: 3, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleMilestoneAdd', call: 'ledger.append', ordinal: 4, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleMilestoneWaive', call: 'ledger.read', ordinal: 1, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleMilestoneWaive', call: 'ledger.currentRevision', ordinal: 2, why: BASELINE_WHY },
    { file: 'src/tools.js', handler: 'handleMilestoneWaive', call: 'ledger.append', ordinal: 3, why: BASELINE_WHY },
];

/**
 * 把源码里**注释与字符串内容**抹成空格（保持长度与偏移不变）。
 *
 * @param {string} src 源码。
 * @returns {string} 等长文本（只有代码部分保留原字符）。
 */
function maskNonCode(src) {
    const out = src.split('');
    let inString = '';
    let inLine = false;
    let inBlock = false;
    for (let i = 0; i < src.length; i++) {
        const ch = src[i];
        const next = src[i + 1];
        if (inLine) {
            if (ch === '\n') inLine = false;
            else out[i] = ' ';
            continue;
        }
        if (inBlock) {
            if (ch === '*' && next === '/') { out[i] = ' '; out[i + 1] = ' '; inBlock = false; i++; continue; }
            if (ch !== '\n') out[i] = ' ';
            continue;
        }
        if (inString !== '') {
            if (ch === '\\') { out[i] = ' '; if (i + 1 < src.length) out[i + 1] = ' '; i++; continue; }
            if (ch === inString) { inString = ''; continue; }
            if (ch !== '\n') out[i] = ' ';
            continue;
        }
        if (ch === '/' && next === '/') { out[i] = ' '; out[i + 1] = ' '; inLine = true; i++; continue; }
        if (ch === '/' && next === '*') { out[i] = ' '; out[i + 1] = ' '; inBlock = true; i++; continue; }
        if (ch === '"' || ch === "'" || ch === '`') { inString = ch; continue; }
    }
    return out.join('');
}

/**
 * 取 `{` 到配对 `}` 的区间（在**已抹掉注释/字符串**的文本上数括号）。
 *
 * @param {string} masked 抹过的文本。
 * @param {number} openAt `{` 的位置。
 * @returns {number} 配对的 `}` 位置（找不到 ⇒ -1）。
 */
function matchingBrace(masked, openAt) {
    let depth = 0;
    for (let i = openAt; i < masked.length; i++) {
        if (masked[i] === '{') depth += 1;
        else if (masked[i] === '}') {
            depth -= 1;
            if (depth === 0) return i;
        }
    }
    return -1;
}

/**
 * 扫「工具 handler 里的裸 `await ledger.*`」。
 *
 * @param {string} rootDir 仓库根（会扫 `<rootDir>/src`）。
 * @param {object[]} [whitelist] 白名单（见 {@link BARE_AWAIT_WHITELIST}）。
 * @returns {{fileCount: number, handlerCount: number, awaitCount: number, guardedCount: number,
 *            whitelistedCount: number, entries: object[], violations: object[], staleWhitelist: object[]}}
 */
export function scanBareLedgerAwaits(rootDir, whitelist = BARE_AWAIT_BASELINE) {
    const files = listJsFiles(path.join(rootDir, 'src'));
    const entries = [];
    const violations = [];
    const usedWhitelist = new Set();
    let handlerCount = 0;
    let awaitCount = 0;
    let guardedCount = 0;
    for (const file of files) {
        const src = fs.readFileSync(file, 'utf8');
        if (!src.includes('await ledger.')) continue;
        const rel = path.relative(rootDir, file).split(path.sep).join('/');
        const masked = maskNonCode(src);
        // ① 找出所有 `const handleXxx = async (` 的函数体区间。
        const handlerRe = /const\s+(handle[A-Za-z0-9_$]*)\s*=\s*async\s*\(/g;
        let handlerHit = handlerRe.exec(masked);
        while (handlerHit !== null) {
            const name = handlerHit[1];
            // ★ 函数体起点必须从 **`=>` 之后**找 `{` ——
            //   直接 `indexOf('{')` 会撞上形参里的默认值 `args = {}`，
            //   于是 body 变成一对空花括号 ⇒ 那个 handler 的 await**全被漏扫**（实测踩过）。
            const arrowAt = masked.indexOf('=>', handlerHit.index);
            const bodyOpen = arrowAt < 0 ? -1 : masked.indexOf('{', arrowAt);
            const bodyClose = bodyOpen < 0 ? -1 : matchingBrace(masked, bodyOpen);
            if (bodyOpen >= 0 && bodyClose > bodyOpen) {
                handlerCount += 1;
                const body = masked.slice(bodyOpen, bodyClose + 1);
                // ② 这个 handler 里所有「有 catch 的 try」区间。
                const tryRanges = [];
                const tryRe = /\btry\s*\{/g;
                let tryHit = tryRe.exec(body);
                while (tryHit !== null) {
                    const openAt = bodyOpen + tryHit.index + tryHit[0].length - 1;
                    const closeAt = matchingBrace(masked, openAt);
                    if (closeAt > openAt) {
                        // 后面必须真的跟一个 catch，否则那是 try/finally（不接异常）。
                        const after = masked.slice(closeAt + 1, closeAt + 80);
                        if (/^\s*catch\s*[({]/.test(after)) tryRanges.push([openAt, closeAt]);
                    }
                    tryHit = tryRe.exec(body);
                }
                // ③ 这个 handler 里每个 `await ledger.<name>(`。
                const awaitRe = /await\s+ledger\s*\.\s*([A-Za-z0-9_$]+)\s*\(/g;
                let awaitHit = awaitRe.exec(body);
                let ordinal = 0;
                while (awaitHit !== null) {
                    ordinal += 1;
                    awaitCount += 1;
                    const at = bodyOpen + awaitHit.index;
                    const line = src.slice(0, at).split('\n').length;
                    const call = `ledger.${awaitHit[1]}`;
                    const entry = { file: rel, handler: name, call, ordinal, line };
                    const guarded = tryRanges.some(([openAt, closeAt]) => at > openAt && at < closeAt);
                    if (guarded) {
                        guardedCount += 1;
                        entries.push({ ...entry, stance: 'guarded' });
                    } else {
                        const key = `${rel}::${name}::${call}::${ordinal}`;
                        const allow = (Array.isArray(whitelist) ? whitelist : []).find((one) => (
                            `${one.file}::${one.handler}::${one.call}::${one.ordinal ?? 1}` === key
                        ));
                        if (allow !== undefined && String(allow.why ?? '').trim().length >= 8) {
                            usedWhitelist.add(key);
                            entries.push({ ...entry, stance: 'whitelisted' });
                        } else {
                            entries.push({ ...entry, stance: 'bare' });
                            violations.push({ ...entry, why: '裸 await 不在带 catch 的 try 里 ⇒ 账本一抛错，异常直飞宿主（模型拿不到回执）' });
                        }
                    }
                    awaitHit = awaitRe.exec(body);
                }
            }
            handlerHit = handlerRe.exec(masked);
        }
    }
    const staleWhitelist = (Array.isArray(whitelist) ? whitelist : [])
        .filter((one) => !usedWhitelist.has(`${one.file}::${one.handler}::${one.call}::${one.ordinal ?? 1}`))
        .map((one) => ({ ...one, why: '白名单条目已经扫不到了（调用被删或已包进 try）⇒ 请删掉这行登记' }));
    return {
        fileCount: files.length,
        handlerCount,
        awaitCount,
        guardedCount,
        whitelistedCount: usedWhitelist.size,
        entries,
        violations,
        staleWhitelist,
    };
}
