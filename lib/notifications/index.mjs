import { loadConfig } from '../config.mjs';
import { notify } from '../notify.mjs';
import { classifyFailure, clip } from './classify.mjs';
import {
  upsertActionRequired,
  listActiveNotifications,
  listNotifications,
  setNotificationStatus,
  getNotification,
  toPublicNotification,
} from './store.mjs';

export {
  listActiveNotifications,
  listNotifications,
  setNotificationStatus,
  getNotification,
  toPublicNotification,
};
export { classifyFailure, resolveModelSetting } from './classify.mjs';

function safeConfig() {
  try { return loadConfig(); } catch { return null; }
}

function _dashboardLink(item, config) {
  const port = config?.serve?.port ?? 4747;
  const base = `http://127.0.0.1:${port}`;
  return base + (item.actionHref || '/');
}

function dispatchNotification(item) {
  try {
    const config = safeConfig();
    const bodyParts = [item.message, item.nextStep].filter(Boolean);
    notify({
      outcome: item.title,
      message: clip(bodyParts.join(' '), 220) || item.title,
      repo: item.repo || '',
      bugId: item.taskId || '',
      url: _dashboardLink(item, config),
    });
  } catch {
    // notify() itself logs delivery failures to ~/.cache/grom/notify.log;
    // the persisted dashboard notification is already safe above.
  }
}

/**
 * Report a background failure if it is a definitive human-action blocker.
 * Persists first, then dispatches through the existing notifier.
 */
export function reportActionRequiredFromError(err, ctx = {}) {
  const text = ctx.text != null
    ? ctx.text
    : (err == null ? '' : (typeof err === 'string' ? err : [err.code, err.status, err.message || String(err)].filter(Boolean).join(' ')));
  return reportActionRequiredFromText(text, { ...ctx, error: err });
}

export function reportActionRequiredFromText(text, ctx = {}) {
  if (!text) return null;
  try {
    const config = ctx.config !== undefined ? ctx.config : safeConfig();
    const event = classifyFailure({
      error: ctx.error ?? null,
      text,
      source: ctx.source || null,
      repo: ctx.repo || null,
      model: ctx.model || null,
      config,
      provider: ctx.provider || null,
    });
    if (!event) return null;
    const merged = {
      ...event,
      source: ctx.source || null,
      taskId: ctx.taskId || null,
      eventId: ctx.eventId || null,
    };
    const recorded = upsertActionRequired(merged, { internal: true });
    if (recorded.shouldNotify) {
      dispatchNotification(recorded.item);
    }
    return {
      item: toPublicNotification(recorded.item),
      shouldNotify: recorded.shouldNotify,
      created: recorded.created,
      reopened: recorded.reopened,
    };
  } catch {
    return null;
  }
}

export function reportActionRequiredText(text, ctx = {}) {
  return reportActionRequiredFromText(text, ctx);
}

export function _dispatchNotificationForTests(item) {
  dispatchNotification(item);
}
