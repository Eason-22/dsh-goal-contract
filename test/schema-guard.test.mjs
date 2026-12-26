/**
 * ★★ 工具输出 schema 守卫（两道闸）。
 *
 * 为什么要有这个文件：DSH 工具的输出 schema 在**严格模式**（`additionalProperties: false`）下，
 * 产出侧只要塞了一个 schema 没声明的键，宿主就判 invalid output，**整个工具每次调用都报废**
 * —— `src/tools.js:2578-2588` 记着真机事故：产出侧一直在塞 `check` / `settleable` /
 * `isTempDoc` / `gone`，schema 里一个都没声明，于是 `goal_debts` 每次调用都被判 invalid output；
 * 另一次把 `kind:'anomaly'` 塞进 `enum: DEBT_KINDS` 的 debts 里 ⇒ 70 个会话、265 条越界记录。
 * 那个约束以前**只靠注释维持**，没有机械守卫 —— 这个文件就是那道机械守卫。
 *
 * ★ 两层检查（分层的理由：有些判据不需要产出侧就能机械判定，有些必须有真产出侧对象）：
 *
 *   第一层（机械可判，**不需要**产出侧）：schema 自身合不合法 ——
 *     ① `required` 的每个键都在同级 `properties` 里声明了（否则宿主直接拒）；
 *     ② 每个节点只用宿主支持的关键字（type / oneOf / properties / required /
 *        additionalProperties / items / enum / const，外加注解）——
 *        没有 `type` 数组，没有 anyOf / allOf / $ref / patternProperties；
 *     ③ `additionalProperties` 只出现 true / false（不是对象）；
 *     ④ `oneOf` 的每个分支自身合法。
 *
 *   第二层（产出侧 ↔ schema 键集合**双向**比对）：把工具真的跑一遍，拿返回值，
 *     跟 schema 声明的键集合来回比 ——
 *     ① 产出侧 → schema：产出侧多出来的键，在**严格**节点里是硬违规（宿主判 invalid output，
 *        整只工具报废）；宽松节点（`additionalProperties: true`）只记成「观察」，不算违规
 *        （宽松是本仓**有意**的设计：一条入口 several 条路，返回键各不相同）；
 *     ② schema → 产出侧：`required` 的键产出侧必须有（缺了宿主同样判 invalid output）；
 *     ③ 顺带核类型：声明的 `type` 与产出侧实际类型对不上，宿主也会拒。
 *
 * ★ 覆盖边界（**不假装全覆盖**，逐条列在下面「覆盖清单」里）：
 *   · 每个工具的 `output.schema` 与 `parameters` 都做第一层检查；
 *   · 产出侧只覆盖本文件显式列出的那几条路线（每个工具至少一条**成功**路线）；
 *   · 拿不到真实产出对象的地方**只做第一层**：输入契约（产出侧是模型，不是本仓代码）、
 *     以及没有对应 handler 的历史常量 —— 这些都会在覆盖清单里点名。
 *
 * ★ 产出侧对象从哪拿：先把 `src/` 整份复制到临时目录，在副本的 `tools.js` 末尾追加一行
 *   `export const __schemaGuardInternals = {...}`，再 import 副本。
 *   为什么绕这一圈：`DEBT_ITEM_PROPERTIES` / `ANOMALY_ITEM_PROPERTIES` /
 *   `ACCEPTANCE_SCHEMA` 这几份**严格 schema 是模块私有的**（没 export），外部 import 不到 ——
 *   拿不到它们就等于没覆盖事故现场的那几份声明。
 *   副本与源码逐字节一致（只多末尾那行 export），本文件里有断言钉住这一点。
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
// ★★ F1：v5 accept 路线的产出侧要过**同一份** schema 断言（全仓唯一一份）。
import { assertMatchesSchema } from './_schema-assert.mjs';
// ★ 真实内存账本（v5 accept 路线要**声明 → 勾完成**，得有个能写的账本）。
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/schema-guard.test.mjs' });

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(HERE, '..');
const SRC_DIR = path.join(PLUGIN_ROOT, 'src');
const TOOLS_JS = path.join(SRC_DIR, 'tools.js');
const SOURCE_TEXT = fs.readFileSync(TOOLS_JS, 'utf8');

/** 模块私有的 schema 常量（副本里额外 export 出来，只为这个守卫能拿到它们）。 */
const INTERNAL_NAMES = [
    'DEBT_ITEM_PROPERTIES',
    'ANOMALY_ITEM_PROPERTIES',
    'ACCEPTANCE_SCHEMA',
    'DEBT_ITEM_REQUIRED',
    'ANOMALY_ITEM_REQUIRED',
    // ★★★ t155（F4）：老「欠账 / 排队结算」两个已下线工具的输出契约常量也删了 ——
    //   全仓零引用。名单里留着死名字 = 让它永远不被删；守卫会 import 名单里每个名字，缺一个就炸。
    'GOAL_TOOL_OUTPUT',
    'GOAL_QUERY_OUTPUT',
    'GOAL_COMPLETE_OUTPUT',
    'GOAL_LIFECYCLE_OUTPUT',
    'GOAL_ITEM_OUTPUT',
    'GOAL_CONTRACT_OUTPUT',
    // ★★★ v5（0.5.0）/ P3-1：GOAL_TODO_OUTPUT / GOAL_CLAIM_OUTPUT 随 8 个老工具定义一起删掉了
    //   （老 goal_todo / goal_claim 的输出契约）⇒ 不再列进来（列了副本 import 会直接炸）。
];
const EXPORT_BLOCK = `\nexport const __schemaGuardInternals = { ${INTERNAL_NAMES.join(', ')} };\n`;

// ═══════════════════════════════════════════════════════════════════════════
// 0. 载入：临时副本（只为拿模块私有常量） + 工具定义
// ═══════════════════════════════════════════════════════════════════════════

const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-schema-guard-'));
fs.cpSync(SRC_DIR, path.join(TMP_ROOT, 'src'), { recursive: true });
const COPY_PATH = path.join(TMP_ROOT, 'src', 'tools.js');
fs.writeFileSync(COPY_PATH, SOURCE_TEXT + EXPORT_BLOCK);

const guardModule = await import(pathToFileURL(COPY_PATH).href);
const internals = guardModule.__schemaGuardInternals;
const { buildGoalToolDefinitions } = guardModule;

after(() => {
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
});

// ═══════════════════════════════════════════════════════════════════════════
// 1. 宿主支持的关键字（src/tools.js 头部注释记的那份清单）
// ═══════════════════════════════════════════════════════════════════════════

