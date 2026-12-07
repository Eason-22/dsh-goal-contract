# 2026-12-07 · 核实「抽取模型默认跟随二审主模型」（对外说明曾写错，已按代码改正）

## 日期

2026-12-07

## 版本

- 被测插件：`dsh-goal-contract` `0.3.0`（**尚未发布**；本记录只针对工作区这一份源码）
- 源码 commit：`65d3e9b`（`git rev-parse --short HEAD` 输出）
- 本轮**没有改任何源码**：`git status --porcelain` 只有 `M README.en.md` / `M README.md` / `M package.json` 三条（都是文档与 npm 简介的未提交改动，源码文件一个都没动）

## 环境

- 宿主类型：**Windows 桌面**（本轮只跑 Node 单测，没有启动宿主、没有碰用户正在用的桌面版 DSH）
- OS / 平台：`win32 x64`
- Node：`v24.22.1`
- 插件加载方式：直接对工作区源码跑 `node --test`（不是 npm 版本）

## 测什么（判据）

1. **新装用户的抽取模型到底拿到哪一对 provider / model**：配置文件里没有 `routeExtract` 这一项、也没有 profile 的 card 配置时，解析结果应当是**二审那组的默认值**（`deepseek-account` / `deepseek-flash`），**不是** `siliconflow` / `Qwen/Qwen3-8B`。
2. **硅基流动那一对常量在真实路径上走不到**：只有当「传进来的 config 的 provider/model 为空」**且**「第二个参数 fallback 的 provider/model 也为空」时才会落到常量；而二审那组由 `resolveCriticConfig` 永远填上非空默认值。
3. **抽取这一路与二审那组互不影响**：抽取落在独立字段 `routeExtract` 里，不覆盖二审那组。
4. **抽取调用失败仍然静默**：模型不可用 / 返回非法输出时不抛错、不写脏数据。

## 怎么跑的

```bash
cd /c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract
node --test --test-name-pattern="t23" test/goal-change-gate.test.mjs
```

另外三处只读核对（`grep` / 读源码，别人照着能重跑）：

```bash
# 回落顺序与口径注释
sed -n '50,78p' src/critic.js
# 二审默认值常量
sed -n '81,84p' src/critic.js
# 服务端初始化 criticState 并解析 routeExtract
sed -n '7312,7323p' src/index.js
```

## 原始读数

### ① 单测实跑输出（贴原文）

```
✔ ★★ t23：旧配置文件（没有 routeExtract）→ 路由抽取回落**二审主模型**（二审那组不动） (16.0118ms)
✔ ★★ t23：routeExtract 落在**独立字段**里，不覆盖二审那组（两组互不影响） (3.6491ms)
✔ ★★ t23：抽取调用失败（模型不可用 / 非法输出）→ 静默跳过，不抛错、不写脏数据 (24.7435ms)
ℹ tests 3
ℹ suites 0
ℹ pass 3
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 219.9311
```

### ② 代码原文（贴原文）

`src/critic.js:58-67`（回落顺序，口径注释 + 实现）：

```
//   ★★ 2026-11-25（task-25 第 4 条）：**默认跟随二审主模型** ——
//   用户原话：「改成默认值是主模型（你带代码的默认就行，不要动我现在的）」。
//   回落顺序：抽取模型自己配的 → 二审主模型（source.provider / source.model）
//   → profile 的 card 配置 → 常量（siliconflow / Qwen3-8B）。
const primaryProvider = text(source.provider, '');
const primaryModel = text(source.model, '');
const out = {
    provider: text(route.provider, text(primaryProvider, text(fallback.provider, ROUTE_EXTRACT_DEFAULT_PROVIDER))),
    model: text(route.model, text(primaryModel, text(fallback.model, ROUTE_EXTRACT_DEFAULT_MODEL))),
};
```

`src/critic.js:81-84`（二审默认值，永远非空）：

```
export const CRITIC_DEFAULT_PROVIDER = 'deepseek-account';
export const CRITIC_DEFAULT_MODEL = 'deepseek-flash';
```

`src/index.js:7312-7323`（服务端初始化：`plain?.critic` 不存在时 `resolveCriticConfig` 仍填默认值，随后 `routeExtract` 从 `criticState` 解析）：

```
const criticConfig = resolveCriticConfig(plain?.critic);
const criticOverride = readCriticOverride(diagnosticDir, { logger });
let criticState = { ...criticConfig, ...(criticOverride ?? {}) };
criticState.routeExtract = resolveRouteExtractConfig(criticState, plain?.card ?? {});
```

### ③ 对外说明里曾写错的地方（本轮已按代码改正）

| 位置 | 改正前 | 改正后 |
| --- | --- | --- |
| `README.md` 「抽取模型的默认」一段 | 「抽取模型的默认 = `siliconflow` / `Qwen/Qwen3-8B`」；「旧配置没有这一项 → 自动回落默认（siliconflow / Qwen3-8B）」 | 「抽取模型的默认 = 跟随二审主模型（新装用户实际拿到 `deepseek-account` / `deepseek-flash`）」+ 回落顺序 + 「硅基流动那一对常量只是兜底，真实路径走不到」 |
| `README.en.md` 同一段 | 同上（英文版） | 同上（英文版） |

## 结论

**过了。** 四条判据全部成立：抽取模型默认跟随二审主模型；硅基流动常量在真实路径上走不到；两组互不影响；失败静默。

**对外说明原先写错了，代码与测试是对的** —— 已按代码改正两份 README；**源码一个字节都没改**。

## 证据文件

- 单测：`test/goal-change-gate.test.mjs`（用例名「★★ t23：旧配置文件（没有 routeExtract）→ 路由抽取回落**二审主模型**（二审那组不动）」，进版本库）
- 面板侧同口径断言：`test/panel.test.mjs`（进版本库）
- 本记录本身：`docs/measurements/2026-12-07-route-extract-default-follows-critic.md`
- 没有截图 / 没有导出文件（本轮不涉及界面）

## 限制

- **只覆盖「默认值解析」这一件事**，是代码路径 + 单测层面的核实，**不是**在真宿主里开一个全新 profile 装一遍插件的端到端实测。
- 没有测「用户自己配过 `routeExtract` 之后」的行为（本轮只关心默认值）。
- 没有核实「首次安装引导」这件事 —— 结论是**当前代码里不存在任何首次安装引导**（全仓搜索零命中），本记录不对「该怎么加」下结论。
- `docs/measurements/2026-11-12-model-selection-benchmark.md` 里写的「默认路由抽取模型 = siliconflow / Qwen3-8B」是 **2026-11-12 当天**的选型结论（早于 2026-11-25 改口径），本记录不改动那份历史记录。
