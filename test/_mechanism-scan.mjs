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
export function scanZeroReferenceExports({
    srcRoot,
    repoRoot,
    excludeFiles = [],
    // ★★★ t239：**生产代码引用面**（仓相对路径前缀）。
    //   只有这些文件里的出现才算「真机接了」；`test/` 与 `scripts/` 的引用**不算调用点**
    //   （今天的事故：导出只被测试引用 ⇒ 旧守卫当它有引用 ⇒ 真机没接抓不到）。
    productionPrefixes = ['src/'],
}) {
    const srcFiles = listSourceFiles(srcRoot, ['.js']);
    // ★ 调用点宇宙来自 git 跟踪清单（CI 干净检出能看到的，就是这一份）。
    const tracked = listGitTrackedFiles(repoRoot, ['.js', '.mjs']);
    const allFiles = tracked.files === null ? listSourceFiles(repoRoot, ['.js', '.mjs']) : tracked.files;
    const toRel = (file) => path.relative(repoRoot, file).replace(/\\/g, '/');
    const productionFiles = allFiles.filter((file) => productionPrefixes.some((prefix) => toRel(file).startsWith(prefix)));
    const universeNote = tracked.tracked
        ? `git 跟踪文件（git ls-files 共 ${tracked.total} 个，其中 .js/.mjs ${allFiles.length} 个；`
            + `生产代码引用面 ${productionFiles.length} 个 —— 前缀 ${productionPrefixes.join(' / ')}）`
        : `⚠ 拿不到 git（${tracked.reason}）⇒ 退回目录遍历（**不是** CI 同口径，本机绿不代表 CI 绿）`;
    const excluded = new Set(excludeFiles.map((one) => path.resolve(one)));
    const countInto = (target, source) => {
        for (const m of source.matchAll(/[A-Za-z_$][\w$]*/g)) {
            target.set(m[0], (target.get(m[0]) ?? 0) + 1);
        }
    };
    // ① 两份计数一次扫完：
    //   · counts          = 全仓（含 test / scripts）—— 用来判「完全没人用」；
    //   · productionCounts = 只看生产代码 —— 用来判「真机接了没」。
    const counts = new Map();
    const productionCounts = new Map();
    const productionSet = new Set(productionFiles.map((one) => path.resolve(one)));
    for (const file of allFiles) {
        if (excluded.has(path.resolve(file))) continue;
        const source = fs.readFileSync(file, 'utf8');
        countInto(counts, source);
        if (productionSet.has(path.resolve(file))) countInto(productionCounts, source);
    }
    // ② 导出清单。
    const exports = [];
    for (const file of srcFiles) {
        const source = fs.readFileSync(file, 'utf8');
        source.split('\n').forEach((line, i) => {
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
    // ③ 两类命中（互斥）：
    //   · hits        = 全仓零引用（死代码）；
    //   · testOnlyHits = 生产代码零引用、但测试 / 脚本在用 ⇒ 「只接在测试里」。
    const hits = exports.filter((one) => (counts.get(one.name) ?? 0) <= 1);
    const testOnlyHits = exports.filter((one) => (productionCounts.get(one.name) ?? 0) <= 1
        && (counts.get(one.name) ?? 0) > 1);
    return {
        scanned: srcFiles.length,
        exports: exports.length,
        hits,
        testOnlyHits,
        trackedUniverse: allFiles.length,
        productionUniverse: productionFiles.length,
        productionPrefixes,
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

/**
 * ★★★ t218（F2）：**审计 / 诊断文件的真实文件名集合** —— 判定**不再只认常量名**。
 *
 * ★ 为什么必须按文件名判：机制五原来只认「函数体里出现审计**常量名**」
 *   （{@link AUDIT_MARKER}）。审查用变异证明：把 `AUDIT_AUDIT_FILE_NAME` 换成**硬编码**
 *   `'guard-decisions.jsonl'` 再直接 `readFileSync` ⇒ 常量名没了 ⇒ **该红却绿**。
 *   ⇒ 现在两条路都算「碰到了审计文件」：① 出现常量名；② 出现**真实文件名**字面量。
 *
 * ★ 这份清单是**从源码里数出来的**（`grep -oE "'[a-z-]+\.(jsonl|log)'" src/*.js`），
 *   并且有漂移守卫：源码里新出现的 .jsonl / .log 文件名字面量**必须**登记进来
 *   （见 test/mechanism-guards.test.mjs 的「文件名清单不许落后于源码」用例）。
 */
export const AUDIT_FILE_NAMES = [
    'audit.jsonl',
    'guard-decisions.jsonl',
    'route-gate.jsonl',
    'injections.jsonl',
    'idle-audit.jsonl',
    'idle-window-diag.jsonl',
    'ackgate-samples.jsonl',
    'apply-error.log',
    'proj-probe.log',
    'goal-capture-debug.log',
    'goal-promise-capture.log',
];

/**
 * ★ 这些 `.jsonl` / `.log` **不是诊断流**，故意不进 {@link AUDIT_FILE_NAMES}：
 *   · `ledger.jsonl` —— **账本的数据库文件**（有自己的一套读法：加锁 / 分片 / 投影），
 *     走 `src/ledger.js` 的统一读写；把它当「异步追加的诊断流」判是错的（读到的就是全文）。
 */
export const NON_DIAGNOSTIC_FILE_NAMES = ['ledger.jsonl'];

/** 源码里出现的 `.jsonl` / `.log` 文件名字面量（漂移守卫用这个和 {@link AUDIT_FILE_NAMES} 比）。 */
export function auditFileNamesInSource({ srcRoot }) {
    const docs = readFiles(listSourceFiles(srcRoot, ['.js']));
    const found = new Set();
    for (const doc of docs) {
        for (const m of doc.source.matchAll(/['"`]([\w-]+\.(?:jsonl|log))['"`]/gu)) found.add(m[1]);
    }
    return [...found].sort();
}

/**
 * 只抹掉**注释**、保留字符串 —— 用来判「名字是不是真的写在代码里」。
 *
 * ★ 为什么不能直接用 {@link stripCommentsAndStrings}：那个把字符串也抹了，
 *   而我们要看的正是 `'guard-decisions.jsonl'` 这个**字符串字面量**。
 * ★ 为什么必须抹注释：`apply()` 的注释里就提到 `apply-error.log`（说明文字），
 *   不抹的话整个 apply 会被判成「碰到了审计文件」⇒ 只要它里面有一次 readFileSync 就误红。
 */
function stripCommentsOnly(source) {
    return source
        .replace(/\/\*[\s\S]*?\*\//gu, ' ')
        .replace(/(^|[^:])\/\/[^\n]*/gu, '$1');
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
    // ★★★ t218（F2）：**硬编码文件名的直读**也要抓 —— 但按**行窗口**判，不按函数区域判。
    //   ★ 为什么不按函数区域：`apply()` 是一个上万行的装配函数，它**写**审计（appendDiagnosticLine）
    //     也读别的文件；按区域判会把「写 + 别处的读」拼成一次误红（实测过）。
    //   ★ 行窗口 ±2 行：硬编码 `readFileSync('guard-decisions.jsonl')` 无论怎么写都在这几行之内。
    const DIRECT_READ = /\bfs\.(?:readFileSync|readFile|openSync|createReadStream)\s*\(|\b(?:readFileSync|readFile|openSync|createReadStream)\s*\(/;
    for (const doc of docs) {
        const codeLines = stripCommentsOnly(doc.source).split('\n');
        codeLines.forEach((line, i) => {
            const names = [...line.matchAll(/['"`]([\w-]+\.(?:jsonl|log))['"`]/gu)]
                .map((m) => m[1])
                .filter((one) => AUDIT_FILE_NAMES.includes(one));
            if (names.length === 0) return;
            const window = codeLines.slice(Math.max(0, i - 2), i + 3).join('\n');
            if (!DIRECT_READ.test(window)) return;
            // ★ 走了统一入口的不算。
            if (window.includes('readDiagnosticFileSync') || window.includes('pendingDiagnosticLinesOf')) return;
            // ★ 同一行/窗口里只是**追加**（appendDiagnosticLine / appendBoundedLine）的不算读。
            hits.push({ file: doc.rel, line: i + 1, fn: '(硬编码文件名直读)', names, reads: 1 });
        });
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

/**
 * ★★★ t218（F4）：**每个工具「真的会返回」的 status 集合** —— 矩阵兜底判据。
 *
 * ★ 为什么要有：矩阵只钉**已登记**的格子 ⇒ 给某个工具加一条**新返回路径**（新 status），
 *   矩阵照样全绿（审查用变异 M7 证明了）。且 `goal_note.status` 没有枚举 ⇒
 *   新状态值既不撞 schema 也不撞矩阵 ⇒ **没有任何机械判据会发现它**。
 *   ⇒ 这条判据把「源码里能返回的 status 集合」与「矩阵里钉住的 status 集合」对齐，
 *     前者出现任何未登记的值 ⇒ 红。
 *
 * ★ 怎么取「源码里能返回的」：
 *   ① 从 tools.js 里找每个工具的**分派块**（`name: '<工具>'` 到下一个工具定义），
 *      块里的 `return handleXxx(...)` / `return executeAsk(...)` 就是它的处理函数；
 *   ② 处理函数体里所有 `status: <字面量 | 常量>` 都要解析成**字符串值**
 *      （常量表来自同文件的 `const NAME = 'value'`）；
 *   ③ 用了共享的 `failure(...)` ⇒ 加上 `'error'`（那是分发层拒绝的唯一口径）。
 *
 * @param {{toolsFile: string}} options 参数。
 * @returns {Record<string, {handlers: string[], statuses: string[], unresolved: string[]}>}
 */
export function toolStatusSets({ toolsFile }) {
    const src = fs.readFileSync(toolsFile, 'utf8');
    // ① 常量表：`const NAME = 'value'`（要求全大写常量名 —— status 常量都长这样）。
    const constMap = new Map();
    for (const m of src.matchAll(/(?:export\s+)?const\s+([A-Z][A-Z0-9_]+)\s*=\s*'([^']*)'/gu)) constMap.set(m[1], m[2]);
    /** 取一个「函数 / 箭头常量」的块体（花括号配对，跳过字符串与注释）。 */
        // ★ 用**等长掩码**做花括号配对：字符串 / 注释里的花括号不参与配对，
        //   但偏移量与原文一致 ⇒ 用掩码找到边界、再去**原文**里切块（status 的字面量在字符串里，不能被抹掉）。
        let masked = '';
        {
            let i = 0;
            let quote = '';
            while (i < src.length) {
                const ch = src[i];
                if (quote !== '') {
                    if (ch === '\\') { masked += '  '; i += 2; continue; }
                    if (ch === quote) { quote = ''; masked += ' '; i += 1; continue; }
                    masked += ' ';
                    i += 1;
                    continue;
                }
                if (ch === '/' && src[i + 1] === '/') {
                    while (i < src.length && src[i] !== '\n') { masked += ' '; i += 1; }
                    continue;
                }
                if (ch === '/' && src[i + 1] === '*') {
                    const close = src.indexOf('*/', i);
                    const end = close < 0 ? src.length : close + 2;
                    masked += ' '.repeat(end - i);
                    i = end;
                    continue;
                }
                if (ch === '"' || ch === "'" || ch === '`') { quote = ch; masked += ' '; i += 1; continue; }
                masked += ch;
                i += 1;
            }
        }
        const bodyOf = (name) => {
            const re = new RegExp(String.raw`(?:function\s+${name}\s*\(|const\s+${name}\s*=\s*(?:async\s*)?\()`, 'u');
            const at = src.search(re);
            if (at < 0) return '';
            // ★ 从 **=> 之后**找块体起点：参数里的默认值可能有空对象（`args = {}`），
            //   直接 indexOf('{', at) 会切到那个空对象上（实测：异步处理函数全被判「取不到」）。
            const arrow = masked.indexOf('=>', at);
            const open = masked.indexOf('{', arrow >= 0 && arrow < at + 400 ? arrow : at);
            if (open < 0) return '';
            let depth = 0;
            for (let i = open; i < masked.length; i += 1) {
                if (masked[i] === '{') depth += 1;
                else if (masked[i] === '}') {
                    depth -= 1;
                    if (depth === 0) return src.slice(open + 1, i);
                }
            }
            return '';
        };
    const tools = ['goal_lifecycle', 'goal_milestone', 'goal_note', 'goal_ask'];
    const out = {};
    for (const tool of tools) {
        const at = src.indexOf(`name: '${tool}'`);
        if (at < 0) { out[tool] = { handlers: [], statuses: [], unresolved: [`工具 ${tool} 在源码里找不到`] }; continue; }
        const next = src.indexOf("\n            name: 'goal_", at + 10);
        const block = src.slice(at, next > 0 ? next : at + 9000);
        const handlers = [...new Set(
            [...block.matchAll(/return\s+(handle[A-Za-z]+|executeAsk)\(/gu)].map((m) => m[1]),
        )];
        const statuses = new Set();
        const unresolved = [];
        for (const handler of handlers) {
            const body = bodyOf(handler);
            if (body === '') { unresolved.push(`处理函数 ${handler} 的块体取不到`); continue; }
            for (const m of body.matchAll(/status:\s*(?:'([a-z_]+)'|([A-Z][A-Z0-9_]+))/gu)) {
                if (m[1] !== undefined) { statuses.add(m[1]); continue; }
                const resolved = constMap.get(m[2]);
                if (resolved === undefined) unresolved.push(`status 常量 ${m[2]} 解析不出值`);
                else statuses.add(resolved);
            }
        }
        if (/return failure\(/u.test(block)) statuses.add('error');
        out[tool] = { handlers, statuses: [...statuses].sort(), unresolved };
    }
    return out;
}
