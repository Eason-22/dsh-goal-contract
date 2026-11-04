# dsh-goal-board

**会话目标的「宪法 + 违宪审查」** —— 给一次会话立一份目标契约（objective / allow / deny / acceptance），
把 append-only 变更台账记下来，用**确定性规则**找出偏离（路径 / 命令 / 无理由改目标 / 长期无进展），
命中硬信号就走审批卡片让**用户拍板**。

- 出处与设计意图：[`ORIGIN.md`](./ORIGIN.md)（自建插件，不是上游 fork）
- 当前实现到哪一步：**看下面这份清单**

> ⚠ 本插件是**质询器 + 记账员**，不是安全边界。
> 模型只能提案，契约与修订由用户拍板。

---

## 当前状态：批次一 · 第 5 单（目标选项卡 + 变更台账时间线）

### ✅ 已实现

| 项 | 位置 | 说明 |
| --- | --- | --- |
| 插件包元数据 | `package.json` | `name=dsh-goal-board`、`version=0.1.0`、`type=module`、`private=true`、`exports["."]=./src/index.js`（**不写 `main`**，原因见文末「源码目录为什么是 src/」）、`exports["./client"]=./dist/client.js`（客户端入口）、`exports["./locale/*.json"]`、`exports["./icon"]`；`dsh.client={platform:"web",immediately:true,inject:["@deepseek-ai/dsh-client-ui-conversation"]}`（照官方模板） |
| 组合层声明 | `cordis.patch.yml` | `- insert: [{ id: dsh-goal-board, name: dsh-goal-board, config: {} }]`（id 与包名一致） |
| 展示资源 | `locale/en.json`、`locale/zh.json`、`icon.svg` | `meta.title` / `meta.description` 双语；图标是原创的圆环 + 靶心（不引外部资源） |
| 插件入口 | `src/index.js` | `export const name` + `export function apply(ctx, config)`；挂载时建账本 → 注册四个目标工具 → 接漂移守卫 → 接 LLM 二审 → 注册只读状态路由 → `ctx.provide('goalBoard', …)` 注册服务 |
| 插件服务 | `src/index.js` | `createGoalBoardService()`：带账本、工具清单、当前会话 id、软信号清单、二审结论清单；`stage:'llm-critic'`、`implemented:['contract-ledger','goal-tools','drift-rules','goal-tab','llm-critic']` |
| 目标契约存储 | `src/ledger.js` | 四段契约 `objective/allow/deny/acceptance` + 规整/差异/空契约判定（纯函数） |
| append-only 变更台账 | `src/ledger.js` | 条目 `{revision, at, kind:'declare'|'amend'|'ack', from, to, reason, by}`；只追加、记录冻结；`read/append/history/currentRevision`；端口：内存端口（测试）+ 生产端口（宿主 storage-domain，拿不到就退化成 stateDir 下的 JSON 文件并 **warn**） |
| 四个目标工具 | `src/tools.js` | `goal_declare` / `goal_amend`（**reason 必填且 ≥ 8 字**，不合格不写账本）/ `goal_ack`（记理由、不推进修订号）/ `goal_history`（正序、含 reason 与 from→to）；宿主契约：output 一律 `{schema, render}` |
| 确定性漂移规则 | `src/rules.js` | `evaluateAction({contract, action})` → `{verdict:'ok'|'soft'|'hard', rule, detail}`；规则：`path-denied` / `path-not-allowed` / `command-denied`（hard）、`no-progress`（≥6 轮，soft）；路径归一化 + `**` 前缀匹配；**纯函数、零副作用、同输入同输出** |
| 漂移守卫接线 | `src/index.js` | 挂在宿主 `ctx.tools.guard`（单调守卫：被拒就不会被别的监听器翻回来）；hard → 中文拒绝文本（规则名 + 命中边界 + 怎么办）；soft → 不拦，记 warn 并进 `service.softSignals`（下一单 LLM 二审的接口）；**没有契约 → 一律放行** |
| 只读状态路由 | `src/state-route.js` | `GET /_dsh/goal-board/state?sessionId=…` → `{ok, sessionId, contract, revision, entries}`；**只允许当前会话**（别的 id → 403，不回任何契约内容）；没有契约 → 200 + 空契约 |
| 「目标」选项卡 | `src/client.js` | 注册 `conversation.view`（id `dsh-goal-board`、label「目标」、order 40 排在已装插件之后）；**产物导出 `{ inject, apply }`**（官方模板形状：插件身份由 `window.__ModuleLoader__.load({ id: 'dsh-goal-board' })` 的 id 决定，导出对象不导出 name）；有契约显示 objective/revision/allow/deny/acceptance + 变更台账时间线（时间、kind、from→to 摘要、reason）；无契约显示**草稿态**（建议目标 + 「让模型调 goal_declare」的提示）；视觉只用 `var(--dsw-*)` 变量 |
| 客户端构建 | `src/client.js`（构建段）→ `dist/client.js` | `npm run build:client`（= `node src/client.js`）：零依赖、确定性、可重复执行；产物带源码 sha256，源码改了没重建会被用例当场发现 |
| LLM 二审（软信号） | `src/critic.js` | 软漂移信号交给云端模型做一次独立判断：用 `ctx.get('llm')` 的 `stream()`（provider/model 可配，默认 `deepseek-account` / `deepseek-flash`），要求只回 JSON `{verdict, reason, suggestion}`；**只记录不拦截**（硬拦截永远只由确定性规则做）；**失败一律降级**（无 llm / 超时 / 非法 JSON → 记 warn、按 `none` 处理，绝不判罪）；节流：同会话每 N 轮最多一次（默认 10），同一信号指纹不重复送审 |
| 测试垫片 | `test/index.js` | Node v24 的 `node --test <目录>` 不展开目录，靠这个垫片把用例装进来；并自带「新增用例必须被引用」的防复发自检 |
| 用例（77 条） | `test/*.test.mjs` | 冒烟（含**真实 Cordis 挂载**）/ 上游内核 / 账本 / 工具 / 漂移规则 + 守卫 / 状态路由 / 面板与构建产物 / LLM 二审（正常、非法 JSON、无 llm、节流） |
| 出处说明 | `ORIGIN.md` | 自建声明、契约四段、append-only 台账、硬信号 vs 软信号、模型只能提案、批次划分 |
| 状态清单 | `README.md`（本文件） | 已实现 / 未实现 |

