/**
 * 目标契约账本：**append-only** 的变更台账。
 *
 * 一个会话一份「宪法」（四段：objective / allow / deny / acceptance）。
 * 账本只追加、不改写：每次声明、修订、放行都留一条记录，
 * 事后能完整回答「谁在什么时候把契约改成了什么、依据是什么」。
 *
 * 三条硬规矩：
 *   1. **只追加**：旧条目永远不被覆盖（端口只提供 append，没有 update）。
 *   2. **修订必须有理由**：`goal_amend` 的 reason 少于 {@link REASON_MIN_LENGTH}
 *      个字符就当没发生过（工具直接拒绝，不写账本）。
 *   3. **不静默丢数据**：生产端口优先走宿主的 storage-domain；拿不到就退化成
 *      stateDir 下的 JSON 文件，并**大声 warn** —— 绝不假装写成功了。
 *
 * 存储走**端口**（port）：本文件只认这两个方法
 *   - `load(goalId) → Promise<entries[]>`（正序）
 *   - `append(goalId, entry) → Promise<void>`
 * 换存储只换端口，账本语义不变。
 *
 * 与 `src/upstream/` 的关系：上游内核（requirements-alignment 0.4.2）的基线分类是
 * goal / explicitConstraints / mustPreserve / allowedScope / userDecisions，
 * 与本插件的**四段契约不是同一套 taxonomy**（本插件多了 `deny` 与 `acceptance`），
 * 所以这里保持本插件自己的形状、不做有损映射；上游内核留给漂移状态机那一单用。
 *
 * @module dsh-goal-board/ledger
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/** 账本条目的三种类型。 */
export const LEDGER_KINDS = Object.freeze(['declare', 'amend', 'ack']);

/** 修订理由的最短长度（少于这个长度 = 没有理由 = 不算一次修订）。 */
export const REASON_MIN_LENGTH = 8;

/** 没有会话上下文时的兜底 goal id。 */
export const DEFAULT_GOAL_ID = 'default';

/** 契约的四段。 */
export const CONTRACT_FIELDS = Object.freeze(['objective', 'allow', 'deny', 'acceptance']);

/** storage-domain 里的域名（宿主已打开同名域时直接用它）。 */
export const DOMAIN_NAME = 'dsh-goal-board';

/**
 * @typedef {object} Contract
 * @property {string} objective 这次要交付什么。
 * @property {string[]} allow 允许动的东西。
 * @property {string[]} deny 明确不许动的东西。
 * @property {string[]} acceptance 怎么算做对了。
 */

/**
 * @typedef {object} LedgerEntry
 * @property {number} revision 契约修订号（ack 不改它）。
 * @property {number} at 记录时刻（epoch 毫秒）。
 * @property {'declare'|'amend'|'ack'} kind 这条记录是什么。
 * @property {Contract|null} from 变更前的契约（首次声明为 null）。
 * @property {Contract} to 变更后的契约。
 * @property {string} reason 为什么（ack = 这次探索被允许的理由）。
 * @property {string} by 谁记的（'model' = 模型代用户记录；用户拍板由后续单记）。
 */

/**
 * @typedef {object} LedgerPort
 * @property {string} kind 端口种类（'memory' / 'domain-global' / 'domain-table' / 'file'）。
 * @property {(goalId: string) => Promise<LedgerEntry[]>} load 读出某个目标的全部条目（正序）。
 * @property {(goalId: string, entry: LedgerEntry) => Promise<void>} append 追加一条（不许改旧条目）。
 */

/**
 * 空契约（四段都在，值为空）。
 * @returns {Contract}
 */
export function emptyContract() {
    return { objective: '', allow: [], deny: [], acceptance: [] };
}

/**
 * 把任意输入规整成四段契约。
 * 非法类型一律抛错（由调用方转成「可读错误文本」，不写账本）。
 *
 * @param {Record<string, any>} input
 * @param {Contract} [base] 修订时的基线（未给出的字段沿用它）。
 * @returns {Contract}
 */
