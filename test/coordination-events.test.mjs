import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

describe('coordination event delivery', () => {
  let tmp;
  let prevData, prevConfig, prevCache;

  before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-coordination-'));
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

  it('store: dedupe retries, guard stale replies/state, expire, complete idempotently', async () => {
    const { admitDelivery, guardDelivery, completeDelivery, listDeliveries, evaluateFreshness, getDelivery } = await import('../lib/coordination/events.mjs');
    const { createThread, addMessage } = await import('../lib/discussions/store.mjs');
    const { createTask, writeTask, resolveTaskHandoff } = await import('../lib/tasks/store.mjs');
    const { createHandoff } = await import('../lib/tasks/handoff.mjs');
    const base = { threadMessageCount: 1, lastMessageId: 'm1', threadState: 'open', taskStatus: 'waiting-human', handoffState: 'open', recordUpdatedAt: '2027-01-02T10:00:00.000Z', state: 'open' };
    assert.equal(evaluateFreshness(base, {}).fresh, true);
    assert.deepEqual(evaluateFreshness(base, { ...base, threadMessageCount: 2 }).reasons, ['newer-replies']);
    assert.deepEqual(evaluateFreshness(base, { ...base, lastMessageId: 'm2' }).reasons, ['newer-replies']);
    assert.ok(evaluateFreshness(base, { ...base, threadState: 'resolved' }).reasons.includes('thread-state-changed'));
    assert.ok(evaluateFreshness(base, { ...base, taskStatus: 'done' }).reasons.includes('task-state-changed'));
    assert.ok(evaluateFreshness(base, { ...base, handoffState: 'resolved' }).reasons.includes('handoff-state-changed'));
    assert.ok(evaluateFreshness(base, { ...base, recordUpdatedAt: '2027-01-02T10:01:00.000Z' }).reasons.includes('record-changed'));
    assert.ok(evaluateFreshness(base, { ...base, state: 'closed' }).reasons.includes('state-changed'));
    assert.ok(evaluateFreshness({}, {}, { maxAgeMs: 1000, seenAt: '2027-01-02T10:00:00.000Z', now: '2027-01-02T10:00:02.000Z' }).reasons.includes('expired'));

    const a = admitDelivery({ source: 'cookout', eventId: 'e1', kind: 'decision', payload: { decision: 'ship' }, observed: { state: 'open' } });
    assert.equal(a.ok, true); assert.equal(a.duplicate, false); assert.equal(a.delivery.state, 'accepted');
    const dup = admitDelivery({ source: 'cookout', eventId: 'e1', kind: 'decision', payload: { decision: 'ship' } });
    assert.equal(dup.duplicate, true); assert.equal(dup.delivery.id, a.delivery.id); assert.equal(dup.delivery.deliveryCount, 2);
    const conflict = admitDelivery({ source: 'cookout', eventId: 'e1', payload: { decision: 'hold' } });
    assert.equal(conflict.ok, false); assert.equal(conflict.code, 'EVENT_ID_CONFLICT'); assert.equal(conflict.delivery.deliveryCount, 2);

    const thread = createThread({ record: { kind: 'bug', repo: 'o/r', id: 'grom-1' }, title: 'Ship?' });
    const m1 = addMessage(thread.thread.id, { body: 'first' }).thread.messages[0];
    const ev = admitDelivery({ source: 'cookout', eventId: 'e2', target: { kind: 'thread', id: thread.thread.id }, observed: { threadMessageCount: 1, lastMessageId: m1.id, threadState: 'open' } });
    assert.equal(guardDelivery(ev.delivery.id).fresh, true);
    addMessage(thread.thread.id, { body: 'newer reply' });
    const stale = guardDelivery(ev.delivery.id);
    assert.equal(stale.ok, false); assert.equal(stale.code, 'STALE_EVENT'); assert.ok(stale.reasons.includes('newer-replies'));
    assert.equal(getDelivery(ev.delivery.id).state, 'stale');
    assert.equal(completeDelivery(ev.delivery.id).changed, false);

    const task = createTask('chaperone', { repo: 'o/r', pr: '4' });
    writeTask(task.id, { status: 'waiting-human', handoff: createHandoff({ decision: 'Decide', responder: 'amy' }), progress: { total: 1, done: 0, succeeded: 0, failed: 0 } });
    const tev = admitDelivery({ source: 'cookout', eventId: 'e3', target: { kind: 'task', id: task.id }, observed: { taskStatus: 'waiting-human', handoffState: 'open' } });
    assert.equal(guardDelivery(tev.delivery.id).fresh, true);
    resolveTaskHandoff(task.id, { by: 'amy', resolution: 'merge it' });
    const tstale = guardDelivery(tev.delivery.id);
    assert.equal(tstale.ok, false); assert.equal(tstale.code, 'STALE_EVENT');
    assert.ok(tstale.reasons.includes('task-state-changed') && tstale.reasons.includes('handoff-state-changed'));

    const okEv = admitDelivery({ source: 'cookout', eventId: 'e4', target: { kind: 'task', id: task.id }, observed: { taskStatus: 'done', handoffState: 'resolved' } });
    assert.equal(guardDelivery(okEv.delivery.id).fresh, true);
    const done = completeDelivery(okEv.delivery.id, { state: 'handled', result: { ok: true } });
    assert.equal(done.changed, true); assert.equal(done.delivery.state, 'handled'); assert.deepEqual(done.delivery.result, { ok: true });
    assert.equal(completeDelivery(okEv.delivery.id, { state: 'failed' }).changed, false);
    assert.equal(guardDelivery(okEv.delivery.id).code, 'DELIVERY_SETTLED');

    const exp = admitDelivery({ source: 'cookout', eventId: 'e5' });
    const expGuard = guardDelivery(exp.delivery.id, { maxAgeMs: 1000, now: Date.parse(exp.delivery.firstSeenAt) + 5000 });
    assert.equal(expGuard.code, 'STALE_EVENT'); assert.deepEqual(expGuard.reasons, ['expired']);
    assert.ok(listDeliveries({ state: 'stale' }).length >= 2);
    assert.equal(completeDelivery('evt_missing').code, 'NOT_FOUND');
  });

  it('API: admit/duplicate/conflict, stale/fresh guard, complete', async () => {
    const { _resetDeliveriesForTests } = await import('../lib/coordination/events.mjs');
    _resetDeliveriesForTests();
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
      const created = await post('/api/coordination/deliveries', { source: 'bridge', eventId: 'api-1', target: { kind: 'bug', repo: 'o/r', id: 'grom-1' }, observed: { state: 'open' }, payload: { a: 1 } });
      assert.equal(created.status, 200); assert.equal(created.json.duplicate, false);
      const id = created.json.delivery.id;
      const dup = await post('/api/coordination/deliveries', { source: 'bridge', eventId: 'api-1', target: { kind: 'bug', repo: 'o/r', id: 'grom-1' }, observed: { state: 'open' }, payload: { a: 1 } });
      assert.equal(dup.json.duplicate, true); assert.equal(dup.json.delivery.id, id);
      const conflict = await post('/api/coordination/deliveries', { source: 'bridge', eventId: 'api-1', payload: { a: 2 } });
      assert.equal(conflict.status, 409); assert.equal(conflict.json.code, 'EVENT_ID_CONFLICT');
      const stale = await post(`/api/coordination/deliveries/${id}/guard`, { current: { state: 'closed' } });
      assert.equal(stale.status, 409); assert.equal(stale.json.code, 'STALE_EVENT'); assert.deepEqual(stale.json.reasons, ['state-changed']);
      assert.equal(stale.json.delivery.state, 'stale');

      const freshEv = await post('/api/coordination/deliveries', { source: 'bridge', eventId: 'api-2', observed: { state: 'open' } });
      const fresh = await post(`/api/coordination/deliveries/${freshEv.json.delivery.id}/guard`, { current: { state: 'open' } });
      assert.equal(fresh.status, 200); assert.equal(fresh.json.fresh, true);
      const done = await post(`/api/coordination/deliveries/${freshEv.json.delivery.id}/complete`, { state: 'handled', result: { ok: true } });
      assert.equal(done.json.changed, true); assert.equal(done.json.delivery.state, 'handled');
      const doneAgain = await post(`/api/coordination/deliveries/${freshEv.json.delivery.id}/complete`, { state: 'failed' });
      assert.equal(doneAgain.json.changed, false); assert.equal(doneAgain.json.delivery.state, 'handled');
      const settled = await post(`/api/coordination/deliveries/${freshEv.json.delivery.id}/guard`, {});
      assert.equal(settled.status, 409); assert.equal(settled.json.code, 'DELIVERY_SETTLED');
      assert.equal((await post(`/api/coordination/deliveries/${freshEv.json.delivery.id}/complete`, { state: 'bogus' })).status, 400);
      assert.equal((await post('/api/coordination/deliveries', { source: 'bridge' })).status, 400);
      assert.equal((await post('/api/coordination/deliveries/evt_bad/guard', {})).status, 400);
      assert.equal((await post('/api/coordination/deliveries/evt_00000000-0000-0000-0000-000000000000/guard', {})).status, 404);
      const list = await req('GET', '/api/coordination/deliveries?state=stale');
      assert.ok(list.json.deliveries.some(d => d.id === id));
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  });
});