### ❌ 未实现（**还没有一行实现代码，不要当成已实现**）

| 项 | 计划批次 | 备注 |
| --- | --- | --- |
| 硬信号审批卡片（三选一：放行 / 修订契约 / 中止） | 批次一 | **还没做**；现在 hard 命中直接拒绝并给中文原因 |
| 面板的**写操作**（点「确认为目标」直接写契约） | —— | 本版本面板**只读**：改契约只能由模型调 `goal_declare` / `goal_amend`（见下「面板的限制」） |
| 对既有插件的任何改动 | —— | 本插件**不**改动 `dsh-goal-local` / `dsh-agent-teams` 等任何既有插件 |

### 📌 LLM 二审的边界（如实说明）

- **只记录、不拦截**：模型的结论写进 `service.criticReviews` 与日志，供人看、供 UI 展示。
  硬拦截（`path-denied` / `path-not-allowed` / `command-denied`）**永远只由确定性规则决定**。
- **失败一律降级**：没有 llm 服务 / 超时 / 模型返回非法 JSON / 适配器报错 —— 全部记一条 warn，
  按 `verdict: 'none'`（= 没当成一次有效评审）处理，**绝不抛错、绝不判罪**。
  一个拿不准的评审器比没有评审器更危险：它会让人误以为「已经查过了」。
- **节流**：同会话每 N 轮最多评审一次（默认 10，可配）；同一信号指纹（rule + detail）不重复送审。
- **配置**（组合层 `config.critic`，都可省）：

  ```yaml
  - insert:
      - id: goal-board
        name: dsh-goal-board
        config:
          critic:
            provider: deepseek-account   # 默认
            model: deepseek-flash        # 默认
            rounds: 10                   # 同会话每 N 轮最多一次
            timeoutMs: 15000              # 超时按 none 处理
  ```

  > 宿主没有 `llm` 服务时（无模型插件的宿主），二审自动降级成「不评审」并记 warn —— 插件照常工作。

### 📌 面板的限制（如实说明）

1. **只读**：面板只展示契约与台账，不替用户改契约。要确立或修改目标，让模型调
   `goal_declare`（首次声明）或 `goal_amend`（修订，**必须写清理由**，≥ 8 个字符）。
2. **只查当前会话**：状态路由只认「当前会话」（最近一次跑过工具的那个会话）。
   拿别的会话 id 来查一律 403 —— 不存在越权读别的会话目标这回事。
3. **会话 id 从选项卡 props 里尽力取**（`sessionId` / `session.id` / `agent.session.id` / `agent.id`），
   取不到就显示草稿态并提示。
4. **客户端产物要先构建**：`npm run build:client`（`dist/client.js` 由 `src/client.js` 生成，
   产物里带源码 sha256，用例会核对「产物与源码是否同步」）。

---

## 怎么跑测试

工作区根目录：

```bash
node --test plugins/dsh-goal-board/test/
```

插件目录内：

```bash
npm test          # 等价于 node --test test/
```

> `node --test <目录>` 在 Node v24 **不展开目录**，会把目录当入口模块；
> `test/index.js` 这个垫片就是为此存在（少了它验收命令会 MODULE_NOT_FOUND）。
> 新增用例时记得在垫片里引用，否则验收命令跑不到它 —— 垫片自带自检，漏引当场报错。

## 怎么挂载

组合层（`cordis.patch.yml`）已经声明了这一行；把它装进 profile 即可：

