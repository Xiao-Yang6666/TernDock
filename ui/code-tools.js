import { basicSetup } from 'codemirror';
import { EditorView, keymap } from '@codemirror/view';
import { indentWithTab } from '@codemirror/commands';
import { Compartment } from '@codemirror/state';
import { isDark } from './theme.js';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { javascript } from '@codemirror/lang-javascript';
import { java } from '@codemirror/lang-java';
import { rust } from '@codemirror/lang-rust';
import { go } from '@codemirror/lang-go';
import { python } from '@codemirror/lang-python';
import { cpp } from '@codemirror/lang-cpp';
import { html } from '@codemirror/lang-html';
import { css } from '@codemirror/lang-css';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { sql } from '@codemirror/lang-sql';

import { FileCode2, ArrowUpLeft, Pencil, X, AtSign, Braces } from 'lucide';
import { esc } from './format.js';
const $ = (s) => document.querySelector(s);
const highlight = syntaxHighlighting(
  HighlightStyle.define([
    { tag: [tags.keyword, tags.modifier, tags.operatorKeyword], color: 'var(--keyword)' },
    { tag: [tags.string, tags.character, tags.inserted], color: 'var(--string)' },
    { tag: [tags.number, tags.bool, tags.atom, tags.constant(tags.name)], color: 'var(--number)' },
    { tag: [tags.comment, tags.meta], color: 'var(--subtle)', fontStyle: 'italic' },
    {
      tag: [tags.propertyName, tags.function(tags.variableName), tags.macroName],
      color: 'var(--property)',
    },
    {
      tag: [tags.className, tags.typeName, tags.tagName, tags.attributeName],
      color: 'var(--cyan)',
    },
    { tag: [tags.regexp, tags.escape, tags.annotation], color: 'var(--orange)' },
    { tag: [tags.invalid, tags.deleted], color: 'var(--error)' },
    { tag: [tags.strong, tags.heading], fontWeight: 'bold' },
    { tag: tags.emphasis, fontStyle: 'italic' },
    { tag: tags.link, color: 'var(--blue)', textDecoration: 'underline' },
  ]),
);
const languages = {
  js: javascript,
  mjs: javascript,
  cjs: javascript,
  jsx: () => javascript({ jsx: true }),
  ts: () => javascript({ typescript: true }),
  tsx: () => javascript({ typescript: true, jsx: true }),
  java,
  rust,
  rs: rust,
  go,
  py: python,
  cpp,
  c: cpp,
  h: cpp,
  hpp: cpp,
  html,
  css,
  json,
  md: markdown,
  markdown,
  sql,
};
const key = (c, path) => JSON.stringify([c.dir, path]);
export function codeTools({
  invoke,
  goChat,
  getChat,
  open,
  showLeft,
  refresh,
  notify,
  dialog,
  icon,
  insert,
}) {
  let current,
    seq = 0,
    searchDir = '',
    timer,
    mode = 'text',
    lastQuery = '',
    results = [],
    saving = false;
  const editorTheme = new Compartment();
  const palette = () => EditorView.darkTheme.of(isDark());
  window.addEventListener('terndock-theme', () => {
    current?.editor.dispatch({ effects: editorTheme.reconfigure(palette()) });
  });
  const unsaved = new Map();
  const panel = $('#find-panel');
  const host = $('#preview');
  const modal = $('#modal');
  const session = () => getChat();
  const badge = () => {
    const b = $('#dirty-files');
    if (!b) return;
    b.hidden = !unsaved.size;
    b.textContent = unsaved.size + ' 个文件未保存';
  };
  function sync() {
    badge();
    if (searchDir !== (session()?.dir || '')) {
      ++seq;
      clearTimeout(timer);
      results = [];
      lastQuery = '';
      panel.replaceChildren();
      searchDir = session()?.dir || '';
    }
  }
  function unmount() {
    if (current) {
      current.editor.destroy();
      current = null;
    }
  }
  function paint(doc) {
    if (current?.doc === doc) {
      $('#save-code').disabled = !doc.dirty || saving;
      $('#editor-status').textContent = doc.error || (doc.dirty ? '未保存' : '已保存');
      $('#editor-status').title = doc.error || '';
      $('#editor-status').classList.toggle('danger', !!doc.error);
      $('#code-return').textContent = doc.dirty ? '放弃修改' : '预览';
      $('#preview .preview-bar').classList.toggle('dirty', doc.dirty);
    }
    badge();
  }
  async function save(doc = current?.doc) {
    if (!doc?.dirty || saving) return;
    saving = true;
    doc.error = '';
    paint(doc);
    const content = doc.value;
    try {
      await invoke('ide_save', {
        id: doc.id,
        edit: { path: doc.path, original: doc.original, bom: doc.bom, content },
      });
      doc.original = content;
      doc.dirty = doc.value !== content;
      if (!doc.dirty) unsaved.delete(doc.key);
      if (session()?.dir === doc.dir) refresh();
      notify('已保存 · ' + doc.path);
    } catch (e) {
      doc.error = String(e);
      notify(doc.error);
    } finally {
      saving = false;
      paint(doc);
      if (current && current.doc !== doc) paint(current.doc);
    }
  }
  function goLine(n, column = 0, length = 0) {
    if (!current) return;
    const { editor } = current;
    const line = editor.state.doc.line(Math.min(editor.state.doc.lines, Math.max(1, n)));
    const anchor = Math.min(line.to, line.from + column);
    editor.dispatch({
      selection: { anchor, head: Math.min(line.to, anchor + length) },
      effects: EditorView.scrollIntoView(anchor, { y: 'center' }),
    });
    editor.focus();
  }
  function askLine() {
    if (!current) return;
    dialog(
      '跳转到行',
      `<form id="jump-line" class="row"><input type="number" min="1" max="${current.editor.state.doc.lines}" required placeholder="行号"><button class="btn primary">跳转</button></form>`,
    );
    $('#jump-line input').focus();
    $('#jump-line').onsubmit = (e) => {
      e.preventDefault();
      const n = Number($('#jump-line input').value);
      modal.close();
      goLine(n);
    };
  }
  function symbolAtCursor() {
    if (!current) return '';
    const state = current.editor.state;
    const range = state.selection.main;
    const word = range.empty ? state.wordAt(range.head) : range;
    return word ? state.sliceDoc(word.from, word.to) : '';
  }
  function edit(c, path, result, location = {}) {
    const id = key(c, path);
    const doc = unsaved.get(id) || {
      key: id,
      id: c.id,
      path,
      dir: c.dir,
      value: result.content,
      original: result.content,
      bom: !!result.bom,
      dirty: false,
    };
    doc.id = c.id;
    if (doc.original !== result.content || doc.bom !== !!result.bom)
      doc.error = '磁盘文件已变化，保存前请核对修改。';
    const reader = $('#reader');
    reader.classList.add('editing');
    reader.innerHTML = `<div id="code-mount"></div><div class="code-footer row"><span id="editor-status"></span><div class="grow"></div><button id="line-jump" title="跳转到行 · Ctrl G"></button><span>${doc.bom ? 'UTF-8 BOM' : 'UTF-8'} · ${doc.value.includes('\r\n') ? 'CRLF' : 'LF'}</span></div>`;
    const bar = host.querySelector('.preview-bar');
    bar.innerHTML = `${icon(FileCode2, 15)}<strong class="file-label" title="${esc(path)}">${esc(path)}</strong><div class="grow"></div><button class="ico" id="code-definition" title="查找符号定义 · F12">${icon(Braces, 15)}</button><button class="ico" id="code-quote" title="将所选代码或行号引用到对话">${icon(AtSign, 15)}</button><button id="code-return" class="btn"></button><button id="save-code" class="btn primary" title="保存 · Ctrl S">保存</button><button class="ico" data-action="preview-close" title="收起编辑器并保留草稿">${icon(X, 15)}</button>`;
    const lang = languages[path.split('.').pop().toLowerCase()];
    const sep = doc.value.includes('\r\n') ? '\r\n' : '\n';
    const updateLine = (view) => {
      const pos = view.state.selection.main.head;
      const line = view.state.doc.lineAt(pos);
      $('#line-jump').textContent = `行 ${line.number}，列 ${pos - line.from + 1}`;
    };
    const editor = new EditorView({
      parent: $('#code-mount'),
      doc: doc.value,
      extensions: [
        keymap.of([indentWithTab]),
        basicSetup,
        highlight,
        editorTheme.of(palette()),
        ...(typeof lang === 'function' &&
        Object.hasOwn(languages, path.split('.').pop().toLowerCase())
          ? [lang()]
          : []),
        EditorView.contentAttributes.of({ 'aria-label': '代码编辑器', spellcheck: 'false' }),
        EditorView.updateListener.of((update) => {
          if (!update.view.dom.isConnected) return;
          if (update.docChanged) {
            doc.value = update.state.doc.toString().replace(/\n/g, sep);
            doc.dirty = doc.value !== doc.original;
            if (doc.dirty) unsaved.set(id, doc);
            else unsaved.delete(id);
            paint(doc);
          }
          if (update.selectionSet || update.docChanged) {
            doc.cursor = update.state.selection.main.head;
            updateLine(update.view);
          }
        }),
      ],
    });
    current = { doc, editor };
    updateLine(editor);
    paint(doc);
    $('#save-code').onclick = () => save(doc);
    $('#code-definition').onclick = () => search('symbol', symbolAtCursor());
    $('#code-quote').onclick = () => {
      const range = editor.state.selection.main;
      const from = editor.state.doc.lineAt(range.from).number;
      const to = editor.state.doc.lineAt(Math.max(range.from, range.to - 1)).number;
      const text = editor.state.sliceDoc(range.from, range.to);
      insert(
        '`' +
          path +
          ':' +
          from +
          (from !== to ? '-' + to : '') +
          '` ' +
          (text ? '\n```\n' + text + '\n```\n' : ''),
      );
    };
    $('#code-return').onclick = () => {
      const reset = () => {
        unsaved.delete(id);
        badge();
        open(c, path, { preview: true });
      };
      if (!doc.dirty) return reset();
      if (saving) return;
      dialog(
        '放弃未保存的修改？',
        `<p>${esc(path)}</p><div class="row"><div class="grow"></div><button class="btn" data-action="cancel">取消</button><button class="btn danger" id="discard-code">放弃并重新读取</button></div>`,
      );
      $('#discard-code').onclick = () => {
        modal.close();
        reset();
      };
    };
    $('#line-jump').onclick = askLine;
    if (location.line) goLine(location.line, location.column, location.length);
    else {
      editor.dispatch({
        selection: { anchor: Math.min(doc.cursor || 0, editor.state.doc.length) },
        scrollIntoView: true,
      });
      editor.focus();
    }
  }
  function attach(c, path, result, location) {
    if (
      result.image ||
      result.binary ||
      result.truncated ||
      result.content === undefined ||
      result.content.split('\n', 10001).length > 10000
    )
      return false;
    if (location.edit || (!location.preview && unsaved.has(key(c, path)))) {
      edit(c, path, result, location);
      return true;
    }
    const btn = document.createElement('button');
    btn.className = 'ico';
    btn.id = 'edit-code';
    btn.title = '编辑文件';
    btn.innerHTML = icon(Pencil, 15);
    btn.onclick = () => edit(c, path, result);
    host.querySelector('[data-action=reference]').before(btn);
    return false;
  }
  function create(folder = '') {
    const c = session();
    if (!c) return;
    dialog(
      '新建文件',
      `<form id="create-code"><p>输入当前项目内的路径，父目录需已存在。</p><input aria-label="文件路径" required placeholder="src/example.js" value="${esc(folder ? folder + '/' : '')}"><div class="row"><span class="danger"></span><div class="grow"></div><button class="btn primary">创建</button></div></form>`,
    );
    const form = $('#create-code');
    form.querySelector('input').focus();
    form.onsubmit = async (e) => {
      e.preventDefault();
      const path = form.querySelector('input').value.trim().replaceAll('\\', '/');
      try {
        await invoke('ide_save', {
          id: c.id,
          edit: { path, content: '', original: null, bom: false },
        });
        modal.close();
        refresh();
        open(c, path, { edit: true });
      } catch (e) {
        form.querySelector('.danger').textContent = String(e);
      }
    };
  }
  function search(kind = 'text', value) {
    const c = session();
    if (!c) return;
    sync();
    showLeft();
    const existing = panel.querySelector('input')?.value;
    const same = kind === mode;
    mode = kind;
    const entries = [
      ['text', '全文', 'Ctrl Shift F'],
      ['file', '文件', 'Ctrl P'],
      ['symbol', '符号', 'Ctrl Shift O'],
    ];
    panel.innerHTML = `<div class="side-title">项目搜索<div class="grow"></div><small>${esc(c.dir.split(/[\\/]/).pop())}</small></div>
    <div class="find-form"><div class="find-tabs row">${entries.map(([id, label, hint]) => `<button aria-pressed="${mode === id}" data-kind="${id}" title="${hint}">${label}</button>`).join('')}</div>
    <div class="find-input row"><input type="search" id="find-input" maxlength="512" placeholder="${{ file: '输入文件名或路径', text: '搜索项目内容', symbol: '查找函数、类型和变量' }[mode]}" aria-label="搜索内容">${mode === 'text' ? '<button title="区分大小写" aria-pressed="false" id="find-case">Aa</button><button title="正则表达式" aria-pressed="false" id="find-regex">.*</button>' : ''}</div>
    <input id="find-filter" placeholder="限定路径，如 src/ 或 .rs" aria-label="限定路径" maxlength="256"></div><div id="find-status"></div><div id="find-results"></div>`;
    const input = $('#find-input');
    input.value = value ?? (same ? existing || lastQuery : '');
    input.select();
    input.focus();
    for (const el of panel.querySelectorAll('[data-kind]'))
      el.onclick = () => search(el.dataset.kind, input.value);
    const run = async () => {
      const ticket = ++seq;
      const query = input.value;
      lastQuery = query;
      const target = $('#find-results');
      const status = $('#find-status');
      target.replaceChildren();
      results = [];
      if (!query && mode === 'text') {
        status.textContent = '输入关键词查找项目中的代码';
        return;
      }
      status.textContent = '正在搜索…';
      try {
        const data = await invoke('ide_search', {
          id: session().id,
          request: {
            mode,
            query,
            regex: $('#find-regex')?.ariaPressed === 'true',
            case_sensitive: $('#find-case')?.ariaPressed === 'true',
            file_filter: $('#find-filter').value,
          },
        });
        if (seq !== ticket || !input.isConnected) return;
        results = data.rows;
        status.textContent = `${data.limited ? '前 ' : ''}${results.length} 条结果${data.skipped ? ' · 跳过 ' + data.skipped + ' 个文件' : ''}`;
        status.title = '按已保存文件搜索，遵循 .gitignore，跳过二进制、过大或无法读取的文件';
        let previous = '';
        target.innerHTML = results
          .map((r, i) => {
            const head =
              mode !== 'file' && r.path !== previous
                ? `<div class="find-path" title="${esc(r.path)}">${esc(r.path)}</div>`
                : '';
            previous = r.path;
            const a = r.offset || 0,
              b = a + (r.length || 0);
            return (
              head +
              `<button data-hit="${i}" title="${esc(r.path)} · ${r.line}">${mode === 'file' ? icon(FileCode2, 14) : `<small>${r.line}</small>`}<span>${mode === 'file' ? esc(r.path) : esc(r.text.slice(0, a).trimStart()) + '<mark>' + esc(r.text.slice(a, b)) + '</mark>' + esc(r.text.slice(b))}</span></button>`
            );
          })
          .join('');
      } catch (e) {
        if (ticket === seq) status.textContent = String(e);
      }
    };
    const schedule = () => {
      clearTimeout(timer);
      ++seq;
      results = [];
      $('#find-results').replaceChildren();
      timer = setTimeout(run, 220);
    };
    input.oninput = $('#find-filter').oninput = schedule;
    for (const b of panel.querySelectorAll('.find-input button'))
      b.onclick = () => {
        b.ariaPressed = String(b.ariaPressed !== 'true');
        schedule();
      };
    panel.onclick = (e) => {
      const b = e.target.closest('[data-hit]');
      if (!b) return;
      const hit = results[Number(b.dataset.hit)];
      if (!hit) return;
      panel.querySelector('.selected')?.classList.remove('selected');
      b.classList.add('selected');
      open(session(), hit.path, { ...hit, edit: true });
    };
    panel.onkeydown = (e) => {
      if (e.isComposing) return;
      if (e.key === 'Enter' && e.target.tagName === 'INPUT') {
        e.preventDefault();
        panel.querySelector('[data-hit]')?.click();
      }
      if (['ArrowUp', 'ArrowDown'].includes(e.key)) {
        e.preventDefault();
        const hits = [...panel.querySelectorAll('[data-hit]')];
        const i = hits.indexOf(e.target) + (e.key === 'ArrowUp' ? -1 : 1);
        (hits[i] || input).focus();
      }
    };
    clearTimeout(timer);
    run();
  }
  function listDrafts() {
    const docs = [...unsaved.values()];
    dialog(
      '未保存的文件',
      `<div id="dirty-list">${docs.map((d, i) => `<button class="path" data-doc="${i}" title="${esc(d.dir)}">${icon(FileCode2, 15)}<span>${esc(d.path)}</span><small>${esc(d.dir.split(/[\\/]/).pop())}</small></button>`).join('')}</div><div class="row"><div class="grow"></div><button class="btn" data-action="cancel">返回</button><button class="btn primary" id="save-all">全部保存</button></div>`,
    );
    for (const b of modal.querySelectorAll('[data-doc]'))
      b.onclick = async () => {
        modal.close();
        const d = docs[Number(b.dataset.doc)];
        if (session()?.dir !== d.dir) await goChat(d.id);
        if (session()?.dir === d.dir) open(session(), d.path, { edit: true });
      };
    $('#save-all').onclick = async () => {
      if (await saveAll()) modal.close();
      else listDrafts();
    };
  }
  async function saveAll() {
    for (const doc of [...unsaved.values()]) await save(doc);
    return !unsaved.size;
  }
  document.addEventListener(
    'keydown',
    (e) => {
      if (modal.open || e.isComposing || !session()) return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (mod && !e.shiftKey && k === 'p') {
        e.preventDefault();
        search('file');
      } else if (mod && e.shiftKey && k === 'f') {
        e.preventDefault();
        search('text', current?.editor.hasFocus ? symbolAtCursor() : undefined);
      } else if (mod && e.shiftKey && k === 'o') {
        e.preventDefault();
        e.stopPropagation();
        search('symbol');
      } else if (current && mod && k === 's') {
        e.preventDefault();
        save();
      } else if (current && e.key === 'F12' && current.editor.hasFocus) {
        e.preventDefault();
        search('symbol', symbolAtCursor());
      } else if (current && mod && k === 'g' && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        askLine();
      } else if (mod && k === 'r' && unsaved.size) {
        e.preventDefault();
        listDrafts();
      }
    },
    true,
  );
  return {
    sync,
    search,
    unmount,
    attach,
    create,
    listDrafts,
    saveAll,
    dirtyPaths: () => [...unsaved.values()].map((d) => d.path),
    hasDrafts: (dir) => [...unsaved.values()].some((d) => d.dir === dir),
  };
}