export function normalizeContract(input, base = null) {
    if (typeof input !== 'object' || input === null) {
        throw new Error('目标契约必须是一个对象');
    }
    const source = base ?? emptyContract();
    const objective = input.objective === undefined
        ? source.objective
        : String(input.objective);
    const listOf = (value, fallback) => {
        if (value === undefined) return [...fallback];
        if (!Array.isArray(value)) throw new Error('契约里的列表字段必须是字符串数组');
        return value.map((item) => String(item));
    };
    return {
        objective,
        allow: listOf(input.allow, source.allow),
        deny: listOf(input.deny, source.deny),
        acceptance: listOf(input.acceptance, source.acceptance),
    };
}

/**
 * 契约是否「什么内容都没有」。
 * @param {Contract|null} contract
 * @returns {boolean}
 */
export function contractIsEmpty(contract) {
    if (!contract) return true;
    if (String(contract.objective ?? '').trim() !== '') return false;
    return CONTRACT_FIELDS
        .filter((field) => field !== 'objective')
        .every((field) => (contract[field]?.length ?? 0) === 0);
}

/**
 * 两个契约的差异（只列真正变了的段）。
 * @param {Contract|null} from
 * @param {Contract|null} to
 * @returns {Record<string, {from: any, to: any}>}
 */
export function diffContracts(from, to) {
    const out = {};
    for (const field of CONTRACT_FIELDS) {
        const before = from?.[field];
        const after = to?.[field];
        if (JSON.stringify(before ?? null) === JSON.stringify(after ?? null)) continue;
        out[field] = { from: before ?? null, to: after ?? null };
    }
    return out;
}

/**
 * 记一条账本记录（冻结，调用方改不动）。
 *
 * ★ 条目带**归属标记**（goalId）：这是跨会话隔离的底线证据 ——
 *   读的时候能核对「这条是不是这个会话的」，账本被写串了也能当场认出来。
 *
 * @param {Omit<LedgerEntry, 'revision'|'at'|'kind'|'from'|'to'|'reason'|'by'>} entry
 * @param {string} goalId 归一化后的会话 id（归属标记）。
 * @returns {LedgerEntry}
 */
function freezeEntry(entry, goalId) {
    return Object.freeze({
        goalId: String(goalId ?? ''),
        revision: Number(entry.revision),
        at: Number(entry.at),
        kind: entry.kind,
        from: entry.from === undefined ? null : entry.from,
        to: entry.to,
        reason: String(entry.reason ?? ''),
        by: String(entry.by ?? 'model'),
    });
}

/**
 * 内存端口（测试用）：进程内 Map，不落盘。
 * @returns {LedgerPort}
 */
export function memoryLedgerPort() {
    /** @type {Map<string, LedgerEntry[]>} */
    const store = new Map();
    return {
        kind: 'memory',
        async load(goalId) {
            return [...(store.get(goalId) ?? [])];
        },
        async append(goalId, entry) {
            const list = store.get(goalId) ?? [];
            list.push(entry);
            store.set(goalId, list);
        },
    };
}

/**
 * 宿主 DSH home（账本退化文件放在它下面）。
 * @returns {string}
 */
function defaultStateDir() {
    const home = process.env.DSH_HOME && process.env.DSH_HOME.trim()
        ? process.env.DSH_HOME.trim()
        : path.join(os.homedir(), '.dsh');
    return path.join(home, 'storages', 'dsh-goal-board');
}

/**
 * 文件端口：stateDir 下的 JSON 文件（`{ [goalId]: entries[] }`）。
 * 这是**退化路径** —— 只有拿不到宿主 storage-domain 时才会用。
 *
 * @param {{file?: string, logger?: any}} [options]
 * @returns {LedgerPort}
 */
