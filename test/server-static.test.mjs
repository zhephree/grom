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
});
