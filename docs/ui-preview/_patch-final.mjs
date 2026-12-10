import fs from 'node:fs';

// ── 1) 生成器：去掉“目标执行文档”弹层；执行方案弹层补未完结事项/下一步；加改动记录、召回答层 ──
let g = fs.readFileSync('_build-preview.mjs', 'utf8');
const docStart = g.indexOf('<div class="modal" id="docModal" hidden>');
const planStart = g.indexOf('<div class="modal" id="planModal" hidden>');
if (docStart < 0 || planStart < 0) throw new Error('doc/plan modal markers missing');
g = g.slice(0, docStart) + g.slice(planStart);

const workItem = '<div class="plan-field"><div class="plan-label">工作项</div><div class="plan-value">M1 导出入口 · M2 导出格式与边界 · M3 回归测试</div></div>';
if (!g.includes(workItem)) throw new Error('plan work item missing');
g = g.replace(workItem, workItem + '\n      <div class="plan-field"><div class="plan-label">未完结事项</div><div class="plan-value">[n01] 导出要能选日期范围；[n02] 假设 CSV 用 UTF-8</div></div>\n      <div class="plan-field"><div class="plan-label">下一步</div><div class="plan-value">补“特殊字符转义”的命令检查；再做“大文件不卡界面”判定。</div></div>');

const modals = `
<div class="modal" id="changesModal" hidden>
  <div class="modal-card" role="dialog" aria-label="改动记录">
    <div class="modal-head"><div class="modal-title">改动记录</div><button type="button" class="title-link" data-close-changes>关闭</button></div>
    <div class="doc-body">
      <div class="doc-section"><div class="doc-h">12-10 06:40 · 用户批准（ask 卡） · 第 2 次</div><p class="doc-p">允许范围 +1：src/export.js；验收 +1：大文件不卡界面。</p></div>
      <div class="doc-section"><div class="doc-h">12-09 10:25 · 首次声明目标 · 第 1 次</div><p class="doc-p">初始方案 v1：M1 导出入口 / M2 导出格式。</p></div>
    </div>
  </div>
</div>

<div class="modal" id="recallModal" hidden>
  <div class="modal-card" role="dialog" aria-label="召回记录">
    <div class="modal-head"><div class="modal-title">召回记录</div><button type="button" class="title-link" data-close-recall>关闭</button></div>
    <div class="doc-body">
      <div class="doc-section"><div class="doc-h">M2 导出格式 · 第 3 轮</div><p class="doc-p">线索「导出」「日期」—— 用户说：导出要能选日期范围。</p></div>
      <div class="doc-section"><div class="doc-h">M2 导出格式 · 第 5 轮</div><p class="doc-p">线索「CSV」—— 模型假设：CSV 用 UTF-8。</p></div>
      <div class="doc-section"><div class="doc-h">M1 导出入口 · 第 2 轮</div><p class="doc-p">线索「导出」—— 用户说：导出入口先补上。</p></div>
      <div class="doc-section"><div class="doc-h">M2 导出格式 · 第 7 轮</div><p class="doc-p">线索「日期范围」—— 用户说：日期范围也要能选。</p></div>
      <div class="doc-section"><div class="doc-h">M2 导出格式 · 第 9 轮</div><p class="doc-p">线索「导出」—— 模型提醒：CSV 转义还没验。</p></div>
    </div>
  </div>
</div>
`;
g = g.replace('<template id="base-template">', modals + '\n<template id="base-template">');
g = g.replace('  .settings-card {', '  .settings-save { align-self:flex-start; margin-top:4px; padding:2px 8px; border-radius:8px; border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-secondary); font-size:12px; line-height:18px; cursor:pointer; }\n  .settings-card {');
fs.writeFileSync('_build-preview.mjs', g);

// ── 2) 客户端：去掉目标执行文档按钮；改动记录/召回记录改浮窗；设置页按类别重排 ──
let c = fs.readFileSync('_preview-client.js', 'utf8');

// 2.1 去掉目标执行文档按钮（保留执行方案）
c = c.replace('    docBtn.after(planBtn);\n  }', '    docBtn.after(planBtn);\n    docBtn.remove();\n  }');

