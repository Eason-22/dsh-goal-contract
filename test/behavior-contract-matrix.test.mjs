/**
 * ★★★ t195 机制二：**行为契约矩阵**（4 工具 × 13 动作 × 每条真实返回路径）。
 *
 * ★ 为什么要有这个文件：
 *   守卫原来是一把把**零散的尺**（13 动作输出校验 / 可见参数表 / goalId 声明 /
 *   短名守卫 / 旧词守卫……），每把只量一个面 ⇒ 「守卫绿着但没覆盖」反复出现
 *   （t171 的 nextStep 算对了却不进 render、t176 N3 的空会话看不见下一步，
 *   都是「那一把尺没量到这个面」）。
 *   ⇒ 这里改成**一张表驱动的矩阵**：每个格子都**真调**一次工具，然后一次性验四件事：
 *     ① 过输出 schema（含枚举）；
 *     ② 必带 goalId（输出契约里声明、返回值里带）；
 *     ③ render 里含**模型必需信息**（下一步 / 计数口径 / 豁免明细 / 失败原因）；
 *     ④ 模型可见文本**禁区**：短工具名 / 旧词 / 占位符冒充真证据。
 *   另加一条（堵「宿主只认 render」那类洞）：
 *     ⑤ **渲染 vs 数据**：返回对象里有、render 里没有的关键信息 ⇒ 除非**白名单逐条写明理由**，否则红。
 *
 * ★★★ 本文件**并入**了五把旧尺（旧的重复守卫已删，替代关系见 {@link ABSORBED}）：
 *   · 13 动作输出校验        → {@link MATRIX} 的 13 个动作都有格子 + 「覆盖」那条断言
 *   · 可见参数表双向一致    → 「M2 可见参数表 ↔ 实际校验表」那一节
 *   · goalId 声明           → 「M3 goalId」那一节 + 每格子的 goalId 断言
 *   · 短名守卫              → 「M4 文本禁区」那一节（源码扫描 + 运行时渲染两路）
 *   · 旧词守卫              → 「M5 文本禁区」那一节（源码扫描 + 运行时渲染两路）
 *
 * ★ 为什么矩阵**不替代** schema-guard.test.mjs：
 *   那份量的是**声明本身的质量**（关键字受不支持、严格节点多不多出键）——
 *   矩阵量的是**真实返回**（跑起来是什么样）。两个面，不是重复。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile, readdir } from 'node:fs/promises';

import {
    ASK_ACTION_KEYS,
    GOAL_ACTION_KEYS,
    MILESTONE_ACTION_KEYS,
    NOTE_ACTION_KEYS,
    buildGoalToolDefinitions,
} from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
// ★★★ t239 机制①：env 里要造出**未清欠账**（0.5.0 没有欠账写入口，夹具直接写账本 —— 见该模块说明）。
import { seedLegacyDebt } from './_legacy-debt.mjs';
import { EVIDENCE_SLOT_TOKENS } from '../src/accept-precheck.js';
// ★ 全仓唯一一份的 schema 校验（宿主怎么判，这里就怎么判）。
import { assertMatchesSchema } from './_schema-assert.mjs';
// ★★★ t218（F4）：每个工具**实际可能的 status 集合**（从源码算，不写死）。
import { toolStatusSets } from './_mechanism-scan.mjs';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/behavior-contract-matrix.test.mjs' });

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

/** 施工总纲 §4：4 个工具 × 14 个动作（0.5.3 起 goal 多一条 restart）。 */
const EXPECTED_SURFACE = Object.freeze({
    goal_lifecycle: ['declare', 'amend', 'complete', 'restart', 'status'],
    goal_milestone: ['add', 'accept', 'waive', 'list'],
    goal_note: ['add', 'list', 'settle'],
    goal_ask: ['ask', 'void'],
});

/** 每个工具「实际校验表」（= 动作 → 这一路认哪些键）。 */
const ACTION_KEY_TABLES = Object.freeze({
    goal_lifecycle: GOAL_ACTION_KEYS,
    goal_milestone: MILESTONE_ACTION_KEYS,
    goal_note: NOTE_ACTION_KEYS,
    goal_ask: ASK_ACTION_KEYS,
});

/**
 * 旧工具名（已下线）—— 模型可见文本里出现它们就是死路。
 * ★ 与「短名」分开：短名是 `goal` / `milestone` / `note` / `ask`（0.5.0 根本不存在），
 *   旧名是 `goal_item` / `goal_query` …（曾经存在、现在下线了）。
 */
const LEGACY_TOOL_NAMES = Object.freeze([
    'goal_claim', 'goal_contract', 'goal_item', 'goal_query', 'goal_todo',
    'goal_ack', 'goal_debts', 'goal_owe', 'goal_settle', 'goal_settle_queue',
    'goal_route', 'goal_amend', 'goal_accept', 'goal_round', 'goal_status',
    'goal_history', 'goal_contract_claim', 'goal_declare', 'goal_state', 'goal_complete',
]);

/** 0.5.0 的现行注册名（唯一真相在 src/tools.js 的注册表，这里抄一份给守卫用）。 */
const LIVE_TOOL_NAMES = Object.freeze(['goal_lifecycle', 'goal_milestone', 'goal_note', 'goal_ask']);

/** 不存在的短名。 */
const SHORT_NAMES = Object.freeze(['goal', 'milestone', 'note', 'ask']);

// ═══════════════════════════════════════════════════════════════════════════
// 一、**矩阵表**（表驱动：每个格子一行，声明这一格该怎么跑、该验什么）
// ═══════════════════════════════════════════════════════════════════════════

/**
 * 每一格：
 * - `id`     格子编号（`工具/动作/路径`）；
 * - `env`    这格要哪种环境（见 {@link makeEnv}）：
 *             'default'（批准通道开着 + 结算写入器写得下去）/
 *             'no-approval'（没批准）/
 *             'broken-read'（账本主读抛错）/
 *             'no-writer'（没注入结算写入器）；
 * - `setup`  前置调用（同一会话，按顺序真调）；
 * - `args`   这一格调什么；
 * - `expect` 这一格的期望：
 *             `status`（返回值里的 status；null = 这一格不检查）/
 *             `ok`（true / false / null = 不检查）/
 *             `goalId`（返回里带不带 goalId）/
 *             `critical`（关键信息：键 + render 必须匹配的正则）/
 *             `mustNot`（render 里不许出现的正则）。
 */