```yaml
- insert:
    - id: dsh-goal-board
      name: dsh-goal-board
      config: {}
```

`config` 目前为空对象（批次一没有配置项）。后续单据落地配置项时，
请在 `cordis.patch.yml` 里补默认值，并同步更新本文件的「已实现」清单。

## 怎么构建客户端

```bash
npm run build:client     # = node src/client.js → dist/client.js
```

- 产物 `dist/client.js` 是**浏览器普通脚本**（宿主用 `window.__ModuleLoader__.load(...)` 加载它），
  所以里面没有 `import` / `export` / `import.meta`。
- 构建**零依赖**：本机 profile 里没有可用的 esbuild（官方插件那份是它自己 node_modules 里的
  devDependency，别的包用不了），所以用一段确定性的转换：去掉 `export` 前缀 → 去掉构建段 →
  包进宿主要求的 loader 工厂。
- 产物首行带**源码 sha256**：源码改了没重新构建，用例（`test/panel.test.mjs`）会当场失败。
- 构建**可重复执行**：连跑两次，字节数与哈希都不变。

## 目录结构

```
plugins/dsh-goal-board/
├─ package.json          # 包元数据 + scripts.build:client / scripts.test
├─ cordis.patch.yml      # 组合层声明（insert 一行）
├─ src/
│  ├─ index.js           # Cordis 插件入口：建账本 → 注册工具 → 接守卫 → 注册状态路由 → provide 服务
│  ├─ ledger.js          # 目标契约存储 + append-only 变更台账（端口化存储）
│  ├─ tools.js           # 四个目标工具（declare / amend / ack / history）
│  ├─ rules.js           # 确定性漂移规则（纯函数）
│  ├─ critic.js          # LLM 二审：软信号的结构化评审 + 失败降级 + 节流
│  ├─ state-route.js     # 只读状态路由 /_dsh/goal-board/state
│  ├─ client.js          # 「目标」选项卡 + 客户端构建入口（构建段 → dist/client.js）
│  └─ upstream/          # 上游语义内核（MIT，见 NOTICE），冻结不改
├─ dist/
│  └─ client.js          # 客户端构建产物（由 npm run build:client 生成）
├─ locale/
│  ├─ en.json            # 展示元信息（meta.title / meta.description）
│  └─ zh.json
├─ icon.svg              # 插件图标（原创：圆环 + 靶心）
├─ test/
│  ├─ index.js           # 入口垫片（node --test <目录> 需要它）
│  ├─ smoke.test.mjs     # 冒烟 + 真实 Cordis 挂载
│  ├─ upstream.test.mjs  # 上游内核用例
│  ├─ ledger.test.mjs    # 账本用例
│  ├─ tools.test.mjs     # 工具用例
│  ├─ rules.test.mjs     # 漂移规则 + 守卫接线用例
│  ├─ state-route.test.mjs # 状态路由用例
│  ├─ panel.test.mjs     # 面板格式化 + 构建产物用例
│  └─ critic.test.mjs    # LLM 二审用例（正常 / 非法 JSON / 无 llm / 节流）
├─ ORIGIN.md             # 出处 + 设计意图 + 批次划分
└─ README.md             # 本文件：已实现 / 未实现清单
```

> **源码目录为什么是 `src/`，以及 `package.json` 里为什么没有 `main`**
>
> 代码知识图谱的构建器（`plugins/dsh-codekg/kg_build_js.mjs` 的 `packageEntryEvidence`）有
> 一条「构建产物目录」启发式：**`package.json` 的 `main` / `module` / `types` / `typings`
> 指向哪个目录，哪个目录就被当成构建产物整个跳过**（与目录名叫什么**无关** —— `lib`、
> `src`、`dist` 一视同仁）。
> 后果：源码在图谱里隐形，后续实现单的图谱闸看不到真实变更、判「没有授权任何改动」，收不了口。
>
> 所以本仓的规矩是两条：
> 1. **源码放 `src/`**（不在 `lib/`、不放在任何会被入口字段指到的目录）；
> 2. **入口字段不许指向子目录** —— 不写 `main`，只用标准形状的
>    `exports: { ".": "./src/index.js" }`（构建器只对 `exports` 顶层出现
>    `types`/`import`/`require`/`default`/`node`/`browser` 键时才会产出目录证据，
>    `"."` 这个键不产生产生证据）。
>
> Node 侧不受影响：有 `exports` 时 `main` 本来就不参与解析（工作区里
> `dsh-autorestart` / `dsh-codekg` / `dsh-dispatch-guard` / `dsh-github-guard` /
> `dsh-intake-gate` / `dsh-release-board` 都是这个形状，照常加载）。
>
> **别把源码搬回 `lib/`，别给 `main` 补回子目录路径，也别去改构建器。**
> 冒烟用例里有一条专门守这个（`package.json 的入口字段不指向任何子目录`）。
