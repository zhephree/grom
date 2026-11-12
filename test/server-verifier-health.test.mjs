import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// /api/overview carries verifierHealth so doctor + dashboard banner can
// surface a failing scan verifier (e.g. free-limit 429s + Go fallback).
describe('server verifier health diagnostics', () => {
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
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
      });
      req.on('error', reject);
      req.end();
    });
  }

  before(async () => {
    origConfig = process.env.XDG_CONFIG_HOME;
    origCache = process.env.XDG_CACHE_HOME;
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-vhealth-test-'));
    const cfgDir = path.join(tmpDir, 'config');
    fs.mkdirSync(path.join(cfgDir, 'grom'), { recursive: true });
    fs.writeFileSync(path.join(cfgDir, 'grom/config.json'), JSON.stringify({
      scanRoots: [], hosts: {}, serve: { host: '127.0.0.1', port: 0 }, auth: { mode: 'off' }, notify: 'auto',
      repos: { 'acme/app': { scan: { enabled: true } } },
      defaults: { bugs: 'github', scm: 'github', agent: 'opencode', autoDiscover: false, maxAutoDiscovered: 50 },
      scan: { enabled: true, verifierModel: 'jev-1.13-free', verifierEndpoint: 'https://opencode.ai/zen/v1/systemone', verifierApiKeyEnv: 'OPENCODE_API_KEY' },
    }, null, 2));
    process.env.XDG_CONFIG_HOME = cfgDir;
    process.env.XDG_CACHE_HOME = path.join(tmpDir, 'cache');
    delete process.env.GROM_TOKEN;
    // seed a scan.log with free-limit failures + Go fallback for acme/app
    const dir = path.join(process.env.XDG_CACHE_HOME, 'grom/scan/acme__app');
    fs.mkdirSync(dir, { recursive: true });
    const now = new Date().toISOString();
    fs.writeFileSync(path.join(dir, 'scan.log'), [
      `[${now}] verifier: jev verify custom failed endpoint=https://opencode.ai/zen/v1/systemone model=jev-1.13-free error=jev api 429: {"type":"error","error":{"type":"FreeUsageLimitError","message":"Free usage limit reached"}}`,
      `[${now}] verifier: verify fallback retry batch 5 with scan.model=opencode-go/muse-spark-1.2-contributor#low reason=jev custom error`,
      `[${now}] verifier: fallback opencode batch 5 model=opencode-go/muse-spark-1.2-contributor#low completed`,
    ].join('\n') + '\n');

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

  it('cached overview includes verifierHealth with free-limit signal', async () => {
    const r = await get('/api/overview?cached=1');
    assert.equal(r.status, 200);
    const j = JSON.parse(r.body);
    const vh = j.diagnostics?.verifierHealth;
    assert.ok(vh, 'expected diagnostics.verifierHealth');
    assert.equal(vh.summary.anyQuotaHit, true);
    const repo = vh.perRepo.find(p => p.repo === 'acme/app');
    assert.ok(repo, 'expected acme/app in perRepo');
    assert.equal(repo.quotaHit, true);
    assert.equal(repo.quotaCode, 'free_limit');
    assert.equal(repo.fallbackToPaid, true);
    assert.equal(repo.fallbackModel, 'opencode-go/muse-spark-1.2-contributor#low');
  });

  it('dashboard diagnostics module renders the verifier warning', () => {
    const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'dashboard/js/diagnostics.js'), 'utf8');
    assert.ok(src.includes('diagEditVerifier'), 'banner should wire Fix in Config link');
    assert.ok(src.includes('anyQuotaHit'), 'banner should branch on quota signal');
  });
});
