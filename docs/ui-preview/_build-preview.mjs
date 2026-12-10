import fs from 'node:fs';
import path from 'node:path';

const DIR = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-080c1904-94df/docs/ui-preview';
const rawBase = fs.readFileSync(path.join(DIR, '_current-panel.html'), 'utf8');
// 预览要单文件零外链：去掉内联 SVG（图标来自宿主 sprite，静态预览里本来也拿不到），
// 避免 SVG 命名空间里的 http:// 被外链检查误判。
const baseHtml = rawBase.replace(/<svg[\s\S]*?<\/svg>/g, '');
const clientJs = fs.readFileSync(path.join(DIR, '_preview-client.js'), 'utf8');
const rawSettings = fs.readFileSync(path.join(DIR, '_settings-parent.html'), 'utf8');
const settingsHtml = rawSettings.replace(/<svg[\s\S]*?<\/svg>/g, '');

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>目标契约面板 · 现有布局 + 新内容</title>
<style>
  :root {
    --dsw-font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Helvetica Neue", Helvetica, Arial, sans-serif;
    --dsw-alias-label-primary: #0f1115;
    --dsw-alias-label-secondary: #5f6670;
    --dsw-alias-label-tertiary: #8a919b;
    --dsw-alias-border-l2: rgba(0, 0, 0, 0.10);
    --dsw-alias-bg-module-platform: #f5f6f7;
    --dsw-alias-bg-layer-1: #ffffff;
    --dsw-alias-bg-layer-2: #eef1f4;
    --dsw-alias-state-success-primary: #1a7f37;
    --dsw-alias-state-business-primary: #0b57d0;
    --dsw-alias-state-warn-primary: #b26a00;
    --dsw-radius-md: 12px;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: #e9ecef;
    color: var(--dsw-alias-label-primary);
    font-family: var(--dsw-font-family);
    -webkit-font-smoothing: antialiased;
  }
  button { font-family: inherit; }
  .page { max-width: 1240px; margin: 0 auto; padding: 28px 16px 64px; }
  .page-head { margin: 0 0 18px; }
  .page-head h1 { margin: 0 0 6px; font-size: 18px; font-weight: 650; letter-spacing: .2px; }
  .page-head p { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 13px; line-height: 21px; }
  .legend { display: inline-flex; align-items: center; gap: 5px; margin-top: 8px; padding: 2px 8px; border-radius: 999px; background: rgba(11,87,208,.10); color: var(--dsw-alias-state-business-primary); font-size: 12px; font-weight: 600; }
  .legend i { width: 7px; height: 7px; border-radius: 50%; background: var(--dsw-alias-state-business-primary); display: inline-block; }
  .panel-shell { width: 1100px; max-width: 100%; margin: 0 auto; }
  .gb-focus { transition: filter .15s ease, transform .1s ease; }
  .gb-focus:hover { filter: brightness(.97); }
  .gb-focus:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: 2px; }
  .title-link { border: 0; background: transparent; padding: 0; color: var(--dsw-alias-state-business-primary); font-size: 12px; font-weight: 500; line-height: 18px; cursor: pointer; text-align: right; white-space: nowrap; }
  .title-link:hover { text-decoration: underline; }
  .new-tag { display: inline-block; margin-left: 4px; padding: 0 6px; border-radius: 999px; background: rgba(11,87,208,.10); color: var(--dsw-alias-state-business-primary); font-size: 10px; font-weight: 600; line-height: 16px; vertical-align: 1px; }
  .item-meta { color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 16px; overflow-wrap: anywhere; }
  .badge-pending { display: inline-block; padding: 0 5px; border-radius: 4px; border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 36%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 14%, transparent); color: var(--dsw-alias-state-warn-primary); font-size: 10px; font-weight: 600; line-height: 15px; }
  .acceptance-sub { display: flex; flex-direction: column; gap: 1px; }
  .plan-card { border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px; background: var(--dsw-alias-bg-module-platform); padding: 12px 14px; min-width: 0; display: flex; flex-direction: column; gap: 8px; }
  .plan-head { display: flex; align-items: center; gap: 8px; }
  .plan-title { flex: 1 1 auto; min-width: 0; font-size: 14px; font-weight: 500; line-height: 20px; }
  .plan-ver { display: inline-block; margin-left: 4px; padding: 0 6px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-secondary); font-size: 10px; font-weight: 600; line-height: 16px; vertical-align: 1px; }
  .plan-grid { display: flex; flex-direction: column; gap: 7px; }
  .plan-field { display: grid; grid-template-columns: 76px minmax(0, 1fr); gap: 8px; align-items: start; }
  .plan-label { color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 17px; }
  .plan-value { color: var(--dsw-alias-label-primary); font-size: 12px; line-height: 18px; overflow-wrap: anywhere; }
  .scope-allow { display: inline-block; margin: 0 3px 2px 0; padding: 0 5px; border-radius: 4px; background: rgba(26,127,55,.10); color: #146c2e; font-size: 11px; line-height: 17px; }
  .scope-deny { display: inline-block; margin: 0 3px 2px 0; padding: 0 5px; border-radius: 4px; background: rgba(178,106,0,.12); color: #8a5300; font-size: 11px; line-height: 17px; }
  .recall-pop { border: 1px dashed var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-layer-1); padding: 7px 9px; display: flex; flex-direction: column; gap: 4px; }
  .recall-head { color: var(--dsw-alias-label-secondary); font-size: 11px; font-weight: 600; line-height: 16px; margin-bottom: 1px; }
  .recall-row { display: flex; gap: 8px; justify-content: space-between; color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 16px; }
  .recall-row span:first-child { color: var(--dsw-alias-label-primary); flex: 0 0 auto; }
  .settings-overlay { position: fixed; inset: 0; z-index: 30; overflow-y: auto; background: #fff; padding: 16px; }
  .settings-overlay[hidden] { display: none; }
  .settings-overlay .settings-card.settings-extra { width: 100%; max-width: 560px; margin: 12px auto 0; }
  .settings-save { align-self:flex-start; margin-top:4px; padding:2px 8px; border-radius:8px; border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-secondary); font-size:12px; line-height:18px; cursor:pointer; }
  .settings-card { width: 420px; max-width: 100%; margin: 16px auto 0; border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px; background: var(--dsw-alias-bg-module-platform); padding: 12px 14px; display: flex; flex-direction: column; gap: 8px; }
  .settings-title { display: flex; align-items: center; gap: 8px; font-size: 14px; font-weight: 500; line-height: 20px; }
  .settings-sub { color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 16px; margin-top: 2px; }
  .settings-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 12px; line-height: 18px; }
  .settings-row .hint { color: var(--dsw-alias-label-tertiary); font-size: 11px; }
  .switch { position: relative; display: inline-block; width: 30px; height: 17px; flex: 0 0 auto; }
  .switch input { opacity: 0; width: 0; height: 0; }
  .switch span { position: absolute; inset: 0; border-radius: 999px; background: #c9ced6; transition: background .15s ease; cursor: pointer; }
  .switch span::after { content: ""; position: absolute; width: 13px; height: 13px; left: 2px; top: 2px; border-radius: 50%; background: #fff; transition: transform .15s ease; }
  .switch input:checked + span { background: var(--dsw-alias-state-business-primary); }
  .switch input:checked + span::after { transform: translateX(13px); }
  .settings-divider { height: 1px; background: var(--dsw-alias-border-l2); margin: 4px 0; }
  .settings-group { display: flex; flex-direction: column; gap: 5px; }
  .settings-group-title { font-size: 12px; font-weight: 500; line-height: 18px; }
  .settings-group-note { color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 16px; }
  .settings-note { margin: 2px 0 0; color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 17px; }
  .ask-wrap { width: 620px; max-width: 100%; margin: 20px auto 0; }
  .ask-label { color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 16px; margin: 0 0 6px 2px; }
  .ask-card { border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); padding: 12px 14px; display: flex; flex-direction: column; gap: 8px; box-shadow: 0 1px 2px rgba(15,17,21,.04); }
  .ask-head { display: flex; align-items: center; gap: 6px; color: var(--dsw-alias-label-secondary); font-size: 11px; font-weight: 600; line-height: 16px; }
  .ask-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--dsw-alias-state-business-primary); display: inline-block; }
  .ask-q { color: var(--dsw-alias-label-primary); font-size: 13px; line-height: 20px; }
  .ask-q b { font-weight: 650; }
  .ask-detail { color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
  .ask-opts { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 2px; }
  .ask-opts button { padding: 4px 10px; border-radius: 8px; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font-size: 12px; line-height: 18px; cursor: pointer; }
  .ask-opts button[data-ask="yes"] { border-color: var(--dsw-alias-state-business-primary); background: rgba(11,87,208,.08); color: var(--dsw-alias-state-business-primary); font-weight: 600; }
  .ask-opts button:disabled { opacity: .55; cursor: default; }
  .ask-hint { color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 16px; }
  .ask-result { font-size: 12px; line-height: 18px; }
  .ask-result.ok { color: #146c2e; }
  .ask-result.no { color: var(--dsw-alias-state-warn-primary); }
  .modal { position: fixed; inset: 0; background: rgba(15,17,21,.32); display: flex; align-items: flex-start; justify-content: center; padding: 40px 16px; overflow-y: auto; z-index: 20; }
  .modal[hidden] { display: none; }
  .modal-card { width: 560px; max-width: 100%; border-radius: 12px; background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l2); box-shadow: 0 12px 32px rgba(15,17,21,.18); padding: 14px 16px 16px; }
  .modal-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 10px; }
  .modal-title { font-size: 14px; font-weight: 600; line-height: 20px; }
  .doc-body { display: flex; flex-direction: column; gap: 10px; max-height: 60vh; overflow-y: auto; padding-right: 2px; }
  .doc-section { display: flex; flex-direction: column; gap: 3px; }
  .doc-h { color: var(--dsw-alias-label-primary); font-size: 12px; font-weight: 650; line-height: 18px; }
  .doc-p { color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 19px; margin: 0; }
  .doc-list { margin: 0; padding-left: 18px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 19px; }
  .doc-tag { color: var(--dsw-alias-label-tertiary); font-size: 11px; }
