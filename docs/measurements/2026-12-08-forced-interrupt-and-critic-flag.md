# 强制打断真停轮 + 二审开关写读：测试读数记录

- **日期**：2026-12-08
- **版本**：`dsh-goal-contract` 0.3.1（源码 commit `bf87788`）
- **环境**：Windows 桌面宿主（DSH 0.2.x），Node v24.22.1，插件以 `link:` 源码方式加载；宿主已于 2026-12-08T04:27Z 重启加载本版代码
- **测什么**：本次四项修复是否破坏了既有行为，以及新增用例是否真的能抓住旧 bug

## 一、判据（预期什么／怎么算对）

| # | 判据 | 怎么算对 |
|---|---|---|
| 1 | 全量测试不回归 | `node --test test/` 退出码 0，`fail 0` |
| 2 | 文本重复命中后不再调 `agent.steer` | `test/stream-breaker.test.mjs` 用例 ⑫ 通过；把实现换回旧版时该用例变红（非空转） |
| 3 | 工具失败 / 循环命中后真停轮 | `test/interrupt-wiring.test.mjs` 新增 4 条：cancel 被调一次、拿不到 agent 时不崩、未命中时绝不 cancel（对照组） |
| 4 | 三个检测器不再互相清零 | `test/interrupt-wiring.test.mjs` 新增 3 条：一个命中后另一个累计仍在；把实现换回旧版时三条全红 |
| 5 | 二审开关读得回来、写盘不抹掉 | `test/state-route.test.mjs` 两条断言：`legacy.enabled === true`、改别的参数后 `reread.enabled === true` |
| 6 | 「知道了」批量关闭 | `test/client-onboarding-hints.test.mjs` 新增 3 条：批量 dismiss 后 pick 返回 null、渲染级一次关 3 条、写失败时红条不消失 |

## 二、怎么跑的（命令原文）

```bash
# 全量（UTC，与 CI 同时区）
cd plugins/dsh-goal-contract
TZ=UTC node --test test/

# 单组
node --test test/stream-breaker.test.mjs
node --test test/text-repeat.test.mjs
node --test test/interrupt-wiring.test.mjs
node --test test/state-route.test.mjs
node --test test/client-onboarding-hints.test.mjs
```

## 三、原始读数

```
TZ=UTC node --test test/
ℹ tests 2528
ℹ suites 0
ℹ pass 2528
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 40573.8335
```

改前基线（同一台机器、同一命令形态）：`pass 2514 / fail 0`。新增 14 条用例来自本次四张单。

代码图谱复核（`codekg_workflow finish` + `codekg_diff`）：906 项变更，**越界 0 项**（`unexpected_count: 0`）。

**非空转证明（改了实现再跑）**：把「三个检测器只清自己」换回旧行为「两个都清」后，`test/interrupt-wiring.test.mjs` 变为 `pass 14 / fail 3`（三条新用例全红），改回后 17/17 全绿。

## 四、结论

过了。六条判据全部满足；新增用例在旧实现下会红，证明它们真的在守这条行为。

## 五、证据文件

- 用例文件：`test/stream-breaker.test.mjs`、`test/text-repeat.test.mjs`、`test/interrupt-wiring.test.mjs`、`test/state-route.test.mjs`、`test/client-onboarding-hints.test.mjs`（均在版本库内）
- 图谱复核 run：`dsh-codekg` 的 run `20261208-024020-067b26`

## 六、限制

- 本记录只覆盖**单元 / 接线层**。桌面端与托管 web 端的真实行为（红条、真停轮、审法不回退）另见本目录 `2026-12-08-forced-interrupt-real-host.md`。
- 没有做「模型在真实刷屏下被截断」的主动构造（无法在真机上稳定造出连续 50 次重复），该路径依赖真机偶发触发。
