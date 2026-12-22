import { esc } from './format.js';
export { diffRows, renderDiff };

function diffRows(patch) {
  const rows = [];
  let from = 0,
    to = 0,
    inHunk = false,
    removed = [],
    added = [];
  const flush = () => {
    for (let i = 0; i < Math.max(removed.length, added.length); i++) {
      rows.push({ left: removed[i], right: added[i], changed: true });
    }
    removed = [];
    added = [];
  };
  for (const line of patch.split(/\r?\n/)) {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (match || line.startsWith('diff --git ')) {
      flush();
      inHunk = !!match;
      if (match) {
        from = Number(match[1]);
        to = Number(match[2]);
      }
      rows.push({ header: line });
    } else if (inHunk && line.startsWith('-')) removed.push([from++, line.slice(1)]);
    else if (inHunk && line.startsWith('+')) added.push([to++, line.slice(1)]);
    else if (inHunk && line.startsWith(' ')) {
      flush();
      rows.push({ left: [from++, line.slice(1)], right: [to++, line.slice(1)] });
    } else if (line.startsWith('\\ ')) {
      const cell = added.at(-1) || removed.at(-1);
      if (cell) cell[1] += '  ⏎ ' + line.slice(2);
      else rows.push({ header: line });
    } else if (line && (!inHunk || line.startsWith('@@@'))) {
      flush();
      if (!/^(index |--- |\+\+\+ )/.test(line)) rows.push({ header: line });
    }
  }
  flush();
  return rows;
}

function renderDiff(el, patch, labels = ['修改前', '修改后']) {
  const rows = diffRows(patch);
  const canCompare = rows.some((r) => r.left || r.right) && !patch.includes('\n@@@');
  const cell = (value, cls) =>
    value
      ? `<div class="diff-cell ${cls}" data-line="${value[0]}"><code>${esc(value[1]) || ' '}</code></div>`
      : '<div class="diff-cell gap"></div>';
  const draw = () => {
    const split = canCompare && localStorage.getItem('diff-mode') !== 'inline';
    const body = split
      ? `<div class="diff-columns"><div class="diff-label">${esc(labels[0])}</div><div class="diff-label">${esc(labels[1])}</div>` +
        rows
          .map((row) =>
            row.header != null
              ? `<div class="diff-header">${esc(row.header)}</div>`
              : cell(row.left, row.changed ? 'removed' : '') +
                cell(row.right, row.changed ? 'added' : ''),
          )
          .join('') +
        '</div>'
      : `<pre class="diff-inline">${patch
          .split(/\r?\n/)
          .map(
            (line) =>
              `<span class="${line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : ''}">${esc(line)}</span>`,
          )
          .join('\n')}</pre>`;
    el.innerHTML =
      `<div class="diff-tools"><span>+${rows.filter((r) => r.changed && r.right).length}</span><span>−${rows.filter((r) => r.changed && r.left).length}</span>${canCompare ? `<button data-mode="split" aria-pressed="${split}">左右对比</button><button data-mode="inline" aria-pressed="${!split}">统一视图</button>` : ''}</div>` +
      body;
    for (const b of el.querySelectorAll('[data-mode]'))
      b.onclick = () => {
        localStorage.setItem('diff-mode', b.dataset.mode);
        draw();
      };
  };
  draw();
}