/** 宿主 schema 校验器认的**结构**关键字。 */
const HOST_KEYWORDS = new Set([
    'type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const',
]);
/** 宿主允许的**注解**关键字（不影响校验）。 */
const HOST_ANNOTATIONS = new Set([
    'description', 'title', 'default', 'examples', '$comment', 'deprecated', 'readOnly', 'writeOnly',
]);

// ═══════════════════════════════════════════════════════════════════════════
// 2. 第一层：schema 自身的机械合法性
// ═══════════════════════════════════════════════════════════════════════════

/**
 * 查一个 schema 节点（`{ type, properties, required, ... }` 那种）合不合法。
 *
 * @param {any} node schema 节点。
 * @param {string} at 路径（给人看的定位串）。
 * @param {Array<{rule: string, at: string, detail: string}>} out 违规收集器（原地追加）。
 * @returns {void}
 */
function checkSchemaNode(node, at, out) {
    if (node === null || typeof node !== 'object' || Array.isArray(node)) {
        out.push({ rule: 'node-not-object', at, detail: `schema 节点不是对象：${JSON.stringify(node)}` });
        return;
    }
    for (const key of Object.keys(node)) {
        if (!HOST_KEYWORDS.has(key) && !HOST_ANNOTATIONS.has(key)) {
            out.push({
                rule: 'unsupported-keyword',
                at: `${at}.${key}`,
                detail: `宿主不认的关键字 '${key}'（只支持 ${[...HOST_KEYWORDS].join(' / ')}，外加注解）`,
            });
        }
    }
    if ('type' in node && Array.isArray(node.type)) {
        out.push({
            rule: 'type-array',
            at: `${at}.type`,
            detail: `type 必须是单个字符串（宿主拒绝 type 数组）：${JSON.stringify(node.type)}`,
        });
    }
    if ('additionalProperties' in node && typeof node.additionalProperties !== 'boolean') {
        out.push({
            rule: 'additional-properties-not-boolean',
            at: `${at}.additionalProperties`,
            detail: `additionalProperties 只能是 true / false，不能是对象：${JSON.stringify(node.additionalProperties)}`,
        });
    }
    if ('properties' in node) {
        if (node.properties === null || typeof node.properties !== 'object' || Array.isArray(node.properties)) {
            out.push({ rule: 'properties-not-object', at: `${at}.properties`, detail: 'properties 必须是对象' });
        }
    }
    if ('items' in node) {
        if (Array.isArray(node.items)) {
            out.push({
                rule: 'items-tuple',
                at: `${at}.items`,
                detail: 'items 必须是单个 schema（宿主不认数组形式的 items）',
            });
        } else {
            checkSchemaNode(node.items, `${at}.items`, out);
        }
    }
    if ('oneOf' in node) {
        if (!Array.isArray(node.oneOf) || node.oneOf.length === 0) {
            out.push({ rule: 'oneOf-not-array', at: `${at}.oneOf`, detail: 'oneOf 必须是非空数组' });
        } else {
            node.oneOf.forEach((branch, index) => checkSchemaNode(branch, `${at}.oneOf[${index}]`, out));
        }
    }
    if ('required' in node) {
        if (!Array.isArray(node.required)) {
            out.push({ rule: 'required-not-array', at: `${at}.required`, detail: 'required 必须是数组' });
        } else {
            const props = (node.properties && typeof node.properties === 'object') ? node.properties : {};
            for (const name of node.required) {
                if (typeof name !== 'string') {
                    out.push({ rule: 'required-not-string', at: `${at}.required`, detail: `required 项不是字符串：${JSON.stringify(name)}` });
                } else if (!Object.prototype.hasOwnProperty.call(props, name)) {
                    out.push({
                        rule: 'required-not-declared',
                        at: `${at}.required`,
                        detail: `required 点名了 '${name}'，但同级 properties 里没声明它（宿主会拒）`,
                    });
                }
            }
        }
    }
    if (node.properties && typeof node.properties === 'object' && !Array.isArray(node.properties)) {
        for (const [name, sub] of Object.entries(node.properties)) {
            checkSchemaNode(sub, `${at}.properties.${name}`, out);
        }
    }
}

/**
 * 查一份 **properties 映射**（`{ 字段名: schema }` 那种，例如 `DEBT_ITEM_PROPERTIES`）。
 *
 * ★ 它不是 schema 节点：不能拿第一层的规则去查它本身，只能查它每个值（那才是 schema 节点）。
 *
 * @param {any} map properties 映射。
 * @param {string} at 路径。
 * @param {Array} out 违规收集器。
 * @param {string[]} required 这份映射配套的 required 清单（可空）。
 * @returns {void}
 */
function checkPropertiesMap(map, at, out, required = []) {
    if (map === null || typeof map !== 'object' || Array.isArray(map)) {
        out.push({ rule: 'properties-map-not-object', at, detail: 'properties 映射不是对象' });
        return;
    }
    for (const [name, sub] of Object.entries(map)) {
        checkSchemaNode(sub, `${at}.${name}`, out);
    }
    for (const name of required) {
        if (!Object.prototype.hasOwnProperty.call(map, name)) {
            out.push({
                rule: 'required-not-declared',
                at: `${at}.required`,
                detail: `required 点名了 '${name}'，但 properties 里没声明它（宿主会拒）`,
            });
        }
    }
}

// ═══════════════════════════════════════════════════════════════════════════
// 3. 第二层：产出侧 ↔ schema 键集合的双向比对
// ═══════════════════════════════════════════════════════════════════════════

/**
 * 产出侧的值与声明的 `type` 对不对得上。
 *
 * @param {string} type 声明的类型。
 * @param {any} value 产出侧的值。
 * @returns {boolean}
 */
function typeMatches(type, value) {
    if (type === 'object') return value !== null && typeof value === 'object' && !Array.isArray(value);
    if (type === 'array') return Array.isArray(value);
    if (type === 'string') return typeof value === 'string';
    if (type === 'boolean') return typeof value === 'boolean';
    if (type === 'integer') return Number.isInteger(value);
    if (type === 'number') return typeof value === 'number';
    if (type === 'null') return value === null;
    return true;
}

/**
 * 产出侧的值是什么类型（报错文案用）。
 *
 * @param {any} value 值。
 * @returns {string}
 */
function describeType(value) {
    if (value === null) return 'null';
    if (Array.isArray(value)) return 'array';
    return typeof value;
}

