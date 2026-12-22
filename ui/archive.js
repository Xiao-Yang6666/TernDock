import { invoke } from '@tauri-apps/api/core';
import { renderDiff } from './diff.js';
import { archiveMaterial } from './context.js';
import { esc, names } from './format.js';
const $ = (selector) => document.querySelector(selector);
export { openArchive, openHistory };

function changesView(g) {
  if (g.snapshot_error) return '<p>未能读取 Git 快照 · ' + esc(g.snapshot_error) + '</p>';
  if (g.skipped) return '<p>此阶段未保存 Git 快照。</p>';
  if (!g.available) return '<p>归档时项目未使用 Git。</p>';
  const reference = !g.base ? '暂存区' : g.from_start ? '阶段首条消息时的提交' : '归档时的 HEAD';
  const status = g.entries.map((e) => `${e.xy}  ${e.path}`).join('\n');
  const comparison = g.delta
    ? `<h4>与上次归档相比</h4><pre>${esc(g.delta.join('\n') || '已保存的差异和未跟踪路径没有变化')}</pre>`
    : '';
  return `<strong>${esc(g.branch)} · ${esc(g.base?.slice(0, 9) || '无基线')} → 工作区</strong>
    <p>相对${reference}。包含同目录中其他操作的影响，未跟踪文件只记录路径。</p>
    ${comparison}<h4>归档时的工作区状态</h4><pre>${esc(status || '工作区干净')}${g.truncated ? '\n… 未列出全部文件' : ''}</pre>
    <h4>已跟踪文件差异</h4><div class="saved-patch">${esc(g.patch_error || '没有差异')}</div>${g.patch_truncated ? '<small>快照已截断至 256 KiB</small>' : ''}`;
}
function originalView(messages) {
  const roles = { user: '我', answer: '用户回答', handoff: '交接内容', error: '错误' };
  return messages
    .map((m) => {
      const label = roles[m.role] || names[m.agent] || m.agent;
      const info =
        m.role === 'assistant'
          ? [
              m.model,
              m.usage?.input != null && `输入 ${m.usage.input} tokens`,
              m.usage?.output != null && `输出 ${m.usage.output} tokens`,
            ]
              .filter(Boolean)
              .join(' · ')
          : '';
      return `<section class="saved-entry"><b>${esc(label)}</b> <small>${esc(info)}</small><pre>${esc(m.text)}</pre></section>`;
    })
    .join('');
}
async function openHistory(c, dialog) {
  dialog('归档历史', '<div id="archive-browser"><p>正在加载…</p></div>');
  const root = $('#archive-browser');
  const rows = await invoke('archive_list', { id: c.id });
  if (!root.isConnected) return;
  if (!rows.length) {
    root.innerHTML =
      '<div class="empty"><b>还没有归档</b><span>在对话中输入 /archive，保存第一个阶段。</span></div>';
    return;
  }
  root.innerHTML = `<nav aria-label="历史阶段">${rows
    .map(
      (r) =>
        `<button type="button" data-phase="${r.phase}"><small>第 ${r.phase} 阶段 · ${new Date(r.created).toLocaleDateString()}</small><strong>${esc(r.title)}</strong></button>`,
    )
    .join('')}</nav>
    <section class="archive-detail"><div class="row archive-tabs">
      <button data-tab="summary">摘要</button><button data-tab="changes">代码变更</button><button data-tab="original">原始对话</button></div>
      <div id="archive-content"></div></section>`;
  const content = $('#archive-content');
  let current, detail;
  const tab = (which) => {
    if (!detail) return;
    for (const b of root.querySelectorAll('[data-tab]'))
      b.setAttribute('aria-pressed', b.dataset.tab === which);
    const agents = [
      ...new Set(
        detail.messages.filter((m) => m.role === 'user').map((m) => names[m.agent] || m.agent),
      ),
    ];
    content.innerHTML =
      which === 'changes'
        ? changesView(detail.changes)
        : which === 'original'
          ? originalView(detail.messages)
          : `<small>${new Date(current.created).toLocaleString()} · ${esc(agents.join(' / '))} · ${detail.messages.length} 条记录</small>
      <h3>${esc(current.title)}</h3><pre>${esc(detail.summary)}</pre>`;
    if (which === 'changes' && detail.changes.patch)
      renderDiff(content.querySelector('.saved-patch'), detail.changes.patch, [
        detail.changes.base?.slice(0, 9) || '暂存区',
        '归档时的工作区',
      ]);
    content.scrollTop = 0;
  };
  const select = async (row) => {
    current = row;
    detail = null;
    for (const b of root.querySelectorAll('[data-phase]'))
      b.setAttribute('aria-pressed', +b.dataset.phase === row.phase);
    content.textContent = '正在读取…';
    try {
      const snapshot = await invoke('archive_read', { id: c.id, phase: row.phase });
      if (row !== current) return;
      detail = snapshot;
      tab('summary');
    } catch (e) {
      if (row === current) content.textContent = String(e);
    }
  };
  for (const b of root.querySelectorAll('[data-tab]')) b.onclick = () => tab(b.dataset.tab);
  for (const b of root.querySelectorAll('[data-phase]'))
    b.onclick = () => select(rows.find((r) => r.phase === +b.dataset.phase));
  await select(rows[0]);
}

