// Debug build only. Isolated DB, WebView profile and fake tools. No model/network calls.
import { chromium } from 'playwright-core';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from 'node:net';
import assert from 'node:assert/strict';
const root = mkdtempSync(resolve('target/smoke/db-'));
mkdirSync(resolve(root, 'project/src'), { recursive: true });
writeFileSync(resolve(root, 'project/src/main.rs'), 'fn main() {}');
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
writeFileSync(resolve(root, 'project/src/main.rs'), 'fn main() { println!("ok"); }');
writeFileSync(resolve(root, 'project/新 文件.md'), '# Welcome');
const mockDir = resolve('target/smoke');
for (const p of ['codex', 'agy', 'claude']) assert(existsSync(resolve(mockDir, p + '.exe')));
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
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=' + port,
  };
  for (const k of Object.keys(env)) if (k.toLowerCase() === 'path') delete env[k];
  env.PATH =
    mockDir + ';' + process.env.SystemRoot + '\\System32;' + process.env.SystemRoot + ';' + gitDir;
  env.CODEX_HOME = resolve(root, 'mock-codex');
  const app = spawn(resolve('target/debug/terndock.exe'), [], { env, windowsHide: true });
  let browser;
  try {
    for (let n = 0; n < 90 && !browser; n++) {
      if (app.exitCode !== null) throw Error('Desktop exited: ' + app.exitCode);
      await delay(170);
      try {
        browser = await chromium.connectOverCDP('http://127.0.0.1:' + port, { timeout: 1200 });
      } catch {}
    }
    assert(browser, 'WebView was not available');
    let page;
    for (let n = 0; n < 50 && !page; n++) {
      page = browser.contexts()[0]?.pages()[0];
      await delay(90);
    }
    page.setDefaultTimeout(6000);
    page.on('pageerror', (e) => console.error(e.message));
    await page.waitForSelector('.launch');
    try {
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
  await page.click('#files .folder-row');
  await page.click('#files .file-row:has-text("main.rs")');
  await page.waitForSelector('#reader .source');
  assert.match(await page.innerText('#reader'), /println/);
  assert.equal(await page.inputValue('#prompt'), '');
  await page.keyboard.press('Escape');
  await page.click('.file-item [data-action=reference]');
  assert.match(await page.inputValue('#prompt'), /src\/main.rs/);
  await page.waitForSelector('.git-summary:has-text("main")');
  await page.click('.git-entry:has-text("main.rs")');
  await page.waitForSelector('#reader .removed');
  assert.match(await page.innerText('#reader'), /println/);
  await page.click('.change:has-text("新 文件.md") [data-action=stage]');
  await page.waitForSelector('.change:has-text("新 文件.md") [data-action=unstage]');
  assert.match(git('diff', '--cached', '--name-only', '-z'), /新 文件.md/);
  await page.click('.git-entry:has-text("新 文件.md")');
  await page.waitForSelector('#reader .added:has-text("Welcome")');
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
  await delay(200);
  await page.click('.stop');
  await page.waitForSelector('.failure');
  await page.click('[data-action=done]');
  await page.waitForSelector('.contextbar .done');
});
await launch(async (page) => {
  await page.locator('#navigation [data-action=board]').click();
  await page.click('[data-status=done] .card');
  await page.waitForSelector('.assistant .body:has-text("AGY_OK")');
  assert.equal(await page.locator('.assistant').count(), 6);
  assert.match(await page.innerText('#model'), /gpt-6.3-astra/);
  assert.equal(await page.locator('.assistant .body').first().innerText(), 'CODEX_OK');
});
console.log(
  'PASS Tauri IPC, child processes, three protocols, incremental resume, cancel and SQLite restart',
);