// 2.2 去掉旧 docModal 打开/关闭块，保留执行方案关闭，加改动/召回答层关闭
const openStart = c.indexOf('  // ── 执行文档弹层（现有按钮，内容升级）──');
const settingsStart = c.indexOf('  // ── 现有设置页（真实 DOM 复用）+ 在它下面加分类开关 ──');
if (openStart < 0 || settingsStart < 0) throw new Error('doc modal client block missing');
const newModals = `  // ── 改动记录 / 召回记录 / 执行方案弹层 ──
  function closeById(id) {
    const el = document.getElementById(id);
    if (el) el.hidden = true;
  }
  document.querySelectorAll('[data-close-changes]').forEach((btn) => btn.addEventListener('click', () => closeById('changesModal')));
  document.querySelectorAll('[data-close-recall]').forEach((btn) => btn.addEventListener('click', () => closeById('recallModal')));
  document.querySelectorAll('[data-close-plan]').forEach((btn) => btn.addEventListener('click', () => closeById('planModal')));
  ['changesModal', 'recallModal', 'planModal'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('click', (e) => { if (e.target === el) el.hidden = true; });
  });

`;
c = c.slice(0, openStart) + newModals + c.slice(settingsStart);

// 2.3 标题右侧记录按钮：改成浮窗；台账卡保持可见
const blockStart = c.indexOf("  const changelogCard = $('panel-col-recent');");
const blockEnd = c.indexOf('  // ── 改动记录 / 召回记录 / 执行方案弹层 ──');
if (blockStart < 0 || blockEnd < 0) throw new Error('records block markers missing');
const newRecords = `  const changelogCard = $('panel-col-recent');
  if (changelogCard) changelogCard.id = 'changelogCard';

  // ── 标题右侧记录按钮：改动记录 / 召回记录，点开浮窗 ──
  const nextTitle = $('panel-col-next-title');
  addTitleLink(nextTitle, '改动记录', () => {
    const m = document.getElementById('changesModal');
    if (m) m.hidden = false;
  });
  const debtTitle = $('panel-col-debts-title');
  addTitleLink(debtTitle, '召回记录', () => {
    const m = document.getElementById('recallModal');
    if (m) m.hidden = false;
  });

`;
c = c.slice(0, blockStart) + newRecords + c.slice(blockEnd);

// 2.4 设置页：分类开关拆成“插话开关（事件类）”和“安全拦截（安全类）”两张全宽卡；检测器补“只有你能关”
const addStart = c.indexOf('  function addClassSwitches(view) {');
const addEnd = c.indexOf('\n})();', addStart);
if (addStart < 0 || addEnd < 0) throw new Error('addClassSwitches block missing');
const newSettings = `  function addClassSwitches(view) {
    const src = document.getElementById('classSwitchesSource');
    if (!src) return;
    const page = view.querySelector('[data-role="goal-page-settings"]') || view;
    const groups = [...src.querySelectorAll('.settings-group')];
    const cardStyle = 'display:flex;flex-direction:column;gap:8px;min-width:0;padding:12px 14px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-module-platform);box-sizing:border-box;';
    const makeCard = (title, note, group) => {
      const card = document.createElement('div');
      card.className = 'gb-card';
      card.setAttribute('style', cardStyle);
      const gClone = group.cloneNode(true);
      const gTitle = gClone.querySelector('.settings-group-title');
      if (gTitle) gTitle.remove();
      card.innerHTML = '<div class="settings-title">' + title + ' <span class="new-tag">新增</span></div>'
        + '<div class="settings-group-note">' + note + '</div>'
        + gClone.innerHTML
        + '<button type="button" class="settings-save">保存</button>';
      return card;
    };
    if (groups[0]) page.appendChild(makeCard('插话开关（事件类）', '关掉只是少插话，不影响判定', groups[0]));
    if (groups[1]) page.appendChild(makeCard('安全拦截（安全类）', '关掉就没有拦截，默认全开', groups[1]));

    // 检测器卡补一句“只有你能关”，不给模型任何开关
    const headings = [...page.querySelectorAll('h2')];
    const detector = headings.find((h) => (h.textContent || '').trim() === '检测器');
    const detectorCard = detector ? (detector.closest('[data-role="critic-card"]') || detector.parentElement?.parentElement) : null;
    if (detectorCard && !detectorCard.querySelector('.settings-note')) {
      const note = document.createElement('div');
      note.className = 'settings-note';
      note.textContent = '轮次控制 / 自动续跑 / 空转拦截：只有你能关，模型侧没有开关。';
      detectorCard.appendChild(note);
    }
  }`;
c = c.slice(0, addStart) + newSettings + c.slice(addEnd);

fs.writeFileSync('_preview-client.js', c);
console.log('final patch ok', {
  docGone: c.includes('docBtn.remove();'),
  changesModal: c.includes('changesModal'),
  recallModal: c.includes('recallModal'),
  settingsCards: c.includes('插话开关（事件类）'),
  detectorNote: c.includes('只有你能关'),
});
