import { names, esc } from './format.js';

export function diagnose(message) {
  const s = String(message);
  if (/已停止|已中断/.test(s)) return '执行已中断，请先核对文件修改';
  if (/401|unauthori[sz]ed|not logged in|authentication failed|invalid.api.key|需要登录/i.test(s))
    return '登录或凭据失效，请在原生 CLI 中重新登录';
  if (/403|forbidden|permission denied/i.test(s)) return '访问被拒绝，请检查账号与工作区权限';
  if (/429|quota|rate.limit/i.test(s)) return '额度不足或请求过于频繁，请检查账户用量';
  if (
    /model.{0,50}(not found|unavailable|not supported|does not exist)|invalid.model|unknown model|模型 ID 无效/i.test(
      s,
    )
  )
    return '模型不可用，请切换模型或恢复默认模型';
  if (/session.{0,40}(not found|expired)|no conversation found|no rollout found/i.test(s))
    return '会话已失效，请在对话选项中重新建立会话';
  if (/timeout|timed out|超时|ECONN|fetch failed|network|\b50[0234]\b/i.test(s))
    return '网络或模型服务暂不可用，请检查连接或稍后重试';
  if (/未找到|没有找到|启动失败|ENOENT/i.test(s)) return '启动失败，请核对 CLI 路径与版本';
  return '执行未完成';
}

function parse(tag) {
  const m = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([\w.-]+))?(?:\+[\w.-]+)?$/.exec(tag);
  if (!m) return null;
  const pre = m[4]?.split('.') || [];
  if (pre.some((p) => !p || /^0\d+$/.test(p) || p.includes('_'))) return null;
  return { main: m.slice(1, 4).map(BigInt), pre };
}
export function newerVersion(next, current, beta = true) {
  const a = parse(next),
    b = parse(current);
  if (!a || !b || (!beta && a.pre.length)) return false;
  for (let i = 0; i < 3; i++) if (a.main[i] !== b.main[i]) return a.main[i] > b.main[i];
  if (!a.pre.length || !b.pre.length) return !a.pre.length && !!b.pre.length;
  for (let i = 0; i < Math.min(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i],
      y = b.pre[i];
    if (x === y) continue;
    const nx = /^\d+$/.test(x),
      ny = /^\d+$/.test(y);
    return nx !== ny ? ny : nx ? BigInt(x) > BigInt(y) : x > y;
  }
  return a.pre.length > b.pre.length;
}

const number = (n) => (n == null ? '—' : n.toLocaleString('zh-CN'));
export function usageLabel(c) {
  const reply = c.messages.findLast((m) => m.role === 'assistant');
  if (!reply && !c.archive_count) return '';
  const u = reply?.usage;
  const label =
    u?.input != null || u?.output != null
      ? '↑ ' + number(u.input) + '  ↓ ' + number(u.output)
      : '用量';
  return (
    '<button class="usage-link" data-action="usage" title="最近回复的输入和输出 Token · 查看全任务用量">' +
    label +
    '</button>'
  );
}
const budgetKey = (chat) => 'terndock.input-budget.' + chat.id;
export function taskBudget(chat) {
  return Number(localStorage.getItem(budgetKey(chat))) || 0;
}
export function reportedInput(rows) {
  return rows.reduce((sum, row) => sum + (row.input ?? 0), 0);
}
export async function showUsage(chat, invoke, dialog) {
  const rows = await invoke('task_usage', { id: chat.id });
  const limit = taskBudget(chat);
  const latest = chat.messages.findLast((m) => m.role === 'assistant');
  const head =
    '<div class="usage-grid"><strong>工具</strong><span>输入</span><span>输出</span><span>缓存读取</span><span>缓存写入</span>';
  const row = (r) =>
    '<strong>' +
    esc(names[r.agent] || r.agent) +
    '</strong>' +
    ['input', 'output', 'cached', 'cache_write']
      .map((k) => '<span>' + number(r[k]) + '</span>')
      .join('');
  dialog(
    'Token 用量',
    '<section class="usage-report">' +
      (latest
        ? '<h4>本阶段最近回复</h4>' +
          head +
          row({ agent: latest.agent, ...latest.usage }) +
          '</div>'
        : '') +
      '<h4>任务累计 · 含归档阶段</h4>' +
      (rows.length ? head + rows.map(row).join('') + '</div>' : '<p>暂无回复</p>') +
      '<p>共 ' +
      rows.reduce((n, r) => n + r.turns, 0) +
      ' 条回复，其中 ' +
      rows.reduce((n, r) => n + r.reported, 0) +
      ' 条报告了输入量。未报告的项显示为 —。各工具对缓存的统计口径不同，不能直接推算费用。</p>' +
      '<form id="input-budget" class="row"><label for="budget-count">任务输入提醒</label>' +
      '<input type="number" min="1" step="1" max="999999999999" id="budget-count" placeholder="不提醒" value="' +
      (limit || '') +
      '"><button class="btn">保存</button></form>' +
      '<p id="budget-status" role="status">已报告 ' +
      number(reportedInput(rows)) +
      ' 个输入 Token。达到设定值后，下次发送前提醒。清空并保存可关闭。</p>' +
      '<button class="link" id="project-usage">查看同目录全部任务用量</button><div id="project-totals"></div></section>',
  );
  const form = document.querySelector('#input-budget');
  form.onsubmit = (event) => {
    event.preventDefault();
    const value = form.querySelector('input').value;
    const status = document.querySelector('#budget-status');
    try {
      if (value) localStorage.setItem(budgetKey(chat), value);
      else localStorage.removeItem(budgetKey(chat));
      status.textContent = value
        ? '已保存，累计输入达到 ' + number(Number(value)) + ' 时提醒。'
        : '已关闭任务输入提醒。';
    } catch {
      status.textContent = '保存失败，本地存储不可用。';
    }
  };
  const project = document.querySelector('#project-usage');
  project.onclick = async () => {
    project.disabled = true;
    project.textContent = '统计中…';
    try {
      const all = await invoke('task_usage', { id: chat.id, project: true });
      project.nextElementSibling.innerHTML =
        '<h4>项目累计 · 含归档阶段</h4>' +
        (all.length ? head + all.map(row).join('') + '</div>' : '<p>暂无回复</p>');
      project.hidden = true;
    } catch (e) {
      project.textContent = '重试 · ' + String(e);
      project.disabled = false;
    }
  };
}
