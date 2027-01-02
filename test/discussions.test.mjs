import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

describe('discussions', () => {
  let tmp;
  let prevData, prevConfig, prevCache;

  before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-discussions-'));
    prevData = process.env.XDG_DATA_HOME;
    prevConfig = process.env.XDG_CONFIG_HOME;
    prevCache = process.env.XDG_CACHE_HOME;
    process.env.XDG_DATA_HOME = path.join(tmp, 'data');
    process.env.XDG_CONFIG_HOME = path.join(tmp, 'config');
    process.env.XDG_CACHE_HOME = path.join(tmp, 'cache');
  });

  after(() => {
    if (prevData === undefined) delete process.env.XDG_DATA_HOME; else process.env.XDG_DATA_HOME = prevData;
    if (prevConfig === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = prevConfig;
    if (prevCache === undefined) delete process.env.XDG_CACHE_HOME; else process.env.XDG_CACHE_HOME = prevCache;
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  });

  it('store: one open thread per record, messages, resolve, reopen with new thread', async () => {
    const { createThread, listThreads, getThread, addMessage, resolveThread, normalizeRecord } = await import('../lib/discussions/store.mjs');
    const rec = { kind: 'bug', repo: 'o/r', id: 'grom-1' };
    const a = createThread({ record: rec, title: '  Ship or hold?  ', ask: 'Should this ship?' });
    assert.equal(a.ok, true); assert.equal(a.created, true); assert.equal(a.thread.title, 'Ship or hold?'); assert.equal(a.thread.status, undefined);
    assert.deepEqual(Object.keys(a.thread.record).sort(), ['id', 'kind', 'repo']);
    const dup = createThread({ record: rec, title: 'Another' });
    assert.equal(dup.created, false); assert.equal(dup.thread.id, a.thread.id);
    const msg = addMessage(a.thread.id, { body: 'Hold for CI', by: 'geoff' });
    assert.equal(msg.ok, true); assert.equal(msg.thread.messages.length, 1); assert.equal(msg.thread.messages[0].author, 'geoff');
    const res = resolveThread(a.thread.id, { resolution: 'Merged after green', by: 'geoff' });
    assert.equal(res.ok, true); assert.equal(res.changed, true); assert.equal(res.thread.state, 'resolved'); assert.equal(res.thread.resolution, 'Merged after green');
    const after = addMessage(a.thread.id, { body: 'too late' });
    assert.equal(after.ok, false); assert.equal(after.code, 'THREAD_RESOLVED');
    const next = createThread({ record: rec, title: 'Follow-up decision' });
    assert.equal(next.created, true); assert.notEqual(next.thread.id, a.thread.id);
    assert.equal(listThreads({ record: rec }).length, 2);
    assert.equal(getThread(a.thread.id).messages[0].body, 'Hold for CI');
    assert.equal(normalizeRecord({ kind: 'nope', repo: 'o/r', id: '1' }).code, 'BAD_RECORD');
    assert.equal(createThread({ record: rec, title: '   ' }).code, 'BAD_TITLE');
    assert.equal(addMessage(a.thread.id, { body: '   ' }).code, 'BAD_BODY');
  });

  it('API: create, message, resolve, guards, static assets', async () => {
    fs.mkdirSync(path.join(tmp, 'config', 'grom'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'config', 'grom/config.json'), JSON.stringify({
      scanRoots: [], hosts: {}, serve: { host: '127.0.0.1', port: 0 }, notify: 'auto',
      repos: { 'o/r': { scm: 'github' } },
      defaults: { bugs: 'github', scm: 'github', agent: 'opencode', autoDiscover: false, maxAutoDiscovered: 50 },
    }, null, 2));
    delete process.env.GROM_TOKEN;
    const { createServer } = await import('../lib/server.mjs');
    const server = createServer();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const req = (method, pathname, body) => new Promise((resolve, reject) => {
      const data = body ? JSON.stringify(body) : null;
      const r = http.request({ hostname: '127.0.0.1', port, path: pathname, method, headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {} }, res => {
        let buf = '';
        res.on('data', c => buf += c);
        res.on('end', () => { let json = null; try { json = JSON.parse(buf); } catch {} resolve({ status: res.statusCode, json, text: buf }); });
      });
      r.on('error', reject);
      if (data) r.write(data);
      r.end();
    });
    const post = (p, b) => req('POST', p, b);
    try {
      const created = await post('/api/discussions', { record: { kind: 'pr', repo: 'o/r', id: '9' }, title: 'Ship or hold?', ask: 'Merge before the freeze?' });
      assert.equal(created.status, 200); assert.equal(created.json.created, true);
      const id = created.json.thread.id;
      const again = await post('/api/discussions', { record: { kind: 'pr', repo: 'o/r', id: '9' }, title: 'dupe' });
      assert.equal(again.json.created, false); assert.equal(again.json.thread.id, id);
      const list = await req('GET', '/api/discussions?kind=pr&repo=o/r&id=9');
      assert.equal(list.json.threads.length, 1); assert.equal(list.json.threads[0].status, undefined);
      const msg = await post(`/api/discussions/${id}/messages`, { body: 'Wait for CI', agent: 'opencode' });
      assert.equal(msg.json.thread.messages[0].agent, true); assert.equal(msg.json.thread.messages[0].author, 'opencode');
      const res = await post(`/api/discussions/${id}/resolve`, { resolution: 'Hold until Monday', by: 'geoff' });
      assert.equal(res.json.thread.state, 'resolved');
      const late = await post(`/api/discussions/${id}/messages`, { body: 'late' });
      assert.equal(late.status, 409); assert.equal(late.json.code, 'THREAD_RESOLVED');
      assert.equal((await post('/api/discussions', { record: { kind: 'nope', repo: '', id: 'x' }, title: 'x' })).status, 400);
      assert.equal((await req('GET', '/api/discussions?kind=bug&repo=bad&id=1')).status, 400);
      assert.equal((await post('/api/discussions/disc_00000000-0000-0000-0000-000000000000/resolve', {})).status, 404);
      assert.equal((await req('GET', '/js/discussions.js')).status, 200);
      assert.equal((await req('GET', '/styles/components/discussions.css')).status, 200);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  });
});
