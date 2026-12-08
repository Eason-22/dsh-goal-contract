# 0.3.1 真机验收：WSL 托管 dsh web（端口 5601）

- **日期**：2026-12-08
- **版本**：`dsh-goal-contract` 0.3.1（源码 commit `6896e24`）
- **环境**：WSL Ubuntu-22.04 托管 `dsh web`（端口 5601），插件以 `link:` 软链加载（`/home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract` → 插件仓），宿主 bootId `dea0f52e-f9fe-4191-9df2-89abf23e7611`，pid 5130
- **怎么访问**：Windows 侧 `http://127.0.0.1:5601/?token=…`（`wslrelay` 自动桥接，未改 host）
- **探针脚本**：`C:/Users/Administrator/AppData/Local/Temp/round-01.mjs` … `round-10.mjs`（未入版本库，按「用完即删」处理）

## 一、用例与判据（预期什么 / 怎么算对）

| # | 类型 | 判据 | 怎么算对 |
|---|---|---|---|
| 1 | 正常路径 | 页面打开后，插件自己画的元素出现在 snapshot 里 | 出现「未创建目标：…先在『目标契约』里声明目标」「待答问题」两个由本插件渲染的按钮 |
| 2 | 正常路径（**本版核心**） | 盘上 `critic-config.json` 写 `enabled:true` → **重启实例** → 设置页「怎么审」应把「当前使用」标在「加上大模型复核」上 | snapshot 里 `radiobutton` 分组中，「当前使用」紧跟「加上大模型复核」；若标在「只用代码核对」上即为未修复 |
| 3 | 回归 | 设置页能打开、审法两组与主/兜底模型都在，页面无报错条 | snapshot 出现「怎么审」「主模型」「兜底模型」；无 `cannot get required service` 一类错误文案 |

## 二、怎么跑的

```bash
# 1) 起实例（幂等）
wsl.exe -d Ubuntu-22.04 -- bash /mnt/c/Users/Administrator/.dsh/skills/dsh-hosted-ui-verify/scripts/instance-up.sh 5601 60

# 2) 把实例自己的 critic-config.json 改成 enabled:true（用 node 写，保证无 BOM）
wsl.exe -d Ubuntu-22.04 -- bash -c "cd /home/fg/.dsh/storages/dsh-goal-contract && node -e \"...o.enabled=true; fs.writeFileSync(...)\""
# 读数：写入后 enabled = true

# 3) 重启实例（让插件重新读盘）
#    注意：不要用 pkill -f 匹配整条命令行（会杀掉自己），先读 pid 再 kill
#    重启后 bootId 6397b2b5… → dea0f52e…，pid → 5130，token 换新

# 4) ego 探针逐步点：首页 → 发一句话进会话 → 点「目标契约」页签 → 点「设置」
ego-browser nodejs -e "await import('file:///C:/Users/Administrator/AppData/Local/Temp/round-10.mjs')"
```

## 三、原始读数（snapshot 原文，不转述）

**用例 1（插件元素在页面上）**：

```
button "未创建目标：本会话还没有目标或里程碑，先在「目标契约」里声明目标，再回来开启同步" [ref=102]
button "待答问题（已全部回答）" [ref=103, loc=css:button[aria-label="待答问题（已全部回答）"]]
```

**用例 2（重启后审法读回，本版核心）**：

```
text "怎么审"
radiogroup "审法（二选一）"
  radiobutton [ref=165]
    text "只用代码核对"
    text "验收只看命令退出码、文件里有没有这段字、账本记录，一个模型都不调。"
  radiobutton [ref=166]
    container
      text "加上大模型复核"
      text "当前使用"
    text "机器核对完，再让大模型判一次语义。更准，但每次验收会多花几十秒。…"
```

**用例 3（回归）**：

```
text "主模型"      → combobox deepseek-account / deepseek-flash / 默认
text "兜底模型"    → 同上
```
页面无 `cannot get required service` 一类错误文案。

**环境读数**：重启前 bootId `6397b2b5-c7ca-451e-8ff3-a9099e8dd561` / pid 3814；重启后 bootId `dea0f52e-f9fe-4191-9df2-89abf23e7611` / pid 5130（真的换了进程）。插件版本：实例 profile 里 `package.json` = `0.3.1`。

## 四、结论

**过了（3 条用例）**。其中用例 2 是本版修复的直接证据：盘上存 `enabled:true`，**进程重启后**设置页仍把「当前使用」标在「加上大模型复核」上——修复前这里会退回「只用代码核对」。

## 五、证据文件

- 截图：`C:/Users/Administrator/AppData/Local/Temp/goal-contract-web-verify/shot-09-settings.png`（+ shot-01/05/07/08），**未入版本库**
- snapshot 原文：本文件第三节已逐行贴出
- 探针脚本：`round-01.mjs` … `round-10.mjs`（同目录，未入版本库）

## 六、限制（如实写）

- **红条/真停轮没有在 web 端触发**：需要在真实会话里制造连续重复输出或工具连续失败，无法受控构造；本版这三项的行为读数来自桌面端目视确认（见 `2026-12-08-forced-interrupt-real-host.md`）与单元层（见 `2026-12-08-forced-interrupt-and-critic-flag.md`），**不在本记录内**。
- **边界与失败路径未单独构造**：没有做「把实例杀掉 / 断依赖再打开设置页」这类失败注入。
- 本记录只覆盖「设置页读回 enabled」这一条本版修复；其余界面元素属 0.3.0 口径，不作本版结论。