/**
 * 双向比对：产出侧的键集合 ↔ schema 声明的键集合。
 *
 * ★ 「硬违规」（severity=hard）的判据只有三条，全部对齐宿主真实行为：
 *   ① 严格节点（`additionalProperties: false`）里产出侧多出未声明的键 ⇒ 宿主判 invalid output；
 *   ② `required` 的键产出侧没有 ⇒ 宿主判 invalid output；
 *   ③ 声明的 `type` 与产出侧实际类型对不上 ⇒ 宿主判 invalid output。
 *   宽松节点里多出来的键、以及「声明了但这条路线没产出」都只记成 advisory（观察，不算违规）。
 *
 * @param {any} schema schema 节点。
 * @param {any} value 产出侧的值。
 * @param {string} at 路径。
 * @param {Array<{rule: string, at: string, severity: string, detail: string}>} out 结果收集器。
 * @param {{strictNodes: number, strictAligned: number}} stats 统计（走到几个严格节点、几个逐字对齐）。
 * @returns {void}
 */
function compareProduced(schema, value, at, out, stats = { strictNodes: 0, strictAligned: 0 }) {
    if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return;
    if (value === undefined) return;

    if (Array.isArray(schema.oneOf)) {
        const branch = schema.oneOf.find((one) => typeof one?.type === 'string' && typeMatches(one.type, value))
            ?? schema.oneOf.find((one) => !one?.type);
        if (!branch) {
            out.push({
                rule: 'oneOf-no-matching-branch',
                at,
                severity: 'hard',
                detail: `产出侧的值（${describeType(value)}）匹配不上任何一个 oneOf 分支`,
            });
            return;
        }
        compareProduced(branch, value, `${at}[oneOf]`, out, stats);
        return;
    }

    if (typeof schema.type === 'string' && !typeMatches(schema.type, value)) {
        out.push({
            rule: 'type-mismatch',
            at,
            severity: 'hard',
            detail: `声明 type=${schema.type}，产出侧实际是 ${describeType(value)}`,
        });
        return;
    }

    if (schema.type === 'object' && schema.properties && typeof schema.properties === 'object') {
        const declared = Object.keys(schema.properties);
        const declaredSet = new Set(declared);
        const strict = schema.additionalProperties === false;
        const produced = Object.keys(value);
        if (strict) {
            stats.strictNodes += 1;
            if (produced.every((key) => declaredSet.has(key))) stats.strictAligned += 1;
        }

        const extra = produced.filter((key) => !declaredSet.has(key));
        if (extra.length > 0) {
            out.push({
                rule: 'produced-not-declared',
                at: `${at}（${extra.join(', ')}）`,
                severity: strict ? 'hard' : 'advisory',
                detail: strict
                    ? `严格节点（additionalProperties: false）里产出侧多出未声明的键：${extra.join(', ')} —— 宿主会判 invalid output，整只工具报废`
                    : `产出侧多出未声明的键：${extra.join(', ')}（这一层是宽松 schema，宿主不会拒；但属于声明漂移，记成观察）`,
            });
        }

        const missingRequired = (schema.required ?? []).filter((name) => !Object.prototype.hasOwnProperty.call(value, name));
        for (const name of missingRequired) {
            out.push({
                rule: 'required-not-produced',
                at: `${at}.${name}`,
                severity: 'hard',
                detail: `required 的 '${name}' 产出侧没有 —— 宿主会判 invalid output`,
            });
        }

        const notProduced = declared.filter((name) => !Object.prototype.hasOwnProperty.call(value, name));
        if (notProduced.length > 0) {
            out.push({
                rule: 'declared-not-produced',
                at: `${at}（${notProduced.join(', ')}）`,
                severity: 'advisory',
                detail: `schema 声明了但这条路线没产出：${notProduced.join(', ')}（可选字段 / 别的路线才产出，不算违规）`,
            });
        }

        for (const [key, sub] of Object.entries(schema.properties)) {
            if (Object.prototype.hasOwnProperty.call(value, key) && value[key] !== undefined) {
                compareProduced(sub, value[key], `${at}.${key}`, out, stats);
            }
        }
        return;
    }

    if (schema.type === 'array' && schema.items) {
        if (!Array.isArray(value)) return;
        value.forEach((item, index) => compareProduced(schema.items, item, `${at}[${index}]`, out, stats));
    }
}

/**
 * 拿一份 **properties 映射** 去跟产出侧的对象比（`DEBT_ITEM_PROPERTIES` 那种）。
 *
 * @param {any} map properties 映射。
 * @param {any} value 产出侧的对象。
 * @param {string} at 路径。
 * @param {boolean} strict 使用这份映射的节点是不是严格模式。
 * @param {Array} out 结果收集器。
 * @param {{strictNodes: number, strictAligned: number}} stats 统计。
 * @returns {void}
 */
function compareAgainstPropertiesMap(map, value, at, strict, out, stats = { strictNodes: 0, strictAligned: 0 }) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    const declared = new Set(Object.keys(map));
    const extra = Object.keys(value).filter((key) => !declared.has(key));
    if (strict) {
        stats.strictNodes += 1;
        if (extra.length === 0) stats.strictAligned += 1;
    }
    if (extra.length > 0) {
        out.push({
            rule: 'produced-not-declared',
            at: `${at}（${extra.join(', ')}）`,
            severity: strict ? 'hard' : 'advisory',
            detail: strict
                ? `严格节点里产出侧多出未声明的键：${extra.join(', ')} —— 宿主会判 invalid output，整只工具报废`
                : `产出侧多出未声明的键：${extra.join(', ')}（宽松节点，只记成观察）`,
        });
    }
    const notProduced = Object.keys(map).filter((key) => !Object.prototype.hasOwnProperty.call(value, key));
    if (notProduced.length > 0) {
        out.push({
            rule: 'declared-not-produced',
            at: `${at}（${notProduced.join(', ')}）`,
            severity: 'advisory',
            detail: `声明了但产出侧没给：${notProduced.join(', ')}（记成观察）`,
        });
    }
    for (const [key, sub] of Object.entries(map)) {
        if (Object.prototype.hasOwnProperty.call(value, key) && value[key] !== undefined) {
            compareProduced(sub, value[key], `${at}.${key}`, out);
        }
    }
}

// ═══════════════════════════════════════════════════════════════════════════
// 4. 源码定位（违规项要能报到 文件:行号）
// ═══════════════════════════════════════════════════════════════════════════

/**
 * 在源码文本里找一段大括号块的行范围（跳过字符串与注释，免得被描述文案里的括号带偏）。
 *
 * @param {string} text 源码文本。
 * @param {number} startIndex 开括号下标。
 * @returns {{startLine: number, endLine: number}|null}
 */
