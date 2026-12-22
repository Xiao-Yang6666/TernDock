import { newerVersion, diagnose } from '../ui/diagnostics.js';
import { diffRows } from '../ui/diff.js';
import { chromium } from 'playwright-core';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { archiveMaterial, handoff } from '../ui/context.js';
import { mkdirSync } from 'node:fs';

assert.equal(newerVersion('v0.1.8-beta.1', '0.1.8'), false);
assert.equal(newerVersion('v0.1.8', '0.1.8-beta.1'), true);
assert.equal(newerVersion('v0.2.0-beta.10', '0.2.0-beta.9'), true);
assert.equal(newerVersion('v0.2.0-beta.2', '0.1.8', false), false);
assert.equal(newerVersion('v0.2.0+build.4', '0.2.0'), false);
assert.match(diagnose('HTTP 401'), /登录/);
assert.match(diagnose('model not found'), /模型/);
const approved = {
  agent: 'claude',
  messages: [],
  sessions: {},
  notes_revision: 3,
  notes: '仅允许使用测试库',
};
assert.match(handoff(approved), /仅允许使用测试库/);
assert.equal(handoff({ ...approved, sessions: { claude: { seen: 0, notes_revision: 3 } } }), '');
assert.match(
  handoff({ ...approved, sessions: { claude: { seen: 0, notes_revision: 2 } } }),
  /测试库/,
);
assert.doesNotMatch(
  handoff(
    {
      ...approved,
      messages: [
        { role: 'user', text: '不要重复' },
        { role: 'error', text: 'failed' },
      ],
    },
    '不要重复',
  ),
  /不要重复/,
);
const hunks = diffRows('@@ -12,3 +16,2 @@\n one\n-old\n-extra\n+new\n@@ -42 +45 @@\n+tail');
assert.deepEqual(hunks[2], { left: [13, 'old'], right: [17, 'new'], changed: true });
assert.deepEqual(hunks[3].left, [14, 'extra']);
assert.equal(hunks[3].right, undefined);
assert.deepEqual(hunks.at(-1).right, [45, 'tail']);
const stream = Array.from({ length: 100 }, (_, i) => ({
  role: i % 2 ? 'assistant' : 'user',
  text: String(i).repeat(3000),
  agent: 'codex',
}));
assert.ok(handoff({ agent: 'agy', sessions: {}, messages: stream }).length < 9000);
assert.equal(handoff({ agent: 'agy', sessions: { agy: { seen: 100 } }, messages: stream }), '');
const archived = {
  title: '测试任务',
  brief: '上一阶段',
  agent: 'agy',
  sessions: {},
  messages: stream,
};
assert.ok(handoff(archived).length < 12000);
assert.match(handoff(archived), /上一阶段/);
assert.doesNotMatch(handoff({ ...archived, sessions: { agy: { seen: 96 } } }), /上一阶段/);
const material = archiveMaterial({
  ...archived,
  messages: [...stream, { role: 'handoff', text: 'DO_NOT_COPY' }],
});
assert.ok(material.excerpt.length <= 24000 && material.summary.length < 4000);
assert.doesNotMatch(material.excerpt, /DO_NOT_COPY/);
assert.equal(
  handoff({
    agent: 'agy',
    sessions: { agy: { seen: 98 } },
    messages: [
      ...stream.slice(0, 98),
      { role: 'handoff', text: 'private' },
      { role: 'error', text: 'private' },
    ],
  }),
  '',
);
mkdirSync('target/ui', { recursive: true });
const browser = await chromium.launch({
  channel: process.env.BROWSER_CHANNEL || 'msedge',
  headless: true,
});
try {
  const page = await browser.newPage({ viewport: { width: 1180, height: 765 } });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.addInitScript(() => {
    let appearance;
    const chats = [],
      callbacks = new Map();
    let seq = 0;
    const pending = {};
    const archives = new Map();
    window.__TAURI_INTERNALS__ = {
      transformCallback(fn) {
        const id = ++seq;
        callbacks.set(id, fn);
        return id;
      },
      unregisterCallback(id) {
        callbacks.delete(id);
      },
      async invoke(cmd, arg = {}) {
        const c = chats.find((c) => c.id === arg.id);
        if (cmd === 'workspace_revision') return [1, 1];
        if (cmd === 'questions') return [];
        if (cmd === 'install_update') throw Error('模拟签名验证失败');
        if (cmd === 'probe_agent') return { version: '2.1.0', path: 'C:/test/claude.exe' };
        if (cmd === 'codex_models') return ['gpt-6.3-astra', 'gpt-6.2-sol'];
        if (cmd === 'settings_get')
          return {
            settings: {
              appearance,
              auto_update: true,
              update_channel: 'stable',
              update_repo: 'Xiao-Yang6666/TernDock',
              providers: {
                codex: { enabled: true, executable: '', default_model: '' },
                claude: { enabled: true, executable: '', default_model: '' },
                agy: { enabled: true, executable: '', default_model: '' },
              },
            },
            plugins: [
              {
                id: 'git-history',
                kind: 'builtin',
                name: 'Git 历史',
                enabled: true,
                sidebar: { side: 'right', group: 'bottom', icon: 'git' },
              },
              {
                id: 'review-prompts',
                name: '代码审查',
                kind: 'prompts',
                enabled: true,
                capabilities: ['composer'],
                prompts: ['请检查本次改动'],
                sidebar: { side: 'right', group: 'bottom', icon: 'review', order: -1 },
              },
              {
                id: 'notes',
                name: '项目笔记',
                kind: 'panel',
                enabled: true,
                capabilities: [],
                sidebar: {
                  side: 'left',
                  group: 'bottom',
                  icon: 'book',
                  content: '当前项目的说明 <script>',
                },
              },
            ],
          };
        if (cmd === 'settings_save' || cmd === 'appearance_save') {
          appearance = arg.appearance || arg.settings.appearance;
          return {};
        }
        if (cmd === 'plugin_toggle') return {};
        if (cmd === 'ide_search')
          return {
            rows: [
              {
                path: 'src/main.rs',
                line: 2,
                column: 4,
                length: 7,
                text: '    println!("Hello");',
                offset: 4,
              },
            ],
          };
        if (cmd === 'ide_save') return;
        if (cmd === 'git_history') {
          const q = arg.request;
          const keys = [
            '1e24d7a9',
            '2adf5608',
            '3481fa0e',
            '4307c8ed',
            '5cb9eed2',
            '6bba2100',
            '78ac2619',
            '8dee83bf',
            '9a72ee3e',
            'a339486c',
            'b1a340ff',
            'c3326eed',
          ].map((x) => x.padEnd(40, '0'));
          const people = ['林舟', 'Mia', '周航', 'Kira'];
          const subjects = [
            '合并分支 feature/session 到 main',
            '修复连接超时后的重试逻辑',
            '支持恢复最近的 SSH 会话',
            '为会话标签添加键盘快捷键',
            '统一主机配置的加载入口',
            '合并分支 fix/terminal',
            '修复终端重绘时的光标偏移',
            '保留未发送的消息草稿',
            '补充连接状态回归测试',
            '更新开发文档',
            '优化终端搜索',
            '初始化项目',
          ];
          const rows = subjects.map((subject, i) => ({
            sha: keys[i],
            author: people[i % 4],
            time: 1797891200 - i * 3277,
            subject,
            refs:
              [
                'HEAD -> main, origin/main',
                '',
                'feature/session',
                '',
                'v0.7.1',
                '',
                'fix/terminal',
              ][i] || '',
            parents: [[1, 2], [4], [3], [4], [5], [6, 7], [8], [8], [9], [10], [11], []][i].map(
              (p) => keys[p],
            ),
          }));
          if (q.op === 'refs')
            return [
              'heads/main',
              'heads/feature/session',
              'heads/fix/terminal',
              'remotes/origin/main',
              'tags/v0.7.1',
            ].map((name, i) => ({ name: 'refs/' + name, current: i === 0 }));
          if (q.op === 'blame')
            return {
              lines: q.line ? [keys[2]] : [keys[2], keys[1], keys[3]],
              commits: Object.fromEntries(rows.map((r) => [r.sha, { ...r, summary: r.subject }])),
            };
          if (q.op === 'log')
            return {
              rows: rows.filter(
                (r, i) =>
                  (!q.path || i === 2) &&
                  r.subject.includes(q.query) &&
                  r.author.includes(q.author),
              ),
              more: false,
            };
          if (q.op === 'detail') {
            const row = rows.find((x) => x.sha === q.sha);
            return {
              ...row,
              message: row.subject,
              email: 'dev@example.invalid',
              files: [
                { code: 'M', path: 'src/main.rs' },
                { code: 'A', path: 'src/session.rs' },
                { code: 'M', path: 'ui/app.js' },
                { code: 'M', path: 'Cargo.toml' },
              ],
            };
          }
          if (q.op === 'patch')
            return {
              content:
                '@@ -1,3 +1,3 @@\n fn main() {\n-    connect();\n+    restore_session();\n }',
            };
        }
        if (cmd === 'git_status')
          return {
            available: true,
            branch: 'main',
            entries: [
              { path: 'src/main.rs', xy: ' M' },
              { path: 'ui/app.js', xy: 'A ' },
              { path: 'README.md', xy: '??' },
            ],
          };
        if (cmd === 'git_file')
          return {
            content:
              '@@ -1,4 +1,5 @@\n fn main() {\n-    let count = 0;\n+    let count = tasks.len();\n+    println!("{count}");\n     start();\n }',
          };
        if (cmd === 'read_file')
          return {
            content: arg.relative.endsWith('.md')
              ? '# 项目文档\n<img src=x>'
              : 'fn main() {\n    println!("Hello");\n}',
          };
        if (cmd === 'overview')
          return structuredClone({
            chats,
            agents: ['codex', 'claude', 'agy'],
            agent_status: ['codex', 'claude', 'agy'].map((id) => ({
              id,
              found: true,
              enabled: true,
              path: 'C:/test/' + id + '.exe',
            })),
          });
        if (cmd === 'plugin:dialog|open') return 'E:\\Dev\\TernTTY';
        if (cmd === 'create') {
          const chat = {
            ...arg,
            id: String(++seq),
            status: 'todo',
            title: arg.title || '新对话',
            updated: Date.now(),
            models: { [arg.agent]: arg.model },
            sessions: {},
            messages: [],
          };
          chats.unshift(chat);
          return structuredClone(chat);
        }
        if (cmd === 'files')
          return arg.relative
            ? [{ name: 'main.rs', folder: false }]
            : [
                { name: 'src', folder: true },
                { name: 'java/com/example/demo', folder: true },
                { name: 'Cargo.toml', folder: false },
                { name: 'README.md', folder: false },
              ];
        if (cmd === 'history') return structuredClone(c);
        if (cmd === 'fixture_long_history') {
          c.messages = Array.from({ length: 2000 }, (_, i) => ({
            role: i % 2 ? 'assistant' : 'user',
            text: '历史记录 ' + i,
            agent: c.agent,
          }));
          c.sessions[c.agent] = { id: 'long', seen: c.messages.length };
          return;
        }
        if (cmd === 'archive_save') {
          const items = archives.get(c.id) || [];
          items.unshift({
            ...arg,
            phase: items.length + 1,
            created: Date.now(),
            messages: c.messages,
            changes: { available: true, branch: 'main', entries: [], patch: '+fn main() {}' },
          });
          archives.set(c.id, items);
          Object.assign(c, {
            messages: [],
            sessions: {},
            brief: arg.summary,
            archive_count: items.length,
          });
          return;
        }
        if (cmd === 'archive_list') return archives.get(c.id) || [];
        if (cmd === 'archive_read') return archives.get(c.id).find((a) => a.phase === arg.phase);
        if (cmd === 'change') {
          if (arg.field === 'delete') chats.splice(chats.indexOf(c), 1);
          else if (arg.field === 'reset') delete c.sessions[c.agent];
          else if (arg.field === 'model') c.models[c.agent] = arg.value;
          else c[arg.field] = arg.value;
          return;
        }
        if (cmd === 'stop') {
          pending[c.id]();
          return;
        }
        if (cmd === 'send') {
          c.status = 'running';
          if (!c.messages.length && c.title === '新对话') c.title = arg.text;
          if (arg.context) c.messages.push({ role: 'handoff', agent: c.agent, text: arg.context });
          c.messages.push({ role: 'user', agent: c.agent, text: arg.text });
          const cb = callbacks.get(arg.events.id);
          cb({ index: 0, message: { text: '处理中', activity: '查找文件' } });
          if (arg.text === '等待') await new Promise((r) => (pending[c.id] = r));
          c.messages.push({
            role: arg.text === '等待' ? 'error' : 'assistant',
            agent: c.agent,
            text:
              arg.text === '等待'
                ? '已停止'
                : '**检查完成**\n\n已定位连接管理模块，下一步检查断线重连时的资源释放。' +
                  (c.agent === 'claude' ? '\n\n<img onerror=alert(1)>' : ''),
          });
          c.status = 'waiting';
          c.sessions[c.agent] = { id: 'abc', seen: c.messages.length };
          return structuredClone(c);
        }
        throw Error(cmd);
      },
    };
  });
  await page.goto(pathToFileURL('dist/index.html').href);
  const click = (sel) => page.locator(sel).first().click();
  const shot = (name) => page.screenshot({ path: 'target/ui/' + name + '.png' });
  await page.waitForSelector('.launch');
  await shot('home');
  await page.keyboard.press('Control+Shift+p');
  await page.fill('#commands input', '请检查本次');
  await page.press('#commands input', 'Enter');
  await page.waitForFunction(() => document.querySelector('#idea').value === '请检查本次改动');
  await page.fill('#idea', '');
  const notes = '[data-action="plugin:notes"]';
  for (const action of ['new', 'settings', 'board', 'git-log', 'inbox', 'open']) {
    assert.equal(await page.locator(`button[data-action="${action}"]`).count(), 1, action);
  }
  assert.ok(await page.isDisabled('[data-action=changes]'));
  assert.deepEqual(
    await page
      .locator('[data-slot=right-bottom] button')
      .evaluateAll((buttons) => buttons.map((b) => b.dataset.action)),
    ['plugin:review-prompts', 'git-log'],
  );
  await click(notes);
  await page.locator(notes).click({ button: 'right' });
  await click('.workspace-menu button:has-text("移至右上")');
  await page.waitForSelector('#right-plugin:has-text("项目笔记")');
  assert.ok(await page.isVisible('#projects-heading'));
  assert.equal(await page.locator(notes).count(), 1);
  assert.equal(await page.getAttribute(notes, 'aria-pressed'), 'true');
  await page.fill('#idea', '重启后找回首页草稿');
  await page.reload();
  await page.waitForSelector('#idea');
  assert.equal(await page.inputValue('#idea'), '重启后找回首页草稿');
  await page.fill('#idea', '');
  await page.waitForSelector('[data-slot=right-top] ' + notes);
  await page.locator(notes).click({ button: 'right' });
  await click('.workspace-menu button:has-text("移至左上")');
  await page.locator('[data-slot=left-top] ' + notes).click({ button: 'right' });
  await click('.workspace-menu button:has-text("恢复插件默认位置")');
  await page.waitForSelector('[data-slot=left-bottom] ' + notes);
  await page.locator(notes).click({ button: 'right' });
  await click('.workspace-menu button:has-text("管理插件")');
  await page.waitForSelector('[data-page=tools]:visible');
  assert.equal(await page.innerText('label:has([data-plugin=notes]) .plugin-place'), '左下');
  await click('[data-action=cancel]');
  await click('[data-action=settings]');
  await page.waitForSelector('#settings-form');
  assert.match(await page.locator('#settings-form').innerText(), /AGENT 配置/);
  await click('[data-pref=claude]');
  await click('[data-probe=claude]');
  await page.waitForSelector('[data-status-text=claude]:has-text("启动正常")');
  await shot('settings');
  await page.route('https://api.github.com/**', (route) =>
    route.fulfill({
      json: { tag_name: 'v99.0.0', assets: [{ name: 'latest.json' }] },
      headers: { 'Access-Control-Allow-Origin': '*' },
    }),
  );
  await click('[data-pref=updates]');
  await click('[data-action=update-check]');
  await click('#update-result button');
  await click('#update-result button:has-text("确认安装")');
  await page.waitForSelector('#update-result:has-text("模拟签名验证失败")');
  await page.fill('#update-repo', 'team/custom');
  await click('[data-action=update-check]');
  await page.waitForSelector('#update-result a');
  assert.equal(await page.locator('#update-result button').count(), 0);
  await page.fill('#update-repo', 'Xiao-Yang6666/TernDock');
  const mode = (value) => click(`input[name=theme][value=${value}]`);
  const accent = (value) => click(`input[name=accent][value=${value}]`);
  const expectTheme = async (theme, accent) => {
    await page.waitForSelector(`html[data-theme="${theme}"][data-accent="${accent}"]`);
    assert.equal(
      await page.locator('html').evaluate((el) => getComputedStyle(el).colorScheme),
      theme,
    );
  };
  await expectTheme('dark', 'mint');
  await click('[data-pref=appearance]');
  await shot('appearance-dark');
  await mode('light');
  await accent('iris');
  await expectTheme('light', 'iris');
  await shot('appearance-light');
  await click('#reset-appearance');
  await expectTheme('dark', 'mint');
  await page.emulateMedia({ colorScheme: 'light' });
  await mode('system');
  await expectTheme('light', 'mint');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expectTheme('dark', 'mint');
  await mode('light');
  await page.keyboard.press('Escape');
  await expectTheme('dark', 'mint');
  await click('[data-action=settings]');
  await click('[data-pref=appearance]');
  await accent('sky');
  await click('[data-action=cancel]');
  await expectTheme('dark', 'mint');
  await click('#home-agent');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  assert.match(await page.innerText('#home-agent'), /Claude Code/);
  await click('#home-agent');
  await click('[role=option][data-value=codex]');
  await click('#home-model');
  await click('#home-model-options [data-value="gpt-6.3-astra"]');
  await click('#bar [data-action=new]');
  await click('.choose');
  await page.waitForSelector('#prompt');
  assert.equal(await page.innerText('.intro h2'), '开始新对话');
  assert.equal(await page.innerText('.intro-project'), 'TernTTY');
  assert.equal(await page.locator('[data-action=suggest]:visible').count(), 3);
  await page.waitForSelector('.file-row');
  await click('.folder-row');
  await click('.file-row:not(.folder-row)');
  assert.equal(await page.inputValue('#prompt'), '');
  await page.waitForSelector('#preview .source');
  assert.match(await page.innerText('#reader'), /fn main/);
  await shot('preview');
  assert.equal(await page.locator('.tool-rail [data-slot]').count(), 4);
  assert.equal(await page.locator('button[data-action=settings]').count(), 1);
  await click('[data-slot=left-bottom] [data-action="plugin:notes"]');
  assert.match(await page.innerText('#left-plugin'), /<script>/);
  assert.equal(await page.locator('#left-plugin script').count(), 0);
  await click(notes);
  assert.ok(await page.isHidden('#left'));
  assert.equal(await page.getAttribute(notes, 'aria-pressed'), 'false');
  assert.ok(await page.isVisible('#preview .source'));
  await click('[data-action=projects]');
  await click('[data-slot=right-bottom] [data-action="plugin:review-prompts"]');
  await click('#right-plugin [data-insert]');
  assert.match(await page.inputValue('#prompt'), /请检查本次改动/);
  await page.fill('#prompt', '');
  await click('[data-action=files]');
  await page.setViewportSize({ width: 1640, height: 900 });
  await page.keyboard.press('Control+Shift+f');
  await page.fill('#find-input', 'println');
  await click('[data-action=projects]');
  await click('[data-action=find]');
  assert.equal(await page.inputValue('#find-input'), 'println');
  await click('[data-hit]');
  await page.waitForSelector('.cm-editor');
  await page.waitForSelector('#line-jump:has-text("行 2")');
  await shot('ide');
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' // draft');
  await page.waitForSelector('#dirty-files:visible');
  await page.evaluate(() => {
    window.beforeTheme = document.querySelector('#prompt');
  });
  await click('[data-action=settings]');
  await click('[data-pref=appearance]');
  await mode('light');
  await accent('sky');
  await click('#settings-form [type=submit]');
  await page.waitForSelector('#modal', { state: 'hidden' });
  await expectTheme('light', 'sky');
  assert.ok(await page.evaluate(() => window.beforeTheme === document.querySelector('#prompt')));
  assert.equal(
    await page.locator('.cm-editor').evaluate((el) => getComputedStyle(el).backgroundColor),
    'rgb(255, 255, 255)',
  );
  assert.match(await page.innerText('.cm-content'), /draft/);
  await shot('ide-light');
  await click('[data-action=settings]');
  await click('[data-pref=appearance]');
  assert.ok(await page.isChecked('input[name=theme][value=light]'));
  assert.ok(await page.isChecked('input[name=accent][value=sky]'));
  await click('#reset-appearance');
  await click('#settings-form [type=submit]');
  await page.waitForSelector('#modal', { state: 'hidden' });
  await expectTheme('dark', 'mint');
  await click('[data-action=preview-close]');
  await click('#dirty-files');
  await click('#dirty-list button');
  await page.waitForSelector('.cm-line:has-text("draft")');
  await page.keyboard.press('Control+s');
  await page.waitForSelector('#dirty-files', { state: 'hidden' });
  await click('#code-return');
  await click('[data-action=projects]');
  await page.waitForSelector('#reader .source');
  await page.setViewportSize({ width: 1620, height: 940 });
  const sourceLine = page.locator('#reader .source > [data-line="1"]');
  await sourceLine.click({ button: 'right' });
  await page.waitForSelector('.line-commit:has-text("周航")');
  await shot('git-context');
  await click('.line-commit');
  await page.waitForSelector('.commit-message:has-text("恢复最近")');
  await click('#git-close');
  await sourceLine.click({ button: 'right' });
  await click('.workspace-menu button:has-text("显示行提交人")');
  await page.waitForSelector('.blame-mark:has-text("周航")');
  await click('.blame-mark:has-text("周航")');
  await page.waitForSelector('.commit-message:has-text("恢复最近")');
  assert.equal(await page.locator('.commit-row').count(), 12);
  assert.equal(await page.locator('.commit-row.chosen code').innerText(), '3481fa0e');
  assert.equal(await page.locator('.commit-graph').first().locator('path').count(), 2);
  await page.mouse.move(300, 300);
  await shot('git-history');
  await click('.commit-files [data-file="0"]');
  await page.waitForSelector('.compare-body .added:has-text("restore_session")');
  assert.ok((await page.locator('#modal').boundingBox()).width > 1500);
  await page.keyboard.press('Escape');
  await page.waitForSelector('#modal', { state: 'hidden' });
  assert.ok(await page.isVisible('#git-panel'));
  await click('.commit-to-chat');
  assert.match(await page.inputValue('#prompt'), /3481fa0e/);
  await page.fill('#prompt', '');
  await page.fill('#log-query', '光标');
  await page.waitForSelector('.commit-message:has-text("光标")');
  assert.equal(await page.locator('.commit-row').count(), 1);
  await sourceLine.click({ button: 'right' });
  await click('.workspace-menu button:has-text("查看此行提交记录")');
  await page.waitForSelector('.history-scope:has-text("第 1 行")');
  await page.waitForSelector('.commit-message:has-text("恢复最近")');
  await click('#git-close');
  await page.setViewportSize({ width: 1180, height: 765 });
  await page.fill('#prompt', '保留草稿');
  assert.equal(await page.locator('[data-action=suggest]:visible').count(), 0);
  await page.evaluate(() => {
    window.savedPrompt = document.querySelector('#prompt');
  });
  await click('#navigation [data-action=board]');
  await page.waitForSelector('#board-panel .card');
  assert.ok(await page.isVisible('#preview .source'));
  assert.equal(
    await page.evaluate(
      () =>
        document.querySelector('#workspace').getBoundingClientRect().bottom <=
        document.querySelector('#board-panel').getBoundingClientRect().top,
    ),
    true,
  );
  await page.keyboard.press('Escape');
  await page.waitForSelector('#board-panel', { state: 'hidden' });
  assert.equal(
    await page.evaluate(() => window.savedPrompt === document.querySelector('#prompt')),
    true,
  );
  assert.equal(await page.inputValue('#prompt'), '保留草稿');
  await page.fill('#prompt', '');
  await click('.file-row:has-text("README.md")');
  await page.waitForSelector('#reader h1');
  assert.equal(await page.locator('#reader img').count(), 0);
  await click('.preview-bar .btn');
  await page.waitForSelector('#reader .source');
  await page.keyboard.press('Escape');
  await click('.rail-tool[data-action=changes]');
  await click('.git-entry:has-text("main.rs")');
  await page.waitForSelector('#modal .compare-body .added');
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.waitForSelector('#modal .compare-body .diff-columns .added');
  assert.equal(await page.locator('#modal .compare-body .gap').count(), 1);
  await shot('diff');
  await click('#modal .compare-body [data-mode=inline]');
  await page.waitForSelector('#modal .compare-body .diff-inline');
  await click('#modal .compare-body [data-mode=split]');
  await page.setViewportSize({ width: 1180, height: 765 });
  await click('#modal [data-action=cancel]');
  await click('.rail-tool[data-action=files]');
  await click('.file-item [data-action=reference]');
  assert.match(await page.inputValue('#prompt'), /src\/main.rs/);
  assert.equal(await page.locator('#preview').isVisible(), false);
  assert.match(await page.innerText('#model'), /gpt-6.3-astra/);
  await click('#model');
  await click('#model-options [data-value="gpt-6.2-sol"]');
  await page.waitForSelector('#model:has-text("gpt-6.2-sol")');
  assert.match(await page.inputValue('#prompt'), /src\/main.rs/);
  await shot('new');
  for (const side of ['left', 'right']) {
    const grip = await page.locator('#' + side + '-grip').boundingBox();
    const pane = page.locator('#' + side);
    const start = (await pane.boundingBox()).width;
    await page.mouse.move(grip.x, 200);
    await page.mouse.down();
    await page.mouse.move(grip.x + (side === 'left' ? 25 : -25), 200, { steps: 4 });
    await page.mouse.up();
    assert.ok(
      (await pane.boundingBox()).width > start,
      JSON.stringify({
        side,
        start,
        grip,
        end: await pane.boundingBox(),
        target: await page.evaluate(
          ([x, y]) => document.elementFromPoint(x, y)?.outerHTML.slice(0, 130),
          [grip.x, 200],
        ),
      }),
    );
    await page.mouse.down();
    await page.mouse.move(grip.x, 200, { steps: 4 });
    await page.mouse.up();
  }
  await page.keyboard.press('Control+b');
  assert.equal(await page.locator('#left').isVisible(), false);
  await page.keyboard.press('Control+b');
  await page.keyboard.press('Control+Alt+b');
  assert.equal(await page.locator('#right').isVisible(), false);
  await page.keyboard.press('Control+Alt+b');
  await click('[data-action=folder]');
  assert.equal(await page.locator('.leaf').count(), 0);
  await click('[data-action=folder]');
  await page.waitForSelector('.leaf');
  await page.locator('#prompt').fill('检查 SSH 连接管理模块');
  await click('.send');
  await page.waitForSelector('.assistant');
  assert.equal(await page.locator('.assistant img').count(), 0);
  await click('#agent');
  const popup = page.locator('#agent-options');
  assert.equal(await popup.locator('[role=option]').count(), 3);
  assert.equal(
    await popup.evaluate((el) => getComputedStyle(el).backgroundColor),
    'rgb(27, 32, 40)',
  );
  assert.equal(
    await popup.locator('[data-value=claude]').evaluate((el) => getComputedStyle(el).color),
    'rgb(225, 230, 237)',
  );
  const box = await popup.boundingBox();
  assert.ok(box.y + box.height < (await page.locator('#agent').boundingBox()).y);
  await shot('picker');
  await page.keyboard.press('Escape');
  await popup.waitFor({ state: 'hidden' });
  await click('#agent');
  await click('#agent-options [data-value=claude]');
  await page.waitForSelector('.composer .transfer');
  assert.match(await page.innerText('#model'), /默认模型/);
  await click('#model');
  await click('#model-options [data-value="*"]');
  await page.fill('#custom-model input', 'custom-sonnet');
  await click('#custom-model button');
  await page.waitForSelector('#model:has-text("custom-sonnet")');
  await click('.composer summary');
  assert.match(await page.inputValue('#context'), /SSH/);
  await page.fill('#prompt', '继续');
  await shot('transfer');
  await page.keyboard.press('Control+b');
  await page.keyboard.press('Control+b');
  await page.setViewportSize({ width: 850, height: 580 });
  await shot('narrow');
  assert.equal(await page.locator('#right').isVisible(), false);
  await click('[data-action=inbox]');
  await page.waitForSelector('#inbox-list:has-text("暂无待确认问题")');
  assert.ok(await page.isHidden('#left'));
  assert.ok(await page.isVisible('#prompt'));
  assert.equal(await page.inputValue('#prompt'), '继续');
  assert.equal(await page.locator('.tool-rail:visible').count(), 2);
  assert.ok(await page.isHidden('#modal'));
  await click('[data-action=files]');
  await click('[data-action=projects]');
  await page.setViewportSize({ width: 1180, height: 765 });
  await click('.send');
  await page.waitForSelector('#messages .assistant .body:has-text("onerror")');
  assert.equal(await page.locator('.assistant img').count(), 0);
  await click('#agent');
  await click('#agent-options [data-value=codex]');
  await page.waitForSelector('.composer .transfer');
  await click('.composer summary');
  assert.doesNotMatch(await page.inputValue('#context'), /SSH/);
  assert.match(await page.innerText('#model'), /gpt-6.2-sol/);
  await click('[data-action=clear]');
  await page.fill('#prompt', '等待');
  await click('.send');
  await page.waitForSelector('.stop');
  await click('[data-action=board]');
  assert.equal(await page.locator('#view').isVisible(), true);
  assert.equal(await page.locator('#board-panel').isVisible(), true);
  await click('[data-status=running] .card');
  assert.equal(await page.locator('#board-panel').isVisible(), false);
  assert.equal(await page.locator('#view').isVisible(), true);
  await click('.stop');
  await page.waitForSelector('.failure');
  await click('[data-action=done]');
  await page.waitForSelector('.contextbar .done');
  await click('[data-action=home]');
  await click('[data-agent=agy]');
  await click('[data-dir]');
  await click('[data-action=rename]');
  await page.fill('#rename input', '优化首页布局');
  await click('#rename button');
  await page.waitForSelector('.name:has-text("优化首页布局")');
  assert.equal(await page.innerText('.intro h2'), '优化首页布局');
  assert.equal(await page.inputValue('#prompt'), '优化首页布局');
  assert.equal(await page.locator('[data-action=suggest]').count(), 0);
  assert.equal(await page.getAttribute('.intro-project', 'title'), 'E:\\Dev\\TernTTY');
  await click('[data-action=board]');
  await page.waitForSelector('[data-status=todo] .card');
  await click('#projects');
  await click('#projects-options [role=option]:last-child');
  assert.match(await page.innerText('#projects'), /TernTTY/);
  await page.waitForSelector('#toast', { state: 'hidden', timeout: 9000 });
  await shot('board');
  await page.locator('[data-status=todo] .card').dragTo(page.locator('[data-status=waiting]'));
  await page.waitForSelector('[data-status=waiting] .card');
  await click('[data-action=home]');
  await shot('recent');
  await page.fill('#search input', 'SSH');
  assert.equal(await page.locator('.leaf').count(), 1);
  await click('.leaf');
  await page.waitForSelector('.contextbar .done');
  await click('[data-action=options]');
  await click('[data-action=remove]');
  await click('[data-action=delete]');
  await page.waitForSelector('.launch');
  await page.fill('#idea', '查看构建流程');
  await page.click('#begin');
  await page.waitForSelector('.assistant');
  assert.doesNotMatch(await page.innerText('#right'), /当前任务|对话大纲/);
  await page.click('[data-action=home]');
  await page.waitForSelector('.launch');
  await page.click('#tree [data-action=in-project]');
  await page.waitForSelector('#prompt');
  assert.equal(await page.locator('.leaf').count(), 3);
  await page.fill('#prompt', '整理项目配置');
  await page.click('.send');
  await page.waitForSelector('.assistant');
  await page.waitForSelector('#files .file-row');
  await page.waitForSelector('#toast', { state: 'hidden', timeout: 9000 });
  await shot('workspace');
  await page.fill('#prompt', '/arch');
  await click('#local-commands [data-action=archive]');
  await page.waitForSelector('#phase-summary');
  await shot('archive');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.assistant').count(), 1);
  await click('#model');
  await shot('model');
  await page.keyboard.press('Escape');
  await page.fill('#prompt', '先别发送');
  await click('#navigation [data-action=board]');
  await click('[data-action=board-add]');
  await page.fill('#task-title', '明天整理日志');
  await click('#queue-task [type=submit]');
  await page.waitForSelector('.column[data-status=todo] .card:has-text("明天整理日志")');
  assert.equal(await page.inputValue('#prompt'), '先别发送');
  await click('.card:has-text("明天整理日志")');
  await page.waitForSelector('.name:has-text("明天整理日志")');
  assert.equal(await page.inputValue('#prompt'), '明天整理日志');
  assert.equal(await page.innerText('.intro h2'), '明天整理日志');
  await page.fill('#prompt', '保留自己补充的要求');
  await click('[data-action=rename]');
  await page.fill('#rename input', '整理 <日志> & 归档');
  await click('#rename button');
  await page.waitForSelector('.intro h2:has-text("整理 <日志> & 归档")');
  assert.equal(await page.inputValue('#prompt'), '保留自己补充的要求');
  await page.fill('#prompt', '');
  await click('[data-action=rename]');
  await page.fill('#rename input', '今天整理日志');
  await click('#rename button');
  await page.waitForSelector('.intro h2:has-text("今天整理日志")');
  assert.equal(await page.inputValue('#prompt'), '');
  assert.equal(await page.locator('.assistant').count(), 0);
  await page.fill('#prompt', '修复 SSH 断线后的重连逻辑，并补充回归测试');
  await click('.send');
  await page.waitForSelector('.assistant');
  await page.fill('#prompt', '/archive');
  await page.press('#prompt', 'Enter');
  await page.fill('#phase-title', '定位 SSH 重连问题');
  await page.fill(
    '#phase-summary',
    '已完成\n定位 SSH 连接管理模块，确认需检查断线重连时的资源释放。\n\n下一步\n修复重连逻辑，并补充回归测试。',
  );
  await click('#archive-form [type=submit]');
  await page.waitForSelector('.phase-intro');
  assert.equal(await page.inputValue('#prompt'), '');
  assert.match(await page.inputValue('#context'), /定位 SSH/);
  await click('.phase-intro [data-action=history]');
  await page.waitForSelector('#archive-content h3');
  await shot('history');
  await click('[data-tab=original]');
  assert.match(await page.innerText('#archive-content'), /修复 SSH/);
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1640, height: 890 });
  await click('#bar [data-action=new]');
  await page.waitForSelector('.recent-project');
  assert.equal(await page.innerText('.recent-project strong'), 'TernTTY');
  assert.equal(await page.innerText('.recent-project small'), 'E:\\Dev\\TernTTY');
  await page.waitForSelector('#toast', { state: 'hidden', timeout: 9000 });
  await shot('projects');
  await page.keyboard.press('Escape');
  const otherTab = page.locator('#tabs [data-tab-id]:has-text("整理项目配置")');
  await otherTab.click({ button: 'right' });
  await page.waitForSelector('.workspace-menu');
  await shot('menu');
  await click('.workspace-menu button:has-text("在右侧打开")');
  await page.waitForSelector('#peer-prompt');
  await page.fill('#prompt', '归档后的草稿');
  assert.equal(await page.inputValue('#peer-prompt'), '先别发送');
  await page.click('#peer-prompt');
  await page.fill('#prompt', '右侧草稿');
  assert.equal(await page.inputValue('#peer-prompt'), '归档后的草稿');
  assert.equal(await page.innerText('#view .name span'), '整理项目配置');
  const splitGrip = await page.locator('#split-grip').boundingBox();
  await page.mouse.move(splitGrip.x, splitGrip.y + 80);
  await page.mouse.down();
  await page.mouse.move(splitGrip.x + 78, splitGrip.y + 80, { steps: 6 });
  await page.mouse.up();
  assert.ok((await page.locator('#split-grip').boundingBox()).x > splitGrip.x + 45);
  await page.mouse.move(680, 385);
  await shot('split');
  await page.press('#prompt', 'Enter');
  await page.waitForSelector('#view .user:has-text("右侧草稿")');
  assert.equal(await page.inputValue('#peer-prompt'), '归档后的草稿');
  await click('#bar [data-action=split]');
  assert.equal(await page.isVisible('#peer'), false);
  const archivedTab = page.locator('#tabs [data-tab-id]:has-text("今天整理日志")');
  await archivedTab.dragTo(page.locator('#panes'), { targetPosition: { x: 80, y: 160 } });
  await page.waitForSelector('#peer-prompt');
  assert.ok(
    (await page.locator('#peer').boundingBox()).x < (await page.locator('#view').boundingBox()).x,
  );
  const firstTab = page.locator('#tabs [data-tab-id]').first();
  await archivedTab.dragTo(firstTab, { targetPosition: { x: 3, y: 9 } });
  assert.match(await firstTab.innerText(), /今天整理日志/);
  const thirdTab = page.locator('#tabs [data-tab-id]:has-text("查看构建流程")');
  const rightEdge = (await page.locator('#panes').boundingBox()).width - 40;
  await thirdTab.dragTo(page.locator('#panes'), { targetPosition: { x: rightEdge, y: 155 } });
  await page.waitForSelector('#view .name:has-text("查看构建流程")');
  assert.match(await page.innerText('#peer .name'), /今天整理日志/);
  assert.equal(await page.inputValue('#peer-prompt'), '归档后的草稿');
  await click('.rail-tool[data-action=changes]');
  await page.locator('.git-entry:has-text("main.rs")').click({ button: 'right' });
  await click('.workspace-menu button:has-text("查看差异")');
  await page.waitForSelector('#modal .compare-body .diff-columns');
  await page.keyboard.press('Escape');
  await click('.rail-tool[data-action=files]');
  await page.locator('.folder-row').first().click({ button: 'right' });
  assert.ok(await page.isVisible('.workspace-menu button:has-text("复制完整路径")'));
  await page.keyboard.press('Escape');
  await page.waitForSelector('.workspace-menu', { state: 'hidden' });
  await page.fill('#prompt', '等待');
  await page.click('#view .send');
  await page.waitForSelector('#view .stop');
  await page.click('#peer-prompt');
  await page.fill('#prompt', '并行修改');
  await page.click('#view .send');
  await page.waitForSelector('#send-review:has-text("同一目录")');
  await click('#isolate');
  await page.waitForSelector('#create-worktree');
  await page.keyboard.press('Escape');
  assert.equal(await page.inputValue('#prompt'), '并行修改');
  await page.click('#view .send');
  await click('#send-once');
  await page.waitForSelector('#view .user:has-text("并行修改")');
  await page.click('#peer-prompt');
  await page.click('#view .stop');
  await page.waitForSelector('#view .stop', { state: 'hidden' });
  await page.evaluate(() =>
    window.__TAURI_INTERNALS__.invoke('fixture_long_history', {
      id: document.querySelector('#tabs .on').dataset.tabId,
    }),
  );
  await click('#tabs .on [data-action=chat]');
  await page.waitForSelector('#view #msg-1999', { state: 'attached' });
  assert.equal(await page.locator('#view #messages article').count(), 80);
  await click('#view .older');
  assert.equal(await page.locator('#view #messages article').count(), 160);
  assert.equal(await page.locator('#view #msg-1840').count(), 1);
  assert.deepEqual(errors, []);
  console.log('PASS home/chat, safe rendering, handoff, stop, board, rename, search and delete');
} finally {
  await browser.close();
}
