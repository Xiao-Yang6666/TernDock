import { commandPalette } from './commands.js';
import { installExitGuard, localSession } from './session.js';
import {
  diagnose,
  usageLabel,
  showUsage,
  newerVersion,
  taskBudget,
  reportedInput,
} from './diagnostics.js';
import './session.css';
import { setAppearance, appearancePage, bindAppearance } from './theme.js';
import { installRails } from './rails.js';
import { makeTerminal } from './terminal.js';
import { codeTools } from './code-tools.js';
import './style.css';
import './workspace.css';
import './controls.css';
import './archive.css';
import './editor.css';
import { renderDiff } from './diff.js';
import { installHistory } from './git-history.js';
import { esc, names } from './format.js';
import { openArchive, openHistory } from './archive.js';
import { invoke, Channel } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import {
  House,
  SquareTerminal,
  Archive,
  Columns3,
  Columns2,
  PanelRightClose,
  Copy,
  FilePlus2,
  Plus,
  Search,
  FolderOpen,
  FolderPlus,
  ListTree,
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
  Palette,
  ExternalLink,
  Download,
} from 'lucide';
import MarkdownIt from 'markdown-it';
import { archiveMaterial, handoff } from './context.js';
import { bindPicker } from './picker.js';
import { version } from '../package.json';
import './ide.css';
const md = new MarkdownIt({ html: false, breaks: true, linkify: false });
md.disable(['image', 'link', 'autolink']);
const $ = (s) => document.querySelector(s);
const stages = { todo: '待开始', running: '执行中', waiting: '待跟进', done: '已完成' };
const marks = { todo: CircleDashed, running: LoaderCircle, waiting: Clock3, done: CheckCheck };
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
const answerDrafts = new Map(),
  positions = new Map();
const drafts = localSession(notify),
  contexts = new Map(),
  jobs = new Map();
let view = $('#view'),
  peer = $('#peer');
const modal = $('#modal'),
  editors = $('#editors'),
  panes = $('#panes');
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
  idea = drafts.get('home') || '',
  homeDir = '',
  leftHidden = localStorage.getItem('left-off') === 'true',
  rightHidden = localStorage.getItem('right-off') === 'true';
let leftWidth = Number(localStorage.getItem('left-width')) || 238,
  rightWidth = Number(localStorage.getItem('right-width')) || 248;
let lastSide = 'left';
const panel = $('#board-panel');
function insertDraft(text) {
  const input = $('#prompt') || $('#idea');
  if (!input) return;
  input.setRangeText(text, input.selectionStart, input.selectionEnd, 'end');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.focus();
}
const terminal = makeTerminal({
  getChat: () => chat,
  invoke,
  Channel,
  icon,
  notify,
  insert: insertDraft,
  closeOthers: () => {
    closeBoard();
    historyPlugin.close();
  },
});
const historyPlugin = installHistory({
  invoke,
  icon,
  getChat: () => chat,
  closeBoard: () => {
    closeBoard();
    terminal.hide();
  },
  compare,
  notify,
  referenceCommit: (sha, title) => insertDraft('Git 提交 ' + sha + ' · ' + title + '\n'),
});
const ide = codeTools({
  invoke,
  goChat: go,
  getChat: () => chat,
  open: (c, path, location) => previewFile(c, path, 'file', location),
  showLeft: () => rails.choose('left', 'find', true),
  refresh: inspector,
  notify,
  dialog,
  icon,
  insert: insertDraft,
});
installExitGuard({ ide, terminal, jobs, tasks: () => chats, invoke, notify, storage: drafts });
const rails = installRails({
  icon,
  getChat: () => chat,
  insert: insertDraft,
  toggle,
  showSearch: ide.search,
  showQuestions: loadQuestions,
  showInspector: loadInspectorTool,
});
async function loadPlugins() {
  const { plugins, settings, warning } = await invoke('settings_get');
  if (warning) notify(warning);
  setAppearance(settings.appearance);
  historyPlugin.configure(settings.git_history !== false);
  rails.configure(plugins);
}
const health = new Map();
const agentState = (id) => agentStatus.find((a) => a.id === id);
const agentNote = (id) =>
  agentState(id)?.enabled === false
    ? '已停用'
    : agents.includes(id)
      ? health.get(id)?.label || '已定位'
      : '未找到';
