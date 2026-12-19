# Linux/WSL 复验：补记「超时」子用例跨平台修复（t26 · 验证 7）

- 验证对象：`test/idle-backfill-running-subagent.test.mjs`（t18 新增、t25 修复）在 **WSL2 Ubuntu-22.04** 上的真实表现，对照 Windows。
- 验证时间：2026-12-19 10:12–10:30（Asia/Shanghai）。验证人：verifier-2（t26）。
- 本轮**没有改任何产品代码 / 测试 / 文档**（只写本目录下的证据文件与 `raw-linux/`、`raw-windows/` 原始日志）；没有动用户桌面 profile；没有发布推送。

## 0. 结论摘要

| 读数 | 结果 |
| --- | --- |
| **Linux 目标测试文件**（`node --test test/idle-backfill-running-subagent.test.mjs`，WSL2 原生盘副本） | **EXIT=0，tests 9 / pass 9 / fail 0 / skipped 0 / todo 0，duration_ms 3225.70**；此前红的 **d（超时子用例）现在绿**，实测 **3024.43ms**（真的等到了 ~3s 超时上限） |
| **Linux 全量**（`node --test test/`，WSL2 原生盘副本，866 个被跟踪文件） | **EXIT=1，tests 3564 / pass 3556 / fail 3 / skipped 5 / todo 0，duration_ms 70925.33**；**3 条 fail 与 t21 记录的既有平台缺口逐条相同**，**新增失败 = 0**；d 子用例在全量里也绿（3020.42ms）；行尾守卫在副本里绿（`CRLF_MIXED=0`） |
| **Windows 目标文件** | EXIT=0，tests 9 / pass 9 / fail 0 / skipped 0，duration_ms 3403.22（9 条，与修复前同数） |
| **Windows 全量** | EXIT=0，tests 3564 / pass 3563 / fail 0 / skipped 1，duration_ms 97124.75 |
| **断言区分力（工作区外变异，Linux）** | ① 生产超时失效 ⇒ **d 红**（3633.08ms，「读取不到 running ⇒ 不冒充等待」actual 0 expected 1）；② 生产读取立即兜底 ⇒ **d 红**（17.17ms，「超时分支至少等到近 3000ms 上限才放行（实际 4ms）」）⇒ **t25 不是靠放宽断言过关** |
| **根因一致性** | t25 说的「测试自己的延迟 timer 用 unref + 墙钟计时」**方向一致但我没能独立复现旧红**：把这两处改回旧写法（`unref` + `Date.now()`）后，Linux 上 **d 仍然绿**（3026.29ms）。旧红在我这里**不复现**，只出现在 t21/t25 当时的上下文里 —— 如实记为「未独立复现」，不硬套结论 |

---

## 1. t25 的改动范围核对（只读）

| 核对项 | 读数 | 判定 |
| --- | --- | --- |
| 改动文件范围 | worktree 里 mtime 最新的是 `test/idle-backfill-running-subagent.test.mjs`（09:15:58）；生产 `src/*` 最新是 `src/index.js` 08:17:52、`src/detect-runtime.js` 08:14:17（t17 的时间），**t25 窗口内没有 src 变更** | ✅ 只改了这一个测试文件 |
| 是否新增 skip/todo/only | 该文件内 `skip` / `todo` / `only` **0 命中**；用例数仍为 **9** 条（`^test(` 计数 = 9） | ✅ 没加 skip、没删用例 |
| 超时契约强度 | 断言仍是 `2500 <= tookMs < 8000`（第 396–397 行），另仍断言「注入 1 条【空转提醒】」「审计 interrupted:true / idle / layer3 / hint」「listDescendants 调用次数」 | ✅ 强度未放宽 |
| 计时口径 | `tookMs` 改用单调时钟 `performance.now()`（t25 改动②）；假宿主延迟 timer 保持 ref + `pendingTimers` 清理（t25 改动①③） | ✅ 与 t25 汇报一致 |
| 文件一致性 | Linux 副本里的目标测试文件 sha256 = `919c764da080a7db5c0890656b316ce7544a633ee2087998dc011d65c1bb705c`，与 Windows worktree 里的同一文件**完全相同** | ✅ 跑的就是同一份代码 |

