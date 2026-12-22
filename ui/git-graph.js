// Each lane carries the next expected commit, never a branch name. This also
// handles detached tips, crossings and a merge into an already visible lane.
export function graphRows(rows, filtered = false) {
  let lanes = [],
    nextColor = 0;
  const palette = ['mint', 'blue', 'warning', 'keyword', 'pink', 'cyan', 'string'].map(
    (name) => 'var(--' + name + ')',
  );
  const lane = (id) => ({ id, color: palette[nextColor++ % palette.length] });
  const x = (i) => 10 + 14 * i;
  return rows.map((row, n) => {
    const before = lanes.slice();
    let at = lanes.findIndex((t) => t.id === row.sha);
    if (at === -1) {
      at = lanes.length;
      lanes.push(lane(row.sha));
    }
    const tip = lanes[at];
    lanes.splice(at, 1);
    const parents = filtered ? [] : row.parents;
    parents.forEach((id, i) => {
      if (!lanes.some((t) => t.id === id))
        lanes.splice(at + i, 0, i ? lane(id) : { id, color: tip.color });
    });
    const curve = (a, b, top, bottom, color) =>
      `<path d="M${x(a)} ${top} C${x(a)} ${top + 7} ${x(b)} ${bottom - 7} ${x(b)} ${bottom}" stroke="${color}"/>`;
    let svg = '';
    before.forEach((t, i) => {
      if (i === at) svg += curve(i, i, 0, 14, t.color);
      else svg += curve(i, lanes.indexOf(t), 0, 28, t.color);
    });
    for (const id of parents) {
      const index = lanes.findIndex((t) => t.id === id);
      svg += curve(at, index, 14, 28, lanes[index].color);
    }
    const width = Math.max(32, x(Math.max(before.length, at + 1, lanes.length)));
    return `<svg class="commit-graph" width="${width}" height="28" fill="none" stroke-width="1.7" aria-hidden="true">${svg}<circle cx="${x(at)}" cy="14" r="${parents.length > 1 ? 4.6 : 3.6}" fill="${parents.length > 1 ? 'var(--panel)' : tip.color}" stroke="${tip.color}"/></svg>`;
  });
}