</style>
</head>
<body>
<div class="page">
  <header class="page-head">
    <h1>目标契约面板 · 现有布局 + 新内容</h1>
    <p>外框、三张卡、目标执行文档 / 调整记录 / 设置都沿用现有面板，没有重做版式；<span class="legend"><i></i>新增</span> 是这次加的内容。</p>
  </header>

  <div class="panel-shell" id="panelHost"></div>
  <div id="settingsOverlay" class="settings-overlay" hidden></div>

  <section class="settings-card" id="settingsCard" aria-label="设置页" style="display:none">
    <div class="settings-title">设置（二审与轮次控制）<span class="new-tag">现有页 + 下方新增</span></div>
    <div class="settings-sub">现有设置不动</div>
    <div class="settings-row"><span>二审</span><label class="switch"><input type="checkbox" checked aria-label="开启二审"><span></span></label></div>
    <div class="settings-row"><span>轮次控制 <span class="hint">只有你能关</span></span><label class="switch"><input type="checkbox" checked aria-label="轮次控制，只有你能关"><span></span></label></div>
    <div class="settings-row"><span>自动续跑 <span class="hint">只有你能关</span></span><label class="switch"><input type="checkbox" checked aria-label="自动续跑，只有你能关"><span></span></label></div>
    <div class="settings-row"><span>空转拦截 <span class="hint">只有你能关</span></span><label class="switch"><input type="checkbox" checked aria-label="空转拦截，只有你能关"><span></span></label></div>
    <div class="settings-divider"></div>
    <div id="classSwitchesSource" style="display:flex;flex-direction:column;gap:8px;">
    <div class="settings-group">
      <div class="settings-group-title">分类开关 <span class="new-tag">新增</span></div>
      <div class="settings-group-note">事件类：关掉只是少插话，不影响判定</div>
      <div class="settings-row"><span>会话开始状态行</span><label class="switch"><input type="checkbox" checked aria-label="会话开始状态行"><span></span></label></div>
      <div class="settings-row"><span>备忘召回</span><label class="switch"><input type="checkbox" checked aria-label="备忘召回"><span></span></label></div>
      <div class="settings-row"><span>收尾清单</span><label class="switch"><input type="checkbox" checked aria-label="收尾清单"><span></span></label></div>
      <div class="settings-row"><span>文本重复纠偏</span><label class="switch"><input type="checkbox" checked aria-label="文本重复纠偏"><span></span></label></div>
    </div>
    <div class="settings-group">
      <div class="settings-group-note">安全类：关掉就没有拦截，默认全开</div>
      <div class="settings-row"><span>路径越界拦截</span><label class="switch"><input type="checkbox" checked aria-label="路径越界拦截"><span></span></label></div>
      <div class="settings-row"><span>危险命令拦截</span><label class="switch"><input type="checkbox" checked aria-label="危险命令拦截"><span></span></label></div>
      <div class="settings-row"><span>契约闸</span><label class="switch"><input type="checkbox" checked aria-label="契约闸"><span></span></label></div>
    </div>
    <p class="settings-note">检测器（轮次控制 / 自动续跑 / 空转拦截）只有你能关；模型侧没有开关。</p></div>
  </section>

  <section class="ask-wrap" aria-label="对话">
    <div class="ask-label">对话（批准在这里）</div>
    <div class="ask-card">
      <div class="ask-head"><span class="ask-dot"></span>需要你确认</div>
      <div class="ask-q">要不要把 <b>src/export.js</b> 加进这次允许范围？</div>
      <div class="ask-detail">这会把允许动的文件从 3 个变成 4 个。</div>
      <div class="ask-opts">
        <button type="button" data-ask="yes">按这个做（允许）</button>
        <button type="button" data-ask="no">先不改</button>
      </div>
      <div class="ask-hint">批准在对话里完成，不用切面板。</div>
      <div class="ask-result" id="askResult" hidden></div>
    </div>
  </section>
