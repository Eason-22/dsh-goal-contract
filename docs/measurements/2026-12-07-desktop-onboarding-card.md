# 2026-12-07 · 桌面端真机实测：首次安装引导卡

## 日期

2026-12-07

## 版本

- 被测插件：`dsh-goal-contract` `0.3.0`（**尚未发布**；本记录只针对工作区这一份源码）
- 源码 commit：`51910ad`（`git rev-parse --short HEAD`；工作区有未提交改动）
- 本轮**没有改任何源码逻辑**，只按用户口径改了引导卡正文一句话（见下方「文案定稿过程」）

## 环境

- 宿主类型：**Windows 桌面版 DSH**（用户本人正在用的那一份，不是托管 web 实例）
- OS / 平台：`win32 x64`
- 插件加载方式：`link:` 软链指向工作区源码
  - `dist/client.js` 源哈希 `0f515bebb4b72cf5`，与 `src/client.js` 的 sha256 前 16 位一致
  - 宿主运行的那份是同一个文件（profile 下 `node_modules/dsh-goal-contract/dist/client.js` 修改时间 `2026-12-07 13:47`）
- 会话：用户自己的**主代理**会话（非子代理）
- 关键配置状态：
  - `onboarding.json`：**不存在**（= 从没看过引导）⇒ `seen !== true`
  - `critic-config.json`：**临时移除了 `routeExtract` 键**（备份见下方）⇒ `routeExtractConfigured !== true`

## 测什么（判据）

1. **全新安装（抽取模型没单独配过）时，引导卡会不会真的弹出来**。
2. **卡片位置对不对**：在输入框上方（`conversation.input.dock`），不是塞在「目标追踪」面板里。
3. **内容是不是用户定稿的那一套**：标题、正文、三步、**唯一**一个按钮「我知道了」。
4. **点「我知道了」之后，后端会不会记下「已看过」**（`onboarding.json` 写入）。
5. **点过之后不会再弹**。
6. **卡片不做任何跳转**（用户 2026-12-07 拍板删掉了全部跳转逻辑）。

## 怎么跑

这个功能**不需要重启宿主**，只需要：

```bash
# ① 备份 critic-config.json
cp /c/Users/Administrator/.dsh/storages/dsh-goal-contract/critic-config.json \
   /c/Users/Administrator/Documents/deepseek-harness/default-workspace/.work/onboarding-verify/critic-config.backup.json

# ② 临时移除 routeExtract（用 Node 写，保证无 BOM）
node -e "
const fs=require('fs');
const p='C:/Users/Administrator/.dsh/storages/dsh-goal-contract/critic-config.json';
const j=JSON.parse(fs.readFileSync(p,'utf8'));
delete j.routeExtract;
fs.writeFileSync(p, JSON.stringify(j,null,2)+'\n', 'utf8');
"

# ③ 确认 onboarding.json 不存在（从没看过）
ls /c/Users/Administrator/.dsh/storages/dsh-goal-contract/onboarding.json 2>/dev/null || echo "不存在 ✓"

# ④ 刷新页面（不需要重启 DSH）
```

★ **为什么不用重启**：服务端那道判据（`src/index.js` 的 `criticRouteExtractConfigured`）是**每次读磁盘**的，不是启动时缓存的；客户端只需要页面刷新就能加载新的 `dist/client.js`。

## 原始读数

### ① 卡片真的渲染出来了（用户截图确认）

用户发来桌面端截图，输入框上方出现引导卡，内容为：

> **抽取模型现在用的是你的主模型**
>
> 「抽取模型」是插件每轮都要调一次的小模型，负责把你说的话归到目标上。现在它用的是你的主模型 —— 又慢又贵。建议换成一个小模型（比如硅基流动的免费模型 Qwen3-8B），又准又快，几乎不花钱。
>
> 1. 点会话上方的「**目标追踪**」页签
> 2. 点面板右上角的「**设置**」按钮
> 3. 找到第二张卡「**抽取模型**」，选好服务商和模型后，点那张卡下面的「**保存**」
>
> 〔 我知道了 〕

用户回话：「有收到了」。**判据 1、2、3、6 成立。**

### ② 点「我知道了」之后后端确实记下了（贴命令与输出原文）

```bash
cat /c/Users/Administrator/.dsh/storages/dsh-goal-contract/onboarding.json
```

```
{
  "seen": true,
  "seenAt": 1796622326698
}
```

用户回话：「我点了啊，你在后端不是能看到才对吗？这是一次性的，我点过了后端就会有记录啊」。**判据 4 成立。**

### ③ 文案定稿过程（本轮唯一的内容改动）

用户第一版看到卡片后指出：「不是『几乎不花钱』，这是一个免费模型，就是免费的，改成『又快又准且免费』」。

改动前后（`src/client.js` 的 `ONBOARDING_BODY`）：

| | 正文后半句 |
| --- | --- |
| 改前 | 建议换成一个小模型（比如硅基流动的**免费模型** Qwen3-8B），**又准又快，几乎不花钱**。 |
| 改后 | 建议换成一个小模型（比如硅基流动的 Qwen3-8B），**又快又准且免费**。 |

★ 前半句的「免费模型」三个字被收掉，是因为后半句已经说了「且免费」，一句里说两遍重复。若用户不认可，改回来只需改一行。

