// Coordination event delivery safety (GROM-GR-147).
// A small ledger any bridge uses before taking action: repeated deliveries of
// the same event are deduplicated, and stale events (a newer discussion reply,
// a changed task/handoff state, or an expired event) are refused and recorded
// instead of silently triggering duplicate or out-of-date work.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { getXdgDataHome } from '../config.mjs';
import { getThread } from '../discussions/store.mjs';
import { getTask } from '../tasks/store.mjs';

export const DELIVERY_STATES = ['accepted', 'handled', 'skipped', 'failed', 'stale'];
export const TERMINAL_STATES = ['handled', 'skipped', 'failed', 'stale'];
export const MAX_DELIVERIES = 1000;
export const MAX_RESULT_CHARS = 4000;

export function getDeliveriesPath(dataHome) {
  return path.join(dataHome || getXdgDataHome(), 'grom/event-deliveries.json');
}
function lockPath(dataHome) {
  return `${getDeliveriesPath(dataHome)}.lock`;
}

function cleanLine(value, max) {
  const v = String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return v.length > max ? v.slice(0, max - 1) + '…' : v;
}

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map(k => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}';
}

function payloadHash(payload) {
  if (payload === undefined || payload === null) return null;
  return crypto.createHash('sha256').update(stableStringify(payload)).digest('hex');
}

const SNAP_KEYS = ['threadId', 'lastMessageId', 'threadState', 'threadUpdatedAt', 'taskStatus', 'handoffState', 'recordUpdatedAt', 'state'];

export function normalizeSnapshot(input) {
  if (!input || typeof input !== 'object') return null;
  const out = {};
  for (const k of SNAP_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(input, k)) continue;
    const raw = input[k];
    if (raw == null || raw === '') {
      if (k === 'handoffState') out[k] = null;
      continue;
    }
    const v = cleanLine(raw, 160);
    if (!v) continue;
    if (k === 'threadUpdatedAt' || k === 'recordUpdatedAt') {
      const t = Date.parse(v);
      if (Number.isFinite(t)) out[k] = new Date(t).toISOString();
    } else out[k] = v;
  }
  if (input.threadMessageCount != null) {
    const n = Number(input.threadMessageCount);
    if (Number.isFinite(n) && n >= 0) out.threadMessageCount = Math.floor(n);
  }
  return out;
}

function normalizeTarget(value) {
  if (!value || typeof value !== 'object') return null;
  const kind = cleanLine(value.kind, 20).toLowerCase();
  const id = cleanLine(value.id, 200);
  if (!kind || !id) return null;
  const repo = cleanLine(value.repo, 120);
  return { kind, repo: repo || null, id };
}

// Compare the snapshot captured when the event was admitted with the current
// state. Any difference in replies/state means the event is stale and must
// not trigger work.
export function evaluateFreshness(observed, current, opts = {}) {
  const obs = normalizeSnapshot(observed) || {};
  const cur = normalizeSnapshot(current) || {};
  const reasons = [];
  const { maxAgeMs = null, seenAt = null, now = null } = opts;
  if (maxAgeMs != null && maxAgeMs >= 0 && seenAt) {
    const seen = Date.parse(seenAt);
    const n = now == null ? Date.now() : (typeof now === 'number' ? now : Date.parse(now));
    if (Number.isFinite(seen) && Number.isFinite(n) && n - seen > maxAgeMs) reasons.push('expired');
  }
  if (obs.threadMessageCount != null && cur.threadMessageCount != null && cur.threadMessageCount > obs.threadMessageCount) {
    reasons.push('newer-replies');
  } else if (obs.lastMessageId && cur.lastMessageId && obs.lastMessageId !== cur.lastMessageId) {
    reasons.push('newer-replies');
  }
  if (obs.threadState && cur.threadState && obs.threadState !== cur.threadState) reasons.push('thread-state-changed');
  if (obs.taskStatus && cur.taskStatus && obs.taskStatus !== cur.taskStatus) reasons.push('task-state-changed');
  if ('handoffState' in obs && 'handoffState' in cur && (obs.handoffState || null) !== (cur.handoffState || null)) {
    reasons.push('handoff-state-changed');
  }
  if (obs.recordUpdatedAt && cur.recordUpdatedAt) {
    const o = Date.parse(obs.recordUpdatedAt);
    const c = Date.parse(cur.recordUpdatedAt);
    if (Number.isFinite(o) && Number.isFinite(c) && c > o) reasons.push('record-changed');
  }
  if (obs.state && cur.state && obs.state !== cur.state) reasons.push('state-changed');
  const uniq = [...new Set(reasons)];
  return { fresh: uniq.length === 0, stale: uniq.length > 0, reasons: uniq };
}

