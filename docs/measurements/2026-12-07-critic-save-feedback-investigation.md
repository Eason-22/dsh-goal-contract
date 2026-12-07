# 2026-12-07 · 桌面端排查：二审点「保存」看着没反应（0.3.0 · 设置页反馈）

## 日期

2026-12-07

## 版本

- 被测插件：`dsh-goal-contract` `0.3.0`（**尚未发布**；用户桌面端跑的是工作区这一份源码）
- 源码 commit：`6d3cd53`
- 本轮**没有改任何源码**

## 环境

- 宿主：用户本人的 Windows 桌面端 DSH
- 触发人：用户本人（他报障：「我二审改了点保存咋没反应？」并附两张截图）
- 他做的操作：在「目标追踪 → 设置 → 二审」里把审法从「只用代码核对」改成「加上大模型复核」，把主模型选成 `opencode-go / deepseek-v4.1-flash`，点「保存」

## 测什么（判据）

用户以为「保存没生效」。拆成两个可判定的问题：

| # | 问题 | 怎么算答完 |
|---|---|---|
| ① | 配置到底写进磁盘了吗 | 读 `critic-config.json` 的 `enabled`，并看文件修改时间是不是正好是他点保存那一刻 |
| ② | 如果写进去了，为什么他看着像没反应 | 找出「保存成功后用户能看到的反馈」是什么、在哪儿、显不显眼 |

## 原始读数

### ① 磁盘上的真实配置

`C:/Users/Administrator/.dsh/storages/dsh-goal-contract/critic-config.json`：

```json
{
  "enabled": true,
  "provider": "opencode-go",
  "model": "deepseek-v4.1-flash",
  "reasoningEffort": "low",
  "fallback": { "provider": "deepseek-official", "model": "deepseek-flash", "reasoningEffort": "low" },
  "rounds": 10,
  "timeoutMs": 120000,
  "routeExtract": { "provider": "siliconflow", "model": "Qwen/Qwen3-8B" }
}
```

文件修改时间：**2026-12-07 16:22:12**（读取时是 16:25:18，即 3 分钟前）。
用户报障就是那前后几分钟 ⇒ **时间对得上，就是他点保存那一刻写进去的。**

### ② 保存成功后界面给了什么反馈（源码定位）

| 位置 | 代码 | 用户看到的 |
|---|---|---|
| `src/client.js:12699` | `setCriticSave('已保存')` | 卡片**最底部**、保存按钮右边两个灰字「已保存」 |
| `src/client.js:12078` | `const [criticSave, setCriticSave] = useState('')` | 初值空串 —— **首屏没有这句话**，只有点过保存才出现 |
| `src/client.js:11644` | `critic.available === true && critic.enabled !== true` 才渲染黄条 | 卡片**最上面**那条黄条是唯一能看出「二审开没开」的东西 |

**两个信号隔着一整张卡片**：黄条在最上面、「已保存」在最下面；而用户改单选的区域在中间，点完保存眼睛停在底部，看不到顶部黄条的变化。

### ② 对照：同一页里别的卡片怎么处理

| 卡片 | 保存后那句话 | 位置 | 说清结果了吗 |
|---|---|---|---|
| 轮次控制 | `setTurnSaveText('已保存，下一轮就按新参数判断')`（`src/client.js:10638`） | 同款位置 | ✅ **说清了**：告诉用户「从下一轮开始生效」 |
| 二审 | `setCriticSave('已保存')`（`src/client.js:12699`） | 同款位置 | ❌ 只说「存了」，没说「变成什么样」 |

## 结论

1. **保存是成功的。** `enabled` 已是 `true`，文件时间就是他点保存那一刻。他担心的「没生效」不成立。
2. **问题在反馈设计**，而且不是二审卡独有的：同一个设置页里，**轮次控制卡早就把话说对了**（「已保存，下一轮就按新参数判断」），二审卡没跟上。
3. 因此修法不需要发明新样式 —— **照抄轮次控制卡的口径**：把那句「已保存」改成说清「现在变成哪一档、从什么时候开始生效」。

## 证据文件

- 用户截图两张（本机附件，未入库）：
  - `C:/Users/Administrator/.dsh/attachments/v1/objects/87/87aab7542aa7a529e02ad6e88542a61e5c4f0c8c5a7968b18a4db3861ea34859`
  - `C:/Users/Administrator/.dsh/attachments/v1/objects/9e/9e2db22318fd09e39275ac49db360726ec26f166683de4c9bd9873fd94d3d1e5`
- 配置文件：`C:/Users/Administrator/.dsh/storages/dsh-goal-contract/critic-config.json`
- 源码对照：`src/client.js:11644`（黄条条件）、`:12078`（反馈 state）、`:12699`（二审保存文案）、`:10638`（轮次控制保存文案，对照用）

## 限制

1. **没有复现「点保存」这个动作本身**：本轮只读了磁盘与源码，没有在界面里再点一次保存来观察那一刻的反馈。也就是说，「点保存后黄条会不会立刻消失」是**按代码推断**的（`setState` 合并服务端返回值 → 下次渲染 `enabled === true` → 黄条条件不成立），**没有当场看到**。
2. **只看了桌面端。** 托管 web 端同一个设置页没单独验这条。
3. 用户那两张截图里，第一张的「怎么审」单选仍停在「只用代码核对」、黄条也还在 —— 与第 1 条限制相关：**无法确定那张图是保存前还是保存后拍的**。
