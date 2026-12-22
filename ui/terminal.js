import { terminalTheme } from './theme.js';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { AtSign, Eraser, Trash2, X, SquareTerminal } from 'lucide';
export function makeTerminal({ getChat, invoke, Channel, icon, notify, closeOthers, insert }) {
  const panel = document.querySelector('#terminal-panel');
  const tabs = new Map();
  window.addEventListener('terndock-theme', () => {
    const theme = terminalTheme();
    for (const { terminal } of tabs.values()) terminal.options.theme = theme;
  });
  let current;
  const fit = () => {
    if (current && !panel.hidden && current.host.clientWidth > 30)
      try {
        current.fit.fit();
      } catch {}
  };
  const resize = new ResizeObserver(fit);
  resize.observe(panel);
  function hide() {
    panel.hidden = true;
    document.body.classList.remove('with-terminal');
  }
  function sync() {
    if (current && getChat()?.dir !== current.dir) hide();
  }
  function label() {
    panel.querySelector('.terminal-name').textContent = current.name;
    panel.querySelector('.terminal-dir').textContent = current.dir;
    panel.querySelector('.terminal-quote').disabled = !current.terminal.hasSelection();
  }
  function end(s) {
    if (s.token) invoke('terminal_stop', { token: s.token }).catch(notify);
    s.disposed = true;
    s.terminal.dispose();
    s.host.remove();
    tabs.delete(s.dir);
    if (current === s) current = null;
  }
  function setHeight(n) {
    document.body.style.setProperty(
      '--terminal-height',
      Math.round(Math.max(150, Math.min(innerHeight - 375, n))) + 'px',
    );
  }
  function setup() {
    panel.innerHTML = `<div id="terminal-grip" role="separator" tabindex="0" aria-label="调整终端高度"></div><div class="term-head row">${icon(SquareTerminal, 16)}<b>终端</b><span class="terminal-name"></span><small class="terminal-dir"></small><div class="grow"></div><button class="ico terminal-quote" title="引用所选输出到当前对话">${icon(AtSign, 15)}</button><button class="ico terminal-clear" title="清屏">${icon(Eraser, 15)}</button><button class="ico terminal-stop" title="结束终端进程">${icon(Trash2, 15)}</button><button class="ico terminal-hide" title="收起终端，保留会话">${icon(X, 15)}</button></div>`;
    panel.querySelector('.terminal-hide').onclick = hide;
    panel.querySelector('.terminal-clear').onclick = () => current?.terminal.clear();
    panel.querySelector('.terminal-stop').onclick = () => {
      if (current) end(current);
      hide();
    };
    panel.querySelector('.terminal-quote').onclick = () => {
      const text = current?.terminal.getSelection();
      if (text) insert('\n```\n' + text + '\n```\n');
    };
    const grip = panel.querySelector('#terminal-grip');
    grip.onpointerdown = (e) => {
      if (e.button !== 0) return;
      grip.setPointerCapture(e.pointerId);
      grip.onpointermove = (e) => setHeight(innerHeight - 26 - e.clientY);
      grip.onlostpointercapture = () => {
        grip.onpointermove = null;
        localStorage.setItem('term-height', panel.clientHeight);
      };
    };
    grip.onkeydown = (e) => {
      if (['ArrowUp', 'ArrowDown'].includes(e.key))
        setHeight(panel.clientHeight + (e.key === 'ArrowUp' ? 22 : -22));
    };
    grip.ondblclick = () => {
      localStorage.removeItem('term-height');
      setHeight(innerHeight * 0.32);
    };
    window.addEventListener('resize', () =>
      setHeight(Number(localStorage.getItem('term-height')) || innerHeight * 0.32),
    );
  }
  async function toggle() {
    const c = getChat();
    if (!c) return;
    if (!panel.hidden && !current?.exited) return hide();
    closeOthers();
    if (!panel.firstElementChild) setup();
    setHeight(Number(localStorage.getItem('term-height')) || innerHeight * 0.32);
    panel.hidden = false;
    document.body.classList.add('with-terminal');
    if (current) current.host.hidden = true;
    current = tabs.get(c.dir);
    if (current?.exited) end(current);
    if (current) {
      current.host.hidden = false;
      label();
      fit();
      current.terminal.focus();
      return;
    }
    const terminal = new Terminal({
      fontFamily: 'Cascadia Mono, Consolas, monospace',
      fontSize: 13,
      lineHeight: 1.15,
      scrollback: 4000,
      cursorBlink: true,
      theme: terminalTheme(),
    });
    const addon = new FitAddon();
    terminal.loadAddon(addon);
    const host = document.createElement('div');
    host.className = 'term-body';
    panel.append(host);
    const s = (current = { dir: c.dir, terminal, fit: addon, host, name: '正在启动', pending: [] });
    tabs.set(c.dir, s);
    terminal.open(host);
    fit();
    terminal.focus();
    label();
    terminal.onSelectionChange(() => {
      if (current === s) label();
    });
    terminal.attachCustomKeyEventHandler((e) => {
      if (e.ctrlKey && e.key === 'c' && terminal.hasSelection()) {
        if (e.type === 'keydown')
          navigator.clipboard.writeText(terminal.getSelection()).catch(notify);
        return false;
      }
      return !(e.ctrlKey && e.code === 'Backquote');
    });
    const send = (data) => {
      if (s.exited || s.disposed) return;
      if (!s.token) {
        s.pending.push(data);
        return;
      }
      s.queue = (s.queue || Promise.resolve())
        .then(() => invoke('terminal_input', { token: s.token, data }))
        .catch(notify);
    };
    terminal.onData(send);
    terminal.onResize(({ cols, rows }) => {
      if (s.token && !s.exited)
        invoke('terminal_resize', { token: s.token, cols, rows }).catch(notify);
    });
    const events = new Channel();
    events.onmessage = (msg) => {
      if (s.disposed) return;
      if (msg.data) terminal.write(Uint8Array.from(atob(msg.data), (ch) => ch.charCodeAt(0)));
      if ('exit' in msg) {
        s.exited = true;
        s.name = '已结束';
        terminal.writeln('\r\n[进程已退出 · ' + (msg.exit ?? '未知') + '，点击终端图标重新打开]');
        if (current === s) label();
      }
    };
    try {
      const response = await invoke('terminal_start', {
        id: c.id,
        cols: terminal.cols,
        rows: terminal.rows,
        events,
      });
      s.token = response.token;
      if (s.disposed) {
        await invoke('terminal_stop', { token: s.token });
        return;
      }
      if (!s.exited) s.name = response.name;
      for (const data of s.pending) send(data);
      s.pending = [];
      if (s === current) label();
    } catch (e) {
      if (!s.disposed) {
        s.exited = true;
        s.name = '启动失败';
        terminal.writeln(String(e));
        if (s === current) label();
      }
    }
  }
  document.addEventListener(
    'keydown',
    (e) => {
      if (
        !document.querySelector('#modal').open &&
        (e.ctrlKey || e.metaKey) &&
        e.code === 'Backquote'
      ) {
        e.preventDefault();
        e.stopPropagation();
        toggle().catch(notify);
      }
    },
    true,
  );
  panel.addEventListener('keydown', (e) => e.stopPropagation());
  return {
    sync,
    toggle,
    hide,
    liveDirs: () => [...tabs.values()].filter((s) => !s.exited).map((s) => s.dir),
    active: () => !panel.hidden,
  };
}
