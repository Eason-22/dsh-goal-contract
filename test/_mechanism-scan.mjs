/**
 * ★★★ t198 机制五：**四条机制的共享扫描器**。
 *
 * ★ 为什么单独一个文件：四条机制都要「递归列文件 + 逐条判定 + 报告扫了几个」，
 *   放在一起就**只有一份扫描口径**（§16：同一个决定只留一条路）。
 *   用例（test/mechanism-guards.test.mjs）只负责「跑 + 断言 + 变异反证」。
 *
 * ★ 每条扫描器都**接受根目录参数** ⇒ 用例可以在**临时副本**上做变异
 *   （不碰真仓库文件，§ AGENTS「只读排查不动真文件」）。
 *
 * ★ 报告口径：每次扫描都返回 { scanned, hits } ——
 *   `scanned` = 真的扫了几个文件 / 几条候选（**不许写死**：目录一变就成假绿灯）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

/**
 * 递归列目录下的源文件（跳过 node_modules / .git / dist / data / **.work**）。
 *
 * ★ 注意：**这不是「调用点宇宙」的正确来源** —— 它看得见本机**未跟踪**的文件
 *   （`.work/` 里的历史备份等）。零引用扫描必须用 {@link listGitTrackedFiles}
 *   （只认 git 跟踪的文件 = CI 干净检出能看到的那些）。
 *   本函数留给「在临时副本上造变异」这类场景用。
 *
 * @param {string} root 根目录。
 * @param {string[]} [exts] 要收的后缀。
 * @returns {string[]} 文件绝对路径（排序）。
 */
export function listSourceFiles(root, exts = ['.js', '.mjs']) {
    const out = [];
    const walk = (dir) => {
        let entries = [];
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                // ★ `.work` 必须在这里（t207 blocker）：它是 gitignored 的临时目录，
                //   里面有历史备份。把它算进「调用点宇宙」⇒ 本机绿、CI 红（假绿灯）。
                if (/^(node_modules|\.git|dist|data|\.work)$/.test(entry.name)) continue;
                walk(full);
            } else if (exts.includes(path.extname(entry.name))) {
                out.push(full);
            }
        }
    };
    walk(root);
    return out.sort();
}

/**
 * 调用点宇宙里**不算**的路径前缀（仓库相对）。
 *
 * ★ 三类都不算「调用点」：
 *   ① **构建产物**（`dist/`）—— 它是 `src/` 编译出来的同一份代码，里面的标识符是**复制的**，
 *      不是调用。把它算进来 ⇒ 一个死导出被自己的编译产物「引用」⇒ 假绿灯（与 `.work` 同一类）。
 *   ② **依赖 / 第三方**（`node_modules/`、`vendor/`）—— 不是本仓写的。
 *   ③ **gitignored 的临时目录**（`.work/`、`data/`）—— 本机有、CI 没有；而且里面是历史备份。
 *      ★ `.work/` 里**有 15 个文件是被 git 跟踪的**（早年误提交的验证脚本）——
 *        但按 `.gitignore` 的口径它就不该参与判定 ⇒ 这里按**名字**排除，不看是否跟踪。
 */
const UNIVERSE_EXCLUDED_PREFIXES = Object.freeze(['dist/', 'node_modules/', 'vendor/', '.work/', 'data/']);

/**
 * ★★★ t207：**只认 git 跟踪的文件**（= CI 干净检出能看到的那些），并排除构建产物 / 依赖 / 临时目录。
 *
 * ★ 为什么零引用扫描**必须**用这个：
 *   用目录遍历会看见本机**未跟踪**的文件（`.work/` 里的历史备份是最典型的）——
 *   那些文件在干净检出（CI）里**根本不存在**。于是同一个导出：
 *     本机 = 「.work/t147/index.js 里提到过」⇒ 不算零引用 ⇒ 绿
 *     CI   = 「哪里都没有」⇒ 零引用 ⇒ 红
 *   **测试在自己机器上绿、在 CI 上红**，还把真死代码藏住了（t205 审查抓到的正是这个）。
 *   ⇒ 调用点宇宙统一取 `git ls-files`：本机与 CI **同一份清单**。
 *
 * ★ 拿不到 git（不是仓库 / 没有 git 命令）⇒ 返回 null，由调用方**如实报告**
 *   「这次不是 git 跟踪口径」（不静默退回目录遍历：那等于把假绿灯藏起来）。
 *
 * @param {string} repoRoot 仓库根目录（`git ls-files` 的工作目录）。
 * @param {string[]} [exts] 要收的后缀。
 * @param {string} [prefix] 只看这个子目录（仓库相对，如 'src'）。
 * @returns {{files: string[], tracked: true, total: number, excludedCount: number} | {files: null, tracked: false, reason: string}} 结果。
 */