function openArchive(c, { dialog, providers, models, saved }) {
  const phase = (c.archive_count || 0) + 1;
  const material = archiveMaterial(c);
  const options = [c.agent, 'codex', 'claude'].filter(
    (p, i, list) => p !== 'agy' && providers.includes(p) && list.indexOf(p) === i,
  );
  dialog(
    '归档并继续',
    `<form id="archive-form">
    <div class="phase-stats">第 ${phase} 阶段 · ${c.messages.length} 条记录 · ${esc(c.title)}</div>
    <label>阶段名称<input id="phase-title" maxlength="80" required value="${esc(material.title)}"></label>
    <label><span class="row">交接摘要<span class="grow"></span><small id="brief-count"></small></span>
    <textarea id="phase-summary" required maxlength="4000" spellcheck="false">${esc(material.summary)}</textarea></label>
    <details id="summary-options"><summary>使用 AI 重新总结 <small>可选 · 将消耗模型额度</small></summary>
      ${
        options.length
          ? `<div class="row">
        <select aria-label="总结工具" id="summary-agent">${options.map((p) => `<option value="${p}">${names[p]}</option>`).join('')}</select>
        <input aria-label="总结模型" list="summary-models" id="summary-model" placeholder="CLI 默认模型"><datalist id="summary-models"></datalist>
        <button type="button" class="btn" id="generate-summary">生成摘要</button></div>
        <details class="excerpt"><summary>查看将交给所选 CLI 的对话节选 · ${material.excerpt.length} 字符</summary><pre>${esc(material.excerpt)}</pre></details>`
          : '<p>请先在设置中启用可用的 Codex 或 Claude Code。</p>'
      }
    </details>
    <label class="row git-opt"><input type="checkbox" id="save-git" checked>在本机保存 Git 差异和文件列表</label>
    <small>快照可能包含同目录的其他改动。归档后保留任务及原文，下一次发送时用摘要开启新会话。</small>
    <div id="archive-error" role="alert"></div>
    <div class="row archive-buttons"><button type="button" data-action="cancel" class="btn">取消</button><span class="grow"></span>
      <button type="submit" class="btn primary">确认归档并继续</button></div>
  </form>`,
  );
  const form = $('#archive-form'),
    summary = $('#phase-summary'),
    submit = form.querySelector('[type=submit]'),
    error = $('#archive-error'),
    dialogEl = form.closest('dialog'),
    generate = $('#generate-summary');
  let requestId,
    saving = false,
    generated = false;
  const update = () => {
    $('#brief-count').textContent =
      `${generated ? 'AI 草稿' : '本地摘录'} · ${summary.value.length} / 4000`;
    submit.disabled =
      saving ||
      !!requestId ||
      !summary.value.trim() ||
      !$('#phase-title').value.trim() ||
      summary.value.length > 4000;
  };
  form.oninput = update;
  update();
  const cancel = () => {
    if (requestId) invoke('archive_cancel', { requestId }).catch(() => {});
  };
  const preventClose = (e) => {
    if (saving) e.preventDefault();
  };
  dialogEl.addEventListener('cancel', preventClose);
  dialogEl.addEventListener(
    'close',
    () => {
      dialogEl.removeEventListener('cancel', preventClose);
      cancel();
    },
    { once: true },
  );
  if (generate) {
    const agent = $('#summary-agent'),
      model = $('#summary-model');
    model.onkeydown = (event) => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        generate.click();
      }
    };
    agent.onchange = () => {
      model.value = c.models?.[agent.value] || '';
      $('#summary-models').innerHTML = models[agent.value]
        .map((v) => `<option value="${esc(v)}"></option>`)
        .join('');
    };
    agent.onchange();
    generate.onclick = async () => {
      if (requestId) return cancel();
      requestId = crypto.randomUUID();
      summary.readOnly = agent.disabled = model.disabled = true;
      error.textContent = '';
      generate.textContent = '停止生成';
      update();
      try {
        const result = await invoke('archive_summary', {
          id: c.id,
          updated: c.updated,
          requestId,
          agent: agent.value,
          model: model.value.trim(),
          excerpt: material.excerpt,
        });
        if (result.trim()) {
          summary.value = result;
          generated = true;
          if (result.length > 4000) error.textContent = '摘要超过 4000 字，请精简后再归档。';
        }
      } catch (e) {
        error.textContent = String(e);
      } finally {
        requestId = null;
        if (form.isConnected && dialogEl.open) {
          summary.readOnly = agent.disabled = model.disabled = false;
          generate.textContent = '生成摘要';
          update();
        }
      }
    };
  }
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    saving = true;
    error.textContent = '';
    const payload = {
      id: c.id,
      updated: c.updated,
      title: $('#phase-title').value.trim(),
      summary: summary.value.trim(),
      includeGit: $('#save-git').checked,
    };
    const controls = dialogEl.querySelectorAll('input,textarea,select,button');
    controls.forEach((el) => {
      el.disabled = true;
    });
    submit.textContent = '正在归档…';
    try {
      await invoke('archive_save', payload);
    } catch (e) {
      error.textContent = String(e);
      saving = false;
      controls.forEach((el) => {
        el.disabled = false;
      });
      submit.textContent = '确认归档并继续';
      update();
      return;
    }
    dialogEl.close();
    await saved(phase);
  };
}