export function fileLedgerPort({ file, logger = console } = {}) {
    const target = file ?? path.join(defaultStateDir(), 'ledger.json');
    const readAll = async () => {
        try {
            const text = await fsp.readFile(target, 'utf8');
            const parsed = JSON.parse(text);
            return parsed && typeof parsed === 'object' ? parsed : {};
        } catch (error) {
            // 文件不存在 → 空账本（正常起步，不吵）。
            // 存在但读不出来 / 坏了 → warn 一次（数据可能没读进来，不能静默当空）。
            if (error?.code !== 'ENOENT') {
                logger?.warn?.(
                    `[dsh-goal-board] 账本文件读不出来（按空账本处理）: ${target} — ${error?.message ?? error}`,
                );
            }
            return {};
        }
    };
    // ★ 写入必须**串行 + 原子**。
    //
    //   为什么：多个会话并发 append 时，「读-改-写」会交错 —— 两个写各拿一份旧
    //   快照，后写的把先写的覆盖掉（丢记录）；更糟的是 `writeFile` 是「截断 + 写」，
    //   两个写交错时可能写出**半截 JSON**，拼接处正好落在某个 key 的中间时，
    //   文件会变成「A 会话的 key 下挂着 B 会话的条目」——
    //   真机实测就是这样：面板用本会话 id 查，却读到了另一个会话的目标契约。
    //   串行（一条队列）+ 原子写（先写临时文件再 rename，同卷 rename 是原子的）之后，
    //   文件要么是旧版本、要么是新版本，不会有半截或串 key 的中间态。
    let queue = Promise.resolve();
    const enqueue = (task) => {
        const run = queue.then(() => task());
        queue = run.then(() => undefined, () => undefined);
        return run;
    };
    const writeAll = async (all) => {
        await fsp.mkdir(path.dirname(target), { recursive: true });
        const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
        try {
            await fsp.writeFile(tmp, JSON.stringify(all, null, 2) + '\n', 'utf8');
            await fsp.rename(tmp, target);
        } catch (error) {
            await fsp.rm(tmp, { force: true }).catch(() => {});
            throw error;
        }
    };
    return {
        kind: 'file',
        async load(goalId) {
            return enqueue(async () => {
                const all = await readAll();
                return Array.isArray(all[goalId]) ? [...all[goalId]] : [];
            });
        },
        async append(goalId, entry) {
            return enqueue(async () => {
                const all = await readAll();
                const list = Array.isArray(all[goalId]) ? all[goalId] : [];
                list.push(entry);
                all[goalId] = list;
                await writeAll(all);
            });
        },
    };
}

/**
 * 安全地取一个宿主服务。
 *
 * ⚠ 不能直接写 `ctx.storage`：Cordis 4 里按属性取一个**没有声明 inject** 的服务会抛
 *   「cannot get property "storage" without inject」——而本插件不声明 storage 的 inject
 *   （声明了就等于「等一个可能永远不来的服务」，插件会一直挂不起来）。
 *   正确姿势是走 reflect 层：`ctx.reflect.get(name, false)`（strict=false 取不到就返回 undefined）。
 *
 * @param {any} ctx 宿主上下文。
 * @param {string} name 服务名。
 * @returns {any} 服务对象，取不到就是 null。
 */
export function serviceOf(ctx, name) {
    try {
        const reflect = ctx?.reflect;
        if (reflect && typeof reflect.get === 'function') {
            const found = reflect.get(name, false);
            if (found) return found;
        }
    } catch {
        // 取不到就当宿主没有这个服务（走退化路径）
    }
    return null;
}

/**
 * 生产端口：优先用宿主的 storage-domain（`ctx.storage.domain`），
 * 拿不到就退化成 stateDir 下的 JSON 文件并 **warn**。
 *
 * 用到的 storage-domain 能力（只依赖它的公开形状，不 import 那个包）：
 *   - `ctx.storage.domain.get(name)` → 已打开的域（没有则是 undefined）；
 *   - 域的 `global`（{ get(), set(value) }）或 `table('entries')`（{ get(key), put(key, value) }）。
 *
 * ⚠ 想让本插件**自己**声明并打开一个域，需要 `defineDomain` + zod schema，
 *   那要 import `@deepseek-ai/dsh-storage-domain`（官方依赖）—— 本仓当前零依赖，
 *   所以这条路径留给后续单按需开启；现在先用「宿主已打开的域」这条路。
 *
 * @param {any} ctx 宿主上下文
 * @param {{stateDir?: string, logger?: any, domainName?: string}} [options]
 * @returns {LedgerPort}
 */
