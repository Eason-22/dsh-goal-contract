# 下次继续的起点（2026-11-25 14:18，用户走开前留）

> 用户原话：「这个子代理跑完你先停下来，我走开一下，回来我再触发目标推进让你继续」
> ⇒ **不要自动往下做**，等用户触发。

## 一句话状态

`dsh-goal-contract` 0.1.1 发版前收尾。第 1 条 UI 改造已完成并提交前验证（1494 全绿）；
第 2~6 条由子代理 `ui-fixer` 在 `task-25` 上执行，**已领单未交活**；
另有 2 个已定位根因的 bug（见下）尚未动代码。

## 子代理交活后要做的四件事（按顺序）

### ① 验收 ui-fixer 的活（不信它自述，自己跑）
```
cd plugins/dsh-goal-contract && node test/index.js 2>&1 | grep -E "^(✖|ℹ (tests|pass|fail))"
git diff --stat
```
判据：`fail 0`、`tests ≥ 1494`、只动了 `src/client.js` / `dist/client.js` / 第 4 条涉及的默认值文件。
不过就打回让 ui-fixer 继续改（它有上下文，别新起一个）。

### ② 补三条按钮状态口径（根因已定位，都在 `src/client.js`）

**口径 A｜「完成」只认当前契约**（`client.js:3480`）
- 现状：`finished = goalDone || nativeDone || contractCompleted`，其中 `goalDone` 读**账本 phase**（历史）
- 病：`goal_amend` 换成全新验收条后，最后一条 phase 事件仍是旧的 `complete` ⇒ 新目标 0/3 也显示「已完成」
- 改：`phase === complete` 但当前契约还有未勾完的验收 ⇒ 说明 phase 属于上一版，**不采信**

**口径 B｜「不知道」≠「不可用」**（`client.js:3401` + `:3510`）
- 现状：`available = source ? source.available !== false : false` ⇒ `source` 为 null（数据还没到）时判成不可用
- 病：面板首帧 / 请求中闪一下「无法同步」
- 改：`source === null` 单独一态「读取中…」（中性灰、不可点）；只有明确 `available === false` 才是「无法同步」

**口径 C｜失败态要能自己恢复**
- `broken`（刚才那次写入失败）只对「那一次」有效，下一次成功必须清掉，不许留成常驻

### ③ 修「目标已完成却不提示」（debug 单 D-20261125-6068）
- 现状：`considerRouteGate`（`src/index.js:3037`）在 pre-step 里**只 arm 一条待路由**，
  靠工具调用时的闸拦人，**从不注入任何文字** ⇒ 用户看到的是「什么都不说」
- 且它依赖 `outcome.completed`，而 `outcome` 来自**路由抽取模型**，模型没跑/超时就连闸都不挂
- 改：加一条 pre-step 注入——目标已完成 + 本轮人类发新话 → 说一句
  「目标已全部完成，你这一轮说的是新的：『…』，先说清是重开旧里程碑还是加新的」
  **判据从账本纯计算（goalCompletion），不经过抽取模型**

### ④ 收口发版
- 跑全量 → `codekg_workflow finish`（run `20261125-055646-bdad14`）→ 提交 → `continuum_restart` → 真机验 → 发 0.1.1

## 已确认的按钮状态矩阵（10 态，改完要逐条对）

| # | 场景 | 应显示 |
|---|---|---|
| 0 | 数据还没取到 | 读取中…（不可点） |
| 1 | 没建目标 | 未创建目标 |
| 2 | 建了 0/3，未开同步 | 已创建目标，点此开启同步 |
| 3 | 2/3，同步中且跑过轮次 | 推进中 2/3 |
| 4 | 3/3 全做完没点完成 | 已完成 |
| 5 | 走了 goal_complete | 已完成 |
| 6 | 改过目标（旧 phase 残留） | 按新契约算 |
| 7 | 暂停 | 已暂停 |
| 8 | 原生目标被删 | 同步丢了 |
| 9 | 宿主没有 goals 服务 | 无法同步（附原因） |
| 10 | 刚才那次写入失败 | 无法同步（下次成功自动恢复） |

## 发版事实（别重新查）

- 版本 `0.1.0` → **`0.1.1`**（只抬补丁号）
- **没有 git remote**（`git remote -v` 空）⇒ 推 GitHub / 建 Release 现在做不到，只能先发 npm
- 没有 `CHANGELOG.md`、没有 `docs/README.zh.md`
- `package.json` 的 `description` 是中文 13 字，**必须改成英文单句**
- npm 上 `dsh-goal-contract` **还没被占**（404）
- 上次给用户的两个选项：① 只发 npm（推荐先走）② 先建 GitHub 仓再走完整三件套 —— **他还没选**

## 当前 gits 状态
- 已提交：`f0f4f9f`（注入时机三改 + 1494 绿）
- 未提交：`src/client.js` 的第 1 条改动（`LEDGER_VISIBLE_KINDS` 白名单 + 标题）、`dist/client.js`、以及 ui-fixer 的第 2~6 条改动