---

## 2. Linux 读数（WSL2 Ubuntu-22.04，node v24.15.0，git 2.34.1）

### 2.1 怎么把代码放进 Linux（副本口径，如实说明）

- worktree 的 `.git` 是**文件**、里面写的是 Windows 绝对路径（`C:/Users/…/.git/worktrees/dsh-70bf661c-ccea`）⇒ **WSL 的 git 在 /mnt/c 上读不了这个 worktree**（实测 `fatal: not a git repository: …/C:/Users/…`）。
- 因此按 t25 的同一思路，把源码复制到 **WSL 原生盘（/tmp）** 再跑：
  - 目标文件跑：复制 `src/`（34 个文件）+ `package.json` + 目标测试文件 ⇒ `/tmp/t26b-102627`（日志 [raw-linux/linux-t26-target.log](raw-linux/linux-t26-target.log)）。
  - 全量跑：用 `git ls-files -z` 的 **866 条被跟踪文件清单**（含两个新增测试文件）复制到 `/tmp/t26-full2-102331`，再在该副本里 `git init` + `git add -A`（**副本自带一个新 git 仓，不含原 worktree 的 .git**）⇒ 行尾守卫有 git 口径可用，`git ls-files --eol` 的 `w/(crlf|mixed)` 命中数 = **0**。
- ⚠ 本轮踩到的坑（记录下来）：第一次用 **PowerShell 的 `>` 重定向**写文件清单 → 得到 UTF-16 文件，WSL 的 tar 读成乱码、误匹配出 80 万个文件，把 WSL 拖死（`wsl` 服务随后持续 `0x8007274c` 超时）。最后用 `wsl --terminate Ubuntu-22.04` 恢复（该动作只终止了 WSL 发行版内进程，Windows 侧无影响；WSL 磁盘用量 58G/1007G，未撑满），并改用 Node 写 UTF-8/LF 清单后一次跑通。**这不是产品问题，是验证脚本的坑。**

### 2.2 目标测试文件（修复后）

```
=== TARGET EXIT=0 ===
ℹ tests 9
ℹ pass 9
ℹ fail 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 3225.695533
✔ ★★★ a. 真实 pre-step 补记 + 运行中子代理>0：… 命中第1层等待、不注入空转提醒 … (40.00ms)
✔ ★★★ b. 对照：running=0 ⇒ 仍命中层3 空转并注入提示 (8.04ms)
✔ ★★★ c1. 正常回合收尾 running>0：仍判等待、不注入空转提示 (13.02ms)
✔ ★★★ c2. 非树根成员不采用该来源 (9.40ms)
✔ ★★★ d. 补记时读取抛错 / 服务缺失 / 超时 ⇒ fail-open 不冒充等待，仍照常判空转给提示；超时不拖垮 pre-step (3024.43468ms)   ← 此前红的这一条
✔ ★★★ e. 补记回合 running>0：idle 走等待态，但「未处理的消息」合法提醒仍照常注入 (6.99ms)
✔ ★★★ f. 懒读取对照：无 pending 的普通 pre-step 不查子代理 (9.21ms)
✔ ★★★ g. 向后兼容：runtime.onUserMessage(payload) 旧调用不抛错 (1.69ms)
✔ ★★★ h. 多会话隔离（同一插件实例）(19.16ms)
```

**失败详情：无（0 条失败）。**

### 2.3 全量测试（修复后）

```
REPO=/tmp/t26-full2-102331   FILES=866   TRACKED=866   CRLF_MIXED=0
FULL_EXIT=1
ℹ tests 3564
ℹ pass 3556
ℹ fail 3
ℹ skipped 5
ℹ todo 0
ℹ duration_ms 70925.332544
--- failures ---
✖ T-C3：系统临时目录 temp-artifact 未结项不出现在 state.notes；工作区路径 / 非 temp-artifact 对照仍出现 (0.668606ms)
✖ captureNote 防线：source=temp-artifact 且全部路径在 os.tmpdir() 下 ⇒ {ok:true,skipped:true} 且零账本写入 (1.819284ms)
✖ isUnderSystemTempDir：严格在 tmpDir 之下才 true；相对路径 / 兄弟目录 / 自身 / 坏输入一律 false (0.431284ms)
--- d case ---
✔ ★★★ d. 补记时读取抛错 / 服务缺失 / 超时 ⇒ fail-open 不冒充等待，仍照常判空转给提示；超时不拖垮 pre-step (3020.416004ms)
```

