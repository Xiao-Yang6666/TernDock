import './style.css';
import './workspace.css';
import { invoke, Channel } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import {
  House,
  Columns3,
  Plus,
  Search,
  FolderOpen,
  FolderPlus,
  ListTree,
  PanelLeft,
  PanelRight,
  File,
  FileCode2,
  ArrowUp,
  ChevronDown,
  Square,
  Check,
  RotateCcw,
  Trash2,
  X,
  Pencil,
  ArrowRightLeft,
  Clipboard,
  Ellipsis,
  Folder,
  Clock3,
  MessageSquarePlus,
  ChevronRight,
  History,
  RefreshCw,
  CheckCheck,
  CircleDashed,
  LoaderCircle,
  TriangleAlert,
  GitBranch,
  AtSign,
  Minus,
  Settings,
  Puzzle,
  ExternalLink,
  Download,
} from 'lucide';
import MarkdownIt from 'markdown-it';
import { handoff } from './context.js';
import { bindPicker } from './picker.js';
import { version } from '../package.json';
const md = new MarkdownIt({ html: false, breaks: true, linkify: false });
md.disable(['image', 'link', 'autolink']);
const $ = (s) => document.querySelector(s);
const names = { codex: 'Codex', claude: 'Claude Code', agy: 'Antigravity' };
const stages = { todo: '待开始', running: '执行中', waiting: '待跟进', done: '已完成' };
const marks = { todo: CircleDashed, running: LoaderCircle, waiting: Clock3, done: CheckCheck };
const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const base = (p) => p.split(/[\\/]/).filter(Boolean).pop() || p;
function icon(paths, size = 16) {
  return `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${paths
    .map(
      ([tag, attrs]) =>
        '<' +
        tag +
        ' ' +
        Object.entries(attrs)
          .map(([k, v]) => k + '="' + v + '"')
          .join(' ') +
        '/>',
    )
    .join('')}</svg>`;
}
const glyphs = {
  codex:
    '<path d="M5 7a6 6 0 0 1 11-2A6 6 0 0 1 21 14a6 6 0 0 1-9 6 6 6 0 0 1-9-5A6 6 0 0 1 5 7Z"/><path d="m7.5 9.5 3 2.5-3 2.5m5.5 0h3.5"/>',
  claude: Array.from(
    { length: 12 },
    (_, i) => `<path d="M12 10.5 11.2 2" transform="rotate(${i * 30} 12 12)"/>`,
  ).join(''),
  agy: '<path d="M2 19C8 18 7 5 12 5s4 13 10 14M8 15q4-4 8 0"/>',
};
function logo(p, size = 18) {
  return `<svg class="logo ${p}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">${glyphs[p]}</svg>`;
}
// TernTTY's flight motif, kept in sync with its home screen.
const flight = Array.from(
  { length: 21 },
  (_, i) =>
    `<path d="M0 ${49 + i * 0.7} C100 ${47 - i * 1.6} 142 ${98 - i * 1.1} 238 ${46 - i * 0.75} S340 ${4 + i * 4} 460 ${31 + i * 1.6}"/>`,
).join('');
let chats = [],
  agents = [],
  agentStatus = [],
  tabs = [],
  route = 'home',
  chat = null,
  filter = '',
  query = '',
  lastAgent = 'codex',
  generation = 0;
const drafts = new Map(),
  contexts = new Map(),
  jobs = new Map();
const view = $('#view'),
  modal = $('#modal');
const button = (action, glyph, title, cls = 'ico') =>
  `<button class="${cls}" data-action="${action}" title="${esc(title)}" aria-label="${esc(title)}">${icon(glyph)}</button>`;
let timer;
function notify(s) {
  $('#toast').textContent = s;
  $('#toast').hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => ($('#toast').hidden = true), 4200);
}
function guard(fn) {
  return (...args) =>
    Promise.resolve()
      .then(() => fn(...args))
      .catch((e) => {
        if (modal.open) modal.close();
        notify(String(e));
      });
}
function age(time) {
  const m = Math.floor((Date.now() - time) / 60000);
  return m < 1
    ? '刚刚'
    : m < 60
      ? m + ' 分钟前'
      : m < 1440
        ? Math.floor(m / 60) + ' 小时前'
        : new Date(time).toLocaleDateString('zh-CN');
}
function badge(s) {
  return `<span class="badge ${s}"><i></i>${stages[s]}</span>`;
}
const folded = new Set(),
  expanded = new Set(),
  closedSections = new Set();
const work = $('#workspace');
let fileVersion = 0,
  idea = '',
  homeDir = '',
  leftHidden = localStorage.getItem('left-off') === 'true',
  rightHidden = localStorage.getItem('right-off') === 'true';
let leftWidth = Number(localStorage.getItem('left-width')) || 238,
  rightWidth = Number(localStorage.getItem('right-width')) || 248;
