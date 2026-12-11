import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// GET /api/bugs/:id — detail ids resolve via the cheap detailBugShow lookup
// first, not after the full live-overview fanout (listBugs+listPRs on every
// repo), which left direct bug links stuck on "Loading…" for tens of seconds.
// A fake `detail` binary on PATH stands in for the real CLI.
describe('server bug detail fast path', () => {
  let server;
  let port;
  let tmpDir;
  let origConfig;
  let origCache;
  let origPath;

  function get(pathname) {
    return new Promise((resolve, reject) => {
      const opts = { hostname: '127.0.0.1', port, path: pathname, method: 'GET' };
      const req = http.request(opts, res => {
        let buf = '';
        res.on('data', c => buf += c);
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(buf); } catch {}
          resolve({ status: res.statusCode, json });
        });
      });
      req.on('error', reject);
      req.end();
    });
  }

  before(async () => {
    origConfig = process.env.XDG_CONFIG_HOME;
    origCache = process.env.XDG_CACHE_HOME;
    origPath = process.env.PATH;
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-bug-fastpath-test-'));
    const cfgDir = path.join(tmpDir, 'config');
    fs.mkdirSync(path.join(cfgDir, 'grom'), { recursive: true });
    fs.writeFileSync(path.join(cfgDir, 'grom/config.json'), JSON.stringify({
      scanRoots: [], hosts: {}, serve: { host: '127.0.0.1', port: 0 }, auth: { mode: 'off' }, notify: 'auto',
      repos: {},
      defaults: { bugs: 'detail', scm: 'github', agent: 'opencode', autoDiscover: false, maxAutoDiscovered: 50 },
    }, null, 2));
    process.env.XDG_CONFIG_HOME = cfgDir;
    process.env.XDG_CACHE_HOME = path.join(tmpDir, 'cache');
    delete process.env.GROM_TOKEN;

    // fake detail CLI: only `bugs show` + `repos list` succeed
    const binDir = path.join(tmpDir, 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const fake = path.join(binDir, 'detail');
    fs.writeFileSync(fake, `#!/bin/sh
if [ "$1" = "bugs" ] && [ "$2" = "show" ] && [ "$3" = "bug_fast_1" ]; then
  echo '{"id":"bug_fast_1","repoId":"repo_1","title":"fast bug","summary":"s","filePath":"a.js","priority":"high","status":"open","createdAt":1770000000000,"linkedIssues":[]}'
  exit 0
fi
if [ "$1" = "repos" ] && [ "$2" = "list" ]; then
  echo '[{"id":"repo_1","fullName":"o/det"}]'
  exit 0
fi
echo "Bug not found or access denied" >&2
exit 1
`);
    fs.chmodSync(fake, 0o755);
    process.env.PATH = binDir + ':' + origPath;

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
    if (origPath !== undefined) process.env.PATH = origPath;
    return new Promise(resolve => {
      server.close(resolve);
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    });
  });

  it('bug_ ids resolve via detail without any configured repos', async () => {
    const r = await get('/api/bugs/bug_fast_1');
    assert.equal(r.status, 200);
    assert.equal(r.json.id, 'bug_fast_1');
    assert.equal(r.json.repo, 'o/det', 'repoId mapped to fullName via repos list');
  });

  it('unknown bug_ ids still 404', async () => {
    const r = await get('/api/bugs/bug_nope_missing');
    assert.equal(r.status, 404);
  });

  it('detail fast path runs before the overview fanout', async () => {
    const src = fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'lib', 'server.mjs'), 'utf8');
    const getBlock = src.slice(src.indexOf("pathname.startsWith('/api/bugs/') && req.method === 'GET'"));
    const fast = getBlock.indexOf("if (bugId.startsWith('bug_'))");
    // grom-113 routes the fanout through the shared cache helper
    const fanout = getBlock.search(/startOverviewBuild\(\)|buildLiveOverview\(\)/);
    assert.ok(fast !== -1 && fanout !== -1, 'expected both fast path and overview fanout');
    assert.ok(fast < fanout, 'detail lookup must precede the overview fanout');
  });
});
