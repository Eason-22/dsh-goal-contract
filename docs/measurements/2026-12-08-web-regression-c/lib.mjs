// t90 共用辅助（不跑任何页面动作，只提供路径/读数/存档工具）
import fs from 'node:fs/promises';
import path from 'node:path';

export const OUT = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e/docs/measurements/2026-12-08-web-regression-c';

// token 每次重启都会变 —— 每轮开跑前由 bash 现读后写进同目录的 token.txt；这里读不到就用旧值兜底。
export const TOKEN = await (async () => {
  try {
    const t = (await fs.readFile(path.join(OUT, 'token.txt'), 'utf8')).trim();
    if (t) return t;
  } catch { /* 没写就兜底 */ }
  return 'aUvLMSNcNFwG0UnoBMt7VY5RopC0hWp0_dhVM45ytCc';
})();
export const URL = `http://127.0.0.1:5601/?token=${TOKEN}`;
export const SPACE = 'goal-contract-sentinel-t90-web';

// 页面错误条关键词（t63 用的同一份口径）
export const ERROR_KEYS = [
  'cannot get required service',
  'authentication required',
  'TypeError',
  'ReferenceError',
  'Unhandled',
  'Cannot read properties',
];

export async function save(name, content) {
  await fs.writeFile(`${OUT}/${name}`, content, 'utf8');
  return `${OUT}/${name}`;
}

export async function saveSnap(page, name) {
  const snap = await page.snapshot();
  await save(name, snap);
  return snap;
}

// 在 snapshot 全文里找关键词，命中的行带行号返回
export function hits(snap, kw, limit = 40) {
  const lines = snap.split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes(kw)) out.push({ n: i + 1, l: lines[i].trim() });
    if (out.length >= limit) break;
  }
  return out;
}

// 页面错误条扫描：返回命中的关键词与行
export function scanErrors(snap) {
  const found = [];
  for (const k of ERROR_KEYS) {
    const h = hits(snap, k, 5);
    if (h.length) found.push({ key: k, lines: h });
  }
  return found;
}

// 本轮专用：把页面里所有可见文字抠出来（找「欠账 / 不追究 / 豁免」这类控件）
export const DUMP_TEXT = () => document.body.innerText;

// 把元素按 aria-label / 文字打标，便于点
export const TAG_BTN = (re) => {
  const rx = new RegExp(re);
  const out = [];
  let i = 0;
  for (const b of document.querySelectorAll('button,[role="button"]')) {
    const label = (b.getAttribute('aria-label') || '').slice(0, 90);
    const text = (b.textContent || '').trim().slice(0, 40);
    if (rx.test(label + ' ' + text)) {
      b.setAttribute('data-t90-btn', String(i));
      out.push({ i, label, text, visible: !!(b.offsetParent || b.getClientRects().length) });
    }
    i += 1;
  }
  return out;
};