let lastSide = 'left';
let boardReturn = 'home';
function layout() {
  const width = window.innerWidth;
  const hideRight = rightHidden || (!leftHidden && width < 950 && lastSide === 'left');
  const hideLeft = leftHidden || (!rightHidden && width < 950 && lastSide === 'right');
  work.classList.toggle('left-off', hideLeft);
  work.classList.toggle('right-off', hideRight);
  const available = width - 432;
  const left = Math.min(leftWidth, available - (hideRight ? 0 : 208));
  const right = Math.min(rightWidth, available - (hideLeft ? 0 : left));
  work.style.setProperty('--left', left + 'px');
  work.style.setProperty('--right', right + 'px');
  $('#top [data-action=left]')?.classList.toggle('active', !hideLeft);
  $('#top [data-action=right]')?.classList.toggle('active', !hideRight);
}
function toggle(side, open = false) {
  lastSide = side;
  if (side === 'left') leftHidden = !open && !work.classList.contains('left-off');
  else rightHidden = !open && !work.classList.contains('right-off');
  localStorage.setItem(side + '-off', side === 'left' ? leftHidden : rightHidden);
  layout();
}
for (const side of ['left', 'right']) {
  const grip = $('#' + side + '-grip');
  grip.onpointerdown = (e) => {
    grip.setPointerCapture(e.pointerId);
    grip.classList.add('dragging');
    grip.onpointermove = (e) => {
      if (side === 'left') leftWidth = Math.max(186, Math.min(e.clientX, 420));
      else rightWidth = Math.max(208, Math.min(window.innerWidth - e.clientX, 430));
      layout();
    };
    grip.onlostpointercapture = () => {
      grip.onpointermove = null;
      grip.classList.remove('dragging');
      localStorage.setItem(side + '-width', side === 'left' ? leftWidth : rightWidth);
    };
  };
}
window.addEventListener('resize', layout);
function tree() {
  const scroll = $('#tree').scrollTop;
  const groups = new Map();
  for (const c of chats) {
    if (
      ![c.title, c.dir, names[c.agent], stages[c.status]]
        .join(' ')
        .toLowerCase()
        .includes(query.toLowerCase().trim())
    )
      continue;
    if (!groups.has(c.dir)) groups.set(c.dir, []);
    groups.get(c.dir).push(c);
  }
  $('#tree').innerHTML =
    `<div class="tree-heading">项目 <small>${groups.size}</small><div class="grow"></div>${button('collapse', ListTree, '折叠或展开全部项目')}${button('open', FolderPlus, '打开项目文件夹')}</div>` +
    ([...groups]
      .map(([dir, items]) => {
        const show = query || !folded.has(dir);
        return `<div class="tree-entry"><button data-action="folder" data-root="${esc(dir)}" aria-expanded="${!!show}" title="${esc(dir)}">${icon(show ? ChevronDown : ChevronRight, 14)}${icon(show ? FolderOpen : Folder, 16)}<span class="tree-title">${esc(base(dir))}</span></button><button class="ico" data-action="in-project" data-root="${esc(dir)}" title="在此项目新建对话">${icon(Plus, 15)}</button></div>
 ${show ? '<div class="leaves">' + items.map((c) => `<button class="leaf ${c.id === route ? 'active' : ''}" data-action="chat" data-id="${c.id}" title="${esc(c.title)} · ${names[c.agent]} · ${stages[c.status]}">${logo(c.agent, 15)}<span>${esc(c.title)}</span><i class="${c.status}"></i></button>`).join('') + '</div>' : ''}`;
      })
      .join('') ||
      `<div class="tree-hint">${query ? '没有找到匹配的对话' : '打开项目后，对话会按文件夹分组。'}<button class="link" data-action="open">${icon(FolderOpen, 14)}打开文件夹</button></div>`);
  $('#tree').scrollTop = scroll;
}
function chrome() {
  const active = chats.filter((c) => c.status === 'running').length;
  $('#top').innerHTML =
    `<img src="terndock.png" alt=""><strong>TernDock</strong>${button('left', PanelLeft, '项目侧栏 · Ctrl B')}<button class="center" data-action="search">${icon(Search, 14)}<span>${esc(chat ? base(chat.dir) : '搜索项目和对话')}</span><kbd>Ctrl K</kbd></button><div class="grow"></div>${button('right', PanelRight, '详情侧栏 · Ctrl Alt B')}`;
  $('#navigation').innerHTML =
    `<button data-action="new" class="${route === 'home' ? 'on' : ''}">${icon(MessageSquarePlus)}新对话<kbd>Ctrl N</kbd></button><button data-action="board" class="${route === 'board' ? 'on' : ''}">${icon(Columns3)}任务看板<kbd>${chats.filter((c) => c.status !== 'done').length}</kbd></button>`;
  if (!$('#search input')) {
    $('#search').innerHTML =
      icon(Search, 14) + '<input placeholder="筛选项目和对话" aria-label="筛选项目和对话">';
    $('#search input').oninput = (e) => {
      query = e.target.value;
      tree();
    };
    $('#search').onsubmit = (e) => {
      e.preventDefault();
      $('#tree .leaf')?.click();
    };
  }
  $('#search input').value = query;
  tree();
  $('#bar').innerHTML =
    `<button class="tab ${route === 'home' ? 'on' : ''}" data-action="home">${icon(House, 15)}工作台</button><button class="tab ${route === 'board' ? 'on' : ''}" data-action="board">${icon(Columns3, 15)}任务看板</button><div id="tabs">${tabs
      .map((id) => chats.find((c) => c.id === id))
      .filter(Boolean)
      .map(
        (c) =>
          `<div class="tab ${route === c.id ? 'on' : ''}"><button data-action="chat" data-id="${c.id}">${logo(c.agent, 15)}<span>${esc(c.title)}</span>${c.status === 'running' ? '<i class="pulse"></i>' : ''}</button><button data-action="close" data-id="${c.id}" title="关闭标签页">${icon(X, 13)}</button></div>`,
      )
      .join('')}</div>${button('new', Plus, '新对话 · Ctrl N')}`;
  $('#tabs .on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  $('#status').innerHTML =
    `<b>TernDock ${version}</b><span>${projects().length} 个项目 · ${chats.length} 个对话 · ${active} 个执行中</span><div class="grow"></div><button data-action="agents"><i class="${agents.length ? 'ok' : ''}"></i>${agents.length} / 3 个工具已检测</button>${button('settings', Settings, '设置')}${button('refresh', RefreshCw, '重新检测工具')}`;
  layout();
  inspector();
}
function section(key, title, content) {
  return `<details data-group="${key}" ${closedSections.has(key) ? '' : 'open'}><summary>${icon(ChevronRight, 14)}${title}</summary>${content}</details>`;
}
function inspector() {
  const panel = $('#right'),
    c = chat,
    version = ++fileVersion,
    scroll = panel.scrollTop;
  const links = chats.filter((t) => ['running', 'waiting'].includes(t.status)).slice(0, 10);
  let html = `<div class="side-title">${c ? '项目资源' : '工作区概览'}<div class="grow"></div>${c ? button('reload-files', RefreshCw, '刷新 Git 和文件') : ''}${button('right', X, '收起详情')}</div>`;
  if (c) {
    html += section('questions', '待确认问题', '<div id="questions"><div class="tree-hint">读取中…</div></div>');
    html += section('git', 'Git 管理', `<div id="git"><div class="tree-hint">读取中…</div></div>`);
    html += section(
      'files',
      '项目文件',
      `<div class="file-root" title="${esc(c.dir)}">${icon(FolderOpen, 15)}<span class="file-label">${esc(base(c.dir))}</span><div class="grow"></div></div><div id="files"></div>`,
    );
  } else {
    html += section(
      'counts',
      '任务进度',
      '<div class="info">' +
        Object.entries(stages)
          .map(
            ([s, n]) =>
              `<button data-action="board" class="row">${badge(s)}<strong>${chats.filter((t) => t.status === s).length}</strong></button>`,
          )
          .join('') +
        '</div>',
    );
    html += section(
      'pending',
      '跟进列表',
      links
        .map(
          (t) =>
            `<button class="entry-link" data-action="chat" data-id="${t.id}">${logo(t.agent, 15)}<span>${esc(t.title)}</span><i class="${t.status}"></i></button>`,
        )
        .join('') || '<div class="tree-hint">没有待跟进的任务</div>',
    );
    html += section(
      'tools',
      '本机工具',
      '<div class="info">' +
        Object.entries(names)
          .map(
            ([p, n]) =>
              `<button class="row" data-action="quick" data-agent="${p}">${logo(p, 16)}<b>${n}</b><small>${agents.includes(p) ? '已检测' : '未找到'}</small></button>`,
          )
          .join('') +
        '</div>',
    );
  }
  panel.innerHTML = html;

  for (const d of panel.querySelectorAll('details'))
    d.ontoggle = () => {
      if (version !== fileVersion) return;
      if (d.open && d.dataset.group === 'git') loadGit(c, version);
      if (d.open) closedSections.delete(d.dataset.group);
      else closedSections.add(d.dataset.group);
      if (
        d.open &&
        d.dataset.group === 'files' &&
        version === fileVersion &&
        !$('#files').childElementCount
      )
        loadFolder($('#files'), '', 0, version, c);
    };
  panel.scrollTop = scroll;
  loadQuestions(c?.id || null, version);
}
async function loadQuestions(chatId, version) {
  const target = $('#questions');
  if (!target) return;
  try {
    const rows = await invoke('questions', { chatId });
    if (version !== fileVersion || !target.isConnected) return;
    target.innerHTML = rows.length
      ? rows.map((q) => `<article class="question-card ${esc(q.status)}"><div class="question-head"><span class="question-state">${q.status === 'answered' ? '已回答' : '待回答'}</span><small>${age(q.updated)}</small></div><p>${esc(q.question)}</p>${q.status === 'answered' ? `<div class="question-answer">${esc(q.answer)}</div>` : `<form class="question-form" data-question="${esc(q.id)}"><input required placeholder="输入回答…"><button class="btn primary">回答</button></form>`}</article>`).join('')
      : '<div class="tree-hint">暂无待确认问题</div>';
  } catch {
    target.innerHTML = '<div class="tree-hint">问题收件区暂不可用</div>';
  }
}
async function loadGit(c, version) {
  const target = $('#git');
  if (!target) return;
  try {
    const status = await invoke('git_status', { id: c.id });
    if (version !== fileVersion || !target.isConnected) return;
    if (!status.available) {
      target.innerHTML = '<div class="tree-hint">当前目录不是 Git 仓库</div>';
      return;
    }
    const { entries, truncated, branch } = status;
    const branchName = branch === 'HEAD (no branch)' ? '游离 HEAD' : branch;
    target.innerHTML = `<div class="git-summary row">${icon(GitBranch, 14)}<span class="file-label" title="${esc(branchName)}">${esc(branchName)}</span><div class="grow"></div><small>${entries.length || truncated ? entries.length + (truncated ? '+' : '') + ' 个变更' : '工作区干净'}</small></div><div class="changes"></div>`;
    const list = target.querySelector('.changes');
    const conflict = (xy) => ['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'].includes(xy);
    for (const [label, items, cached] of [
      ['冲突', entries.filter((e) => conflict(e.xy)), false],
      ['已暂存', entries.filter((e) => !conflict(e.xy) && ![' ', '?'].includes(e.xy[0])), true],
      ['未暂存', entries.filter((e) => !conflict(e.xy) && ![' ', '?'].includes(e.xy[1])), false],
      ['未跟踪', entries.filter((e) => e.xy === '??'), false],
    ]) {
      if (!items.length) continue;
      list.insertAdjacentHTML(
        'beforeend',
        `<div class="change-title">${label} · ${items.length}</div>`,
      );
      for (const { path, xy } of items) {
        const row = document.createElement('div');
        row.className = 'change row';
        const code = conflict(xy) ? 'U' : xy[cached ? 0 : 1];
        const op = cached ? 'unstage' : 'stage',
          hint = cached ? '取消暂存' : '暂存';
        const mode = xy === '??' ? 'file' : cached ? 'cached' : 'diff';
        row.innerHTML = `<button class="git-entry" title="${esc(path)}"><span class="git-code" data-code="${esc(code)}">${esc(code)}</span><span class="file-label">${esc(base(path))}</span><small class="file-label">${esc(path.slice(0, -base(path).length).slice(0, -1))}</small></button>${conflict(xy) ? '' : button(op, cached ? Minus : Plus, hint + ' · ' + path)}`;
        markPreview(row.firstElementChild, path, mode);
        row.firstElementChild.onclick = () => previewFile(c, path, mode);
        const change = row.querySelector('.ico');
        if (change)
          change.onclick = guard(async () => {
            change.disabled = true;
            try {
              await invoke('git_file', { id: c.id, relative: path, action: op });
              if (chat?.id === c.id) {
                if (preview?.path === path && preview.mode !== 'file') closePreview();
                inspector();
              }
            } finally {
              change.disabled = false;
            }
          });
        list.append(row);
      }
    }
    if (truncated)
      list.insertAdjacentHTML('beforeend', '<div class="tree-hint">仅显示部分变更</div>');
  } catch (e) {
    target.innerHTML = '<div class="tree-hint">' + esc(e) + '</div>';
  }
}

let preview;
function markPreview(button, path, mode) {
  button.dataset.previewPath = path;
  button.dataset.previewMode = mode;
  button.classList.toggle('viewing', preview?.path === path && preview?.mode === mode);
}
const languageByExtension = {
  rs: 'rust', js: 'javascript', mjs: 'javascript', cjs: 'javascript', ts: 'typescript',
  jsx: 'javascript', tsx: 'typescript', json: 'json', jsonc: 'json', py: 'python',
  rb: 'ruby', go: 'go', java: 'java', kt: 'kotlin', c: 'c', h: 'c', cpp: 'cpp',
  hpp: 'cpp', cs: 'csharp', swift: 'swift', css: 'css', scss: 'css', html: 'html',
  xml: 'html', vue: 'vue', svelte: 'svelte', sh: 'shell', bash: 'shell', ps1: 'powershell',
  yaml: 'yaml', yml: 'yaml', toml: 'toml', sql: 'sql', md: 'markdown', markdown: 'markdown',
};
const keywordSets = {
  rust: 'as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while',
  javascript: 'as async await break case catch class const continue debugger default delete do else export extends false finally for from function if import in instanceof let new null of return static super switch this throw true try typeof undefined var void while with yield',
  typescript: 'as async await break case catch class const continue debugger default delete do else export extends false finally for from function if import in instanceof interface let namespace never new null of private protected public readonly return static super switch this throw true try type typeof undefined var void while with yield',
  python: 'and as assert async await break case class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return True try while with yield',
  go: 'break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var true false nil',
  java: 'abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while true false null',
  kotlin: 'as break class continue do else false for fun if in interface is null object package return super this throw true try typealias typeof val var when while by catch constructor delegate dynamic field file finally get import init param property receiver set setparam where actual abstract annotation companion const crossinline data enum expect external final infix inline inner internal lateinit noinline open operator out override private protected public reified sealed suspend tailrec vararg',
  c: 'auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while true false NULL',
  cpp: 'alignas alignof auto bool break case catch char class const constexpr continue default delete do double else enum explicit export extern false float for friend if inline int long namespace new nullptr operator private protected public register return short signed sizeof static struct switch template this throw true try typedef typename union unsigned using virtual void volatile while',
  csharp: 'abstract as base bool break byte case catch char class const continue decimal default delegate do double else enum event explicit extern false finally fixed float for foreach goto if implicit in int interface internal is lock long namespace new null object operator out override params private protected public readonly ref return sbyte sealed short sizeof stackalloc static string struct switch this throw true try typeof uint ulong unchecked unsafe ushort using virtual void volatile while',
  swift: 'associatedtype break case class continue convenience default defer deinit didSet do else enum extension false fallthrough final for func get guard if import in init inout internal is let nil open operator private protocol public repeat required rethrows return self Self set static struct subscript super switch throw throws true try typealias var where while weak willSet',
  shell: 'case do done elif else esac fi for function if in select then time until while do done export local readonly set unset true false',
  sql: 'select from where insert into update delete create alter drop table index join inner left right on as and or not null values group by order having limit offset distinct union all count sum avg min max',
};
function previewLanguage(path) {
  const match = path.toLowerCase().match(/\.([a-z0-9]+)$/);
  return match ? languageByExtension[match[1]] || 'text' : 'text';
}
function highlightLine(line, language) {
  const keywords = new Set((keywordSets[language] || '').split(/\s+/));
  const pattern = /(\/\/.*$|\/\*.*?\*\/|#.*$|<!--.*?-->|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][\w$]*\b)/g;
  let result = '', cursor = 0, match;
  while ((match = pattern.exec(line))) {
    result += esc(line.slice(cursor, match.index));
    const token = match[0];
    let kind = 'plain';
    if (/^(\/\/|\/\*|#|<!--)/.test(token)) kind = 'comment';
    else if (/^["'`]/.test(token)) kind = 'string';
    else if (/^\d/.test(token)) kind = 'number';
    else if (keywords.has(token)) kind = 'keyword';
    else if (language === 'json' && /^\s*:/.test(line.slice(match.index + token.length))) kind = 'property';
    result += kind === 'plain' ? esc(token) : `<span class="tok-${kind}">${esc(token)}</span>`;
    cursor = match.index + token.length;
  }
  return result + esc(line.slice(cursor));
}
function highlightPreview() {
  for (const b of document.querySelectorAll('[data-preview-path]')) {
    b.classList.toggle(
      'viewing',
      b.dataset.previewPath === preview?.path && b.dataset.previewMode === preview?.mode,
    );
  }
}
const pane = $('#preview');
function closePreview() {
  if (!preview) return;
  preview = null;
  highlightPreview();
  pane.hidden = true;
  pane.replaceChildren();
  view.inert = false;
  $('#prompt')?.focus({ preventScroll: true });
}
function reference(path) {
  closePreview();
  const input = $('#prompt');
  input.setRangeText('`' + path + '` ', input.selectionStart, input.selectionEnd, 'end');
  input.oninput();
  input.focus();
}
async function previewFile(c, path, mode = 'file') {
  const request = (preview = { path, mode });
  highlightPreview();
  pane.hidden = false;
  // The preview floats above the editor. Keep the conversation console usable.
  view.inert = false;
  const label = { file: '只读预览', diff: '未暂存差异', cached: '已暂存差异' }[mode];
  pane.innerHTML = `<div class="preview-bar row">${icon(mode === 'file' ? FileCode2 : GitBranch, 15)}<strong class="file-label" title="${esc(path)}">${esc(path)}</strong><div class="grow"></div><small>${label}</small>${button('reference', AtSign, '引用路径到对话')}${button('preview-refresh', RefreshCw, '重新读取')}${button('preview-close', X, '返回对话 · Esc')}</div><div id="reader" tabindex="0"><div class="tree-hint">读取中…</div></div>`;
  const reader = $('#reader');
  reader.focus();
  try {
    const result = await invoke(mode === 'file' ? 'read_file' : 'git_file', {
      id: c.id,
      relative: path,
      action: mode,
    });
    if (preview !== request) return;
    const { content, image, binary, truncated } = result;
    if (image) {
      const img = new Image();
      img.alt = path;
      img.onerror = () => (reader.textContent = '无法解码图片');
      img.src = image;
      reader.replaceChildren(img);
      return;
    }
    if (binary || !content) {
      reader.innerHTML =
        '<div class="tree-hint">' +
        (binary
          ? '二进制文件或非 UTF-8 编码，无法预览'
          : mode === 'file'
            ? '空文件'
            : '没有可显示的差异，请刷新 Git 状态') +
        '</div>';
      return;
    }
    const lines = content.split(/\r?\n/, 10001);
    const clipped = lines.length > 10000 || truncated;
    const notice = clipped
      ? '<div class="tree-hint">文件较大，仅显示前 768 KiB 或 10,000 行。</div>'
      : '';
    const language = previewLanguage(path);
    function source() {
      reader.innerHTML =
        notice +
        `<div class="source-meta"><span>${esc(language)}</span><span>${lines.slice(0, 10000).length.toLocaleString()} 行</span></div><pre class="source">` +
        lines
          .slice(0, 10000)
          .map((line, index) => {
            const type =
              mode === 'file'
                ? ''
                : line.startsWith('@@')
                  ? 'hunk'
                  : line.startsWith('+')
                    ? 'added'
                    : line.startsWith('-')
                      ? 'removed'
                      : '';
            const body = mode === 'file' ? highlightLine(line, language) : esc(line);
            return `<span data-line="${index + 1}" class="${type}">${body}</span>`;
          })
          .join('\n') +
        '</pre>';
    }
    if (mode === 'file' && /\.(md|markdown)$/i.test(path) && !clipped) {
      const toggle = document.createElement('button');
      toggle.className = 'btn';
      toggle.textContent = '源码';
      $('.preview-bar small').replaceWith(toggle);
      const render = () =>
        (reader.innerHTML = '<div class="body document">' + md.render(content) + '</div>');
      toggle.onclick = () => {
        const showSource = toggle.textContent === '源码';
        if (showSource) source();
        else render();
        toggle.textContent = showSource ? '预览' : '源码';
      };
      render();
    } else source();
  } catch (e) {
    if (preview === request) reader.innerHTML = '<div class="tree-hint">' + esc(e) + '</div>';
  }
}

async function loadFolder(container, parent, depth, version, c) {
  container.innerHTML = '<div class="tree-hint">读取中…</div>';
  try {
    const rows = await invoke('files', { id: c.id, relative: parent });
    if (version !== fileVersion || !container.isConnected) return;
    container.replaceChildren();
    if (!rows.length) container.innerHTML = '<div class="tree-hint">空文件夹</div>';
    for (const { name, folder } of rows) {
      const path = parent ? parent + '/' + name : name,
        key = c.dir + '|' + path;
      const b = document.createElement('button');
      b.className = 'file-row ' + (folder ? 'folder-row' : '');
      b.style.setProperty('--depth', depth);
      b.title = folder ? path : '预览文件 · ' + path;
      container.append(b);
      const label = '<span class="file-label">' + esc(name) + '</span>';
      if (!folder) {
        b.innerHTML =
          icon(/\.(ts|js|rs|jsx|css|json|html|py|vue|tsx)$/.test(name) ? FileCode2 : File, 14) +
          label;
        const row = document.createElement('div');
        row.className = 'file-item row';
        b.replaceWith(row);
        row.append(b);
        row.insertAdjacentHTML('beforeend', button('reference', AtSign, '引用路径 · ' + path));
        row.lastElementChild.dataset.path = path;
        markPreview(b, path, 'file');
        b.onclick = () => previewFile(c, path);
        continue;
      }
      const sub = document.createElement('div');
      container.append(sub);
      const draw = () => {
        const isOpen = expanded.has(key);
        b.setAttribute('aria-expanded', isOpen);
        b.innerHTML =
          icon(isOpen ? ChevronDown : ChevronRight, 13) +
          icon(isOpen ? FolderOpen : Folder, 14) +
          label;
        sub.hidden = !isOpen;
        if (isOpen && !sub.childElementCount) loadFolder(sub, path, depth + 1, version, c);
      };
      b.onclick = () => {
        if (expanded.has(key)) expanded.delete(key);
        else expanded.add(key);
        draw();
      };
      draw();
    }
  } catch (e) {
    container.innerHTML = '<div class="tree-hint">' + esc(e) + '</div>';
  }
}
function projects() {
  return [...new Set(chats.map((c) => c.dir))];
}
function selector() {
  return `<button class="select" id="projects" aria-label="筛选项目">${icon(Folder, 15)}<span>${filter ? esc(base(filter)) : '全部项目'}</span>${icon(ChevronDown, 13)}</button>`;
}
function agentButton(id, agent, disabled = false) {
  return `<button class="select agent" id="${id}" aria-label="切换工具 · ${names[agent]}" ${disabled ? 'disabled' : ''}>${logo(agent)}${names[agent]}${icon(ChevronDown, 14)}</button>`;
}
const homeModels = {};
const modelLists = {
  codex: ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.2-astra'],
  claude: ['sonnet', 'opus', 'haiku'],
  agy: [
    'gemini-4-neon-high',
    'gemini-4-neon-medium',
    'gemini-4-carbon-medium',
    'gemini-4-hydrogen-high',
    'claude-opus-5-5-high',
    'claude-sonnet-5-5-medium',
  ],
};
function modelButton(id, model, disabled = false) {
  const label = esc(model || '默认模型');
  return `<button class="select model" id="${id}" aria-label="切换模型 · ${label}" title="${model ? label : '使用 CLI 默认设置'}" ${disabled ? 'disabled' : ''}><span>${label}</span>${icon(ChevronDown, 13)}</button>`;
}
function bindModel(trigger, agent, model = '', save) {
  const options = [...new Set(['', ...modelLists[agent], model, '*'])].map((value) => ({
    value,
    label: value === '*' ? '自定义模型 ID…' : value || '默认模型',
    mark: value === '*' ? icon(Pencil, 14) : '',
    check: icon(Check, 14),
    note: !value ? '跟随 CLI' : '',
  }));
  bindPicker(
    trigger,
    options,
    model,
    guard(async (value) => {
      if (value !== '*') return save(value);
      dialog(
        '自定义模型',
        `<p>填写 ${names[agent]} CLI 支持的模型 ID。</p><form id="custom-model"><input required maxlength="160" aria-label="模型 ID" value="${esc(model)}" placeholder="模型 ID"><button class="btn primary">应用</button></form>`,
      );
      const input = $('#custom-model input');
      input.select();
      $('#custom-model').onsubmit = (event) => {
        event.preventDefault();
        if (!/^(?!-)[A-Za-z0-9_.\/:@+\[\]-]+$/.test(input.value.trim())) {
          input.setCustomValidity('请输入有效的模型 ID，不能包含空格或以 - 开头');
          input.reportValidity();
          input.oninput = () => input.setCustomValidity('');
          return;
        }
        modal.close();
        guard(save)(input.value.trim());
      };
    }),
  );
}

async function refreshConfiguredModels() {
  const entries = await Promise.all(
    Object.keys(modelLists).map(async (provider) => {
      try {
        return [provider, await invoke('models', { provider })];
      } catch {
        return [provider, []];
      }
    }),
  );
  let changed = false;
  for (const [provider, values] of entries) {
    if (values.length && values.join('\0') !== modelLists[provider].join('\0')) {
      modelLists[provider] = values;
      changed = true;
    }
  }
  if (changed && !jobs.size) {
    if (route === 'home') home();
    else if (chat) conversation();
  }
}

function agentOptions() {
  return Object.entries(names).map(([value, label]) => ({
    value,
    label,
    mark: logo(value),
    check: icon(Check, 15),
    note: agents.includes(value) ? '' : '未检测到',
  }));
}
async function startIn(dir, agent, initial = '') {
  if (!dir) return;
  const c = await invoke('create', { dir, agent, model: homeModels[agent] || '' });
  folded.delete(dir);
  query = '';
  homeDir = dir;
  lastAgent = agent;
  drafts.set(c.id, initial);
  if (initial === idea) idea = '';
  await go(c.id);
  return c.id;
}
async function pickProject() {
  return open({ directory: true, multiple: false, title: '选择受信任的项目文件夹' });
}
function home() {
  const dir = homeDir || projects()[0] || '';
  view.innerHTML = `<section class="launch"><div class="wordmark"><img src="terndock.png" alt=""><h1>TernDock</h1><svg class="flight" viewBox="0 0 460 92" preserveAspectRatio="none">${flight}</svg></div>
 <div class="composer"><textarea id="idea" placeholder="描述任务，开始新对话…" aria-label="新任务">${esc(idea)}</textarea>
 <div class="row">${agentButton('home-agent', lastAgent)}${modelButton('home-model', homeModels[lastAgent])}
 <button id="open-folder" class="btn" title="${esc(dir || '选择项目文件夹')}">${icon(FolderOpen, 15)}<span>${dir ? esc(base(dir)) : '选择项目'}</span>${icon(ChevronDown, 13)}</button>
 <div class="grow"></div><button class="send" id="begin" title="开始对话">${icon(ArrowUp, 17)}</button></div></div>
 <h3>快速开始</h3>
 <button class="recent-link" data-action="open">${icon(FolderOpen)}打开项目文件夹<kbd>Ctrl O</kbd></button>
 <button class="recent-link" data-action="board">${icon(Columns3)}查看任务看板<kbd>Ctrl Shift B</kbd></button>
 ${
   chats.length
     ? '<h3>最近对话</h3>' +
       chats
         .slice(0, 4)
         .map(
           (c) =>
             `<button class="recent-link" data-action="chat" data-id="${c.id}">${logo(c.agent, 16)}<span>${esc(c.title)}</span><small>${esc(base(c.dir))} · ${age(c.updated)}</small></button>`,
         )
         .join('')
     : ''
 }
 </section>`;
  $('#idea').oninput = (e) => {
    idea = e.target.value;
  };
  bindModel($('#home-model'), lastAgent, homeModels[lastAgent], (value) => {
    homeModels[lastAgent] = value;
    home();
    $('#idea').focus();
  });
  bindPicker($('#home-agent'), agentOptions(), lastAgent, (value) => {
    lastAgent = value;
    home();
    $('#idea').focus();
  });
  $('#open-folder').onclick = guard(async () => {
    homeDir = (await pickProject()) || dir;
    home();
    $('#idea').focus();
  });
  $('#begin').onclick = guard(async () => {
    const start = $('#begin');
    start.disabled = true;
    try {
      const path = dir || (await pickProject());
      if (!path) return;
      const body = idea.trim();
      const created = await startIn(path, lastAgent, idea);
      if (body && chat?.id === created && agents.includes(chat.agent)) await send();
    } finally {
      start.disabled = false;
    }
  });
  $('#idea').onkeydown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      $('#begin').click();
    }
  };
}
function bindProjects() {
  const options = ['', ...projects()].map((value) => ({
    value,
    label: value || '全部项目',
    mark: icon(Folder, 15),
    check: icon(Check, 15),
  }));
  bindPicker($('#projects'), options, filter, (value) => {
    filter = value;
    board();
    $('#projects').focus();
  });
}
function board() {
  const panel = $('#board-panel');
  if (!panel) return;
  panel.hidden = false;
  panel.innerHTML = `<section class="board"><div class="row"><div><span class="eyebrow">工作区</span><h2>任务看板</h2></div><div class="grow"></div>${selector()}<button class="btn primary" data-action="new">${icon(Plus)}新对话</button>${button('board-close', X, '返回当前工作区')}</div><p class="board-help">拖动任务调整状态，点击卡片回到对话。当前对话会保留在后台，不会丢失草稿。</p><div class="columns">${Object.entries(
    stages,
  )
    .map(([s, n]) => {
      const rows = chats.filter((c) => c.status === s && (!filter || filter === c.dir));
      return `<section class="column" data-status="${s}"><h3 class="${s}">${icon(marks[s])}${n} <small>${rows.length}</small></h3>${rows.map((c) => `<button class="card" data-action="chat" data-id="${c.id}" draggable="${s !== 'running'}"><span class="row">${logo(c.agent)}${names[c.agent]}<small>${age(c.updated)}</small></span><strong>${esc(c.title)}</strong><span class="folder">${icon(Folder, 14)}${esc(base(c.dir))}</span></button>`).join('') || '<div class="vacant">暂无任务</div>'}</section>`;
    })
    .join('')}</div></section>`;
  bindProjects();
  for (const el of panel.querySelectorAll('[draggable=true]'))
    el.ondragstart = (e) => e.dataTransfer.setData('text/plain', el.dataset.id);
  for (const col of panel.querySelectorAll('.column:not([data-status=running])')) {
    col.ondragover = (e) => {
      e.preventDefault();
      col.classList.add('over');
    };
    col.ondragleave = () => col.classList.remove('over');
    col.ondrop = guard(async (e) => {
      e.preventDefault();
      col.classList.remove('over');
      const id = e.dataTransfer.getData('text/plain');
      if (chats.some((c) => c.id === id && c.status !== 'running'))
        await edit('status', col.dataset.status, id);
    });
  }
}
function openBoard() {
  if (route === 'board') {
    closeBoard();
    return;
  }
  boardReturn = chat?.id || route || 'home';
  route = 'board';
  view.hidden = true;
  board();
  chrome();
}
function closeBoard() {
  $('#board-panel').hidden = true;
  view.hidden = false;
  const next = boardReturn && boardReturn !== 'board' ? boardReturn : 'home';
  go(next);
}
function newChat(p = lastAgent, initial = '') {
  lastAgent = p;
  modal.innerHTML = `<div class="row"><h2>新对话</h2><div class="grow"></div>${button('cancel', X, '关闭')}</div><p>选择执行工具和受信任的项目文件夹。</p><div class="tools">${Object.entries(
    names,
  )
    .map(
      ([key, name]) =>
        `<button class="btn ${p === key ? 'primary' : ''}" data-tool="${key}">${logo(key)}${name}</button>`,
    )
    .join('')}</div>
 <button class="choose">${icon(FolderOpen, 18)}打开项目文件夹${icon(ChevronRight)}</button>
 ${projects().length ? '<small>最近项目</small>' : ''}${projects()
   .slice(0, 5)
   .map((d) => `<button class="path" data-dir="${esc(d)}">${icon(Folder)}${esc(d)}</button>`)
   .join('')}
 <p class="note">发送后，所选 CLI 可在此目录运行并加载项目配置。</p>`;
  if (!modal.open) modal.showModal();
  for (const b of modal.querySelectorAll('[data-tool]'))
    b.onclick = () => newChat(b.dataset.tool, initial);
  let creating = false;
  const choose = guard(async (dir) => {
    if (!dir) return;
    if (creating) return;
    creating = true;
    folded.delete(dir);
    homeDir = dir;
    const c = await invoke('create', { dir, agent: p, model: homeModels[p] || '' });
    modal.close();
    query = '';
    if (initial === idea) idea = '';
    if (filter) filter = dir;
    drafts.set(c.id, initial);
    await go(c.id);
  });
  $('.choose').onclick = guard(async () =>
    choose(await open({ directory: true, multiple: false, title: '选择受信任的项目文件夹' })),
  );
  for (const b of modal.querySelectorAll('[data-dir]')) b.onclick = () => choose(b.dataset.dir);
}
function message(m) {
  if (m.role === 'handoff')
    return `<details class="transfer"><summary>${icon(ArrowRightLeft, 14)}交接给 ${names[m.agent]} · ${m.text.length} 字符</summary><pre>${esc(m.text)}</pre></details>`;
  if (m.role === 'error')
    return `<div class="failure">${icon(TriangleAlert)}<span>${esc(m.text)}</span></div>`;
  return `<article class="${m.role}"><b>${m.role === 'user' ? '我' : logo(m.agent) + names[m.agent]}</b><div class="body">${m.role === 'user' ? esc(m.text) : md.render(m.text)}</div></article>`;
}
function conversation() {
  const c = chat,
    running = jobs.has(c.id) || c.status === 'running';
  const selectedModel = c.models?.[c.agent] || '默认模型';
  const transfer = contexts.get(c.id) ?? handoff(c);
  const failed = c.messages.at(-1)?.role === 'error';
  view.innerHTML = `<div class="conversation"><div class="contextbar row"><button data-action="rename" class="name" ${running ? 'disabled' : ''}><span>${esc(c.title)}</span>${icon(Pencil, 13)}</button><span class="folder" title="${esc(c.dir)}">${icon(Folder, 14)}${esc(base(c.dir))}</span><span class="model-chip" title="当前模型">${logo(c.agent, 14)}<span>${esc(selectedModel)}</span></span><div class="grow"></div>${badge(c.status)}
 ${!running ? `<button class="btn" data-action="done">${icon(c.status === 'done' ? RotateCcw : Check, 14)}${c.status === 'done' ? '重新打开' : '标记完成'}</button>${button('options', Ellipsis, '对话选项')}` : ''}</div>
 <div id="scroll"><section id="messages">${c.messages.length ? c.messages.map((m, i) => '<div id="msg-' + i + '">' + message(m) + '</div>').join('') : `<div class="intro"><img src="terndock.png"><h2>今天想在 ${esc(base(c.dir))} 做什么？</h2><p>直接输入任务，或选择一个起点</p><div class="row">${['了解项目结构', '检查本地改动', '运行项目测试'].map((s) => `<button class="btn" data-action="suggest">${s}</button>`).join('')}</div></div>`}
 ${running ? '<article id="live"><b></b><div class="body"></div></article>' : failed ? '<button class="link" data-action="retry">重新编辑上一条消息</button>' : ''}</section></div>
 <section id="bottom"><div class="composer">
 ${!running && transfer ? `<details class="transfer"><summary>${icon(ArrowRightLeft, 14)}发送时交接给 ${names[c.agent]} · <span id="count">${transfer.length}</span> 字符 · 查看或编辑</summary><textarea id="context" maxlength="12000">${esc(transfer)}</textarea><button class="link" data-action="clear">不携带交接内容</button></details>` : ''}
 <textarea id="prompt" placeholder="${running ? '可以先写下一条消息…' : '输入任务，Enter 发送，Shift + Enter 换行'}" rows="2">${esc(drafts.get(c.id) || '')}</textarea>
 <div class="row">${agentButton('agent', c.agent, running)}${modelButton('model', c.models?.[c.agent], running)}
 <small>${running ? '执行中' : !agents.includes(c.agent) ? '未检测到 CLI' : c.sessions[c.agent] ? '继续原会话' : '新会话'}</small><div class="grow"></div>
 ${running ? button('stop', Square, '停止执行', 'send stop') : button('send', ArrowUp, '发送', 'send')}</div></div></section></div>`;
  const input = $('#prompt');
  input.oninput = () => {
    drafts.set(c.id, input.value);
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 160) + 'px';
    if (!running) $('.send').disabled = !input.value.trim() || !agents.includes(c.agent);
  };
  input.oninput();
  input.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !running) {
      e.preventDefault();
      $('.send').click();
    }
  };
  if ($('#context'))
    $('#context').oninput = (e) => {
      contexts.set(c.id, e.target.value);
      $('#count').textContent = e.target.value.length;
    };
  bindModel($('#model'), c.agent, c.models?.[c.agent], (value) => edit('model', value, c.id));
  bindPicker(
    $('#agent'),
    agentOptions(),
    c.agent,
    guard(async (value) => {
      lastAgent = value;
      contexts.delete(c.id);
      await edit('agent', lastAgent, c.id);
    }),
  );
  for (const block of view.querySelectorAll('.body pre')) {
    const copy = document.createElement('button');
    copy.innerHTML = icon(Clipboard, 14);
    copy.title = '复制代码';
    copy.onclick = guard(async () => {
      await navigator.clipboard.writeText(block.querySelector('code').textContent);
      notify('已复制');
    });
    block.append(copy);
  }
  paintLive();
  $('#scroll').scrollTop = $('#scroll').scrollHeight;
  if (!running) input.focus();
}
function paintLive() {
  const live = $('#live'),
    job = jobs.get(route);
  if (!live || !job) return;
  const sc = $('#scroll'),
    follow = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 90;
  live.querySelector('b').innerHTML =
    logo(chat.agent) + names[chat.agent] + '<i class="pulse"></i>' + esc(job.activity);
  live.querySelector('.body').textContent = job.text;
  if (follow) sc.scrollTop = sc.scrollHeight;
}
async function go(next) {
  const gen = ++generation;
  const data = await invoke('overview');
  if (gen !== generation) return;
  chats = data.chats;
  agents = data.agents;
  agentStatus = data.agent_status || agentStatus;
  if (data.models) {
    for (const provider of Object.keys(modelLists)) {
      const configured = data.models[provider];
      if (Array.isArray(configured) && configured.length) modelLists[provider] = configured;
    }
  }
  if (filter && !projects().includes(filter)) filter = '';
  if (!agents.includes(lastAgent) && agents.length) lastAgent = agents[0];
  const current = chats.find((c) => c.id === next);
  const detail = current ? await invoke('history', { id: next }) : null;
  if (gen !== generation) return;
  if (next !== route || !detail) closePreview();
  chat = detail;
  route = current ? next : next === 'board' ? 'board' : 'home';
  if (current && !tabs.includes(next)) tabs.push(next);
  if (current) {
    folded.delete(current.dir);
    homeDir = current.dir;
    lastAgent = current.agent;
  }
  chrome();
  view.className = chat ? 'chat' : '';
  view.hidden = route === 'board';
  $('#board-panel').hidden = route !== 'board';
  if (chat && route !== 'board') conversation();
  else if (route === 'board') board();
  else home();
}
async function edit(field, value, id = route) {
  await invoke('change', { id, field, value });
  modal.close();
  if (field === 'delete') {
    if (chat?.id === id) homeDir = '';
    tabs = tabs.filter((t) => t !== id);
    drafts.delete(id);
    contexts.delete(id);
  }
  await go(route);
}
async function send() {
  const c = chat,
    id = c.id,
    text = $('#prompt').value.trim(),
    context = contexts.get(id) ?? handoff(c);
  if (!text || jobs.has(id)) return;
  jobs.set(id, { activity: '正在启动', text: '' });
  drafts.delete(id);
  contexts.delete(id);
  const events = new Channel();
  events.onmessage = (event) => {
    if (jobs.has(id)) {
      jobs.set(id, event);
      if (route === id) paintLive();
    }
  };
  c.messages.push({ role: 'user', text, agent: c.agent });
  c.status = 'running';
  Object.assign(
    chats.find((t) => t.id === id),
    { status: 'running' },
  );
  chrome();
  conversation();
  try {
    await invoke('send', { id, text, context, events });
  } catch (e) {
    drafts.set(id, text);
    notify(String(e));
  } finally {
    jobs.delete(id);
    if (route === id || !chat) await go(route);
    else {
      const data = await invoke('overview');
      chats = data.chats;
      chrome();
    }
  }
}
function dialog(title, content) {
  modal.innerHTML = `<div class="row"><h2>${title}</h2><div class="grow"></div>${button('cancel', X, '关闭')}</div>${content}`;
  if (!modal.open) modal.showModal();
}
async function settingsDialog() {
  const data = await invoke('settings_get');
  const cfg = data.settings || {};
  const providers = cfg.providers || {};
  const statusById = new Map((agentStatus || []).map((item) => [item.id, item]));
  const rows = Object.entries(names)
    .map(([id, name]) => {
      const value = providers[id] || {};
      const found = statusById.get(id);
      const statusText = found?.found ? '已找到' : '未找到';
      const path = found?.path || 'PATH 中未找到可执行文件';
      return `<section class="settings-provider ${found?.found ? 'is-found' : 'is-missing'}"><div class="row provider-heading"><div>${logo(id)}<span><b>${name}</b><small class="provider-status"><i></i>${statusText}</small></span></div><label class="switch"><input type="checkbox" data-provider-enabled="${id}" ${value.enabled !== false ? 'checked' : ''}><span></span>启用</label></div><div class="provider-path" title="${esc(path)}">${icon(found?.found ? Check : TriangleAlert, 13)}${esc(path)}</div><label>可执行文件或目录<input data-provider-executable="${id}" value="${esc(value.executable || '')}" placeholder="留空自动查找，也可填 .exe / .cmd / 目录"></label><label>默认模型<input data-provider-model="${id}" value="${esc(value.default_model || '')}" placeholder="留空使用 CLI 默认模型"></label></section>`;
    })
    .join('');
  const plugins =
    (data.plugins || [])
      .map(
        (plugin) =>
          `<label class="plugin-row"><input type="checkbox" data-plugin="${esc(plugin.id)}" ${plugin.enabled ? 'checked' : ''}><span>${icon(Puzzle, 15)}<b>${esc(plugin.name)}</b><small>${esc(plugin.version)} · ${esc(plugin.description || '无描述')}</small></span></label>`,
      )
      .join('') ||
    '<div class="tree-hint">插件目录为空。可将包含 plugin.json 的插件文件夹放入应用数据目录的 plugins 文件夹。</div>';
  dialog(
    '设置',
    `<form id="settings-form"><div class="settings-hero"><div class="settings-title">${icon(Settings, 20)}<span><h2>工作区设置</h2><p>管理原生 Agent、插件和更新。修改后点击保存立即生效。</p></span></div><div class="settings-summary"><span><b>${agents.length}</b> / 3 Agent 可用</span><span><b>${(data.plugins || []).length}</b> 个插件</span></div></div><h3>Agent 配置</h3><p class="settings-help">检测只验证可执行文件是否存在，不会启动 CLI，也不会读取账号或额度。</p>${rows}<h3>插件</h3><div id="settings-plugins">${plugins}</div><h3>更新</h3><label class="check-row"><input id="auto-update" type="checkbox" ${cfg.auto_update !== false ? 'checked' : ''}>启动时检查更新</label><label>更新仓库<input id="update-repo" value="${esc(cfg.update_repo || 'Xiao-Yang6666/TernDock')}" placeholder="组织/仓库"></label><label>更新通道<select id="update-channel"><option value="stable" ${cfg.update_channel !== 'beta' ? 'selected' : ''}>稳定版</option><option value="beta" ${cfg.update_channel === 'beta' ? 'selected' : ''}>测试版</option></select></label><div class="settings-actions"><span id="update-result" class="tree-hint"></span><button type="button" class="btn" data-action="update-check">${icon(Download, 14)}检查更新</button><div class="grow"></div><button type="button" class="btn" data-action="cancel">取消</button><button class="btn primary">保存设置</button></div></form>`,
  );
  $('#settings-form').onsubmit = guard(async (event) => {
    event.preventDefault();
    await invoke('settings_save', {
      autoUpdate: $('#auto-update').checked,
      updateChannel: $('#update-channel').value,
      updateRepo: $('#update-repo').value,
    });
    for (const id of Object.keys(names)) {
      await invoke('settings_save', {
        provider: id,
        providerEnabled: $(`[data-provider-enabled="${id}"]`).checked,
        providerExecutable: $(`[data-provider-executable="${id}"]`).value,
        providerModel: $(`[data-provider-model="${id}"]`).value,
      });
    }
    for (const input of document.querySelectorAll('[data-plugin]'))
      await invoke('plugin_toggle', { id: input.dataset.plugin, enabled: input.checked });
    modal.close();
    await go(route);
  });
}
async function checkLatestUpdate() {
  const result = $('#update-result');
  if (!result) return;
  result.textContent = '检查中…';
  try {
    const repo = $('#update-repo').value.trim();
    const encodedRepo = repo
      .split('/')
      .map((part) => encodeURIComponent(part))
      .join('/');
    const response = await fetch(
      `https://api.github.com/repos/${encodedRepo}/releases/latest`,
      { headers: { Accept: 'application/vnd.github+json' } },
    );
    if (!response.ok) throw Error('GitHub 暂时不可用');
    const release = await response.json();
    if (!release.tag_name) throw Error('没有找到发布版本');
    const current = String(version).replace(/^v/, '');
    result.innerHTML =
      release.tag_name.replace(/^v/, '') === current
        ? '已是最新版本'
        : `<a href="${esc(release.html_url)}" target="_blank">发现 ${esc(release.tag_name)}，打开发布页${icon(ExternalLink, 12)}</a>`;
  } catch (error) {
    result.textContent = String(error.message || error);
  }
}
document.addEventListener(
  'click',
  guard(async (e) => {
    const b = e.target.closest('[data-action]');
    if (!b) return;
    const { action, id, agent } = b.dataset;
    switch (action) {
      case 'home':
        query = '';
        await go(action);
        break;
      case 'board':
        openBoard();
        break;
      case 'board-close':
        closeBoard();
        break;
      case 'refresh':
        await invoke('refresh_agents');
        await go(route);
        await refreshConfiguredModels();
        notify('已更新工具状态');
        break;
      case 'chat':
        if (preview && route === id) {
          closePreview();
          break;
        }
        await go(id);
        break;
      case 'close':
        tabs = tabs.filter((t) => t !== id);
        if (route === id) await go(tabs.at(-1) || 'home');
        else chrome();
        break;
      case 'cancel':
        modal.close();
        break;
      case 'new':
      case 'quick':
        newChat(agent || lastAgent, route === 'home' ? idea : '');
        break;

      case 'search':
        toggle('left', true);
        $('#search input').select();
        break;
      case 'left':
      case 'right':
        toggle(action);
        break;
      case 'folder':
        if (folded.has(b.dataset.root)) folded.delete(b.dataset.root);
        else folded.add(b.dataset.root);
        query = '';
        $('#search input').value = '';
        tree();
        break;
      case 'collapse':
        if (projects().every((p) => folded.has(p))) folded.clear();
        else projects().forEach((p) => folded.add(p));
        query = '';
        $('#search input').value = '';
        tree();
        break;
      case 'open':
        await startIn(await pickProject(), lastAgent, route === 'home' ? idea : '');
        break;
      case 'in-project':
        await startIn(b.dataset.root, lastAgent);
        break;
      case 'reload-files':
        inspector();
        break;
      case 'preview-close':
        closePreview();
        break;
      case 'preview-refresh':
        if (preview) await previewFile(chat, preview.path, preview.mode);
        break;
      case 'reference':
        reference(b.dataset.path ?? preview.path);
        break;
      case 'suggest':
      case 'retry':
        $('#prompt').value =
          action === 'retry'
            ? chat.messages.findLast((m) => m.role === 'user')?.text || ''
            : b.textContent;
        $('#prompt').oninput();
        $('#prompt').focus();
        break;
      case 'send':
        await send();
        break;
      case 'stop':
        b.disabled = true;
        await invoke('stop', { id: route });
        break;
      case 'clear':
        contexts.set(route, '');
        conversation();
        notify('下一条消息不附带交接记录');
        break;
      case 'done':
        await edit('status', chat.status === 'done' ? 'waiting' : 'done');
        break;
      case 'rename':
        dialog(
          '重命名对话',
          `<form id="rename"><input maxlength="80" required value="${esc(chat.title)}"><button class="btn primary">保存</button></form>`,
        );
        $('#rename input').select();
        $('#rename').onsubmit = (e) => {
          e.preventDefault();
          guard(edit)('title', $('#rename input').value);
        };
        break;
      case 'agents':
        dialog(
          '本机工具',
          Object.entries(names)
            .map(
              ([p, n]) =>
                `<div class="path">${logo(p)}${n}<div class="grow"></div>${agents.includes(p) ? '已检测到' : '未找到 ' + p}</div>`,
            )
            .join('') +
            '<p>检测只检查可执行文件。首次使用请先在终端登录，修改 PATH 后重启 TernDock。</p>',
        );
        break;
      case 'settings':
        await settingsDialog();
        break;
      case 'update-check':
        await checkLatestUpdate();
        break;
      case 'options':
        dialog(
          '对话选项',
          `<p>${esc(chat.dir)}</p><button class="path" data-action="reset">${icon(History)}重新建立 ${names[chat.agent]} 会话</button><p>保留对话记录，下次发送可编辑交接内容。</p><button class="path danger" data-action="remove">${icon(Trash2)}删除本地对话</button>`,
        );
        break;
      case 'reset':
        contexts.delete(route);
        await edit('reset', '');
        break;
      case 'remove':
        dialog(
          '删除本地对话？',
          '<p>此操作无法撤销。原生 CLI 历史与项目文件会保留。</p><button class="btn danger" data-action="delete">确认删除</button>',
        );
        break;
      case 'delete':
        await edit('delete', '');
        break;
    }
  }),
);
document.addEventListener('submit', (event) => {
  const form = event.target.closest('.question-form');
  if (!form) return;
  event.preventDefault();
  guard(async () => {
    const input = form.querySelector('input');
    await invoke('answer_question', { id: form.dataset.question, answer: input.value });
    await loadQuestions(chat?.id || null, fileVersion);
    notify('已回答问题');
  })();
});
document.addEventListener(
  'keydown',
  guard(async (e) => {
    if (!modal.open && preview && e.key === 'Escape') closePreview();
    if (modal.open || !(e.ctrlKey || e.metaKey)) return;
    if (e.key.toLowerCase() === 'k') {
      e.preventDefault();
      toggle('left', true);
      $('#search input').select();
    }
    if (e.key.toLowerCase() === 'b') {
      e.preventDefault();
      if (e.shiftKey) openBoard();
      else toggle(e.altKey ? 'right' : 'left');
    }
    if (e.key.toLowerCase() === 'o') {
      e.preventDefault();
      await startIn(await pickProject(), lastAgent, route === 'home' ? idea : '');
    }
    if (e.key.toLowerCase() === 'n') {
      e.preventDefault();
      newChat();
    }
  }),
);
guard(async () => {
  await go('home');
  // Model discovery is local and deferred so opening the workspace is instant.
  refreshConfiguredModels();
})();