**逐条区分（与 t21 的旧失败集合比较）**

| 失败项 | t21 时是否已存在 | 判定 |
| --- | --- | --- |
| `isUnderSystemTempDir`（严格在 tmpDir 之下才 true） | **是**（t21 基线 Linux run 的 3 条之一） | 既有 Linux 平台缺口，与本次无关 |
| `captureNote 防线`（source=temp-artifact 且路径在 os.tmpdir() 下） | **是** | 同上 |
| `T-C3`（系统临时目录 temp-artifact 未结项不出现在 state.notes） | **是** | 同上 |
| **新增失败** | — | **0 条** |
| **t18 的超时子用例 d** | t21 时**红**（Linux） | **本轮绿**（3020.42ms） |
| 行尾守卫（t239 机制③） | t21 时因 Windows worktree 的 `.git` 指针在 WSL 读不了而红 | 本轮副本里 `git init` 后 **CRLF_MIXED=0** ⇒ **绿** |

**结论：Linux 上「补记超时子用例」已转绿，且没有引入任何新失败；但 Linux 整包仍因 3 条既有平台缺口不是全绿 —— 不宣称 Linux 全绿。**

---

## 3. 修复前后 Linux 读数并排

| 情形 | 修复前（t21 观察到的旧文件） | 修复后（t25 修复，本轮实测） |
| --- | --- | --- |
| Linux 目标文件 | **红**（d 子用例红；t25 记录：`tookMs≈1266–1379ms` 触发 `>=2500` 下界；单独跑 d 还会报 `Promise resolution is still pending but the event loop has already resolved`） | **绿**：9/9，EXIT=0，d 实测 3024.43ms（目标文件）/ 3020.42ms（全量） |
| Linux 全量 | 含 d 的失败；另有行尾守卫因 `.git` 指针问题红 | **d 绿、行尾绿**；只剩 3 条既有平台缺口（fail 3），与 t21 的旧集合**完全一致** |
| Windows 目标文件 / 全量 | 绿 | 绿（9/9、3564/3563/0/1） |

---

## 4. 断言区分力（工作区外变异，全部在 /tmp 副本上做，未碰 worktree）

| 变异 | 做法 | Linux 目标文件读数 | 结论 |
| --- | --- | --- | --- |
| **M2** 生产超时失效 | 副本里把 `src/detect-runtime.js` 的 `withSentinelTimeout` 里 `const limit = Number(ms);` 改成 `const limit = 0;`（= 不限时） | **EXIT=1，fail 1**：d 红（3633.08ms），报错「超时(延迟超过 3000ms)：读取不到 running ⇒ 不冒充等待，照常给空转提示 —— 0 !== 1」 | 断言**有区分力**：没有超时就没有 fail-open，空转提示不会出现 ⇒ 抓得住 |
| **M3** 生产读取立即兜底 | 副本里改成 `if (true) return fallback;` | **EXIT=1，fail 5**：d 红（17.17ms），报错「超时分支至少等到近 3000ms 上限才放行（实际 4ms）」 | 断言**有区分力**：下界（2500ms）抓住了「没等就放行」 |
| **M1** 只把测试延迟 timer 改回 `unref` | 副本里把 t25 改动①回退 | **EXIT=0，9/9 绿**（d 3049.46ms） | **未复现旧红** |
| **M1b** 完整回退 t25（`unref` + 墙钟 `Date.now()`） | 副本里回退改动①与② | **EXIT=0，9/9 绿**（d 3026.29ms） | **未复现旧红** |

