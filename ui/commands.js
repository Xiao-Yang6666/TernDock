import { esc } from './format.js';

export function commandPalette(modal, dialog, actions, run) {
  dialog(
    '命令面板',
    '<section id="commands"><input type="search" placeholder="搜索操作、插件和快捷指令…" aria-label="搜索命令" autocomplete="off"><div role="listbox"></div><small>↑ ↓ 选择　Enter 执行　Esc 关闭</small></section>',
  );
  const input = modal.querySelector('#commands input');
  const list = input.nextElementSibling;
  let items, index;
  function select(next) {
    if (!items.length) return;
    index = (next + items.length) % items.length;
    for (const [i, row] of [...list.children].entries()) row.ariaSelected = String(i === index);
    list.children[index].scrollIntoView({ block: 'nearest' });
    input.setAttribute('aria-activedescendant', 'command-' + index);
  }
  function execute(i) {
    if (!items[i]) return;
    modal.close();
    run(items[i][1]);
  }
  input.oninput = () => {
    index = 0;
    const terms = input.value.trim().toLowerCase().split(/\s+/);
    items = actions.filter(([label, , key]) =>
      terms.every((word) => (label + ' ' + (key || '')).toLowerCase().includes(word)),
    );
    list.innerHTML =
      items
        .map(
          ([text, , key], i) =>
            '<button role="option" tabindex="-1" id="command-' +
            i +
            '"><span>' +
            esc(text) +
            '</span><kbd>' +
            esc(key || '') +
            '</kbd></button>',
        )
        .join('') || '<p>没有匹配的命令</p>';
    for (const [i, b] of [...list.querySelectorAll('button')].entries())
      b.onclick = () => execute(i);
    input.removeAttribute('aria-activedescendant');
    select(0);
  };
  input.onkeydown = (e) => {
    if (e.isComposing) return;
    if (e.key === 'Enter') execute(index);
    else if (e.key === 'ArrowDown') select(index + 1);
    else if (e.key === 'ArrowUp') select(index - 1);
    else return;
    e.preventDefault();
  };
  input.oninput();
  input.focus();
}
