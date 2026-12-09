// t90 round-17：把抽屉里那条待答问题**提交作答**（点抽屉自己的「提交」），并核对作答后的状态。
import { OUT, SPACE, saveSnap, save, hits, scanErrors } from './lib.mjs';

const task = await taskSpace(SPACE);
const page = task.page('p1');

const isBusy = () => page.evaluate(() => [...document.querySelectorAll('button,[role="button"]')]
  .some((x) => (x.getAttribute('aria-label') || '').includes('停止生成')));

// ① 先看抽屉还在不在
const drawerOpen = await page.evaluate(() => document.body.innerText.includes('只提交当前这一条提问'));
console.log('抽屉还开着:', drawerOpen);

// ② 确认输入框里有我的答案（composer）
const composer = await page.evaluate(() => {
  const el = [...document.querySelectorAll('[role="textbox"],textarea')]
    .find((e) => (e.getAttribute('aria-label') || '').startsWith('发消息'));
  if (!el) return null;
  return { aria: (el.getAttribute('aria-label') || '').slice(0, 60), value: (el.innerText || el.value || '').slice(0, 120) };
});
console.log('输入框当前内容:', JSON.stringify(composer));

// ③ 点抽屉里的「提交」（精确匹配文字=「提交」且可见）
const submit = await page.evaluate(() => {
  const list = [...document.querySelectorAll('button,[role="button"]')].filter((b) => {
    const t = (b.textContent || '').trim();
    const vis = !!(b.offsetParent || b.getClientRects().length);
    return vis && (t === '提交' || /提交这条|提交回答/.test(t));
  });
  if (!list.length) return null;
  const b = list[list.length - 1];
  b.setAttribute('data-t90-submit2', '1');
  return { text: (b.textContent || '').trim().slice(0, 20), label: (b.getAttribute('aria-label') || '').slice(0, 50) };
});
console.log('提交按钮:', JSON.stringify(submit));
if (submit) {
  await page.click('[data-t90-submit2="1"]', { label: '抽屉的提交按钮' });
  await page.waitForTimeout(5000);
}

// ④ 核对：铃铛状态 + 待答区
const after = await page.evaluate(() => {
  const t = document.body.innerText;
  const bells = [...document.querySelectorAll('button,[role="button"]')]
    .map((b) => (b.getAttribute('aria-label') || '')).filter((l) => /待答|提问/.test(l));
  const i = t.indexOf('待答问题');
  return {
    bells,
    chunk: i >= 0 ? t.slice(i, i + 600) : '(没有「待答问题」字样)',
    hasAnswer: t.includes('当前检测档位是「新判定」（active）。'),
    answered: /已全部回答|已回答|已答/.test(t),
  };
});
console.log('=== 作答后：铃铛标签 ===', JSON.stringify(after.bells, null, 1));
console.log('=== 作答后：待答区附近 ===\n' + after.chunk);
console.log('页面里有我的答案原文:', after.hasAnswer);
console.log('出现「已回答/已全部回答」:', after.answered);
await save('answer-17-作答后.json', JSON.stringify(after, null, 2));
await saveSnap(page, 'snapshot-30-已作答.txt');
await page.screenshot({ path: `${OUT}/shot-32-已作答.png` });
console.log('=== 错误条 ===', JSON.stringify(scanErrors(await page.snapshot())));
