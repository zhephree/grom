import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { expand, resolveNotifier, formatNotification } from '../lib/notify.mjs';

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
  it('expands outcome url icon for templates', () => {
    const out = expand('{outcome} {url} {icon}', { outcome: 'done', url: 'http://x/1', icon: '/i.png' });
    assert.equal(out, 'done http://x/1 /i.png');
  });
  it('non-string passthrough', () => {
    assert.equal(expand(null), null);
  });
});

describe('formatNotification', () => {
  it('standardizes title, one-line capped body, and dashboard url', () => {
    const cases = [
      [
        { repo: 'myco/api', bugId: 'grom-12', title: 'autofix done', message: 'autofix for grom-12 finished — checking for PR' },
        { title: 'grom: myco/api grom-12 - autofix done', body: 'autofix for grom-12 finished - checking for PR', url: 'http://127.0.0.1:4747/bug/API-GR-12' },
      ],
      [
        { repo: 'a/b', pr: '42', outcome: 'CI pending → pass', message: 'CI pending → pass' },
        { title: 'grom: a/b #42 - CI pending -> pass', body: 'CI pending -> pass', url: 'http://127.0.0.1:4747/prs/a/b/42' },
      ],
      // raw bug_ UUIDs shorten, URLs drop, body caps at 120 with ellipsis
      [
        { repo: 'a/b', bugId: 'bug_9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c', title: 'autofix done', message: `done see https://example.com/x for ${'very long '.repeat(20)}` },
        { title: 'grom: a/b bug_9f8a7b6c - autofix done', url: 'http://127.0.0.1:4747/bug/bug_9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c' },
      ],
      // no repo/bug falls back to a bare grom title and root url
      [
        { title: 'hello' },
        { title: 'grom - hello', body: 'hello', url: 'http://127.0.0.1:4747/' },
      ],
    ];
    for (const [vars, want] of cases) {
      const got = formatNotification(vars);
      assert.equal(got.title, want.title);
      if (want.body !== undefined) assert.equal(got.body, want.body);
      assert.equal(got.url, want.url);
      assert.ok(got.body.length <= 120, `body capped: ${got.body.length}`);
      assert.match(got.body, /^[ -~]*$/);
    }
    const long = formatNotification({ title: 't', message: 'x'.repeat(200) });
    assert.equal(long.body.length, 120);
    assert.ok(long.body.endsWith('...'));
  });
  it('uses an explicit url when provided', () => {
    const got = formatNotification({ title: 't', url: 'https://custom.example/1' });
    assert.equal(got.url, 'https://custom.example/1');
    const keyed = formatNotification({ repo: 'myco/api', bugId: 'gh-12' }, { config: { repos: { 'myco/api': { key: 'MYCO' } } } });
    assert.equal(keyed.url, 'http://127.0.0.1:4747/bug/MYCO-GH-12');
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

describe('notifySync webhook', () => {
  it('awaiting notifySync delivers before resolve (no dwell needed)', async () => {
    const { createServer } = await import('node:http');
    const { notifySync } = await import('../lib/notify.mjs');
    let hits = 0;
    let lastBody = '';
    const server = createServer((req, res) => {
      hits++;
      let chunks = '';
      req.on('data', (c) => { chunks += c; });
      req.on('end', () => {
        lastBody = chunks;
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('ok');
      });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    try {
      const cfg = { notify: { type: 'webhook', url: `http://127.0.0.1:${port}/hook` }, repos: {} };
      await notifySync({ outcome: 'watch timeout', message: 'watch for #42 timed out', repo: 'a/b', pr: '42' }, cfg);
      assert.equal(hits, 1);
      const sent = JSON.parse(lastBody);
      assert.equal(sent.title, 'grom: a/b #42 - watch timeout');
      assert.equal(sent.message, 'watch for #42 timed out');
      assert.equal(sent.url, 'http://127.0.0.1:4747/prs/a/b/42');
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});
