// Persistent dashboard notification store — one JSON file under the grom
// cache with the same lock + atomic rename pattern as lib/state.mjs.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

function cacheHome() {
  return process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
}
export function notificationsPath() {
  return path.join(cacheHome(), 'grom/notifications.json');
}
function lockPath() {
  return `${notificationsPath()}.lock`;
}

function atomicWriteJson(targetPath, obj) {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${targetPath}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, targetPath);
}

function acquireLock() {
  const lp = lockPath();
  fs.mkdirSync(path.dirname(lp), { recursive: true });
  const staleMs = 2000;
  const retryMs = 50;
  const maxWaitMs = 2000;
  const start = Date.now();
  while (true) {
    try {
      fs.writeFileSync(lp, `${process.pid}\n${Date.now()}`, { flag: 'wx' });
      return true;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try {
        const stat = fs.statSync(lp);
        if (Date.now() - stat.mtimeMs > staleMs) {
          try { fs.unlinkSync(lp); } catch {}
          continue;
        }
      } catch {}
      if (Date.now() - start > maxWaitMs) {
        try { fs.unlinkSync(lp); } catch {}
        continue;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, retryMs);
    }
  }
}

function releaseLock() {
  try { fs.unlinkSync(lockPath()); } catch {}
}

function readRaw() {
  const p = notificationsPath();
  if (!fs.existsSync(p)) return { version: 1, notifications: [] };
  try {
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
    const list = Array.isArray(parsed?.notifications) ? parsed.notifications : [];
    return { version: 1, notifications: list };
  } catch {
    return { version: 1, notifications: [] };
  }
}

export function listNotifications({ status = null } = {}) {
  const list = readRaw().notifications;
  const filtered = status ? list.filter((n) => n.status === status) : list;
  return filtered
    .slice()
    .sort((a, b) => String(b.lastSeenAt || '').localeCompare(String(a.lastSeenAt || '')));
}

export function listActiveNotifications() {
  return listNotifications({ status: 'active' });
}

export function getNotification(id) {
  return readRaw().notifications.find((n) => n.id === id) || null;
}

function newId() {
  return `ntf_${crypto.randomUUID()}`;
}

// Keep the store bounded: active items are never pruned, old settled ones are.
function pruneSettled(list) {
  const settled = list.filter((n) => n.status !== 'active');
  if (settled.length <= 50) return list;
  const keep = new Set(
    settled
      .slice()
      .sort((a, b) => String(b.lastSeenAt || '').localeCompare(String(a.lastSeenAt || '')))
      .slice(0, 50)
      .map((n) => n.id),
  );
  return list.filter((n) => n.status === 'active' || keep.has(n.id));
}

function sanitizeEvent(event, now) {
  return {
    dedupeKey: String(event.dedupeKey || 'unknown'),
    category: String(event.category || 'action_required'),
    source: event.source ? String(event.source).slice(0, 40) : null,
    title: String(event.title || 'Action needed').slice(0, 120),
    message: String(event.message || '').slice(0, 400),
    nextStep: String(event.nextStep || '').slice(0, 240),
    actionLabel: event.actionLabel ? String(event.actionLabel).slice(0, 60) : null,
    actionHref: event.actionHref ? String(event.actionHref).slice(0, 300) : null,
    repo: event.repo ? String(event.repo).slice(0, 120) : null,
    taskId: event.taskId ? String(event.taskId).slice(0, 120) : null,
    provider: event.provider ? String(event.provider).slice(0, 80) : null,
    model: event.model ? String(event.model).slice(0, 160) : null,
    settingKey: event.settingKey ? String(event.settingKey).slice(0, 80) : null,
    configScope: event.configScope ? String(event.configScope).slice(0, 160) : null,
    lastEventId: event.eventId ? String(event.eventId).slice(0, 200) : null,
    lastSeenAt: now,
  };
}

function publicItem(item) {
  if (!item || typeof item !== 'object') return item;
  const { lastEventId, ...rest } = item;
  return rest;
}

export function toPublicNotification(item) {
  return publicItem(item);
}

