// Use the last successful native turn as a per-provider cursor. Never
// recursively copy previous handoffs, CLI diagnostics or other conversations.
export function handoff(chat) {
  const cursor = chat.sessions[chat.agent]?.seen || 0;
  const messages = chat.messages
    .slice(cursor)
    .filter((m) => ['user', 'assistant'].includes(m.role));
  if (!messages.length) return '';
  const original = chat.messages.find((m) => m.role === 'user');
  const clip = (s, n) =>
    s.length <= n ? s : s.slice(0, Math.floor(n / 2)) + ' … ' + s.slice(-Math.floor(n / 2));
  const recent = messages.slice(-6);
  const lines = recent.map(
    (m) => (m.role === 'user' ? '用户' : m.agent) + ' · ' + clip(m.text, 1100),
  );
  if (!cursor && original && original !== recent[0])
    lines.unshift('最初需求 · ' + clip(original.text, 850));
  if (messages.length > 6) lines.splice(cursor ? 0 : 1, 0, '（已略去部分历史）');
  return lines.join('\n\n');
}
