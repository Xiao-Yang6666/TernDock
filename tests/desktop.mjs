// Debug build only. Isolated DB, WebView profile and fake tools. No model/network calls.
import { chromium } from 'playwright-core';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, mkdtempSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from 'node:net';
import assert from 'node:assert/strict';
// Keep WebView2's profile on the user volume. The hosted runner's workspace is a separate drive.
const root = mkdtempSync(
  process.env.CI && process.env.LOCALAPPDATA
    ? resolve(process.env.LOCALAPPDATA, 'TernDock-smoke-')
    : resolve('target/smoke/db-'),
);
mkdirSync(resolve(root, 'project/src'), { recursive: true });
mkdirSync(resolve(root, 'plugins/example-panel'), { recursive: true });
writeFileSync(
  resolve(root, 'plugins/example-panel/plugin.json'),
  readFileSync('plugins/example-panel/plugin.json'),
);
writeFileSync(resolve(root, 'project/src/main.rs'), 'fn main() {}');
writeFileSync(resolve(root, 'settings.json'), JSON.stringify({ auto_update: false }));
const gitDir = dirname(
  execFileSync('where.exe', ['git.exe'], { encoding: 'utf8' }).split(/\r?\n/)[0],
);
const git = (...args) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true });
git('init', '-q', '-b', 'main');
git('add', 'project/src/main.rs');
git(
  '-c',
  'user.name=Test',
  '-c',
  'user.email=test@example.invalid',
  '-c',
  'commit.gpgsign=false',
  'commit',
  '-qm',
  'initial',
);
git('config', 'user.name', 'Test');
git('config', 'user.email', 'test@example.invalid');
git('config', 'commit.gpgsign', 'false');
const tracked = resolve(root, 'project/src/历史 文件.txt');
writeFileSync(tracked, 'original\nstable\n');
git('add', 'project/src/历史 文件.txt');
git('commit', '-qm', 'add history file');
git('switch', '-qc', 'feature/trace');
writeFileSync(tracked, 'revised\nstable\n');
git('commit', '-qam', 'trace edits');
const feature = git('rev-parse', 'HEAD').trim();
git('tag', 'trace-v1');
git('switch', '-q', 'main');
writeFileSync(resolve(root, 'project/readme.txt'), 'main\n');
git('add', 'project/readme.txt');
git('commit', '-qm', 'main change');
git('merge', '-q', '--no-ff', 'feature/trace', '-m', 'merge trace');
writeFileSync(tracked, 'new local line\nrevised\nstable\n');
writeFileSync(resolve(root, 'project/src/main.rs'), 'fn main() { println!("ok"); }');
writeFileSync(resolve(root, 'project/新 文件.md'), '# Welcome');
mkdirSync(resolve(root, 'project/src/main/java/com/example/demo'), { recursive: true });
mkdirSync(resolve(root, 'project/src/main/resources'), { recursive: true });
writeFileSync(
  resolve(root, 'project/src/main/java/com/example/demo/DemoApplication.java'),
  'class DemoApplication {}',
);
const mockDir = resolve('target/smoke');
for (const p of ['codex', 'agy', 'claude']) assert(existsSync(resolve(mockDir, p + '.exe')));
async function checkExit(page, label) {
  await page.evaluate(() =>
    window.__TAURI_INTERNALS__.invoke('plugin:event|emit_to', {
      target: { kind: 'Window', label: 'main' },
      event: 'tauri://close-requested',
      payload: null,
    }),
  );
  await page.waitForSelector('#exit-guard[open]:has-text("' + label + '")');
  await page.screenshot({ path: 'target/ui/exit-guard.png' });
  await page.click('#exit-guard button:has-text("取消")');
}
async function launch(check) {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  server.close();
  const env = {
    ...process.env,
    TERNDOCK_TEST_DIR: root,
    WEBVIEW2_USER_DATA_FOLDER: resolve(root, 'profile'),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
      '--remote-debugging-port=' +
      port +
      ' --disable-gpu --disable-background-timer-throttling --disable-renderer-backgrounding',
  };
  for (const k of Object.keys(env)) if (k.toLowerCase() === 'path') delete env[k];
  env.PATH = [mockDir, gitDir, process.env.PATH].join(';');
  env.CODEX_HOME = resolve(root, 'mock-codex');
  const app = spawn(resolve('target/debug/terndock.exe'), [], { env, windowsHide: true });
  app.stderr.on('data', (bytes) => console.error(bytes.toString().slice(0, 500)));
  let browser, lastError;
  try {
    for (let n = 0; n < 180 && !browser; n++) {
      if (app.exitCode !== null) throw Error('Desktop exited: ' + app.exitCode);
      await delay(170);
      try {
        browser = await chromium.connectOverCDP('http://127.0.0.1:' + port, { timeout: 1200 });
      } catch (error) {
        lastError = error;
      }
    }
    if (!browser) {
      console.error('Startup state', {
        profile: existsSync(env.WEBVIEW2_USER_DATA_FOLDER),
        database: existsSync(resolve(root, 'workspace.sqlite')),
      });
      console.error(
        execFileSync(
          'powershell.exe',
          [
            '-NoProfile',
            '-Command',
            'Get-Process terndock,msedgewebview2 -ErrorAction SilentlyContinue | Select-Object ProcessName,Id,Responding,MainWindowTitle | Format-Table; exit 0',
          ],
          { encoding: 'utf8', windowsHide: true },
        ),
      );
    }
    assert(browser, 'WebView was not available: ' + lastError);
    let page;
    for (let n = 0; n < 50 && !page; n++) {
      page = browser.contexts()[0]?.pages()[0];
      await delay(90);
    }
    // The Windows CI virtual screen can force the compact, single-sidebar layout.
    // Exercise both sidebars here. tests/ui.mjs separately covers compact widths.
    await page.setViewportSize({ width: 1280, height: 820 });
    page.setDefaultTimeout(process.env.CI ? 15000 : 6000);
    page.on('pageerror', (e) => console.error(e.message));
    await page.waitForSelector('.launch, #prompt', { timeout: 20000 });
    try {
      const second = spawn(resolve('target/debug/terndock.exe'), [], { env, windowsHide: true });
      const [exit] = await once(second, 'exit');
      assert.equal(exit, 0);
      await check(page);
    } catch (e) {
      console.log((await page.locator('body').innerText()).slice(-1000));
      throw e;
    }
  } finally {
    if (browser) await browser.close();
    if (app.exitCode === null) {
      app.kill();
      await once(app, 'exit');
    }
    await delay(450);
  }
}
await launch(async (page) => {
  await page.evaluate(
    async (dir) => {
      await window.__TAURI_INTERNALS__.invoke('create', { dir, agent: 'codex' });
    },
    resolve(root, 'project'),
  );
  await page.click('[data-action=refresh]');
  await page.click('.leaf');
  await page.click('#navigation [data-action=settings]');
  await page.click('[data-pref=claude]');
  await page.fill('#exe-claude', resolve(root, 'nonexistent.exe'));
  await page.click('#settings-form [type=submit]');
  await page.waitForSelector('#pref-result:has-text("路径无效")');
  await page.click('[data-auto=claude]');
  await page.fill('#default-claude', 'opus');
  await page.click('[data-connect=claude]');
  await page.click('[data-page=claude] .connection-confirm button');
  await page.waitForSelector('[data-status-text=claude]:has-text("连接成功")');
  await page.click('[data-pref=tools]');
  await page.check('[data-plugin=review-prompts]');
  await page.check('[data-plugin=example-panel]');
  await page.uncheck('#auto-archive');
  await page.click('#settings-form [type=submit]');
  await page.waitForSelector('#modal', { state: 'hidden' });
  await page.click('[data-slot=left-top] [data-action="plugin:example-panel"]');
  await page.waitForSelector('#left-plugin:has-text("提交前检查")');
  await page.click('[data-action=projects]');
  await page.click('[data-slot=right-bottom] [data-action="plugin:review-prompts"]');
  await page.click('#right-plugin [data-insert="0"]');
  await page.click('#right-tools [data-action=files]');
  assert.match(await page.inputValue('#prompt'), /检查当前改动/);
  await page.fill('#prompt', '');
  await page.click('[data-action=new-file]');
  await page.fill('#create-code input', 'src/编辑测试.rs');
  await page.click('#create-code button');
  await page.waitForSelector('.cm-content');
  await page.keyboard.insertText('fn navigate_here() { println!("OK"); }');
  await page.keyboard.press('Control+s');
  await page.waitForSelector('#dirty-files', { state: 'hidden' });
  assert.match(readFileSync(resolve(root, 'project/src/编辑测试.rs'), 'utf8'), /navigate_here/);
  await page.keyboard.press('Control+Shift+f');
  await page.fill('#find-input', 'navigate_here');
  await page.click('[data-hit]');
  await page.waitForSelector('#line-jump:has-text("列 17")');
  await page.keyboard.press('F12');
  await page.waitForSelector('[data-kind=symbol][aria-pressed=true]');
  await page.click('[data-hit]');
  await page.waitForSelector('.cm-content');
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' // draft');
  await page.waitForSelector('#dirty-files:visible');
  await checkExit(page, '未保存的文件');
  writeFileSync(resolve(root, 'project/src/编辑测试.rs'), 'fn changed_externally() {}');
  await page.keyboard.press('Control+s');
  await page.waitForSelector('#editor-status:has-text("磁盘文件已变化")');
  assert.match(
    readFileSync(resolve(root, 'project/src/编辑测试.rs'), 'utf8'),
    /changed_externally/,
  );
  await page.click('#code-return');
  await page.click('#discard-code');
  await page.waitForSelector('.source:has-text("changed_externally")');
  await page.click('[data-action=preview-close]');
  await page.click('[data-action=projects]');
  await page.click('[data-action=terminal]');
  await page.waitForSelector('.terminal-name:has-text("powershell")', { timeout: 12000 });
  await checkExit(page, '将关闭的终端');
  await page.click('.xterm-screen');
  await page.waitForSelector('.xterm-rows:has-text("PS ")', { timeout: 12000 });
  await page.keyboard.type('$n=125; echo ($n*17)');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.xterm-rows:has-text("2125")');
  await page.click('#navigation [data-action=settings]');
  await page.click('[data-pref=appearance]');
  await page.click('input[name=theme][value=light]');
  await page.click('input[name=accent][value=iris]');
  await page.click('#settings-form [type=submit]');
  await page.waitForSelector('#modal', { state: 'hidden' });
  assert.deepEqual(JSON.parse(readFileSync(resolve(root, 'settings.json'), 'utf8')).appearance, {
    theme: 'light',
    accent: 'iris',
  });
  await page.waitForSelector('#terminal-panel .xterm-rows:has-text("2125")');
  assert.equal(
    await page
      .locator('.xterm-scrollable-element')
      .evaluate((el) => getComputedStyle(el).backgroundColor),
    'rgb(255, 255, 255)',
  );
  assert.equal(
    await page.locator('.xterm-rows').evaluate((el) => getComputedStyle(el).color),
    'rgb(28, 41, 57)',
  );
  await page.screenshot({ path: 'target/ui/terminal-light.png' });
  await page.click('.terminal-hide');
  await page.click('[data-action=terminal]');
  await page.keyboard.type('echo ($n*19)');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.xterm-rows:has-text("2375")');
  await page.screenshot({ path: 'target/ui/terminal.png' });
  await page.click('.terminal-stop');
  await page.waitForSelector('#terminal-panel', { state: 'hidden' });
  await page.click('#files .folder-row');
  await page.click('#files .folder-row:has-text("main")');
  await page.click('#files .folder-row:has-text("java/com/example/demo")');
  await page.waitForSelector('.file-row:has-text("DemoApplication.java")');
  await page.waitForSelector('.folder-row:has-text("resources")');
  await page.click('#files .file-row:has-text("历史 文件.txt")');
  const line = page.locator('#reader .source > [data-line="2"]');
  await line.click({ button: 'right' });
  await page.waitForSelector('.line-commit:has-text("trace edits")');
  await page.click('.workspace-menu button:has-text("显示行提交人")');
  await page.waitForSelector('.blame-mark:has-text("未提交")');
  await page.waitForSelector('.blame-mark:has-text("Test")');
  await line.locator('button').click();
  await page.waitForSelector('.commit-message:has-text("trace edits")');
  assert.equal(await page.locator('.commit-row.chosen').getAttribute('data-sha'), feature);
  await page.click('.commit-files button:has-text("历史 文件.txt")');
  await page.waitForSelector('.compare-body .removed:has-text("original")');
  await page.waitForSelector('.compare-body .added:has-text("revised")');
  await page.keyboard.press('Escape');
  await page.click('.commit-row:has-text("merge trace")');
  await page.waitForSelector('.git-detail select');
  await page.selectOption('.git-detail select', '1');
  await page.waitForSelector('.commit-files button:has-text("readme.txt")');
  await page.click('.branch-item:has-text("feature/trace")');
  await page.waitForSelector('.commit-message:has-text("trace edits")');
  assert.equal(await page.locator('.commit-row:has-text("merge trace")').count(), 0);
  await line.click({ button: 'right' });
  await page.click('.workspace-menu button:has-text("查看此行提交记录")');
  await page.waitForSelector('.commit-message:has-text("trace edits")');
  assert.equal(await page.locator('.commit-row').count(), 2);
  await page.click('.commit-row:has-text("add history file")');
  await page.waitForSelector('.commit-files [data-code=A]');
  await page.click('.preview-bar [data-action=file-history]');
  await page.waitForSelector('.commit-message:has-text("trace edits")');
  await page.click('#git-close');
  await page.click('#files .file-row:has-text("main.rs")');
  await page.waitForSelector('#reader .source');
  assert.match(await page.innerText('#reader'), /println/);
  assert.equal(await page.inputValue('#prompt'), '');
  await page.keyboard.press('Escape');
  await page.click('.file-item:has-text("main.rs") [data-action=reference]');
  assert.match(await page.inputValue('#prompt'), /src\/main.rs/);
  await page.click('[data-action=changes]');
  await page.waitForSelector('.git-summary:has-text("main")');
  await page.click('.git-entry:has-text("main.rs")');
  await page.waitForSelector('.compare-body .removed');
  assert.match(await page.innerText('.compare-body'), /println/);
  await page.keyboard.press('Escape');
  await page.click('.git-entry:has-text("新 文件.md")');
  await page.waitForSelector('.compare-body .added:has-text("Welcome")');
  await page.keyboard.press('Escape');
  await page.click('.change:has-text("新 文件.md") [data-action=stage]');
  await page.waitForSelector('.change:has-text("新 文件.md") [data-action=unstage]');
  assert.match(git('diff', '--cached', '--name-only', '-z'), /新 文件.md/);
  await page.click('.git-entry:has-text("新 文件.md")');
  await page.waitForSelector('.compare-body .added:has-text("Welcome")');
  await page.keyboard.press('Escape');
  await page.click('.change:has-text("新 文件.md") [data-action=unstage]');
  await page.waitForSelector('.change:has-text("新 文件.md") [data-action=stage]');
  assert.equal(git('diff', '--cached', '--name-only'), '');
  await page.click('#model');
  await page.click('#model-options [data-value="gpt-6.3-astra"]');
  await page.waitForSelector('#model:has-text("gpt-6.3-astra")');
  async function turn(tool, verify) {
    if (tool) {
      await page.click('#agent');
      await page.click('#agent-options [data-value="' + tool + '"]');
    }
    if (tool) await page.waitForSelector('.composer .transfer');
    if (tool === 'claude') await page.waitForSelector('#model:has-text("opus")');
    if (tool === 'claude' || tool === 'agy') {
      const model = tool === 'claude' ? 'opus' : 'gemini-4-neon-high';
      await page.click('#model');
      await page.click('#model-options [data-value="' + model + '"]');
      await page.waitForSelector('#model:has-text("' + model + '")');
    }
    await page.fill('#prompt', 'continue');
    await page.click('.send');
    await page.waitForSelector('.assistant .body:has-text("' + verify + '")');
    await page.waitForSelector('.contextbar .waiting');
  }
  await turn(null, 'CODEX_OK');
  assert.equal(await page.locator('.assistant .body').innerText(), 'CODEX_OK');
  await page.click('.usage-link');
  await page.waitForSelector('.usage-report:has-text("77")');
  await page.waitForSelector('.usage-report:has-text("42")');
  await page.click('#project-usage');
  await page.waitForSelector('#project-totals:has-text("77")');
  await page.screenshot({ path: 'target/ui/usage.png' });
  await page.fill('#budget-count', '20');
  await page.click('#input-budget button');
  await page.keyboard.press('Escape');
  await page.fill('#prompt', 'budget check');
  await page.click('.send');
  await page.waitForSelector('#send-review:has-text("达到提醒值")');
  await page.keyboard.press('Escape');
  assert.equal(await page.inputValue('#prompt'), 'budget check');
  await page.click('.usage-link');
  await page.fill('#budget-count', '');
  await page.click('#input-budget button');
  await page.keyboard.press('Escape');
  await turn('claude', 'CLAUDE_OK');
  await turn(null, 'CLAUDE_OK');
  await turn('codex', 'RESUMED_OK');
  await turn('agy', 'AGY_OK');
  await turn(null, 'AGY_OK');
  await page.click('#agent');
  await page.click('#agent-options [data-value=codex]');
  await page.waitForSelector('.composer .transfer');
  await page.click('.composer summary');
  await page.click('[data-action=clear]');
  await page.fill('#prompt', 'wait');
  await page.click('.send');
  await page.waitForSelector('.stop');
  await checkExit(page, '将中断的任务');
  await delay(200);
  await page.click('.stop');
  await page.waitForSelector('.failure');
  const id = await page.locator('.leaf').first().getAttribute('data-id');
  const bridge = spawn(
    resolve('target/debug/terndock.exe'),
    ['--mcp', resolve(root, 'workspace.sqlite'), id],
    { windowsHide: true },
  );
  const ask = JSON.stringify({
    jsonrpc: '2.0',
    method: 'tools/call',
    id: 1,
    params: { name: 'terndock_ask_question', arguments: { question: '是否继续？' } },
  });
  const update = JSON.stringify({
    jsonrpc: '2.0',
    method: 'tools/call',
    id: 2,
    params: { name: 'terndock_update_task', arguments: { status: 'done' } },
  });
  let output = '';
  bridge.stdout.on('data', (chunk) => (output += chunk));
  const closed = once(bridge, 'close');
  bridge.stdin.end(ask + '\n' + update + '\n');
  try {
    await page.click('#right-tools [data-action=inbox]');
    await page.waitForSelector('#inbox-list .question-form');
    await page.fill('#inbox-list .question-form input', '继续');
    await page.click('#inbox-list .question-form button');
    await page.waitForSelector('#inbox-list .question-answer');
    await page.keyboard.press('Escape');
    await closed;
    assert.match(output, /继续/);
    assert.doesNotMatch(output, /"isError":true/);
  } finally {
    if (bridge.exitCode === null) bridge.kill();
  }

  await page.waitForSelector('.contextbar .done');
  await page.click('.contextbar [data-action=options]');
  await page.click('[data-action=notes]');
  await page.waitForSelector('#task-notes');
  assert.match(await page.inputValue('#task-notes textarea'), /答：继续/);
  await page.fill('#task-notes textarea', '只允许在测试库执行');
  await page.screenshot({ path: 'target/ui/notes.png' });
  await page.click('#task-notes .primary');
  await page.waitForSelector('#modal', { state: 'hidden' });
  await page.waitForFunction(() => document.querySelector('#context')?.value.includes('只允许在测试库执行'));
  await page.click('#agent');
  await page.click('#agent-options [data-value=claude]');
  await page.waitForSelector('#agent:has-text("Claude")');
  assert.match(await page.inputValue('#context'), /只允许在测试库执行/);
  await page.click('#agent');
  await page.click('#agent-options [data-value=codex]');
  await page.waitForSelector('#agent:has-text("Codex")');
  await page.fill('#prompt', '下次重启后继续');
  await page.click('#navigation [data-action=board]');
  await page.click('[data-action=board-add]');
  await page.fill('#task-title', '桌面待办');
  await page.click('#queue-task [type=submit]');
  await page.waitForSelector('.column[data-status=todo] .card:has-text("桌面待办")');
  assert.equal(await page.locator('.assistant').count(), 6);
  await page.click('[data-action=board-close]');
  await page.click('#bar [data-action=split]');
  await page.waitForSelector('#peer-prompt');
  await page.fill('#peer-prompt', '右侧独立草稿');
  if ((await page.inputValue('#prompt')) === '右侧独立草稿') await page.click('#peer-prompt');
});
await launch(async (page) => {
  await page.waitForSelector('html[data-theme=light][data-accent=iris]');
  await page.waitForSelector('#peer-prompt');
  assert.equal(await page.inputValue('#peer-prompt'), '右侧独立草稿');
  assert.equal(await page.inputValue('#prompt'), '下次重启后继续');
  await page.click('#bar [data-action=split]');
  assert.match(await page.inputValue('#context'), /只允许在测试库执行/);
  await page.locator('#navigation [data-action=board]').click();
  await page.waitForSelector('[data-status=todo] .card:has-text("桌面待办")');
  await page.click('[data-status=done] .card');
  await page.waitForSelector('.assistant .body:has-text("AGY_OK")');
  assert.equal(await page.locator('.assistant').count(), 6);
  assert.match(await page.innerText('#model'), /gpt-6.3-astra/);
  assert.equal(await page.locator('.assistant .body').first().innerText(), 'CODEX_OK');
  await page.fill('#prompt', '/archive');
  await page.press('#prompt', 'Enter');
  await page.waitForSelector('#archive-form');
  const original = await page.inputValue('#phase-summary');
  assert.match(original, /continue/);
  await page.click('#summary-options > summary');
  await page.fill('#summary-model', 'simulate-error');
  await page.click('#generate-summary');
  await page.waitForSelector('#archive-error:has-text("summary failed")');
  assert.equal(await page.inputValue('#phase-summary'), original);
  await page.fill('#summary-model', 'simulate-wait');
  await page.click('#generate-summary');
  await page.click('#generate-summary:has-text("停止生成")');
  await page.waitForSelector('#archive-error:has-text("已停止")');
  await page.fill('#summary-model', 'test-mini');
  await page.click('#generate-summary');
  await page.waitForSelector('#brief-count:has-text("AI 草稿")');
  assert.match(await page.inputValue('#phase-summary'), /跨工具切换/);
  await page.selectOption('#summary-agent', 'claude');
  await page.click('#generate-summary');
  await page.waitForSelector('#generate-summary:has-text("生成摘要")');
  assert.equal(await page.innerText('#archive-error'), '');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.assistant').count(), 6);
  await page.fill('#prompt', 'NEXT_STAGE');
  await page.click('.contextbar [data-action=options]');
  await page.click('#modal [data-action=archive]');
  await page.fill('#phase-title', '切换工具与恢复会话');
  await page.fill('#phase-summary', '交接摘要确认');
  await page.click('#archive-form [type=submit]');
  await page.waitForSelector('.phase-intro');
  assert.equal(await page.inputValue('#prompt'), 'NEXT_STAGE');
  assert.equal(await page.locator('.assistant').count(), 0);
  assert.match(await page.inputValue('#context'), /交接摘要确认/);
  assert.match(await page.inputValue('#context'), /只允许在测试库执行/);
  await page.click('.send');
  await page.waitForSelector('.assistant .body:has-text("FRESH_SESSION_OK")');
  await page.click('.usage-link');
  await page.waitForSelector('.usage-report:has-text("231")');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.composer .transfer').count(), 0);
});
await launch(async (page) => {
  await page.click('.leaf:has-text("continue")');
  await page.waitForSelector('.assistant .body:has-text("FRESH_SESSION_OK")');
  await page.fill('#prompt', '/history');
  await page.press('#prompt', 'Enter');
  await page.waitForSelector('#archive-content:has-text("交接摘要确认")');
  await page.click('[data-tab=changes]');
  assert.match(await page.innerText('.saved-patch'), /println/);
  assert.match(await page.innerText('#archive-content'), /新 文件.md/);
  await page.click('[data-tab=original]');
  const raw = await page.innerText('#archive-content');
  assert.match(raw, /AGY_OK/);
  assert.match(raw, /输入 77 tokens/);
  assert.doesNotMatch(raw, /NEXT_STAGE|\/archive|\/history/);
  await page.keyboard.press('Escape');
  writeFileSync(resolve(root, 'project/src/main.rs'), 'fn main() { println!("second phase"); }');
  await page.click('.contextbar [data-action=options]');
  await page.click('#modal [data-action=archive]');
  await page.fill('#phase-title', '第二阶段');
  await page.click('#archive-form [type=submit]');
  await page.waitForSelector('.phase-intro');
  await page.click('.phase-intro [data-action=history]');
  await page.waitForSelector('#archive-content:has-text("第二阶段")');
  assert.equal(await page.locator('[data-phase]').count(), 2);
  await page.click('[data-tab=changes]');
  await page.waitForSelector('#archive-content:has-text("差异更新  src/main.rs")');
  assert.match(await page.innerText('.saved-patch'), /second phase/);
  await page.click('[data-phase="1"]');
  await page.waitForSelector('#archive-content:has-text("交接摘要确认")');
  await page.click('[data-tab=changes]');
  assert.doesNotMatch(await page.innerText('.saved-patch'), /second phase/);
  await page.keyboard.press('Escape');
  await page.click('[data-slot=left-top] [data-action="plugin:example-panel"]');
  await page.locator('[data-action="plugin:example-panel"]').click({ button: 'right' });
  await page.click('.workspace-menu button:has-text("移至右上")');
  await page.waitForSelector('#right-plugin:has-text("提交前检查")');
  await page.click('#navigation [data-action=settings]');
  await page.click('[data-pref=tools]');
  await page.check('#auto-archive');
  await page.uncheck('[data-plugin=git-history]');
  await page.uncheck('[data-plugin=example-panel]');
  await page.click('#settings-form [type=submit]');
  await page.waitForSelector('#modal', { state: 'hidden' });
  await page.waitForSelector('#right-tools [data-action=git-log]', { state: 'detached' });
  assert.equal(await page.locator('[data-action="plugin:example-panel"]').count(), 0);
  assert.ok(await page.isVisible('#files-tool'));
  const result = await page.evaluate(async () => {
    try {
      await window.__TAURI_INTERNALS__.invoke('git_history', {
        id: document.querySelector('#tabs .on').dataset.tabId,
        request: { op: 'refs' },
      });
      return 'unexpected success';
    } catch (e) {
      return String(e);
    }
  });
  assert.match(result, /已停用/);
  await page.fill('#prompt', '第三阶段需求');
  await page.click('.send');
  await page.waitForSelector('.assistant');
  await page.click('.contextbar [data-action=done]');
  await page.waitForSelector('.phase-intro:has-text("任务已完成")');
  await page.click('.phase-intro [data-action=history]');
  await page.waitForSelector('#archive-content:has-text("第三阶段需求")');
  assert.equal(await page.locator('[data-phase]').count(), 3);
  await page.keyboard.press('Escape');
  await page.click('[data-action=done]');
  await page.waitForSelector('.contextbar .waiting');
  await page.click('[data-action=done]');
  await page.waitForSelector('.contextbar .done');
  await page.click('.phase-intro [data-action=history]');
  await page.waitForSelector('#archive-content h3');
  assert.equal(await page.locator('[data-phase]').count(), 3);
  await page.keyboard.press('Escape');
  const taskId = await page.locator('#tabs .on').getAttribute('data-tab-id');
  for (const [phase, prompt] of [
    [4, '第四阶段看板'],
    [5, '第五阶段 MCP'],
  ]) {
    await page.fill('#prompt', prompt);
    await page.click('.send');
    await page.waitForSelector('.assistant');
    await page.waitForSelector('.contextbar .waiting');
    if (phase === 4) {
      await page.click('#navigation [data-action=board]');
      await page.selectOption('[data-status=waiting] [data-move="' + taskId + '"]', 'done');
      await page.waitForSelector('[data-status=done] [data-move="' + taskId + '"]');
      await page.click('[data-action=board-close]');
    } else {
      const response = execFileSync(
        resolve('target/debug/terndock.exe'),
        ['--mcp', resolve(root, 'workspace.sqlite'), taskId],
        {
          input:
            JSON.stringify({
              jsonrpc: '2.0',
              id: 3,
              method: 'tools/call',
              params: { name: 'terndock_update_task', arguments: { status: 'done' } },
            }) + '\n',
          windowsHide: true,
          encoding: 'utf8',
        },
      );
      assert.ok(JSON.parse(response).result.content);
      assert.doesNotMatch(response, /"isError":true/);
    }
    await page.waitForSelector('.phase-intro:has-text("任务已完成")');
    await page.click('.phase-intro [data-action=history]');
    await page.waitForSelector('#archive-content:has-text("' + prompt + '")');
    assert.equal(await page.locator('[data-phase]').count(), phase);
    await page.click('[data-tab=changes]');
    await page.waitForSelector('#archive-content .diff-columns');
    assert.match(await page.innerText('.saved-patch'), /second phase/);
    await page.keyboard.press('Escape');
  }
});
console.log(
  'PASS Tauri IPC, child processes, resume, cancellation, archives, AI summary, Git snapshot and SQLite restart',
);