/**
 * Upsert a human-action blocker. Returns { item, shouldNotify, created, reopened }.
 * - active + same dedupeKey: update latest reference/count; notify only on a new event id? never.
 * - dismissed: reactivate on a new failed attempt (eventId differs from lastEventId) and notify.
 * - resolved: create a fresh notification and notify.
 */
export function upsertActionRequired(event, opts = {}) {
  let acquired = false;
  try {
    acquired = acquireLock();
    const data = readRaw();
    const list = data.notifications;
    const now = new Date().toISOString();
    const fields = sanitizeEvent(event, now);
    const same = list.filter((n) => n.dedupeKey === fields.dedupeKey);
    const picked = same.find((n) => n.status === 'active') || same.find((n) => n.status === 'dismissed') || same[0] || null;
    const idx = picked ? list.indexOf(picked) : -1;
    let item = null;
    let shouldNotify = false;
    let created = false;
    let reopened = false;
    let changed = false;

    if (idx === -1) {
      item = {
        id: newId(),
        ...fields,
        status: 'active',
        firstSeenAt: now,
        occurrenceCount: 1,
        createdAt: now,
      };
      list.push(item);
      shouldNotify = true;
      created = true;
      changed = true;
    } else {
      const existing = list[idx];
      if (existing.status === 'active') {
        const replay = !!(event.eventId && existing.lastEventId === fields.lastEventId);
        if (!replay) {
          item = {
            ...existing,
            ...fields,
            occurrenceCount: (existing.occurrenceCount || 1) + 1,
          };
          list[idx] = item;
          changed = true;
        } else {
          item = existing;
        }
        shouldNotify = false;
      } else if (existing.status === 'dismissed') {
        const replay = !!(event.eventId && existing.lastEventId === fields.lastEventId);
        if (replay) {
          item = existing;
        } else {
          item = {
            ...existing,
            ...fields,
            status: 'active',
            occurrenceCount: (existing.occurrenceCount || 1) + 1,
            dismissedAt: null,
            resolvedAt: null,
          };
          list[idx] = item;
          shouldNotify = true;
          reopened = true;
          changed = true;
        }
      } else {
        // resolved — a recurrence is a fresh notification
        item = {
          id: newId(),
          ...fields,
          status: 'active',
          firstSeenAt: now,
          occurrenceCount: 1,
          createdAt: now,
        };
        list.push(item);
        shouldNotify = true;
        created = true;
        changed = true;
      }
    }

    if (shouldNotify || created || reopened || changed) {
      // persist before any notifier dispatch (done by caller)
      const pruned = pruneSettled(list);
      atomicWriteJson(notificationsPath(), { version: 1, notifications: pruned });
    }
    return {
      item: opts.internal ? item : publicItem(item),
      shouldNotify,
      created,
      reopened,
    };
  } finally {
    if (acquired) releaseLock();
  }
}

export function setNotificationStatus(id, status, opts = {}) {
  if (status !== 'dismissed' && status !== 'resolved') {
    throw Object.assign(new Error('status must be dismissed or resolved'), { code: 'BAD_STATUS' });
  }
  let acquired = false;
  try {
    acquired = acquireLock();
    const data = readRaw();
    const idx = data.notifications.findIndex((n) => n.id === id);
    if (idx === -1) return { ok: false, code: 'NOT_FOUND' };
    const item = data.notifications[idx];
    if (item.status !== 'active') {
      return { ok: true, notification: publicItem(item), changed: false };
    }
    const now = new Date().toISOString();
    const next = {
      ...item,
      status,
      ...(status === 'resolved' ? { resolvedAt: now } : { dismissedAt: now }),
    };
    data.notifications[idx] = next;
    atomicWriteJson(notificationsPath(), data);
    return { ok: true, notification: publicItem(next), changed: true };
  } finally {
    if (acquired) releaseLock();
  }
}

// Test helper only.
export function _resetNotificationsForTests() {
  try { fs.rmSync(notificationsPath(), { force: true }); } catch {}
}
