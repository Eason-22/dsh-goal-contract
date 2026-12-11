# 审查与验证记录索引（0.5.0）

> 用途：证明 0.5.0 的每个阶段都有**非实现者**（reviewer / verifier）产出的审查或验证记录。
> 每条后面是可直接打开的记录文件或任务号；判定以记录里的读数为准，不以自评。

## 一、按阶段

| 阶段 | 谁做的（非实现者） | 记录 |
|---|---|---|
| P0 验收结构 + 判定 | reviewer-1 / verifier-1 | t4/t24（审查）、t5/t9（验证记录在任务账本） |
| P1 执行方案 + 漂移 | reviewer-2 / verifier-2 | t8/t27/t29（审查）、t9（验证） |
| P2 未完结事项 + 召回 | reviewer-3 / verifier-3 | t12/t31（审查）、t13（验证） |
| P3 工具与注入收口 | reviewer-1/2 / verifier-1 | t18/t19/t20（审查与验证） |
| 0.5.0 端到端真机（多轮） | verifier 系列 | `docs/measurements/2026-12-10-int-0.5.0-web-handoff.md` 起共 12 份 |
| 机制化改造（六条机制） | reviewer-9/10/11 | t178/t182/t186/t189/t192/t195/t205（审查记录在任务账本） |
| 最终真机复验 | verifier-8 | `docs/measurements/2026-12-12-t224-final-web-verify.md` |
| 规则版归属准确率 | verifier-8（独立读数） | `docs/measurements/2026-12-11-t203-rule-route-accuracy.md` |
| 14 条验收读数（脚本原文） | 脚本自证 + 队长复核 | `docs/measurements/2026-12-12-evidence-0.5.0-readings.txt` |

## 二、判定口径

- **审查**（reviewer）：只读挑错，给 pass / needs_revision；打回后由实现者返修，再复审。
- **验证**（verifier）：跑测试与真机，按验收标准核对；有缺陷不自己修。
- **实现者自评不算**：本索引只列非实现者产出的记录；实现者自己的 output 不作为通过依据。
- 每份记录必须写清：日期、字节（HEAD/哈希）、环境（含模型配置）、测什么、原始读数、结论、限制。

## 三、怎么复核

```bash
node scripts/evidence-0.5.0.mjs   # 14 条读数，全过 exit 0
node --test test/                 # 全量：3324 条 / 0 失败
```
