import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Static dashboard assets: self-hosted fonts + styles allowlist + JS modules (GH #115).
describe('server static routes', () => {
  let server;
  let port;
  let tmpDir;
  let origConfig;
  let origCache;

  function get(pathname) {
    return new Promise((resolve, reject) => {
      const opts = { hostname: '127.0.0.1', port, path: pathname, method: 'GET' };
      const req = http.request(opts, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      });
      req.on('error', reject);
      req.end();
    });
  }

  before(async () => {
    origConfig = process.env.XDG_CONFIG_HOME;
    origCache = process.env.XDG_CACHE_HOME;
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-static-test-'));
    const cfgDir = path.join(tmpDir, 'config');
    fs.mkdirSync(path.join(cfgDir, 'grom'), { recursive: true });
    fs.writeFileSync(path.join(cfgDir, 'grom/config.json'), JSON.stringify({
      scanRoots: [], hosts: {}, serve: { host: '127.0.0.1', port: 0 }, auth: { mode: 'off' }, notify: 'auto',
      repos: {},
      defaults: { bugs: 'github', scm: 'github', agent: 'opencode', autoDiscover: false, maxAutoDiscovered: 50 },
    }, null, 2));
    process.env.XDG_CONFIG_HOME = cfgDir;
    process.env.XDG_CACHE_HOME = path.join(tmpDir, 'cache');
    delete process.env.GROM_TOKEN;

    const { createServer } = await import('../lib/server.mjs');
    server = createServer();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
  });

  after(() => {
    if (origConfig === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = origConfig;
    if (origCache === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = origCache;
    return new Promise(resolve => {
      server.close(resolve);
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    });
  });

  it('fonts.css is on the styles allowlist', async () => {
    const r = await get('/styles/fonts.css');
    assert.equal(r.status, 200);
    assert.match(r.headers['content-type'], /text\/css/);
    assert.match(r.body.toString('utf8'), /@font-face/);
  });

  it('serves woff2 with the font content-type', async () => {
    const r = await get('/fonts/space-grotesk-400-latin.woff2');
    assert.equal(r.status, 200);
    assert.equal(r.headers['content-type'], 'font/woff2');
    assert.ok(r.body.length > 10000);
    assert.match(r.headers['cache-control'] || '', /immutable/);
  });

  it('blocks traversal and non-woff2 under /fonts/', async () => {
    assert.equal((await get('/fonts/..%2f..%2fpackage.json')).status, 404);
    assert.equal((await get('/fonts/evil.css')).status, 404);
    assert.equal((await get('/fonts/nope.woff2')).status, 404);
  });

  it('dashboard links fonts.css before tokens.css', () => {
    const html = fs.readFileSync(path.join(import.meta.dirname, '..', 'dashboard/index.html'), 'utf8');
    const fontsAt = html.indexOf('/styles/fonts.css');
    const tokensAt = html.indexOf('/styles/tokens.css');
    assert.ok(fontsAt !== -1 && tokensAt !== -1 && fontsAt < tokensAt);
  });

  it('serves dashboard ESM entry with the JS content-type', async () => {
    const r = await get('/js/app.js');
    assert.equal(r.status, 200);
    assert.match(r.headers['content-type'], /text\/javascript/);
    assert.match(r.body.toString('utf8'), /parseUrl|render\(\)/);
  });

  it('serves every module the entry imports', async () => {
    const appJs = fs.readFileSync(path.join(import.meta.dirname, '..', 'dashboard/js/app.js'), 'utf8');
    const mods = [...appJs.matchAll(/from '\.\/([\w-]+)\.js'/g)].map(m => m[1]);
    assert.ok(mods.length > 5, `expected several module imports, got ${mods.length}`);
    for (const m of new Set(mods)) {
      const r = await get(`/js/${m}.js`);
      assert.equal(r.status, 200, `/js/${m}.js should serve`);
      assert.match(r.headers['content-type'], /text\/javascript/);
    }
  });

  it('blocks traversal and non-js under /js/', async () => {
    assert.equal((await get('/js/..%2f..%2flib/server.mjs')).status, 404);
    assert.equal((await get('/js/evil.css')).status, 404);
    assert.equal((await get('/js/nope.js')).status, 404);
  });

  it('dashboard entry is a module script with no inline JS block', async () => {
    const r = await get('/');
    assert.equal(r.status, 200);
    const html = r.body.toString('utf8');
    assert.match(html, /<script type="module" src="\/js\/app\.js"><\/script>/);
    // FOUC guards in <head> stay (theme + palette); the old inline bundle must be gone.
    // The importmap for vendored twinkleplop is a 4th <script> but carries
    // declarative JSON only — no executable inline JS.
    assert.equal(html.split('<script').length - 1, 4);
    assert.ok(html.includes('grom:theme') && html.includes('grom:priorityScheme'));
    assert.ok(html.includes('"@twinkleplop/javascript"'), 'importmap should pin the highlighter');
    assert.ok(!html.includes('const $app'), 'old inline state should not remain');
  });

  it('serves queue view + shared bug-row templates as html', async () => {
    const q = await get('/views/queue.html');
    assert.equal(q.status, 200);
    assert.match(q.headers['content-type'], /text\/html/);
    const qHtml = q.body.toString('utf8');
    assert.ok(qHtml.includes('<template id="queue-view"'), 'queue shell template');
    assert.ok(qHtml.includes('data-list="bugs"'), 'queue rows slot');
    assert.ok(qHtml.includes('id="tableHead"'), 'table head keeps its id for drag-select');
    const row = await get('/views/shared/bug-row.html');
    assert.equal(row.status, 200);
    const rowHtml = row.body.toString('utf8');
    assert.ok(rowHtml.includes('<template id="bug-row"'), 'bug row template');
    assert.ok(rowHtml.includes('data-bind="title"'), 'title binds via textContent');
    assert.ok(rowHtml.includes('data-bind="status"'), 'status slot for in-place patch');
    assert.ok(!rowHtml.includes('style="'), 'no inline styles in templates');
  });

  it('blocks traversal and non-html under /views/', async () => {
    assert.equal((await get('/views/..%2f..%2fpackage.json')).status, 404);
    assert.equal((await get('/views/queue.js')).status, 404);
    assert.equal((await get('/views/nope.html')).status, 404);
  });

  // XSS: row text slots fill via textContent — a <script> title must stay
  // inert. queue.js never interpolates the title into innerHTML.
  it('queue rows bind title via textContent, not innerHTML', () => {
    const js = fs.readFileSync(path.join(import.meta.dirname, '..', 'dashboard/js/queue.js'), 'utf8');
    assert.ok(js.includes('[data-bind="title"]'), 'title slot lookup');
    assert.ok(js.includes('.textContent = b.title'), 'title assigned as text');
    assert.ok(!js.includes('<div class="t">${esc(b.title)}'), 'old string-concat row is gone');
  });

  it('serves pr-list view + shared pr-row templates as html', async () => {
    const v = await get('/views/pr-list.html');
    assert.equal(v.status, 200);
    assert.match(v.headers['content-type'], /text\/html/);
    const vHtml = v.body.toString('utf8');
    assert.ok(vHtml.includes('<template id="pr-list-view"'), 'pr-list shell template');
    assert.ok(vHtml.includes('id="backBtn"'), 'toolbar keeps its back button');
    assert.ok(vHtml.includes('id="prFilterCount"'), 'toolbar keeps its count');
    assert.ok(vHtml.includes('data-bind="table"'), 'table slot');
    const row = await get('/views/shared/pr-row.html');
    assert.equal(row.status, 200);
    const rowHtml = row.body.toString('utf8');
    assert.ok(rowHtml.includes('<template id="pr-row"'), 'pr row template');
    assert.ok(rowHtml.includes('data-bind="title"'), 'title binds via textContent');
    assert.ok(rowHtml.includes('data-bind="status"'), 'status slot for in-place patch');
    assert.ok(rowHtml.includes('class="pr-status"'), 'status keeps its class for the patch + popover');
    assert.ok(!rowHtml.includes('style="'), 'no inline styles in templates');
  });

  // XSS: row text slots fill via textContent — a <script> title must stay
  // inert. pr-list.js never interpolates the title into innerHTML.
  it('pr rows bind title via textContent, not innerHTML', () => {
    const js = fs.readFileSync(path.join(import.meta.dirname, '..', 'dashboard/js/pr-list.js'), 'utf8');
    assert.ok(js.includes('[data-bind="title"]'), 'title slot lookup');
    assert.ok(js.includes('.textContent = pr.title'), 'title assigned as text');
    assert.ok(!js.includes('pr-title">${esc(pr.title)}'), 'old string-concat row is gone');
  });

  it('serves bug-detail view as html', async () => {
    const v = await get('/views/bug-detail.html');
    assert.equal(v.status, 200);
    assert.match(v.headers['content-type'], /text\/html/);
    const html = v.body.toString('utf8');
    assert.ok(html.includes('<template id="bug-detail-view"'), 'bug-detail shell template');
    for (const slot of ['title', 'toolbarActions', 'description', 'propStatus', 'nextSteps', 'autofixBar']) {
      assert.ok(html.includes(`data-bind="${slot}"`), `${slot} slot present`);
    }
    for (const id of ['bugTimeline', 'bugTimelineBody', 'nextStepsCard', 'autoFix-out', 'bugCopyBtn', 'wt-out', 'autoFix-toggle']) {
      assert.ok(html.includes(`id="${id}"`), `#${id} keeps its id for wiring`);
    }
    assert.ok(!html.includes('style="'), 'no inline styles in templates');
  });

  // XSS: detail title fills via textContent — a <script> title must stay inert.
  it('bug detail binds title via textContent, not innerHTML', () => {
    const js = fs.readFileSync(path.join(import.meta.dirname, '..', 'dashboard/js/bug-detail.js'), 'utf8');
    assert.ok(js.includes('[data-bind="title"]'), 'title slot lookup');
    assert.ok(js.includes('.textContent ='), 'title assigned as text');
    assert.ok(!js.includes('<div class="bug-detail__title">${esc(bug.title'), 'old string-concat title is gone');
  });

  it('serves pr-detail view as html', async () => {
    const v = await get('/views/pr-detail.html');
    assert.equal(v.status, 200);
    assert.match(v.headers['content-type'], /text\/html/);
    const html = v.body.toString('utf8');
    assert.ok(html.includes('<template id="pr-detail-view"'), 'pr-detail shell template');
    for (const slot of ['title', 'toolbarActions', 'diffPane', 'desc', 'diffBody', 'rail']) {
      assert.ok(html.includes(`data-bind="${slot}"`), `${slot} slot present`);
    }
    // rail steps stay JS islands (provider-gated variants) — only the rail
    // shell is template; the diff chrome is all template-owned
    for (const id of ['diffWrap', 'diffFileCount', 'diffWrapToggle', 'prTimeline', 'prTimelineBody']) {
      assert.ok(html.includes(`id="${id}"`), `#${id} keeps its id for wiring`);
    }
    assert.ok(!html.includes('style="'), 'no inline styles in templates');
  });

  // XSS: detail title fills via textContent — a <script> title must stay inert.
  it('pr detail binds title via textContent, not innerHTML', () => {
    const js = fs.readFileSync(path.join(import.meta.dirname, '..', 'dashboard/js/pr-detail.js'), 'utf8');
    assert.ok(js.includes('[data-bind="title"]'), 'title slot lookup');
    assert.ok(js.includes("pr.title || ''"), 'title assigned as text');
    assert.ok(!js.includes('<div class="pr-detail__title">${esc(pr.title)}'), 'old string-concat title is gone');
  });

  it('serves repos + repo views as html', async () => {
    const v = await get('/views/repos.html');
    assert.equal(v.status, 200);
    assert.match(v.headers['content-type'], /text\/html/);
    const html = v.body.toString('utf8');
    assert.ok(html.includes('<template id="repos-view"'), 'repos shell template');
    assert.ok(html.includes('id="repoSort"'), 'sort select keeps its id');
    assert.ok(html.includes('id="repoFilter"'), 'filter input keeps its id');
    assert.ok(html.includes('id="addRepoBtn"'), 'add button keeps its id');
    assert.ok(html.includes('data-bind="rows"'), 'rows slot present');
    assert.ok(html.includes('data-bind="diags"'), 'diagnostics slot present');
    const r = await get('/views/repo.html');
    assert.equal(r.status, 200);
    const rHtml = r.body.toString('utf8');
    assert.ok(rHtml.includes('<template id="repo-view"'), 'repo shell template');
    for (const slot of ['title', 'sub', 'bugs', 'prs', 'repoTitle', 'deployLive', 'envRows']) {
      assert.ok(rHtml.includes(`data-bind="${slot}"`), `${slot} slot present`);
    }
    // #createPrSlot is mounted by JS into [data-bind="createSlot"] — the
    // template only owns the slot.
    assert.ok(rHtml.includes('id="copyPathChip"'), 'copy chip keeps its id');
    assert.ok(rHtml.includes('id="deployBtn"'), 'deploy button keeps its id');
    assert.ok(rHtml.includes('id="autoFixRepoBtn"'), 'next-bug button keeps its id');
    assert.ok(!html.includes('style="') && !rHtml.includes('style="'), 'no inline styles in templates');
  });

  // XSS: repo titles fill via textContent — a <script> repo name must stay inert.
  it('repo detail binds title via textContent, not innerHTML', () => {
    const js = fs.readFileSync(path.join(import.meta.dirname, '..', 'dashboard/js/repo-views.js'), 'utf8');
    assert.ok(js.includes('[data-bind="title"]'), 'title slot lookup');
    assert.ok(js.includes('.textContent = r.repo'), 'repo title assigned as text');
    assert.ok(!js.includes('<span class="detail-title">${esc(r.repo)}'), 'old string-concat title is gone');
  });

  it('serves file + tasks views as html', async () => {    const v = await get('/views/file.html');
    assert.equal(v.status, 200);
    const html = v.body.toString('utf8');
    assert.ok(html.includes('<template id="file-view"'), 'file shell template');
    for (const slot of ['backBtn', 'repoName', 'filePath', 'editorMenu', 'content']) {
      assert.ok(html.includes(`data-bind="${slot}"`), `${slot} slot present`);
    }
    for (const id of ['backBtn', 'fileRepoBtn', 'editorPrimary', 'editorMenu', 'fileWrapToggle', 'fileContent']) {
      assert.ok(html.includes(`id="${id}"`), `#${id} keeps its id for wiring`);
    }
    const t = await get('/views/tasks.html');
    assert.equal(t.status, 200);
    const tHtml = t.body.toString('utf8');
    assert.ok(tHtml.includes('<template id="tasks-view"'), 'tasks shell template');
    assert.ok(tHtml.includes('data-task="prune"'), 'prune button lives in the template');
    assert.ok(tHtml.includes('id="tasksSearch"'), 'search keeps its id');
    assert.ok(!html.includes('style="') && !tHtml.includes('style="'), 'no inline styles in templates');
  });

  // XSS: file paths + task counts fill via textContent.
  it('file and tasks views bind text via textContent, not innerHTML', () => {
    const fileJs = fs.readFileSync(path.join(import.meta.dirname, '..', 'dashboard/js/file-view.js'), 'utf8');
    assert.ok(fileJs.includes('.textContent = file'), 'file path assigned as text');
    assert.ok(!fileJs.includes('<span class="mono file-view__path">${esc(file)}'), 'old string-concat path is gone');
    const tasksJs = fs.readFileSync(path.join(import.meta.dirname, '..', 'dashboard/js/tasks.js'), 'utf8');
    assert.ok(tasksJs.includes('[data-bind="numRunning"]'), 'counts slot lookup');
  });

  it('serves config discovery template as html', async () => {
    const v = await get('/views/config/discovery.html');
    assert.equal(v.status, 200);
    assert.match(v.headers['content-type'], /text\/html/);
    const html = v.body.toString('utf8');
    assert.ok(html.includes('<template id="config-discovery"'), 'discovery template present');
    for (const id of ['cfg-scanRoots', 'cfg-hosts', 'cfg-defaults-bugs', 'cfg-defaults-scm', 'cfg-defaults-autoDiscover', 'cfg-defaults-max', 'cfg-defaults-mergeBlock', 'cfg-defaults-autoMergeRisk', 'cfg-defaults-includeScmIssues', 'cfg-defaults-includeGromIssues', 'cfg-defaults-issueSyncMode', 'cfg-defaults-issueSyncRepo', 'cfg-defaults-issueSyncInterval', 'cfg-defaults-environments', 'cfg-scan-ignore', 'cfg-discovery-output', 'cfg-apply-all']) {
      assert.ok(html.includes(`id="${id}"`), `#${id} keeps its id for wiring`);
    }
    assert.ok(!html.includes('selected'), 'no preselected options — JS sets values');
    assert.ok(!html.includes('checked'), 'no prechecked boxes — JS sets state');
    assert.ok(!html.includes('style="'), 'no inline styles in templates');
  });

  // XSS: config values fill via .value/.checked — never interpolated.
  it('config discovery binds values via DOM, not innerHTML', () => {
    const js = fs.readFileSync(path.join(import.meta.dirname, '..', 'dashboard/js/config.js'), 'utf8');
    assert.ok(js.includes("q('#cfg-scanRoots').value"), 'scan roots assigned as value');
    assert.ok(js.includes("q('#cfg-defaults-autoDiscover').checked"), 'toggle assigned as checked');
    assert.ok(!js.includes('cfgDiscoveryHtml'), 'old string builder is gone');
  });

  it('serves config network template as html', async () => {
    const v = await get('/views/config/network.html');
    assert.equal(v.status, 200);
    const html = v.body.toString('utf8');
    assert.ok(html.includes('<template id="config-network"'), 'network template present');
    for (const id of ['cfg-serve-host', 'cfg-serve-port', 'cfg-serve-token', 'cfg-mcp-enabled', 'cfg-net-effective', 'cfg-token-status', 'cfg-mcp-test', 'cfg-serve-token-save', 'cfg-server-restart', 'cfg-server-restart-note', 'cfg-server-restart-shimmer']) {
      assert.ok(html.includes(`id="${id}"`), `#${id} keeps its id for wiring`);
    }
    assert.ok(!html.includes('checked'), 'no prechecked boxes — JS sets state');
    assert.ok(!html.includes('style="'), 'no inline styles in templates');
  });

  // XSS: network values fill via .value/.checked — never interpolated.
  it('config network binds values via DOM, not innerHTML', () => {
    const js = fs.readFileSync(path.join(import.meta.dirname, '..', 'dashboard/js/config.js'), 'utf8');
    assert.ok(js.includes("q('#cfg-serve-host').value"), 'host assigned as value');
    assert.ok(js.includes("q('#cfg-mcp-enabled').checked"), 'mcp toggle assigned as checked');
    assert.ok(!js.includes('cfgNetworkHtml'), 'old network string builder is gone');
  });

  it('serves config notify template as html', async () => {
    const v = await get('/views/config/notify.html');
    assert.equal(v.status, 200);
    const html = v.body.toString('utf8');
    assert.ok(html.includes('<template id="config-notify"'), 'notify template present');
    for (const id of ['cfg-notify-type', 'cfg-notify-fields', 'cfg-notify-hints', 'cfg-notify-repo-pick', 'cfg-notify-test']) {
      assert.ok(html.includes(`id="${id}"`), `#${id} keeps its id for wiring`);
    }
    assert.ok(!html.includes('selected'), 'no preselected type — JS sets it');
    assert.ok(!html.includes('style="'), 'no inline styles in templates');
  });

  it('serves config shell template as html', async () => {
    const v = await get('/views/config/shell.html');
    assert.equal(v.status, 200);
    const html = v.body.toString('utf8');
    assert.ok(html.includes('<template id="config-shell"'), 'shell template present');
    for (const id of ['shell-repo', 'shell-cmd', 'shell-q', 'shell-rows', 'shell-refresh', 'shell-count']) {
      assert.ok(html.includes(`id="${id}"`), `#${id} keeps its id for wiring`);
    }
    assert.ok(html.includes('role="list"'), 'rows region keeps its list role');
    assert.ok(!html.includes('style="'), 'no inline styles in templates');
  });

  it('serves config cleanup template as html', async () => {
    const v = await get('/views/config/cleanup.html');
    assert.equal(v.status, 200);
    const html = v.body.toString('utf8');
    assert.ok(html.includes('<template id="config-cleanup"'), 'cleanup template present');
    for (const id of ['cleanup-refresh', 'cleanup-worktrees', 'cleanup-sessions-refresh', 'cleanup-sessions', 'cleanup-all']) {
      assert.ok(html.includes(`id="${id}"`), `#${id} keeps its id for wiring`);
    }
    assert.ok(!html.includes('style="'), 'no inline styles in templates');
  });

  it('serves config repos-list template as html', async () => {
    const v = await get('/views/config/repos-list.html');
    assert.equal(v.status, 200);
    const html = v.body.toString('utf8');
    assert.ok(html.includes('<template id="config-repos-list"'), 'repos-list template present');
    for (const id of ['config-repos-search']) {
      assert.ok(html.includes(`id="${id}"`), `#${id} keeps its id for wiring`);
    }
    assert.ok(html.includes('data-bind="rows"'), 'rows slot present');
    assert.ok(!html.includes('style="'), 'no inline styles in templates');
  });

  it('serves config repo-detail template as html', async () => {
    const v = await get('/views/config/repo-detail.html');
    assert.equal(v.status, 200);
    const html = v.body.toString('utf8');
    assert.ok(html.includes('<template id="config-repo-detail"'), 'repo-detail template present');
    for (const slot of ['repoName', 'repoWrap', 'saveBtn', 'autoModel', 'autoTimeout', 'autoMeta', 'scanMeta', 'ignoreNote', 'repoCatRows']) {
      assert.ok(html.includes(`data-bind="${slot}"`), `${slot} slot present`);
    }
    for (const id of ['cfg-back-repos', 'cfg-deployenv-name', 'cfg-deployenv-rename']) {
      assert.ok(html.includes(`id="${id}"`), `#${id} keeps its id for wiring`);
    }
    assert.ok(!html.includes('selected'), 'no preselected options — JS sets them');
    assert.ok(!html.includes('style="'), 'no inline styles in templates');
  });

  // XSS: notify type fills via .value — never interpolated.
  it('config notify binds values via DOM, not innerHTML', () => {
    const js = fs.readFileSync(path.join(import.meta.dirname, '..', 'dashboard/js/config.js'), 'utf8');
    assert.ok(js.includes("querySelector('#cfg-notify-type').value"), 'notify type assigned as value');
    assert.ok(!js.includes('cfgNotifyHtml'), 'old notify string builder is gone');
  });

  it('serves config automation template as html', async () => {
    const v = await get('/views/config/automation.html');
    assert.equal(v.status, 200);
    const html = v.body.toString('utf8');
    assert.ok(html.includes('<template id="config-automation"'), 'automation template present');
    for (const id of ['cfg-agent-preset', 'cfg-agent-command', 'cfg-scan-preset', 'cfg-tpl-pr', 'cfg-scan-verifierBatch']) {
      assert.ok(html.includes(`id="${id}"`), `#${id} keeps its id for wiring`);
    }
    assert.ok(!/<option[^>]*selected/.test(html), 'no preselected options — JS sets them');
    assert.ok(!html.includes('style="'), 'no inline styles in templates');
  });

  // XSS: automation values fill via .value — never interpolated.
  it('config automation binds values via DOM, not innerHTML', () => {
    const js = fs.readFileSync(path.join(import.meta.dirname, '..', 'dashboard/js/config.js'), 'utf8');
    assert.ok(js.includes("q('#cfg-agent-command').value"), 'agent command assigned as value');
    assert.ok(!js.includes('cfgAutomationHtml'), 'old automation string builder is gone');
  });

  it('serves config scanning template as html', async () => {
    const v = await get('/views/config/scanning.html');
    assert.equal(v.status, 200);
    const html = v.body.toString('utf8');
    assert.ok(html.includes('<template id="config-scanning"'), 'scanning template present');
    for (const id of ['cfg-scan-enabled', 'cfg-scan-interval', 'cfg-scan-maxPRsPerDay', 'cfg-scan-summary']) {
      assert.ok(html.includes(`id="${id}"`), `#${id} keeps its id for wiring`);
    }
    assert.ok(html.includes('data-bind="catRows"') && html.includes('data-bind="advRows"'), 'category table slots present');
    assert.ok(!html.includes('checked'), 'no prechecked boxes — JS sets state');
    assert.ok(!html.includes('style="'), 'no inline styles in templates');
  });

  it('serves config scanning template as html', async () => {
    const v = await get('/views/config/scanning.html');
    assert.equal(v.status, 200);
    const html = v.body.toString('utf8');
    assert.ok(html.includes('<template id="config-scanning"'), 'scanning template present');
    for (const id of ['cfg-scan-enabled', 'cfg-scan-interval', 'cfg-scan-maxPRsPerDay', 'cfg-scan-summary']) {
      assert.ok(html.includes(`id="${id}"`), `#${id} keeps its id for wiring`);
    }
    assert.ok(html.includes('data-bind="catRows"') && html.includes('data-bind="advRows"'), 'category table slots present');
    assert.ok(!html.includes('checked'), 'no prechecked boxes — JS sets state');
    assert.ok(!html.includes('style="'), 'no inline styles in templates');
  });

  it('serves config appearance template as html', async () => {
    const v = await get('/views/config/appearance.html');
    assert.equal(v.status, 200);
    const html = v.body.toString('utf8');
    assert.ok(html.includes('<template id="config-appearance"'), 'appearance template present');
    for (const id of ['theme-caption', 'palette-caption', 'cfg-show-navstats', 'cfg-appearance-dirty']) {
      assert.ok(html.includes(`id="${id}"`), `#${id} keeps its id for wiring`);
    }
    assert.ok(!html.includes('data-theme-opt'), 'theme options are built by JS (trial-aware active state), not baked in');
    assert.ok(!html.includes('style="'), 'no inline styles in templates');
  });
});
