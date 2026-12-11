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