**关于 M1/M1b 的如实结论**：t25 报的旧红（Linux 上 d 红、`tookMs` 被压到 1266–1379ms）在我的环境里**没有复现** —— 无论只回退 `unref`、还是把 `unref` + 墙钟一起回退，d 都是绿的。也就是说：**旧红是一个上下文相关的偶发（依赖当时的事件循环里有没有别的活跃句柄、全量并发时的句柄分布）**，不是每次都能稳定重现的必现缺陷。这既不能推翻 t25 的定位（它在自己的上下文里稳定复现并给出了成因），也说明**我没能独立复现旧红**——两条都如实写在这里。t25 修的方向（让测试自己的延迟 timer 保持 ref + 用单调时钟计时）本身是合理的加固：它消除了「测试的假宿主延迟 timer 不保持事件循环活跃」和「墙钟跳变」这两个不确定性来源。

---

## 5. 限制与未完成（如实）

1. **Linux 全量仍不是全绿**（fail 3）：3 条都是 t21 就存在的既有平台缺口（`isUnderSystemTempDir` / `captureNote 防线` / `T-C3`），**不宣称 Linux 全绿**；这 3 条与本次修复无关，未在 t25/t26 的范围内。
2. **旧红未独立复现**：见 §4（M1/M1b 都绿）。因此「修复前 Linux 读数」一栏引用的是 t21 的观察与 t25 的复现记录，**不是我本轮跑出来的**；本轮跑出来的是「修复后」读数。
3. **Linux 跑的是 WSL 原生盘副本**（源码字节与 worktree 相同，目标测试文件 sha256 一致），**不是** /mnt/c 上的 worktree 本身；副本自带 `git init` 的新仓（不含原 worktree 的 `.git`），行尾守卫因此改用副本 git 口径 —— 这一点在 §2.1 已写明。
4. **WSL 服务不稳**：本轮有一次因复制清单编码问题（PowerShell `>` 写 UTF-16）导致 tar 误复制 80 万文件、WSL 服务持续 `0x8007274c` 超时；用 `wsl --terminate Ubuntu-22.04` 恢复后改用 UTF-8 清单即正常。**副作用仅限 WSL 发行版内的进程被终止**（Windows 侧无影响，WSL 磁盘未占满）。该次失败没有产生任何读数，不作数。
5. **未改任何产品/测试/文档**；未改用户桌面 profile；未发布推送。

---

## 6. 命令（原文）

```bash
# Linux：准备副本（WSL 原生盘）
SRC=/mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-70bf661c-ccea
mkdir -p "$DST/test"; cp -r "$SRC/src" "$DST/src"; cp "$SRC/package.json" "$DST/package.json"
cp "$SRC/test/idle-backfill-running-subagent.test.mjs" "$DST/test/"
cd "$DST" && node --test test/idle-backfill-running-subagent.test.mjs        # 目标文件
# 全量：按 git ls-files -z 清单复制 866 个文件 → git init + git add -A → node --test test/

# Windows（worktree 原位）
node --test test/idle-backfill-running-subagent.test.mjs
node --test test/
```

## 7. 原始件

| 文件 | 内容 |
| --- | --- |
| [raw-linux/linux-t26-target.log](raw-linux/linux-t26-target.log) | Linux 目标文件完整输出（9/9 绿，d 3024.43ms） |
| [raw-linux/linux-t26-full2.log](raw-linux/linux-t26-full2.log) | Linux 全量完整输出（3564/3556/fail 3/skipped 5，d 3020.42ms 绿） |
| [raw-linux/linux-t26-M1.log](raw-linux/linux-t26-M1.log) | 变异 M1（只回退 unref）→ 仍绿 |
| [raw-linux/linux-t26-M1b.log](raw-linux/linux-t26-M1b.log) | 变异 M1b（完整回退 t25）→ 仍绿 |
| [raw-linux/linux-t26-M2.log](raw-linux/linux-t26-M2.log) | 变异 M2（生产超时失效）→ **d 红** |
| [raw-linux/linux-t26-M3.log](raw-linux/linux-t26-M3.log) | 变异 M3（生产读取立即兜底）→ **d 红** |
| [raw-windows/windows-target-idle-backfill.log](raw-windows/windows-target-idle-backfill.log) | Windows 目标文件完整输出（9/9，exit 0） |
| [raw-windows/windows-full-suite.log](raw-windows/windows-full-suite.log) | Windows 全量完整输出（3564/3563/0/1，exit 0） |
