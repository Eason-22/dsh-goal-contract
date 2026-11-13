#!/usr/bin/env node
/**
 * 客户端产物同步校验：`dist/client.js` 与 `src/client.js` 是不是同一份。
 *
 * ★ 为什么要有这个脚本（2026-11-12）：
 *   浏览器加载的是 **`dist/client.js`**（普通脚本），不是 `src/client.js`（ESM 源码）。
 *   源码改了而产物没重新生成 → 面板上还是**旧行为**（真机上「改了没生效」的经典原因）。
 *   所以验收要有一条**能判定成败**的命令：退出码 0 = 产物与源码同步。
 *
 * ★ 口径（**只校验、不写盘**）：
 *   - 校验与构建**分开**：验收不该顺手改盘（改了就永远「通过」，等于没验）。
 *   - 需要重新生成产物时跑 `node src/client.js`（或 `npm run build:client`）。
 *   - `--check` 兼容：带不带这个参数都是同一件事（只校验）。
 *
 * 用法：
 *     node scripts/check-client-build.mjs
 *     node scripts/check-client-build.mjs --check
 * 退出码：0 = 同步；1 = 不同步（产物缺失 / 源哈希对不上）。
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkClientArtifact } from '../src/client.js';

const PLUGIN_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const sourcePath = path.join(PLUGIN_ROOT, 'src', 'client.js');
const outPath = path.join(PLUGIN_ROOT, 'dist', 'client.js');

const check = await checkClientArtifact({ sourcePath, outPath });

if (check.ok === true) {
    process.stdout.write(
        `[dsh-goal-contract] 客户端产物与源码同步（源哈希 ${check.hash}）：${outPath}\n`,
    );
    process.exit(0);
}

process.stderr.write(
    `[dsh-goal-contract] 客户端产物与源码不同步：${check.reason ?? '未知原因'}`
    + `（源哈希 ${check.hash}）\n`
    + '  → 请重跑：node src/client.js\n',
);
process.exit(1);