function blockLineRange(text, startIndex) {
    let depth = 0;
    let quote = '';
    let line = text.slice(0, startIndex).split('\n').length;
    for (let i = startIndex; i < text.length; i += 1) {
        const ch = text[i];
        if (ch === '\n') line += 1;
        if (quote) {
            if (ch === '\\') { i += 1; continue; }
            if (ch === quote) quote = '';
            continue;
        }
        if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
        if (ch === '/' && text[i + 1] === '/') {
            while (i < text.length && text[i] !== '\n') i += 1;
            line += 1;
            continue;
        }
        if (ch === '/' && text[i + 1] === '*') {
            i += 2;
            while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) {
                if (text[i] === '\n') line += 1;
                i += 1;
            }
            i += 1;
            continue;
        }
        if (ch === '{') depth += 1;
        if (ch === '}') {
            depth -= 1;
            if (depth === 0) return { startLine: text.slice(0, startIndex).split('\n').length, endLine: line };
        }
    }
    return null;
}

/**
 * 某个模块私有常量在源码里的行范围（`const NAME = {` 那一大块）。
 *
 * @param {string} name 常量名。
 * @returns {{startLine: number, endLine: number}|null}
 */
function constLineRange(name) {
    const marker = `const ${name} =`;
    const index = SOURCE_TEXT.indexOf(marker);
    if (index < 0) return null;
    const brace = SOURCE_TEXT.indexOf('{', index);
    if (brace < 0) return null;
    return blockLineRange(SOURCE_TEXT, brace);
}

/**
 * 在某个常量的源码范围里找某个键的声明行。
 *
 * @param {string} name 常量名。
 * @param {string} key 键名。
 * @returns {number|null} 行号（1 起）。
 */
function keyLineInConst(name, key) {
    const range = constLineRange(name);
    if (!range) return null;
    const lines = SOURCE_TEXT.split('\n');
    const pattern = new RegExp(`^\\s*${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:`);
    for (let line = range.startLine; line <= range.endLine && line <= lines.length; line += 1) {
        if (pattern.test(lines[line - 1])) return line;
    }
    return range.startLine;
}

/**
 * 违规项的定位串：`src/tools.js:行号（常量名）· 路径`。
 *
 * @param {string} constName 拥有这份 schema 的常量名（拿不到就给空串）。
 * @param {string} key 违规涉及的那个键（拿不到就给空串）。
 * @param {string} at 路径。
 * @returns {string}
 */
function locate(constName, key, at) {
    if (!constName) return `src/tools.js（行号未定位）· ${at}`;
    const line = key ? keyLineInConst(constName, key) : constLineRange(constName)?.startLine;
    return `src/tools.js:${line ?? '?'}（${constName}）· ${at}`;
}

// ═══════════════════════════════════════════════════════════════════════════
// 5. 产出侧夹具（内存账本 + 每条路线的样例参数）
// ═══════════════════════════════════════════════════════════════════════════

const SESSION = 'session-schema-guard-0001';
const EXEC = { agent: { session: { id: SESSION } } };
const QUIET_LOGGER = { log() {}, info() {}, warn() {}, error() {}, debug() {} };

const CONTRACT = {
    objective: '目标文本',
    allow: ['a'],
    deny: [],
    acceptance: [{
        title: '验收条',
        milestones: [{ id: 'm1', title: '可观察的行为', done: false }],
        trigger: '用户原话',
    }],
    revision: 1,
};

/** 一条普通欠账（temp-file 类：产出侧会多带 `gone` / `isTempDoc` 这些键）。 */
function oneDebtRow() {
    return {
        id: 'tmp-probe0001',
        type: 'temp-file',
        content: '本会话写过的临时文件还在：C:\\tmp\\probe.mjs',
        evidence: 'C:\\tmp\\probe.mjs',
        status: 'open',
        at: Date.now() - 1000,
        sessionId: SESSION,
        source: 'auto',
        anchor: null,
        check: '',
    };
}

/** 一条异常提醒（kind 必须是 'anomaly' —— 它不在 DEBT_KINDS 里，走单独那份声明）。 */
function oneAnomalyRow() {
    return {
        id: 'anom-probe0001',
        type: 'anomaly',
        content: '工具可能坏了：goal_debts 连续失败',
        evidence: 'C:\\tmp\\probe.log',
        status: 'open',
        at: Date.now() - 2000,
        sessionId: SESSION,
        source: 'auto',
        anchor: null,
        check: '',
    };
}

/** 造一份干净的内存账本（含一条欠账 + 一条异常提醒，好让严格 schema 真的被走到）。 */
function guardLedger() {
    const rows = [oneDebtRow(), oneAnomalyRow()];
    return {
        read: async () => CONTRACT,
        history: async () => [],
        all: async () => [],
        append: async (entry) => entry,
        currentRevision: async () => 1,
        contract: async () => CONTRACT,
        debts: async () => rows,
        allDebts: async () => rows,
    };
}

const tools = buildGoalToolDefinitions({
    ledger: guardLedger(),
    logger: QUIET_LOGGER,
    reviewEvidence: async () => ({ verdict: 'pass' }),
    syncNativeGoal: async () => ({ status: 'skipped', reason: 'no-native-goal', phase: '' }),
    approvalLookup: () => null,
    onApprovalMissing: () => {},
    notifyContractChanged: () => {},
});

const toolByName = new Map(tools.map((tool) => [tool.name, tool]));

/**
 * ★★ F1：v5 accept 路线用的**真实工具集**（真内存账本 + 真实声明）。
 *
 * ★ 为什么单独一套工具：v5 的 accept 路线要「**先声明一份带 checks/judge 的契约**，
 *   再勾完成」—— 上面那个 guardLedger 是**只读夹具**（read 永远返回同一份 CONTRACT），
 *   装不下「声明 → 勾完成」这条链。
 */
const v5Ledger = createLedger(memoryLedgerPort());
const v5Tools = buildGoalToolDefinitions({
    ledger: v5Ledger,
    logger: QUIET_LOGGER,
    // ★ 命令里带 fail 的那条**会失败**，其余通过 —— 两种返回形状都能造出来。
    runEvidence: async (command) => (String(command ?? '').includes('fail')
        ? { exitCode: 1, output: 'FAILED', failureKind: 'failed' }
        : { exitCode: 0, output: 'pass 1', failureKind: 'ok' }),
    reviewEvidence: async () => ({ verdict: 'pass' }),
    syncNativeGoal: async () => ({ status: 'skipped', reason: 'no-native-goal', phase: '' }),
    approvalLookup: () => null,
    onApprovalMissing: () => {},
    notifyContractChanged: () => {},
});
const v5ToolByName = new Map(v5Tools.map((tool) => [tool.name, tool]));