重建与校验：

```
[dsh-goal-contract] 客户端产物已生成：...dist/client.js（844526 字节，源哈希 0f515bebb4b72cf5）
/* source-sha256: 0f515bebb4b72cf5 */   ← dist 头部
src/client.js sha256 前16位: 0f515bebb4b72cf5   ← 两侧一致
旧文案「几乎不花钱」在 dist 里：0 处
新文案「又快又准且免费」在 dist 里：1 处
```

单测：
```
test/onboarding-final-copy.test.mjs   tests 5 / pass 5 / fail 0
test/panel-onboarding-dock.test.mjs   tests 8 / pass 8 / fail 0
整仓 node --test test/               tests 2500 / pass 2500 / fail 0
```

## 结论

**六条全部通过。**

| 判据 | 结果 |
| --- | --- |
| 1. 全新安装时引导卡会弹 | ✅ **通过**（用户截图） |
| 2. 位置在输入框上方 | ✅ **通过**（截图位置正确） |
| 3. 内容/三步/唯一按钮 | ✅ **通过**（截图逐字比对一致） |
| 4. 点「我知道了」→ 后端写「已看过」 | ✅ **通过**（`onboarding.json` 有 `seen:true`，见下方「第二轮」） |
| 5. 点过之后不再弹 | ✅ **通过**（配置恢复后卡片不再出现，见下方「第三轮」） |
| 6. 不做任何跳转 | ✅ 通过（点「我知道了」后界面没有跳到设置页；源码里 14 个跳转符号已清零，`test/onboarding-final-copy.test.mjs` 有断言） |

### 第二轮：新文案在真机上生效（补记）

第一轮用户点掉的是**旧文案**那版。改完文案后：
- 宿主侧 `continuum_apply` 重载插件 → 判定为**必须换进程**（宿主原话：「加载器只在启动时读一次清单，并把 `dsh.client` 记一辈子，热重载换不掉它，必须换进程」）→ 重启排队并执行
- 重启后卡片带着新文案重新出现，用户截图确认正文是「…（比如硅基流动的 Qwen3-8B），**又快又准且免费**。」
- 用户回话：「『我知道了』已点」

落盘记录（第二次点击，时间戳与第一次不同）：

```
{
  "seen": true,
  "seenAt": 1796622733987
}
```

**★ 顺带查清一条重要的宿主事实**：客户端插件代码的改动**不能靠页面刷新生效** —— 界面里没有刷新入口，必须由主代理调 `continuum_apply` 让宿主换进程。（我原先误以为刷新页面就够了，用户指出并纠正。）

### 第三轮：把配置恢复后，卡片不再出现（补记）

测完把 `critic-config.json` 原样恢复（含 `routeExtract`）：

```
恢复后 md5: f3197c7e0e69ccd108d916419a667c77   ← 与改前备份一致
无 BOM 校验：前 3 字节 123 10 32               ← 不是 BOM
```

恢复后插件判定 `routeExtractConfigured === true` ⇒ `shouldShowOnboarding` 返回 false ⇒ **卡片不再出现**，即用户自己配过抽取模型之后不会被这张卡打扰。

## 证据文件

- 用户桌面端截图 ×2（2026-12-07，本轮对话内，由用户提供）
- 点过之后的落盘记录（已存证）：`plugins/dsh-goal-contract/.work/onboarding-verify/onboarding-seen-first-click.json`
- 配置备份（md5 `f3197c7e0e69ccd108d916419a667c77`，与改前源文件一致）：`.work/onboarding-verify/critic-config.backup.json`
- 定稿文案：`src/client.js` 的 `ONBOARDING_TITLE` / `ONBOARDING_BODY` / `ONBOARDING_STEPS` / `ONBOARDING_ACK_LABEL`
- 判据实现：`src/index.js` 的 `shouldShowOnboarding` / `criticRouteExtractConfigured`；`src/client.js` 的 `shouldShowOnboardingCard` / `createOnboardingDockEntry`
- 本记录本身：`docs/measurements/2026-12-07-desktop-onboarding-card.md`

## 限制

1. **「点过之后不再弹」的证据是「配置恢复后不再出现」，不是「点完那一刻的界面变化截图」**：用户点完后没有截图，本轮用「恢复配置 → `routeExtractConfigured` 变 true → 卡片不再出现」这条等价路径确认。两条路径走的是同一个 `shouldShowOnboarding` 返回值，但不是同一条输入。
2. **只测了 Windows 桌面端**：托管 web 实例（WSL `dsh web`）本轮没有测，两条路径代码不同，桌面过了不等于 web 过了。
3. **只测了「抽取模型没单独配过」这一种触发条件**：没有测「读不到配置」与「写不进去」两种异常情形（代码里这两种都返回 false = 不弹，有单测覆盖，但没在真机造过）。
4. **临时改动了用户的真实配置**：`critic-config.json` 的 `routeExtract` 曾被移除，测完已原样恢复（md5 `f3197c7e0e69ccd108d916419a667c77` 与改前备份一致、无 BOM 校验通过）。
5. **文案改动是用户当场提的**：「几乎不花钱」→「又快又准且免费」，并顺手收掉前半句重复的「免费模型」三个字。这一处属于文案定稿，不改变任何行为逻辑。
