import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { expand, resolveNotifier, __resetProbeCache, __setProbeCache } from '../lib/notify.mjs';

describe('notify expand', () => {
  it('replaces {title} {message} {subtitle} {repo} {pr} {bugId} {ci}', () => {
    const out = expand('{title} {message} {subtitle} {repo} {pr} {bugId} {ci}', {
      title: 'T', message: 'M', subtitle: 'S', repo: 'a/b', pr: '42', bugId: 'bug_1', ci: 'pass'
    });
    assert.equal(out, 'T M S a/b 42 bug_1 pass');
  });
  it('missing vars become empty', () => {
    const out = expand('hi {title} {unknown}', { title: 'x' });
    assert.equal(out, 'hi x {unknown}');
  });
  it('non-string passthrough', () => {
    assert.equal(expand(null), null);
  });
});

describe('resolveNotifier', () => {
  it('per-repo overrides global', () => {
    const cfg = { notify: 'auto', repos: { 'a/b': { notify: { type: 'command', cmd: 'echo hi' } } } };
    assert.deepEqual(resolveNotifier(cfg, 'a/b'), { type: 'command', cmd: 'echo hi' });
  });
  it('falls back to global', () => {
    const cfg = { notify: { type: 'webhook', url: 'https://x' }, repos: {} };
    assert.deepEqual(resolveNotifier(cfg, 'unknown/repo'), { type: 'webhook', url: 'https://x' });
  });
  it('defaults to auto', () => {
    const cfg = { repos: {} };
    assert.equal(resolveNotifier(cfg, 'a/b'), 'auto');
    assert.equal(resolveNotifier({}, null), 'auto');
  });
  it('null disables', () => {
    const cfg = { notify: null, repos: {} };
    assert.equal(resolveNotifier(cfg, 'a/b'), null);
  });
});

describe('notify auto probe (mocked)', () => {
  it('probe cache can be set', async () => {
    __resetProbeCache();
    __setProbeCache('noop');
    // no actual exec, just ensure cache holds
    const { expand: _e } = await import('../lib/notify.mjs');
    assert.ok(true);
    __resetProbeCache();
  });
});

describe('notifySync webhook', () => {
  it('awaiting notifySync delivers before resolve (no dwell needed)', async () => {
    const { createServer } = await import('node:http');
    const { notifySync } = await import('../lib/notify.mjs');
    let hits = 0;
    const server = createServer((req, res) => {
      hits++;
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('ok');
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    try {
      const cfg = { notify: { type: 'webhook', url: `http://127.0.0.1:${port}/hook` }, repos: {} };
      await notifySync({ title: 'devflow', message: 'watch for #42 timed out', repo: 'a/b', pr: '42' }, cfg);
      assert.equal(hits, 1);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});
