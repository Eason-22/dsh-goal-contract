/**
 * dsh-goal-board —— 会话目标的「宪法 + 违宪审查」
 *
 * ★ 当前状态：**批次一 · 第 2 单 —— 目标账本 + 四个工具**。
 *   这个文件只做三件事：建账本、注册工具、把服务挂出去。
 *   契约的形状与漂移判定在 `src/ledger.js` 与 `src/tools.js`；
 *   漂移规则、审批卡片、目标选项卡**还没做**（见 README.md 的「未实现」清单）。
 *
 * 实现约束（后续单据继续遵守）：
 *   - 只用 node 内置模块；不 import 任何 @deepseek-ai/* 包，
 *     profile 解析时不会因为缺包而挂掉。
 *   - 不跨仓 import 其它插件的私有模块；写法可以抄，代码不共用
 *     （见 ORIGIN.md 第 1 节的出处说明）。
 *
 * @module dsh-goal-board
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createLedger, contractIsEmpty, domainLedgerPort, serviceOf } from './ledger.js';
import { GOAL_TOOL_NAMES, goalIdOf, registerGoalTools } from './tools.js';
import {
    actionFromExecution,
    evaluateAction,
    evaluateNoContract,
    formatDenial,
    formatNoContractDenial,
} from './rules.js';
import { registerStateRoute } from './state-route.js';
import { createCriticGate, reviewSoftSignal, signalFingerprint } from './critic.js';

/** 插件名。组合层（cordis.patch.yml）里的包名与此对应。 */
export const name = 'dsh-goal-board';

/**
 * 对外提供的服务名。
 * 与插件名分开：插件名是「这一行是谁」，服务名是「别人能拿到什么」。
 */
export const SERVICE_NAME = 'goalBoard';

/** 版本号。必须与 package.json 的 version 一致（测试会核对这两处不漂）。 */
export const PLUGIN_VERSION = '0.1.0';

// ── 挂载自诊断 ──────────────────────────────────────────────────────────────
//
// 为什么要自己写文件：宿主把本插件的 fiber 判成 failed 时，**不会**把原因写进
// 任何我们能读到的日志（渲染进程日志只有 web-boot，~/.dsh/logs 里没有当天的）。
// 于是「工具没注册」这件事就变成了没有根因的黑洞 —— 只能靠插件自己留证据。
//
// 规矩三条：
//   1. **只追加**：诊断文件是 append-only 的历史，不覆盖旧记录；
//   2. **写文件绝不抛**：诊断写不进去也不能把挂载搞得更糟（诊断失败只返回 false）；
//   3. **诊断不掩盖失败**：写完诊断仍然把原异常抛出去 —— 这次要的是根因，不是息事宁人。

/** 诊断日志的文件名（写在状态目录下）。 */
export const APPLY_ERROR_LOG_NAME = 'apply-error.log';

/**
 * 诊断日志的默认状态目录：`~/.dsh/storages/dsh-goal-board`。
 * @returns {string}
 */
export function defaultDiagnosticDir() {
    return path.join(os.homedir(), '.dsh', 'storages', 'dsh-goal-board');
}

/**
 * 诊断日志的完整路径。
 * @param {string} [stateDir] 状态目录（不给或给空串就用默认的）。
 * @returns {string}
 */
export function applyErrorLogPath(stateDir) {
    const dir = typeof stateDir === 'string' && stateDir.trim() !== ''
        ? stateDir.trim()
        : defaultDiagnosticDir();
    return path.join(dir, APPLY_ERROR_LOG_NAME);
}

/**
 * 把一次挂载失败写进诊断日志（**追加**写）。
 *
 * 每条形如：
 *
 *     [2026-11-04T09:40:00.000Z] stage=register-tools
 *     Error: 某某错误
 *         at ...（完整堆栈）
 *
 * @param {string} [stateDir] 状态目录（默认 `~/.dsh/storages/dsh-goal-board`）。
 * @param {{stage?: string, error?: any}} [info] 失败发生在哪一步 + 真实异常。
 * @returns {boolean} 是否写成功（写失败只返回 false，绝不抛）。
 */
