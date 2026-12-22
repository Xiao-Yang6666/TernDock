import { esc } from './format.js';
import {
  GitFork,
  GitBranch,
  ListChecks,
  CodeXml,
  Search,
  BookOpen,
  SquareTerminal,
  Box,
  Bot,
  Puzzle,
  MessagesSquare,
  Columns3,
  FolderTree,
  MessageCircleQuestion,
  Settings,
  ArrowUpLeft,
  ArrowDownLeft,
  ArrowUpRight,
  ArrowDownRight,
  RotateCcw,
} from 'lucide';

const icons = {
  git: GitFork,
  review: ListChecks,
  code: CodeXml,
  search: Search,
  book: BookOpen,
  terminal: SquareTerminal,
  box: Box,
  bot: Bot,
  plugin: Puzzle,
};
const slots = {
  'left-top': ['左上', ArrowUpLeft],
  'left-bottom': ['左下', ArrowDownLeft],
  'right-top': ['右上', ArrowUpRight],
  'right-bottom': ['右下', ArrowDownRight],
};
const defaults = { left: 'projects', right: 'files' };
const key = (p) => 'sidebar-position:' + p.id;
const actionFor = (p) => (p.id === 'git-history' ? 'git-log' : 'plugin:' + p.id);
function supportsRail(p) {
  return (
    p.id === 'git-history' ||
    (p.kind === 'prompts' && p.capabilities.includes('composer')) ||
    (p.kind === 'panel' && p.sidebar)
  );
}
function placement(p) {
  const bar = p.sidebar || {};
  const side = bar.side === 'left' ? 'left' : 'right';
  const group = bar.group === 'top' ? 'top' : 'bottom';
  const override = localStorage.getItem(key(p));
  const slot = Object.hasOwn(slots, override) ? override : side + '-' + group;
  return {
    slot,
    side: slot.split('-')[0],
    order: Number.isInteger(bar.order) ? bar.order : 0,
    glyph: Object.hasOwn(icons, bar.icon) ? icons[bar.icon] : Puzzle,
  };
}