/** v5 契约：三个里程碑（machine 能过 / machine 会失败 / human 要人拍板）。 */
const V5_ACCEPTANCE = [{
    title: '跑通测试',
    milestones: [
        {
            id: 'm1',
            title: '机器能判的那条',
            judge: 'machine',
            checks: [{ id: 'c1', kind: 'command', command: 'node --test test/ok.test.mjs' }],
        },
        {
            id: 'm2',
            title: '会失败的那条',
            judge: 'machine',
            checks: [{ id: 'c1', kind: 'command', command: 'node --test test/fail.test.mjs' }],
        },
        {
            id: 'm3',
            title: '要人拍板的那条',
            judge: 'human',
            checks: [{ id: 'c1', kind: 'command', command: 'node --test test/ok.test.mjs' }],
        },
    ],
}];

/** 声明 v5 契约（真调用；失败要说清是哪一步失败）。 */
async function declareV5() {
    const declared = await v5ToolByName.get('goal_lifecycle').execute({
        action: 'declare',
        objective: 'v5 目标',
        acceptance: V5_ACCEPTANCE,
    }, EXEC);
    assert.equal(declared.ok, true, `★ v5 契约声明必须成功（实际：${declared.message}）`);
    return declared;
}

/**
 * 产出侧要跑的**路线**（每条都得是成功路线：失败路线的返回形状本来就不同，比对没意义）。
 *
 * @type {Array<{label: string, tool: string, args: any}>}
 */
const ROUTES = [
    // ★★★ v5（0.5.0）/ P3-1：老工具的产出侧路线**全部删除**（goal_claim / goal_query / goal_todo /
    //   goal_contract / goal_lifecycle / goal_item / goal_ask / goal_note —— 那 8 个定义已从
    //   src/tools.js 里删掉，真机注册表只剩 goal / milestone / note / ask 四个工具 13 个动作）。
    { label: 'goal(action=status)', tool: 'goal_lifecycle', args: { action: 'status' } },
    {
        label: 'goal(action=declare)',
        tool: 'goal_lifecycle',
        args: {
            action: 'declare',
            objective: '目标文本',
            allow: ['a'],
            acceptance: [{ title: '验收条', milestones: [{ id: 'm1', title: '可观察的行为' }] }],
        },
    },
    // ★ v5 / P3-1：「记一次进展」归位到 **goal_note(action:'add')**（milestone 没有那个动作了）。
    { label: 'note(action=add)', tool: 'goal_note', args: { action: 'add', text: '干成了什么', cue: { keywords: ['干成'] } } },
    // ★ v5 / P3-1 / t18 L1：**ask 的成功路线**（ask 是 4 个注册工具之一，也是批准流程的关键入口
    //   —— 被拒时教模型「先 ask 拿用户回答」，它的产出形状得有人看着）。
    { label: 'ask(action=ask)', tool: 'goal_ask', args: { action: 'ask', questions: [{ id: 'q1', question: '要不要改范围？', options: [{ label: '要' }] }] } },
    // ★★ F1：v5 accept 路线（判据在声明时冻结的那条路）—— 走**自己那套工具**（真账本）。
    {
        label: 'milestone(action=accept, v5 machine 通过)',
        tool: 'goal_milestone',
        args: { action: 'accept', index: 1, milestone: 'm1' },
        tools: v5ToolByName,
    },
    { label: 'goal(action=amend)', tool: 'goal_lifecycle', args: { action: 'amend', reason: '这是一段足够长的理由文本', objective: '新目标文本' } },
    // ★★★ v5（0.5.0）/ P2-1（F7）：**goal_note 进产出侧双向比对**（总纲 §6.5：4 个新工具全覆盖）。
    //   ★ 成功路线两条：记一条（add）/ 看清单（list）——
    //     「产出侧多出来的键」在严格节点里是硬违规，「schema 要求的键产出侧缺了」同样。
    { label: 'note(action=add, 导出的 CSV)', tool: 'goal_note', args: { action: 'add', text: '导出的 CSV 这次也要改', cue: { keywords: ['导出'] } } },
    { label: 'note(action=list)', tool: 'goal_note', args: { action: 'list', status: 'all' } },
];

/** 跑一遍所有路线，把产出侧的值按标签收起来。 */
const produced = new Map();
// ★★ F1：v5 accept 路线**先声明**一份带 checks/judge 的契约（真调用）。
await declareV5();
for (const route of ROUTES) {
    const tool = (route.tools ?? toolByName).get(route.tool);
    assert.ok(tool, `★ 找不到工具 ${route.tool}`);
    const value = await tool.execute(route.args, EXEC);
    assert.equal(value?.ok, true, `★ 样例路线「${route.label}」没走成功（ok=${value?.ok}）—— 产出侧比对会不可信，先修夹具`);
    produced.set(route.label, value);
}

// ═══════════════════════════════════════════════════════════════════════════
// 6. 覆盖清单（谁做了两层、谁只做了一层）
// ═══════════════════════════════════════════════════════════════════════════

/** 私有常量 ↔ 产出侧的对应关系（拿得到产出侧的才做第二层）。 */
// ★★★ v5（0.5.0）/ P3-1：老 goal_query(what=debts) 那条路随老工具一起删掉了 ⇒
//   DEBT_ITEM_PROPERTIES / ANOMALY_ITEM_PROPERTIES **拿不到产出侧对象**，按本文件的口径
//   「只做第一层」（覆盖清单里会点名，不假装覆盖）。
const INTERNAL_PRODUCE = [];

/**
 * 按路径取工具 output.schema 里的一个节点。
 *
 * @param {string} toolName 工具名。
 * @param {string} dottedPath 路径（如 `properties.debts.items`）。
 * @returns {any}
 */
function schemaNodeOf(toolName, dottedPath) {
    let node = toolByName.get(toolName)?.output?.schema;
    for (const segment of dottedPath.split('.')) {
        if (!node) return null;
        node = node[segment];
    }
    return node ?? null;
}

// ═══════════════════════════════════════════════════════════════════════════
// 7. 用例
// ═══════════════════════════════════════════════════════════════════════════

test('★★ 副本与源码逐字节一致（只多末尾那行 export）—— 守卫看的就是真代码', () => {
    const copyText = fs.readFileSync(COPY_PATH, 'utf8');
    assert.equal(copyText.slice(0, SOURCE_TEXT.length), SOURCE_TEXT, '★ 副本前半段必须与 src/tools.js 逐字节一致');
    assert.equal(copyText.slice(SOURCE_TEXT.length), EXPORT_BLOCK, '★ 副本只允许多出那一行 export');
});

