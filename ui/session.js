import { getCurrentWindow } from '@tauri-apps/api/window';
import { esc } from './format.js';

export function localSession(notify) {
  const memory = new Map();
  const failed = new Set();
  const key = (id) => 'terndock.session.' + id;
  function get(id) {
    if (memory.has(id)) return memory.get(id);
    try {
      return JSON.parse(localStorage.getItem(key(id))) ?? undefined;
    } catch {
      return undefined;
    }
  }
  function set(id, value) {
    memory.set(id, value);
    try {
      if (value == null) localStorage.removeItem(key(id));
      else localStorage.setItem(key(id), JSON.stringify(value));
      failed.delete(id);
    } catch {
      if (!failed.has(id)) notify('本地存储不可用，本次更改仅保留在内存中');
      failed.add(id);
    }
  }
  return { get, set, delete: (id) => set(id, undefined), failed };
}

export function installExitGuard({ ide, terminal, jobs, tasks, invoke, notify, storage }) {
  if (!window.__TAURI_INTERNALS__?.metadata?.currentWindow) return;
  const win = getCurrentWindow();
  const dialog = document.createElement('dialog');
  dialog.id = 'exit-guard';
  document.body.append(dialog);
  let busy = false;
  dialog.oncancel = (e) => {
    if (busy) e.preventDefault();
  };
  win
    .onCloseRequested((e) => {
      const files = ide.dirtyPaths();
      const active = tasks().filter((c) => jobs.has(c.id) || c.status === 'running');
      const terms = terminal.liveDirs();
      if (!files.length && !active.length && !terms.length && !storage.failed.size && !dialog.open)
        return;
      e.preventDefault();
      if (dialog.open) return;
      const group = (name, rows) =>
        rows.length
          ? '<h4>' +
            name +
            ' · ' +
            rows.length +
            '</h4><ul>' +
            rows.map((t) => '<li>' + esc(t) + '</li>').join('') +
            '</ul>'
          : '';
      dialog.innerHTML =
        '<h2>退出 TernDock？</h2>' +
        group('未保存的文件', files) +
        group(
          '将中断的任务',
          active.map((c) => c.title),
        ) +
        group('将关闭的终端', terms) +
        '<p>' +
        (storage.failed.size
          ? '部分草稿或布局未能写入本机，退出后可能丢失。'
          : '聊天草稿已保留。已产生的文件修改不会回滚，重启后不会自动执行任务。') +
        '</p>' +
        '<p role="alert"></p><div class="row"><button class="btn" autofocus>取消</button><div class="grow"></div>' +
        (files.length ? '<button class="btn danger" data-discard>放弃文件并退出</button>' : '') +
        '<button class="btn primary" data-exit>' +
        (files.length ? '保存并退出' : '停止并退出') +
        '</button></div>';
      dialog.querySelector('button').onclick = () => dialog.close();
      const exit = async (save) => {
        if (busy) return;
        busy = true;
        for (const b of dialog.querySelectorAll('button')) b.disabled = true;
        try {
          if (save && !(await ide.saveAll())) throw Error('文件保存失败，请返回工作区处理冲突。');
          await Promise.all(active.map((c) => invoke('stop', { id: c.id })));
          const until = Date.now() + 2500;
          while (jobs.size && Date.now() < until)
            await new Promise((resolve) => setTimeout(resolve, 50));
          await win.destroy();
        } catch (error) {
          dialog.querySelector('[role=alert]').textContent = String(error);
          for (const b of dialog.querySelectorAll('button')) b.disabled = false;
        } finally {
          busy = false;
        }
      };
      dialog.querySelector('[data-exit]').onclick = () => exit(true);
      const discard = dialog.querySelector('[data-discard]');
      if (discard) discard.onclick = () => exit(false);
      dialog.showModal();
    })
    .catch((e) => notify(String(e)));
}