export function installRails({
  icon,
  getChat,
  insert,
  toggle,
  showInspector,
  showQuestions,
  showSearch,
}) {
  const work = document.querySelector('#workspace');
  const selected = { ...defaults };
  const groups = [...document.querySelectorAll('.tool-rail [data-slot]')];
  let plugins = [],
    chats = [],
    gitEnabled = false;
  const pluginFor = (action) => plugins.find((p) => actionFor(p) === action);
  const positionLabel = (p) => (supportsRail(p) ? slots[placement(p).slot][0] : '无侧栏入口');

  function tool(id, label, glyph, shortcut = '', count = 0, disabled = false) {
    const hint = label + (disabled ? ' · 请先打开对话' : shortcut ? ' · ' + shortcut : '');
    const badge = count ? '<em>' + (count > 99 ? '99+' : count) + '</em>' : '';
    return `<button type="button" class="rail-tool" data-action="${esc(id)}" title="${esc(hint)}"
      aria-label="${esc(label)}" aria-pressed="false" ${disabled ? 'disabled' : ''}>${icon(glyph, 18)}${badge}</button>`;
  }

  function sync() {
    const active = new Set();
    for (const side of ['left', 'right']) {
      if (!work.classList.contains(side + '-off')) active.add(selected[side]);
    }
    for (const [id, cls] of [
      ['git-log', 'with-git'],
      ['terminal', 'with-terminal'],
      ['board', 'with-board'],
    ]) {
      if (document.body.classList.contains(cls)) active.add(id);
    }
    for (const el of document.querySelectorAll('.rail-tool')) {
      const pressed = String(active.has(el.dataset.action));
      if (el.ariaPressed !== pressed) el.ariaPressed = pressed;
    }
  }
  new MutationObserver(sync).observe(document.body, {
    attributes: true,
    attributeFilter: ['class'],
  });

  function configure(list) {
    plugins = list
      .filter((p) => p.enabled && supportsRail(p))
      .sort((a, b) => placement(a).order - placement(b).order || a.name.localeCompare(b.name));
    for (const side of ['left', 'right']) {
      const action = selected[side];
      if (!action.startsWith('plugin:')) continue;
      const p = pluginFor(action);
      setPanel(side, p && placement(p).side === side ? action : defaults[side]);
    }
  }

  function render(nextChats, historyEnabled) {
    chats = nextChats;
    gitEnabled = historyEnabled;
    const c = getChat();
    // The search results belong to one project. Never show stale hits or an empty tool window.
    if (selected.left === 'find' && (!c || !document.getElementById('find-input'))) {
      setPanel('left', 'projects');
    }
    if (!c && selected.right === 'changes') setPanel('right', 'files');
    const parts = {
      'left-top':
        tool('projects', '项目与对话', MessagesSquare, 'Ctrl B') +
        tool('find', '项目搜索', Search, 'Ctrl Shift F', 0, !c) +
        tool(
          'board',
          '任务看板',
          Columns3,
          'Ctrl Shift B',
          chats.filter((t) => t.status !== 'done').length,
        ),
      'left-bottom': tool('terminal', '集成终端', SquareTerminal, 'Ctrl `', 0, !c),
      'right-top':
        tool('files', c ? '项目文件' : '工作区概览', FolderTree, 'Ctrl Alt B') +
        tool('changes', 'Git 更改', GitBranch, '', 0, !c) +
        tool(
          'inbox',
          '待确认问题',
          MessageCircleQuestion,
          '',
          chats.reduce((n, t) => n + (t.pending || 0), 0),
        ),
      'right-bottom': '',
    };
    for (const p of plugins) {
      const { slot, glyph } = placement(p);
      if (p.id === 'git-history') {
        if (gitEnabled) parts[slot] += tool('git-log', 'Git 提交图', glyph, 'Ctrl Shift G', 0, !c);
      } else parts[slot] += tool(actionFor(p), p.name, glyph);
    }
    parts['left-bottom'] += tool('settings', 'Agent 设置与插件', Settings, 'Ctrl ,');
    for (const group of groups) {
      const html = parts[group.dataset.slot];
      if (group.renderedTools === html) continue;
      const focused =
        group.contains(document.activeElement) && document.activeElement.dataset.action;
      group.innerHTML = html;
      group.renderedTools = html;
      if (focused)
        [...group.children]
          .find((b) => b.dataset.action === focused)
          ?.focus({ preventScroll: true });
    }
    sync();
  }

  function setPanel(side, id) {
    const sidebar = document.getElementById(side);
    const panel = document.getElementById(side + '-plugin');
    const p = pluginFor(id);
    const titles = {
      projects: '项目与对话',
      find: '项目搜索',
      files: '项目工具',
      changes: 'Git 更改',
      inbox: '待确认问题',
    };
    selected[side] = id;
    sidebar.dataset.panel = id;
    sidebar.setAttribute('aria-label', p?.name || titles[id]);
    panel.hidden = !p;
    panel.replaceChildren();
    if (p) {
      const prompts = p.capabilities.includes('composer') ? p.prompts || [] : [];
      panel.innerHTML = `<div class="side-title">${icon(placement(p).glyph, 15)}<strong title="${esc(p.name)}">${esc(p.name)}</strong></div>
        <div class="plugin-body"><p>${esc(p.sidebar?.content || p.description)}</p>
        ${prompts.map((v, i) => `<button data-insert="${i}">${icon(ArrowUpLeft, 14)}<span>${esc(v)}</span></button>`).join('')}
        ${prompts.length ? '<small>点击插入当前草稿，确认后发送。</small>' : ''}</div>`;
      for (const btn of panel.querySelectorAll('[data-insert]')) {
        btn.onclick = () => insert(prompts[Number(btn.dataset.insert)]);
      }
    }
    if (side === 'right') {
      document.getElementById('inspector').hidden = !!p || id === 'inbox';
      document.getElementById('inbox-pane').hidden = id !== 'inbox';
      if (id === 'inbox') showQuestions();
      if (id === 'changes' || id === 'files') showInspector();
    }
  }

  function choose(side, id, force = false) {
    if (!force && selected[side] === id && !work.classList.contains(side + '-off'))
      return toggle(side);
    setPanel(side, id);
    toggle(side, true);
  }

  function handle(action) {
    if (action === 'projects') choose('left', action);
    else if (action === 'find') {
      const input = document.getElementById('find-input');
      if (!input) showSearch('text');
      else {
        choose('left', 'find');
        if (!work.classList.contains('left-off')) input.focus();
      }
    } else if (['files', 'changes', 'inbox'].includes(action)) choose('right', action);
    else if (action?.startsWith('plugin:')) {
      const p = pluginFor(action);
      if (p) choose(placement(p).side, action);
    } else return false;
    return true;
  }

  function placementMenu(action) {
    const p = pluginFor(action);
    if (!p) return [];
    const before = placement(p);
    const move = (slot) => {
      if (slot) localStorage.setItem(key(p), slot);
      else localStorage.removeItem(key(p));
      const after = placement(p);
      if (before.side !== after.side && selected[before.side] === action) {
        const visible = !work.classList.contains(before.side + '-off');
        setPanel(before.side, defaults[before.side]);
        if (visible) choose(after.side, action, true);
      }
      render(chats, gitEnabled);
    };
    const items = Object.entries(slots)
      .filter(([slot]) => slot !== before.slot)
      .map(([slot, [name, glyph]]) => ['移至' + name, glyph, () => move(slot)]);
    if (localStorage.getItem(key(p))) items.push(['恢复插件默认位置', RotateCcw, () => move(null)]);
    return [...items, '-'];
  }
  function commands() {
    return plugins.flatMap((p) =>
      p.id === 'git-history' || !p.capabilities.includes('composer')
        ? []
        : (p.prompts || []).map((text) => [p.name + ' · ' + text, () => insert(text), '插入草稿']),
    );
  }
  return {
    commands,
    configure,
    render,
    sync,
    handle,
    choose,
    selected,
    placementMenu,
    positionLabel,
  };
}
