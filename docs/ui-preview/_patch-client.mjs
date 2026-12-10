import fs from 'node:fs';

let c = fs.readFileSync('_preview-client.js', 'utf8');

// 1) 移除旧的“执行方案”整行卡
const planStart = c.indexOf('  // ── 执行方案卡（新增；插在三个现有卡片之前）──');
const planEnd = c.indexOf('  // ── 里程碑：沿用现有“里程碑为父、验收为子”的结构，补判据/尝试次数 ──');
if (planStart < 0 || planEnd < 0) throw new Error('plan block markers missing');
c = c.slice(0, planStart) + c.slice(planEnd);

// 2) 顶部按钮：目标执行文档 + 执行方案；去掉旧的“调整记录”
const oldBtns = `  // ── 顶部按钮：保留现有两个按钮，执行文档可点开 ──
  const docBtn = $('panel-execdoc-btn');
  if (docBtn) {
    docBtn.disabled = false;
    docBtn.removeAttribute('disabled');
    docBtn.title = '打开目标执行文档';
    docBtn.addEventListener('click', () => openModal());
  }
  const changeBtn = $('panel-changelog-btn');
  if (changeBtn) {
    changeBtn.addEventListener('click', () => scrollToChangelog());
  }`;
const newBtns = `  // ── 顶部按钮：目标执行文档 + 执行方案；旧的“调整记录”由里程碑卡右侧的“改动记录”取代 ──
  const docBtn = $('panel-execdoc-btn');
  if (docBtn) {
    docBtn.disabled = false;
    docBtn.removeAttribute('disabled');
    docBtn.title = '打开目标执行文档';
    docBtn.addEventListener('click', () => openModal());
    const planBtn = docBtn.cloneNode(true);
    planBtn.setAttribute('data-role', 'panel-plan-btn');
    planBtn.setAttribute('aria-label', '打开执行方案');
    planBtn.title = '打开执行方案';
    planBtn.textContent = '执行方案';
    planBtn.disabled = false;
    planBtn.removeAttribute('disabled');
    planBtn.addEventListener('click', () => {
      const pm = document.getElementById('planModal');
      if (pm) pm.hidden = false;
    });
    docBtn.after(planBtn);
  }
  const changeBtn = $('panel-changelog-btn');
  if (changeBtn) changeBtn.remove();`;
if (!c.includes(oldBtns)) throw new Error('top buttons block missing');
c = c.replace(oldBtns, newBtns);

// 3) 改动记录 / 召回记录：默认折叠，标题右侧按钮展开/收起
const oldBlockStart = c.indexOf("  const changelogCard = $('panel-col-recent');");
const oldBlockEnd = c.indexOf('  // ── 设置按钮滚到下方设置卡；执行文档打开弹层 ──');
if (oldBlockStart < 0 || oldBlockEnd < 0) throw new Error('changelog block markers missing');
const newBlock = `  const changelogCard = $('panel-col-recent');
  if (changelogCard) {
    changelogCard.id = 'changelogCard';
    changelogCard.querySelectorAll('[data-role="ledger-filter-chips"],[data-role="panel-recent-scroll"]').forEach((p) => { p.style.display = 'none'; });
  }

  // ── 标题右侧链接：改动记录 / 召回记录，默认折叠 ──
  const nextTitle = $('panel-col-next-title');
  const changesBtn = addTitleLink(nextTitle, '改动记录', () => toggleChangelog());

  const debtTitle = $('panel-col-debts-title');
  const recallPop = document.createElement('div');
  recallPop.className = 'recall-pop';
  recallPop.hidden = true;
  recallPop.innerHTML = [
    '<div class="recall-head">这条备忘被召回过的位置</div>',
    '<div class="recall-row"><span>M2 导出格式</span><span>第 3 轮 · 线索「导出」「日期」</span></div>',
    '<div class="recall-row"><span>M2 导出格式</span><span>第 5 轮 · 线索「CSV」</span></div>',
    '<div class="recall-row"><span>M1 导出入口</span><span>第 2 轮 · 线索「导出」</span></div>',
    '<div class="recall-row"><span>M2 导出格式</span><span>第 7 轮 · 线索「日期范围」</span></div>',
    '<div class="recall-row"><span>M2 导出格式</span><span>第 9 轮 · 线索「导出」</span></div>'
  ].join('');
  const debtCard = $('panel-col-debts');
  if (debtCard && pendingScroll) debtCard.insertBefore(recallPop, pendingScroll);
  const recallBtn = addTitleLink(debtTitle, '召回记录', () => {
    recallPop.hidden = !recallPop.hidden;
    recallBtn.setAttribute('aria-expanded', recallPop.hidden ? 'false' : 'true');
  });

  function toggleChangelog() {
    const card = document.getElementById('changelogCard');
    if (!card) return;
    const parts = card.querySelectorAll('[data-role="ledger-filter-chips"],[data-role="panel-recent-scroll"]');
    if (!parts.length) return;
    const hidden = parts[0].style.display === 'none';
    parts.forEach((p) => { p.style.display = hidden ? '' : 'none'; });
    if (changesBtn) changesBtn.setAttribute('aria-expanded', hidden ? 'true' : 'false');
  }

`;
c = c.slice(0, oldBlockStart) + newBlock + c.slice(oldBlockEnd);

// 4) 标题右侧链接补 aria-expanded
c = c.replace(
  "    btn.setAttribute('aria-label', label);",
  "    btn.setAttribute('aria-label', label);\n    btn.setAttribute('data-title-link', label);\n    btn.setAttribute('aria-expanded', 'false');"
);

// 5) 执行方案弹层关闭 + 点遮罩关闭
const settingsBlock = c.indexOf('  // ── 现有设置页（真实 DOM 复用）+ 在它下面加分类开关 ──');
if (settingsBlock < 0) throw new Error('settings block missing');
const addPlanClose = `  document.querySelectorAll('[data-close-plan]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const pm = document.getElementById('planModal');
      if (pm) pm.hidden = true;
    });
  });
  const planModal = document.getElementById('planModal');
  if (planModal) {
    planModal.addEventListener('click', (e) => {
      if (e.target === planModal) planModal.hidden = true;
    });
  }

`;
c = c.slice(0, settingsBlock) + addPlanClose + c.slice(settingsBlock);

fs.writeFileSync('_preview-client.js', c);
console.log('patched', {
  planBtn: c.includes('panel-plan-btn'),
  toggleChangelog: c.includes('toggleChangelog'),
  planClose: c.includes('data-close-plan'),
  oldTopBtnGone: !c.includes('changeBtn.addEventListener'),
});
