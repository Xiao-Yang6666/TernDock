// A WebView2 native option window can ignore color-scheme and paint dark-mode
// text on a white system surface. Keep the entire menu inside the webview.
let current;

export function bindPicker(trigger, options, selected, choose) {
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  const show = () => {
    current?.hidePopover();
    const menu = document.createElement('div');
    current = menu;
    menu.id = trigger.id + '-options';
    menu.className = 'picker-menu';
    menu.popover = 'manual';
    menu.setAttribute('role', 'listbox');
    menu.setAttribute('aria-label', trigger.getAttribute('aria-label'));
    trigger.setAttribute('aria-controls', menu.id);
    trigger.setAttribute('aria-expanded', 'true');
    const close = () => menu.hidePopover();
    const dismiss = (e) => {
      if (!menu.contains(e.target) && !trigger.contains(e.target)) close();
    };
    const cleanup = () => {
      if (current === menu) current = null;
      trigger.setAttribute('aria-expanded', 'false');
      trigger.removeAttribute('aria-controls');
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', onScroll, true);
      document.removeEventListener('pointerdown', dismiss, true);
      document.removeEventListener('focusin', dismiss, true);
      observer.disconnect();
      menu.remove();
    };
    const onScroll = (event) => {
      if (!menu.contains(event.target)) close();
    };
    const observer = new MutationObserver(() => {
      if (!trigger.isConnected) close();
    });
    observer.observe(document.querySelector('#view'), { childList: true });
    menu.addEventListener('beforetoggle', (event) => {
      if (event.newState === 'closed') queueMicrotask(cleanup);
    });
    let index = Math.max(
      0,
      options.findIndex((o) => o.value === selected),
    );
    const buttons = options.map((option, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.tabIndex = -1;
      b.setAttribute('role', 'option');
      b.setAttribute('aria-selected', String(option.value === selected));
      b.dataset.value = option.value;
      b.title = option.label;
      b.innerHTML = option.mark;
      const text = document.createElement('span');
      text.textContent = option.label;
      b.append(text);
      if (option.note) {
        const note = document.createElement('small');
        note.textContent = option.note;
        b.append(note);
      }
      if (option.value === selected) b.insertAdjacentHTML('beforeend', option.check);
      b.onfocus = () => {
        index = i;
      };
      b.onclick = () => {
        close();
        trigger.focus({ preventScroll: true });
        if (option.value !== selected) choose(option.value);
      };
      menu.append(b);
      return b;
    });
    menu.onkeydown = (e) => {
      const n = buttons.length;
      if (e.key === 'Tab' || e.key === 'Escape') {
        close();
        trigger.focus({ preventScroll: true });
        if (e.key === 'Escape') e.preventDefault();
        return;
      }
      const next = {
        ArrowUp: (index + n - 1) % n,
        ArrowDown: (index + 1) % n,
        Home: 0,
        End: n - 1,
      }[e.key];
      if (next === undefined) return;
      e.preventDefault();
      buttons[next].focus();
    };
    document.body.append(menu);
    menu.showPopover();
    const anchor = trigger.getBoundingClientRect();
    const above = anchor.top - 14,
      below = innerHeight - anchor.bottom - 14;
    const up = below < menu.offsetHeight && above > below;
    menu.style.maxHeight = Math.min(330, up ? above : below) + 'px';
    menu.style.left = Math.max(8, Math.min(anchor.left, innerWidth - menu.offsetWidth - 8)) + 'px';
    menu.style.top = (up ? anchor.top - menu.offsetHeight - 6 : anchor.bottom + 6) + 'px';
    buttons[index].focus({ preventScroll: true });
    buttons[index].scrollIntoView({ block: 'nearest' });
    window.addEventListener('resize', close);
    window.addEventListener('scroll', onScroll, true);
    document.addEventListener('pointerdown', dismiss, true);
    document.addEventListener('focusin', dismiss, true);
  };
  trigger.onclick = () => {
    if (current?.id === trigger.id + '-options') current.hidePopover();
    else show();
  };
  trigger.onkeydown = (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      show();
    }
  };
}
