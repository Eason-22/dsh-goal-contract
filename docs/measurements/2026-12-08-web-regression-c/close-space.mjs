// t90 收尾：关掉**我自己开的**浏览器空间（只按名字认，不碰别人的），并核对共享状态已复原。
const SPACES = await listTaskSpaces();
console.log('=== 所有空间 ===');
for (const s of SPACES) console.log(`  ${s.id}  ${s.name}  ownership=${s.ownership ?? '?'}`);

const mine = SPACES.filter((s) => /goal-contract-sentinel-t90-web/.test(String(s.name)));
console.log('=== 我开的 ===', mine.map((s) => s.id + ':' + s.name).join(', '));
for (const s of mine) {
  const t = await taskSpace(s.id);
  console.log(await t.finish({ keep: [] }));   // keep: [] = 不留 tab
}
const left = await listTaskSpaces();
console.log('=== 关完后剩下的 ===');
console.log(left.map((s) => s.id + ':' + s.name).join('\n') || '(空)');