export function domainLedgerPort(ctx, { stateDir, logger = console, domainName = DOMAIN_NAME } = {}) {
    // ⚠ 读 storage 服务的 `.domain` 属性**本身可能抛**。
    //
    // 真机实测（2026-11-04，宿主把本插件的 fiber 判成 failed 的真根因）：
    //   StorageError: storage form 'domain' is not mounted
    //   （这个 profile 只挂了 storage 的其它形态，没挂 domain 形态）
    //
    // 这一句原来在 try/catch 之外 → 异常一路抛穿 apply → 插件 fiber failed →
    // 四个 goal_* 工具全都没进工具表。读不到就当「没有 storage-domain」，
    // 走下面已有的文件账本退化路径（退化时本来就会 warn，不静默丢数据）。
    let facility = null;
    try {
        facility = serviceOf(ctx, 'storage')?.domain ?? null;
    } catch (error) {
        logger?.warn?.(
            `[dsh-goal-board] 取 storage 的 domain 形态失败（按「没有 storage-domain」处理）: ${error?.message ?? error}`,
        );
        facility = null;
    }
    let domain = null;
    if (facility && typeof facility.get === 'function') {
        try {
            domain = facility.get(domainName) ?? null;
        } catch (error) {
            logger?.warn?.(`[dsh-goal-board] 取 storage-domain 失败：${error?.message ?? error}`);
            domain = null;
        }
    }

    // 路径 A：域的 global 单例（整本账本放一个值里）
    const global = domain?.global ?? null;
    if (global && typeof global.get === 'function' && typeof global.set === 'function') {
        return {
            kind: 'domain-global',
            async load(goalId) {
                const all = global.get() ?? {};
                return Array.isArray(all?.[goalId]) ? [...all[goalId]] : [];
            },
            async append(goalId, entry) {
                const all = global.get() ?? {};
                const list = Array.isArray(all?.[goalId]) ? [...all[goalId]] : [];
                list.push(entry);
                await global.set({ ...all, [goalId]: list });
            },
        };
    }

    // 路径 B：域里的表（每个 goal 一条记录）
    const table = typeof domain?.table === 'function' ? safeTable(domain, 'entries') : null;
    if (table && typeof table.get === 'function' && typeof table.put === 'function') {
        return {
            kind: 'domain-table',
            async load(goalId) {
                const record = table.get(goalId);
                return Array.isArray(record?.entries) ? [...record.entries] : [];
            },
            async append(goalId, entry) {
                const record = table.get(goalId);
                const list = Array.isArray(record?.entries) ? [...record.entries] : [];
                list.push(entry);
                await table.put(goalId, { goalId, entries: list });
            },
        };
    }

    // 路径 C：退化到文件 —— **必须 warn**，不让数据悄悄消失
    const file = stateDir
        ? path.join(stateDir, 'ledger.json')
        : path.join(defaultStateDir(), 'ledger.json');
    logger?.warn?.(
        `[dsh-goal-board] 宿主没有可用的 storage-domain（ctx.storage.domain 不可用或没有已打开的 ${domainName} 域）`
        + ` → 目标账本退化为 stateDir 下的 JSON 文件：${file}`,
    );
    return fileLedgerPort({ file, logger });
}

/**
 * 取域里的表，失败返回 null（不抛）。
 * @param {any} domain
 * @param {string} name
 * @returns {any}
 */
function safeTable(domain, name) {
    try {
        return domain.table(name) ?? null;
    } catch {
        return null;
    }
}

/**
 * 建账本（绑定一个端口）。
 *
 * @param {LedgerPort} port 存储端口。
 * @param {{logger?: any}} [options]
 * @returns {{
 *   port: LedgerPort,
 *   append: (entry: LedgerEntry & {goalId?: string}) => Promise<LedgerEntry>,
 *   read: (goalId: string) => Promise<Contract|null>,
 *   history: (goalId: string, limit?: number) => Promise<LedgerEntry[]>,
 *   currentRevision: (goalId: string) => Promise<number>,
 * }}
 */