export function writeApplyDiagnostic(stateDir, { stage = 'unknown', error = null } = {}) {
    try {
        const file = applyErrorLogPath(stateDir);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const stageText = String(stage ?? 'unknown').replace(/[\r\n]+/g, ' ').trim() || 'unknown';
        const message = String(error?.message ?? error ?? '未知错误');
        const rawStack = typeof error?.stack === 'string' && error.stack.trim() !== ''
            ? error.stack
            : '';
        // 正常 Error 的 stack 第一行就是「Error: <message>」；对不上就自己补一行，
        // 保证日志里**一定**能读到这句话（stack 格式不保证时就只剩 message）。
        const head = rawStack !== '' && rawStack.split('\n')[0].includes(message)
            ? rawStack
            : `Error: ${message}${rawStack === '' ? '' : `\n${rawStack}`}`;
        fs.appendFileSync(file, `[${new Date().toISOString()}] stage=${stageText}\n${head}\n\n`, 'utf8');
        return true;
    } catch {
        // 诊断失败绝不能再抛 —— 写不进去也不能把挂载搞崩。
        return false;
    }
}

/**
 * 插件服务：账本 + 已注册的能力清单。
 *
 * 为什么**升级**成真服务（而不是保留占位服务）：
 *   下一单的「目标」选项卡要读当前契约与历史记录，漂移规则也要读账本 ——
 *   它们需要一个**能取到账本**的入口。占位服务只有一个空壳，拿不到账本，
 *   下一单就得再开一条旁路；升级成真服务后，UI/漂移规则都从 `ctx.goalBoard.ledger` 拿，
 *   入口只有一个。
 *
 * `implemented` 清单必须与代码同步：任何后续单据落地能力时，
 * 都必须同时往这里写一条，否则「已实现清单」和代码会漂。
 *
 * @param {Record<string, unknown>} config 组合层下发的配置（原样带回）
 * @param {any} ledger 目标账本
 * @returns {Record<string, unknown>} 插件服务
 */
export function createGoalBoardService(config = {}, ledger = null) {
  return {
    name: SERVICE_NAME,
    version: PLUGIN_VERSION,
    /** 当前实现度阶段。 */
    stage: 'llm-critic',
    /** 已落地能力清单。 */
    implemented: ['contract-ledger', 'goal-tools', 'drift-rules', 'goal-tab', 'llm-critic'],
    /** 计划中的能力清单（尚未实现）。 */
    planned: ['approval-cards'],
    /** 目标账本（append-only）。下一单的 UI 与漂移规则从这里读。 */
    ledger,
    /**
     * 宿主见过的会话（sessionId → 最近一次出现的时间）。
     *
     * ★ 为什么是「每个会话各记各的」，而不是一个全局的「当前会话」：
     *   以前只有 `currentSessionId`（谁最后跑工具谁就是它）—— 别的会话一跑工具
     *   它就被覆盖 → 状态路由会把**别的会话**的契约当成「当前会话的」送出去
     *   （真机实测：面板用本会话 id 查，却读到另一个会话的目标契约）。
     *   现在每个会话各记各的：身份由请求里的 sessionId 自带，宿主只回答
     *   「这个会话我认识吗」，不再靠一个全局字段去猜。
     */
    sessions: new Map(),
    /**
     * 最近一次跑过工具的会话（**仅供参考**，不作为访问门）。
     */
    currentSessionId: '',
    /** 本插件注册给模型的工具名。 */
    tools: [...GOAL_TOOL_NAMES],
    /**
     * 漂移守卫用的契约快照（goalId → 契约）。
     * 宿主守卫是**同步**的，而账本读是异步的 → 守卫查这里，异步刷新它。
     */
    contracts: new Map(),
    /**
     * 软信号清单（no-progress 这类不拦、只提示的判定）。
     * 下一单的 LLM 二审从这里读 —— 批次一不接 LLM，这里只留接口。
     */
    softSignals: [],
    /**
     * 二审结论清单（每条 = 一个软信号 + 模型给的建议）。
     * **只记录、不拦截**：硬拦截永远只由确定性规则做。
     */
    criticReviews: [],
    /** 组合层配置原样带回。 */
    config: { ...config },
  };
}

/**
 * 旧名别名：占位服务工厂 → 真服务工厂。
 *
 * 保留这个导出名是为了不打断外部引用（外部可能还按旧名 import）；
 * 它现在返回的是**真服务**（带账本与工具清单），不是占位壳。
 *
 * @param {Record<string, unknown>} config 组合层下发的配置
 * @param {any} ledger 目标账本
 * @returns {Record<string, unknown>} 插件服务
 * @deprecated 用 {@link createGoalBoardService}。
 */
