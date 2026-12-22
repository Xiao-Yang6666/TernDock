import './git-history.css';
import {
  GitBranch,
  GitFork,
  GitCommitHorizontal,
  Check,
  Tag,
  Cloud,
  Search,
  UserRound,
  RefreshCw,
  X,
  FileCode2,
  Folder,
  Copy,
  AtSign,
  History,
} from 'lucide';
import { esc } from './format.js';
import { graphRows } from './git-graph.js';
const short = (sha) => sha.slice(0, 8);
const date = (time) =>
  new Date(time * 1000).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
const hint = (msg) => `<div class="history-hint">${esc(msg)}</div>`;
export function installHistory({
  invoke,
  icon,
  getChat,
  closeBoard,
  compare,
  notify,
  referenceCommit,
}) {
  const root = document.getElementById('git-panel');
  const $ = (s) => root.querySelector(s);
  let enabled = false,
    session,
    version = 0,
    selection = 0,
    filterTimer;
  const request = (c, params) => invoke('git_history', { id: c.id, request: params });
  const active = () => enabled && !root.hidden;
  function close() {
    ++version;
    ++selection;
    clearTimeout(filterTimer);
    session = null;
    root.hidden = true;
    document.body.classList.remove('with-git');
    root.replaceChildren();
  }
  function configure(on) {
    enabled = on;
    if (!on) {
      close();
      clearBlame();
    }
  }
  function sync(c) {
    if (!session) return;
    if (!c || c.dir !== session.chat.dir) close();
    else session.chat = c;
  }
  function resize(value) {
    const h = Math.min(Math.max(175, value), Math.max(175, window.innerHeight - 375));
    document.body.style.setProperty('--git-height', h + 'px');
    return h;
  }
  window.addEventListener('resize', () => {
    if (active()) resize(Number(localStorage.getItem('git-height')) || innerHeight * 0.36);
  });
  function mount(c) {
    closeBoard();
    root.hidden = false;
    document.body.classList.add('with-git');
    root.innerHTML = `<div id="git-height" role="separator" tabindex="0" aria-label="调整 Git 面板高度" aria-orientation="horizontal"></div>
   <div class="git-toolbar row">
    <b>${icon(GitBranch, 15)} Git</b>
    <div class="history-scope"></div>
    <label class="log-search">${icon(Search, 14)}<input type="search" id="log-query" placeholder="搜索提交信息" maxlength="512" aria-label="搜索提交信息"></label>
    <label class="log-search user-filter">${icon(UserRound, 14)}<input type="search" id="log-author" placeholder="作者" maxlength="512" aria-label="筛选作者"></label>
    <div class="grow"></div><span class="log-count"></span>
    <button class="ico" id="git-reload" title="刷新提交记录">${icon(RefreshCw, 14)}</button>
    <button class="ico" id="git-close" title="收起 Git · Esc">${icon(X, 16)}</button>
   </div>
   <div class="git-panes">
    <nav class="git-branches" aria-label="分支和标签"></nav>
    <div class="git-list" aria-label="提交记录"></div>
    <section class="git-detail" aria-label="提交详情"></section>
   </div>`;
    const grip = $('#git-height');
    resize(Number(localStorage.getItem('git-height')) || innerHeight * 0.36);
    function setHeight(h) {
      localStorage.setItem('git-height', resize(h));
    }
    grip.onpointerdown = (e) => {
      if (e.button !== 0) return;
      grip.setPointerCapture(e.pointerId);
      grip.onpointermove = (e) => setHeight(innerHeight - e.clientY - 26);
      grip.onlostpointercapture = () => (grip.onpointermove = null);
    };
    grip.ondblclick = () => setHeight(innerHeight * 0.36);
    grip.onkeydown = (e) => {
      if (['ArrowUp', 'ArrowDown'].includes(e.key)) {
        e.preventDefault();
        setHeight(root.clientHeight + (e.key === 'ArrowUp' ? 24 : -24));
      }
    };
    $('#git-close').onclick = close;
    $('#git-reload').onclick = () => {
      loadRefs();
      load(false, session.sha);
    };
    for (const el of root.querySelectorAll('input'))
      el.oninput = () => {
        clearTimeout(filterTimer);
        filterTimer = setTimeout(() => load(), 260);
      };
    $('.git-list').onkeydown = (e) => {
      const b = e.target.closest('.commit-row');
      if (!b || !['ArrowUp', 'ArrowDown'].includes(e.key)) return;
      e.preventDefault();
      const next = e.key === 'ArrowUp' ? b.previousElementSibling : b.nextElementSibling;
      if (next?.matches('.commit-row')) {
        next.focus();
        next.click();
      }
    };
  }
  function open({ path = '', line = null, sha = '', scope = '' } = {}) {
    const c = getChat();
    if (!enabled || !c) return;
    clearTimeout(filterTimer);
    session = { chat: c, path, line, scope, rows: [], refs: [], sha: '' };
    mount(c);
    loadRefs();
    return load(false, sha);
  }
  function toggle() {
    if (active()) close();
    else open();
  }
  async function loadRefs() {
    const s = session;
    try {
      const refs = await request(s.chat, { op: 'refs' });
      if (session !== s) return;
      s.refs = refs;
      drawRefs();
    } catch (e) {
      if (session === s) $('.git-branches').innerHTML = hint(e);
    }
  }
  function drawRefs() {
    const { scope, refs } = session;
    const entry = (value, label, glyph, active) =>
      `<button class="branch-item ${value === scope ? 'chosen' : ''}" data-scope="${esc(value)}" title="${esc(label)}">${icon(glyph, 13)}<span>${esc(label)}</span>${active ? icon(Check, 13) : ''}</button>`;
    $('.git-branches').innerHTML =
      entry('', '全部分支', GitFork) +
      entry('HEAD', 'HEAD · 当前分支', GitCommitHorizontal) +
      [
        ['heads', '本地', GitBranch],
        ['remotes', '远程', Cloud],
        ['tags', '标签', Tag],
      ]
        .map(([type, title, glyph]) => {
          const prefix = `refs/${type}/`;
          const list = refs.filter((r) => r.name.startsWith(prefix));
          return list.length
            ? `<details ${type !== 'tags' || scope.startsWith(prefix) ? 'open' : ''}><summary>${title}<small>${list.length}</small></summary>${list.map((r) => entry(r.name, r.name.slice(prefix.length), glyph, r.current)).join('')}</details>`
            : '';
        })
        .join('');
    for (const btn of root.querySelectorAll('[data-scope]'))
      btn.onclick = () => {
        session.scope = btn.dataset.scope;
        if (session.line) {
          session.line = null;
          session.path = '';
        }
        drawRefs();
        load();
      };
  }
  function drawScope() {
    const s = session;
    const label = s.path
      ? s.path + (s.line ? ' · 第 ' + s.line + ' 行' : '')
      : s.scope
        ? s.scope.replace(/^refs\/(heads|remotes|tags)\//, '').replace(/^[a-f0-9]{40,}$/, short)
        : '提交图';
    $('.history-scope').innerHTML =
      `<span title="${esc(label)}">${esc(label)}</span>` +
      (s.path || s.scope ? `<button class="ico" title="清除范围">${icon(X, 13)}</button>` : '');
    const reset = $('.history-scope button');
    if (reset)
      reset.onclick = () => {
        s.path = '';
        s.line = null;
        s.scope = '';
        drawRefs();
        load();
      };
    for (const el of root.querySelectorAll('.log-search')) el.hidden = !!s.line;
  }
  async function load(append = false, focus = '') {
    const s = session;
    if (!s) return;
    clearTimeout(filterTimer);
    const ticket = ++version;
    const list = $('.git-list');
    const query = $('#log-query').value.trim(),
      author = $('#log-author').value.trim();
    drawScope();
    if (!append) {
      ++selection;
      s.rows = [];
      s.sha = '';
      list.innerHTML = hint('正在读取 Git 历史…');
      $('.git-detail').replaceChildren();
      $('.log-count').textContent = '';
    } else if ($('.log-more')) $('.log-more').disabled = true;
    try {
      const data = await request(s.chat, {
        op: 'log',
        scope: s.scope,
        path: s.path,
        line: s.line,
        skip: s.rows.length,
        query,
        author,
      });
      if (ticket !== version || s !== session) return;
      s.rows.push(...data.rows);
      if (
        focus &&
        !s.rows.some((row) => row.sha === focus) &&
        !s.path &&
        !query &&
        !author &&
        s.scope !== focus
      ) {
        s.scope = focus;
        drawRefs();
        return load(false, focus);
      }
      const rows = s.rows;
      const graphs = graphRows(rows, !!(query || author || (s.path && !s.line)));
      const pos = append ? list.scrollTop : 0;
      $('.log-count').textContent = rows.length + (data.more ? '+' : '') + ' 次提交';
      list.innerHTML =
        rows
          .map(
            (
              row,
              i,
            ) => `<button class="commit-row" data-sha="${esc(row.sha)}" title="${esc(row.subject)}&#10;${esc(row.author)} · ${date(row.time)} · ${esc(row.sha)}">
      ${graphs[i]}<span class="commit-subject">${esc(row.subject || '无提交说明')}</span>
      ${row.refs ? `<span class="commit-refs">${esc(row.refs.replace('HEAD -> ', ''))}</span>` : ''}
      <span class="commit-author">${esc(row.author)}</span><time>${date(row.time).slice(5)}</time><code>${esc(short(row.sha))}</code></button>`,
          )
          .join('') + (data.more ? '<button class="log-more">加载更多提交</button>' : '') ||
        hint('没有符合条件的提交');
      if ($('.log-more')) $('.log-more').onclick = () => load(true);
      for (const btn of list.querySelectorAll('.commit-row')) {
        btn.onclick = () => select(btn.dataset.sha);
        btn.classList.toggle('chosen', btn.dataset.sha === s.sha);
      }
      list.scrollTop = pos;
      if (!append && rows.length) {
        const chosen = rows.find((row) => row.sha === focus) || rows[0];
        select(chosen.sha);
        if (focus) $('.commit-row.chosen')?.scrollIntoView({ block: 'nearest' });
      }
    } catch (e) {
      if (s !== session || ticket !== version) return;
      if (append) {
        notify(e);
        if ($('.log-more')) $('.log-more').disabled = false;
      } else list.innerHTML = hint(e);
    }
  }
  async function select(sha, parent = 0) {
    const s = session;
    s.sha = sha;
    const token = ++selection;
    const detail = $('.git-detail');
    for (const el of root.querySelectorAll('.commit-row'))
      el.classList.toggle('chosen', el.dataset.sha === sha);
    detail.innerHTML = hint('读取提交详情…');
    try {
      const info = await request(s.chat, { op: 'detail', sha, parent });
      if (token !== selection || s !== session) return;
      const base = info.parents[parent];
      const parentControl =
        info.parents.length > 1
          ? `<select aria-label="选择对比的父提交">${info.parents.map((id, i) => `<option value="${i}" ${parent === i ? 'selected' : ''}>父提交 ${i + 1} · ${esc(short(id))}</option>`).join('')}</select>`
          : '';
      detail.innerHTML = `<div class="commit-meta">
     <div class="row"><button class="copy-sha" title="复制完整提交 ID">${icon(Copy, 12)} ${esc(short(sha))}</button>
     <span title="${esc(info.email)}">${esc(info.author)}</span><time>${date(info.time)}</time>
     <div class="grow"></div><button class="ico commit-to-chat" title="引用提交到当前对话">${icon(AtSign, 14)}</button></div>
     <div class="commit-message">${esc(info.message)}</div></div>
     <div class="change-heading row">变更文件 · ${info.files.length}<div class="grow"></div>${parentControl}</div>
     <div class="commit-files"></div>`;
      const files = detail.querySelector('.commit-files');
      if (!info.files.length) files.innerHTML = hint('当前项目范围内没有文件变更');
      const folders = new Map();
      info.files.forEach(({ code, path }, i) => {
        const cut = path.lastIndexOf('/');
        const group = path.slice(0, cut + 1);
        if (!folders.has(group)) folders.set(group, []);
        folders
          .get(group)
          .push(
            `<button data-file="${i}" title="${esc(path)} · 打开左右对比"><span data-code="${esc(code)}">${esc(code)}</span>${icon(FileCode2, 14)}<span>${esc(path.slice(cut + 1))}</span></button>`,
          );
      });
      for (const [group, items] of folders) {
        files.insertAdjacentHTML(
          'beforeend',
          group
            ? `<details open><summary title="${esc(group)}">${icon(Folder, 13)} ${esc(group.slice(0, -1))}</summary>${items.join('')}</details>`
            : items.join(''),
        );
      }
      files.onclick = (e) => {
        const btn = e.target.closest('[data-file]');
        if (!btn) return;
        const path = info.files[Number(btn.dataset.file)].path;
        compare(path, [base ? short(base) : '空文件', short(sha)], () =>
          request(s.chat, { op: 'patch', sha, parent, path }),
        );
      };
      const selectParent = detail.querySelector('select');
      if (selectParent) selectParent.onchange = () => select(sha, Number(selectParent.value));
      $('.copy-sha').onclick = async () => {
        try {
          await navigator.clipboard.writeText(sha);
          notify('已复制提交 ID');
        } catch (e) {
          notify(e);
        }
      };
      $('.commit-to-chat').onclick = () => referenceCommit(sha, info.message.split('\n')[0]);
    } catch (e) {
      if (token === selection && session === s) detail.innerHTML = hint(e);
    }
  }
  function clearBlame() {
    const source = document.querySelector('#reader .source');
    if (!source) return;
    source.classList.remove('annotated');
    delete source.annotations;
    for (const node of source.querySelectorAll('.blame-mark,.blame-number')) node.remove();
    delete source.dataset.pending;
  }
  async function annotate(path, source) {
    if (source.classList.contains('annotated')) return clearBlame();
    if (source.dataset.pending) return;
    source.dataset.pending = 'true';
    const c = getChat();
    try {
      const { lines, commits } = await request(c, { op: 'blame', path });
      if (!enabled || !source.isConnected || !source.dataset.pending || getChat()?.dir !== c.dir)
        return;
      source.classList.add('annotated');
      source.annotations = { lines, commits };
      const rows = source.querySelectorAll(':scope > [data-line]');
      rows.forEach((el, i) => {
        const id = lines[i];
        const item = commits[id];
        const mark = document.createElement('button');
        mark.className = 'blame-mark';
        if (!id || /^0+$/.test(id)) {
          mark.textContent = id ? '未提交' : '';
          mark.disabled = true;
        } else {
          mark.innerHTML = `<span>${esc(item.author)}</span><code>${esc(short(id))}</code>`;
          mark.title = `${item.author} · ${date(item.time)}\n${item.summary}\n点击查看提交`;
          mark.onclick = () => {
            markLine(el);
            open({ sha: id });
          };
        }
        const number = document.createElement('span');
        number.className = 'blame-number';
        number.textContent = i + 1;
        el.prepend(mark, number);
      });
    } catch (e) {
      if (source.isConnected) notify(e);
    } finally {
      delete source.dataset.pending;
    }
  }
  function markLine(el) {
    el.closest('.source')?.querySelector('.line-selected')?.classList.remove('line-selected');
    el.classList.add('line-selected');
  }
  function actions(target, path) {
    if (!enabled) return [];
    const lineEl = target.closest('.source > [data-line]');
    const source = target.closest('#reader')?.querySelector('.source');
    const n = Number(lineEl?.dataset.line);
    if (lineEl) markLine(lineEl);
    const lookup =
      n &&
      (source.annotations
        ? Promise.resolve({
            sha: source.annotations.lines[n - 1],
            commits: source.annotations.commits,
          })
        : request(getChat(), { op: 'blame', path, line: n })
            .then(({ lines, commits }) => ({ sha: lines[0], commits }))
            .catch((error) => ({ error: String(error) })));
    const summaryButton = n && [
      '查看此行最后提交',
      GitCommitHorizontal,
      async () => {
        const { sha, error } = await lookup;
        if (!enabled || !lineEl.isConnected) return;
        if (error) return notify(error);
        if (sha && !/^0+$/.test(sha)) return open({ sha });
        notify('该行尚未提交');
      },
      null,
      async (el) => {
        el.classList.add('line-commit');
        el.setAttribute('aria-label', '查看此行最后提交');
        const label = document.createElement('span');
        label.textContent = '正在读取此行提交…';
        el.replaceChildren(el.firstElementChild, label);
        const { sha, commits, error } = await lookup;
        if (!el.isConnected) return;
        if (error || !sha || /^0+$/.test(sha)) {
          label.textContent = error ? '暂无行提交记录' : '本地修改 · 尚未提交';
          el.title = error || label.textContent;
          el.disabled = true;
          return;
        }
        const item = commits[sha];
        label.innerHTML =
          '<b>' +
          esc(item.author) +
          ' · ' +
          esc(short(sha)) +
          '</b><small>' +
          esc(item.summary) +
          '</small>';
        el.title =
          item.author + ' · ' + date(item.time) + '\n' + item.summary + '\n点击查看此行最后提交';
      },
    ];
    return [
      summaryButton,
      source && [
        source.classList.contains('annotated') ? '隐藏行提交人' : '显示行提交人',
        UserRound,
        () => annotate(path, source),
      ],
      n && ['查看此行提交记录', History, () => open({ path, line: n, scope: 'HEAD' })],
      ['查看文件历史', History, () => open({ path, scope: 'HEAD' })],
      ['打开 Git 提交图', GitFork, () => open()],
      '-',
    ];
  }
  return {
    configure,
    active,
    sync,
    actions,
    close,
    open,
    toggle,
    get enabled() {
      return enabled;
    },
  };
}