</div>

<div class="modal" id="planModal" hidden>
  <div class="modal-card" role="dialog" aria-label="执行方案">
    <div class="modal-head"><div class="modal-title">执行方案 <span class="plan-ver">v2</span></div><button type="button" class="title-link" data-close-plan>关闭</button></div>
    <div class="plan-grid">
      <div class="plan-field"><div class="plan-label">目标</div><div class="plan-value">把导出功能补齐</div></div>
      <div class="plan-field"><div class="plan-label">背景</div><div class="plan-value">用户要把结果带走，不再手工抄。</div></div>
      <div class="plan-field"><div class="plan-label">已定方案</div><div class="plan-value">新增 CSV 导出入口；不做 Excel。</div></div>
      <div class="plan-field"><div class="plan-label">排除项与原因</div><div class="plan-value">Excel 格式：这次不引入第三方依赖。</div></div>
      <div class="plan-field"><div class="plan-label">关键约束</div><div class="plan-value">不碰数据库 schema；导出的文件走现有下载链路。</div></div>
      <div class="plan-field"><div class="plan-label">允许范围</div><div class="plan-value"><span class="scope-allow">src/export.js</span> <span class="scope-allow">src/tools.js</span> <span class="scope-allow">test/export-*.test.mjs</span></div></div>
      <div class="plan-field"><div class="plan-label">不许动</div><div class="plan-value"><span class="scope-deny">数据库 schema</span> <span class="scope-deny">package.json</span></div></div>
      <div class="plan-field"><div class="plan-label">工作项</div><div class="plan-value">M1 导出入口 · M2 导出格式与边界 · M3 回归测试</div></div>
      <div class="plan-field"><div class="plan-label">未完结事项</div><div class="plan-value">[n01] 导出要能选日期范围；[n02] 假设 CSV 用 UTF-8</div></div>
      <div class="plan-field"><div class="plan-label">下一步</div><div class="plan-value">补“特殊字符转义”的命令检查；再做“大文件不卡界面”判定。</div></div>
    </div>
  </div>
</div>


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

<template id="base-template">${baseHtml}</template>
<template id="settings-template">${settingsHtml}</template>
<script>${clientJs}</script>
</body>
</html>
`;

fs.writeFileSync(path.join(DIR, 'v5-preview.html'), html);
console.log('WROTE ' + path.join(DIR, 'v5-preview.html') + ' bytes=' + Buffer.byteLength(html, 'utf8'));
