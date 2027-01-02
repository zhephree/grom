// Discussion threads linked to Grom work records (GROM-GR-145).
// A thread is a titled decision/ask plus its conversation; it holds only a
// pointer to the record it is about — never a copy of the bug/PR/task status.
// Status stays authoritative in the record itself.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { getXdgDataHome } from '../config.mjs';

export const RECORD_KINDS = ['bug', 'pr', 'task'];
export const MAX_TITLE = 160;
export const MAX_ASK = 2000;
export const MAX_BODY = 4000;
export const MAX_RESOLUTION = 1000;
export const MAX_MESSAGES = 500;

export function getDiscussionsPath(dataHome) {
  return path.join(dataHome || getXdgDataHome(), 'grom/discussions.json');
}
function lockPath(dataHome) {
  return `${getDiscussionsPath(dataHome)}.lock`;
}

function cleanLine(value, max) {
  const v = String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return v.length > max ? v.slice(0, max - 1) + '…' : v;
}

function clipText(value, max) {
  const v = String(value ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ').trim();
  return v.length > max ? v.slice(0, max - 1) + '…' : v;
}

export function normalizeRecord(input) {
  if (!input || typeof input !== 'object') {
    return { ok: false, code: 'BAD_RECORD', error: 'record must be {kind, repo, id}' };
  }
  const kind = String(input.kind ?? '').trim().toLowerCase();
  if (!RECORD_KINDS.includes(kind)) {
    return { ok: false, code: 'BAD_RECORD', error: `record kind must be ${RECORD_KINDS.join('|')}` };
  }
  const repo = String(input.repo ?? '').trim();
  const id = String(input.id ?? '').trim();
  if (!id) return { ok: false, code: 'BAD_RECORD', error: 'record id is required' };
  if (kind === 'bug' || kind === 'pr') {
    if (!repo || !repo.includes('/') || /\s/.test(repo) || repo.includes('..')) {
      return { ok: false, code: 'BAD_RECORD', error: 'record repo must be owner/repo' };
    }
  }
  if (kind === 'task' && (/\s/.test(repo) || repo.includes('..'))) {
    return { ok: false, code: 'BAD_RECORD', error: 'record repo must be a repo name or empty' };
  }
  return { ok: true, record: { kind, repo, id } };
}

export function recordKey(record) {
  return `${record.kind}:${record.repo}:${record.id}`;
}

export function recordRef(record) {
  if (!record) return '';
  if (record.kind === 'pr') return `pr:${record.repo}#${record.id}`;
  if (record.kind === 'bug') return `bug:${record.repo}#${record.id}`;
  return `task:${record.repo ? `${record.repo}#` : ''}${record.id}`;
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
  const p = getDiscussionsPath(dataHome);
  if (!fs.existsSync(p)) return { version: 1, threads: [] };
  try {
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
    return { version: 1, threads: Array.isArray(parsed?.threads) ? parsed.threads : [] };
  } catch {
    return { version: 1, threads: [] };
  }
}

function saveRaw(dataHome, data) {
  atomicWriteJson(getDiscussionsPath(dataHome), { version: 1, threads: data.threads });
}

function publicThread(t) {
  if (!t || typeof t !== 'object') return t;
  return { ...t, record: { ...(t.record || {}) }, messages: (t.messages || []).map(m => ({ ...m })) };
}

export function getThread(id, opts = {}) {
  if (!id) return null;
  const t = readRaw(opts.dataHome).threads.find(x => x.id === String(id));
  return t ? publicThread(t) : null;
}

export function listThreads({ record = null, limit = 100, dataHome = null } = {}) {
  const all = readRaw(dataHome).threads;
  let list = all;
  if (record) {
    const norm = normalizeRecord(record);
    if (!norm.ok) return [];
    const key = recordKey(norm.record);
    list = all.filter(t => t.record && recordKey(t.record) === key);
  }
  list = list.slice().sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')));
  const cap = Math.min(Math.max(Number(limit) || 100, 1), 200);
  return list.slice(0, cap).map(publicThread);
}

// One open thread per record: calling again returns the existing open thread
// instead of creating a duplicate. Resolved threads stay as history; a new
// thread after resolution is a fresh decision.
export function createThread({ record, title, ask = null, by = 'human', dataHome = null } = {}) {
  const norm = normalizeRecord(record);
  if (!norm.ok) return norm;
  const cleanTitle = cleanLine(title, MAX_TITLE);
  if (!cleanTitle) return { ok: false, code: 'BAD_TITLE', error: 'a thread needs a title' };
  const cleanAsk = ask == null ? null : clipText(ask, MAX_ASK) || null;
  const actor = cleanLine(by, 80) || 'human';
  return withLock(dataHome, () => {
    const data = readRaw(dataHome);
    const key = recordKey(norm.record);
    const existing = data.threads.find(t => t.state === 'open' && t.record && recordKey(t.record) === key);
    if (existing) return { ok: true, created: false, thread: publicThread(existing) };
    const now = new Date().toISOString();
    const thread = {
      id: `disc_${crypto.randomUUID()}`,
      record: norm.record,
      title: cleanTitle,
      ask: cleanAsk,
      state: 'open',
      createdAt: now,
      createdBy: actor,
      updatedAt: now,
      resolvedAt: null,
      resolvedBy: null,
      resolution: null,
      messages: [],
    };
    data.threads.push(thread);
    saveRaw(dataHome, data);
    return { ok: true, created: true, thread: publicThread(thread) };
  });
}

export function addMessage(id, { body, by = 'human', agent = false, dataHome = null } = {}) {
  const tid = String(id || '').trim();
  if (!tid) return { ok: false, code: 'BAD_ID', error: 'thread id required' };
  const text = clipText(body, MAX_BODY);
  if (!text) return { ok: false, code: 'BAD_BODY', error: 'message body required' };
  const actor = cleanLine(by, 80) || 'human';
  return withLock(dataHome, () => {
    const data = readRaw(dataHome);
    const thread = data.threads.find(t => t.id === tid);
    if (!thread) return { ok: false, code: 'NOT_FOUND', error: 'discussion thread not found' };
    if (thread.state !== 'open') return { ok: false, code: 'THREAD_RESOLVED', error: 'discussion thread is resolved' };
    if ((thread.messages || []).length >= MAX_MESSAGES) return { ok: false, code: 'THREAD_FULL', error: 'discussion thread is full' };
    const now = new Date().toISOString();
    thread.messages = thread.messages || [];
    thread.messages.push({
      id: `msg_${crypto.randomUUID()}`,
      author: actor,
      agent: !!agent,
      body: text,
      createdAt: now,
    });
    thread.updatedAt = now;
    saveRaw(dataHome, data);
    return { ok: true, thread: publicThread(thread) };
  });
}

export function resolveThread(id, { resolution = null, by = 'human', dataHome = null } = {}) {
  const tid = String(id || '').trim();
  if (!tid) return { ok: false, code: 'BAD_ID', error: 'thread id required' };
  const note = resolution == null ? null : clipText(resolution, MAX_RESOLUTION) || null;
  const actor = cleanLine(by, 80) || 'human';
  return withLock(dataHome, () => {
    const data = readRaw(dataHome);
    const thread = data.threads.find(t => t.id === tid);
    if (!thread) return { ok: false, code: 'NOT_FOUND', error: 'discussion thread not found' };
    if (thread.state === 'resolved') return { ok: true, changed: false, thread: publicThread(thread) };
    const now = new Date().toISOString();
    thread.state = 'resolved';
    thread.resolvedAt = now;
    thread.resolvedBy = actor;
    thread.resolution = note;
    thread.updatedAt = now;
    saveRaw(dataHome, data);
    return { ok: true, changed: true, thread: publicThread(thread) };
  });
}

export function _resetDiscussionsForTests(dataHome) {
  try { fs.rmSync(getDiscussionsPath(dataHome), { force: true }); } catch {}
  try { fs.rmSync(lockPath(dataHome), { force: true }); } catch {}
}