const defaultModel = (id) => homeModels[id] ?? agentState(id)?.default_model ?? '';
function layout() {
  const width = work.clientWidth;
  const both = !peer.hidden || !pane.hidden;
  const compact = width < (both ? 1090 : 950);
  const tiny = !pane.hidden && width < 845;
  const hideRight = tiny || rightHidden || (compact && !leftHidden && lastSide === 'left');
  const hideLeft = tiny || leftHidden || (compact && !rightHidden && lastSide === 'right');
  work.classList.toggle('left-off', hideLeft);
  work.classList.toggle('right-off', hideRight);
  const available =
    width - (both ? (!pane.hidden ? Math.min(668, width - 192) : Math.min(688, width - 190)) : 432);
  const left = hideLeft ? 0 : Math.max(0, Math.min(leftWidth, available - (hideRight ? 0 : 208)));
  const right = Math.max(0, Math.min(rightWidth, available - left));
  work.style.setProperty('--left', left + 'px');
  work.style.setProperty('--right', right + 'px');
  for (const [side, size] of [
    ['left', left],
    ['right', right],
  ]) {
    const grip = $('#' + side + '-grip');
    grip.setAttribute('aria-valuenow', Math.round(size));
    grip.setAttribute('aria-valuetext', Math.round(size) + ' 像素');
  }
  rails.sync();
}
function toggle(side, open = false) {
  if (!pane.hidden && work.clientWidth < 845) closePreview(false);
  lastSide = side;
  if (side === 'left') leftHidden = !open && !work.classList.contains('left-off');
  else rightHidden = !open && !work.classList.contains('right-off');
  localStorage.setItem(side + '-off', side === 'left' ? leftHidden : rightHidden);
  layout();
}
for (const side of ['left', 'right']) {
  const grip = $('#' + side + '-grip');
  const left = side === 'left';
  const direction = left ? 1 : -1;
  const width = () => $('#' + side).getBoundingClientRect().width;
  const resize = (n) => {
    if (left) leftWidth = Math.max(186, Math.min(n, 420));
    else rightWidth = Math.max(208, Math.min(n, 430));
    layout();
  };
  const save = () => localStorage.setItem(side + '-width', left ? leftWidth : rightWidth);
  grip.setAttribute('aria-valuemin', 0);
  grip.setAttribute('aria-valuemax', left ? 420 : 430);
  grip.ondblclick = () => {
    resize(left ? 238 : 248);
    save();
  };
  grip.onkeydown = (e) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    resize(width() + direction * (e.key === 'ArrowRight' ? 12 : -12));
    save();
  };
  grip.onpointerdown = (e) => {
    if (e.button !== 0) return;
    // Prevent Chromium from starting a drag on the adjacent conversation as the grip moves.
    e.preventDefault();
    const start = width(),
      origin = e.clientX;
    grip.setPointerCapture(e.pointerId);
    grip.classList.add('dragging');
    grip.onpointermove = (event) => resize(start + direction * (event.clientX - origin));
    grip.onlostpointercapture = () => {
      grip.onpointermove = null;
      grip.classList.remove('dragging');
      save();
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
  $('#projects-heading').innerHTML =
    `项目与对话 <small>${groups.size}</small><div class="grow"></div>${button('collapse', ListTree, '折叠或展开全部项目')}${button('open', FolderPlus, '打开项目文件夹 · Ctrl O')}`;
  $('#tree').innerHTML =
    [...groups]
      .map(([dir, items]) => {
        const show = query || !folded.has(dir);
        return `<div class="tree-entry"><button data-action="folder" data-root="${esc(dir)}" aria-expanded="${!!show}" title="${esc(dir)}">${icon(show ? ChevronDown : ChevronRight, 14)}${icon(show ? FolderOpen : Folder, 16)}<span class="tree-title">${esc(base(dir))}</span></button><button class="ico" data-action="in-project" data-root="${esc(dir)}" title="在此项目新建对话">${icon(Plus, 15)}</button></div>
 ${show ? '<div class="leaves">' + items.map((c) => `<button draggable="true" class="leaf ${c.id === route ? 'active' : ''}" data-action="chat" data-id="${c.id}" title="${esc(c.title)} · ${names[c.agent]} · ${stages[c.status]}">${logo(c.agent, 15)}<span>${esc(c.title)}</span><i class="${c.status}"></i></button>`).join('') + '</div>' : ''}`;
      })
      .join('') ||
    `<div class="tree-hint">${query ? '没有找到匹配的对话' : '打开项目后，对话会按文件夹分组。'}</div>`;
  $('#tree').scrollTop = scroll;
}
function chrome() {
  drafts.set('layout', {
    route,
    tabs,
    peer: peer.task?.id,
    side: peer.classList.contains('first-pane') ? 'left' : 'right',
  });
  const active = chats.filter((c) => c.status === 'running').length;
  $('#top').innerHTML =
    `<img src="terndock.png" alt=""><strong>TernDock</strong>${chat ? '<button class="center" data-action="quick-file">' + icon(Search, 14) + '<span>' + esc(base(chat.dir)) + ' · 快速打开文件</span><kbd>Ctrl P</kbd></button>' : ''}<div class="grow"></div>${button('commands', SquareTerminal, '命令面板 · Ctrl Shift P')}<button id="dirty-files" data-action="dirty-files" hidden></button>`;
  terminal.sync();
  ide.sync();
  rails.render(chats, historyPlugin.enabled);
  if (!$('#search input')) {
    $('#search').innerHTML =
      icon(Search, 14) +
      '<input placeholder="筛选项目和对话" aria-label="筛选项目和对话"><kbd>Ctrl K</kbd>';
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
    `<button class="tab ${route === 'home' ? 'on' : ''}" data-action="home">${icon(House, 15)}工作台</button><div id="tabs">${tabs
      .map((id) => chats.find((c) => c.id === id))
      .filter(Boolean)
      .map(
        (c) =>
          `<div draggable="true" data-tab-id="${c.id}" class="tab ${route === c.id ? 'on' : ''}"><button data-action="chat" data-id="${c.id}">${logo(c.agent, 15)}<span>${esc(c.title)}</span>${c.status === 'running' ? '<i class="pulse"></i>' : ''}</button><button data-action="close" data-id="${c.id}" title="关闭标签页">${icon(X, 13)}</button></div>`,
      )
      .join(
        '',
      )}</div>${button('new', Plus, '新对话 · Ctrl N')}<div class="grow"></div>${chat ? button('split', peer.hidden ? Columns2 : PanelRightClose, peer.hidden ? '左右拆分对话 · Ctrl + \\' : '合并对话窗格') : ''}`;
  $('#tabs .on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  historyPlugin.sync(chat);
  $('#status').innerHTML =
    `<b>TernDock ${version}</b><span>${projects().length} 个项目 · ${chats.length} 个对话 · ${active} 个执行中</span><div class="grow"></div><small>${agents.length} / 3 个工具已定位</small>${button('refresh', RefreshCw, '重新检测工具')}`;
  layout();
  inspector();
  board();
}
function section(key, title, content) {
  return `<details data-group="${key}" ${closedSections.has(key) ? '' : 'open'}><summary>${icon(ChevronRight, 14)}${title}</summary>${content}</details>`;
}
function inspector() {
  const panel = $('#inspector'),
    c = chat,
    version = ++fileVersion,
    scroll = panel.scrollTop;
  const links = chats.filter((t) => ['running', 'waiting'].includes(t.status)).slice(0, 10);
  let html = '';
  if (c) {
    html = `<div id="files-tool"><div class="side-title">项目文件<div class="grow"></div>${button('new-file', FilePlus2, '新建文件')}${button('reload-files', RefreshCw, '刷新文件')}</div>
     <div class="file-root" title="${esc(c.dir)}">${icon(FolderOpen, 15)}<span class="file-label">${esc(base(c.dir))}</span></div><div id="files"></div></div>
     <div id="changes-tool"><div class="side-title">Git 更改<div class="grow"></div>${button('reload-files', RefreshCw, '刷新 Git 更改')}</div><div id="git"></div></div>`;
  } else {
    html = '<div class="side-title">工作区概览</div>';
    if (chats.length)
      html += section(
        'counts',
        '任务进度',
        '<div class="info">' +
          Object.entries(stages)
            .map(
              ([s, n]) =>
                `<div class="row">${badge(s)}<strong>${chats.filter((t) => t.status === s).length}</strong></div>`,
            )
            .join('') +
          '</div>',
      );
    if (chats.length)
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
              `<button class="row" data-action="quick" data-agent="${p}">${logo(p, 16)}<b>${n}</b><small>${agentNote(p)}</small></button>`,
          )
          .join('') +
        '</div>',
    );
  }
  panel.innerHTML = html;

  loadInspectorTool();
  for (const d of panel.querySelectorAll('details'))
    d.ontoggle = () => {
      if (version !== fileVersion) return;
      if (d.open) closedSections.delete(d.dataset.group);
      else closedSections.add(d.dataset.group);
    };
  panel.scrollTop = scroll;
}
function loadInspectorTool() {
  if (!chat) return;
  if (rails.selected.right === 'changes') loadGit(chat, fileVersion);
  const files = $('#files');
  if (rails.selected.right === 'files' && files && !files.childElementCount) {
    loadFolder(files, '', 0, fileVersion, chat);
  }
}
let questionVersion = 0;
async function loadQuestions() {
  const target = $('#inbox-list');
  const version = ++questionVersion;
  try {
    const rows = await invoke('questions', { chatId: null });
    if (version !== questionVersion) return;
    if (target.dataset.snapshot === JSON.stringify(rows)) return;
    const focus = target.contains(document.activeElement)
      ? document.activeElement.closest('form')?.dataset.question
      : null;
    target.dataset.snapshot = JSON.stringify(rows);
    target.innerHTML = rows.length
      ? rows
          .map(
            (q) =>
              `<article class="question-card ${esc(q.status)}"><button class="link" data-action="chat" data-id="${esc(q.chat_id)}">${esc(base(q.dir))} · ${esc(q.title)}</button><div class="question-head"><span class="question-state">${q.status === 'answered' ? '已回答' : '待回答'}</span><small>${age(q.updated)}</small></div><p>${esc(q.question)}</p>${q.status === 'answered' ? `<div class="question-answer">${esc(q.answer)}</div>` : `<form class="question-form" data-question="${esc(q.id)}"><input required maxlength="4000" value="${esc(answerDrafts.get(q.id) || '')}" placeholder="输入回答…"><button class="btn primary">回答</button></form>`}</article>`,
          )
          .join('')
      : '<div class="tree-hint">暂无待确认问题</div>';
    for (const form of target.querySelectorAll('.question-form')) {
      const input = form.querySelector('input');
      input.oninput = () => answerDrafts.set(form.dataset.question, input.value);
      if (form.dataset.question === focus) input.focus();
    }
  } catch {
    if (version !== questionVersion) return;
    delete target.dataset.snapshot;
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
        const mode = xy === '??' ? 'new' : cached ? 'cached' : 'diff';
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
  rs: 'rust',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  ts: 'typescript',
  jsx: 'javascript',
  tsx: 'typescript',
  json: 'json',
  jsonc: 'json',
  py: 'python',
  rb: 'ruby',
  go: 'go',
  java: 'java',
  kt: 'kotlin',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  swift: 'swift',
  css: 'css',
  scss: 'css',
  html: 'html',
  xml: 'html',
  vue: 'vue',
  svelte: 'svelte',
  sh: 'shell',
  bash: 'shell',
  ps1: 'powershell',
  yaml: 'yaml',
  yml: 'yaml',
  toml: 'toml',
  sql: 'sql',
  md: 'markdown',
  markdown: 'markdown',
};
const keywordSets = {
  rust: 'as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while',
  javascript:
    'as async await break case catch class const continue debugger default delete do else export extends false finally for from function if import in instanceof let new null of return static super switch this throw true try typeof undefined var void while with yield',
  typescript:
    'as async await break case catch class const continue debugger default delete do else export extends false finally for from function if import in instanceof interface let namespace never new null of private protected public readonly return static super switch this throw true try type typeof undefined var void while with yield',
  python:
    'and as assert async await break case class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return True try while with yield',
  go: 'break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var true false nil',
  java: 'abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while true false null',
  kotlin:
    'as break class continue do else false for fun if in interface is null object package return super this throw true try typealias typeof val var when while by catch constructor delegate dynamic field file finally get import init param property receiver set setparam where actual abstract annotation companion const crossinline data enum expect external final infix inline inner internal lateinit noinline open operator out override private protected public reified sealed suspend tailrec vararg',
  c: 'auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while true false NULL',
  cpp: 'alignas alignof auto bool break case catch char class const constexpr continue default delete do double else enum explicit export extern false float for friend if inline int long namespace new nullptr operator private protected public register return short signed sizeof static struct switch template this throw true try typedef typename union unsigned using virtual void volatile while',
  csharp:
    'abstract as base bool break byte case catch char class const continue decimal default delegate do double else enum event explicit extern false finally fixed float for foreach goto if implicit in int interface internal is lock long namespace new null object operator out override params private protected public readonly ref return sbyte sealed short sizeof stackalloc static string struct switch this throw true try typeof uint ulong unchecked unsafe ushort using virtual void volatile while',
  swift:
    'associatedtype break case class continue convenience default defer deinit didSet do else enum extension false fallthrough final for func get guard if import in init inout internal is let nil open operator private protocol public repeat required rethrows return self Self set static struct subscript super switch throw throws true try typealias var where while weak willSet',
  shell:
    'case do done elif else esac fi for function if in select then time until while do done export local readonly set unset true false',
  sql: 'select from where insert into update delete create alter drop table index join inner left right on as and or not null values group by order having limit offset distinct union all count sum avg min max',
};
function previewLanguage(path) {
  const match = path.toLowerCase().match(/\.([a-z0-9]+)$/);
  return match ? languageByExtension[match[1]] || 'text' : 'text';
}
function highlightLine(line, language) {
  const keywords = new Set((keywordSets[language] || '').split(/\s+/));
  const pattern =
    /(\/\/.*$|\/\*.*?\*\/|#.*$|<!--.*?-->|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][\w$]*\b)/g;
  let result = '',
    cursor = 0,
    match;
  while ((match = pattern.exec(line))) {
    result += esc(line.slice(cursor, match.index));
    const token = match[0];
    let kind = 'plain';
    if (/^(\/\/|\/\*|#|<!--)/.test(token)) kind = 'comment';
    else if (/^["'`]/.test(token)) kind = 'string';
    else if (/^\d/.test(token)) kind = 'number';
    else if (keywords.has(token)) kind = 'keyword';
    else if (language === 'json' && /^\s*:/.test(line.slice(match.index + token.length)))
      kind = 'property';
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
function closePreview(focus = true) {
  if (!preview) return;
  ide.unmount();
  preview = null;
  highlightPreview();
  pane.hidden = true;
  layout();
  pane.replaceChildren();
  view.inert = false;
  if (focus) $('#prompt')?.focus({ preventScroll: true });
}
function reference(path) {
  closePreview();
  const input = $('#prompt');
  input.setRangeText('`' + path + '` ', input.selectionStart, input.selectionEnd, 'end');
  input.oninput();
  input.focus();
}
async function compare(path, labels, fetchPatch) {
  dialog(
    icon(GitBranch, 16) + '<span title="' + esc(path) + '">' + esc(path) + '</span>',
    '<section class="compare-body" tabindex="0"><div class="tree-hint">正在读取差异…</div></section>',
  );
  const body = modal.querySelector('.compare-body');
  body.focus();
  try {
    const { content, binary, truncated, compact } = await fetchPatch();
    if (!body.isConnected || !modal.open) return;
    if (binary || !content || /^Binary files .* differ$/m.test(content)) {
      body.innerHTML =
        '<div class="tree-hint">' +
        (binary || content
          ? '二进制或非 UTF-8 文件，无法进行文本对比'
          : '没有可显示的差异，请刷新 Git 状态') +
        '</div>';
      return;
    }
    const lines = content.split(/\r?\n/, 10001);
    body.innerHTML =
      (truncated || lines.length > 10000
        ? '<div class="tree-hint">差异较大，仅显示前 768 KiB 或 10,000 行。</div>'
        : compact
          ? '<div class="tree-hint">大文件已折叠未修改的区域。</div>'
          : '') + '<div class="patch-view"></div>';
    const language = previewLanguage(path);
    renderDiff(body.querySelector('.patch-view'), lines.slice(0, 10000).join('\n'), labels, {
      navigate: true,
      highlight: (line) => highlightLine(line, language),
    });
  } catch (e) {
    body.innerHTML = '<div class="tree-hint">' + esc(e) + '</div>';
  }
}
async function previewFile(c, path, mode = 'file', location = {}) {
  if (!chat || chat.dir !== c.dir) return;
  if (mode === 'new')
    return compare(path, ['未跟踪 · 空文件', '工作区'], async () => {
      const result = await invoke('read_file', { id: c.id, relative: path });
      if (result.image || result.binary) return { binary: true };
      if (!result.content) return { content: '新增空文件' };
      const added = result.content.replace(/\r?\n$/, '').split(/\r?\n/);
      return {
        content: '@@ -0,0 +1,' + added.length + ' @@\n+' + added.join('\n+'),
        truncated: result.truncated,
      };
    });
  if (mode !== 'file')
    return compare(path, mode === 'cached' ? ['HEAD', '暂存区'] : ['暂存区', '工作区'], () =>
      invoke('git_file', { id: c.id, relative: path, action: mode }),
    );
  ide.unmount();
  const request = (preview = { path, mode });
  highlightPreview();
  pane.hidden = false;
  lastSide = location.edit && rails.selected.left === 'find' ? 'left' : 'right';
  layout();
  view.inert = false;
  const label = '只读预览';
  pane.innerHTML = `<div class="preview-bar row">${icon(FileCode2, 15)}<strong class="file-label" title="${esc(path)}">${esc(path)}</strong><div class="grow"></div><small>${label}</small>${historyPlugin.enabled ? button('file-history', History, '查看文件历史') : ''}${button('reference', AtSign, '引用路径到对话')}${button('preview-refresh', RefreshCw, '重新读取')}${button('preview-close', X, '返回对话 · Esc')}</div><div id="reader" tabindex="0"><div class="tree-hint">读取中…</div></div>`;
  const reader = $('#reader');
  reader.focus();
  try {
    const result = await invoke('read_file', { id: c.id, relative: path });
    if (preview !== request) return;
    if (ide.attach(c, path, result, location)) return;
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
        (binary ? '二进制文件或非 UTF-8 编码，无法预览' : '空文件') +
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
            return `<span data-line="${index + 1}">${highlightLine(line, language)}</span>`;
          })
          .join('\n') +
        '</pre>';
    }
    if (/\.(md|markdown)$/i.test(path) && !clipped) {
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
      b.dataset.path = path;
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
try {
  const saved = JSON.parse(localStorage.getItem('agy-models'));
  if (Array.isArray(saved) && saved.length) modelLists.agy = saved;
} catch {}
function modelButton(id, model, disabled = false) {
  const label = esc(model || '默认模型');
  return `<button class="select model" id="${id}" aria-label="切换模型 · ${label}" title="${model ? label : '使用 CLI 默认设置'}" ${disabled ? 'disabled' : ''}><span>${label}</span>${icon(ChevronDown, 13)}</button>`;
}
function bindModel(trigger, agent, model = '', save) {
  const options = [
    ...new Set(['', agentState(agent)?.default_model || '', ...modelLists[agent], model, '*']),
  ].map((value) => ({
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
    if (provider === 'agy' && localStorage.getItem('agy-models')) continue;
    if (values.length && values.join('\0') !== modelLists[provider].join('\0')) {
      modelLists[provider] = values;
      changed = true;
    }
  }
  if (changed) {
    if (route === 'home' && $('#home-model'))
      bindModel($('#home-model'), lastAgent, defaultModel(lastAgent), (value) => {
        homeModels[lastAgent] = value;
        home();
      });
    else if (chat && $('#model')) {
      const c = chat;
      bindModel($('#model'), c.agent, c.models?.[c.agent], (value) => edit('model', value, c.id));
    }
  }
}

function agentOptions() {
  return Object.entries(names).map(([value, label]) => ({
    value,
    label,
    mark: logo(value),
    check: icon(Check, 15),
    note: agents.includes(value) ? '' : agentNote(value) + ' · 配置',
  }));
}
async function startIn(dir, agent, initial = '') {
  if (!dir) return;
  if (!agents.includes(agent)) {
    await settingsDialog(agent);
    return;
  }
  const c = await invoke('create', { dir, agent, model: defaultModel(agent) });
  folded.delete(dir);
  query = '';
  homeDir = dir;
  lastAgent = agent;
  if (initial) drafts.set(c.id, initial);
  if (initial === idea) {
    idea = '';
    drafts.delete('home');
  }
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
 <div class="row">${agentButton('home-agent', lastAgent)}${modelButton('home-model', defaultModel(lastAgent))}
 <button id="open-folder" class="btn" title="${esc(dir || '选择项目文件夹')}">${icon(FolderOpen, 15)}<span>${dir ? esc(base(dir)) : '选择项目'}</span>${icon(ChevronDown, 13)}</button>
 <div class="grow"></div><button class="send" id="begin" title="开始对话">${icon(ArrowUp, 17)}</button></div></div>
 <div class="home-hints"><span><kbd>Ctrl O</kbd> 打开项目</span><span><kbd>Ctrl N</kbd> 新对话</span><span><kbd>Ctrl ,</kbd> 设置</span></div>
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
    drafts.set('home', idea || undefined);
  };
  bindModel($('#home-model'), lastAgent, defaultModel(lastAgent), (value) => {
    homeModels[lastAgent] = value;
    home();
    $('#idea').focus();
  });
  bindPicker($('#home-agent'), agentOptions(), lastAgent, (value) => {
    if (!agents.includes(value)) return guard(settingsDialog)(value);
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
    if (localCommand(idea)) return notify('请先打开要归档或查看历史的任务');
    if (!agents.includes(lastAgent)) return settingsDialog(lastAgent);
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
  if (panel.hidden) return;
  const scroll = new Map(
    [...panel.querySelectorAll('.lane')].map((el) => [
      el.parentElement.dataset.status,
      el.scrollTop,
    ]),
  );
  const rows = chats.filter((c) => !filter || c.dir === filter);
  panel.innerHTML = `<section class="board"><div class="row board-head">${icon(Columns3, 16)}<h2>任务看板</h2><small>${rows.length} 项</small>${selector()}<div class="grow"></div>
    <button class="btn primary" data-action="board-add">${icon(Plus, 14)}新任务</button>${button('board-close', X, '收起看板 · Esc')}</div>
    <div class="columns">${Object.entries(stages)
      .map(([stage, label]) => {
        const items = rows.filter((c) => c.status === stage);
        return `<section class="column" data-status="${stage}"><h3 class="${stage}">${icon(marks[stage], 14)}${label}<small>${items.length}</small></h3><div class="lane">${
          items
            .map(
              (c) => `<div class="task-row ${c.id === route ? 'current' : ''}">
        <button class="card" data-action="chat" data-id="${c.id}" draggable="${stage !== 'running'}" title="${esc(c.dir)} · ${esc(c.title)}">
          <strong>${esc(c.title)}</strong><span class="row">${logo(c.agent, 14)}<span class="file-label">${esc(base(c.dir))}</span><small>${c.pending ? c.pending + ' 个待确认' : age(c.updated)}</small></span>
        </button>${stage === 'running' ? `<button class="task-edit ico" data-action="board-stop" data-id="${c.id}" title="停止执行">${icon(Square, 13)}</button>` : `<select class="task-edit" aria-label="调整任务状态 · ${esc(c.title)}" title="调整任务状态" data-move="${c.id}">${['todo', 'waiting', 'done'].map((s) => `<option value="${s}" ${stage === s ? 'selected' : ''}>${stages[s]}</option>`).join('')}</select>`}</div>`,
            )
            .join('') || '<div class="vacant">暂无任务</div>'
        }</div></section>`;
      })
      .join('')}</div></section>`;
  bindProjects();
  for (const col of panel.querySelectorAll('.column')) {
    col.querySelector('.lane').scrollTop = scroll.get(col.dataset.status) || 0;
    if (col.dataset.status === 'running') continue;
    col.ondragover = (e) => {
      e.preventDefault();
      col.classList.add('over');
    };
    col.ondragleave = () => col.classList.remove('over');
    col.ondrop = (e) => {
      e.preventDefault();
      col.classList.remove('over');
      moveTask(e.dataTransfer.getData('application/x-terndock-task'), col.dataset.status);
    };
  }
  for (const el of panel.querySelectorAll('[draggable=true]'))
    el.ondragstart = (e) => e.dataTransfer.setData('application/x-terndock-task', el.dataset.id);
  for (const el of panel.querySelectorAll('[data-move]'))
    el.onchange = () => moveTask(el.dataset.move, el.value);
}
async function moveTask(id, status) {
  const c = chats.find((t) => t.id === id);
  if (!c || c.status === 'running' || c.status === status) return;
  try {
    await invoke('change', { id, field: 'status', value: status });
    await syncTasks();
  } catch (error) {
    notify(String(error));
    board();
  }
}
function boardVisibility(show) {
  if (show) {
    historyPlugin.close();
    terminal.hide();
  }
  panel.hidden = !show;
  document.body.classList.toggle('with-board', show);
  rails.sync();
}
function openBoard() {
  if (!panel.hidden) return closeBoard();
  filter = chat?.dir || '';
  boardVisibility(true);
  board();
}
function closeBoard() {
  boardVisibility(false);
  panel.replaceChildren();
}
let syncing = false,
  resync = false;

// A SQLite trigger queues only new transitions to done, including external MCP writes.
// Share a pending promise so a poll and a click never archive the same phase twice.
const archiving = new Map(),
  failedArchives = new Map();
let archiveTail = Promise.resolve();
async function archiveCompleted(id) {
  const c = await invoke('history', { id });
  if (c.status !== 'done' || !c.messages.length) return;
  const { summary } = archiveMaterial(c);
  await invoke('archive_save', {
    id,
    updated: c.updated,
    title: Array.from(c.title.trim()).slice(0, 80).join(''),
    summary,
    includeGit: true,
    automatic: true,
  });
  contexts.delete(id);
  positions.delete(id);
  notify('任务已完成并归档 · ' + c.title);
}
async function overview() {
  const data = await invoke('overview');
  const pending = data.chats.filter((c) => c.auto_pending && !c.pending && c.status === 'done');
  if (!pending.length) return data;
  for (const { id, updated } of pending) {
    if (archiving.has(id) || failedArchives.get(id) === updated) continue;
    // Serialize Git reads in the background. Navigation never waits for snapshots.
    archiveTail = archiveTail
      .then(() => archiveCompleted(id))
      .catch((e) => {
        failedArchives.set(id, updated);
        notify('未能自动归档 · ' + e);
      })
      .finally(() => {
        archiving.delete(id);
        setTimeout(guard(syncTasks), 0);
      });
    archiving.set(id, archiveTail);
  }
  return data;
}
async function syncTasks() {
  if (syncing) {
    resync = true;
    return;
  }
  syncing = true;
  const gen = generation;
  try {
    const data = await overview();
    if (gen !== generation) return;
    const latest = data.chats.find((t) => t.id === route);
    if (chat && latest && !jobs.has(route)) {
      chat.updated = latest.updated;
      if (
        (latest.notes_revision || 0) !== (chat.notes_revision || 0) ||
        (latest.archive_count || 0) > (chat.archive_count || 0) ||
        (chat.status === 'running' && latest.status !== 'running')
      ) {
        if ((latest.notes_revision || 0) !== (chat.notes_revision || 0)) contexts.delete(route);
        await go(route);
        return;
      }
    }
    if (peer.task && !jobs.has(peer.task.id)) {
      const other = data.chats.find((t) => t.id === peer.task.id);
      if (
        other &&
        (peer.task.updated !== other.updated ||
          peer.task.status !== other.status ||
          (peer.task.notes_revision || 0) !== (other.notes_revision || 0))
      ) {
        if ((peer.task.notes_revision || 0) !== (other.notes_revision || 0))
          contexts.delete(other.id);
        await refreshPeer(other.id);
      }
    }
    if (gen !== generation) return;
    if (chat && latest && latest.status !== chat.status && !jobs.has(route)) {
      chat.status = latest.status;
      if (chat.archive_count && !chat.messages.length) conversation();
      const badgeEl = view.querySelector('.contextbar .badge');
      if (badgeEl) badgeEl.outerHTML = badge(latest.status);
      const done = view.querySelector('[data-action=done]');
      if (done)
        done.innerHTML =
          latest.status === 'done'
            ? icon(RotateCcw, 14) + '重新打开'
            : icon(Check, 14) + '标记完成';
    }
    if (JSON.stringify(chats) !== JSON.stringify(data.chats)) {
      chats = data.chats;
      tree();
      board();
      if (!chat) inspector();
      $('#status > span').textContent =
        `${projects().length} 个项目 · ${chats.length} 个对话 · ${chats.filter((c) => c.status === 'running').length} 个执行中`;
      rails.render(chats, historyPlugin.enabled);
    }
    if (rails.selected.right === 'inbox') await loadQuestions();
  } finally {
    syncing = false;
    if (resync) {
      resync = false;
      await syncTasks();
    }
  }
}
let revision = '';
setInterval(async () => {
  if (document.hidden || syncing) return;
  try {
    const current = JSON.stringify(await invoke('workspace_revision'));
    if (current !== revision) {
      await syncTasks();
      revision = current;
    }
  } catch {
    /* The next tick retries after a busy database. */
  }
}, 1600);
function queueTask() {
  const dirs = projects();
  const active = filter || chat?.dir || homeDir || dirs[0];
  const agent = agents.includes(lastAgent) ? lastAgent : agents[0] || lastAgent;
  dialog(
    '新任务',
    `<form id="queue-task"><p>任务会保存在「待开始」。打开对话并发送消息后，Agent 才会执行。</p>
    <label>任务名称<input id="task-title" required maxlength="80" placeholder="例如，修复登录超时"></label>
    <label>所属项目<div class="row"><select id="task-project">${dirs.map((d) => `<option value="${esc(d)}" ${d === active ? 'selected' : ''}>${esc(d)}</option>`).join('')}</select><button type="button" class="btn" id="task-folder">${icon(FolderOpen, 14)}浏览</button></div></label>
    <label>执行工具<select id="task-agent">${Object.entries(names)
      .map(
        ([key, name]) =>
          `<option value="${key}" ${key === agent ? 'selected' : ''}>${name}${agents.includes(key) ? '' : ' · ' + agentNote(key)}</option>`,
      )
      .join('')}</select></label>
    <div class="row"><span class="danger" role="status"></span><div class="grow"></div><button type="button" class="btn" data-action="cancel">取消</button><button class="btn primary" type="submit">加入看板</button></div></form>`,
  );
  const form = $('#queue-task'),
    project = $('#task-project');
  $('#task-folder').onclick = async () => {
    const dir = await pickProject();
    if (dir) project.add(new Option(dir, dir, true, true));
  };
  $('#task-title').focus();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const submit = form.querySelector('[type=submit]');
    submit.disabled = true;
    try {
      const dir = project.value,
        agent = $('#task-agent').value,
        title = $('#task-title').value.trim();
      if (!title || !dir) throw Error('请填写任务名称并选择项目');
      await invoke('create', { dir, agent, title, model: defaultModel(agent) });
      if (filter) filter = dir;
      folded.delete(dir);
      query = '';
      $('#search input').value = '';
      modal.close();
      await syncTasks();
    } catch (error) {
      form.querySelector('.danger').textContent = String(error);
    } finally {
      submit.disabled = false;
    }
  };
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
   .map(
     (d) =>
       `<button class="path recent-project" title="${esc(d)}" data-dir="${esc(d)}">${icon(Folder)}<strong>${esc(base(d))}</strong><small>${esc(d)}</small></button>`,
   )
   .join('')}
 <p class="note">发送后，所选 CLI 可在此目录运行并加载项目配置。</p>`;
  if (!modal.open) modal.showModal();
  for (const b of modal.querySelectorAll('[data-tool]'))
    b.onclick = () =>
      agents.includes(b.dataset.tool)
        ? newChat(b.dataset.tool, initial)
        : guard(settingsDialog)(b.dataset.tool);
  let creating = false;
  const choose = guard(async (dir) => {
    if (!dir) return;
    if (!agents.includes(p)) return settingsDialog(p);
    if (creating) return;
    creating = true;
    folded.delete(dir);
    homeDir = dir;
    const c = await invoke('create', { dir, agent: p, model: defaultModel(p) });
    modal.close();
    query = '';
    if (initial === idea) {
      idea = '';
      drafts.delete('home');
    }
    if (!panel.hidden && filter) filter = dir;
    if (initial) drafts.set(c.id, initial);
    await go(c.id);
  });
  $('.choose').onclick = guard(async () =>
    choose(await open({ directory: true, multiple: false, title: '选择受信任的项目文件夹' })),
  );
  for (const b of modal.querySelectorAll('[data-dir]')) b.onclick = () => choose(b.dataset.dir);
}
function message(m) {
  if (m.role === 'answer')
    return `<details class="transfer"><summary>已补充用户回答</summary><pre>${esc(m.text)}</pre></details>`;
  if (m.role === 'handoff')
    return `<details class="transfer"><summary>${icon(ArrowRightLeft, 14)}交接给 ${names[m.agent]} · ${m.text.length} 字符</summary><pre>${esc(m.text)}</pre></details>`;
  if (m.role === 'error')
    return `<div class="failure">${icon(TriangleAlert)}<details><summary>${esc(diagnose(m.text))}</summary><code>${esc(m.text)}</code></details><button class="link" data-action="settings" data-agent="${esc(m.agent)}">检查设置</button></div>`;
  return `<article class="${m.role}"><b>${m.role === 'user' ? '我' : logo(m.agent) + names[m.agent]}</b><div class="body">${m.role === 'user' ? esc(m.text) : md.render(m.text)}</div></article>`;
}
function conversationIntro(c, taskTitle) {
  if (c.archive_count && c.status === 'done')
    return `<div class="intro phase-intro"><span class="task-mark">${icon(CheckCheck, 21)}</span><h2>任务已完成</h2>
      <button class="link" data-action="history">${icon(History, 14)}查看已归档的 ${c.archive_count} 个阶段</button></div>`;
  if (c.archive_count)
    return `<div class="intro phase-intro">
    <span class="task-mark">${icon(Archive, 21)}</span><h2>第 ${c.archive_count + 1} 阶段</h2>
    <button class="link" data-action="history">${icon(History, 14)}查看已归档的 ${c.archive_count} 个阶段</button></div>`;
  const suggestions = ['了解项目结构', '检查本地改动', '运行项目测试'];
  return `<div class="intro">
    ${taskTitle ? `<span class="task-mark">${icon(marks[c.status], 23)}</span>` : '<img src="terndock.png" alt="">'}
    <h2>${esc(taskTitle || '开始新对话')}</h2>
    <p class="intro-project" title="${esc(c.dir)}">${icon(Folder, 14)}<span>${esc(base(c.dir))}</span></p>
    ${taskTitle ? '' : `<div class="row suggestions">${suggestions.map((s) => `<button class="btn" data-action="suggest">${s}</button>`).join('')}</div>`}
  </div>`;
}
function historyChunk(c, start, end) {
  return (
    (start
      ? '<button class="link older" data-older="' +
        start +
        '">加载更早的消息 · 还有 ' +
        start +
        ' 条</button>'
      : '') +
    c.messages
      .slice(start, end)
      .map((m, i) => '<div id="msg-' + (start + i) + '">' + message(m) + '</div>')
      .join('')
  );
}
function bindCopies(host) {
  for (const block of host.querySelectorAll('.body pre')) {
    const copy = document.createElement('button');
    copy.innerHTML = icon(Clipboard, 14);
    copy.title = '复制代码';
    copy.onclick = guard(async () => {
      await navigator.clipboard.writeText(block.querySelector('code').textContent);
      notify('已复制');
    });
    block.append(copy);
  }
}
function conversation(c = chat, host = view) {
  host.task = c;
  host.classList.add('chat');
  const $ = (s) => host.querySelector(s.startsWith('#') ? '[data-part="' + s.slice(1) + '"]' : s);
  const running = jobs.has(c.id) || c.status === 'running';
  const transfer = contexts.get(c.id) ?? handoff(c);
  const offset = Math.max(0, c.messages.length - 80);
  const failed = c.messages.at(-1)?.role === 'error';
  const taskTitle = !c.messages.length && c.title !== '新对话' ? c.title : '';
  // A title is a placeholder draft until the user actually edits the prompt.
  const prompt = drafts.get(c.id) ?? (c.archive_count ? '' : taskTitle);
  host.innerHTML = `<div class="conversation"><div class="contextbar row"><button data-action="rename" class="name" title="${esc(c.title)}" ${running ? 'disabled' : ''}><span>${esc(c.title)}</span>${icon(Pencil, 13)}</button><span class="folder" title="${esc(c.dir)}">${icon(Folder, 14)}${esc(base(c.dir))}</span><div class="grow"></div>${badge(c.status)}
 ${!running ? `<button class="btn" data-action="done">${icon(c.status === 'done' ? RotateCcw : Check, 14)}${c.status === 'done' ? '重新打开' : '标记完成'}</button>${button('options', Ellipsis, '对话选项')}` : ''}</div>
 <div id="scroll"><section id="messages">${c.archive_count && c.messages.length ? `<button class="phase-divider" data-action="history">${icon(History, 14)}已归档 ${c.archive_count} 个阶段 · 查看历史</button>` : ''}${c.messages.length ? historyChunk(c, offset, c.messages.length) : conversationIntro(c, taskTitle)}
 ${running ? '<article id="live"><b></b><div class="body"></div></article>' : failed ? '<button class="link" data-action="retry">重新编辑上一条消息</button>' : ''}</section></div>
 <section id="bottom"><div class="composer">
 ${!running && transfer ? `<details class="transfer"><summary>${icon(ArrowRightLeft, 14)}发送时交接给 ${names[c.agent]} · <span id="count">${transfer.length}</span> 字符 · ${c.notes?.length > 8000 && c.sessions[c.agent]?.notes_revision !== c.notes_revision ? '约定过长，请整理' : '查看或编辑'}</summary><textarea id="context" maxlength="12000">${esc(transfer)}</textarea><button class="link" data-action="clear">不携带交接内容</button></details>` : ''}
 <div id="local-commands" hidden><button data-action="archive">${icon(Archive, 15)}/archive<small>归档并继续</small></button><button data-action="history">${icon(History, 15)}/history<small>查看归档历史</small></button></div>
 <textarea id="prompt" placeholder="${running ? '可以先写下一条消息…' : '输入任务，或键入 / 查看指令'}" rows="2">${esc(prompt)}</textarea>
 <div class="row">${agentButton('agent', c.agent, running)}${modelButton('model', c.models?.[c.agent], running)}
 <small>${running ? '执行中' : !agents.includes(c.agent) ? agentNote(c.agent) : c.sessions[c.agent] ? '继续原会话' : '新会话'}</small><div class="grow"></div>${usageLabel(c)}
 ${running ? button('stop', Square, '停止执行', 'send stop') : button('send', ArrowUp, '发送', 'send')}</div></div></section></div>`;

  for (const el of host.querySelectorAll('[id]')) el.dataset.part = el.id;
  namePane(host, host === view);
  const input = $('#prompt');
  const suggestions = $('.intro .suggestions');
  const commands = $('#local-commands');
  function updateInput() {
    if (suggestions) suggestions.hidden = !!input.value.trim();
    const prefix = input.value.trim();
    if (failed && !contexts.has(c.id) && $('#context')) {
      const next = handoff(c, prefix);
      $('#context').value = next;
      $('#count').textContent = next.length;
      $('.composer .transfer').hidden = !next;
    }
    for (const b of commands.children)
      b.hidden =
        !prefix ||
        !('/' + b.dataset.action).startsWith(prefix) ||
        (running && b.dataset.action === 'archive');
    commands.hidden = !commands.querySelector('button:not([hidden])');
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 160) + 'px';
    if (!running)
      $('.send').disabled = !prefix || (!localCommand(prefix) && !agents.includes(c.agent));
  }
  input.oninput = () => {
    drafts.set(c.id, input.value);
    updateInput();
  };
  updateInput();
  input.onkeydown = (e) => {
    if (e.isComposing) return;
    if (!commands.hidden && e.key === 'Escape') {
      e.preventDefault();
      commands.hidden = true;
      return;
    }
    if (!commands.hidden && ['Tab', 'ArrowDown'].includes(e.key)) {
      e.preventDefault();
      commands.querySelector('button:not([hidden])').focus();
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !commands.hidden && !localCommand(input.value)) {
      e.preventDefault();
      const choices = commands.querySelectorAll('button:not([hidden])');
      if (choices.length === 1) choices[0].click();
      else choices[0].focus();
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && localCommand(input.value)) {
      e.preventDefault();
      guard(runLocal)(localCommand(input.value));
      return;
    }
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
      if (!agents.includes(value)) return settingsDialog(value);
      lastAgent = value;
      contexts.delete(c.id);
      await edit('agent', lastAgent, c.id);
    }),
  );
  const messages = $('#messages');
  bindCopies(messages);
  messages.onclick = (e) => {
    const more = e.target.closest('[data-older]');
    if (!more) return;
    const end = Number(more.dataset.older),
      start = Math.max(0, end - 80);
    const sc = $('#scroll'),
      before = sc.scrollHeight,
      top = sc.scrollTop;
    const group = document.createElement('div');
    group.innerHTML = historyChunk(c, start, end);
    bindCopies(group);
    more.replaceWith(group);
    sc.scrollTop = top + sc.scrollHeight - before;
  };
  paintLive(host);
  $('#scroll').scrollTop = $('#scroll').scrollHeight;
  if (
    !running &&
    host === view &&
    !modal.open &&
    !document.activeElement?.closest('.cm-editor,#terminal-panel,#find-panel')
  )
    input.focus({ preventScroll: true });
}
function paintLive(host = view) {
  const live = host.querySelector('[data-part="live"]'),
    job = jobs.get(host.task?.id);
  if (!live || !job) return;
  const sc = host.querySelector('[data-part="scroll"]'),
    follow = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 90;
  live.querySelector('b').innerHTML =
    logo(host.task.agent) + names[host.task.agent] + '<i class="pulse"></i>' + esc(job.activity);
  live.querySelector('.body').textContent = job.text;
  if (follow) sc.scrollTop = sc.scrollHeight;
}

// Both editors keep their own DOM and draft. Only the focused one owns the
// canonical control IDs used by shortcuts and the project inspector.
function namePane(host, active) {
  host.id = active ? 'view' : 'peer';
  for (const node of host.querySelectorAll('[data-part]'))
    node.id = (active ? '' : 'peer-') + node.dataset.part;
}
function activatePane(host) {
  if (host !== peer || !host.task || host.hidden) return;
  ++generation;
  closePreview(false);
  [view, peer] = [peer, view];
  namePane(peer, false);
  namePane(view, true);
  chat = view.task;
  route = chat.id;
  homeDir = chat.dir;
  lastAgent = chat.agent;
  if (filter && !panel.hidden) filter = chat.dir;
  chrome();
}
function remember(host) {
  const el = host.querySelector('[data-part=scroll]');
  if (host.task && el)
    positions.set(
      host.task.id,
      el.scrollHeight - el.scrollTop - el.clientHeight > 90 ? el.scrollTop : Infinity,
    );
}
function mergePanes() {
  ++splitVersion;
  remember(peer);
  peer.replaceChildren();
  peer.task = null;
  peer.hidden = true;
  panes.classList.remove('split');
  view.classList.remove('first-pane');
  peer.classList.remove('first-pane');
  view.style.order = '';
  peer.style.order = '';
  layout();
}
async function refreshPeer(id) {
  const detail = await invoke('history', { id });
  if (peer.task?.id !== id) return;
  remember(peer);
  conversation(detail, peer);
  if (Number.isFinite(positions.get(id)))
    peer.querySelector('[data-part=scroll]').scrollTop = positions.get(id);
}
let splitVersion = 0;
async function openSplit(id, side = 'right') {
  if (!chat) return;
  if (!id || id === route) {
    const sameProject = chats.filter((t) => t.id !== route && t.dir === chat.dir);
    const next =
      [...tabs].reverse().find((x) => sameProject.some((t) => t.id === x)) || sameProject[0]?.id;
    if (!next) {
      const current = chat;
      const other = await invoke('create', {
        dir: current.dir,
        agent: current.agent,
        model: current.models?.[current.agent] || '',
      });
      if (route !== current.id) return;
      const data = await overview();
      if (route !== current.id) return;
      chats = data.chats;
      id = other.id;
    } else id = next;
  }
  const ticket = ++splitVersion,
    original = chat.id;
  const detail = await invoke('history', { id });
  if (ticket !== splitVersion || chat?.id !== original) return;
  closePreview(false);
  remember(peer);
  if (!tabs.includes(id)) tabs.push(id);
  peer.hidden = false;
  peer.classList.toggle('first-pane', side === 'left');
  view.classList.toggle('first-pane', side !== 'left');
  peer.style.order = side === 'left' ? '0' : '2';
  view.style.order = side === 'left' ? '2' : '0';
  panes.classList.add('split');
  layout();
  conversation(detail, peer);
  if (Number.isFinite(positions.get(id)))
    peer.querySelector('[data-part=scroll]').scrollTop = positions.get(id);
  chrome();
}
async function openBeside(id, side) {
  if (!chat) await go(id);
  if (!chat) return;
  const activeSide = view.classList.contains('first-pane') ? 'left' : 'right';
  if (peer.task && id !== route && id !== peer.task.id && side === activeSide) {
    ++splitVersion;
    return go(id);
  }
  if (id === route) return openSplit(peer.task?.id, side === 'left' ? 'right' : 'left');
  return openSplit(id, side);
}
async function closeTab(id) {
  tabs = tabs.filter((t) => t !== id);
  if (peer.task?.id === id) mergePanes();
  if (route === id && peer.task) {
    activatePane(peer);
    mergePanes();
  }
  if (route === id) await go(tabs.at(-1) || 'home');
  else chrome();
}
for (const event of ['pointerdown', 'focusin', 'click']) {
  panes.addEventListener(event, (e) => activatePane(e.target.closest('[data-pane]')), true);
}
function configureGrip(grip, parent, key) {
  let ratio = Number(localStorage.getItem(key)) || 0.5;
  const set = (value) => {
    ratio = Math.min(0.77, Math.max(0.23, value));
    parent.style.setProperty('--ratio', `${ratio * 100}%`);
    grip.setAttribute('aria-valuenow', Math.round(ratio * 100));
    localStorage.setItem(key, ratio);
  };
  set(ratio);
  grip.ondblclick = () => set(0.5);
  grip.onkeydown = (e) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    set(ratio + (e.key === 'ArrowLeft' ? -0.03 : 0.03));
  };
  grip.onpointerdown = (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    grip.classList.add('dragging');
    grip.onpointermove = (event) => {
      const rect = parent.getBoundingClientRect();
      set((event.clientX - rect.left) / rect.width);
    };
    grip.onlostpointercapture = () => {
      grip.onpointermove = null;
      grip.classList.remove('dragging');
    };
  };
}
configureGrip($('#split-grip'), panes, 'editor-split');
configureGrip($('#preview-grip'), editors, 'preview-split');
const tabMime = 'application/x-terndock-tab';
document.addEventListener('dragstart', (e) => {
  const tab = e.target.closest('[data-tab-id], .leaf');
  if (!tab) return;
  e.dataTransfer.setData(tabMime, tab.dataset.tabId || tab.dataset.id);
  e.dataTransfer.effectAllowed = 'move';
});
function clearDrop() {
  delete panes.dataset.drop;
  document
    .querySelectorAll('.insert-before,.insert-after')
    .forEach((b) => b.classList.remove('insert-before', 'insert-after'));
}
document.addEventListener('dragend', clearDrop);
document.addEventListener('dragover', (e) => {
  if (!e.dataTransfer.types.includes(tabMime)) return;
  clearDrop();
  const tab = e.target.closest('[data-tab-id]');
  if (tab) {
    e.preventDefault();
    const r = tab.getBoundingClientRect();
    tab.classList.add(e.clientX < r.left + r.width / 2 ? 'insert-before' : 'insert-after');
  } else if (chat && panes.contains(e.target)) {
    e.preventDefault();
    const r = panes.getBoundingClientRect();
    const grip = $('#split-grip');
    const boundary = grip.offsetWidth ? grip.getBoundingClientRect().left - r.left : r.width / 2;
    panes.style.setProperty('--drop-x', boundary + 'px');
    panes.dataset.drop = e.clientX < r.left + boundary ? 'left' : 'right';
  }
});
document.addEventListener('drop', (e) => {
  const id = e.dataTransfer.getData(tabMime);
  if (!id || !chats.some((c) => c.id === id)) return;
  const tab = e.target.closest('[data-tab-id]');
  const side = panes.dataset.drop;
  const after = tab?.classList.contains('insert-after');
  clearDrop();
  if (tab && id !== tab.dataset.tabId) {
    e.preventDefault();
    tabs = tabs.filter((x) => x !== id);
    tabs.splice(tabs.indexOf(tab.dataset.tabId) + (after ? 1 : 0), 0, id);
    chrome();
  } else if (side && panes.contains(e.target)) {
    e.preventDefault();
    guard(openBeside)(id, side);
  }
});
async function go(next) {
  if (peer.task?.id === next && next) {
    activatePane(peer);
    $('#prompt')?.focus();
    return;
  }
  if (next === 'home') mergePanes();
  const oldScroll = $('#scroll');
  const restoreScroll =
    oldScroll && oldScroll.scrollHeight - oldScroll.scrollTop - oldScroll.clientHeight > 90;
  if (chat && oldScroll) positions.set(chat.id, restoreScroll ? oldScroll.scrollTop : Infinity);
  const gen = ++generation;
  const data = await overview();
  if (gen !== generation) return;
  if (gen === 1 && data.auto_update) checkLatestUpdate(data);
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
  if (gen === 1) {
    const layout = drafts.get('layout');
    const valid = (id) => chats.some((c) => c.id === id);
    tabs = Array.isArray(layout?.tabs) ? layout.tabs.filter(valid) : [];
    if (valid(layout?.route)) next = layout.route;
  }
  const current = chats.find((c) => c.id === next);
  const detail = current ? await invoke('history', { id: next }) : null;
  if (gen !== generation) return;
  if (next !== route && current && filter && !panel.hidden) filter = current.dir;
  if (next !== route || !detail) closePreview(false);
  if (!detail && peer.task) {
    activatePane(peer);
    mergePanes();
    chrome();
    return;
  }
  chat = detail;
  route = current ? next : 'home';
  if (current && !tabs.includes(next)) tabs.push(next);
  if (current) {
    folded.delete(current.dir);
    homeDir = current.dir;
    lastAgent = current.agent;
  }
  chrome();
  view.classList.toggle('chat', !!chat);
  if (chat) {
    conversation();
    if (Number.isFinite(positions.get(chat.id))) $('#scroll').scrollTop = positions.get(chat.id);
  } else {
    view.task = null;
    home();
  }
}
async function edit(field, value, id = route) {
  await invoke('change', { id, field, value });
  modal.close();
  if (field === 'delete') {
    if (chat?.id === id) homeDir = '';
    if (peer.task?.id === id) mergePanes();
    tabs = tabs.filter((t) => t !== id);
    drafts.delete(id);
    positions.delete(id);
    contexts.delete(id);
    localStorage.removeItem('terndock.input-budget.' + id);
  }
  if (peer.task?.id === id) await refreshPeer(id);
  await go(route);
}
function localCommand(text) {
  return /^\/(archive|history)$/.exec(text.trim())?.[1];
}
async function runLocal(action) {
  const c = chat,
    input = $('#prompt');
  if (!c || !input) return;
  if (input.value.trim().startsWith('/') && ('/' + action).startsWith(input.value.trim())) {
    input.value = '';
    input.oninput();
  }
  if (action === 'history') return openHistory(c, dialog);
  if (jobs.has(c.id) || c.status === 'running') return notify('请等待当前执行结束或先停止执行');
  if (!c.messages.length) {
    if (modal.open) modal.close();
    return notify('当前阶段还没有可以归档的对话');
  }
  openArchive(c, {
    dialog,
    providers: agents,
    models: modelLists,
    saved: guard(async (phase) => {
      contexts.delete(c.id);
      positions.delete(c.id);
      if (route === c.id) await go(c.id);
      notify(`第 ${phase} 阶段已归档，发送下一条消息时开启新会话`);
    }),
  });
}
function isolatedTask(c, draft) {
  dialog(
    '在隔离工作区中新建任务',
    '<p>将从当前 HEAD 创建同级目录和独立的 terndock/ 分支，仅支持 Git 仓库根目录。未提交的修改、原生会话和任务约定不会复制。原任务和草稿保留。</p>' +
      '<p>新任务只复制输入框文字和当前模型，不会自动发送。后续合并和清理由你在 Git 中完成。</p>' +
      '<div class="row"><button class="btn" data-action="cancel">取消</button><div class="grow"></div><button class="btn primary" id="create-worktree">创建工作区</button></div><p role="alert"></p>',
  );
  const create = $('#create-worktree');
  create.onclick = async () => {
    create.disabled = true;
    create.textContent = '创建中…';
    let dir;
    try {
      dir = await invoke('create_worktree', { id: c.id });
      const task = await invoke('create', {
        dir,
        agent: c.agent,
        model: c.models?.[c.agent] || '',
        title: '新对话',
      });
      if (draft) drafts.set(task.id, draft);
      if (create.isConnected && modal.open) {
        modal.close();
        await go(task.id);
      }
      notify('已创建隔离工作区 · ' + dir);
    } catch (e) {
      const message = (dir ? '工作区已创建于 ' + dir + '，新建任务失败 · ' : '') + String(e);
      if (!create.isConnected || !modal.open) return notify(message);
      create.closest('div').nextElementSibling.textContent = message;
      create.disabled = !!dir;
      create.textContent = dir ? '工作区已创建' : '重新尝试';
    }
  };
}
const checking = new Set();
async function send(approvedId) {
  const c = chat,
    id = c.id,
    text = $('#prompt').value.trim(),
    context = contexts.get(id) ?? $('#context')?.value ?? '';
  if (!text || jobs.has(id) || checking.has(id)) return;
  if (
    c.notes?.length > 8000 &&
    c.sessions[c.agent]?.notes_revision !== c.notes_revision &&
    !contexts.has(id) &&
    !localCommand(text)
  ) {
    notify('任务约定超过 8000 字符，请整理约定或手动编辑本次交接。');
    return;
  }
  if (localCommand(text)) return runLocal(localCommand(text));
  if (approvedId !== id) {
    const budget = taskBudget(c);
    let input = 0;
    if (budget) {
      checking.add(id);
      try {
        input = reportedInput(await invoke('task_usage', { id }));
      } finally {
        checking.delete(id);
      }
      if (chat !== c || $('#prompt')?.value.trim() !== text || modal.open) return;
    }
    const normalize = (dir) =>
      /^[a-z]:[\\/]/i.test(dir)
        ? dir.replaceAll('\\', '/').toLowerCase().replace(/\/+$/, '')
        : dir.replace(/\/+$/, '');
    const active = chats.filter(
      (t) =>
        t.id !== id &&
        normalize(t.dir) === normalize(c.dir) &&
        (jobs.has(t.id) || t.status === 'running'),
    );
    const over = budget && input >= budget;
    if (active.length || over) {
      dialog(
        '发送前确认',
        '<section id="send-review">' +
          (over
            ? '<p>当前任务已报告 ' +
              input.toLocaleString() +
              ' 个输入 Token，达到提醒值 ' +
              budget.toLocaleString() +
              '。继续会产生新用量。</p>'
            : '') +
          (active.length
            ? '<p>同一目录正在执行「' +
              active.map((t) => esc(t.title)).join('」「') +
              '」。同时修改可能相互覆盖，Git 快照也可能混入其他任务的变更。</p>'
            : '') +
          '<div class="row"><button class="btn" data-action="cancel">取消</button>' +
          (active.length ? '<button class="btn" id="isolate">新建隔离任务…</button>' : '') +
          '<div class="grow"></div><button class="btn primary" id="send-once">本次继续发送</button></div></section>',
      );
      if ($('#isolate')) $('#isolate').onclick = () => isolatedTask(c, text);
      $('#send-once').onclick = guard(async () => {
        modal.close();
        if (chat?.id === id && $('#prompt')?.value.trim() === text) await send(id);
      });
      return;
    }
  }
  jobs.set(id, { activity: '正在启动', text: '' });
  drafts.delete(id);
  contexts.delete(id);
  const events = new Channel();
  events.onmessage = (event) => {
    if (jobs.has(id)) {
      jobs.set(id, event);
      for (const host of [view, peer]) if (host.task?.id === id) paintLive(host);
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
    const sent = await invoke('send', {
      id,
      text,
      context,
      notesRevision: c.notes_revision || 0,
      events,
    });
    const last = sent?.messages?.at(-1);
    if (last && !/已停止/.test(last.text) && (last.role === 'error' || last.role === 'assistant'))
      health.set(c.agent, {
        label: last.role === 'error' ? '上次失败' : '上次成功',
        detail:
          last.role === 'error'
            ? diagnose(last.text)
            : '最近一次请求成功 · ' + (c.models?.[c.agent] || '默认模型'),
        ok: last.role === 'assistant',
      });
  } catch (e) {
    if (drafts.get(id) === undefined) drafts.set(id, text);
    if (!String(e).includes('任务约定已更新')) contexts.set(id, context);
    notify(String(e));
  } finally {
    jobs.delete(id);
    if (route === id) await go(route);
    else {
      const data = await overview();
      chats = data.chats;
      if (peer.task?.id === id) await refreshPeer(id);
      chrome();
    }
  }
}

function dismissMenu() {
  $('.workspace-menu')?.remove();
}
function showMenu(event, items) {
  const menu = document.createElement('div');
  menu.className = 'workspace-menu';
  menu.setAttribute('role', 'menu');
  const previous = document.activeElement;
  for (const item of items) {
    if (!item) continue;
    if (item === '-') {
      if (menu.lastElementChild?.tagName === 'BUTTON') menu.append(document.createElement('hr'));
      continue;
    }
    const [title, glyph, run, hint, decorate] = item;
    const el = document.createElement('button');
    el.type = 'button';
    el.setAttribute('role', 'menuitem');
    if (title.includes('删除')) el.className = 'danger';
    el.innerHTML = icon(glyph, 15) + esc(title) + (hint ? `<kbd>${esc(hint)}</kbd>` : '');
    el.onclick = () => {
      menu.remove();
      guard(run)();
    };
    menu.append(el);
    decorate?.(el);
  }
  if (menu.lastElementChild?.tagName === 'HR') menu.lastElementChild.remove();
  if (!menu.childElementCount) return;
  document.body.append(menu);
  menu.style.left = Math.max(6, Math.min(event.clientX, innerWidth - menu.offsetWidth - 6)) + 'px';
  menu.style.top = Math.max(6, Math.min(event.clientY, innerHeight - menu.offsetHeight - 6)) + 'px';
  const itemsList = [...menu.querySelectorAll('button')];
  menu.onkeydown = (e) => {
    if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault();
      menu.remove();
      previous?.focus({ preventScroll: true });
    } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
      e.preventDefault();
      const i = itemsList.indexOf(document.activeElement);
      const index =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? itemsList.length - 1
            : (i + (e.key === 'ArrowDown' ? 1 : -1) + itemsList.length) % itemsList.length;
      itemsList[index].focus();
    }
  };
  if (!event.clientX && !event.clientY) itemsList[0].focus();
}
document.addEventListener(
  'pointerdown',
  (e) => {
    if (!e.target.closest('.workspace-menu')) dismissMenu();
  },
  true,
);
window.addEventListener('resize', dismissMenu);
window.addEventListener('blur', dismissMenu);
window.addEventListener(
  'scroll',
  (e) => {
    if (!e.target.closest?.('.workspace-menu')) dismissMenu();
  },
  true,
);
document.addEventListener(
  'keydown',
  (e) => {
    if (e.key === 'Escape' && $('.workspace-menu') && !e.target.closest('.workspace-menu')) {
      e.preventDefault();
      dismissMenu();
    }
  },
  true,
);
document.addEventListener('contextmenu', (e) => {
  dismissMenu();
  if (modal.open || e.target.closest('input,textarea,select,[contenteditable]')) return;
  e.preventDefault();
  const target = e.target;
  const copy = async (text) => {
    await navigator.clipboard.writeText(text);
    notify('已复制');
  };
  const selection = window.getSelection()?.toString();
  const menu = (items) => showMenu(e, items);
  const rail = target.closest('.tool-rail');
  if (rail) {
    const tool = target.closest('.rail-tool');
    return menu([
      ...rails.placementMenu(tool?.dataset.action),
      ['管理插件', Puzzle, () => settingsDialog('tools')],
    ]);
  }
  const task = target.closest('[data-tab-id],.leaf,.card');
  const project = target.closest('.tree-entry');
  const file = target.closest('.file-row,.git-entry,.preview-bar,#reader');
  const article = target.closest('article');
  const host = target.closest('[data-pane]');
  if (host && host === peer) activatePane(host);
  if (task || target.closest('.contextbar')) {
    const id = task?.dataset.tabId || task?.dataset.id || route;
    const c = chats.find((x) => x.id === id);
    if (!c) return;
    const active = c.status === 'running';
    const atTask = (action) => async () => {
      if (route !== id) await go(id);
      if (route === id) view.querySelector(`.contextbar [data-action="${action}"]`)?.click();
    };
    const beside = (side) => () => openBeside(id, side);
    return menu([
      ['打开对话', MessageSquarePlus, () => go(id)],
      ['在右侧打开', Columns2, beside('right')],
      ['在左侧打开', Columns2, beside('left')],
      !peer.hidden && [
        '合并窗格',
        PanelRightClose,
        () => {
          mergePanes();
          chrome();
        },
      ],
      '-',
      !active && ['重命名', Pencil, atTask('rename')],
      active
        ? ['停止执行', Square, () => invoke('stop', { id })]
        : [
            c.status === 'done' ? '重新打开' : '标记完成',
            Check,
            () => moveTask(id, c.status === 'done' ? 'waiting' : 'done'),
          ],
      !active && [
        '归档并继续',
        Archive,
        async () => {
          if (route !== id) await go(id);
          if (route === id) await runLocal('archive');
        },
        '/archive',
      ],
      ['归档历史', History, () => openHistory(c, dialog), '/history'],
      '-',
      [
        '新建隔离任务…',
        GitBranch,
        async () => isolatedTask(await invoke('history', { id }), drafts.get(id)),
      ],
      ['复制项目路径', Copy, () => copy(c.dir)],
      tabs.includes(id) && ['关闭标签页', X, () => closeTab(id)],
      task?.dataset.tabId &&
        tabs.length > 1 && [
          '关闭其他标签页',
          PanelRightClose,
          async () => {
            await go(id);
            mergePanes();
            tabs = [id];
            chrome();
          },
        ],
      !active && [
        '删除本地对话…',
        Trash2,
        async () => {
          if (route !== id) await go(id);
          if (route === id) confirmRemoval();
        },
      ],
    ]);
  }
  if (project || target.closest('.file-root')) {
    const dir = project?.querySelector('[data-root]')?.dataset.root || chat?.dir;
    if (!dir) return;
    return menu([
      ['在项目中新建对话', FilePlus2, () => startIn(dir, lastAgent)],
      [
        '查看项目看板',
        Columns3,
        () => {
          filter = dir;
          boardVisibility(true);
          board();
        },
      ],
      ['复制项目名称', Clipboard, () => copy(base(dir))],
      ['复制项目路径', Copy, () => copy(dir)],
      project && [
        folded.has(dir) ? '展开项目' : '折叠项目',
        Folder,
        () => project.querySelector('[data-action=folder]').click(),
      ],
    ]);
  }
  if (file && chat) {
    const path = file.dataset.path || file.dataset.previewPath || preview?.path;
    if (!path) return;
    const folder = file.classList.contains('folder-row');
    const op = file.closest('.change')?.querySelector('.ico');
    const dir = chat.dir;
    const full = dir.replace(/[\\/]$/, '') + '/' + path;
    return menu([
      selection && target.closest('#reader') && ['复制所选内容', Clipboard, () => copy(selection)],
      ...(!folder ? historyPlugin.actions(target, path) : []),
      folder
        ? ['在此新建文件', FilePlus2, () => ide.create(path)]
        : ['编辑文件', Pencil, () => previewFile(chat, path, 'file', { edit: true })],
      folder
        ? [
            file.getAttribute('aria-expanded') === 'true' ? '折叠目录' : '展开目录',
            Folder,
            () => file.click(),
          ]
        : ['预览文件', FileCode2, () => previewFile(chat, path)],
      file.classList.contains('git-entry') &&
        file.dataset.previewMode !== 'file' && ['查看差异', GitBranch, () => file.click()],
      op && [
        op.dataset.action === 'stage' ? '暂存更改' : '取消暂存',
        op.dataset.action === 'stage' ? Plus : Minus,
        () => op.click(),
      ],
      '-',
      ['引用到当前对话', AtSign, () => reference(path)],
      ['复制相对路径', Clipboard, () => copy(path)],
      ['复制完整路径', Copy, () => copy(dir.includes('\\') ? full.replaceAll('/', '\\') : full)],
      ['刷新项目资源', RefreshCw, inspector],
    ]);
  }
  if (host?.task) {
    const text = article?.querySelector('.body')?.innerText;
    return menu([
      selection && ['复制所选内容', Clipboard, () => copy(selection)],
      text && ['复制消息', Copy, () => copy(text)],
      text && [
        '引用到输入框',
        AtSign,
        () => {
          const input = $('#prompt');
          input.setRangeText(
            '> ' + text.replaceAll('\n', '\n> ') + '\n',
            input.selectionStart,
            input.selectionEnd,
            'end',
          );
          input.oninput();
          input.focus();
        },
      ],
      '-',
      ['左右拆分对话', Columns2, () => openSplit()],
      !jobs.has(route) && ['归档并继续', Archive, () => runLocal('archive')],
      ['归档历史', History, () => runLocal('history')],
    ]);
  }
  menu([
    ['新对话', MessageSquarePlus, () => newChat(), 'Ctrl N'],
    ['打开项目', FolderOpen, async () => startIn(await pickProject(), lastAgent), 'Ctrl O'],
    ['任务看板', Columns3, openBoard],
    ['Agent 设置', Settings, () => settingsDialog()],
  ]);
});
function confirmRemoval() {
  if (ide.hasDrafts(chat.dir)) return ide.listDrafts();
  const id = route;
  dialog(
    '删除本地对话？',
    `<p>将一并删除「${esc(chat.title)}」的所有阶段归档和问题，无法撤销。原生 CLI 历史与项目文件会保留。</p><button class="btn danger" data-action="delete" data-id="${esc(id)}">确认删除</button>`,
  );
}
function dialog(title, content) {
  modal.innerHTML = `<div class="row"><h2>${title}</h2><div class="grow"></div>${button('cancel', X, '关闭')}</div>${content}`;
  if (!modal.open) modal.showModal();
}
function showCommands() {
  dismissMenu();
  const entries = [
    ['新建对话', () => newChat(lastAgent, route === 'home' ? idea : ''), 'Ctrl N'],
    ['打开项目', async () => startIn(await pickProject(), lastAgent), 'Ctrl O'],
    ...[...document.querySelectorAll('.rail-tool:not(:disabled)')].map((b) => [
      b.getAttribute('aria-label'),
      () => b.click(),
      b.title.split(' · ')[1],
    ]),
    ['外观与主题', () => settingsDialog('appearance')],
    ['检查版本更新', () => settingsDialog('updates')],
  ];
  if (chat)
    entries.unshift(
      ['快速打开文件', () => ide.search('file'), 'Ctrl P'],
      ['查找符号', () => ide.search('symbol'), 'Ctrl Shift O'],
      ['新建隔离任务 · Git Worktree', () => isolatedTask(chat, drafts.get(chat.id))],
      ['归档并继续', () => runLocal('archive'), '/archive'],
      ['查看归档历史', () => runLocal('history'), '/history'],
      ['Token 用量与任务提醒', () => showUsage(chat, invoke, dialog)],
    );
  commandPalette(modal, dialog, [...entries, ...rails.commands()], (fn) => guard(fn)());
}
document.addEventListener(
  'keydown',
  (e) => {
    if (
      !modal.open &&
      !e.isComposing &&
      (e.ctrlKey || e.metaKey) &&
      e.shiftKey &&
      e.key.toLowerCase() === 'p'
    ) {
      e.preventDefault();
      e.stopPropagation();
      showCommands();
    }
  },
  true,
);
async function settingsDialog(preferred = chat?.agent || lastAgent) {
  const data = await invoke('settings_get');
  const cfg = data.settings;
  const pages = { ...names, appearance: '外观', tools: '任务与插件', updates: '版本更新' };
  const form = document.createElement('form');
  form.id = 'settings-form';
  const q = (s) => form.querySelector(s);
  const label = (id) =>
    names[id]
      ? logo(id, 17)
      : icon({ appearance: Palette, tools: Puzzle, updates: Download }[id], 16);
  const providers = Object.entries(names)
    .map(([id, name]) => {
      const value = cfg.providers[id];
      const state = agentStatus.find((x) => x.id === id);
      const path = state?.path || '未找到 CLI，请选择本机可执行文件';
      return `<section data-page="${id}" hidden>
      <div class="pref-heading row">${logo(id, 26)}<h2>${name}</h2><div class="grow"></div><label class="pref-enable">启用<input type="checkbox" data-provider-enabled="${id}" ${value.enabled ? 'checked' : ''}></label></div>
      <div class="probe-box"><div class="row"><span class="state" data-status-text="${id}"></span><div class="grow"></div><button type="button" class="btn" data-probe="${id}">${icon(RefreshCw, 13)}检测启动</button><button type="button" class="btn" data-connect="${id}">测试连接</button></div><code data-resolved="${id}">${esc(path)}</code><div class="connection-confirm" hidden>将使用下方模型在临时目录发送一次简短请求，可能消耗额度。<button class="btn" type="button">确认测试</button></div></div>
      <label class="pref-field" for="exe-${id}">CLI 路径</label>
      <div class="row"><input id="exe-${id}" data-provider-executable="${id}" placeholder="自动查找，或填写文件、目录的绝对路径" value="${esc(value.executable)}"><button type="button" class="btn" data-browse="${id}">${icon(FolderOpen, 14)}浏览</button><button type="button" class="ico" data-auto="${id}" title="恢复自动查找">${icon(RotateCcw, 15)}</button></div>
      <div class="pref-field row"><label for="default-${id}">默认模型</label><div class="grow"></div><button type="button" class="link" data-catalog="${id}">${icon(RefreshCw, 12)}刷新模型</button></div>
      <input list="models-${id}" id="default-${id}" maxlength="160" data-provider-model="${id}" value="${esc(value.default_model)}" placeholder="跟随 CLI，也可填写自定义模型 ID"><datalist id="models-${id}"></datalist>
      <div class="model-shortcuts" data-shortcuts="${id}"></div>
      <p>默认模型用于新任务和首次切换。当前对话可在输入框下方单独切换。</p>
      <p class="pref-note">检测启动只运行 --version，不验证账号或额度。${id === 'agy' ? '刷新模型会调用 agy models。' : '模型列表来自本机配置和常用选项。'}</p>
    </section>`;
    })
    .join('');
  form.innerHTML = `<nav><h2>设置</h2><h3>Agent 配置</h3>${Object.entries(pages)
    .map(
      ([id, name]) =>
        `${id === 'appearance' ? '<h3>工作区</h3>' : ''}<button type="button" data-pref="${id}">${label(id)}${name}${names[id] ? `<i data-dot="${id}"></i>` : ''}</button>`,
    )
    .join('')}<div class="grow"></div><small>TernDock · ${version}</small></nav>
    <div class="pref-main">${providers}${appearancePage(icon)}
    <section data-page="tools" hidden><h2>任务与插件</h2><label class="pref-enable">自动接入任务 MCP<input id="task-mcp" type="checkbox" ${cfg.task_mcp !== false ? 'checked' : ''}></label>
    <p>Codex 和 Claude Code 可以更新当前任务、提出问题和读取回答。Antigravity 使用原生会话。此设置不会修改 CLI 的全局配置。</p>
    <label class="pref-enable">任务完成后自动归档<input id="auto-archive" type="checkbox" ${cfg.auto_archive !== false ? 'checked' : ''}></label>
    <p>标记完成时保存本地摘要和原始对话，不调用模型。普通回复结束不会触发。</p>
    <label class="pref-enable">自动归档时保存 Git 快照<input id="archive-git" type="checkbox" ${cfg.archive_git !== false ? 'checked' : ''}></label>
    <p>可能包含同一目录下其他任务的修改。手动归档可单独选择。</p>
    <h3>本地数据</h3>
    <div class="row"><strong>备份工作区</strong><div class="grow"></div><button class="btn" type="button" id="backup-workspace">选择保存位置</button></div>
    <p>导出对话、问题、归档与已保存的设置，不包含项目文件、未发送草稿和插件文件。备份未加密，请妥善保管。</p><code id="backup-result" role="status"></code>
    <h3>插件</h3><code>${esc(data.plugin_root)}</code><p>右键工具栏中的插件图标可调整位置。外部插件支持文本面板和快捷指令，不会执行第三方命令。</p>
    ${data.plugins.map((p) => `<label class="pref-enable">${p.kind === 'builtin' ? '内置 · ' : ''}${esc(p.name)} · ${esc(p.version)}<small class="plugin-place">${rails.positionLabel(p)}</small><input type="checkbox" data-plugin="${esc(p.id)}" ${p.enabled ? 'checked' : ''}></label><p>${esc(p.description)}</p>`).join('') || '<p>尚未发现插件。</p>'}</section>
    <section data-page="updates" hidden><h2>版本更新</h2><p>当前版本 ${version} · GitHub Releases</p><p>仅官方仓库支持签名更新。确认后才会下载，校验通过再安装并重启。Linux deb 请手动升级。</p><label class="pref-enable">启动时检查更新<input type="checkbox" id="auto-update" ${cfg.auto_update ? 'checked' : ''}></label><label class="pref-field" for="update-repo">更新仓库</label><input id="update-repo" value="${esc(cfg.update_repo)}"><label class="pref-field" for="update-channel">更新通道</label><select id="update-channel"><option value="stable">稳定版</option><option value="beta">含测试版</option></select><div class="pref-field row"><button type="button" class="btn" data-action="update-check">${icon(Download, 14)}检查更新</button><span id="update-result"></span></div></section></div>
    <footer class="row"><span role="status" id="pref-result"></span><div class="grow"></div><button type="button" class="btn" data-action="cancel">取消</button><button class="btn primary" type="submit">${icon(Check, 15)}保存设置</button></footer>`;
  modal.replaceChildren(form);
  const readAppearance = bindAppearance(form, modal);
  const feedback = q('#pref-result');
  const show = (id) => {
    for (const el of form.querySelectorAll('[data-page]')) el.hidden = el.dataset.page !== id;
    for (const el of form.querySelectorAll('[data-pref]'))
      el.classList.toggle('on', el.dataset.pref === id);
    q('.pref-main').scrollTop = 0;
  };
  q('#update-channel').value = cfg.update_channel;
  for (const b of form.querySelectorAll('[data-pref]')) b.onclick = () => show(b.dataset.pref);
  const backup = q('#backup-workspace');
  backup.onclick = async () => {
    const result = q('#backup-result');
    backup.disabled = true;
    try {
      const folder = await open({ directory: true, multiple: false, title: '选择工作区备份位置' });
      if (!folder) return;
      result.textContent = '正在备份并校验…';
      result.textContent = '已备份 · ' + (await invoke('backup_workspace', { folder }));
    } catch (e) {
      result.textContent = '备份失败 · ' + String(e);
    } finally {
      backup.disabled = false;
    }
  };
  const lists = structuredClone(modelLists);
  for (const id of Object.keys(names)) {
    const path = q('#exe-' + id),
      enabled = q('[data-provider-enabled="' + id + '"]'),
      model = q('#default-' + id);
    const status = q('[data-status-text="' + id + '"]'),
      info = q('[data-resolved="' + id + '"]'),
      dot = q('[data-dot="' + id + '"]');
    const initial = agentStatus.find((x) => x.id === id);
    const connect = q('[data-connect="' + id + '"]');
    const confirm = connect.closest('.probe-box').querySelector('.connection-confirm');
    let epoch = 0;
    const mark = (text, ok = false) => {
      status.textContent = enabled.checked ? text : '已停用';
      status.className = dot.className = !enabled.checked ? 'muted' : ok ? 'ok' : 'waiting';
    };
    const reset = () => {
      epoch++;
      confirm.hidden = true;
      connect.disabled = !enabled.checked;
      const original = path.value.trim() === cfg.providers[id].executable;
      info.textContent = original
        ? initial?.path || '未找到 CLI，请选择可执行文件'
        : path.value.trim() || '将从系统路径自动查找';
      const last = original && initial?.found && health.get(id);
      mark(
        last?.detail ||
          (original
            ? initial?.found
              ? '已定位 · 尚未测试'
              : '未找到 CLI'
            : '路径已修改 · 请检测'),
        !!last?.ok,
      );
      if (last?.path) info.textContent = last.path;
    };
    enabled.onchange = path.oninput = reset;
    reset();
    const renderModels = () => {
      q('#models-' + id).innerHTML = lists[id]
        .map((m) => `<option value="${esc(m)}"></option>`)
        .join('');
      const chips = q('[data-shortcuts="' + id + '"]');
      chips.innerHTML = ['', ...lists[id]]
        .map(
          (m) =>
            `<button type="button" title="${esc(m)}" class="${model.value === m ? 'on' : ''}">${esc(m || '跟随 CLI')}</button>`,
        )
        .join('');
      for (const b of chips.children)
        b.onclick = () => {
          model.value = b.title;
          reset();
          renderModels();
        };
    };
    connect.onclick = () => {
      confirm.hidden = !confirm.hidden;
    };
    confirm.querySelector('button').onclick = async () => {
      const token = ++epoch;
      confirm.hidden = true;
      connect.disabled = true;
      mark('正在测试连接…');
      const chosen = model.value.trim();
      const custom = path.value.trim();
      try {
        await invoke('test_connection', { provider: id, executable: custom, model: chosen });
        if (token !== epoch) return;
        const detail = '连接成功 · ' + (chosen || '默认模型');
        mark(detail, true);
        if (custom === cfg.providers[id].executable)
          health.set(id, { label: '连接成功', detail, ok: true });
      } catch (e) {
        if (token !== epoch) return;
        mark(diagnose(e));
        info.textContent = String(e).slice(0, 650);
        if (custom === cfg.providers[id].executable)
          health.set(id, { label: '连接失败', detail: diagnose(e), ok: false });
      } finally {
        connect.disabled = !enabled.checked;
      }
    };
    model.oninput = () => {
      reset();
      renderModels();
    };
    renderModels();
    q('[data-browse="' + id + '"]').onclick = async () => {
      try {
        const file = await open({
          multiple: false,
          directory: false,
          title: '选择 ' + names[id] + ' CLI',
        });
        if (file) {
          path.value = file;
          reset();
        }
      } catch (e) {
        feedback.textContent = String(e);
      }
    };
    q('[data-auto="' + id + '"]').onclick = () => {
      path.value = '';
      reset();
    };
    for (const btn of [q('[data-probe="' + id + '"]'), q('[data-catalog="' + id + '"]')]) {
      btn.onclick = async () => {
        const token = ++epoch;
        btn.disabled = true;
        feedback.textContent = '';
        const catalog = !!btn.dataset.catalog;
        mark(catalog ? '正在读取模型…' : '正在检测…');
        try {
          const result =
            catalog && id !== 'agy'
              ? { models: await invoke('models', { provider: id }) }
              : await invoke('probe_agent', { provider: id, executable: path.value, catalog });
          if (token !== epoch) return;
          if (result.path) info.textContent = result.path;
          if (catalog) {
            if (!result.models.length) throw Error('未发现模型目录，可以直接填写模型 ID');
            lists[id] = result.models;
            renderModels();
            mark('已读取 ' + lists[id].length + ' 个模型', true);
          } else {
            mark('启动正常 · ' + result.version, true);
            if (path.value.trim() === cfg.providers[id].executable && !health.has(id))
              health.set(id, {
                label: '启动正常',
                detail: '启动正常 · ' + result.version + ' · 账号未验证',
                path: result.path,
                ok: true,
              });
          }
        } catch (e) {
          if (token === epoch) {
            mark(catalog ? '读取失败' : '启动失败');
            info.textContent = String(e);
          }
        } finally {
          btn.disabled = false;
        }
      };
    }
  }
  // Keep the live conversation and its scroll/focus intact on appearance-only saves.
  const otherFields = () =>
    JSON.stringify(
      [...form.querySelectorAll('input:not([type=radio]),select')].map((el) =>
        el.type === 'checkbox' ? el.checked : el.value,
      ),
    );
  const initialFields = otherFields();
  const initialAppearance = JSON.stringify(readAppearance());
  form.hasUnsavedChanges = () =>
    initialFields !== otherFields() ||
    initialAppearance !== JSON.stringify(readAppearance()) ||
    initialLists !== JSON.stringify(lists);
  for (const control of [q('#update-channel'), q('#update-repo')])
    control.addEventListener('input', () => {
      q('#update-result').textContent = '';
    });
  const initialLists = JSON.stringify(lists);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const save = q('[type=submit]');
    if (save.disabled) return;
    save.disabled = true;
    try {
      const next = structuredClone(cfg);
      next.appearance = readAppearance();
      if (
        initialFields === otherFields() &&
        JSON.stringify(lists) === initialLists &&
        (next.appearance.theme !== cfg.appearance?.theme ||
          next.appearance.accent !== cfg.appearance?.accent)
      ) {
        await invoke('appearance_save', { appearance: next.appearance });
        setAppearance(next.appearance);
        modal.close();
        notify('外观已保存');
        return;
      }
      next.auto_update = q('#auto-update').checked;
      next.task_mcp = q('#task-mcp').checked;
      next.auto_archive = q('#auto-archive').checked;
      next.archive_git = q('#archive-git').checked;
      next.update_channel = q('#update-channel').value;
      next.update_repo = q('#update-repo').value.trim();
      if (!/^[\w.-]+\/[\w.-]+$/.test(next.update_repo)) {
        show('updates');
        throw Error('请填写 组织/仓库');
      }
      next.git_history = q('[data-plugin="git-history"]')?.checked ?? true;
      next.enabled_plugins = [
        ...form.querySelectorAll('[data-plugin]:checked:not([data-plugin="git-history"])'),
      ].map((el) => el.dataset.plugin);
      for (const id of Object.keys(names)) {
        const value = next.providers[id];
        value.enabled = q('[data-provider-enabled="' + id + '"]').checked;
        value.executable = q('#exe-' + id).value.trim();
        value.default_model = q('#default-' + id).value.trim();
        if (value.default_model && !/^(?!-)[A-Za-z0-9_.\/:@+\[\]-]+$/.test(value.default_model)) {
          show(id);
          throw Error('请检查默认模型 ID');
        }
      }
      await invoke('settings_save', { settings: next });
      setAppearance(next.appearance);
      for (const id of Object.keys(names)) {
        if (cfg.providers[id].executable !== next.providers[id].executable) health.delete(id);
        if (cfg.providers[id].default_model !== next.providers[id].default_model)
          delete homeModels[id];
        modelLists[id] = lists[id];
        if (id === 'agy') localStorage.setItem('agy-models', JSON.stringify(lists[id]));
      }
      modal.close();
      await loadPlugins();
      await go(route);
      notify('设置已保存');
    } catch (e) {
      feedback.textContent = String(e);
    } finally {
      save.disabled = false;
    }
  };
  show(Object.hasOwn(pages, preferred) ? preferred : 'codex');
  if (!modal.open) modal.showModal();
}
function offerInstall(result, tag) {
  const form = result.closest('form');
  const install = document.createElement('button');
  install.type = 'button';
  install.className = 'btn primary';
  install.textContent = '下载安装';
  const status = document.createElement('small');
  status.role = 'status';
  result.append(install, status);
  let confirmed = false;
  install.onclick = async () => {
    if (form.hasUnsavedChanges()) {
      status.textContent = '请先保存设置，再重新检查更新。';
      return;
    }
    if (
      ide.dirtyPaths().length ||
      jobs.size ||
      terminal.liveDirs().length ||
      drafts.failed.size ||
      archiving.size ||
      [...answerDrafts.values()].some(Boolean)
    ) {
      status.textContent = '请先保存文件和草稿、处理未发出的回答，并结束运行中的任务、归档和终端。';
      return;
    }
    if (!confirmed) {
      confirmed = true;
      install.textContent = '确认安装并重启';
      status.textContent = '将更新至 ' + tag + '，安装完成后应用会重启。';
      return;
    }
    const block = (e) => e.preventDefault();
    modal.addEventListener('cancel', block);
    form.inert = true;
    status.textContent = '正在检查安装包…';
    try {
      const progress = new Channel();
      progress.onmessage = ({ received, total, verified }) => {
        status.textContent = verified
          ? '签名已验证，正在安装…'
          : '正在下载 ' +
            (total
              ? Math.floor((100 * received) / total) + '%'
              : (received / 1048576).toFixed(1) + ' MiB');
      };
      await invoke('install_update', { tag, progress });
    } catch (e) {
      status.textContent = '更新未完成 · ' + String(e);
      install.textContent = '重新尝试';
      confirmed = false;
    } finally {
      form.inert = false;
      modal.removeEventListener('cancel', block);
    }
  };
}
async function checkLatestUpdate(startup) {
  const result = $('#update-result');
  if (!startup && !result) return;
  if (!startup) result.textContent = '检查中…';
  try {
    const repo = startup?.repo ?? $('#update-repo').value.trim();
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw Error('请填写 组织/仓库');
    const beta = (startup?.channel ?? $('#update-channel').value) === 'beta';
    const encodedRepo = repo
      .split('/')
      .map((part) => encodeURIComponent(part))
      .join('/');
    const response = await fetch(
      `https://api.github.com/repos/${encodedRepo}/releases${beta ? '' : '/latest'}`,
      { headers: { Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(12000) },
    );
    if (response.status === 404)
      throw Error(
        beta ? '未找到公开仓库或可用版本' : '暂无公开稳定版，请核对仓库或切换至含测试版通道',
      );
    if ([403, 429].includes(response.status)) throw Error('GitHub 访问受限，请稍后再试');
    if (!response.ok) throw Error('GitHub 暂时不可用');
    const payload = await response.json();
    if (
      !startup &&
      (repo !== $('#update-repo')?.value.trim() ||
        beta !== ($('#update-channel')?.value === 'beta'))
    )
      return;
    const release = beta
      ? payload
          .filter((r) => !r.draft && newerVersion(r.tag_name, '0.0.0-0'))
          .reduce((best, r) => (!best || newerVersion(r.tag_name, best.tag_name) ? r : best), null)
      : payload;
    if (!release?.tag_name) throw Error('没有找到发布版本');
    const newer = newerVersion(release.tag_name, version, beta);
    if (startup) {
      if (newer) notify('发现 ' + release.tag_name + '，打开设置 → 版本更新查看');
      return;
    }
    result.innerHTML = !newer
      ? '已是最新版本'
      : `<a href="https://github.com/${encodedRepo}/releases" target="_blank">发现 ${esc(release.tag_name)}，打开发布页${icon(ExternalLink, 12)}</a>`;
    if (
      newer &&
      repo === 'Xiao-Yang6666/TernDock' &&
      release.assets?.some((a) => a.name === 'latest.json')
    )
      offerInstall(result, release.tag_name);
  } catch (error) {
    if (!startup) result.textContent = String(error.message || error);
  }
}
document.addEventListener(
  'click',
  guard(async (e) => {
    const b = e.target.closest('[data-action]');
    if (!b) return;
    const { action, id, agent } = b.dataset;
    if (rails.handle(action)) return;
    switch (action) {
      case 'terminal':
        await terminal.toggle();
        break;
      case 'commands':
        showCommands();
        break;
      case 'quick-file':
        ide.search('file');
        break;
      case 'dirty-files':
        ide.listDrafts();
        break;
      case 'new-file':
        ide.create();
        break;
      case 'home':
        closeBoard();
        query = '';
        await go(action);
        break;
      case 'board':
        openBoard();
        break;
      case 'git-log':
        historyPlugin.toggle();
        break;
      case 'file-history':
        if (preview) historyPlugin.open({ path: preview.path, scope: 'HEAD' });
        break;
      case 'board-close':
        closeBoard();
        break;
      case 'refresh':
        failedArchives.clear();
        await invoke('refresh_agents');
        await go(route);
        await refreshConfiguredModels();
        notify('已更新工具状态');
        break;
      case 'chat':
        if (modal.open) modal.close();
        if (panel.contains(b)) {
          closeBoard();
          if (route === id) break;
        }
        if (preview && route === id) {
          closePreview();
          break;
        }
        await go(id);
        break;
      case 'close':
        await closeTab(id);
        break;
      case 'split':
        if (!peer.hidden) {
          mergePanes();
          chrome();
        } else await openSplit();
        break;
      case 'cancel':
        modal.close();
        break;
      case 'new':
      case 'quick':
        if (agent && !agents.includes(agent)) return settingsDialog(agent);
        newChat(agent || lastAgent, route === 'home' ? idea : '');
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
        if (action === 'retry' && !contexts.has(route)) conversation();
        $('#prompt').focus();
        break;
      case 'send':
        await send();
        break;
      case 'archive':
      case 'history':
        await runLocal(action);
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
      case 'settings':
        await settingsDialog(agent);
        break;

      case 'board-add':
        queueTask();
        break;
      case 'board-stop':
        await invoke('stop', { id });
        break;
      case 'update-check':
        await checkLatestUpdate();
        break;
      case 'usage':
        await showUsage(chat, invoke, dialog);
        break;
      case 'notes': {
        const c = await invoke('history', { id: route });
        if (c.id !== route) break;
        dialog(
          '任务约定',
          `<form id="task-notes"><p>在这里固定任务边界、关键决定与验证要求。已送达的 MCP 回答会自动加入。新会话或约定更新后，发送前可以预览或移除交接内容。${c.notes?.length > 8000 ? ' 当前约定已超过 8000 字符，请整理后保存。' : ''}</p><textarea maxlength="8000" aria-label="任务约定" placeholder="例如，只操作测试库，保留现有接口">${esc(c.notes || '')}</textarea><div class="row"><span role="alert"></span><div class="grow"></div><button type="button" class="btn" data-action="cancel">取消</button><button class="btn primary">保存约定</button></div></form>`,
        );
        const form = $('#task-notes');
        const save = form.querySelector('.primary');
        form.onsubmit = async (e) => {
          e.preventDefault();
          if (save.disabled) return;
          save.disabled = true;
          try {
            if (form.querySelector('textarea').value.length > 8000)
              throw Error('请精简至 8000 字符以内');
            await invoke('save_notes', {
              id: c.id,
              body: form.querySelector('textarea').value,
              revision: c.notes_revision || 0,
            });
            contexts.delete(c.id);
            // Keep the old composer inaccessible until its new handoff is displayed.
            if (route === c.id) await go(c.id);
            if (form.isConnected && modal.open) modal.close();
          } catch (e) {
            form.querySelector('[role=alert]').textContent = String(e);
          } finally {
            save.disabled = false;
          }
        };
        break;
      }
      case 'options':
        dialog(
          '对话选项',
          `<p>${esc(chat.dir)}</p><button class="path" data-action="notes">${icon(Clipboard)}任务约定</button><button class="path" data-action="archive">${icon(Archive)}归档并继续 <kbd>/archive</kbd></button>
          <button class="path" data-action="history">${icon(History)}归档历史 <kbd>/history</kbd></button>
          <button class="path" data-action="reset">${icon(RotateCcw)}重新建立 ${names[chat.agent]} 会话</button><p>保留对话记录，下次发送可编辑交接内容。</p><button class="path danger" data-action="remove">${icon(Trash2)}删除本地对话</button>`,
        );
        break;
      case 'reset':
        contexts.delete(route);
        await edit('reset', '');
        break;
      case 'remove':
        confirmRemoval();
        break;
      case 'delete':
        await edit('delete', '', id);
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
    if (!input.value.trim()) {
      input.focus();
      return;
    }
    await invoke('answer_question', { id: form.dataset.question, answer: input.value });
    answerDrafts.delete(form.dataset.question);
    await syncTasks();
    notify('已回答。等待中的 Agent 会收到回答，超时后随下一条消息补发。');
  })();
});
document.addEventListener(
  'keydown',
  guard(async (e) => {
    if (!modal.open && !e.defaultPrevented && e.key === 'Escape') {
      if (!panel.hidden) closeBoard();
      else if (historyPlugin.active()) historyPlugin.close();
      else if (terminal.active()) terminal.hide();
      else if (preview) closePreview();
    }
    if (
      modal.open ||
      e.defaultPrevented ||
      e.target.closest('.cm-editor') ||
      !(e.ctrlKey || e.metaKey)
    )
      return;
    if (e.shiftKey && e.key.toLowerCase() === 'g' && historyPlugin.enabled && chat) {
      e.preventDefault();
      historyPlugin.toggle();
      return;
    }
    if (e.key === '\\') {
      e.preventDefault();
      if (!peer.hidden) {
        mergePanes();
        chrome();
      } else await openSplit();
      return;
    }
    if (e.key === ',') {
      e.preventDefault();
      await settingsDialog();
      return;
    }
    if (e.key.toLowerCase() === 'k') {
      e.preventDefault();
      rails.choose('left', 'projects', true);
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
  await loadPlugins().catch(() => {});
  const previous = drafts.get('layout');
  await go('home');
  if (
    chat &&
    previous?.peer &&
    previous.peer !== route &&
    chats.some((c) => c.id === previous.peer)
  )
    await openSplit(previous.peer, previous.side);
  // Model discovery is local and deferred so opening the workspace is instant.
  refreshConfiguredModels();
})();