test('★★ 第一层：每个工具的 output.schema 都只用宿主支持的关键字', () => {
    const violations = [];
    for (const tool of tools) {
        assert.ok(tool.output?.schema, `★ ${tool.name}: 缺 output.schema（注册时会被宿主拒绝）`);
        checkSchemaNode(tool.output.schema, `${tool.name}.output.schema`, violations);
    }
    assert.deepEqual(
        violations.map((one) => `${locate('', '', one.at)} ｜ ${one.rule} ｜ ${one.detail}`),
        [],
        `★★ 第一层抓到 ${violations.length} 个机械违规：\n${violations.map((one) => `  ${one.rule} @ ${one.at}：${one.detail}`).join('\n')}`,
    );
});

test('★★ 第一层：每个工具的输入契约（parameters）也都只用宿主支持的关键字', () => {
    const violations = [];
    for (const tool of tools) {
        assert.ok(tool.parameters, `★ ${tool.name}: 缺 parameters`);
        checkSchemaNode(tool.parameters, `${tool.name}.parameters`, violations);
    }
    assert.deepEqual(
        violations.map((one) => `${one.rule} @ ${one.at}：${one.detail}`),
        [],
        `★★ 输入契约里有 ${violations.length} 个机械违规：\n${violations.map((one) => `  ${one.rule} @ ${one.at}：${one.detail}`).join('\n')}`,
    );
});

test('★★ 第一层：模块私有的严格 schema 常量（DEBT_ITEM_PROPERTIES / ANOMALY_ITEM_PROPERTIES / ACCEPTANCE_SCHEMA …）', () => {
    const violations = [];
    // ① 当作完整输出契约的（{ schema, render }）
    for (const name of INTERNAL_NAMES) {
        const value = internals[name];
        if (value && typeof value === 'object' && value.schema && typeof value.schema === 'object') {
            checkSchemaNode(value.schema, `INTERNAL:${name}.schema`, violations);
        }
    }
    // ② 当作 properties 映射的（DEBT_ITEM_PROPERTIES / ANOMALY_ITEM_PROPERTIES）
    checkPropertiesMap(internals.DEBT_ITEM_PROPERTIES, 'INTERNAL:DEBT_ITEM_PROPERTIES', violations, internals.DEBT_ITEM_REQUIRED);
    checkPropertiesMap(internals.ANOMALY_ITEM_PROPERTIES, 'INTERNAL:ANOMALY_ITEM_PROPERTIES', violations, internals.ANOMALY_ITEM_REQUIRED);
    assert.deepEqual(
        violations.map((one) => `${one.rule} @ ${one.at}：${one.detail}`),
        [],
        `★★ 私有常量里有 ${violations.length} 个机械违规：\n${violations.map((one) => `  ${one.rule} @ ${one.at}：${one.detail}`).join('\n')}`,
    );
});

test('★★ 第二层：产出侧的键集合 vs schema 的键集合（双向）—— 严格节点不许多出未声明的键', () => {
    const hard = [];
    const advisory = [];
    for (const tool of tools) {
        for (const route of ROUTES.filter((one) => one.tool === tool.name)) {
            const value = produced.get(route.label);
            const found = [];
            const stats = { strictNodes: 0, strictAligned: 0 };
            compareProduced(tool.output.schema, value, `${route.label}.output`, found, stats);
            console.log(
                `  · ${route.label}：产出顶层 ${Object.keys(value).length} 键 / 声明 ${Object.keys(tool.output.schema.properties ?? {}).length} 键`
                + `；走到严格节点 ${stats.strictNodes} 个（逐字对齐 ${stats.strictAligned} 个）`,
            );
            for (const one of found) {
                const line = `${route.label} · ${one.rule} @ ${one.at}：${one.detail}`;
                if (one.severity === 'hard') hard.push(line);
                else advisory.push(line);
            }
        }
    }
    assert.deepEqual(hard, [], `★★ 有 ${hard.length} 个产出侧硬违规（宿主会判 invalid output，整只工具报废）：\n${hard.join('\n')}`);
    console.log(`\n[schema-guard] 第二层：硬违规 0 条；观察（宽松节点的声明漂移）${advisory.length} 条：`);
    for (const line of advisory) console.log(`  · ${line}`);
});

test('★★ 第二层：DEBT_ITEM_PROPERTIES / ANOMALY_ITEM_PROPERTIES 与产出侧逐字对齐', () => {
    const hard = [];
    const advisory = [];
    for (const entry of INTERNAL_PRODUCE) {
        const usageNode = schemaNodeOf('goal_query', entry.usage.replace(/^goal_query\.output\.schema\.?/, ''))
            ?? schemaNodeOf('goal_milestone', entry.usage.replace(/^goal_item\.output\.schema\.?/, ''));
        const strict = usageNode?.additionalProperties === false;
        const values = entry.pick();
        assert.ok(values.length > 0, `★ ${entry.name}: 没拿到产出侧对象（${entry.source}）—— 这一项没法做产出侧比对`);
        for (const [index, value] of values.entries()) {
            const found = [];
            const stats = { strictNodes: 0, strictAligned: 0 };
            const at = `INTERNAL:${entry.name}#${index}`;
            if (entry.kind === 'schema') {
                compareProduced(internals[entry.name].schema, value, at, found, stats);
                const declared = Object.keys(internals[entry.name].schema.properties ?? {});
                console.log(
                    `  · ${entry.name}#${index}：产出 ${Object.keys(value).length} 键 / 声明 ${declared.length} 键`
                    + `；走到严格节点 ${stats.strictNodes} 个（逐字对齐 ${stats.strictAligned} 个）`,
                );
            } else {
                compareAgainstPropertiesMap(internals[entry.name], value, at, strict, found, stats);
                console.log(
                    `  · ${entry.name}#${index}：产出 ${Object.keys(value).length} 键 / 声明 ${Object.keys(internals[entry.name]).length} 键`
                    + `；该节点严格模式=${strict}（逐字对齐 ${stats.strictAligned}/${stats.strictNodes}）`,
                );
            }
            for (const one of found) {
                const keyMatch = /（([^）]+)）/.exec(one.at);
                const key = keyMatch ? keyMatch[1].split(',')[0].trim() : '';
                const line = `${at} · ${one.rule} @ ${locate(entry.name, key, one.at)}：${one.detail}`;
                if (one.severity === 'hard') hard.push(line);
                else advisory.push(line);
            }
        }
    }
    assert.deepEqual(hard, [], `★★ 私有严格常量与产出侧有 ${hard.length} 处硬违规：\n${hard.join('\n')}`);
    console.log(`\n[schema-guard] 私有严格常量：硬违规 0 条；观察 ${advisory.length} 条：`);
    for (const line of advisory) console.log(`  · ${line}`);
});

