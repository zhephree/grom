import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { makeReq } from './helpers/server.mjs';
import { writeConfig } from './helpers/repo.mjs';
import { classifyFailure } from '../lib/notifications/classify.mjs';
import { reportActionRequiredFromText } from '../lib/notifications/index.mjs';

describe('notification classifier', () => {
  it('flags definitive model/provider blockers and ignores recoverable failures', () => {
    const config = {
      defaults: { autofixModel: 'opencode-go/old-model' },
      repos: { 'o/r': { autofixModel: 'opencode-go/old-model' } },
      scan: { model: 'opencode-go/old-scan', verifierModel: 'jev-1.14' },
    };
    const model = classifyFailure({ text: 'Error: Model unavailable: opencode-go/old-model; secret=abc123', source: 'autofix', repo: 'o/r', config });
    assert.equal(model.category, 'model_unavailable');
    assert.equal(model.model, 'opencode-go/old-model');
    assert.equal(model.configScope, 'repos[o/r].autofixModel');
    assert.match(model.message, /unavailable/);
    assert.equal(model.dedupeKey, 'model_unavailable:opencode-go/old-model:autofixModel:repos[o/r].autofixModel');
    assert.ok(!JSON.stringify(model).includes('secret=abc123'));
    const scan = classifyFailure({ text: 'ModelUnavailableError: model_not_found', source: 'scan', repo: 'o/r', model: 'opencode-go/old-scan', config });
    assert.equal(scan.configScope, 'scan.model');
    assert.equal(scan.model, 'opencode-go/old-scan');
    assert.equal(scan.actionHref, '/config/automation');
    const auth = classifyFailure({ text: 'gh: HTTP 401 Unauthorized (bad credentials)', source: 'autofix', repo: 'o/r', config });
    assert.equal(auth.category, 'provider_auth');
    assert.equal(auth.provider, 'github');
    assert.equal(auth.actionHref, '/config/repos/o%2Fr');
    for (const text of ['merge conflict in app.js', '429 rate limit exceeded', 'operation timed out', 'tests failed: assertion error']) {
      assert.equal(classifyFailure({ text, source: 'autofix', repo: 'o/r', config }), null);
    }
  });
});

