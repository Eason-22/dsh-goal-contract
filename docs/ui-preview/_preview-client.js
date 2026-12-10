(function () {
  const host = document.getElementById('panelHost');
  const tpl = document.getElementById('base-template');
  const root = tpl.content.querySelector('[data-role="goal-page-root"]').cloneNode(true);
  host.appendChild(root);

  const $ = (role) => root.querySelector('[data-role="' + role + '"]');
  const setText = (role, text) => {
    const el = $(role);
    if (el) el.textContent = text;
  };

  // ── 目标 / 状态 / 进度（沿用现有位置，只换成示例数据，并加“里程碑”进度）──
  const objective = '把导出功能补齐';
  setText('panel-dashboard-objective-text', objective);
  const objWrap = $('panel-dashboard-objective');
  if (objWrap) objWrap.title = objective;
  const status = $('panel-dashboard-status');
  if (status) {
    status.setAttribute('aria-label', '目标状态：进行中');
    status.title = '目标状态：进行中';
  }
  setText('panel-dashboard-status-text', '进行中');
  const prog = $('panel-dashboard-progress');
  if (prog) {
    prog.textContent = '1/3 条';
    prog.title = '已完成 1 / 3 条验收条目';
    const mp = prog.cloneNode(true);
    mp.textContent = '1/2 个里程碑';
    mp.title = '里程碑 1 / 2 已完成';
    mp.setAttribute('data-role', 'panel-dashboard-milestone-progress');
    prog.after(mp);
  }

  // ── 顶部按钮：目标执行文档 + 执行方案；旧的“调整记录”由里程碑卡右侧的“改动记录”取代 ──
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
    docBtn.remove();
  }
  const changeBtn = $('panel-changelog-btn');
  if (changeBtn) changeBtn.remove();
  const setBtn = $('panel-dashboard-settings');
  if (setBtn) {
    setBtn.addEventListener('click', () => openSettings());
  }

  // ── 现有“目标契约”页签保持不动（不隐藏、不在里面加审核页）──
  const tabs = $('goal-tabs');
  if (tabs) {
    tabs.innerHTML = [
      '<div style="border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-module-platform);padding:12px 14px;display:flex;flex-direction:column;gap:6px;">',
      '  <div style="font-size:14px;font-weight:500;line-height:20px;">目标契约选项卡</div>',
      '  <div style="font-size:12px;line-height:19px;color:var(--dsw-alias-label-secondary);">保持现有内容，本次只改仪表盘；批准走对话里的 goal_ask，不在这里做审核页。</div>',
      '</div>'
    ].join('');
  }

  // ── 标题右侧小链接（召回记录 / 改动记录，同一套样式）──
  function addTitleLink(titleEl, label, onClick) {
    if (!titleEl) return null;
    titleEl.style.display = 'flex';
    titleEl.style.alignItems = 'center';
    titleEl.style.justifyContent = 'space-between';
    titleEl.style.gap = '8px';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'title-link';
    btn.textContent = label;
    btn.setAttribute('aria-label', label);
    btn.setAttribute('data-title-link', label);
    btn.setAttribute('aria-expanded', 'false');
    btn.addEventListener('click', onClick);
    titleEl.appendChild(btn);
    return btn;
  }

  // ── 里程碑：沿用现有“里程碑为父、验收为子”的结构，补判据/尝试次数 ──
  const list = $('acceptance-list');
  if (list) {
    const itemTpl = list.querySelector('[data-role="acceptance-item"]');
    const subTpl = itemTpl ? itemTpl.querySelector('[data-role="acceptance-milestone"]') : null;
    const milestones = [
      {
        title: 'M1 把导出入口补上', done: true,
        meta: '方案工作项 M1 · 触发：开始',
        items: [
          { text: '点击导出能下载 CSV', done: true, meta: '判据：命令 · node --test test/export.test.mjs · 第 1 次' },
          { text: '空结果时按钮禁用', done: true, meta: '判据：文件 · test/export-empty.mjs · 第 1 次' }
        ]
      },
      {
        title: 'M2 导出格式与边界', done: false,
        meta: '方案工作项 M2 · 触发：M1 完成后',
        items: [
          { text: 'CSV 带表头', done: true, meta: '判据：命令 · node --test test/export-header.test.mjs · 第 2 次' },
          { text: '特殊字符正确转义', done: false, meta: '判据：命令 · node --test test/export-escape.test.mjs · 第 1 次' },
          { text: '大文件不卡界面', done: false, pending: true, meta: '判据：人工 · 待判 · 第 0 次' }
        ]
      }
    ];
    list.innerHTML = '';
    milestones.forEach((m) => {
      const item = itemTpl.cloneNode(true);
      const check = item.querySelector('[data-role="acceptance-check"]');
      check.checked = m.done;
      check.setAttribute('aria-label', '里程碑 / 阶段：' + m.title);
      item.querySelector('[data-role="acceptance-item-text"]').textContent = m.title;
      const meta = document.createElement('div');
      meta.className = 'item-meta';
      meta.textContent = m.meta;
      item.querySelector('[data-role="acceptance-item-row"]').after(meta);
      const nested = item.querySelector('[data-role="acceptance-milestones"]');
      nested.innerHTML = '';
      m.items.forEach((a) => {
        const wrap = document.createElement('div');
        wrap.className = 'acceptance-sub';
        const label = subTpl.cloneNode(true);
        const ac = label.querySelector('[data-role="acceptance-auto-check"]');
        ac.checked = a.done;
        ac.setAttribute('aria-label', '验收点：' + a.text);
        label.querySelector('[data-role="acceptance-auto-text"]').textContent = a.text;
        wrap.appendChild(label);
        const am = document.createElement('div');
        am.className = 'item-meta';
        am.innerHTML = (a.pending ? '<span class="badge-pending">待判</span> ' : '') + a.meta;
        wrap.appendChild(am);
        nested.appendChild(wrap);
      });
      list.appendChild(item);
    });
    setText('acceptance-progress', '已完成 1/3 条验收');
    setText('acceptance-pending', '还差 1 个里程碑没勾');
  }

  // ── 未完结事项：现有欠账条目保留，新增 note 条目（不分类型）──
  const pendingScroll = $('panel-pending-scroll');
  if (pendingScroll) {
    const queueTpl = pendingScroll.querySelector('[data-role="panel-queue-item"]');
    const debtTpl = pendingScroll.querySelector('[data-role="panel-debt-item"]');
    const debtLabelStyle = debtTpl ? debtTpl.querySelector('[data-role="panel-pending-label"]').getAttribute('style') : '';
    pendingScroll.innerHTML = '';
    const rows = [
      { kind: 'note', label: '备忘 · 未结', text: '用户说：导出要能选日期范围', meta: '线索：导出、日期 · 已召回 2 次', source: '来自对话' },
      { kind: 'note', label: '备忘 · 未结', text: '模型假设：CSV 用 UTF-8', meta: '线索：CSV、UTF-8 · 已召回 0 次', source: '模型假设' },
      { kind: 'legacy', label: '旧欠账 · 历史', text: '把 web 端实测记录归档', meta: '历史遗留 · 未销', source: '迁移兼容' }
    ];
    rows.forEach((r) => {
      const item = queueTpl.cloneNode(true);
      const label = item.querySelector('[data-role="panel-pending-label"]');
      label.textContent = r.label;
      if (r.kind === 'legacy' && debtLabelStyle) label.setAttribute('style', debtLabelStyle);
      const spans = item.querySelectorAll('span');
      spans[1].textContent = r.text;
      spans[2].textContent = r.meta;
      spans[3].textContent = r.source;
      pendingScroll.appendChild(item);
    });
  }

  // ── 变更台账：沿用现有第三张卡，换示例数据 ──
  const recent = $('panel-recent-scroll');
  if (recent) {
    const recentTpl = recent.querySelector('[data-role="panel-recent-item"]');
    recent.innerHTML = '';
    const changes = [
      { when: '12-10 06:40 · 用户批准（ask 卡） · 第 2 次', what: '允许范围 +1：src/export.js；验收 +1：大文件不卡界面' },
      { when: '12-09 10:25 · 首次声明目标 · 第 1 次', what: '初始方案 v1：M1 导出入口 / M2 导出格式' }
    ];
    changes.forEach((c) => {
      const item = recentTpl.cloneNode(true);
      const spans = item.querySelectorAll('span');
      spans[0].textContent = c.when;
      spans[1].textContent = c.what;
      recent.appendChild(item);
    });
  }
  const changelogCard = $('panel-col-recent');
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

  // ── 改动记录 / 召回记录 / 执行方案弹层 ──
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

  // ── 现有设置页（真实 DOM 复用）+ 在它下面加分类开关 ──
  function openSettings() {
    const host = document.getElementById('settingsOverlay');
    if (!host) return;
    if (!host.dataset.loaded) {
      const tpl = document.getElementById('settings-template');
      if (!tpl) return;
      const view = tpl.content.querySelector('[data-role="settings-overlay"]').cloneNode(true);
      host.appendChild(view);
      host.dataset.loaded = '1';
      const back = view.querySelector('[data-role="settings-back"]');
      if (back) back.addEventListener('click', closeSettings);
      addClassSwitches(view);
    }
    host.hidden = false;
  }
  function closeSettings() {
    const host = document.getElementById('settingsOverlay');
    if (host) host.hidden = true;
  }
  function addClassSwitches(view) {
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

    const detectorNote = document.createElement('div');
    detectorNote.className = 'settings-note';
    detectorNote.style.marginTop = '4px';
    detectorNote.textContent = '检测器（轮次控制 / 自动续跑 / 空转拦截）只有你能关；模型侧没有开关。';
    page.appendChild(detectorNote);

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
  }
})();
