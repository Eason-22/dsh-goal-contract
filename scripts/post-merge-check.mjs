// 合并后自检：确认“宿主真的加载了新代码”。
// 用法：node scripts/post-merge-check.mjs [--repo <主仓路径>] [--profile desktop|web] [--rev <期望commit>]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

function arg(name, dflt = '') {
    const i = process.argv.indexOf(`--${name}`);
    return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}
const repo = arg('repo', 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract');
const profile = arg('profile', 'desktop');
const rev = arg('rev', '');
const expectVersion = arg('expect-version', '');
const home = process.env.USERPROFILE || process.env.HOME || '';
const link = path.join(home, '.dsh', 'profiles', profile, 'node_modules', 'dsh-goal-contract');

const rows = [];
const check = (label, ok, detail) => rows.push({ label, ok, detail });
const git = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const sha256 = (file) => fs.existsSync(file)
    ? execFileSync('node', ['-e', `const fs=require('fs'),c=require('crypto');process.stdout.write(c.createHash('sha256').update(fs.readFileSync(${JSON.stringify(file)})).digest('hex'))`], { encoding: 'utf8' })
    : '(缺失)';

let head = '(读不到)';
try { head = git(['rev-parse', '--short', 'HEAD'], repo); } catch { /* ignore */ }
check('主仓 HEAD', rev === '' || head === rev, `HEAD=${head}${rev ? `（期望 ${rev}）` : ''}`);

let version = '(读不到)';
try { version = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')).version; } catch { /* ignore */ }
check('主仓版本', expectVersion === '' || version === expectVersion, `version=${version}${expectVersion ? `（期望 ${expectVersion}）` : ''}`);

let dirty = '(读不到)';
try { dirty = git(['status', '--porcelain', '--untracked-files=no'], repo); } catch { /* ignore */ }
check('主仓工作树干净', dirty === '', dirty === '' ? '干净' : `有未提交改动：${dirty.split('\n').length} 项`);

const isLink = fs.existsSync(link) && fs.lstatSync(link).isSymbolicLink();
const target = isLink ? fs.realpathSync(link) : '(不是软链或未安装)';
check(`${profile} 宿主是指向源码的软链`, isLink, isLink ? `→ ${target}` : '不是软链（可能加载的是拷贝）');

const repoIndex = path.join(repo, 'src', 'index.js');
const hostIndex = path.join(link, 'src', 'index.js');
const a = sha256(repoIndex);
const b = sha256(hostIndex);
check('宿主加载的代码 = 主仓代码', a === b, `${a.slice(0, 16)} vs ${b.slice(0, 16)}`);

console.log('合并后自检');
console.log(`  主仓：${repo}`);
console.log(`  宿主：${profile}`);
console.log('');
let failed = 0;
for (const r of rows) {
    console.log(`  ${r.ok ? '✔' : '✘'} ${r.label} —— ${r.detail}`);
    if (!r.ok) failed += 1;
}
console.log('');
if (failed === 0) {
    console.log('结论：主仓已是目标版本、宿主软链指向它、两边代码逐字相同。');
    console.log('★ 还需要一步：重启宿主进程（插件只在重启后加载新代码）—— 这一步需要用户点头。');
    process.exit(0);
}
console.log(`结论：${failed} 项没过 —— 先解决上面 ✘ 的项，再谈“生效”。`);
process.exit(1);
