#!/usr/bin/env node
/**
 * ★★★ t197（机制四 / P1）③：**codekg 基线卫生**（审计第 11 项）。
 *
 * ★ 为什么要有它：基线脏 = **拿脏证据当证据** ——
 *   ① 建图早于改动 ⇒ diff 失真；② 工作区有未提交改动 ⇒ 基线指纹 ≠ HEAD ⇒ 结论不可信。
 *   以前靠**手工回退-拍-恢复**（容易漏、容易把别人的改动一起回退掉）。
 *   ⇒ 现在：拍基线前（或收口前）自动核对 —— **工作区干净吗？基线指纹还等于 HEAD 吗？**
 *     不一致 ⇒ **拒绝收口**（非零退出），不许拿脏基线当证据。
 *
 * 用法：
 *     node scripts/codekg-baseline-check.mjs [--baseline <codekg run.json>] [--dirty-ok] [--repo .] [--json]
 *
 * ★ `--dirty-ok` 是**显式放行**：工作区确实该有未提交改动时（例如下一次验证就在
 *   这份改动上），由人明确说一句 —— 但**基线指纹 ≠ HEAD 仍然拒绝**（那条不许放行）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkCodekgBaseline } from './agent-mechanisms.mjs';

const argv = process.argv.slice(2);
const arg = (name, fallback = '') => {
    const at = argv.indexOf(`--${name}`);
    return at >= 0 && at + 1 < argv.length ? argv[at + 1] : fallback;
};
const flag = (name) => argv.includes(`--${name}`);

const repo = path.resolve(arg('repo', process.cwd()));
const baselineFile = arg('baseline', '');
let baseline = null;
if (baselineFile !== '') {
    const file = path.resolve(baselineFile);
    if (!fs.existsSync(file)) {
        console.error(`基线记录文件不存在：${file}`);
        process.exit(2);
    }
    baseline = JSON.parse(fs.readFileSync(file, 'utf8'));
}

const result = checkCodekgBaseline({ repo, baseline, allowDirty: flag('dirty-ok') });
if (flag('json')) {
    console.log(JSON.stringify(result, null, 2));
} else {
    console.log(result.report);
}
process.exit(result.ok ? 0 : 1);