describe('persistent notifications API + lifecycle', () => {
  let server, port, hookServer, hookUrl, tmpDir, req, origConfig, origCache;
  let hits = [];
  let jobDir;
  const configWithNotify = (target) => ({
    scanRoots: [], hosts: {}, serve: { host: '127.0.0.1', port: 0 }, auth: { mode: 'off' },
    notify: target,
    repos: { 'o/r': { scm: 'github', autofixModel: 'opencode-go/old-model' } },
    defaults: { bugs: 'github', scm: 'github', agent: 'opencode', autoDiscover: false, maxAutoDiscovered: 50, autofixModel: 'opencode-go/old-model' },
  });
  before(async () => {
    origConfig = process.env.XDG_CONFIG_HOME;
    origCache = process.env.XDG_CACHE_HOME;
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-notifications-'));
    hookServer = http.createServer((reqIn, resIn) => {
      let buf = '';
      reqIn.on('data', (c) => { buf += c; });
      reqIn.on('end', () => {
        try { hits.push(JSON.parse(buf)); } catch { hits.push(buf); }
        resIn.writeHead(200, { 'Content-Type': 'text/plain' });
        resIn.end('ok');
      });
    });
    await new Promise((r) => hookServer.listen(0, '127.0.0.1', r));
    hookUrl = `http://127.0.0.1:${hookServer.address().port}/hook`;
    writeConfig(tmpDir, { repos: { 'o/r': { scm: 'github', autofixModel: 'opencode-go/old-model' } }, extra: { ...configWithNotify({ type: 'webhook', url: hookUrl }) } });
    // writeConfig merges its own repos over extra, rewrite with the model + webhook
    fs.writeFileSync(path.join(tmpDir, 'config/grom/config.json'), JSON.stringify(configWithNotify({ type: 'webhook', url: hookUrl }), null, 2));
    const { createServer } = await import('../lib/server.mjs');
    server = createServer();
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    port = server.address().port;
    req = makeReq(port);
  });
  after(async () => {
    if (origConfig === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = origConfig;
    if (origCache === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = origCache;
    await new Promise((r) => hookServer.close(r));
    await new Promise((r) => server.close(r));
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  });
  async function waitHits(n, ms = 1500) {
    const until = Date.now() + ms;
    while (Date.now() < until && hits.length < n) await new Promise((r) => setTimeout(r, 20));
    return hits.length;
  }

  it('dead autofix job persists one action-required notification, notifies once, and survives resolve/dismiss/recurrence', async () => {
    const { getAutofixJobDir, getJob } = await import('../lib/autofix.mjs');
    jobDir = getAutofixJobDir('gh-1');
    fs.mkdirSync(jobDir, { recursive: true });
    fs.writeFileSync(path.join(jobDir, 'log.txt'), '[autofix started]\nError: Model unavailable: opencode-go/old-model\n');
    fs.writeFileSync(path.join(jobDir, 'job.json'), JSON.stringify({ bugId: 'gh-1', repo: 'o/r', pid: 999999, status: 'running', startedAt: '2026-12-16T00:00:00.000Z', logPath: path.join(jobDir, 'log.txt'), title: 'autofix gh-1 o/r' }));
    const job = getJob('gh-1');
    assert.equal(job.status, 'failed');
    assert.equal(job.running, false);
    assert.equal(await waitHits(1), 1);
    assert.match(hits[0].title, /grom: o\/r/);
    assert.match(hits[0].message, /unavailable/i);
    const list = await req('GET', '/api/notifications');
    assert.equal(list.status, 200);
    assert.equal(list.json.notifications.length, 1);
    const n1 = list.json.notifications[0];
    assert.equal(n1.category, 'model_unavailable');
    assert.equal(n1.model, 'opencode-go/old-model');
    assert.equal(n1.repo, 'o/r');
    assert.equal(n1.taskId, 'gh-1');
    assert.equal(n1.status, 'active');
    assert.equal(n1.occurrenceCount, 1);

    // same blocker on another run while active: count updates, no second notify
    reportActionRequiredFromText('Error: Model unavailable: opencode-go/old-model', { source: 'autofix', repo: 'o/r', taskId: 'gh-2', eventId: 'evt-2' });
    assert.equal(await waitHits(1), 1);
    await new Promise((r) => setTimeout(r, 80));
    const list2 = await req('GET', '/api/notifications');
    assert.equal(list2.json.notifications.length, 1);
    assert.equal(list2.json.notifications[0].occurrenceCount, 2);
    assert.equal(list2.json.notifications[0].taskId, 'gh-2');

    // dismiss hides it; replay of the same event does not re-open
    const dis = await req('POST', `/api/notifications/${n1.id}/dismiss`, {});
    assert.equal(dis.status, 200);
    assert.equal((await req('GET', '/api/notifications')).json.notifications.length, 0);
    reportActionRequiredFromText('Error: Model unavailable: opencode-go/old-model', { source: 'autofix', repo: 'o/r', taskId: 'gh-2', eventId: 'evt-2' });
    assert.equal((await req('GET', '/api/notifications')).json.notifications.length, 0);
    // new failed attempt after dismissal re-opens with the same id and notifies
    reportActionRequiredFromText('Error: Model unavailable: opencode-go/old-model', { source: 'autofix', repo: 'o/r', taskId: 'gh-3', eventId: 'evt-3' });
    assert.equal(await waitHits(2), 2);
    const reopened = (await req('GET', '/api/notifications')).json.notifications;
    assert.equal(reopened.length, 1);
    assert.equal(reopened[0].id, n1.id);
    // resolve closes it; recurrence creates a fresh id and notifies again
    assert.equal((await req('POST', `/api/notifications/${n1.id}/resolve`, {})).status, 200);
    assert.equal((await req('GET', '/api/notifications')).json.notifications.length, 0);
    reportActionRequiredFromText('Error: Model unavailable: opencode-go/old-model', { source: 'autofix', repo: 'o/r', taskId: 'gh-4', eventId: 'evt-4' });
    assert.equal(await waitHits(3), 3);
    const fresh = (await req('GET', '/api/notifications')).json.notifications;
    assert.equal(fresh.length, 1);
    assert.notEqual(fresh[0].id, n1.id);
    // unknown/bad ids
    assert.equal((await req('POST', '/api/notifications/not-an-id/resolve', {})).status, 400);
    assert.equal((await req('POST', '/api/notifications/ntf_00000000-0000-4000-8000-000000000000/resolve', {})).status, 404);
  });

  it('notifier delivery failure leaves the dashboard record intact', async () => {
    fs.writeFileSync(path.join(tmpDir, 'config/grom/config.json'), JSON.stringify(configWithNotify({ type: 'command', cmd: 'false' }), null, 2));
    const res = reportActionRequiredFromText('HTTP 401 Unauthorized', { source: 'autofix', repo: 'o/r', taskId: 'gh-5', eventId: 'evt-auth' });
    assert.ok(res && res.item);
    const list = await req('GET', '/api/notifications');
    assert.ok(list.json.notifications.some((n) => n.category === 'provider_auth'));
  });
});

describe('dashboard notification surface contract', () => {
  it('binds server text via textContent, wires resolve/dismiss, and boots from app.js', () => {
    const js = fs.readFileSync(path.join(import.meta.dirname, '..', 'dashboard/js/notifications.js'), 'utf8');
    assert.match(js, /\.textContent\s*=/);
    assert.ok(!/\.innerHTML\s*=/.test(js), 'notification server text must never go through innerHTML');
    assert.match(js, /\/api\/notifications/);
    assert.match(js, /notificationAction\(item\.id, 'resolve'\)/);
    assert.match(js, /notificationAction\(item\.id, 'dismiss'\)/);
    const app = fs.readFileSync(path.join(import.meta.dirname, '..', 'dashboard/js/app.js'), 'utf8');
    assert.match(app, /initNotifications\(\)/);
    assert.match(app, /refreshNotifications\(\)/);
    const html = fs.readFileSync(path.join(import.meta.dirname, '..', 'dashboard/index.html'), 'utf8');
    assert.match(html, /id="notifStack"/);
  });
});
