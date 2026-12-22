import './theme.css';
import { Check, Monitor, Moon, Sun, RotateCcw } from 'lucide';

const modes = { dark: ['深色', Moon], light: ['浅色', Sun], system: ['跟随系统', Monitor] };
const accents = { mint: '薄荷绿', sky: '海蓝', iris: '鸢尾紫', amber: '琥珀橙' };
const system = window.matchMedia('(prefers-color-scheme: dark)');
const root = document.documentElement;
const cache = 'terndock-appearance';
const normalize = (value) => ({
  theme: Object.hasOwn(modes, value?.theme) ? value.theme : 'dark',
  accent: Object.hasOwn(accents, value?.accent) ? value.accent : 'mint',
});
let saved = normalize(),
  current = saved;
export const isDark = () => root.dataset.theme === 'dark';

function apply(value) {
  current = value;
  const { theme, accent } = value;
  const resolved = theme === 'system' ? (system.matches ? 'dark' : 'light') : theme;
  if (root.dataset.theme === resolved && root.dataset.accent === accent) return;
  root.dataset.theme = resolved;
  root.dataset.accent = accent;
  window.dispatchEvent(new Event('terndock-theme'));
}

// Only committed preferences are cached. Rust settings remain the source of truth.
export function setAppearance(value) {
  saved = normalize(value);
  apply(saved);
  try {
    localStorage.setItem(cache, JSON.stringify(saved));
  } catch {
    // The next startup will use the settings file directly.
  }
}
try {
  saved = normalize(JSON.parse(localStorage.getItem(cache)));
} catch {
  /* A damaged cache must not prevent the workspace from loading. */
}
apply(saved);
system.addEventListener('change', () => {
  if (current.theme === 'system') apply(current);
});

export function terminalTheme() {
  const style = getComputedStyle(root);
  const color = (name) => style.getPropertyValue('--' + name).trim();
  const ansi = {
    black: isDark() ? color('subtle') : color('text'),
    red: color('error'),
    green: color('added'),
    yellow: color('warning'),
    blue: color('blue'),
    magenta: color('keyword'),
    cyan: color('cyan'),
    white: color('text'),
  };
  const bright = Object.fromEntries(
    Object.entries(ansi).map(([name, value]) => [
      'bright' + name[0].toUpperCase() + name.slice(1),
      value,
    ]),
  );
  return {
    ...ansi,
    ...bright,
    background: color('bg'),
    foreground: color('text'),
    cursor: color('accent'),
    cursorAccent: color('on-accent'),
    selectionBackground: color('selection'),
  };
}

function sample(mode) {
  return `<span data-sample="${mode}"><span class="sample-rail"></span><span class="sample-tree"></span><span class="sample-chat"><span></span></span></span>`;
}

export function appearancePage(icon) {
  return `<section data-page="appearance" hidden>
    <h2>外观</h2>
    <p>工作区、代码编辑器和终端使用同一套主题。</p>
    <fieldset class="theme-modes"><legend>颜色模式</legend><div>
      ${Object.entries(modes)
        .map(
          ([id, [label, glyph]]) => `<label>
        <input type="radio" name="theme" value="${id}">
        <span class="theme-sample" aria-hidden="true">${id === 'system' ? sample('light') + sample('dark') : sample(id)}</span>
        <span class="theme-caption">${icon(glyph, 15)}${label}${icon(Check, 15)}</span>
      </label>`,
        )
        .join('')}
    </div></fieldset>
    <fieldset class="theme-accents"><legend>强调色</legend><div>
      ${Object.entries(accents)
        .map(
          ([id, label]) => `<label>
        <input type="radio" name="accent" value="${id}">
        <span class="swatch" style="background:var(--${id})">${icon(Check, 14)}</span>${label}
      </label>`,
        )
        .join('')}
    </div></fieldset>
    <div class="appearance-note row"><small>更改即时预览，保存后生效。</small><div class="grow"></div>
      <button type="button" class="link" id="reset-appearance">${icon(RotateCcw, 13)}恢复默认</button>
    </div>
  </section>`;
}

export function bindAppearance(form, modal) {
  const page = form.querySelector('[data-page=appearance]');
  const read = () =>
    normalize({ theme: form.elements.theme.value, accent: form.elements.accent.value });
  const select = (value) => {
    form.elements.theme.value = value.theme;
    form.elements.accent.value = value.accent;
    apply(value);
  };
  select(saved);
  page.onchange = () => apply(read());
  page.querySelector('#reset-appearance').onclick = () => select(normalize());
  modal.addEventListener('close', () => apply(saved), { once: true });
  return read;
}