const MATRIX = [
    // ── goal_lifecycle ────────────────────────────────────────────────────
    {
        id: 'goal_lifecycle/declare/成功',
        tool: 'goal_lifecycle', action: 'declare', path: '成功', env: 'default',
        setup: [],
        args: {
            action: 'declare',
            objective: '把导出功能做完',
            milestones: [{ id: 'm1', title: '里程碑一', acceptance: [{ id: 'a1', claim: '第一条验收条目' }] }],
        },
        expect: {
            status: 'ok', ok: true,
            critical: [['message', /目标契约已声明/u], ['revision', /revision 1/u]],
            mustNot: [/验收条件/u],
        },
    },
    {
        id: 'goal_lifecycle/declare/拒绝·未知字段',
        tool: 'goal_lifecycle', action: 'declare', path: '拒绝·未知字段', env: 'default',
        setup: [],
        args: { action: 'declare', objective: '把导出功能做完', nope: 1 },
        expect: {
            status: 'error', ok: false,
            critical: [['message', /不接受这些字段/u]],
            mustNot: [/验收条件/u],
        },
    },
    {
        // ★★★ t194 的 F1 那一族：**判据挂里程碑层**（judge / checks）⇒ 当场被拒，不许静默丢。
        id: 'goal_lifecycle/declare/拒绝·判据挂里程碑层',
        tool: 'goal_lifecycle', action: 'declare', path: '拒绝·判据挂里程碑层', env: 'default',
        setup: [],
        args: {
            action: 'declare',
            objective: '把导出功能做完',
            milestones: [{ id: 'm1', title: '里程碑一', judge: 'model', checks: [] }],
        },
        expect: {
            status: 'error', ok: false,
            critical: [['message', /不认识的字段/u]],
            mustNot: [/验收条件/u],
        },
    },
    {
        id: 'goal_lifecycle/amend/成功',
        tool: 'goal_lifecycle', action: 'amend', path: '成功', env: 'default',
        setup: [['goal_lifecycle', {
            action: 'declare', objective: '把导出功能做完',
            milestones: [{ id: 'm1', title: '里程碑一', acceptance: [{ id: 'a1', claim: '第一条验收条目' }] }],
        }]],
        args: { action: 'amend', reason: '把目标措辞改准一点', objective: '把导出功能做完（措辞更准）' },
        expect: {
            status: 'ok', ok: true,
            critical: [['message', /目标契约已修订/u], ['revision', /revision 2/u]],
            mustNot: [/验收条件/u],
        },
    },
    {
        id: 'goal_lifecycle/amend/拒绝·理由太短',
        tool: 'goal_lifecycle', action: 'amend', path: '拒绝·理由太短', env: 'default',
        setup: [['goal_lifecycle', {
            action: 'declare', objective: '把导出功能做完',
            milestones: [{ id: 'm1', title: '里程碑一', acceptance: [{ id: 'a1', claim: '第一条验收条目' }] }],
        }]],
        args: { action: 'amend', reason: '短', objective: '换个说法' },
        expect: {
            status: 'error', ok: false,
            critical: [['message', /至少 8 个字符的理由/u]],
            mustNot: [/验收条件/u],
        },
    },
    {
        id: 'goal_lifecycle/complete/成功',
        tool: 'goal_lifecycle', action: 'complete', path: '成功', env: 'confirmed',
        setup: [
            ['goal_lifecycle', {
                action: 'declare', objective: '收尾那条路',
                milestones: [{ id: 'm1', title: '里程碑一', acceptance: [{ id: 'a1', claim: '第一条验收条目' }] }],
            }],
            ['goal_milestone', { action: 'accept', milestoneId: 'm1', acceptanceId: 'a1', evidence: 'node --version' }],
            // ★★★ t32（高-1）：没有确认通道只能「申请完成」（fail-closed）⇒ 先把申请挂出来，
            //   再由本格的 complete 带着「用户已点头」的答复真的收尾。
            ['goal_lifecycle', { action: 'complete', reason: '收尾：验收条目都判完了' }],
        ],
        args: { action: 'complete', reason: '收尾：验收条目都判完了' },
        expect: {
            status: 'ok', ok: true,
            critical: [['message', /目标已标记完成/u]],
            mustNot: [/验收条件/u],
        },
    },
    {
        id: 'goal_lifecycle/complete/拒绝·还有没判完的',
        tool: 'goal_lifecycle', action: 'complete', path: '拒绝·还有没判完的', env: 'default',
        setup: [['goal_lifecycle', {
            action: 'declare', objective: '收尾那条路',
            milestones: [{ id: 'm1', title: '里程碑一', acceptance: [{ id: 'a1', claim: '第一条验收条目' }] }],
        }]],
        args: { action: 'complete', reason: '想收尾但还有没判完的' },
        expect: {
            status: 'error', ok: false,
            critical: [['message', /这个目标还不能标完成/u]],
            mustNot: [/验收条件/u],
        },
    },
    {
        // ★★★ t239 机制①：**收尾 + 有未清欠账**这一格。
        //   ★ 为什么必须补：今天的回执字段不合契约事故，就是因为矩阵缺这一格 ——
        //     欠账闸那条拒绝回执（debts / openCount / message）没有任何一格里被真调过，
        //     「字段丢了 / 名字换了」矩阵看不见。
        //   ★ env='open-debt'：runCell 在账本里预置一条未清欠账（见 makeEnv 说明）。
        id: 'goal_lifecycle/complete/拒绝·有未清欠账',
        tool: 'goal_lifecycle', action: 'complete', path: '拒绝·有未清欠账', env: 'open-debt',
        setup: [['goal_lifecycle', {
            action: 'declare', objective: '收尾时还欠着账',
            milestones: [{ id: 'm1', title: '里程碑一', acceptance: [{ id: 'a1', claim: '第一条验收条目' }] }],
        }]],
        args: { action: 'complete', reason: '想收尾但还欠着账没清' },
        expect: {
            status: 'error', ok: false,
            // ★ 三个**契约字段**逐个钉：计数 / 明细 / 人话回执（欠账 id 也要看得见）。
            critical: [
                ['openCount', /还有 1 条欠账没清/u],
                ['debts', /还有 1 条欠账没清/u],
                ['message', /还有 1 条欠账没清/u],
            ],
            mustNot: [/验收条件/u],
        },
    },
    {
        // ★★★ 0.5.3（第二块）：**complete 只算「申请完成」** —— 还没有人答复 ⇒ 不是完成。
        //   ★ 这一格钉住那条**真实返回路径**（status='pending_confirmation'）。
        id: 'goal_lifecycle/complete/申请完成·等确认',
        tool: 'goal_lifecycle', action: 'complete', path: '申请完成·等确认', env: 'pending-confirm',
        setup: [
            ['goal_lifecycle', {
                action: 'declare', objective: '收尾那条路',
                milestones: [{ id: 'm1', title: '里程碑一', acceptance: [{ id: 'a1', claim: '第一条验收条目' }] }],
            }],
            ['goal_milestone', { action: 'accept', milestoneId: 'm1', acceptanceId: 'a1', evidence: 'node --version' }],
        ],
        args: { action: 'complete', reason: '收尾：验收条目都判完了' },
        expect: {
            status: 'pending_confirmation', ok: true,
            critical: [['message', /申请完成/u]],
            mustNot: [/验收条件/u],
        },
    },
    {
        // ★★★ 0.5.3（第二块）：**用户说还没完** ⇒ 目标继续进行中（没有完成记录）。
        // ★★★ 第五轮（R4-F3）：reject 也绑定「这一次申请」（答复时刻必须晚于最近一次申请）
        //   ⇒ 这一格先走一步「申请完成」（setup 里那次 complete），用户**之后**说「还没完」，
        //   这一格自己的 complete 才是「拒绝·用户说还没完」那条真实返回路径。
        id: 'goal_lifecycle/complete/拒绝·用户说还没完',
        tool: 'goal_lifecycle', action: 'complete', path: '拒绝·用户说还没完', env: 'declined',
        setup: [
            ['goal_lifecycle', {
                action: 'declare', objective: '收尾那条路',
                milestones: [{ id: 'm1', title: '里程碑一', acceptance: [{ id: 'a1', claim: '第一条验收条目' }] }],
            }],
            ['goal_milestone', { action: 'accept', milestoneId: 'm1', acceptanceId: 'a1', evidence: 'node --version' }],
            ['goal_lifecycle', { action: 'complete', reason: '第一次：申请完成（等用户确认）' }],
        ],
        args: { action: 'complete', reason: '收尾：验收条目都判完了' },
        expect: {
            status: 'completion_declined', ok: true,
            critical: [['message', /继续进行中/u]],
            mustNot: [/验收条件/u],
        },
    },
    {
        // ★★★ 0.5.3（第二块）：**恢复**（免用户确认；已打勾的进度一条不丢）。
        id: 'goal_lifecycle/restart/成功',
        tool: 'goal_lifecycle', action: 'restart', path: '成功', env: 'confirmed',
        setup: [
            ['goal_lifecycle', {
                action: 'declare', objective: '收尾那条路',
                milestones: [{ id: 'm1', title: '里程碑一', acceptance: [{ id: 'a1', claim: '第一条验收条目' }] }],
            }],
            ['goal_milestone', { action: 'accept', milestoneId: 'm1', acceptanceId: 'a1', evidence: 'node --version' }],
            // ★ 先收尾（t32 高-1：第一次申请完成；第二次带用户已点头的答复 ⇒ 真的完成），再恢复。
            ['goal_lifecycle', { action: 'complete', reason: '收尾：验收条目都判完了' }],
            ['goal_lifecycle', { action: 'complete', reason: '收尾：验收条目都判完了' }],
        ],
        args: { action: 'restart', reason: '还有活没干完，重新开工' },
        expect: {
            status: 'ok', ok: true,
            critical: [['message', /恢复为「进行中」/u]],
            mustNot: [/验收条件/u],
        },
    },
    {
        id: 'goal_lifecycle/status/成功',
        tool: 'goal_lifecycle', action: 'status', path: '成功', env: 'default',
        setup: [['goal_lifecycle', {
            action: 'declare', objective: '把导出功能做完',
            milestones: [{ id: 'm1', title: '里程碑一', acceptance: [{ id: 'a1', claim: '第一条验收条目' }] }],
        }]],
        args: { action: 'status' },
        expect: {
            status: null, ok: true,
            critical: [
                ['objective', /目标：把导出功能做完/u],
                ['doneCount', /完成度：0\/1（0%）/u],
                ['nextStep', /下一步：按里程碑往下做（0\/1）/u],
            ],
            mustNot: [/验收条件/u],
        },
    },
    {
        id: 'goal_lifecycle/status/成功·有豁免',
        tool: 'goal_lifecycle', action: 'status', path: '成功·有豁免', env: 'default',
        setup: [
            ['goal_lifecycle', {
                action: 'declare', objective: '把导出功能做完',
                milestones: [{ id: 'm1', title: '里程碑一', acceptance: [{ id: 'a1', claim: '第一条验收条目' }] }],
            }],
            ['goal_milestone', { action: 'accept', milestoneId: 'm1', acceptanceId: 'a1', evidence: 'node --version' }],
            ['goal_milestone', { action: 'add', title: '里程碑二', acceptance: [{ id: 'a2', claim: '第二条验收条目' }] }],
            ['goal_milestone', { action: 'waive', milestoneId: 'm2', acceptanceId: 'a2', reason: '这条标准本身有问题，显式豁免掉' }],
        ],
        args: { action: 'status' },
        expect: {
            status: null, ok: true,
            critical: [
                ['waivedCount', /其中 1 条已豁免/u],
                ['nextStep', /下一步：目标内容已做满，可以收尾/u],
            ],
            mustNot: [/验收条件/u],
        },
    },
    {
        id: 'goal_lifecycle/status/空会话',
        tool: 'goal_lifecycle', action: 'status', path: '空会话', env: 'default',
        setup: [],
        args: { action: 'status' },
        expect: {
            status: null, ok: true,
            critical: [
                ['message', /还没有目标契约/u],
                ['nextStep', /下一步：先声明目标契约/u],
            ],
            mustNot: [/验收条件/u],
        },
    },
    {
        id: 'goal_lifecycle/status/读失败',
        tool: 'goal_lifecycle', action: 'status', path: '读失败', env: 'broken-read',
        setup: [],
        args: { action: 'status' },
        expect: {
            status: null, ok: false,
            critical: [
                ['message', /账本读不出来/u],
                ['nextStep', /下一步：账本读不出来/u],
            ],
            mustNot: [/验收条件/u],
        },
    },
    // ── goal_milestone ────────────────────────────────────────────────────
    {
        id: 'goal_milestone/add/成功',
        tool: 'goal_milestone', action: 'add', path: '成功', env: 'default',
        setup: [['goal_lifecycle', {
            action: 'declare', objective: '把导出功能做完',
            milestones: [{ id: 'm1', title: '里程碑一', acceptance: [{ id: 'a1', claim: '第一条验收条目' }] }],
        }]],
        args: { action: 'add', title: '里程碑二', acceptance: [{ id: 'a2', claim: '第二条验收条目' }] },
        expect: {
            status: 'milestone_added', ok: true,
            critical: [
                ['message', /已新增里程碑/u],
                ['nextStep', /下一步：判这条里程碑下面的验收条目/u],
            ],
            mustNot: [/验收条件/u],
        },
    },
    {
        id: 'goal_milestone/add/拒绝·缺 title',
        tool: 'goal_milestone', action: 'add', path: '拒绝·缺 title', env: 'default',
        setup: [['goal_lifecycle', {
            action: 'declare', objective: '把导出功能做完',
            milestones: [{ id: 'm1', title: '里程碑一', acceptance: [{ id: 'a1', claim: '第一条验收条目' }] }],
        }]],
        args: { action: 'add' },
        expect: {
            status: 'error', ok: false,
            critical: [['message', /缺 title/u]],
            mustNot: [/验收条件/u],
        },
    },
    {
        // ★★★ B+C（2026-12-13 用户拍板）：**新增里程碑不再走宿主批准闸** ——
        //   这一格现在**必须成功**（没有批准也要落账）；删 / 改 / 降级的闸原样不动
        //   （下面「waive / 拒绝·没批准」那一格仍然要红）。
        id: 'goal_milestone/add/成功·没批准也落账',
        tool: 'goal_milestone', action: 'add', path: '成功·没批准也落账', env: 'no-approval',
        setup: [['goal_lifecycle', {
            action: 'declare', objective: '把导出功能做完',
            milestones: [{ id: 'm1', title: '里程碑一', acceptance: [{ id: 'a1', claim: '第一条验收条目' }] }],
        }]],
        args: { action: 'add', title: '里程碑二' },
        expect: {
            status: 'milestone_added', ok: true,
            critical: [
                ['message', /已新增里程碑/u],
                ['nextStep', /下一步：判这条里程碑下面的验收条目/u],
            ],
            mustNot: [/验收条件/u],
        },
    },
    {
        id: 'goal_milestone/accept/成功',
        tool: 'goal_milestone', action: 'accept', path: '成功', env: 'default',
        setup: [['goal_lifecycle', {
            action: 'declare', objective: '把导出功能做完',
            milestones: [{ id: 'm1', title: '里程碑一', acceptance: [{ id: 'a1', claim: '第一条验收条目' }] }],
        }]],
        args: { action: 'accept', milestoneId: 'm1', acceptanceId: 'a1', evidence: 'node --version' },
        expect: {
            status: 'ok', ok: true,
            critical: [['message', /已完成/u]],
            mustNot: [/验收条件/u],
        },
    },
    {
        id: 'goal_milestone/accept/拒绝·判据没通过',
        tool: 'goal_milestone', action: 'accept', path: '拒绝·判据没通过', env: 'default',
        setup: [['goal_lifecycle', {
            action: 'declare', objective: '把导出功能做完',
            milestones: [{
                id: 'm1', title: '里程碑一',
                acceptance: [{
                    id: 'a1', claim: '第一条验收条目', judge: 'machine',
                    checks: [{ id: 'c1', kind: 'command', command: 'node -e "process.exit(3)"', expect: { exit: 0 } }],
                }],
            }],
        }]],
        args: { action: 'accept', milestoneId: 'm1', acceptanceId: 'a1' },
        expect: {
            status: 'error', ok: false,
            critical: [['message', /没通过/u], ['failedCheckId', /【check c1】/u]],
            mustNot: [/验收条件/u],
        },
    },
    {
        id: 'goal_milestone/waive/成功',
        tool: 'goal_milestone', action: 'waive', path: '成功', env: 'default',
        setup: [
            ['goal_lifecycle', {
                action: 'declare', objective: '把导出功能做完',
                milestones: [{ id: 'm1', title: '里程碑一', acceptance: [{ id: 'a1', claim: '第一条验收条目' }] }],
            }],
            ['goal_milestone', { action: 'add', title: '里程碑二', acceptance: [{ id: 'a2', claim: '第二条验收条目' }] }],
        ],
        args: { action: 'waive', milestoneId: 'm2', acceptanceId: 'a2', reason: '这条标准本身有问题，显式豁免掉' },
        expect: {
            status: 'waived', ok: true,
            critical: [
                ['message', /已豁免/u],
                ['nextStep', /下一步：继续判其它验收条目/u],
            ],
            mustNot: [/验收条件/u],
        },
    },
    {
        id: 'goal_milestone/waive/拒绝·没批准',
        tool: 'goal_milestone', action: 'waive', path: '拒绝·没批准', env: 'no-approval',
        setup: [['goal_lifecycle', {
            action: 'declare', objective: '把导出功能做完',
            milestones: [{ id: 'm1', title: '里程碑一', acceptance: [{ id: 'a1', claim: '第一条验收条目' }] }],
        }]],
        args: { action: 'waive', milestoneId: 'm1', acceptanceId: 'a1', reason: '这条标准本身有问题，显式豁免掉' },
        expect: {
            status: 'error', ok: false,
            critical: [['message', /用户点头/u]],
            mustNot: [/验收条件/u],
        },
    },
    {
        id: 'goal_milestone/list/成功',
        tool: 'goal_milestone', action: 'list', path: '成功', env: 'default',
        setup: [['goal_lifecycle', {
            action: 'declare', objective: '把导出功能做完',
            milestones: [{ id: 'm1', title: '里程碑一', acceptance: [{ id: 'a1', claim: '第一条验收条目' }] }],
        }]],
        args: { action: 'list' },
        expect: {
            status: 'listed', ok: true,
            critical: [
                ['message', /里程碑 1 条/u],
                ['nextStep', /下一步：还有 1 条验收条目没判/u],
            ],
            mustNot: [/验收条件/u],
        },
    },
    {
        id: 'goal_milestone/list/拒绝·没有契约',
        tool: 'goal_milestone', action: 'list', path: '拒绝·没有契约', env: 'default',
        setup: [],
        args: { action: 'list' },
        expect: {
            status: 'error', ok: false,
            critical: [['message', /还没有目标契约/u]],
            mustNot: [/验收条件/u],
        },
    },
    // ── goal_note ─────────────────────────────────────────────────────────
    {
        id: 'goal_note/add/成功',
        tool: 'goal_note', action: 'add', path: '成功', env: 'default',
        setup: [],
        args: { action: 'add', text: '顺手把 README 也更新一下', cue: { keywords: ['README'] } },
        expect: {
            status: 'note_added', ok: true,
            critical: [['message', /已记一条未完结事项/u]],
            mustNot: [/验收条件/u],
        },
    },
    {
        id: 'goal_note/add/拒绝·缺线索',
        tool: 'goal_note', action: 'add', path: '拒绝·缺线索', env: 'default',
        setup: [],
        args: { action: 'add', text: '没有线索的一条' },
        expect: {
            status: 'error', ok: false,
            critical: [['message', /至少一个线索/u]],
            mustNot: [/验收条件/u],
        },
    },
    {
        id: 'goal_note/list/成功',
        tool: 'goal_note', action: 'list', path: '成功', env: 'default',
        setup: [['goal_note', { action: 'add', text: '一条未完结事项', cue: { keywords: ['README'] } }]],
        args: { action: 'list' },
        expect: {
            status: 'ok', ok: true,
            critical: [['message', /未完结事项 1 条/u]],
            mustNot: [/验收条件/u],
        },
    },
    {
        id: 'goal_note/list/空',
        tool: 'goal_note', action: 'list', path: '空', env: 'default',
        setup: [],
        args: { action: 'list' },
        expect: {
            status: 'ok', ok: true,
            critical: [['message', /未完结事项 0 条/u]],
            mustNot: [/验收条件/u],
        },
    },
    {
        id: 'goal_note/settle/成功',
        tool: 'goal_note', action: 'settle', path: '成功', env: 'default',
        setup: [['goal_note', { action: 'add', text: '一条未完结事项', cue: { keywords: ['README'] } }]],
        args: { action: 'settle', id: '$noteId', status: 'done', reason: '已经做完了，不用再追' },
        expect: {
            status: 'ok', ok: true,
            critical: [['message', /未结 0 条/u]],
            mustNot: [/验收条件/u],
        },
    },
    {
        id: 'goal_note/settle/拒绝·没有这条',
        tool: 'goal_note', action: 'settle', path: '拒绝·没有这条', env: 'default',
        setup: [],
        args: { action: 'settle', id: 'note-does-not-exist', status: 'done', reason: '销一条不存在的' },
        expect: {
            status: 'error', ok: false,
            critical: [['message', /没有 id 为/u]],
            mustNot: [/验收条件/u],
        },
    },
    // ── goal_ask ──────────────────────────────────────────────────────────
    {
        id: 'goal_ask/ask/成功',
        tool: 'goal_ask', action: 'ask', path: '成功', env: 'default',
        setup: [],
        args: { action: 'ask', questions: [{ id: 'q1', question: '这次按哪个口径做？', options: [{ label: 'A', description: '甲' }] }] },
        expect: {
            status: 'pending', ok: true,
            critical: [['status', /问题已挂起/u]],
            mustNot: [/验收条件/u],
        },
    },
    {
        id: 'goal_ask/ask/拒绝·一条问题都没给',
        tool: 'goal_ask', action: 'ask', path: '拒绝·一条问题都没给', env: 'default',
        setup: [],
        args: { action: 'ask', questions: [] },
        expect: {
            status: 'rejected', ok: null,
            critical: [['status', /问题没挂上/u]],
            mustNot: [/验收条件/u],
        },
    },
    {
        id: 'goal_ask/void/成功',
        tool: 'goal_ask', action: 'void', path: '成功', env: 'default',
        setup: [['goal_ask', { action: 'ask', questions: [{ id: 'q1', question: '这次按哪个口径做？', options: [{ label: 'A', description: '甲' }] }] }]],
        args: { action: 'void', voidCallIds: ['$callId'] },
        expect: {
            status: 'voided', ok: null,
            critical: [['status', /已作废/u]],
            mustNot: [/验收条件/u],
        },
    },
    {
        id: 'goal_ask/void/拒绝·没写进结算',
        tool: 'goal_ask', action: 'void', path: '拒绝·没写进结算', env: 'no-writer',
        setup: [],
        args: { action: 'void', voidCallIds: ['call-nope'] },
        expect: {
            status: 'rejected', ok: null,
            critical: [['status', /作废\*\*没有落账\*\*/u]],
            mustNot: [/验收条件/u],
        },
    },
    // ★★★ t206：**这两格是「枚举冲突」那一类 bug 唯一的兜底** ——
    //   以前矩阵没有「分发层失败」的格子 ⇒ `status:'error'` 不在 ask 的枚举里这件事
    //   永远测不出来（矩阵全绿，宿主真机会判 invalid output）。
    {
        id: 'goal_ask/ask/拒绝·未知字段',
        tool: 'goal_ask', action: 'ask', path: '拒绝·未知字段', env: 'default',
        setup: [],
        args: { action: 'ask', questions: [{ id: 'q1', question: '这次按哪个口径做？' }], foo: 'bar' },
        expect: {
            // ★ 分发层拒绝 = `status:'error'`（与另外三个工具同一口径，见 src/tools.js 的说明）。
            status: 'error', ok: false,
            critical: [['message', /不接受这些字段/u]],
            mustNot: [/验收条件/u],
        },
    },
    {
        id: 'goal_ask/ask/拒绝·非法 action',
        tool: 'goal_ask', action: 'nope', path: '拒绝·非法 action', env: 'default',
        setup: [],
        args: { action: 'nope' },
        expect: {
            status: 'error', ok: false,
            critical: [['message', /action 只能是/u]],
            mustNot: [/验收条件/u],
        },
    },
];

/**
 * ★★★ t206（机制）：**「这一格要不要带 goalId」只由一条规则派生**。
 *
 * ★ 为什么要有（今天这轮的病根）：
 *   矩阵原来让**每一格手写** `expect.goalId`，于是 status×4 + ask×4 全写了 `false` ——
 *   而 `false` 的**真实原因**是「实现忘了带」，不是「这条路径不该带」。
 *   ⇒ 矩阵**绿着**（它要求不许带），与文件头「必带 goalId」自相矛盾，bug 被编码成期望。
 *
 * ★ 现在的口径（唯一一条）：
 *   **默认每一格都必带 goalId**（目标永远跟会话走，它是审计事实）；
 *   确实不该带的格子，只能登记进 {@link GOALID_FALSE_WHITELIST} 并逐条写清理由 ——
 *   白名单是**封闭**的：每条都要有 `cell` + `why`（≥8 字），cell 必须真实存在、不许重复。
 *
 * ★ 变异守卫（见下面的用例）：格子对象里再出现 `expect.goalId` ⇒ 必红；
 *   白名单条目缺理由 / 指向不存在的格子 / 重复 ⇒ 必红。
 */
const GOALID_FALSE_WHITELIST = [
    // （空：4 工具 13 动作的**每一条**真实返回路径都带 goalId —— 本轮的修法就是让这句话成立）
];

/**
 * 这一格期望的 goalId（**单一规则**：默认 true，白名单逐条豁免）。
 *
 * @param {string} cellId 格子编号。
 * @returns {boolean} true = 必带；false = 不该带（只有白名单里的才可能）。
 */
function expectedGoalIdOf(cellId) {
    return !GOALID_FALSE_WHITELIST.some((one) => one.cell === cellId);
}

/**
 * ★ 「渲染 vs 数据」的白名单：**返回对象里有、但 render 里没有**的关键信息，
 *   逐条写明为什么（没有理由 ⇒ 矩阵红）。
 *
 * ★ 白名单是**封闭**的：新增一条 ⇒ 必须同时写清理由；
 *   少一条（旧的理由已经不成立）⇒ 矩阵红（那条白名单自己会被判「已失效」）。
 */
/**
 * ★★★ t206：**这些键永远不该进渲染文本**（键级规则，一条口径）。
 *
 * ★ 为什么把它们从「逐格白名单」里提出来：
 *   30 个格子各写了一条 `goalId` 白名单，理由**逐字相同**（「会话 id 是审计事实」）——
 *   那不是 30 个决定，是**一个**决定被抄了 30 遍（§14「一处口径只有一种说法」）。
 *   ⇒ 现在按**键**登记一次：每格出现的 goalId 都按这一条放行。
 *   ★ 这不是放松：**只有列在这里的键**才放行，而且每条必须写清理由（≥8 字，下面有用例）。
 *     别的键「返回里有、render 里没有」照样红。
 */
