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
                const key = `${rel}::${body}`;
                const entry = { file: rel, line: i + 1, handler: body.slice(0, 120) };
                if (body.includes('degrade:')) {
                    const reason = body.slice(body.indexOf('degrade:') + 8).split('\n')[0].trim();
                    entries.push({ ...entry, stance: reason.length >= 8 ? 'degrade' : 'degrade-bad-reason' });
                    if (reason.length < 8) violations.push({ ...entry, why: 'degrade 理由太短（<8 字）' });
                } else if (FAIL_CLOSED_SHAPE.test(body) || VISIBLE_DISPOSITION.test(body)) {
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