export function listGitTrackedFiles(repoRoot, exts = ['.js', '.mjs'], prefix = '') {
    try {
        const raw = execFileSync('git', ['ls-files', '-z'], {
            cwd: repoRoot,
            encoding: 'utf8',
            maxBuffer: 32 * 1024 * 1024,
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        const all = raw.split('\0').filter((one) => one !== '');
        const want = prefix === '' ? '' : `${prefix.replace(/\\/g, '/').replace(/\/$/, '')}/`;
        const afterScope = all.filter((one) => (want === '' ? true : one.startsWith(want)));
        const kept = afterScope.filter((one) => !UNIVERSE_EXCLUDED_PREFIXES.some((p) => one.startsWith(p)));
        const files = kept
            .filter((one) => exts.includes(path.extname(one)))
            .map((one) => path.join(repoRoot, one))
            .sort();
        return {
            files,
            tracked: true,
            total: all.length,
            excludedCount: afterScope.length - kept.length,
        };
    } catch (error) {
        return { files: null, tracked: false, reason: String(error?.message ?? error) };
    }
}

/** 把一组文件读成 { file, lines } 列表。 */
export function readFiles(files) {
    return files.map((file) => ({
        file,
        rel: file.replace(/\\/g, '/'),
        source: fs.readFileSync(file, 'utf8'),
        lines: fs.readFileSync(file, 'utf8').split('\n'),
    }));
}

/**
 * 把一段源码里的**注释与字符串字面量**抹掉（只留代码标识符）。
 *
 * ★ 为什么：零引用要数的是**调用点**（代码里的标识符）——
 *   字符串里提到一个名字（例如守卫自己的白名单里写了它）**不是**调用点。
 *
 * @param {string} src 源码。
 * @returns {string} 只剩代码的文本（字符串位置留等长空格，行数不变）。
 */
export function stripCommentsAndStrings(src) {
    let out = '';
    let state = 'code';
    let prev = '';
    let i = 0;
    const n = src.length;
    while (i < n) {
        const ch = src[i];
        const next = src[i + 1];
        if (state === 'code') {
            if (ch === '/' && next === '/') { state = 'line'; out += '  '; i += 2; continue; }
            if (ch === '/' && next === '*') { state = 'block'; out += '  '; i += 2; continue; }
            // ★ 正则字面量：里面的引号**不是**字符串的开始（不这么判就会配错 ⇒ 后面全乱）。
            if (ch === '/' && (prev === '' || '(,=:[!&|?{};+-*%~^<>'.includes(prev))) {
                state = 'regex';
                out += ' ';
                i += 1;
                continue;
            }
            if (ch === "'" || ch === '"' || ch === '`') { state = ch; out += ' '; i += 1; continue; }
            out += ch;
            if (!/\s/u.test(ch)) prev = ch;
            i += 1;
            continue;
        }
        if (state === 'line') {
            if (ch === '\n') { state = 'code'; out += '\n'; } else out += ' ';
            i += 1;
            continue;
        }
        if (state === 'block') {
            if (ch === '*' && next === '/') { state = 'code'; out += '  '; i += 2; continue; }
            out += ch === '\n' ? '\n' : ' ';
            i += 1;
            continue;
        }
        if (state === 'regex') {
            if (ch === '\\') { out += '  '; i += 2; continue; }
            if (ch === '[') { state = 'regexClass'; out += ' '; i += 1; continue; }
            if (ch === '/') { state = 'code'; prev = '/'; out += ' '; i += 1; continue; }
            out += ch === '\n' ? '\n' : ' ';
            i += 1;
            continue;
        }
        if (state === 'regexClass') {
            if (ch === '\\') { out += '  '; i += 2; continue; }
            if (ch === ']') { state = 'regex'; out += ' '; i += 1; continue; }
            out += ch === '\n' ? '\n' : ' ';
            i += 1;
            continue;
        }
        // 字符串态：转义先吃掉，再认收尾引号（模板串整体当字符串 ⇒ 保守）。
        if (ch === '\\') { out += '  '; i += 2; continue; }
        if (ch === state) { state = 'code'; prev = ch; out += ' '; i += 1; continue; }
        out += ch === '\n' ? '\n' : ' ';
        i += 1;
    }
    return out;
}

/**
 * ① **零引用导出**：src 里导出了、但**全仓**（src + test + scripts）没有调用点。
 *
 * ★ 判据：这个名字在整个仓里**只出现在它自己的定义那一处**。
 *   （定义那一处不算调用点。）
 *
 * ★★★ t207（blocker）：**调用点宇宙只取 git 跟踪的文件**（`git ls-files`）。
 *   以前用目录遍历 ⇒ 会把本机**未跟踪**的 `.work/` 历史备份当成调用点 ⇒
 *   本机绿、CI 红（假绿灯），还把真死代码藏住了。
 *
 * @param {{srcRoot: string, repoRoot: string, excludeFiles?: string[]}} roots 根目录（excludeFiles = 不算调用点的文件）。
 * @returns {{scanned: number, exports: number, hits: object[], trackedUniverse: number, gitTracked: boolean, universeNote: string}} 扫描读数。
 */
export function scanZeroReferenceExports({ srcRoot, repoRoot, excludeFiles = [] }) {
    const srcFiles = listSourceFiles(srcRoot, ['.js']);
    // ★ 调用点宇宙来自 git 跟踪清单（CI 干净检出能看到的，就是这一份）。
    const tracked = listGitTrackedFiles(repoRoot, ['.js', '.mjs']);
    const allFiles = tracked.files === null ? listSourceFiles(repoRoot, ['.js', '.mjs']) : tracked.files;
    const universeNote = tracked.tracked
        ? `git 跟踪文件（git ls-files 共 ${tracked.total} 个，其中 .js/.mjs ${allFiles.length} 个）`
        : `⚠ 拿不到 git（${tracked.reason}）⇒ 退回目录遍历（**不是** CI 同口径，本机绿不代表 CI 绿）`;
    // ① 先把「全仓每个标识符出现几次」数出来（一次扫完，不做 O(导出数 × 文件数) 的平方)。
    // ★ excludeFiles：把**登记了那些名字的文件**排除掉 ——
    //   守卫自己的白名单里写了那些名字 ⇒ 那是**登记**，不是**调用点**。
    const excluded = new Set(excludeFiles.map((one) => path.resolve(one)));
    const counts = new Map();
    for (const file of allFiles) {
        if (excluded.has(path.resolve(file))) continue;
        const src = fs.readFileSync(file, 'utf8');
        for (const m of src.matchAll(/[A-Za-z_$][\w$]*/g)) {
            counts.set(m[0], (counts.get(m[0]) ?? 0) + 1);
        }
    }
    // ② 导出清单。
    const exports = [];
    for (const file of srcFiles) {
        const src = fs.readFileSync(file, 'utf8');
        src.split('\n').forEach((line, i) => {
            let m = line.match(/^export\s+(?:async\s+)?(?:function|class|const|let|var)\s+([A-Za-z_$][\w$]*)/);
            if (m) { exports.push({ file: file.replace(/\\/g, '/'), line: i + 1, name: m[1] }); return; }
            m = line.match(/^export\s*\{([^}]*)\}/);
            if (m) {
                for (const part of m[1].split(',')) {
                    const name = part.trim().split(/\s+as\s+/).pop().trim();
                    if (name) exports.push({ file: file.replace(/\\/g, '/'), line: i + 1, name });
                }
            }
        });
    }
    const hits = exports.filter((one) => (counts.get(one.name) ?? 0) <= 1);
    return {
        scanned: srcFiles.length,
        exports: exports.length,
        hits,
        trackedUniverse: allFiles.length,
        gitTracked: tracked.tracked,
        universeNote,
    };
}

/**
 * ② **幽灵分支**：某个 Map / Set / 数组缓存**没有任何写入点**，却存在读分支。
 *
 * ★ 「撤销通道只删一半」那类缺陷的形状：读分支还在，写入口被删了 ⇒ 永远读不到。
 * ★ 判定：
 *   - 写点 = `NAME.set(` / `.add(` / `.push(`；
 *   - 读点 = `NAME.get(` / `.has(` / `.some(` / `.find(` / `.filter(` / `.map(` /
 *     `.forEach(` / `.values(` / `.keys(` / `.entries(` / `.includes(` / `.indexOf(`；
 *   - **间接使用**（被当参数传走，例如 `cache = goalProjectionLiveBySession` 这种默认参数）
 *     ⇒ 不算幽灵（写可能发生在别处）⇒ 只在「连间接使用都没有」时报。
 *
 * @param {{srcRoot: string}} roots 根目录。
 * @returns {{scanned: number, caches: number, hits: object[]}} 扫描读数。
 */
export function scanGhostBranchCaches({ srcRoot }) {
    const srcFiles = listSourceFiles(srcRoot, ['.js']);
    const docs = readFiles(srcFiles);
    const caches = [];
    for (const doc of docs) {
        doc.lines.forEach((line, i) => {
            const m = line.match(/^(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:new (?:Map|Set)\(\)|\[\])/);
            if (m) caches.push({ file: doc.rel, line: i + 1, name: m[1] });
        });
    }
    const hits = [];
    for (const cache of caches) {
        const name = cache.name;
        const writeRe = new RegExp(`\\b${name}\\.(?:set|add|push)\\b`);
        const readRe = new RegExp(`\\b${name}\\.(?:get|has|some|find|filter|map|forEach|values|keys|entries|includes|indexOf)\\b`);
        const anyRe = new RegExp(`\\b${name}\\b`);
        let writes = 0;
        let reads = 0;
        let indirect = 0;
        for (const doc of docs) {
            doc.lines.forEach((line, i) => {
                if (doc.rel === cache.file && i + 1 === cache.line) return;    // 定义行本身
                if (writeRe.test(line)) { writes += 1; return; }
                if (readRe.test(line)) { reads += 1; return; }
                if (anyRe.test(line)) indirect += 1;
            });
        }
        if (reads > 0 && writes === 0 && indirect === 0) {
            hits.push({ ...cache, reads });
        }
    }
    return { scanned: srcFiles.length, caches: caches.length, hits };
}

/** 审计 / 诊断类文件的**名字标记**（常量名 / 路径函数名）。 */
const AUDIT_MARKER = /(LOG_NAME|AUDIT_FILE_NAME|AUDIT_LOG_NAME|JSONL_NAME|_DIAG_|LogPath|AuditPath|auditFilePath|DiagPath)/;

/**
 * ③ **异步写读一致性**：读诊断 / 审计文件**必须走统一入口**（`readDiagnosticFileSync`）。
 *
 * ★ 形状：某个函数**碰到了审计文件**（路径来自审计常量 / 审计路径函数），
 *   却**自己**直接读盘（readFileSync / readFile / openSync / createReadStream），
 *   而没有走 {@link readDiagnosticFileSync} ⇒ 报出。
 *   （追加是异步的 ⇒ 直接读会「刚写完就读不到」⇒ 诊断信息当场失真。）
 *
 * @param {{srcRoot: string}} roots 根目录。
 * @returns {{scanned: number, hits: object[]}} 扫描读数。
 */
export function scanDirectAuditReads({ srcRoot }) {
    const srcFiles = listSourceFiles(srcRoot, ['.js']);
    const docs = readFiles(srcFiles);
    const hits = [];
    for (const doc of docs) {
        // ★ 花括号配对要在**抹掉注释与字符串**之后数（否则字符串里的 '{' 会让配对跑偏 ⇒
        //   报出来的归属函数会错位）。
        const codeLines = stripCommentsAndStrings(doc.source).split('\n');
        const regions = [];
        for (let i = 0; i < codeLines.length; i += 1) {
            const m = codeLines[i].match(/^(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/);
            if (!m) continue;
            let depth = 0;
            let started = false;
            let end = i;
            for (let j = i; j < codeLines.length; j += 1) {
                for (const ch of codeLines[j]) {
                    if (ch === '{') { depth += 1; started = true; }
                    else if (ch === '}') depth -= 1;
                }
                if (started && depth <= 0) { end = j; break; }
                end = j;
            }
            regions.push({ name: m[1], start: i, end });
        }
        for (const region of regions) {
            // ★ 判定用**原文**（字符串里的文件名也算数）；配对用抹掉字符串之后的代码。
            const body = doc.lines.slice(region.start, region.end + 1).join('\n');
            if (!AUDIT_MARKER.test(body)) continue;
            const direct = body.match(/\bfs\.(?:readFileSync|readFile|openSync|createReadStream)\s*\(|\b(?:readFileSync|readFile|openSync|createReadStream)\s*\(/g);
            if (!direct) continue;
            // ★ 走了**统一入口**的（readDiagnosticFileSync / pendingDiagnosticLinesOf）不算。
            if (body.includes('readDiagnosticFileSync') || body.includes('pendingDiagnosticLinesOf')) continue;
            hits.push({ file: doc.rel, line: region.start + 1, fn: region.name, reads: direct.length });
        }
    }
    return { scanned: srcFiles.length, hits };
}

/** 恒过的外部命令（用例里不该直接依赖它们 —— 换台机器/换个壳就不一样）。 */
const EXTERNAL_COMMANDS = ['true', 'false', 'echo', 'cat', 'ls', 'pwd', 'whoami', 'sleep', 'touch', 'mkdir', 'rm', 'cp', 'mv', 'date', 'env', 'printenv'];

/**
 * ④ **测试质量**：自指断言 / 恒过桩 / 依赖外部命令。
 *
 * @param {{testRoot: string}} roots 根目录。
 * @returns {{scanned: number, hits: object[]}} 扫描读数。
 */
export function scanTestQuality({ testRoot }) {
    const testFiles = listSourceFiles(testRoot, ['.mjs', '.js']);
    const docs = readFiles(testFiles);
    const hits = [];
    for (const doc of docs) {
        doc.lines.forEach((line, i) => {
            const trimmed = line.trim();
            // ★ 注释行不是代码（说明文字里写「assert.ok(true)」不算违规）。
            if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return;
            // ① 自指断言：`assert.equal(X, X)` / `assert.deepEqual(X, X)` —— 两侧同一表达式。
            const selfEq = trimmed.match(/assert\.(?:equal|strictEqual|deepEqual|deepStrictEqual)\(\s*(.+?)\s*,\s*(.+?)\s*\)[;,)]?\s*$/);
            if (selfEq) {
                const a = selfEq[1].replace(/\s+/g, ' ').trim();
                const b = selfEq[2].replace(/\s+/g, ' ').trim();
                if (a !== '' && a === b) {
                    hits.push({ file: doc.rel, line: i + 1, kind: '自指断言', why: `两侧是同一个表达式：${a}` });
                }
            }
            // ② 恒过桩：`assert.ok(true)` / `assert.equal(true, true)` —— 永远为真。
            if (/assert\.ok\(\s*true\s*\)/.test(trimmed) || /assert\.(?:equal|strictEqual)\(\s*true\s*,\s*true\s*\)/.test(trimmed)) {
                hits.push({ file: doc.rel, line: i + 1, kind: '恒过断言', why: '这个断言永远为真（抓不到任何东西）' });
            }
            // ③ 依赖外部命令：**真被执行**的那几种写法 ——
            //   execSync / execFileSync / spawnSync（用例自己跑）、
            //   runEvidence / evidence（宿主会去跑这条命令 ⇒ 用例的结果依赖它存在）。
            //   ★ 单纯把 'ls' 当**夹具字符串**传进去（command: 'ls'）不算 —— 没人执行它。
            const cmd = trimmed.match(/(?:execSync|execFileSync|spawnSync|runEvidence\s*:|evidence\s*:)\s*['"`]([a-z]+)['"`]/);
            if (cmd && EXTERNAL_COMMANDS.includes(cmd[1])) {
                hits.push({ file: doc.rel, line: i + 1, kind: '依赖外部命令', why: `用例直接依赖外部命令「${cmd[1]}」` });
            }
        });
        // ② 恒过桩（另一半）：整个用例**一条断言都没有** ⇒ 它不可能红。
        const testBlocks = [...doc.source.matchAll(/^test\((['"`])(.*?)\1\s*,\s*(?:async\s*)?\([^)]*\)\s*=>\s*\{/gm)];
        for (const block of testBlocks) {
            const startLine = doc.source.slice(0, block.index).split('\n').length;
            const body = doc.source.slice(block.index, block.index + 4000);
            const endLine = startLine + body.split('\n').length;
            const slice = doc.lines.slice(startLine - 1, endLine).join('\n');
            if (!/\bassert\./.test(slice)) {
                hits.push({ file: doc.rel, line: startLine, kind: '无断言用例', why: `用例「${block[2]}」里一条 assert 都没有 ⇒ 它永远绿` });
            }
        }
    }
    return { scanned: testFiles.length, hits };
}