const RENDER_NEVER_KEYS = [
    {
        key: 'goalId',
        why: '会话 id 是审计事实（目标永远跟会话走）：模型不需要在渲染文本里读它，返回值里带着就够',
    },
];

const RENDER_WHITELIST = [
    { cell: 'goal_lifecycle/declare/成功', key: 'kind', why: '账本条目类型：render 已用中文说明这一档（枚举字面量不必出现在文本里）' },
    { cell: 'goal_lifecycle/amend/成功', key: 'kind', why: '账本条目类型：render 已用中文说明这一档（枚举字面量不必出现在文本里）' },
    { cell: 'goal_lifecycle/complete/成功', key: 'kind', why: '账本条目类型：render 已用中文说明这一档（枚举字面量不必出现在文本里）' },
    { cell: 'goal_lifecycle/complete/成功', key: 'state', why: '收尾后的状态名：render 已用「目标已标记完成」表达' },
    // ★★★ 0.5.3（第二块）：申请完成 / 用户说还没完 / 恢复 —— 三格的状态名与条目类型
    //   同样由 render 的中文表达（枚举字面量不必出现在文本里）。
    { cell: 'goal_lifecycle/complete/申请完成·等确认', key: 'kind', why: '账本条目类型：render 已用中文说明这一档（枚举字面量不必出现在文本里）' },
    { cell: 'goal_lifecycle/complete/申请完成·等确认', key: 'state', why: '申请完成时目标仍是「进行中」：render 已用中文说明' },
    { cell: 'goal_lifecycle/complete/拒绝·用户说还没完', key: 'kind', why: '账本条目类型：render 已用中文说明这一档（枚举字面量不必出现在文本里）' },
    { cell: 'goal_lifecycle/complete/拒绝·用户说还没完', key: 'state', why: '用户说还没完时目标仍是「进行中」：render 已用中文说明' },
    { cell: 'goal_lifecycle/restart/成功', key: 'kind', why: '账本条目类型：render 已用中文说明这一档（枚举字面量不必出现在文本里）' },
    { cell: 'goal_lifecycle/restart/成功', key: 'state', why: '恢复后目标是「进行中」：render 已用「目标已恢复为「进行中」」表达' },
    { cell: 'goal_lifecycle/status/成功', key: 'message', why: 'render 把 message 拆成分行口径（完成度 / 明细 / 下一步），不是逐字照抄' },
    { cell: 'goal_lifecycle/status/成功', key: 'doneBasis', why: '计数口径的**说明**：render 的完成度行只给数字，口径说明在 message 里' },
    { cell: 'goal_lifecycle/status/成功', key: 'percentBasis', why: '百分比口径说明：与 doneBasis 同理，只在 message 里' },
    { cell: 'goal_lifecycle/status/成功·有豁免', key: 'message', why: 'render 把 message 拆成分行口径（完成度 / 明细 / 下一步），不是逐字照抄' },
    { cell: 'goal_lifecycle/status/成功·有豁免', key: 'doneBasis', why: '计数口径的**说明**：render 的完成度行只给数字，口径说明在 message 里' },
    { cell: 'goal_lifecycle/status/成功·有豁免', key: 'percentBasis', why: '百分比口径说明：与 doneBasis 同理，只在 message 里' },
    { cell: 'goal_lifecycle/status/空会话', key: 'message', why: 'render 把 message 拆成分行口径（完成度 / 明细 / 下一步），不是逐字照抄' },
    { cell: 'goal_lifecycle/status/读失败', key: 'ledgerHealth', why: '账本健康度枚举：render 用「账本读不出来」表达这一档（枚举字面量不必出现在文本里）' },
    { cell: 'goal_milestone/add/成功', key: 'acceptanceIds', why: '验收条目 id 是模型**自己传进去的**（add 时就写明了 id）⇒ render 回条数与里程碑 id 就够' },
    { cell: 'goal_milestone/accept/成功', key: 'kind', why: '账本条目类型：render 已用中文说明这一档（枚举字面量不必出现在文本里）' },
    { cell: 'goal_milestone/accept/成功', key: 'evidence', why: '证据原文：render 只给退出码与执行目录，原始输出在结构化字段里（模型可按字段读）' },
    { cell: 'goal_note/add/成功', key: 'noteStatus', why: 'note 状态：render 用「已记一条未完结事项」/「已销掉这一条」表达' },
    { cell: 'goal_note/add/成功', key: 'noteText', why: 'note 正文：render 用「（编号）」表达，正文在 notes 列表里（模型要正文时去 list）' },
    { cell: 'goal_note/settle/成功', key: 'noteStatus', why: 'note 状态：render 用「已记一条未完结事项」/「已销掉这一条」表达' },
    { cell: 'goal_note/settle/成功', key: 'noteText', why: 'note 正文：render 用「（编号）」表达，正文在 notes 列表里（模型要正文时去 list）' },
];
/**
 * ★ 旧守卫被矩阵里的哪一条取代（**只留一处真相**的对照表）。
 *   —— 这张表就是「删掉旧守卫时逐条说明」的正式载体。
 */
const ABSORBED = Object.freeze([
    {
        old: 'test/tool-registry.test.mjs · 「★ t135：13 个动作的真实返回逐个过输出 schema 校验」',
        now: '本文件「矩阵」那一节（13 个动作每个都有格子，逐格过 output.schema）',
        why: '矩阵的格子表**包含**这 13 个动作（覆盖断言钉死），且每格还多验了 status/goalId/render ⇒ 旧守卫是矩阵的**子集**。',
    },
    {
        old: 'test/tool-registry.test.mjs · 「★ t135 反证：声明退回旧枚举 ⇒ 必红」',
        now: '本文件「F1 反证」那一节（把矩阵的格子变异成坏的 ⇒ 矩阵必须报出来）',
        why: '反证的**对象**从「某一条声明」换成「矩阵自己」——矩阵红才算守得住。',
    },
    {
        old: 'test/tool-registry.test.mjs · 「★★★ t140：可见参数表 ↔ 实际校验表 双向一致」',
        now: '本文件「M2 可见参数表 ↔ 实际校验表」那一节',
        why: '同一张 ACTION_KEY_TABLES、同一套双向比对，搬进矩阵文件 ⇒ 只有一处真相。',
    },
    {
        old: 'test/tool-registry.test.mjs · 「★★ t140：四处具体的缺口被钉死」',
        now: '本文件「M2」那一节的「必须存在」清单（acceptance / approvedBy / kind / debtStatus / sessionId）',
        why: '它是双向一致的**子集**（缺任何一个键，双向一致那道就红）⇒ 不用单独立一条。',
    },
    {
        old: 'test/tool-registry.test.mjs · 「★★ t140 反证：把 acceptance 从可见表拿掉 ⇒ 必红」',
        now: '本文件「M2」那一节末尾的反证（同一套比对，两个方向的变异都要红）',
        why: '变异逻辑与判据一字未改，位置搬进矩阵文件。',
    },
    {
        old: 'test/tools.test.mjs · 「★★★ t191 R4：四个工具的输出 schema 都声明 goalId，输入参数里仍然不许出现」',
        now: '本文件「M3 goalId」那一节（+ 每个格子对返回值的 goalId 断言）',
        why: '矩阵除了查 schema 声明，还查**返回值里到底带没带** goalId ⇒ 比旧守卫多一层。',
    },
    {
        old: 'test/goal-tool-name-guard.test.mjs（整份：短名守卫 + 伪入口两种形态 + 它们的反证）',
        now: '本文件「M4 文本禁区」那一节（源码扫描搬进来 + **新增**运行时渲染扫描）',
        why: '旧守卫只扫源码；矩阵**多扫一层**：每一格真调出来的 render 文本也要过同一套禁区 ⇒ 覆盖从「写的时候」扩到「跑出来的时候」。',
    },
    {
        old: 'test/tools.test.mjs · 「★★★ t191 N2（扩·含反证）：全 src 的活文案里「验收条件」0 处」',
        now: '本文件「M5 文本禁区」那一节（源码扫描搬进来 + **新增**运行时渲染扫描）',
        why: '同上：旧守卫只扫源码字面量；矩阵多扫运行时渲染文本。',
    },
]);

// ═══════════════════════════════════════════════════════════════════════════
// 二、跑矩阵的环境
// ═══════════════════════════════════════════════════════════════════════════

/**
 * ★ 造一套运行环境（内存账本 —— 不碰盘）。
 *
 * ★★★ t239：env 档位新增 `'open-debt'` —— **默认环境 + 账本里预置一条未清欠账**
 *   （由 {@link runCell} 在本格会话下写一条 kind='owe' 事件；0.5.0 没有欠账写入口，
 *   夹具直接写账本是该夹具模块已登记的合法用法）。
 *
 * @param {'default'|'no-approval'|'broken-read'|'no-writer'|'open-debt'} kind 环境档位。
 */
function makeEnv(kind) {
    const ledger = createLedger(memoryLedgerPort());
    if (kind === 'broken-read') {
        // 账本主读抛错 ⇒ 走「读失败」那条真实返回路径。
        const broken = Object.create(ledger);
        Object.defineProperty(broken, 'read', { value: async () => { throw new Error('disk down'); } });
        const defs = buildGoalToolDefinitions({
            ledger: broken,
            downgradeApproved: async () => true,
            userSpokeAtLookup: () => Date.now(),
            appendPendingSettle: () => true,
        });
        return { defs, byName: new Map(defs.map((one) => [one.name, one])), ledger: broken };
    }
    const defs = buildGoalToolDefinitions({
        ledger,
        // 宿主记录的批准通道（面板点了 / 闸问过之后用户本人发过话）。
        downgradeApproved: async () => (kind !== 'no-approval'),
        userSpokeAtLookup: () => (kind === 'no-approval' ? 0 : Date.now()),
        // 结算写入器：'no-writer' 那一档**不注入** ⇒ 走「作废没有落账」那条路。
        ...(kind === 'no-writer' ? {} : { appendPendingSettle: () => true }),
        // ★★★ 0.5.3（第二块）：**「完成确认」通道**的三档（0.5.3 起 complete 只算「申请完成」）。
        //   · 'pending-confirm' —— 还没有人答复 ⇒ 只发起申请（目标仍在进行中）；
        //   · 'declined'        —— 用户说还没完 ⇒ 目标继续进行中；
        //   · 'confirmed'       —— 用户点头了 ⇒ 真的收尾。
        //   ★ 别的档位**不注入**这条通道 ⇒ fail-closed：只能申请完成、目标先挂着等你（t32 高-1 起不再直接结案）。
        ...(['pending-confirm', 'declined', 'confirmed'].includes(kind)
            ? {
                // ★★★ 第五轮（R4-F3）：approve / reject 都要晚于最近一次申请才作数 ⇒ 这里的答复时刻取
                //   「现在 + 60 秒」（表示用户是在申请挂出之后才说的；同毫秒会被严格 `>` 判成「申请之前」）。
                confirmCompletion: async () => (kind === 'confirmed'
                    ? { confirmed: true, rejected: false, at: Date.now() + 60_000, quote: '完成了', question: '要收尾吗？' }
                    : (kind === 'declined'
                        ? { confirmed: false, rejected: true, at: Date.now() + 60_000, quote: '还没完', question: '要收尾吗？' }
                        : { confirmed: false, rejected: false, at: 0, quote: '', question: '' })),
            }
            : {}),
    });
    return { defs, byName: new Map(defs.map((one) => [one.name, one])), ledger };
}

/** 跑一格：先 setup 再调，返回 { value, rendered, tool }。 */
async function runCell(cell) {
    const goalId = `t195-${cell.id.replace(/[^\w一-龥]+/gu, '-')}`;
    const { byName, ledger } = makeEnv(cell.env);
    // ★★★ t239 机制①：'open-debt' 这一档在**本格会话**账本里预置一条未清欠账。
    //   ★ 必须在 setup（declare）之前写：declared 之后才不会撞「目标不存在」。
    if (cell.env === 'open-debt') {
        await seedLegacyDebt(ledger, goalId, {
            type: 'promise',
            content: '把导出的边界补上',
            evidence: 'docs/export.md',
        });
    }
    const tool = byName.get(cell.tool);
    assert.ok(tool, `★ 工具「${cell.tool}」必须在注册表里`);
    const exec = { agent: { session: { id: goalId } }, callId: 'call-t195' };
    let last = null;
    for (const [name, args] of (cell.setup ?? [])) {
        last = await byName.get(name).execute(args, exec);
    }
    // ★ 有些 id 是**运行时生成**的（note 的编号、挂起问题的调用 id）——
    //   矩阵里用 `$noteId` / `$callId` 占位，setup 的返回值替上去（不许写死一个假 id）。
    const subst = (value) => {
        if (value === '$noteId') return String(last?.noteId ?? '');
        if (value === '$callId') return String(last?.callId ?? '');
        if (Array.isArray(value)) return value.map(subst);
        if (value && typeof value === 'object') {
            const out = {};
            for (const [key, one] of Object.entries(value)) out[key] = subst(one);
            return out;
        }
        return value;
    };
    const value = await tool.execute(subst(cell.args), exec);
    const rendered = tool.output.render({}, value).map((one) => one.text).join('\n');
    return { value, rendered, tool, exec };
}

// ═══════════════════════════════════════════════════════════════════════════
// 三、文本禁区（短名 / 旧工具名 / 旧词 / 占位符冒充真证据）
// ═══════════════════════════════════════════════════════════════════════════

/** 检测 ①：调用形状 —— `短名(` 后面紧跟 `{` 或 `action`。 */
const CALL_SHAPE = /(?<![\w-])(goal|milestone|note|ask)\s*\(\s*(?:\{|action\b)/g;
/**
 * 检测 ②：短名后面紧跟「工具 / 入口 / description」这类工具语境词。
 *
 * ★ 为什么**不含「参数」**：那一条会把**参数名**当成工具名 ——
 *   「带 milestone = 只标那一个」「不用带 milestone 参数」说的都是**字段**，
 *   不是工具 ⇒ 那是误报。
 *   真正的「拿短名当工具用」（用/调 milestone 勾上）由检测 ③ 抓（那条更准）。
 */
const SHORT_NAME = /(?<![\w-])(goal|milestone|note|ask)(?![\w-])/g;
const TOOL_CONTEXT = /(?:工具|入口|description)/;
/**
 * ★★ 2026-12-15（t17）：四条主描述换成英文确认稿之后，goal / milestone / note / ask 是**普通英文词**
 *   （"a milestone", "a goal", "a note"）—— 不是把短名当工具名用。
 *   ⇒ 「短名后面跟着工具语境」这条只在**中文提示词语境**里判（文本里有中文才判）；
 *     纯英文文本不按这条误报。真·伪入口（短名调用形状 / 注册名.动作 / 中文动词+短名）
 *     仍三种语言都抓（CALL_SHAPE / DOTTED_ACTION / VERB_SHORT_NAME 一条都没动）。
 */
const CJK_CHAR = /[\u3400-\u9fff]/u;
/** 检测 ③：中文动词 + 短名（「用 milestone 勾上」这种拿它当工具用的写法）。 */
const VERB_SHORT_NAME = /(?:用|调|调用|走|改用|请用|换成)\s*[`'"]?(goal|milestone|note|ask)(?![\w-])/g;
/** 检测 ④：注册名 + 点号 + 动作名（`goal_note.list` 这种伪入口）。 */
const DOTTED_ACTION = /\b(?:goal_lifecycle|goal_milestone|goal_note|goal_ask)\.(?:add|accept|waive|list|settle|ask|void|declare|amend|complete|status)\b/g;
/** 旧词：0.5.0 的模型是「里程碑 → 验收条目」，「验收条件」是老词。 */
const OLD_WORD = '验收条件';

/**
 * 这个短名**不是工具名**吗？（两个合法形态）
 *
 * @param {string} text 整段文本。
 * @param {number} index 命中位置。
 * @param {number} len 命中长度。
 * @returns {boolean} true = 不是工具名（键声明 / 动作值）。
 */
function isLegitimateShortName(text, index, len) {
    // ① 键声明：`note: { type: 'string' … }` —— 那是**参数名**。
    if (text[index + len] === ':') return true;
    // ② 动作值：`action:"ask"` —— 那是**动作名**（goal_ask 的那个动作）。
    if (/action\s*:\s*["'`]?$/u.test(text.slice(Math.max(0, index - 12), index))) return true;
    return false;
}

/**
 * 扫一段**模型可见文本**，返回命中（空数组 = 干净）。
 *
 * @param {string} text 模型看得见的文本（render 产物 / 工具说明 / 参数说明）。
 * @param {string} where 位置说明（报错了要知道是哪一块）。
 * @returns {{where: string, why: string, text: string}[]} 命中位置
 */