test('★★ 覆盖清单：哪些 schema 做了两层、哪些只做了第一层（不做产出侧比对的要点名）', (t) => {
    const lines = [];
    const onlyLayer1 = [];

    for (const tool of tools) {
        const routes = ROUTES.filter((one) => one.tool === tool.name);
        const layer2 = routes.length > 0
            ? `两层（第一层 + 产出侧双向比对：${routes.length} 条成功路线）`
            : '★ 只做了第一层（没有跑成功的路线 ⇒ 拿不到产出侧对象）';
        lines.push(`  · ${tool.name}.output.schema —— ${layer2}`);
        lines.push(`  · ${tool.name}.parameters（输入契约）—— 只做了第一层（产出侧是模型，本仓没有可比对的产出对象）`);
        if (routes.length === 0) onlyLayer1.push(`${tool.name}.output.schema`);
        onlyLayer1.push(`${tool.name}.parameters`);
    }

    const internalRoute = new Map(ROUTES.map((one) => [one.tool, one.label]));
    for (const name of INTERNAL_NAMES) {
        const entry = INTERNAL_PRODUCE.find((one) => one.name === name);
        if (entry) {
            lines.push(`  · INTERNAL:${name} —— 两层（第一层 + 产出侧双向比对：${entry.source}）`);
            continue;
        }
        const value = internals[name];
        const asSchema = value && typeof value === 'object' && value.schema;
        const wired = [...toolByName.values()].find((tool) => tool.output?.schema === asSchema);
        if (wired) {
            lines.push(`  · INTERNAL:${name} —— 两层（第一层 + 产出侧双向比对：它就是 ${wired.name}.output.schema）`);
            continue;
        }
        lines.push(`  · INTERNAL:${name} —— ★ 只做了第一层（模块私有 / 没有对应 handler，拿不到产出侧对象）`);
        onlyLayer1.push(`INTERNAL:${name}`);
    }

    const text = [
        '',
        '===== 工具输出 schema 守卫 · 覆盖清单 =====',
        ...lines,
        '',
        `合计：${tools.length} 个工具 ×（1 份输出契约 + 1 份输入契约）+ ${INTERNAL_NAMES.length} 份私有常量`,
        `做了两层（第一层 + 产出侧双向比对）：${lines.filter((one) => one.includes('两层')).length} 项`,
        `只做了一层（第一层，没做产出侧比对）：${onlyLayer1.length} 项 —— ${onlyLayer1.join('、')}`,
        '==========================================',
        '',
    ].join('\n');
    console.log(text);
    t.diagnostic(text);
    assert.ok(onlyLayer1.length > 0, '★ 覆盖清单必须点名「只做了一层」的项（不许假装全覆盖）');
});

test('★★ P3-1：老工具的产出侧路线一条都不许留；4 个新工具每个都得有产出侧路线', () => {
    // ★ 老定义（goal_claim / goal_query / goal_todo / goal_contract / goal_lifecycle /
    //   goal_item / goal_ask / goal_note）随 t33 从 src/tools.js 里删掉了 ⇒
    //   **产出侧路线也必须一起删**：留着的路线要么找不到工具（守卫直接红），
    //   要么指向一个已经不对外暴露的老名字（那就等于把老工具面偷偷留着）。
    const LEGACY_TOOLS = [
        // ★ 2026-12-10 用户拍板（t118）：goal_lifecycle / goal_ask / goal_note 已**复活**为现行名字，
        //    不再属于「老工具」；这里只钉真正下线的那些。
        'goal_claim', 'goal_query', 'goal_todo', 'goal_contract',
        'goal_item', 'goal_ack', 'goal_debts', 'goal_owe',
        'goal_settle', 'goal_settle_queue', 'goal_route', 'goal_amend', 'goal_accept',
        'goal_round', 'goal_status', 'goal_history', 'goal_contract_claim',
    ];
    for (const route of ROUTES) {
        assert.ok(!LEGACY_TOOLS.includes(route.tool),
            `★ 产出侧路线「${route.label}」还在用老工具 ${route.tool}（老定义已删，路线必须一起删）`);
    }
    // ★ 反过来：4 个新工具**每个**都得有产出侧路线（少一个 = 那个工具的输出没人看着）。
    const covered = new Set(ROUTES.map((route) => route.tool));
    for (const name of ['goal_lifecycle', 'goal_milestone', 'goal_note', 'goal_ask']) {
        assert.ok(covered.has(name), `★ ${name} 必须有产出侧路线（产出侧双向比对是这道守卫的核心）`);
    }
    // ★ 而且真机注册表里就只剩这 4 个（老名字零定义）。
    for (const name of LEGACY_TOOLS) {
        assert.ok(!toolByName.has(name), `★ 工具注册表里不许还有老工具 ${name}`);
    }
});