export function createLedger(port, { logger = console } = {}) {
    if (!port || typeof port.load !== 'function' || typeof port.append !== 'function') {
        throw new Error('账本端口必须实现 load(goalId) 与 append(goalId, entry)');
    }
    const goalIdOf = (value) => {
        const id = String(value ?? '').trim();
        return id === '' ? DEFAULT_GOAL_ID : id;
    };
    /**
     * 只留下**属于这个会话**的条目。
     *
     * ★ 为什么要过滤：账本被写串时（并发写的中间态、或者文件被手工改坏），
     *   某个 key 下可能挂着**别的会话**的条目 → 面板就会读到别人的目标
     *   （真机实测：session-a21e74b9 的 key 下出现了 session-b443e1c6 的条目）。
     *   条目带归属标记（goalId）后，这种串数据**当场就能认出来并挡住**。
     *   没有归属标记的旧条目按「存放在哪个 key 下就属于谁」处理（历史数据兼容）。
     *
     * @param {string} goalId 请求的会话 id。
     * @param {any[]} entries 端口读回来的原始条目。
     * @returns {any[]}
     */
    const ownedEntries = (goalId, entries) => entries.filter((entry) => {
        const owner = typeof entry?.goalId === 'string' ? entry.goalId.trim() : '';
        return owner === '' || owner === goalId;
    });
    return {
        port,
        /**
         * 追加一条记录（只追加；旧条目不动）。
         * @param {LedgerEntry & {goalId?: string}} entry
         * @returns {Promise<LedgerEntry>}
         */
        async append(entry) {
            if (!entry || typeof entry !== 'object') {
                throw new Error('账本条目必须是一个对象');
            }
            if (!LEDGER_KINDS.includes(entry.kind)) {
                throw new Error(`账本条目 kind 必须是 ${LEDGER_KINDS.join(' / ')}`);
            }
            const goalId = goalIdOf(entry.goalId);
            const frozen = freezeEntry(entry, goalId);
            await port.append(goalId, frozen);
            logger?.debug?.(`[dsh-goal-board] 账本追加 ${goalId} #${frozen.revision} ${frozen.kind}`);
            return frozen;
        },
        /**
         * 当前契约：最后一条 declare/amend 的 `to`（没有则 null）。
         * @param {string} goalId
         * @returns {Promise<Contract|null>}
         */
        async read(goalId) {
            const id = goalIdOf(goalId);
            const entries = ownedEntries(id, await port.load(id));
            for (let index = entries.length - 1; index >= 0; index -= 1) {
                const entry = entries[index];
                if (entry.kind === 'declare' || entry.kind === 'amend') {
                    return entry.to ?? null;
                }
            }
            return null;
        },
        /**
         * 全部条目（按时间正序）。limit 只截「最近 N 条」，顺序仍是正序。
         * @param {string} goalId
         * @param {number} [limit]
         * @returns {Promise<LedgerEntry[]>}
         */
        async history(goalId, limit) {
            const id = goalIdOf(goalId);
            const entries = ownedEntries(id, await port.load(id));
            if (typeof limit === 'number' && Number.isFinite(limit) && limit > 0) {
                return entries.slice(-Math.floor(limit));
            }
            return [...entries];
        },
        /**
         * 当前修订号（没有 declare/amend 时为 0）。
         * @param {string} goalId
         * @returns {Promise<number>}
         */
        async currentRevision(goalId) {
            const id = goalIdOf(goalId);
            const entries = ownedEntries(id, await port.load(id));
            for (let index = entries.length - 1; index >= 0; index -= 1) {
                const entry = entries[index];
                if (entry.kind === 'declare' || entry.kind === 'amend') {
                    return Number(entry.revision) || 0;
                }
            }
            return 0;
        },
    };
}

/**
 * 账本默认状态目录（给 UI / 运维看）。
 * @returns {string}
 */
export function defaultLedgerDir() {
    return defaultStateDir();
}

/**
 * 账本文件的绝对路径（退化端口用；domain 端口下不存在这个文件）。
 * @returns {string}
 */
export function defaultLedgerFile() {
    return path.join(defaultStateDir(), 'ledger.json');
}

/** 读一个 JSON 文件（给测试/运维用；读不到返回 null）。 */
export function readJsonFile(file) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
        return null;
    }
}
