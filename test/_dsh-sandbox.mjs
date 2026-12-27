/**
 * 目标契约测试进程的「每进程一个运行根」入口（薄封装，不自造临时根）。
 *
 * 为什么不是每个测试文件各自调用一次 createSandbox：
 *   `node --test test/`（package.json 的 `npm test`）会把整个 test/ 目录的测试文件加载进**同一个进程**。
 *   若 100+ 个文件在模块顶层各建一个根，后建的根会把进程 TEMP 改走，先建根里造好的夹具仍在，
 *   但模块加载时记下的 os.tmpdir() 快照会与运行时 os.tmpdir() 不一致；同时留下大量空根直到退出。
 *   这里用进程级缓存保证一次测试进程只建**一个** `~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>/`，
 *   所有文件的 os.tmpdir()/mkdtemp 都落进同一个 os-temp，退出时由共享守卫整根回收。
 *
 * 根的所有权/回收/可见失败全部由 vendored 的 `./support/dsh-test-sandbox/index.mjs` 负责，本文件不改环境也不删目录。
 *
 * 强制 runId 的私有通道（t25/F2）：
 *   · 只有本仓守卫测试 `temp-sandbox-guard.test.mjs` 给自己 spawn 的**一个**隔离子进程同时设置
 *     `DSH_GOAL_CONTRACT_GUARD_TOKEN=goal-contract-guard-child-v1` 与
 *     `DSH_GOAL_CONTRACT_GUARD_RUN_ID=<该子进程专属 runId>` 才生效；
 *   · 单独预置旧全局变量 `DSH_GOAL_CONTRACT_TEST_RUN_ID`、或只预置新 runId 而没有守卫 token，一律**忽略**，
 *     普通 `npm test` / 直接跑 scripts 仍由共享工具自动生成各自唯一的 runId；
 *   · 只有两个变量配对时才会作为 options.runId 传给 createSandbox；若该根已存在或非法，本包装器把
 *     共享工具的错误转成可判读诊断（点名通道变量、label、强制 runId、下一步怎么办），原错误保留为 cause。
 */
import { createSandbox } from './support/dsh-test-sandbox/index.mjs';

const CACHE_KEY = Symbol.for('dsh-goal-contract.test-sandbox.v1');
export const GUARD_TOKEN_ENV = 'DSH_GOAL_CONTRACT_GUARD_TOKEN';
export const GUARD_RUN_ID_ENV = 'DSH_GOAL_CONTRACT_GUARD_RUN_ID';
export const GUARD_TOKEN_VALUE = 'goal-contract-guard-child-v1';

/**
 * 构造只给守卫夹具子进程用的私有通道环境（普通测试/脚本不要调用）。
 * @param {string} runId 该隔离子进程专属的 runId（合法性仍由 createSandbox 校验）。
 * @returns {Record<string, string>}
 */
export function guardChildChannelEnv(runId) {
    if (typeof runId !== 'string' || runId === '') {
        throw new TypeError('guardChildChannelEnv(runId) requires a non-empty string runId');
    }
    return { [GUARD_TOKEN_ENV]: GUARD_TOKEN_VALUE, [GUARD_RUN_ID_ENV]: runId };
}

/**
 * 读取私有强制 runId 通道：只有守卫 token 与 runId **同时配对**才返回 runId，否则返回 undefined。
 * 这正是「环境里预置同名/旧变量时不失败、仍各自唯一根」的闸门。
 * @param {Record<string, string | undefined>} [env]
 * @returns {string | undefined}
 */
export function guardForcedRunId(env = process.env) {
    if (!env || env[GUARD_TOKEN_ENV] !== GUARD_TOKEN_VALUE) return undefined;
    const value = env[GUARD_RUN_ID_ENV];
    return typeof value === 'string' && value !== '' ? value : undefined;
}

/**
 * 把底层 createSandbox 的初始化错误转成可判读诊断，保留原始错误为 cause（不静默、不吞错）。
 * @param {unknown} error
 * @param {{label?: string, forcedRunId?: string, channelPaired?: boolean}} context
 * @returns {Error}
 */
export function describeSandboxInitError(error, context = {}) {
    const original = error instanceof Error ? error : new Error(String(error));
    const label = context.label || '(unlabeled)';
    const message = original.message || String(error);
    const forcedRunId = context.forcedRunId;
    const collision = /run root already exists/i.test(message) || original.code === 'ERR_SANDBOX_RUN_ID_EXISTS';
    const forced = typeof forcedRunId === 'string' && forcedRunId !== '';
    const source = forced
        ? `forced runId ${JSON.stringify(forcedRunId)} came from private guard channel ${GUARD_TOKEN_ENV}+${GUARD_RUN_ID_ENV}`
        : `no forced runId was passed by the private guard channel (${GUARD_TOKEN_ENV}/${GUARD_RUN_ID_ENV} absent or incomplete); the shared tool generated or validated the id itself`;
    const advice = forced
        ? `This runId is already used or not usable for this child. A forced runId is private to ONE isolated guard child process: do not export ${GUARD_RUN_ID_ENV} (or the legacy DSH_GOAL_CONTRACT_TEST_RUN_ID) for normal test runs; clear the pair from the environment, or let the guard supply a fresh unique runId.`
        : 'Remove the stale/prefilled runId from the environment or omit options.runId so dsh-test-sandbox can allocate a fresh unique runId; the tool never reuses or overwrites an existing root.';
    const kind = collision ? 'forced runId conflict (run root already exists)' : 'sandbox initialization rejected';
    const wrapped = new Error(
        `[dsh-goal-contract/test] ${kind} while initializing sandbox for ${label}.\n`
        + `  underlying error: ${message}\n`
        + `  runId source: ${source}\n`
        + `  expected next step: ${advice}\n`
        + '  The original error is preserved as this error\'s cause; failure is surfaced, not swallowed.',
        { cause: original },
    );
    if (original && typeof original.code === 'string') wrapped.code = original.code;
    wrapped.label = label;
    if (forced) wrapped.runId = forcedRunId;
    return wrapped;
}

/**
 * 第一次调用时创建并缓存本次测试进程唯一的运行根；之后原样返回同一个沙箱对象。
 * @param {{kind?: string, owner: string, label?: string}} options 传给 createSandbox 的选项（仅首次生效）。
 */
export function createSandboxOnce(options) {
    if (!globalThis[CACHE_KEY]) {
        const forcedRunId = guardForcedRunId(process.env);
        try {
            globalThis[CACHE_KEY] = createSandbox(forcedRunId ? { ...options, runId: forcedRunId } : options);
        } catch (error) {
            throw describeSandboxInitError(error, { label: options?.label, forcedRunId });
        }
    }
    return globalThis[CACHE_KEY];
}