export function createPlaceholderService(config = {}, ledger = null) {
  return createGoalBoardService(config, ledger);
}

/**
 * Cordis 插件入口。
 *
 * 挂载时做三件事：
 *   1. 建目标账本（优先宿主 storage-domain，拿不到就退化成 stateDir 下的 JSON 文件并 warn）；
 *   2. 注册四个目标工具（goal_declare / goal_amend / goal_ack / goal_history）；
 *   3. 接上**漂移守卫**：越界的写操作/命令在工具层被确定性拦下。
 *
 * ★ 这里多一层**自诊断**：挂载失败时先把「走到哪一步 + 真实异常堆栈」写进
 *   `<stateDir>/apply-error.log`（默认 `~/.dsh/storages/dsh-goal-board/apply-error.log`），
 *   再把原异常**原样抛出** —— 诊断不掩盖失败，宿主看到的行为与以前完全一致。
 *   （诊断文件本身写失败也绝不抛：写不进去也不能把挂载搞得更糟。）
 *
 * @param {any} ctx 宿主上下文
 * @param {Record<string, unknown>} config 组合层配置
 * @returns {Record<string, unknown>} 插件服务
 */
export function apply(ctx, config = {}) {
  const logger = ctx?.logger ?? console;
  // 诊断目录：组合层给了 stateDir 就用它，否则用默认的 ~/.dsh/storages/dsh-goal-board。
  const diagnosticDir = typeof config?.stateDir === 'string' && config.stateDir.trim() !== ''
    ? config.stateDir.trim()
    : defaultDiagnosticDir();
  // 当前走到哪一步：出异常时靠它定位（写进 apply-error.log 的 stage= 字段）。
  let stage = 'init';
  try {
    stage = 'ledger';
    const port = domainLedgerPort(ctx, { stateDir: config?.stateDir, logger });
    const ledger = createLedger(port, { logger });
    const service = createGoalBoardService(config, ledger);

    // 守卫用的契约快照（goalId → 契约）：宿主守卫是**同步**的，而账本读是异步的，
    // 所以这里维护一份内存快照，由异步刷新更新它（冷启动时第一次调用会触发一次刷新）。
    const contracts = service.contracts;
    const refreshContract = async (goalId) => {
      try {
        const current = await ledger.read(goalId);
        if (current) contracts.set(goalId, current);
        else contracts.delete(goalId);
      } catch (err) {
        logger.warn?.(`[${name}] 读取目标契约失败（守卫按「没有契约」放行）: ${err?.message ?? err}`);
      }
    };

    // ── LLM 二审（软信号） ────────────────────────────────────────────────────
    //
    // 二审**只记录、不拦截**：硬拦截永远只由确定性规则做。
    // 没有 llm 服务 / 超时 / 非法 JSON → 一律降级为「不评审」，绝不判罪。
    const criticConfig = config?.critic ?? {};
    const criticGate = createCriticGate({ rounds: criticConfig.rounds });
    const sessionRounds = new Map();
    const runCritic = async (signal, contract) => {
      const goalId = signal.goalId ?? 'default';
      const round = sessionRounds.get(goalId) ?? 0;
      const gate = criticGate.allow({ goalId, fingerprint: signalFingerprint(signal), round });
      if (!gate.allowed) {
        logger.debug?.(`[${name}] 软信号二审跳过（${gate.reason}）`);
        return;
      }
      const review = await reviewSoftSignal({
        signal,
        contract,
        llm: serviceOf(ctx, 'llm'),
        config: criticConfig,
        logger,
      });
      signal.critic = review;
      service.criticReviews.push({ ...signal, critic: review });
      logger.info?.(
        `[${name}] 软信号二审结论：verdict=${review.verdict}`
        + `${review.degraded ? '（降级：没当成一次有效评审）' : ''}`
        + `${review.reason ? ` · ${review.reason}` : ''}`,
      );
    };

    // Cordis 4 用 ctx.provide(name, value) 注册服务。
    // 注册失败只记一行警告、绝不把挂载拖垮 —— 但**必须留下证据**：
    // 宿主把本插件判成 failed 时不会说原因，诊断文件是我们唯一的线索。
    stage = 'provide';
    try {
      ctx?.provide?.(SERVICE_NAME, service);
    } catch (err) {
      writeApplyDiagnostic(diagnosticDir, { stage: 'provide', error: err });
      logger.warn?.(`[${name}] 服务注册失败（不影响挂载）: ${err?.message ?? err}`);
    }

    // 工具注册走宿主的 tools 服务（可能晚于本插件就绪，所以用 ctx.inject 等它）。
    stage = 'tools';
    try {
      registerGoalTools(ctx, {
        ledger,
        logger,
        // ★ 契约写进账本后**同步**更新守卫用的内存快照。
        //   以前只有异步的 refreshContract 会更新它 → goal_declare 返回时快照还是旧的
        //   → **紧接着的下一个动作仍被判「没有契约」被拦下**（真机实测：声明成功
        //   revision 1 之后，下一个写操作仍被 no-contract 拦）。
        onContractChanged: (goalId, contract) => {
          if (goalId === '' || !contract) return;
          contracts.set(goalId, contract);
          // 声明过契约的会话，宿主当然认识它。
          service.sessions.set(goalId, Date.now());
        },
      });
    } catch (err) {
      writeApplyDiagnostic(diagnosticDir, { stage: 'tools', error: err });
      logger.warn?.(`[${name}] 目标工具注册失败: ${err?.message ?? err}`);
    }

    // ── 漂移守卫 ──────────────────────────────────────────────────────────────
    //
    // 用 **`ctx.tools.guard`** 而不是 `tools/pre-execute`：
    //   - guard 是**单调**的：任何一条守卫拒绝就不会被别的监听器翻回来 —— 宪法要的就是这个；
    //   - `tools/pre-execute` 是可扩展的 waterfall（任何监听器都能放行），不适合当硬边界；
    //   - 守卫回调是**同步**的：返回字符串 = 拒绝这次调用，返回 undefined = 放行。
    // ★ 两道闸：
    //   ① **无契约硬闸**（`no-contract`）：当前会话没有目标契约时，「改东西」的动作
    //      （写文件 / 跑命令 / 派活 / 装卸插件 / 改宿主状态）一律 hard 拒绝 ——
    //      先声明目标（goal_declare）再动手。**只读动作永远放行**。
    //      开关：组合层给 `requireContract: false` 就关掉这道闸（默认开启）。
    //   ② **漂移规则**（allow / deny）：有契约时按契约判越界。
    const requireContract = config?.requireContract !== false;
    stage = 'guard';
    ctx?.inject?.(['tools'], (tctx) => {
      // 整个注入回调体都包 try/catch：注入回调一旦抛穿，会把宿主那一整个 fiber
      // 拖垮（真机实测就是这个症状：fiberPhase=failed，工具没进工具表）。
      // 这里失败只写诊断 + 一行 warn，绝不把异常抛穿注入回调。
      try {
        if (typeof tctx?.tools?.guard !== 'function') {
          logger.warn?.(`[${name}] 宿主没有提供 ctx.tools.guard，漂移守卫未挂上（工具照常可用）`);
          return;
        }
        let unregister;
        try {
          unregister = tctx.tools.guard((execution) => {
            const toolName = String(execution?.name ?? execution?.tool ?? '');
            const goalId = goalIdOf(execution);
            // 记住这个会话（**每个会话各记各的**）：状态路由靠它回答
            // 「这个会话我认识吗」——不再靠一个全局的「当前会话」去猜
            // （那个字段会被别的会话覆盖，导致跨会话串数据）。
            if (goalId !== '') {
              service.currentSessionId = goalId;
              service.sessions.set(goalId, Date.now());
            }
            // 轮次计数：二审节流用（同会话每 N 轮最多一次）。
            sessionRounds.set(goalId, (sessionRounds.get(goalId) ?? 0) + 1);
            if (GOAL_TOOL_NAMES.includes(toolName)) {
              // 自己的工具不拦（goal_declare 就是在写契约）；顺手把契约快照刷新一下
              void refreshContract(goalId);
              return undefined;
            }
            const action = actionFromExecution(execution);
            const contract = contracts.get(goalId) ?? null;
            if (!contract || contractIsEmpty(contract)) {
              // 快照冷 → 顺手异步补一次：下一次调用就能守了。
              void refreshContract(goalId);
              // ① 无契约硬闸：会改东西的动作 → 先声明目标再动手；只读动作照常放行。
              if (requireContract) {
                const gate = evaluateNoContract({ action });
                if (gate.verdict === 'hard') {
                  logger.warn?.(`[${name}] 无契约硬闸拦下 ${action.tool || '工具调用'}：${gate.rule}`);
                  return formatNoContractDenial(action);
                }
              }
              return undefined;
            }
            // ② 有契约 → 按 allow / deny 判越界。
            const verdict = evaluateAction({ contract, action });
            if (verdict.verdict === 'hard') {
              logger.warn?.(`[${name}] 漂移守卫拦下 ${action.tool || '工具调用'}：${verdict.rule}`);
              return formatDenial(verdict, action, contract);
            }
            if (verdict.verdict === 'soft') {
              const signal = {
                rule: verdict.rule,
                detail: verdict.detail,
                goalId,
                tool: action.tool,
                at: Date.now(),
              };
              service.softSignals.push(signal);
              logger.warn?.(`[${name}] 漂移软信号（不拦截，留给 LLM 二审）：${verdict.detail}`);
              // 交给模型做一次独立二审（只记录、不拦截；失败一律降级为 none）
              void runCritic(signal, contract);
            }
            return undefined;
          });
        } catch (err) {
          writeApplyDiagnostic(diagnosticDir, { stage: 'guard', error: err });
          logger.warn?.(`[${name}] 漂移守卫注册失败: ${err?.message ?? err}`);
          return;
        }
        if (typeof unregister === 'function' && typeof tctx?.effect === 'function') {
          tctx.effect(() => () => {
            try { unregister(); } catch { /* 注销失败不影响卸载 */ }
          }, 'dsh-goal-board: drift guard');
        }
      } catch (err) {
        writeApplyDiagnostic(diagnosticDir, { stage: 'guard', error: err });
        logger.warn?.(`[${name}] 漂移守卫挂载失败（工具照常可用）: ${err?.message ?? err}`);
      }
    });

    // ── 只读状态路由（给「目标」选项卡用） ────────────────────────────────────
    //
    // 面板要看当前会话的契约与台账，就有一条从浏览器回到宿主的只读通道。
    // 路由只认**当前会话**（service.currentSessionId，由上面的守卫记住），
    // 拿别的 id 来查一律 403 —— 不存在越权读别的会话目标这回事。
    //
    // ★ 注册**等 webServer 就绪**（registerStateRoute 内部走 ctx.inject(['webServer'], …)）：
    //   插件挂载那一刻 webServer 常常还没起来 —— 早期版本在这里同步取 webServer，
    //   取不到就放弃 → 路由从未注册 → 面板取状态拿到 404。
    //   现在返回 true 的含义是「已排上注册」，真正挂上与否由 webServer 的就绪时机决定。
    stage = 'state-route';
    const routeScheduled = registerStateRoute(ctx, {
      ledger,
      // 只回「宿主认识的会话」的数据；请求里的 sessionId 自带身份，
      // 路由自己还会核对返回的每一条都属于这个会话（同源校验）。
      isKnownSession: (sessionId) => service.sessions.has(sessionId),
      logger,
    });

    stage = 'done';
    logger.info?.(
      `[${name}] 已挂载（v${PLUGIN_VERSION}）：目标账本（端口：${port.kind}）、四个目标工具 `
      + `${GOAL_TOOL_NAMES.join(' / ')}、漂移守卫`
      + `${requireContract ? ' 与无契约硬闸' : ''}`
      + `${routeScheduled ? ' 与目标状态路由（等 webServer 就绪后挂上）' : ''}就绪；审批卡片仍未实现。`,
    );

    return service;
  } catch (err) {
    // ① 先留证据 → ② 再上报告警 → ③ 最后原样抛出（不静默吞掉：这次要的是根因）。
    writeApplyDiagnostic(diagnosticDir, { stage, error: err });
    const message = `[${name}] 挂载失败（stage=${stage}）：${err?.message ?? err}`;
    if (typeof logger?.error === 'function') logger.error(message);
    else logger.warn?.(message);
    throw err;
  }
}
