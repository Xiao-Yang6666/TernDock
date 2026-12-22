// Use the last successful native turn as a per-provider cursor. Never
// recursively copy previous handoffs, CLI diagnostics or other conversations.
export function handoff(chat, retry = '') {
  const session = chat.sessions[chat.agent];
  const cursor = session?.seen || 0;
  const original = chat.messages.find((m) => m.role === 'user');
  const recent = [];
  const retrying =
    chat.messages.at(-1)?.role === 'error' &&
    chat.messages.findLast((m) => m.role === 'user')?.text === retry;
  let skipped = false;
  for (let i = chat.messages.length - 1; i >= cursor; i--) {
    const m = chat.messages[i];
    if (m.role !== 'user' && m.role !== 'assistant') continue;
    if (retrying && m.role === 'user' && m.text === retry) continue;
    if (recent.length === 6) {
      skipped = true;
      break;
    }
    recent.unshift(m);
  }
  const sections = [];
  const changed = (session?.notes_revision || 0) !== (chat.notes_revision || 0);
  if (changed && chat.notes)
    sections.push('当前任务约定（优先于旧记录）\n' + clip(chat.notes, 8000));
  else if (changed && session?.notes_revision)
    sections.push('用户已清空此前的任务约定，请以最新要求为准。');
  if (!cursor && chat.brief) sections.push('上一阶段摘要\n' + clip(chat.brief, 4000));
  if (!cursor && original && !recent.includes(original) && !(retrying && original.text === retry))
    sections.push('最初需求 · ' + clip(original.text, 850));
  if (skipped) sections.push('（已略去部分历史）');
  const budget = 11980 - sections.join('\n\n').length;
  if (budget > 120) {
    const limit = Math.min(1100, Math.floor((budget - 100) / Math.max(recent.length, 1)));
    for (const m of recent)
      sections.push((m.role === 'user' ? '用户' : m.agent) + ' · ' + clip(m.text, limit));
  }
  return clip(sections.join('\n\n'), 12000);
}

function clip(text, max) {
  return text.length <= max ? text : text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '') + '…';
}

// Never include old handoff payloads, tool diagnostics or patches in a summary request.
export function archiveMaterial(chat) {
  const records = chat.messages.filter((m) => ['user', 'assistant', 'answer'].includes(m.role));
  const users = records.filter((m) => m.role === 'user');
  const first = users[0]?.text.trim() || chat.title;
  const last = users.at(-1)?.text.trim();
  const reply = records.findLast((m) => m.role === 'assistant');
  const lines = [
    '阶段目标\n' + clip(first, 420),
    last && last !== first && '最新要求\n' + clip(last, 360),
    reply && '最近回复摘录\n' + clip(reply.text.trim(), 1250),
    chat.messages.at(-1)?.role === 'error' && '最后一次执行中断或出错，继续前请检查工作区。',
  ];
  const relevant = records
    .slice(-30)
    .flatMap((m) => m.text.split('\n'))
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.length > 5 &&
        /决定|采用|改用|保留|验证|测试|待办|下一步|尚未|仍需|TODO/i.test(line) &&
        !lines.some((s) => s && s.includes(line)),
    );
  const extra = [...new Set(relevant)].slice(-5).map((s) => clip(s, 165));
  if (extra.length) lines.push('决策与待办摘录\n' + extra.join('\n'));
  // Bound both the number of turns and the size of a single pasted message.
  const selected = records.length > 40 ? [records[0], ...records.slice(-39)] : records;
  const budget = Math.floor(19500 / Math.max(1, selected.length));
  const excerpt = [
    '任务 · ' + chat.title,
    chat.brief && '上阶段摘要摘录\n' + clip(chat.brief, 1600),
    ...selected.map(
      (m, i) =>
        (i === 1 && records.length > 40 ? '（已略去部分历史）\n' : '') +
        (m.role === 'assistant' ? m.agent : '用户') +
        ' · ' +
        clip(m.text, budget),
    ),
  ]
    .filter(Boolean)
    .join('\n\n');
  return {
    title: clip(first.replace(/\s+/g, ' '), 48),
    summary: lines.filter(Boolean).join('\n\n'),
    excerpt: clip(excerpt, 24000),
  };
}