// Auto-resolve the current snapshot for known local targets (discussion thread
// / task), then let a caller-supplied snapshot override/add fields for records
// grom doesn't hold locally (bugs/PRs).
export function resolveCurrentSnapshot(target, current = null, opts = {}) {
  let auto = {};
  if (target && (target.kind === 'thread' || target.kind === 'discussion')) {
    const t = getThread(target.id, opts);
    if (t) {
      const msgs = t.messages || [];
      auto = {
        threadId: t.id,
        threadState: t.state,
        threadUpdatedAt: t.updatedAt,
        threadMessageCount: msgs.length,
        lastMessageId: msgs.length ? msgs[msgs.length - 1].id : null,
      };
    }
  } else if (target && target.kind === 'task') {
    const t = getTask(target.id);
    if (t) auto = { taskStatus: t.status, handoffState: t.handoff?.state || null };
  }
  const supplied = normalizeSnapshot(current) || {};
  return { ...auto, ...supplied };
}

function atomicWriteJson(targetPath, obj) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmp = `${targetPath}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n');
  fs.renameSync(tmp, targetPath);
}

function withLock(dataHome, fn) {
  const lp = lockPath(dataHome);
  fs.mkdirSync(path.dirname(lp), { recursive: true });
  const staleMs = 2000;
  const deadline = Date.now() + 2000;
  while (true) {
    try {
      const fd = fs.openSync(lp, 'wx');
      fs.closeSync(fd);
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let stale = false;
      try {
        const st = fs.statSync(lp);
        if (Date.now() - st.mtimeMs > staleMs) stale = true;
      } catch {}
      if (stale) { try { fs.unlinkSync(lp); } catch {} continue; }
      if (Date.now() > deadline) throw new Error(`timeout acquiring lock ${lp}`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
  try { return fn(); } finally { try { fs.unlinkSync(lp); } catch {} }
}

function readRaw(dataHome) {
  const p = getDeliveriesPath(dataHome);
  if (!fs.existsSync(p)) return { version: 1, deliveries: [] };
  try {
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
    return { version: 1, deliveries: Array.isArray(parsed?.deliveries) ? parsed.deliveries : [] };
  } catch {
    return { version: 1, deliveries: [] };
  }
}

function pruneDeliveries(list) {
  if (list.length <= MAX_DELIVERIES) return list;
  const active = list.filter(d => d.state === 'accepted');
  const settled = list.filter(d => d.state !== 'accepted')
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
    .slice(0, Math.max(0, MAX_DELIVERIES - active.length));
  return [...active, ...settled];
}

function saveRaw(dataHome, data) {
  atomicWriteJson(getDeliveriesPath(dataHome), { version: 1, deliveries: pruneDeliveries(data.deliveries) });
}

function publicDelivery(d) {
  if (!d || typeof d !== 'object') return d;
  return {
    ...d,
    target: d.target ? { ...d.target } : null,
    observed: d.observed ? { ...d.observed } : null,
    staleReasons: [...(d.staleReasons || [])],
    result: d.result && typeof d.result === 'object' ? { ...d.result } : d.result,
  };
}

export function getDelivery(id, opts = {}) {
  if (!id) return null;
  const d = readRaw(opts.dataHome).deliveries.find(x => x.id === String(id));
  return d ? publicDelivery(d) : null;
}

export function listDeliveries({ state = null, source = null, limit = 100, dataHome = null } = {}) {
  let list = readRaw(dataHome).deliveries;
  if (state) list = list.filter(d => d.state === state);
  if (source) list = list.filter(d => d.source === source);
  list = list.slice().sort((a, b) => String(b.updatedAt || b.firstSeenAt || '').localeCompare(String(a.updatedAt || a.firstSeenAt || '')));
  const cap = Math.min(Math.max(Number(limit) || 100, 1), 500);
  return list.slice(0, cap).map(publicDelivery);
}

// Admit one delivery. A repeated (source, eventId) never creates new work:
// same payload returns { duplicate: true } with the existing delivery; a
// different payload under the same id is rejected as EVENT_ID_CONFLICT.
export function admitDelivery({ source, eventId, kind = 'event', target = null, observed = null, payload = null, dataHome = null } = {}) {
  const src = cleanLine(source, 80);
  const eid = cleanLine(eventId, 200);
  if (!src || !eid) return { ok: false, code: 'BAD_DELIVERY', error: 'source and eventId are required' };
  const dedupeKey = `${src}:${eid}`;
  const normTarget = normalizeTarget(target);
  const normObserved = normalizeSnapshot(observed) || {};
  const hash = payloadHash(payload);
  return withLock(dataHome, () => {
    const data = readRaw(dataHome);
    const existing = data.deliveries.find(d => d.dedupeKey === dedupeKey);
    const now = new Date().toISOString();
    if (existing) {
      if (existing.payloadHash && hash && existing.payloadHash !== hash) {
        return {
          ok: false,
          code: 'EVENT_ID_CONFLICT',
          error: 'the same source/event id arrived with a different payload',
          duplicate: true,
          conflict: true,
          delivery: publicDelivery(existing),
        };
      }
      existing.deliveryCount = (existing.deliveryCount || 1) + 1;
      existing.lastSeenAt = now;
      existing.updatedAt = now;
      saveRaw(dataHome, data);
      return { ok: true, duplicate: true, delivery: publicDelivery(existing) };
    }
    const delivery = {
      id: `evt_${crypto.randomUUID()}`,
      source: src,
      eventId: eid,
      dedupeKey,
      kind: cleanLine(kind, 60) || 'event',
      target: normTarget,
      observed: normObserved,
      payloadHash: hash,
      state: 'accepted',
      reason: null,
      staleReasons: [],
      result: null,
      deliveryCount: 1,
      firstSeenAt: now,
      lastSeenAt: now,
      updatedAt: now,
      completedAt: null,
    };
    data.deliveries.push(delivery);
    saveRaw(dataHome, data);
    return { ok: true, duplicate: false, delivery: publicDelivery(delivery) };
  });
}

// Freshness gate before acting: compares the delivery's observed snapshot with
// the current Grom state (auto-resolved for thread/task targets + optional
// caller snapshot). Stale deliveries are marked stale and refused.
export function guardDelivery(id, { current = null, maxAgeMs = null, now = null, dataHome = null } = {}) {
  const did = String(id || '').trim();
  if (!did) return { ok: false, code: 'BAD_ID', error: 'delivery id required' };
  return withLock(dataHome, () => {
    const data = readRaw(dataHome);
    const d = data.deliveries.find(x => x.id === did);
    if (!d) return { ok: false, code: 'NOT_FOUND', error: 'delivery not found' };
    if (d.state === 'stale') {
      return { ok: false, stale: true, code: 'STALE_EVENT', error: `event is stale: ${(d.staleReasons || []).join(', ') || 'stale'}`, reasons: d.staleReasons || [], delivery: publicDelivery(d) };
    }
    if (d.state !== 'accepted') {
      return { ok: false, stale: true, code: 'DELIVERY_SETTLED', error: `delivery is already ${d.state}`, reasons: ['already-settled'], delivery: publicDelivery(d) };
    }
    const cur = resolveCurrentSnapshot(d.target, current, { dataHome });
    const check = evaluateFreshness(d.observed || {}, cur, { maxAgeMs, seenAt: d.firstSeenAt, now });
    if (check.stale) {
      const stamp = now == null ? new Date().toISOString() : (typeof now === 'number' ? new Date(now).toISOString() : new Date(Date.parse(now) || Date.now()).toISOString());
      d.state = 'stale';
      d.staleReasons = check.reasons;
      d.reason = check.reasons.join(', ');
      d.updatedAt = stamp;
      d.completedAt = stamp;
      saveRaw(dataHome, data);
      return { ok: false, stale: true, code: 'STALE_EVENT', error: `event is stale: ${check.reasons.join(', ')}`, reasons: check.reasons, delivery: publicDelivery(d) };
    }
    return { ok: true, fresh: true, stale: false, delivery: publicDelivery(d) };
  });
}

export function completeDelivery(id, { state = 'handled', result = null, reason = null, dataHome = null } = {}) {
  const did = String(id || '').trim();
  if (!did) return { ok: false, code: 'BAD_ID', error: 'delivery id required' };
  if (!['handled', 'skipped', 'failed'].includes(state)) return { ok: false, code: 'BAD_STATE', error: 'state must be handled, skipped, or failed' };
  return withLock(dataHome, () => {
    const data = readRaw(dataHome);
    const d = data.deliveries.find(x => x.id === did);
    if (!d) return { ok: false, code: 'NOT_FOUND', error: 'delivery not found' };
    if (d.state !== 'accepted') return { ok: true, changed: false, delivery: publicDelivery(d) };
    const now = new Date().toISOString();
    let stored = null;
    if (result != null) {
      try {
        const text = JSON.stringify(result);
        stored = text.length > MAX_RESULT_CHARS ? { truncated: true, preview: text.slice(0, MAX_RESULT_CHARS - 24) } : JSON.parse(text);
      } catch {
        stored = { untrusted: true };
      }
    }
    d.state = state;
    d.reason = reason == null ? null : cleanLine(reason, 300) || null;
    d.result = stored;
    d.updatedAt = now;
    d.completedAt = now;
    saveRaw(dataHome, data);
    return { ok: true, changed: true, delivery: publicDelivery(d) };
  });
}

export function _resetDeliveriesForTests(dataHome) {
  try { fs.rmSync(getDeliveriesPath(dataHome), { force: true }); } catch {}
  try { fs.rmSync(lockPath(dataHome), { force: true }); } catch {}
}