test('★★ 反证：这道守卫真的能抓到那几类违规（不是摆设）', () => {
    // ① 严格节点里产出侧多一个未声明的键 → 第二层必须抓到（硬违规）
    const strictSchema = {
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
        additionalProperties: false,
    };
    const found = [];
    compareProduced(strictSchema, { id: 'x', brandNewField: 1 }, 'value', found);
    assert.ok(
        found.some((one) => one.rule === 'produced-not-declared' && one.severity === 'hard'),
        '★★ 守卫必须抓到「产出侧塞了 schema 没声明的键」（2026-11-09 真机事故的形状）',
    );

    // ② 同一个 schema，产出侧少了 required 的键 → 必须抓到
    const missing = [];
    compareProduced(strictSchema, { brandNewField: 1 }, 'value', missing);
    assert.ok(
        missing.some((one) => one.rule === 'required-not-produced' && one.severity === 'hard'),
        '★★ 守卫必须抓到「required 的键产出侧没有」',
    );

    // ③ required 点名了同级 properties 里没有的键 → 第一层必须抓到
    const layer1 = [];
    checkSchemaNode(
        { type: 'object', properties: { id: { type: 'string' } }, required: ['id', 'ghost'] },
        'value',
        layer1,
    );
    assert.ok(
        layer1.some((one) => one.rule === 'required-not-declared'),
        '★★ 第一层必须抓到「required 点名了没声明的属性」',
    );

    // ④ 宿主不认的关键字 / type 数组 / additionalProperties 是对象 → 第一层必须抓到
    for (const [schema, rule] of [
        [{ type: 'object', anyOf: [{ type: 'string' }] }, 'unsupported-keyword'],
        [{ type: 'object', $ref: '#/x' }, 'unsupported-keyword'],
        [{ type: 'object', patternProperties: { '^a': { type: 'string' } } }, 'unsupported-keyword'],
        [{ type: ['string', 'null'] }, 'type-array'],
        [{ type: 'object', additionalProperties: { type: 'string' } }, 'additional-properties-not-boolean'],
    ]) {
        const found2 = [];
        checkSchemaNode(schema, 'value', found2);
        assert.ok(
            found2.some((one) => one.rule === rule),
            `★★ 第一层必须抓到 ${rule}（宿主不认 ⇒ 注册期就炸）`,
        );
    }

    // ⑤ oneOf 的分支自身非法 → 第一层必须抓到（不能只看分支存在）
    const oneOf = [];
    checkSchemaNode(
        { oneOf: [{ type: 'string' }, { type: 'object', properties: { a: { type: 'string' } }, required: ['ghost'] }] },
        'value',
        oneOf,
    );
    assert.ok(
        oneOf.some((one) => one.rule === 'required-not-declared' && one.at.includes('oneOf[1]')),
        '★★ 第一层必须递归查 oneOf 的每个分支',
    );

    // ⑥ 类型对不上 → 第二层必须抓到
    const typeMismatch = [];
    compareProduced({ type: 'object', properties: { n: { type: 'integer' } } }, { n: '不是整数' }, 'value', typeMismatch);
    assert.ok(
        typeMismatch.some((one) => one.rule === 'type-mismatch' && one.severity === 'hard'),
        '★★ 第二层必须抓到「声明的 type 与产出侧实际类型对不上」',
    );
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★ F1：v5 accept 的**三种返回形状**都要过 goal_item 自己的 output.schema
// ═══════════════════════════════════════════════════════════════════════════
//
// ★ 为什么单独一个测试（不并进上面的 ROUTES 循环）：ROUTES 里只放**成功**路线
//   （失败路线的返回形状本来就不同，比对没意义 —— 那是本文件开头写的老规矩）；
//   但**宿主校验的是每一次返回值** ⇒ 失败路线同样必须过 schema。
// ★ 用的是全仓唯一那份 assertMatchesSchema（test/_schema-assert.mjs）。

test('★★ F1：v5 accept 的三种返回形状（machine 通过 / check 失败 / human）都过 goal_item 的 output.schema', async () => {
    const acceptTool = v5ToolByName.get('goal_milestone');
    const schema = acceptTool.output?.schema;
    assert.ok(schema, '★ goal_item 必须声明 output.schema');

    // ① machine 通过（成功路线）。
    const passed = await acceptTool.execute({ action: 'accept', index: 1, milestone: 'm1' }, EXEC);
    assert.equal(passed.ok, true, `★ machine 档必须判完成（实际：${passed.message}）`);
    assertMatchesSchema(passed, schema, 'goal_item(accept, v5 machine 通过)');
    // ★ 四个新键真的在这条返回值里（不然这道守卫是空的）。
    assert.ok(Array.isArray(passed.checkResults), '★ 返回值必须带 checkResults');
    assert.equal(passed.unreviewed, false, '★ 真判过了就不是「未评审」');

    // ② check 失败（失败路线 —— 宿主校验的是每一次返回值）。
    const failed = await acceptTool.execute({ action: 'accept', index: 1, milestone: 'm2' }, EXEC);
    assert.equal(failed.ok, false, '★ check 没过就不许算完成');
    assert.equal(failed.failedCheckId, 'c1', '★ 必须报得出是哪条 check 挂了');
    assertMatchesSchema(failed, schema, 'goal_item(accept, v5 check 失败)');

    // ③ human（挂起等用户）。
    const human = await acceptTool.execute({ action: 'accept', index: 1, milestone: 'm3' }, EXEC);
    assert.equal(human.ok, false, '★ human 档机器不许代判');
    assert.equal(human.waitingHuman, true, '★ 必须挂起等用户');
    assertMatchesSchema(human, schema, 'goal_item(accept, v5 human)');
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t155（F4）：已下线机制的**名字**不许再留在源码里
//   §16「删掉机制，连名字一起删」——t148 只清了点名项，同类的 8 个常量 + 1 个函数还在。
//   这里把「零引用」钉成守卫：名字再出现（哪怕只是注释）就红。
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t155 F4：已删的 9 个死名字在 src/local tools.js 里 0 命中', () => {
    const names = [
        'ROUND_TOOL_OUTPUT',
        'ROUND_TOOL_PARAMS',
        'DEBT_TOOL_OUTPUT',
        'QUEUE_SETTLE_TOOL_OUTPUT',
        'OWE_ALLOWED_KEYS',
        'QUEUE_SETTLE_ALLOWED_KEYS',
        'MILESTONE_ALLOWED_KEYS',
        'ROUND_ALLOWED_KEYS',
        'pickMostSimilarQueueEntry',
    ];
    const hits = names.filter((name) => SOURCE_TEXT.includes(name));
    assert.deepEqual(hits, [], `★★ 死名字必须连名字一起删（还留着：${hits.join('、')}）`);
    // ★ 名单里也不许再钉着它们（名单里留死名字 = 让它永远不被删）。
    const stillInList = names.filter((name) => INTERNAL_NAMES.includes(name));
    assert.deepEqual(stillInList, [], `★★ INTERNAL_NAMES 里不许再钉已删的名字：${stillInList.join('、')}`);
});

test('★★★ t155 F11/F12：对外只有 4 个工具，注释里不许再说「老名字还在 definitions」', async () => {
    // ★ 动态 import：本文件其余部分拿的是「副本里的 internals」，这里要读就地的导出常量。
    const { GOAL_TOOL_NAMES } = await import('../src/tools.js');
    assert.deepEqual(
        [...tools.map((one) => one.name)].sort(),
        [...GOAL_TOOL_NAMES].sort(),
        '★★ definitions 就是那 4 个（没有「老工具还留着」这种隐藏项）',
    );
    assert.equal(GOAL_TOOL_NAMES.length, 4, '★ 严格 4 工具');
    // ★ 那句「goal_ack / goal_contract_claim 仍留在 definitions 里」已经不成立 ⇒ 源码里不许再有它。
    assert.equal(SOURCE_TEXT.includes('goal_contract_claim'), false, '★★ 已下线的工具名不许再出现在源码里');
    assert.equal(
        SOURCE_TEXT.includes('默认 goal_contract（action:"amend"）'),
        false,
        '★★ waive 相关 JSDoc 的默认工具名必须与实现一致（goal_lifecycle）',
    );
});