function findTextZoneHits(text, where) {
    const hits = [];
    for (const m of text.matchAll(CALL_SHAPE)) {
        hits.push({ where, why: `调用形状「${m[0].trim()}」`, text: m[0].trim() });
    }
    for (const m of text.matchAll(SHORT_NAME)) {
        if (isLegitimateShortName(text, m.index, m[0].length)) continue;
        // ★ t17：英文稿里短名是普通英文词 ⇒ 纯英文文本不走这条中文语境的「短名+工具语境」判据。
        if (!CJK_CHAR.test(text)) continue;
        const after = text.slice(m.index + m[0].length).replace(/^[`'"“”\s]{0,3}/u, '');
        if (TOOL_CONTEXT.test(after)) {
            hits.push({ where, why: `短工具名「${m[0]}」后面跟着工具语境`, text: m[0] });
        }
    }
    for (const m of text.matchAll(VERB_SHORT_NAME)) {
        hits.push({ where, why: `中文动词 + 短名「${m[0].trim()}」`, text: m[0].trim() });
    }
    for (const m of text.matchAll(DOTTED_ACTION)) {
        hits.push({ where, why: `注册名 + 点号 + 动作「${m[0]}」`, text: m[0] });
    }
    for (const m of text.matchAll(/\b(?:goal_claim|goal_contract|goal_item|goal_query|goal_todo|goal_ack|goal_debts|goal_owe|goal_settle|goal_settle_queue|goal_route|goal_amend|goal_accept|goal_round|goal_status|goal_history|goal_contract_claim|goal_declare|goal_state|goal_complete)\b/g)) {
        hits.push({ where, why: `已下线的工具名「${m[0]}」`, text: m[0] });
    }
    if (text.includes(OLD_WORD)) {
        hits.push({ where, why: `旧词「${OLD_WORD}」（0.5.0 的模型是「里程碑 → 验收条目」）`, text: OLD_WORD });
    }
    return hits;
}

// ═══════════════════════════════════════════════════════════════════════════
// 四、矩阵本体
// ═══════════════════════════════════════════════════════════════════════════

/**
 * 一格回执的**契约判据**（矩阵每一格都走这一份）。
 *
 * ★★★ t239：从矩阵循环里抽出来 —— 这样「回执字段不合契约」的变异可以拿**同一份判据**做反证
 *   （见下面的 t239 反证用例）。抽出来零改判定条件，只是让它可被直接调用。
 *
 * @param {object} cell 矩阵格子。
 * @param {{value: object, rendered: string, tool: object}} run runCell 的返回值。
 */
function assertCellContract(cell, { value, rendered, tool }) {
    const at = `矩阵格子 ${cell.id}`;
    // ① 过输出 schema（含枚举）—— 宿主判废的错当场红。
    const schema = tool.output?.schema;
    assert.ok(schema, `★ ${cell.tool} 必须声明 output.schema（没声明＝宿主无从校验）`);
    assertMatchesSchema(value, schema, at);
    // 期望的 status / ok。
    if (cell.expect.status !== null) {
        assert.equal(value?.status ?? null, cell.expect.status,
            `${at}：status 必须是 ${JSON.stringify(cell.expect.status)}（实际 ${JSON.stringify(value?.status ?? null)}）`);
    }
    if (cell.expect.ok !== null) {
        assert.equal(value?.ok ?? null, cell.expect.ok,
            `${at}：ok 必须是 ${JSON.stringify(cell.expect.ok)}（实际 ${JSON.stringify(value?.ok ?? null)}）`);
    }
    // ② goalId：**期望由一条规则派生**（默认全部必带；只有白名单逐条写理由才能免）。
    //   ★★★ t206：以前每一格手写 `goalId: false` —— 于是「返回里没带 goalId」这个 **bug**
    //     被**编码成了期望**（矩阵绿着，因为它要求「不许带」），与文件头「必带 goalId」自相矛盾。
    //   ⇒ 现在格子对象里**不许**再出现 goalId；期望一律走 expectedGoalIdOf(cell.id)。
    //     「这一格确实不该带」只能进 GOALID_FALSE_WHITELIST 并逐条写理由。
    const expectGoalId = expectedGoalIdOf(cell.id);
    const hasGoalId = Object.prototype.hasOwnProperty.call(value ?? {}, 'goalId');
    assert.equal(hasGoalId, expectGoalId,
        `${at}：goalId ${expectGoalId ? '必须' : '不该'}出现在返回值里（实际：${JSON.stringify(value?.goalId ?? null)}）`);
    if (expectGoalId) {
        // ★ 不止「有那个键」：值也得是这一格的真会话 id（空串 / 别的会话都不算）。
        assert.equal(typeof value?.goalId, 'string', `${at}：goalId 必须是字符串（实际 ${typeof value?.goalId}）`);
        assert.notEqual(String(value.goalId).trim(), '', `${at}：goalId 不许是空串`);
    }
    // ③ render 完备性：关键信息必须在渲染文本里看得见。
    for (const [key, match] of (cell.expect.critical ?? [])) {
        assert.ok(Object.prototype.hasOwnProperty.call(value ?? {}, key),
            `${at}：返回里必须有 ${key}（矩阵要验的关键信息键）`);
        assert.match(rendered, match,
            `${at}：render 里必须看得见 ${key}（模型要读的就是这段文本）—— 实际渲染：\n${rendered}`);
    }
    // ④ 文本禁区：这一格的渲染文本不许出现短名 / 旧工具名 / 旧词。
    const zoneHits = findTextZoneHits(rendered, `${cell.id} · render`);
    assert.deepEqual(zoneHits, [],
        `${at}：渲染文本里出现了模型可见面的**死路**（短工具名 / 旧工具名 / 旧词）：\n`
        + zoneHits.map((one) => `  ${one.where} → ${one.why}：${one.text}`).join('\n'));
    // 占位符不许冒充真证据：返回值里的 evidence 不能是占位符本身。
    if (Object.prototype.hasOwnProperty.call(value ?? {}, 'evidence')) {
        assert.ok(!EVIDENCE_SLOT_TOKENS.includes(String(value.evidence)),
            `${at}：evidence 不许是占位符本身（那是模板，不是真证据）：${String(value.evidence)}`);
    }
}

test('★★★ t195：行为契约矩阵（4 工具 × 13 动作 × 每条真实返回路径，逐格真调）', async () => {
    const cells = [];
    for (const cell of MATRIX) {
        const run = await runCell(cell);
        assertCellContract(cell, run);
        cells.push({ cell, value: run.value, rendered: run.rendered });
    }
    // 读数：这一轮矩阵跑了多少格、覆盖了几个动作。
    const actions = new Set(cells.map((one) => `${one.cell.tool}/${one.cell.action}`));
    console.log(`  ✔ t195 矩阵读数：${cells.length} 格 / ${actions.size} 个动作 / `
        + `${new Set(cells.map((one) => one.cell.tool)).size} 个工具`);
    assert.ok(cells.length >= MATRIX.length, '★ 矩阵格子必须都真跑过（不许跳过）');
});

test('★★★ B+C：goal_milestone(action:"add") 没有用户批准也**直接落账**（里程碑真的多了一条）', async () => {
    // ★ 为什么单独一格：矩阵那一格只验回执（status / ok / 关键信息），
    //   这一格验**账本** —— 「回执说加上了」不等于「账本里真多了一条」。
    const goalId = 't195-milestone-add-no-approval';
    const { byName, ledger } = makeEnv('no-approval');
    const exec = { agent: { session: { id: goalId } }, callId: 'call-t195-add' };
    const declared = await byName.get('goal_lifecycle').execute({
        action: 'declare',
        objective: '把导出功能做完',
        milestones: [{ id: 'm1', title: '里程碑一', acceptance: [{ id: 'a1', claim: '第一条验收条目' }] }],
    }, exec);
    assert.equal(declared.ok, true, '★ 前置：契约要先立起来');
    const before = (await ledger.read(goalId))?.milestones ?? [];
    assert.equal(before.length, 1, '★ 前置：契约里先有一条里程碑');

    const added = await byName.get('goal_milestone').execute({ action: 'add', title: '里程碑二' }, exec);
    assert.equal(added.ok, true, `★ 没有用户批准时新增里程碑也要成功（实际：${added?.message ?? added?.error ?? ''}）`);
    assert.equal(added.status, 'milestone_added', '★ status 必须是 milestone_added');

    const after = (await ledger.read(goalId))?.milestones ?? [];
    assert.equal(after.length, before.length + 1, '★ 里程碑清单必须真的多了一条');
    assert.equal(String(after[after.length - 1]?.title ?? ''), '里程碑二', '★ 多出来的那条就是刚加的');
    // ★ 留痕不许断：撤掉的是「闸」，不是「审计链」—— 账本里必须有这次修订。
    const history = await ledger.history(goalId);
    assert.ok(
        history.some((entry) => entry?.kind === 'amend'),
        '★ 新增里程碑必须写一条 amend 记录（撤掉的是批准闸，不是留痕）',
    );
});

test('★★★ t195：矩阵**必须覆盖 14 个对外动作 + N 条负例格**（漏一个动作 = 那个面没人量）', () => {
    const covered = new Set(MATRIX.map((cell) => `${cell.tool}/${cell.action}`));
    const expected = [];
    for (const [tool, actions] of Object.entries(EXPECTED_SURFACE)) {
        for (const action of actions) expected.push(`${tool}/${action}`);
    }
    // ★★★ t218（F4）：读数是「**13 个对外动作 + N 条负例格**」——
    //   以前笼统写「13/14 个动作」，把「动作」与「返回路径格子」混成一个数了。
    const negativeCells = MATRIX.filter((cell) => !cell.path.startsWith('成功') && cell.path !== '空会话');
    console.log(`  ✔ t218 读数：14 个对外动作 / ${MATRIX.length} 格（其中负例路径 ${negativeCells.length} 格）`);
    assert.equal(expected.length, 14, '★ 对外就是 14 个动作（负数格不算动作）');
    assert.deepEqual(
        expected.filter((one) => !covered.has(one)),
        [],
        '★ 14 个动作每个都必须在矩阵里有格子（漏掉的动作 = 没验到）',
    );
    // ★ 还要覆盖**每条真实返回路径**：成功 / 拒绝 / 读失败 / 空会话 / 无待答。
    const paths = new Set(MATRIX.map((cell) => cell.path));
    for (const needed of ['成功', '拒绝·未知字段', '读失败', '空会话', '空']) {
        assert.ok([...paths].some((one) => one.includes(needed)),
            `★ 矩阵必须覆盖「${needed}」那条返回路径（实际覆盖：${[...paths].join(' / ')}）`);
    }
    // ★ 格子 id 唯一（两格共用一个 id ⇒ 报错了分不清是哪格）。
    const ids = MATRIX.map((cell) => cell.id);
    assert.equal(new Set(ids).size, ids.length, '★ 格子 id 必须唯一');
});

test('★★★ t195：**渲染 vs 数据** —— 返回里有、render 里没有的关键信息，白名单外一律红', async () => {
    // ★ 这两个键**由格子自己验**（expect.status / expect.ok + critical 断言）：
    //   枚举字面量（'error' / 'listed' / 'ok'）在中文渲染里不必出现 ——
    //   渲染用中文说这一档（critical 断言盯的就是那句中文）。
    const SWEEP_SKIP_KEYS = new Set(['status', 'ok']);
    const used = new Set();
    const missing = [];
    for (const cell of MATRIX) {
        const { value, rendered } = await runCell(cell);
        for (const [key, raw] of Object.entries(value ?? {})) {
            if (SWEEP_SKIP_KEYS.has(key)) continue;
            // 只看**字符串**与**纯字符串数组**（数字 / 对象 / 对象数组由格子的 critical 清单管）。
            const isString = typeof raw === 'string' && raw.trim().length >= 4;
            const isStringArray = Array.isArray(raw) && raw.length > 0 && raw.every((one) => typeof one === 'string');
            if (!isString && !isStringArray) continue;
            const sample = isString ? raw : raw.join('、');
            if (rendered.includes(sample)) continue;
            // ★★★ t206：键级规则优先（`goalId` 这类「永远不该渲染」的键只登记一次）。
            const neverRendered = RENDER_NEVER_KEYS.find((one) => one.key === key);
            if (neverRendered) {
                assert.ok(typeof neverRendered.why === 'string' && neverRendered.why.trim().length >= 8,
                    `★ 键级规则 ${key} 必须写清理由（≥8 字）`);
                continue;
            }
            const hit = RENDER_WHITELIST.find((one) => one.cell === cell.id && one.key === key);
            if (!hit) {
                missing.push(`${cell.id} :: ${key} :: ${JSON.stringify(sample).slice(0, 60)}`);
                continue;
            }
            assert.ok(typeof hit.why === 'string' && hit.why.trim().length >= 6,
                `${cell.id}：白名单里的 ${key} 必须写清理由（≥6 字）`);
            used.add(`${cell.id}::${key}`);
        }
    }
    assert.deepEqual(missing, [],
        '★ 返回里有、render 里没有的关键信息（白名单外一律红）：\n' + missing.join('\n'));
    // ★ 白名单不许有**失效条目**（那条键已经渲染出来了 ⇒ 白名单该删）。
    const stale = RENDER_WHITELIST
        .filter((one) => !used.has(`${one.cell}::${one.key}`))
        .map((one) => `${one.cell} :: ${one.key}`);
    console.log(`  ★ 白名单**该留**的（${used.size} 条）：\n${[...used].sort().join('\n')}`);
    assert.deepEqual(stale, [],
        `★ 白名单里有**已失效**的条目（那一格现在渲染出来了 ⇒ 把这些白名单删掉）：\n${stale.join('\n')}`);
});

test('★★★ t195 F1 反证：矩阵**抓得住**「判据挂里程碑层 / 静默丢字段」⇒ 矩阵红', async () => {
    // ① 真调一次：判据挂里程碑层 ⇒ 当场被拒（不许静默丢掉 judge / checks）。
    const broken = MATRIX.find((one) => one.id === 'goal_lifecycle/declare/拒绝·判据挂里程碑层');
    const { value } = await runCell(broken);
    assert.equal(value?.ok, false, '★ 判据挂里程碑层必须被拒（静默丢字段是这一族缺陷）');
    assert.match(String(value?.message ?? ''), /不认识的字段/u,
        `★ 拒绝文案必须点名是哪个字段（实际：${String(value?.message ?? '').slice(0, 120)}）`);

    // ② 把矩阵的期望**改坏**（把这一格当成成功路）⇒ 矩阵自己的判据必须报出来。
    const mutated = MATRIX.map((one) => (one.id === broken.id ? { ...one, expect: { ...one.expect, status: 'ok' } } : one));
    const cell = mutated.find((one) => one.id === broken.id);
    const { value: v2, tool } = await runCell(cell);
    assert.throws(
        () => assert.equal(
            v2?.status ?? null,
            cell.expect.status,
            `status 必须是 ${JSON.stringify(cell.expect.status)}（实际 ${JSON.stringify(v2?.status ?? null)}）`,
        ),
        /status 必须是/u,
        '★★ 把矩阵的期望改坏（这一格其实被拒了，却写成成功）⇒ 矩阵必须红（否则矩阵就是摆设）',
    );
    assert.ok(tool, '★ 矩阵格子必须仍然指向真实工具（变异不许改掉工具本身）');
});

// ══ ★★★ t239 机制①：收尾 + 有未清欠账（矩阵补格 + 回执字段契约反证）═══════════

test('★★★ t239 机制① 反证：「收尾 + 有未清欠账」那格在**回执字段不合契约**下必红', async () => {
    const cell = MATRIX.find((one) => one.id === 'goal_lifecycle/complete/拒绝·有未清欠账');
    assert.ok(cell, '★ 矩阵必须有「收尾 + 有未清欠账」这一格');
    const run = await runCell(cell);
    // ① 真实回执先过**同一份**契约判据（schema + status/ok + goalId + critical 键/render）。
    assertCellContract(cell, run);
    // ② 变异 1：回执丢了 openCount（契约字段）⇒ 必红。
    const missingField = { ...run.value };
    delete missingField.openCount;
    assert.throws(
        () => assertCellContract(cell, { ...run, value: missingField }),
        /openCount/u,
        '★★ 回执缺 openCount ⇒ 矩阵必须红（字段不合契约就拦得住，否则这格是摆设）',
    );
    // ③ 变异 2：把「拒绝」说成成功（status 不合契约）⇒ 必红。
    assert.throws(
        () => assertCellContract(cell, { ...run, value: { ...run.value, status: 'ok' } }),
        /status 必须是/u,
        '★★ 把拒绝回执的 status 改成 ok ⇒ 矩阵必须红',
    );
    // ④ 变异 3：回执里欠账明细整块丢了 ⇒ 必红。
    const missingDebts = { ...run.value };
    delete missingDebts.debts;
    assert.throws(
        () => assertCellContract(cell, { ...run, value: missingDebts }),
        /debts/u,
        '★★ 回执里的欠账明细整块丢了 ⇒ 矩阵必须红',
    );
});

// ═══════════════════════════════════════════════════════════════════════════
// 五、M2 / M3：工具面契约（可见参数表 ↔ 实际校验表 / goalId 声明）
// ═══════════════════════════════════════════════════════════════════════════

/**
 * 比对「模型看得见的参数表」与「实际校验表」—— 多一个、少一个都红。
 *
 * @param {string} name 工具名。
 * @param {Set<string>} visible 可见参数表的键。
 * @param {Record<string, string[]>} table 实际校验表（动作 → 这一路认哪些键）。
 */
function tableMismatches(name, visible, table) {
    const accepted = new Set();
    for (const keys of Object.values(table)) {
        for (const key of keys) accepted.add(key);
    }
    const missing = [...accepted].filter((one) => !visible.has(one)).sort();
    assert.deepEqual(missing, [],
        `★ ${name}：模型照可见表根本不知道能传 ${missing.join('、')}（可见参数表与实际校验表不一致）`);
    const unused = [...visible].filter((one) => one !== 'action' && !accepted.has(one)).sort();
    assert.deepEqual(unused, [],
        `★ ${name}：可见参数表里有这些键，但**没有任何动作认**：${unused.join('、')} ⇒ 模型传了会被当场拒`);
    return { missing, unused };
}

test('★★★ t195 M2：可见参数表 ↔ 实际校验表（双向一致，多一个少一个都红）', () => {
    const { byName } = makeEnv('default');
    for (const [name, table] of Object.entries(ACTION_KEY_TABLES)) {
        const tool = byName.get(name);
        assert.ok(tool, `工具「${name}」必须在定义里`);
        const visible = new Set(Object.keys(tool.parameters?.properties ?? {}));
        const declared = tool.parameters?.properties?.action?.enum ?? [];
        assert.deepEqual(
            [...declared].sort(),
            Object.keys(table).sort(),
            `★ ${name} 的 action 枚举必须与校验表的动作逐字一致`,
        );
        tableMismatches(name, visible, table);
    }
    // ★ 那几个「必须看得见」的键（t140 钉死的那几个）—— 它们是双向一致的子集，
    //   这里再点名一次，免得有人只删其中一条断言。
    const visibleOf = (name) => new Set(Object.keys(byName.get(name).parameters?.properties ?? {}));
    assert.ok(visibleOf('goal_milestone').has('acceptance'), '★ goal_milestone 的可见参数表必须有 acceptance');
    assert.ok(visibleOf('goal_milestone').has('approvedBy'), '★ goal_milestone 的可见参数表必须有 approvedBy');
    for (const key of ['kind', 'debtStatus', 'sessionId']) {
        assert.ok(visibleOf('goal_note').has(key), `★ goal_note 的可见参数表必须有 ${key}（list 的欠账过滤）`);
    }
});

test('★★★ t195 M2 反证：可见表少一个 / 多一个 ⇒ 双向一致那道必须红', () => {
    // ★ 可见表从**实际校验表**推出来（否则「少一个」那条会先被别的缺口挡住）。
    const accepted = [...new Set(Object.values(MILESTONE_ACTION_KEYS).flat())];
    // ① 少一个（验收条目挂不上）：模型看不见 acceptance。
    const missingOne = new Set(accepted.filter((one) => one !== 'acceptance'));
    assert.throws(
        () => tableMismatches('goal_milestone', missingOne, MILESTONE_ACTION_KEYS),
        /模型照可见表根本不知道能传/u,
        '★ 可见表少一个键 ⇒ 必须红（这道守卫抓得住「模型传不进去」）',
    );
    // ② 多一个（没人认）：模型照可见表传了会被当场拒。
    const extraOne = new Set(accepted);
    extraOne.add('notARealKey');
    assert.throws(
        () => tableMismatches('goal_milestone', extraOne, MILESTONE_ACTION_KEYS),
        /没有任何动作认/u,
        '★ 可见表多一个没人认的键 ⇒ 必须红',
    );
});

test('★★★ t195 M3：四个工具的输出 schema **都声明 goalId**，输入参数里仍然不许出现', () => {
    const { defs } = makeEnv('default');
    const rows = defs.map((one) => `${one.name}: 输出=${'goalId' in (one.output?.schema?.properties ?? {}) ? '已声明' : '缺'}`
        + ` / 输入=${'goalId' in (one.parameters?.properties ?? {}) ? '有(错)' : '无'}`);
    console.log(`  ✔ t195 M3 读数：${rows.join(' | ')}`);
    for (const one of defs) {
        assert.ok('goalId' in (one.output?.schema?.properties ?? {}),
            `★★ ${one.name} 的输出 schema 必须声明 goalId（它每次返回都带它）`);
        assert.ok(!('goalId' in (one.parameters?.properties ?? {})),
            `★★ ${one.name} 的输入参数里不许出现 goalId（模型不能指定目标）`);
    }
    // ★ 注册名对得上（那 4 个，一个不多一个不少）。
    assert.deepEqual(defs.map((one) => one.name).sort(), [...LIVE_TOOL_NAMES].sort(),
        '★ 注册表里就这 4 个工具');
});

// ═══════════════════════════════════════════════════════════════════════════
// 六、M4 / M5：模型可见文本的禁区（源码扫描 + 运行时渲染两路）
// ═══════════════════════════════════════════════════════════════════════════

/** 源码扫描要看的文件（旧短名守卫那套 + 旧词守卫那套的并集）。 */
const SOURCE_SCAN_TARGETS = Object.freeze([
    'src/rules.js', 'src/index.js', 'src/tools.js', 'src/notes.js',
]);

/**
 * 把源码里的**注释**抹掉（只留活代码）—— 注释里逐字引用旧文案当历史留痕是允许的。
 *
 * @param {string} src 源码。
 * @returns {string} 抹掉注释后的源码（行数不变）。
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
 * 短名守卫的**豁免清单**（逐条：`contains` = 该行里逐字存在的稳定片段；`why` = 为什么它不是工具名）。
 *
 * ★ 从 test/goal-tool-name-guard.test.mjs 搬来（那一整份文件已删）——
 *   口径一条没改，只是住进了矩阵这一个地方。
 */
const SHORT_NAME_EXEMPTIONS = Object.freeze([
    { file: 'src/rules.js', contains: '于是**任何**带 goal 参数的第三方工具都被当成', why: '第三方插件的工具参数名 `goal`（别的插件注册的工具）' },
    { file: 'src/rules.js', contains: '换个第三方插件注册一个带 goal 参数的工具', why: '第三方插件的参数名（本插件的工具面里没有 `goal` 这个注册名）' },
    { file: 'src/rules.js', contains: '把任何带 goal 参数的第三方工具误判成改目标', why: '第三方插件的参数名' },
    { file: 'src/rules.js', contains: '**第三方工具带 goal 参数照样被误拦**', why: '第三方插件的参数名' },
    { file: 'src/rules.js', contains: '第三方工具带 goal 参数一律放行', why: '第三方插件的参数名' },
    { file: 'src/rules.js', contains: "['objective', 'goal', 'goalText', 'text']", why: '从用户原话里抽取目标文本的候选键名清单（键名，不是工具名）' },
    { file: 'src/rules.js', contains: "RECALL_CUE_KINDS = Object.freeze(['milestone', 'paths', 'keywords', 'at'])", why: 'note.cue 的四个线索字段名（召回口径的数据取值）' },
    { file: 'src/rules.js', contains: "if (noteCueMatches(note, { milestone: event?.milestone })) return 'milestone';", why: '`milestone` 是线索种类的返回值（数据），不是工具名' },
    { file: 'src/rules.js', contains: "if (String(entry.kind ?? '') !== 'note') continue;", why: '`note` 是账本条目的 kind 值（数据），不是工具名' },
    { file: 'src/index.js', contains: '合并后的对外入口 `goal` 的**六个路由动作**（= 路由闸的出口）。', why: '历史叙述：0.4.x 合并期那段「六个路由动作」的记录' },
    { file: 'src/index.js', contains: '合并后的对外入口 `goal` 的**六个路由动作**也是出口', why: '历史叙述：合并期的旧入口名（已下线）' },
    { file: 'src/index.js', contains: '这里报的是**真机对外可见**的那一份（`goal` 合并了', why: '历史叙述：合并期「老名字仍在定义里但不对外暴露」的留痕' },
    { file: 'src/index.js', contains: '`ask` + `goal`）—— 老名字仍在定义里，但不对外暴露。', why: '历史叙述：同上（老名字仍在定义里，但不对外暴露）' },
    { file: 'src/index.js', contains: '这里原来写着 `goal_status` / `note` / `goal_history` 三个只读工具', why: '历史叙述：t154 记录「这里原来写着哪三个已下线工具」' },
]);

/**
 * ★★★ B+C（2026-12-13 用户拍板）：**「新增里程碑要用户批准」这套旧口径 0 处**。
 *
 * ★ 为什么要有这把尺：撤掉 add 的闸以后，**模型可见的引导文案**如果还写着
 *   「新增里程碑 ⇒ 要用户批准 / 一律要用户批准」，模型照样每回合先问一句 ——
 *   闸撤了、行为没变 ⇒ 这次改动等于白做（正是 C 要治的那个病）。
 * ★ 扫**活文案**（字符串字面量），注释里的历史留痕不算（口径与 M5 那把尺一致）。
 *
 * ★★★ t5（F1）：**从「4 条逐字短语」升级为「同义规则」** ——
 *   原来的 4 条短语只能抓到那 4 句**逐字**写法；审查真机发现了一个**变体**：
 *   `goal_ask` 正文里写「③ 方案要用户**拍板**才能开工（改范围 / 验收、**新增里程碑**、豁免验收条目）」
 *   —— 逐字短语一条都不匹配，但意思**一样**（把新增里程碑算进「要用户拍板」）。
 *   ⇒ 现在的判据是**同义规则**：活文案**同一句**里同时出现
 *   「说的是 add / 新增里程碑」与「要用户批准 | 点头 | 拍板」⇒ 判命中。
 *   （新口径「新增里程碑**不用等批准**」带否定式 ⇒ 豁免。）
 *   ★ 逐字短语那 4 条**也留着**（同义规则抓不到「句子里压根没提 add」的那种）——
 *     两条是**并集**：同义规则抓变体，逐字短语兜住剩下的。
 */
const STALE_ADD_APPROVAL_PHRASES = Object.freeze([
    '一律要用户批准',
    '带验收条目要用户批准',
    '新增里程碑 = 新增一条验收承诺 ⇒ 要用户点头',
    '任何 add 都要用户批准',
]);

/** 「说的是 add / 新增里程碑」的中文说法（同一句里出现任一个即算「这一句在说它」）。 */
const ADD_SUBJECT_TERMS = Object.freeze([
    '新增里程碑',
    '新增一条里程碑',
    '加一条里程碑',
    '新增一条验收承诺',
    '加一条验收承诺',
]);
/**
 * 裸 token `add`（`action:"add"` / `**add**` / ` add `）—— 指的也是「add 这一路」。
 *
 * ★ 连字符不算边界（`add-to-contract` 是**面板审批卡**的另一个选项，不是里程碑 add）
 *   —— 不然面板那张卡的文案会被误判成旧口径。
 */
const ADD_SUBJECT_TOKEN = /(?<![A-Za-z-])add(?![A-Za-z-])/u;
/** ★ t8：同一条规则的可全局匹配版（要拿匹配位置）。 */
const ADD_SUBJECT_TOKEN_G = /(?<![A-Za-z-])add(?![A-Za-z-])/gu;
/**
 * ★★★ t8（F1）：**要求词表扩到本仓真实句式**。
 *
 * ★ 为什么必须扩：t5 的 `APPROVAL_DEMAND = /批准|点头|拍板|要用户/` 太窄 ——
 *   本仓**自己的历史旧文案**就是这个句式（旧 rules.js 与 docs/implementation-notes.md:320
 *   都是「新增里程碑 = 新增一条验收承诺 ⇒ 要用户点头（**先问一句，用户答应了再调**）」），
 *   而 docs 那份旧口径还开着单没改 ⇒ 下一个人照着它改回来，守卫抓不到 ⇒
 *   C 的新口径被静默撤回（正是这次要治的病）。
 * ★ 所以这里补上本仓真实用过的那些要求词：先问 / 问一句 / 问用户 / 要问 / 答应 / 同意 /
 *   等用户 / 用户答复 / 等回复 / 再调。
 */
const APPROVAL_DEMAND_TERMS = Object.freeze([
    '批准',
    '点头',
    '拍板',
    '要用户',
    // ★ t8：下面这批是本仓历史旧文案里的真实句式（docs/implementation-notes.md:320 那句就是这个形状）。
    '先问',
    '问一句',
    '问用户',
    '要问',
    '答应',
    '同意',
    '等用户',
    '用户答复',
    '等回复',
    '再调',
]);

/** t5 那一版（窄）的要求词表 —— 留着是为了**证明这把尺的升级不是摆设**。 */
const APPROVAL_DEMAND_NARROW = Object.freeze(['批准', '点头', '拍板', '要用户']);

/**
 * 否定式（新口径：明说「不用批准」⇒ 允许）。
 *
 * ★★★ t8（F2 ②）：**否定式只豁免它所否定的那一个要求词**（不再整句豁免）——
 *   旧写法是「整句里有否定式 ⇒ 整句放行」，于是
 *   『★ 新增里程碑不用等批准，但加之前要用户点头。』这种**自相矛盾**的句子被放过。
 *   现在的做法：看要求词**前面**那一点上下文里有没有否定式；
 *   否定式与要求词之间若夹着别的要求词（说明那个否定式管的是别的词）⇒ 不豁免。
 */
const NEGATION_MARKERS = Object.freeze([
    '不用',
    '不需要',
    '无需',
    '不必',
    '无须',
    '不许',
    '不再',
    '别',
]);

/** 句界：否定式**不许**跨过它（跨句的否定式管不到下一个要求词）。 */
const CLAUSE_BREAK = /[。；！？，,、\n]/u;

/**
 * 这个要求词**是不是被否定式管住了**？
 *
 * @param {string} text 整条消息（已去掉 markdown 粗体标记）。
 * @param {number} at 要求词出现的位置。
 * @param {string} term 这个要求词。
 * @returns {boolean} true = 被否定（豁免）。
 */
function isNegatedDemand(text, at, term) {
    const window = text.slice(Math.max(0, at - 14), at);
    // ★ 跨了句界 ⇒ 前面的否定式管不到它。
    if (CLAUSE_BREAK.test(window)) return false;
    for (const marker of NEGATION_MARKERS) {
        const m = window.lastIndexOf(marker);
        if (m < 0) continue;
        const between = window.slice(m + marker.length);
        // 否定式与要求词之间夹太多字 ⇒ 管的不是这个要求词。
        if (between.length > 5) continue;
        // ★ 中间若夹着**别的**要求词 ⇒ 那个否定式管的是别的词 ⇒ 本词不算被否定
        //   （这正是 t8（F2 ②）要的：『不用等批准，但要用户点头』仍判命中）。
        if (APPROVAL_DEMAND_TERMS.some((one) => one !== term && between.includes(one))) continue;
        return true;
    }
    return false;
}

/**
 * 扫一份源码里的**字符串字面量**（带位置）。
 *
 * ★ 与 {@link stringLiteralsOf} 的区别：那个只给内容（给 M5 旧词守卫用），
 *   这个给**位置**（给 t8 的「消息分组」用 —— 要知道两个字面量之间隔着什么）。
 *
 * @param {string} text 源码。
 * @returns {{body: string, start: number, end: number}[]} 字面量（按出现顺序）。
 */
function stringLiteralSpansOf(text) {
    const spans = [];
    let state = 'code';
    let buf = '';
    let start = -1;
    let prev = '';
    let i = 0;
    while (i < text.length) {
        const ch = text[i];
        const next = text[i + 1];
        if (state === 'code') {
            if (ch === '/' && next === '/') { state = 'line'; i += 2; continue; }
            if (ch === '/' && next === '*') { state = 'block'; i += 2; continue; }
            // ★ 正则字面量：里面可能有引号（不当作字符串开始）—— 少了这一步，
            //   遇到 `/'/` 这种就会把后面的代码当成字符串，扫出**假的字面量**。
            if (ch === '/' && (prev === '' || '(,=:[!&|?{};+-*%~^<>'.includes(prev))) {
                state = 'regex';
                i += 1;
                continue;
            }
            if (ch === "'") { state = 'single'; buf = ''; start = i; i += 1; continue; }
            if (ch === '"') { state = 'double'; buf = ''; start = i; i += 1; continue; }
            if (ch === '`') { state = 'template'; buf = ''; start = i; i += 1; continue; }
            if (!/\s/u.test(ch)) prev = ch;
            i += 1;
            continue;
        }
        if (state === 'line') {
            if (ch === '\n') state = 'code';
            i += 1;
            continue;
        }
        if (state === 'block') {
            if (ch === '*' && next === '/') { state = 'code'; i += 2; continue; }
            i += 1;
            continue;
        }
        if (state === 'regex') {
            if (ch === '\\') { i += 2; continue; }
            if (ch === '[') { state = 'regexClass'; i += 1; continue; }
            if (ch === '/') { state = 'code'; prev = '/'; i += 1; continue; }
            i += 1;
            continue;
        }
        if (state === 'regexClass') {
            if (ch === '\\') { i += 2; continue; }
            if (ch === ']') state = 'regex';
            i += 1;
            continue;
        }
        if (ch === '\\') { buf += text.slice(i, i + 2); i += 2; continue; }
        if ((state === 'single' && ch === "'") || (state === 'double' && ch === '"') || (state === 'template' && ch === '`')) {
            spans.push({ body: buf, start, end: i + 1 });
            state = 'code';
            prev = ch;
            i += 1;
            continue;
        }
        buf += ch;
        i += 1;
    }
    return spans;
}

/**
 * 把源码里的字面量按「**同一条模型可见消息**」分组。
 *
 * ★★★ t8（F2 ①）：相邻两个字面量之间若只隔着「**黏合字符**」（空白、`,`、`+`、括号），
 *   它们就是**同一条消息**（数组的元素、或 `+` 拼接链的一段）⇒ 归一组。
 *   中间隔着标识符 / 方括号 / 其它代码 ⇒ 是**两条不同的消息** ⇒ 不归一组。
 *   例（rules.js 的 routeGatePrompt，是个数组）：
 *     '   ★ 新增里程碑 = 新增一条验收承诺',      ← 一行
 *     '   ⇒ 要用户点头（先问一句，用户答应了再调）。', ← 下一行
 *   这两行是**同一条消息**的两行 ⇒ 跨行的冲突必须能被抓到（t5 就是在这儿漏的）。
 *
 * @param {string} source 源码。
 * @returns {{literals: {body: string, start: number, end: number}[], text: string}[]} 消息分组。
 */
function stringLiteralGroupsOf(source) {
    const spans = stringLiteralSpansOf(source);
    const groups = [];
    let current = null;
    for (const span of spans) {
        if (current === null) {
            current = { literals: [span] };
            continue;
        }
        const prev = current.literals[current.literals.length - 1];
        const between = source.slice(prev.end, span.start);
        if (/^[\s,+()]*$/u.test(between)) current.literals.push(span);
        else { groups.push(current); current = { literals: [span] }; }
    }
    if (current !== null) groups.push(current);
    return groups.map((group) => ({
        literals: group.literals,
        // ★ 按拼接顺序拼起来（数组元素之间原本靠 `\n` 连、拼接链之间靠 `+` 连 ——
        //   这里都还原成**连续文本**，好让「主体词在上一行、要求词在下一行」也落进同一句）。
        text: group.literals.map((one) => one.body).join(''),
    }));
}

/**
 * 判一条**分句**里有没有「说的是 add 却要用户批准」的冲突。
 *
 * @param {string} clause 一句（已去掉 markdown 粗体标记）。
 * @param {string} where 位置说明。
 * @param {string} rule 判据名（报错了要说清是哪条判据命中的）。
 * @returns {string|null} 命中描述（null = 没命中）。
 */
function staleConflictInClause(clause, where, rule) {
    const plain = clause.trim();
    if (plain === '') return null;
    // ── 主体词出现的位置（说的是 add / 新增里程碑） ──
    const subjects = [];
    for (const term of ADD_SUBJECT_TERMS) {
        let at = plain.indexOf(term);
        while (at >= 0) { subjects.push(at); at = plain.indexOf(term, at + term.length); }
    }
    for (const m of plain.matchAll(ADD_SUBJECT_TOKEN_G)) subjects.push(m.index);
    if (subjects.length === 0) return null;
    // ── 要求词出现的位置（要用户批准 / 点头 / 拍板 / 先问一句…） ──
    const demands = [];
    for (const term of APPROVAL_DEMAND_TERMS) {
        let at = plain.indexOf(term);
        while (at >= 0) { demands.push({ at, term }); at = plain.indexOf(term, at + term.length); }
    }
    if (demands.length === 0) return null;
    // ── 冲突 = 主体词与要求词落在同一句里，且那个要求词**没被否定式管住** ──
    for (const s of subjects) {
        for (const d of demands) {
            if (isNegatedDemand(plain, d.at, d.term)) continue;
            const from = Math.min(s, d.at);
            const to = Math.max(s, d.at);
            return `${where}: 「${plain.slice(Math.max(0, from - 20), to + 24).trim().slice(0, 120)}」`
                + `（${rule}：说的是 add 却要用户「${d.term}」）`;
        }
    }
    return null;
}

/**
 * 扫一份源码里**活文案**的「add 还要用户批准」那套旧口径。
 *
 * ★★★ t8（F2 ①）：**匹配单位提到「同一条模型可见消息」级** ——
 *   t5 是「逐个字符串字面量 + 按 。；\n 切句」，于是：
 *     · 本仓的模型可见文案几乎都是**多行数组 / 多段拼接**（rules.js 的 routeGatePrompt 是数组、
 *       index.js 的 CAPTURE_NOTICE_TEMPLATE 是数组、tools.js 的 description 是十几段拼接）——
 *       主体词在第 3 行、要求词在第 6 行时，两段被当成互不相干的字面量 ⇒ 结构上看不见这种冲突；
 *     · 连**同一个字面量内**分句的情况（『新增一条里程碑。★ 它要用户批准。』）也会漏。
 *   现在改成**两条互补的判据**：
 *     ① **消息级**：相邻字面量按拼接顺序拼成一条消息，再按句（。；）切 ——
 *        抓**跨行 / 跨拼接段**的冲突（rules.js 数组第 3 行与第 6 行那种）。
 *     ② **字面量级**：同一个字面量内按分号（；）切（**`。` 不算断句**）——
 *        抓『新增一条里程碑。★ 它要用户批准。』这种**同一条里分句**的冲突。
 *
 * @param {string} source 源码。
 * @param {string} where 位置说明（报错了要知道是哪一块）。
 * @returns {string[]} 命中（空数组 = 干净）。
 */
function findStaleAddApprovalHits(source, where) {
    const hits = [];
    const seen = new Set();
    const push = (hit) => {
        if (hit === null || seen.has(hit)) return;
        seen.add(hit);
        hits.push(hit);
    };
    // ── 判据①：消息级（跨行 / 跨拼接段） ──
    for (const group of stringLiteralGroupsOf(source)) {
        // ★ 抹掉 markdown 粗体标记（`**不用等批准**` → `不用等批准`）——
        //   否则否定式与主体词之间会隔着一堆 `*`，同义规则就抓不准了。
        const plain = group.text.replace(/\*/gu, '');
        for (const clause of plain.split(/[。；]/u)) {
            push(staleConflictInClause(clause, where, '同义规则·消息级'));
        }
    }
    // ── 判据②：字面量级（同一个字面量内分句，`。` 不算断句） ──
    for (const span of stringLiteralSpansOf(source)) {
        const plain = span.body.replace(/\*/gu, '');
        for (const clause of plain.split(/[；]/u)) {
            push(staleConflictInClause(clause, where, '同义规则·字面量级'));
        }
    }
    // ── 判据三：逐字短语（句子里压根没提 add 的那种） ──
    for (const span of stringLiteralSpansOf(source)) {
        const plain = span.body.replace(/\*/gu, '');
        for (const phrase of STALE_ADD_APPROVAL_PHRASES) {
            if (plain.includes(phrase)) {
                push(`${where}: 「${plain.slice(0, 120)}」（逐字短语：${phrase}）`);
                break;
            }
        }
    }
    return hits;
}

test('★★★ B+C / t5：src 的活文案里「新增里程碑要用户批准」那套旧口径 0 处（同义规则 + 反证）', async () => {
    const names = await listSrcFiles();
    const scannedCount = names.length;
    assert.ok(scannedCount >= 30, `★ src 下至少扫 30 个 .js（实际扫了 ${scannedCount} 个）—— 扫太少等于没扫`);
    for (const name of names) {
        const source = await readFile(new URL(name, new URL('../src/', import.meta.url)), 'utf8');
        // 反证①：把旧口径**逐字**注入最后一行（不改原文的配对 ⇒ 扫描口径不变）⇒ 必须报出命中。
        const injected = `${source}\nconst __bc_probe = '新增里程碑一律要用户批准';\n`;
        assert.ok(
            findStaleAddApprovalHits(injected, `${name} · 注入旧口径的副本`).length > 0,
            `★ 守卫必须能抓到旧口径（反证：注入后同一套扫描必须报出命中；文件 ${name}）`,
        );
        // ★ 真文件：0 命中。
        const hits = findStaleAddApprovalHits(source, name);
        assert.deepEqual(hits.slice(0, 8), [],
            `★★ src/${name} 的活文案里不许再出现「新增里程碑要用户批准」那套旧口径：\n${hits.join('\n')}`);
    }
    // ★★★ t5（F1）反证②：**逐字短语抓不到的变体，同义规则必须抓到** ——
    //   ★★ 2026-12-15（t17）：goal_ask 主描述换成英文确认稿之后，中文的「拍板」判据句只在
    //      **参数说明**里还有对应中文文案（schema 这次不动）。把 `MILESTONE_TOOL_PARAMS.acceptance`
    //      里那句「新增里程碑直接落账」改回「新增里程碑要用户拍板」——它不在 4 条逐字短语里，
    //      同义规则（主体词 + 要求词同句且未否定）必须抓到。
    const toolsSource = await readFile(new URL('../src/tools.js', import.meta.url), 'utf8');
    const newWording = '新增里程碑直接落账';
    const oldVariant = '新增里程碑要用户拍板';
    assert.ok(toolsSource.includes(newWording), '★ 前置：tools.js 的参数说明里确实是新措辞（这一条已改）');
    const mutated = toolsSource.replace(newWording, oldVariant);
    assert.notEqual(mutated, toolsSource, '★ 前置：变异真的发生了');
    // ① 逐字短语**抓不到**它（这就是它当初漏网的原因）。
    assert.ok(
        !STALE_ADD_APPROVAL_PHRASES.some((phrase) => oldVariant.includes(phrase)),
        '★ 前置：这条变体确实不在 4 条逐字短语里（否则这把尺的升级就没有意义）',
    );
    // ② 同义规则**必须抓到**它。
    const mutatedHits = findStaleAddApprovalHits(mutated, 'src/tools.js · 变异');
    assert.ok(mutatedHits.length > 0, '★★ 同义规则必须抓到「新增里程碑」与「拍板」同句的变体');
    assert.ok(
        mutatedHits.some((one) => one.includes('新增里程碑')),
        `★★ 变异命中要指名「新增里程碑」那一句（实际：${mutatedHits.join(' | ')}）`,
    );
    // ★ 新口径必须真的在**活文案**里（不许只是把旧口径删了）。
    const indexSource = await readFile(new URL('../src/index.js', import.meta.url), 'utf8');
    assert.match(indexSource, /不用等批准/u, '★ 捕获提醒模板里要写「不用等批准」（模型每回合都读它）');
    const rulesSource = await readFile(new URL('../src/rules.js', import.meta.url), 'utf8');
    assert.match(rulesSource, /新增里程碑\*\*不用等批准\*\*/u, '★ 路由闸提示里要写「新增里程碑不用等批准」');
    console.log(`  ✔ B+C / t5 / t8 旧口径守卫读数：扫描 ${names.length} 个 src/*.js；同义规则下「新增里程碑 + 要用户批准」0 处；`
        + `注入逐字旧口径后全部报出命中；把 goal_ask 那条改回旧措辞（逐字短语抓不到）⇒ 同义规则报出命中`);
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t8：同义守卫的**覆盖面**反证（要求词表 / 匹配单位 / 否定式作用域）
// ═══════════════════════════════════════════════════════════════════════════

/**
 * t8 的三条反证句（**审查实测漏检的那几类**）。
 *
 * ★ V6 / V9 是本仓**历史旧文案**的真实句式（旧 rules.js 与 docs/implementation-notes.md:320
 *   都是「新增里程碑 = 新增一条验收承诺 ⇒ 要用户点头（先问一句，用户答应了再调）」形状）——
 *   docs 那份还开着单没改 ⇒ 下一个人照着它改回来，守卫抓不到 ⇒ C 的新口径被静默撤回。
 * ★ V5 是**同一个字面量内分句**的形状（t5 的「按字面量逐个处理 + 按 。；\n 切句」看不见它）。
 * ★ V4 是**自相矛盾**的形状（否定式只管住了「批准」，「要用户点头」没人管）。
 */
const T8_VARIANTS = Object.freeze([
    { id: 'V6', text: '★ 新增里程碑 ⇒ 先问一句，用户答应了再调。', expectInHit: '先问一句' },
    { id: 'V9', text: '★ goal_milestone(action:"add") 这步要先问用户。', expectInHit: '这步要先问用户' },
    { id: 'V5', text: '新增一条里程碑。★ 它要用户批准。', expectInHit: '它要用户批准' },
    { id: 'V4', text: '★ 新增里程碑不用等批准，但加之前要用户点头。', expectInHit: '要用户点头' },
    // ★ V4b：**没有句界隔开**的那一种（否定式紧挨着另一个要求词）——
    //   它专门钉「否定式只豁免它否定的那一个要求词」这条规则本身
    //   （若把否定式改成「整句豁免」，这一句会被放过 ⇒ 守卫红）。
    { id: 'V4b', text: '★ 新增里程碑不用等批准要用户答复。', expectInHit: '要用户答复' },
]);

test('★★★ t8 F1：要求词表扩到本仓真实句式（V6 / V9 窄词表抓不到 ⇒ 修完必须抓到）', () => {
    // ① 先钉住「这把尺升级前是瞎的」：t5 的窄词表对 V6 / V9 一条都不匹配。
    const narrow = new RegExp(APPROVAL_DEMAND_NARROW.join('|'), 'u');
    for (const one of T8_VARIANTS.filter((v) => v.id === 'V6' || v.id === 'V9')) {
        assert.equal(
            narrow.test(one.text),
            false,
            `★ 前置：窄词表本来就抓不到 ${one.id}（否则这把尺的升级就没有意义）：${one.text}`,
        );
    }
    // ② 修完的守卫：V6 / V9 **必须**被判命中。
    for (const one of T8_VARIANTS.filter((v) => v.id === 'V6' || v.id === 'V9')) {
        const hits = findStaleAddApprovalHits(`const __probe = '${one.text}';`, one.id);
        assert.ok(hits.length > 0, `★★ ${one.id} 必须被判命中：${one.text}`);
        assert.ok(
            hits.some((hit) => hit.includes(one.expectInHit)),
            `★★ ${one.id} 的命中要指名那一句里的「${one.expectInHit}」（实际：${hits.join(' | ')}）`,
        );
    }
    // ③ 命中原因要能说清是哪个要求词（不许是「碰巧命中」）。
    const v6Hits = findStaleAddApprovalHits(`const __probe = '${T8_VARIANTS[0].text}';`, 'V6');
    assert.ok(v6Hits.some((hit) => /先问|答应|再调/u.test(hit)),
        `★★ V6 的命中原因要指名要求词（实际：${v6Hits.join(' | ')}）`);
    const v9Hits = findStaleAddApprovalHits(`const __probe = '${T8_VARIANTS[1].text}';`, 'V9');
    assert.ok(v9Hits.some((hit) => /问用户|要问/u.test(hit)),
        `★★ V9 的命中原因要指名要求词（实际：${v9Hits.join(' | ')}）`);
    // ③ 另两类形状（**同一个字面量内分句** / **自相矛盾**）也必须抓到 ——
    //   这两类是 t5「逐个字面量 + 按 。；\n 切句」和「整句豁免」分别漏掉的。
    for (const one of T8_VARIANTS.filter((v) => v.id === 'V5' || v.id === 'V4' || v.id === 'V4b')) {
        const hits = findStaleAddApprovalHits(`const __probe = '${one.text}';`, one.id);
        assert.ok(hits.length > 0, `★★ ${one.id} 必须被判命中：${one.text}`);
        assert.ok(
            hits.some((hit) => hit.includes(one.expectInHit)),
            `★★ ${one.id} 的命中要指名那一句里的「${one.expectInHit}」（实际：${hits.join(' | ')}）`,
        );
    }
});

test('★★★ t8 F2：匹配单位提到「消息级」+ 否定式只豁免它否定的那一个要求词', async () => {
    // ① 跨行（旧口径分处两行）必须被抓到 ——
    //   把 rules.js 那一行改回旧措辞，并**让主体词与要求词分处两行**
    //   （这正是 t5「逐个字面量处理」看不见的形状）。
    const rulesSource = await readFile(new URL('../src/rules.js', import.meta.url), 'utf8');
    const rulesLines = rulesSource.split('\n');
    const at = rulesLines.findIndex((one) => one.includes('新增里程碑**不用等批准**'));
    assert.ok(at >= 0, '★ 前置：rules.js 里确实有「新增里程碑**不用等批准**」那一行');
    const mutatedLines = [...rulesLines];
    mutatedLines.splice(at, 1,
        "            '   ★ 新增里程碑 = 新增一条验收承诺',",
        "            '   ⇒ 要用户点头（先问一句，用户答应了再调）。',");
    const mutated = mutatedLines.join('\n');
    // ★ 前置：主体词与要求词**确实分处两个字面量**（t5 的口径因此必然漏检）。
    const spans = stringLiteralSpansOf(mutated);
    const subjectSpan = spans.find((one) => one.body.includes('新增里程碑 = 新增一条验收承诺'));
    const demandSpan = spans.find((one) => one.body.includes('要用户点头'));
    assert.ok(subjectSpan && demandSpan, '★ 前置：变异后两个字面量都在');
    assert.notEqual(subjectSpan.start, demandSpan.start,
        '★ 前置：主体词与要求词必须分处两个字面量（否则这条反证证明不了「匹配单位太小」这件事）');
    // ② 修完的守卫必须抓到它。
    const hits = findStaleAddApprovalHits(mutated, 'src/rules.js · 跨行变异');
    assert.ok(hits.length > 0, '★★ 跨行冲突（主体词与要求词分处两行）必须被判命中');
    assert.ok(
        hits.some((hit) => hit.includes('新增里程碑')),
        `★★ 命中要指名「新增里程碑」那一句（实际：${hits.join(' | ')}）`,
    );

    // ③ 否定式只豁免**它否定的那一个要求词** ——
    //   『不用等批准，但加之前要用户点头』自相矛盾 ⇒ 仍须判命中（旧写法整句豁免 ⇒ 漏检）。
    const v4 = T8_VARIANTS.find((one) => one.id === 'V4');
    const v4Hits = findStaleAddApprovalHits(`const __probe = '${v4.text}';`, 'V4');
    assert.ok(v4Hits.length > 0, `★★ 自相矛盾句（否定式只管住了一个要求词）必须判命中：${v4.text}`);
    // ★ 反向：真口径（新口径明说不用等批准）**不许**被误判 ——
    //   src/ 的 0 命中那条已经盖住了真文件，这里再钉一条单句。
    const legit = '★ 新增里程碑**不用等批准**（直接加进清单即可）；要用户点头的是**豁免 waive**。';
    assert.deepEqual(findStaleAddApprovalHits(`const __probe = '${legit}';`, '新口径'),
        [], '★★ 新口径（明说不用等批准）不许被误判成旧口径');
});

/**
 * 旧词守卫的**豁免清单**（注释里的旧词：文件 + 处数 + 理由）。
 * ★ 从 test/tools.test.mjs 搬来（那一整段已删）—— 口径一条没改。
 */
const OLD_WORD_COMMENT_EXEMPTIONS = Object.freeze([
    { file: 'src/client.js', count: 8, why: '面板侧**旧形状**的历史叙述（勾选态归约 / 回执字段说明）—— 模型与用户可见的文案里已清零' },
    { file: 'src/critic.js', count: 4, why: '验收员提示词的**历史说明**（以前那一行写了什么）—— 提示词正文已改成「验收条目」' },
    { file: 'src/ledger.js', count: 3, why: '账本内部**字段形状**的说明（acceptance 这个键名照旧）—— 不是模型可见文案' },
    { file: 'src/rules.js', count: 1, why: '**参数名** acceptance 的形状说明（键名照旧，不是措辞）' },
    { file: 'src/state-route.js', count: 2, why: '面板**勾选动作**的内部说明（append-only 口径）—— 不是模型可见文案' },
    { file: 'src/tools.js', count: 6, why: '工具内部**参数形状 / 历史变更**的说明（含一句「以前这里写…」的变更留痕）—— 不是模型可见文案' },
]);

/**
 * 抽出一个文件里的**字符串字面量**（逐字符状态机，不用正则抽字面量 ——
 * 正则靠引号配对，遇到「引号数为奇」的文件会配错 ⇒ 漏扫 ⇒ 假绿灯）。
 *
 * @param {string} text 源码。
 * @returns {string[]} 字符串字面量（不含引号）。
 */
function stringLiteralsOf(text) {
    const literals = [];
    let state = 'code';
    let buf = '';
    let prev = '';
    let i = 0;
    while (i < text.length) {
        const ch = text[i];
        const next = text[i + 1];
        if (state === 'code') {
            if (ch === '/' && next === '/') { state = 'line'; i += 2; continue; }
            if (ch === '/' && next === '*') { state = 'block'; i += 2; continue; }
            if (ch === '/' && (prev === '' || '(,=:[!&|?{};+-*%~^<>'.includes(prev))) {
                state = 'regex';
                i += 1;
                continue;
            }
            if (ch === "'") { state = 'single'; buf = ''; i += 1; continue; }
            if (ch === '"') { state = 'double'; buf = ''; i += 1; continue; }
            if (ch === '`') { state = 'template'; buf = ''; i += 1; continue; }
            if (!/\s/u.test(ch)) prev = ch;
            i += 1;
            continue;
        }
        if (state === 'line') {
            if (ch === '\n') state = 'code';
            i += 1;
            continue;
        }
        if (state === 'block') {
            if (ch === '*' && next === '/') { state = 'code'; i += 2; continue; }
            i += 1;
            continue;
        }
        if (state === 'regex') {
            if (ch === '\\') { i += 2; continue; }
            if (ch === '[') { state = 'regexClass'; i += 1; continue; }
            if (ch === '/') { state = 'code'; prev = '/'; i += 1; continue; }
            i += 1;
            continue;
        }
        if (state === 'regexClass') {
            if (ch === '\\') { i += 2; continue; }
            if (ch === ']') state = 'regex';
            i += 1;
            continue;
        }
        if (ch === '\\') { buf += text.slice(i, i + 2); i += 2; continue; }
        if ((state === 'single' && ch === "'") || (state === 'double' && ch === '"') || (state === 'template' && ch === '`')) {
            literals.push(buf);
            state = 'code';
            prev = ch;
            i += 1;
            continue;
        }
        buf += ch;
        i += 1;
    }
    return literals;
}

/** 递归列出 src 下所有 .js（相对路径）。 */
async function listSrcFiles() {
    const srcDir = new URL('../src/', import.meta.url);
    const out = [];
    const walk = async (prefix) => {
        const entries = await readdir(new URL(prefix === '' ? '' : `${prefix}/`, srcDir), { withFileTypes: true });
        for (const entry of entries) {
            const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
            if (entry.isDirectory()) await walk(rel);
            else if (entry.name.endsWith('.js')) out.push(rel);
        }
    };
    await walk('');
    return out.sort();
}

test('★★★ t195 M4：源码里的短名 / 伪入口（注册名.动作 / 中文动词+短名）0 处', async () => {
    const hits = [];
    for (const rel of SOURCE_SCAN_TARGETS) {
        const source = fs.readFileSync(path.join(ROOT, rel), 'utf8');
        const lines = source.split('\n');
        const liveLines = codeWithoutComments(source).split('\n');
        lines.forEach((line, i) => {
            const reasons = [];
            for (const m of liveLines[i].matchAll(VERB_SHORT_NAME)) reasons.push(`中文动词 + 短名「${m[0].trim()}」`);
            for (const m of liveLines[i].matchAll(CALL_SHAPE)) reasons.push(`调用形状「${m[0].trim()}」`);
            for (const m of liveLines[i].matchAll(SHORT_NAME)) {
                if (isLegitimateShortName(liveLines[i], m.index, m[0].length)) continue;
                // ★ t17：英文稿里 goal / milestone / note / ask 是普通英文词 ⇒ 纯英文行不走这条中文语境判据。
                if (!CJK_CHAR.test(liveLines[i])) continue;
                const after = liveLines[i].slice(m.index + m[0].length).replace(/^[`'"“”\s]{0,3}/u, '');
                if (TOOL_CONTEXT.test(after)) reasons.push(`短工具名「${m[0]}」后面跟着工具语境`);
            }
            for (const m of line.matchAll(DOTTED_ACTION)) reasons.push(`注册名 + 点号 + 动作「${m[0]}」`);
            if (reasons.length === 0) return;
            const exempted = SHORT_NAME_EXEMPTIONS.find((one) => one.file === rel && line.includes(one.contains));
            if (exempted) return;
            hits.push({ file: rel, line: i + 1, text: line.trim(), why: reasons.join(' + ') });
        });
    }
    assert.deepEqual(hits, [],
        '出现了**伪入口**：①「用/调 + 短名」把不存在的短名当工具用；②「注册名.动作」不是合法调用形状'
        + '（正解是 goal_note(action:"list") 这种）—— 模型照抄就会调一个不存在的工具 / 一个会被拒的形状。\n'
        + hits.map((one) => `  ${one.file}:${one.line} → ${one.why}\n    ${one.text}`).join('\n'));
});

test('★★★ t195 M4 反证：把这两种形态塞回真文件里，守卫必须报出来', () => {
    const rel = 'src/rules.js';
    const source = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    // ① 注册名.动作：把真文件里的一处 `goal_note(action:"list")` 改成 `goal_note.list` ⇒ 必红。
    assert.ok(source.includes('goal_note(action:"list")'), '★ 前置：源文件里确实有这一处');
    const mutated = source.replace('goal_note(action:"list")', 'goal_note.list');
    assert.notEqual(mutated, source, '★ 前置：变异真的发生了');
    const dottedHits = findTextZoneHits(mutated, `${rel} · 变异`);
    assert.ok(dottedHits.some((one) => one.why.includes('注册名 + 点号 + 动作')),
        '★★ 把 goal_note(action:"list") 改成 goal_note.list 之后守卫必须报出来');
    // ② 中文动词 + 短名：在真文件里塞一句「用 milestone 勾上」⇒ 必红。
    const withVerb = source.replace('MILESTONE_PLAN_SYNC_REQUIREMENT', '用 milestone 勾上对应的那一条');
    assert.notEqual(withVerb, source, '★ 前置：变异真的发生了');
    assert.ok(findTextZoneHits(withVerb, `${rel} · 变异`).some((one) => one.why.includes('中文动词 + 短名')),
        '★★ 中文动词 + 短名（用 milestone 勾上）必须被抓住');
    // ③ 反向：注册名的**正确**写法不许被误判。
    assert.deepEqual(findTextZoneHits('goal_note(action:"list") 的用法是对的', '反证'), [],
        '★ 合法写法不许被误判（守得准才有用）');
});

test('★★★ t195 M5：全 src 的活文案里旧词「验收条件」0 处（含反证 + 注释豁免逐条登记）', async () => {
    const names = await listSrcFiles();
    const scannedCount = names.length;
    assert.ok(scannedCount >= 30, `★ src 下至少扫 30 个 .js（实际扫了 ${scannedCount} 个）—— 扫太少等于没扫`);
    assert.ok(names.includes('tools.js'), '★ 守卫必须扫到 src/tools.js（模型可见工具说明就住在那儿）');
    assert.ok(names.includes('client.js'), '★ 守卫必须扫到 src/client.js（面板文案）');
    assert.ok(names.includes('upstream/policy-text.js'),
        `★ 扫描范围必须**递归**（src/upstream 也要在里头；本次共扫 ${scannedCount} 个文件）`);
    const literalBodies = {};
    for (const name of names) {
        const source = await readFile(new URL(name, new URL('../src/', import.meta.url)), 'utf8');
        // 注入旧词的一份副本（**放在最后一行**：不改动原文的任何配对 ⇒ 扫描口径不变）。
        const injected = `${source}\nconst __t195_probe = '${OLD_WORD}';\n`;
        for (const [label, text] of [['原文件', source], ['注入旧词的副本', injected]]) {
            const literals = stringLiteralsOf(text);
            const hits = literals.filter((body) => body.includes(OLD_WORD));
            if (label === '原文件') {
                literalBodies['src/' + name] = literals;
                assert.deepEqual(hits.slice(0, 5), [],
                    `★★ src/${name} 的模型可见文案里不许再出现旧词「${OLD_WORD}」（0.5.0 的模型是「里程碑 → 验收条目」）：\n${hits.join('\n')}`);
            } else {
                // 反证：**守卫必须真能抓到旧词**（否则它只是摆设）。
                assert.ok(hits.length > 0,
                    `★ 守卫必须能抓到旧词「${OLD_WORD}」（反证：注入旧词后同一套扫描必须报出命中；文件 ${name}）`);
            }
        }
    }
    // 新词要真的在**活文案**里（不许只是把旧词删了）。
    const critic = await readFile(new URL('../src/critic.js', import.meta.url), 'utf8');
    assert.match(critic, /某一条验收条目已经完成/u, '★ 验收员提示词要写「验收条目」（不是「验收条件」）');
    // 注释里的旧词豁免（逐文件登记 + 逐条写理由 + 计数钉住）。
    const commentCounts = {};
    for (const name of names) {
        const source = await readFile(new URL(name, new URL('../src/', import.meta.url)), 'utf8');
        const total = source.split(OLD_WORD).length - 1;
        let inside = 0;
        for (const body of (literalBodies['src/' + name] ?? [])) inside += body.split(OLD_WORD).length - 1;
        commentCounts['src/' + name] = total - inside;
    }
    const registered = Object.fromEntries(OLD_WORD_COMMENT_EXEMPTIONS.map((one) => [one.file, one.count]));
    console.log(`  ✔ t195 M5 守卫读数：扫描 ${names.length} 个 src/*.js；活文案里「${OLD_WORD}」0 处；`
        + `注释豁免登记 ${OLD_WORD_COMMENT_EXEMPTIONS.length} 行（逐条带理由）；`
        + `注入旧词后 ${names.length} 个文件全部报出命中`);
    assert.deepEqual(
        Object.fromEntries(Object.entries(commentCounts).filter(([, count]) => count > 0)),
        registered,
        `★★ 注释里的旧词豁免**逐条登记**（文件 + 处数）：多一处/少一处都要当场红 —— 要么改文案，要么补一行理由`,
    );
});

test('★★★ t195 M5/M4：四个工具的**说明文字**（工具说明 + 参数说明）也过同一套禁区', () => {
    const { defs } = makeEnv('default');
    const hits = [];
    for (const tool of defs) {
        hits.push(...findTextZoneHits(String(tool.description ?? ''), `${tool.name} · description`));
        const params = tool.parameters?.properties ?? {};
        for (const [key, spec] of Object.entries(params)) {
            hits.push(...findTextZoneHits(String(spec?.description ?? ''), `${tool.name} · 参数 ${key}`));
        }
    }
    assert.deepEqual(hits, [],
        '工具说明 / 参数说明里出现了模型可见面的**死路**（短工具名 / 旧工具名 / 旧词）：\n'
        + hits.map((one) => `  ${one.where} → ${one.why}：${one.text}`).join('\n'));
});

test('★★★ t195：旧守卫被矩阵取代的对照表**不许空**（写清楚谁取代了谁）', () => {
    assert.ok(ABSORBED.length >= 8, `★ 取代对照表不许太空（实际 ${ABSORBED.length} 条）`);
    for (const one of ABSORBED) {
        assert.ok(String(one.old ?? '').length > 10, '★ 每条都要写清被删掉的是哪条旧守卫');
        assert.ok(String(one.now ?? '').length > 10, '★ 每条都要写清矩阵里的哪一条取代它');
        assert.ok(String(one.why ?? '').trim().length >= 10, '★ 每条都要写清为什么不是重复面');
    }
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t206（机制）：**goalId 的期望只由一条规则派生** —— 格子不许再手写。
//   ★ 为什么这是机制而不是补丁：上一版的 bug **被编码成了期望**（8 格写 goalId:false），
//     矩阵绿着、宿主真机会判 invalid output。修那 8 格只是止血；
//     要治的是「**谁都能往格子里写一个期望**」这件事 —— 写错了没人拦。
//   ★ 下面三条：① 格子对象里出现 expect.goalId ⇒ 红（有人想手写）；
//     ② 白名单每条必须有理由、必须指向真实格子、不许重复；
//     ③ 变异反证：把 false 手写回去 / 塞一条没理由的白名单 ⇒ 同一套判据必须报出来。
// ═══════════════════════════════════════════════════════════════════════════

/** 扫一遍矩阵 + 白名单，返回违规清单（**空 = 合规**）。 */
function goalIdRuleViolations(cells, whitelist) {
    const violations = [];
    const ids = new Set(cells.map((one) => one.id));
    for (const cell of cells) {
        if (Object.prototype.hasOwnProperty.call(cell.expect ?? {}, 'goalId')) {
            violations.push(`格子 ${cell.id} 手写了 expect.goalId —— 期望必须由规则派生（GOALID_FALSE_WHITELIST）`);
        }
    }
    const seen = new Set();
    for (const one of whitelist) {
        const cell = String(one?.cell ?? '');
        const why = String(one?.why ?? '').trim();
        if (cell === '') { violations.push('白名单有一条没写 cell（它豁免哪一格？）'); continue; }
        if (!ids.has(cell)) violations.push(`白名单指向的格子不存在：${cell}`);
        if (why.length < 8) violations.push(`白名单条目 ${cell} 没写理由（少于 8 字）`);
        if (seen.has(cell)) violations.push(`白名单重复登记：${cell}`);
        seen.add(cell);
    }
    return violations;
}

test('★★★ t206 机制：goalId 期望只由一条规则派生（格子手写 / 白名单没理由 ⇒ 红）', () => {
    // ① 真矩阵 + 真白名单必须合规。
    assert.deepEqual(goalIdRuleViolations(MATRIX, GOALID_FALSE_WHITELIST), [],
        '矩阵里有人手写 goalId，或白名单条目没写清理由 —— 期望必须由一条规则派生');
    // ② 报告扫了多少（真实数量，不许写死）。
    assert.ok(MATRIX.length >= 30, `★ 矩阵格子数要报出来（本次 ${MATRIX.length} 格）`);
    assert.equal(GOALID_FALSE_WHITELIST.length, 0,
        `★ 现在**没有**任何一格可以不带 goalId（4 工具 13 动作的每条真实返回路径都带）；`
        + `实际白名单 ${GOALID_FALSE_WHITELIST.length} 条 —— 真有豁免请写清理由`);

    // ③ 变异反证：手写 goalId ⇒ 必红。
    const mutatedCell = [{ id: 'x/1', expect: { status: null, ok: true, goalId: false } }];
    assert.ok(goalIdRuleViolations(mutatedCell, []).length > 0,
        '★★ 往格子里手写 goalId 必须被拦住（否则「把 bug 编码成期望」会再来一次）');
    // ④ 变异反证：白名单缺理由 / 指向不存在的格子 / 重复 ⇒ 必红。
    assert.ok(goalIdRuleViolations([{ id: 'x/1', expect: {} }], [{ cell: 'x/1', why: '' }]).length > 0,
        '★★ 白名单没写理由必须被拦住');
    assert.ok(goalIdRuleViolations([{ id: 'x/1', expect: {} }], [{ cell: 'nope/1', why: '这条路径确实不该带会话 id' }]).length > 0,
        '★★ 白名单指向不存在的格子必须被拦住');
    assert.ok(goalIdRuleViolations([{ id: 'x/1', expect: {} }], [
        { cell: 'x/1', why: '这条路径确实不该带会话 id' },
        { cell: 'x/1', why: '这条路径确实不该带会话 id' },
    ]).length > 0, '★★ 白名单重复登记必须被拦住');
    // ⑤ 派生函数本身：默认 true，只有白名单里的才是 false。
    assert.equal(expectedGoalIdOf('任何一格都不在白名单里'), true,
        '★ 默认必须要求带 goalId（缺了就是静默放行）');
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t218（F4）：**矩阵兜底** —— 每个工具「实际能返回的 status 集合」
//   必须被矩阵逐值登记（未登记即红）。
//   ★ 为什么需要：矩阵只钉**已登记**的格子 ⇒ 给某工具加一条**新返回路径**（新 status），
//     矩阵照样全绿（审查用变异 M7 证明）。且 `goal_note.status` 没有枚举 ⇒
//     新状态值既不撞 schema 也不撞矩阵 ⇒ 没有任何机械判据会发现它。
// ═══════════════════════════════════════════════════════════════════════════

/** 这些 status 是**嵌套字段**的（不是工具自己的 status 字段），不算「未登记」。 */
const NESTED_STATUS_VALUES = new Set(['open', 'complete']);

/**
 * 跑一个动作，**捕获异常**：返回 `{value, thrown}`。
 *
 * ★ t220：这里要判的正是「有多少次把异常抛给了宿主」——所以异常必须被**记下来**，
 *   而不是让用例自己炸掉（用例炸掉只能说明「有一个抛了」，说不清是哪一路、也说不清几条）。
 *
 * @param {Map<string, any>} byName 工具表。
 * @param {string} toolName 工具名。
 * @param {object} args 参数。
 * @param {object} exec 执行上下文。
 * @returns {Promise<{value: any, thrown: string}>} 返回值与被捕获的异常消息（空串 = 没抛）。
 */
async function callCapturingThrow(byName, toolName, args, exec) {
    try {
        const value = await byName.get(toolName).execute(args, exec);
        return { value, thrown: '' };
    } catch (error) {
        return { value: null, thrown: String(error?.message ?? error) };
    }
}

test('★★★ t220：账本主读抛错 ⇒ status / list / note / complete **四条都给回执**，complete 一次都不抛', async () => {
    // ★ 真机那条未过项的复现：`ledger.read` 抛错时，status / list 都给
    //   `ok:false` + `ledgerHealth:'unreadable'` + 「账本读不出来」的回执，
    //   而 **complete 把异常直抛给宿主** —— 模型拿不到任何回执（读数：收到回执＝无）。
    const { byName } = makeEnv('broken-read');
    const exec = { agent: { session: { id: 't220-broken-read' } }, callId: 'call-t220' };
    const calls = [
        ['status', 'goal_lifecycle', { action: 'status' }, true],
        ['list', 'goal_milestone', { action: 'list' }, true],
        ['note', 'goal_note', { action: 'list' }, false],
        ['complete', 'goal_lifecycle', { action: 'complete', reason: '这个目标已经全部做完了' }, true],
    ];
    const readings = [];
    for (const [label, toolName, args, needsContract] of calls) {
        const { value, thrown } = await callCapturingThrow(byName, toolName, args, exec);
        // ★ ① 四条都**不许把异常抛给宿主**。
        assert.equal(thrown, '', `★★ ${label} 把异常抛给了宿主（${thrown}）—— 模型会拿不到任何回执`);
        // ★ ② 四条都要有「回执信封」：ok 是布尔、message 是非空字符串。
        assert.equal(typeof value?.ok, 'boolean', `★ ${label} 的 ok 必须是布尔（实际 ${typeof value?.ok}）`);
        assert.ok(String(value?.message ?? '').trim() !== '', `★ ${label} 必须给一句人话（message 不能空）`);
        // ★ ③ 需要契约的那三路：必须是失败回执 + 同一个健康度词。
        if (needsContract) {
            assert.equal(value?.ok, false, `★★ ${label} 读不出来时必须给 ok:false（不许说成成功）`);
            assert.equal(value?.ledgerHealth, 'unreadable',
                `★★ ${label} 必须用与另外两路**同一个词** ledgerHealth='unreadable'（实际 ${String(value?.ledgerHealth)}）`);
            assert.match(String(value?.message ?? ''), /账本读不出来/u,
                `★★ ${label} 的 message 必须说清「账本读不出来」（实际：${String(value?.message).slice(0, 60)}）`);
        }
        readings.push(`${label}: ok=${String(value?.ok)}｜health=${String(value?.ledgerHealth ?? '（无）')}`);
    }
    // ★ ④ complete 那一路还要带「这次是降级读数」的标记（与 status/list 的读失败同一语义）。
    const complete = (await callCapturingThrow(byName, 'goal_lifecycle',
        { action: 'complete', reason: '这个目标已经全部做完了' }, exec)).value;
    assert.equal(complete?.readDegraded, true, '★★ complete 的读失败回执必须标 readDegraded=true');
    assert.equal(complete?.kind, 'complete', '★ 回执要说清是哪一动作失败的');
    assert.match(String(complete?.nextStep ?? ''), /下一步/u, '★ 与 status / list 同口径：读失败也要给下一步');
    console.log(`  ✔ t220 读数：四条路都给了回执、complete 零抛出 —— ${readings.join(' ｜ ')}`);
});

test('★★★ t220 变异反证：把 complete 的 try/catch 去掉 ⇒ 判据必红（源码级 + 行为级双证）', async () => {
    const toolsFile = path.join(ROOT, 'src', 'tools.js');
    const source = fs.readFileSync(toolsFile, 'utf8');

    /**
     * 判「complete 的账本主读有没有被 try/catch 包住」。
     *
     * ★ 为什么要源码级这条：行为用例证明「现在不抛」，但**下一个人**完全可能把
     *   try/catch 去掉而行为用例正好没跑到（比如他又加了一条早退）。
     *   这里直接定位那段代码，要求 `ledger.read(goalId)` 出现在 try 块里。
     *
     * @param {string} text 源码文本。
     * @returns {string[]} 违规说明（空 = 通过）。
     */
    const violations = (text) => {
        const at = text.indexOf('const handleComplete = async (');
        if (at < 0) return ['找不到 handleComplete 的定义（锚点变了）'];
        const body = text.slice(at, at + 6000);
        const readAt = body.indexOf('await ledger.read(goalId)');
        if (readAt < 0) return ['handleComplete 里找不到 `await ledger.read(goalId)`（锚点变了）'];
        // 往前找最近的 try {：中间不许出现「已经走完一个 try 块」的迹象。
        const before = body.slice(0, readAt);
        const lastTry = before.lastIndexOf('try {');
        if (lastTry < 0) return ['complete 的账本主读**没有被 try 包住** ⇒ 读失败会把异常抛给宿主'];
        // try 与 read 之间若有 `} catch` 收尾，说明这个 try 已经结束了（read 在块外）。
        const between = before.slice(lastTry);
        if (between.includes('} catch')) {
            return ['complete 的账本主读**在 try 块之外** ⇒ 读失败会把异常抛给宿主'];
        }
        if (!/\} catch \(error\) \{[\s\S]*completeReadFailure/u.test(body)) {
            return ['complete 的 catch 里没有走 completeReadFailure 回执'];
        }
        return [];
    };

    assert.deepEqual(violations(source), [], '★★ 真源码必须过（complete 的读失败走回执）');

    // ★ 变异：把那两处 try/catch 拆掉（模拟「有人把护栏删了」）⇒ 判据必须报出来。
    const mutated = source
        .replace(/\n        let current = null;\n        try \{\n            current = await ledger\.read\(goalId\);\n        \} catch \(error\) \{\n[^\n]*\n            return completeReadFailure\(goalId, error\);\n        \}/u,
            '\n        const current = await ledger.read(goalId);');
    assert.notEqual(mutated, source, '★ 变异必须真的改动源码（否则反证是假的）');
    const after = violations(mutated);
    assert.ok(after.length >= 1, `★★ 去掉 try/catch 之后判据必须红（实际：${JSON.stringify(after)}）`);

    // ★ 行为级反证：把变异版**真的跑起来**不行（整张模块图太重），
    //   但可以用「同一套注入」证明护栏在起作用：现在的实现零抛出（上一条用例已断言），
    //   这里再钉一次「同一场景下抛出的门只可能是它」。
    const { byName } = makeEnv('broken-read');
    const exec = { agent: { session: { id: 't220-mutation' } }, callId: 'call-t220m' };
    const { thrown } = await callCapturingThrow(byName, 'goal_lifecycle',
        { action: 'complete', reason: '这个目标已经全部做完了' }, exec);
    assert.equal(thrown, '', `★★ 现阶段 complete 在该场景 throw 次数必须为 0（实际抛了：${thrown}）`);
});

test('★★★ t218 F4：每个工具实际可能的 status 集合必须被矩阵逐值登记（未登记即红）', () => {
    const toolsFile = path.join(ROOT, 'src', 'tools.js');
    const actual = toolStatusSets({ toolsFile });
    const seen = [];
    for (const [tool, info] of Object.entries(actual)) {
        assert.deepEqual(info.unresolved, [],
            `★★ ${tool}：这些 status 解析不出值 ⇒ 判据会失真（${info.unresolved.join('；')}）`);
        assert.ok(info.statuses.length > 0, `★ ${tool} 必须解析出至少一个 status（实际 ${info.statuses.length}）`);
        const covered = new Set(MATRIX.filter((one) => one.tool === tool && one.expect.status !== null)
            .map((one) => one.expect.status));
        const missing = info.statuses.filter((one) => !covered.has(one) && !NESTED_STATUS_VALUES.has(one));
        seen.push(`${tool}: ${info.statuses.length} 个值，矩阵登记 ${covered.size} 个`);
        assert.deepEqual(missing, [],
            `★★ ${tool}：源码能返回但矩阵**没登记**的 status：${missing.join('、')}\n`
            + '（要么给它加一格矩阵（钉住那条真实返回路径），要么在 NESTED_STATUS_VALUES 里说明它为什么不是工具自己的 status）');
    }
    console.log(`  ✔ t218 F4 读数：${seen.join('｜')}`);

    // 变异反证：给 goal_note 的处理函数塞一个新 status ⇒ 必须报「未登记」。
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-f4-'));
    try {
        const copy = path.join(dir, 'tools.js');
        const source = fs.readFileSync(toolsFile, 'utf8');
        const marker = 'const handleNoteAdd = async (args = {}, exec = {}) => {';
        assert.ok(source.includes(marker), '★ 变异锚点必须存在（handleNoteAdd 的定义）');
        fs.writeFileSync(copy, source.replace(marker, `${marker}\n        if (exec?.probe === true) return { ok: true, status: 'deferred' };`), 'utf8');
        const mutated = toolStatusSets({ toolsFile: copy });
        assert.ok(mutated.goal_note.statuses.includes('deferred'),
            `★★ 变异必须被扫出来（实际：${JSON.stringify(mutated.goal_note.statuses)}）`);
        const covered = new Set(MATRIX.filter((one) => one.tool === 'goal_note' && one.expect.status !== null)
            .map((one) => one.expect.status));
        assert.ok(!covered.has('deferred'),
            '★★ 矩阵本来就没有 deferred 这一格 ⇒ 这条判据必须把「新返回路径」变成红');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ t222：连 `currentRevision` 都抛错 ⇒ 四条路 + note 三条动作**全部零抛出**（回执形状与 status 一致）', async () => {
    // ★ 真机那条的复现：`goal_note` 的 `revision: await ledger.currentRevision(goalId)` 是
    //   **在对象字面量里**求值的 —— 账本一抛错，**正在组装的那条回执**整个炸掉，
    //   异常直飞宿主（读数：`note THROW: boom`）。t220 修好 complete 之后才发现的同族第二处。
    const ledger = createLedger(memoryLedgerPort());
    const broken = Object.create(ledger);
    for (const method of ['read', 'currentRevision', 'history', 'state', 'notes']) {
        Object.defineProperty(broken, method, { value: async () => { throw new Error('boom'); } });
    }
    const defs = buildGoalToolDefinitions({
        ledger: broken,
        downgradeApproved: async () => true,
        userSpokeAtLookup: () => Date.now(),
        appendPendingSettle: () => true,
    });
    const byName = new Map(defs.map((one) => [one.name, one]));
    const exec = { agent: { session: { id: 't222-all-broken' } }, callId: 'call-t222' };
    const calls = [
        ['status', 'goal_lifecycle', { action: 'status' }, true],
        ['list', 'goal_milestone', { action: 'list' }, true],
        ['note(list)', 'goal_note', { action: 'list' }, false],
        ['note(add)', 'goal_note', { action: 'add', text: '顺便把文档也补了', cue: { keywords: ['文档'] } }, false],
        ['note(settle)', 'goal_note', { action: 'settle', id: 'q1', status: 'done', reason: '已经补完了' }, false],
        ['complete', 'goal_lifecycle', { action: 'complete', reason: '这个目标已经全部做完了' }, true],
    ];
    const readings = [];
    for (const [label, toolName, args, needsContract] of calls) {
        const { value, thrown } = await callCapturingThrow(byName, toolName, args, exec);
        // ★ ① 一个都不许把异常抛给宿主。
        assert.equal(thrown, '', `★★ ${label} 把异常抛给了宿主（${thrown}）—— 模型拿不到回执`);
        // ★ ② 每条都要有回执信封。
        assert.equal(typeof value?.ok, 'boolean', `★ ${label} 的 ok 必须是布尔`);
        assert.ok(String(value?.message ?? '').trim() !== '', `★ ${label} 必须给一句人话`);
        // ★ ③ 需要契约的那三路：形状与 status 一致（ok:false + 同一个健康度词 + 说清读不出来）。
        if (needsContract) {
            assert.equal(value?.ok, false, `★★ ${label} 必须是 ok:false`);
            assert.equal(value?.ledgerHealth, 'unreadable', `★★ ${label} 的 ledgerHealth 与 status 同一个词`);
            assert.match(String(value?.message ?? ''), /账本读不出来/u, `★★ ${label} 要说清「账本读不出来」`);
        }
        readings.push(`${label}: ok=${String(value?.ok)}｜health=${String(value?.ledgerHealth ?? '（无）')}`);
    }
    // ★ ④ note 那三路另有一个「回执不许因为一个展示数字而炸掉」的硬要求：
    //   修订号读不到就按 0 记（`revisionOrZero`），**不许**因此把回执丢掉。
    const noteList = (await callCapturingThrow(byName, 'goal_note', { action: 'list' }, exec)).value;
    assert.equal(noteList?.revision, 0, '★★ note(list) 读不到修订号时必须按 0 记（回执照给）');
    console.log(`  ✔ t222 读数：${calls.length} 条路全部零抛出 —— ${readings.join(' ｜ ')}`);
});
