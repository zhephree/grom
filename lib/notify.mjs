import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileLogged as execFileAsync, spawnLogged as spawn } from './exec.mjs';
import { loadConfig } from './config.mjs';
import { buildKeyTable, formatKeyedId } from './repo-keys.mjs';

const BODY_MAX = 120;


function cacheHome() {
  return process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
}
function logPath() {
  return path.join(cacheHome(), 'grom/notify.log');
}

function appendLog(msg) {
  try {
    fs.mkdirSync(path.dirname(logPath()), { recursive: true });
    fs.appendFileSync(logPath(), `[${new Date().toISOString()}] ${msg}\n`);
  } catch {}
}

/**
 * Expand placeholders like {title} {message} {subtitle} {repo} {pr} {bugId} {ci}
 * {outcome} {url} {icon}
 */
export function expand(template, vars = {}) {
  if (typeof template !== 'string') return template;
  return template.replace(/\{title\}|\{message\}|\{subtitle\}|\{repo\}|\{pr\}|\{bugId\}|\{ci\}|\{outcome\}|\{url\}|\{icon\}/g, (m) => {
    const key = m.slice(1, -1);
    const v = vars[key];
    return v == null ? '' : String(v);
  });
}

export function resolveNotifier(config, repo) {
  if (repo && config?.repos?.[repo]?.notify !== undefined) {
    return config.repos[repo].notify;
  }
  if (config?.notify !== undefined) return config.notify;
  return 'auto';
}

// GROM-g-82: one formatting contract for every OS notification so titles
// scan the same everywhere. Title: `grom: <repo> <bug|#pr> - <outcome>`.
// Body: single line, no URLs, raw bug_ UUIDs shortened, ASCII-folded,
// capped at BODY_MAX with an ellipsis. Returns the dashboard url for
// click-through (dashboardUrl) — backends that support it open it.
export function oneLine(s) {
  return String(s ?? '').replace(/\s+/g, ' ').trim();
}

const ASCII_FOLD = new Map([
  ['—', '-'], ['–', '-'], ['→', '->'], ['←', '<-'], ['…', '...'],
  ['✓', 'ok'], ['✕', 'x'], ['⚠', '!'], ['•', '-'], [' ', ' '],
]);
export function asciiFold(s) {
  return String(s ?? '').replace(/[^\x20-\x7e]/g, (ch) => ASCII_FOLD.get(ch) ?? ch);
}

export function shortBugId(id) {
  const s = String(id ?? '').trim();
  const m = s.match(/^bug_([0-9a-fA-F-]{8})[0-9a-fA-F-]*$/);
  if (m) return `bug_${m[1]}`;
  return s;
}

export function dashboardUrl({ repo, pr, bugId, port = 4747, config = null, keyTable = null } = {}) {
  const base = `http://127.0.0.1:${port}`;
  const p = pr != null ? String(pr).trim() : '';
  const b = bugId != null ? String(bugId).trim() : '';
  if (repo && p) return `${base}/prs/${repo}/${p}`;
  if (b) {
    let ref = b;
    if (repo) {
      try {
        let table = keyTable;
        if (!table) {
          const names = new Set(Object.keys(config?.repos || {}));
          names.add(repo);
          table = buildKeyTable([...names], config || {});
        }
        ref = formatKeyedId(repo, b, table);
      } catch {
        ref = b;
      }
    }
    return `${base}/bug/${encodeURIComponent(ref)}`;
  }
  return `${base}/`;
}

export function formatNotification(vars = {}, opts = {}) {
  const repo = String(vars.repo || '').trim();
  const bugRaw = vars.bugId != null ? String(vars.bugId).trim() : '';
  const bug = shortBugId(bugRaw);
  const pr = vars.pr != null ? String(vars.pr).trim() : '';
  const outcome = asciiFold(oneLine(vars.outcome || vars.title || 'update'));
  let title = 'grom';
  if (repo) title += `: ${repo}`;
  const item = bug || (pr ? `#${pr}` : '');
  if (item) title += ` ${item}`;
  if (outcome) title += ` - ${outcome}`;
  let body = oneLine(vars.message || '');
  body = body
    .replace(/https?:\/\/\S+/g, '')
    .replace(/bug_[0-9a-fA-F-]{6,}/g, (m) => shortBugId(m));
  body = asciiFold(body.replace(/\s+/g, ' ').trim()) || outcome;
  if (body.length > BODY_MAX) body = body.slice(0, BODY_MAX - 3).trimEnd() + '...';
  const port = opts.port ?? 4747;
  const url = vars.url || dashboardUrl({ repo, pr, bugId: bugRaw, port, config: opts.config });
  return { title, body, url, outcome, repo, bugId: bugRaw, pr };
}

function repoRoot() {
  return path.dirname(path.dirname(fileURLToPath(import.meta.url)));
}

function defaultIcon() {
  try {
    const p = path.join(repoRoot(), 'assets', 'grom-icon.png');
    if (fs.existsSync(p)) return p;
  } catch {}
  return '';
}

async function commandExists(cmd) {
  if (process.platform === 'win32') {
    try {
      await execFileAsync('where', [cmd], { timeout: 1000 });
      return true;
    } catch {}
  } else {
    try {
      await execFileAsync('which', [cmd], { timeout: 1000 });
      return true;
    } catch {}
  }
  try {
    await execFileAsync('sh', ['-c', `command -v ${cmd} >/dev/null 2>&1`], { timeout: 1000 });
    return true;
  } catch {
    return false;
  }
}

let autoProbeCache = null;
async function probeAuto() {
  if (autoProbeCache) return autoProbeCache;
  if (await commandExists('osascript')) { autoProbeCache = 'osascript'; return autoProbeCache; }
  if (await commandExists('notify-send')) { autoProbeCache = 'notify-send'; return autoProbeCache; }
  autoProbeCache = 'noop';
  return autoProbeCache;
}

function escapeOsa(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function doOsaScript(title, message) {
  const script = `display notification "${escapeOsa(message)}" with title "${escapeOsa(title)}"`;
  execFileAsync('osascript', ['-e', script]).catch((err) => {
    appendLog(`osascript failed: ${err.message || err}`);
  });
}

// GROM-g-82: terminal-notifier supports click-through (-open) and a real
// app icon (-appIcon); plain osascript supports neither. Used only when we
// have a url to open and the binary exists — otherwise plain osascript.
let terminalNotifierCache = null;
async function hasTerminalNotifier() {
  if (terminalNotifierCache != null) return terminalNotifierCache;
  terminalNotifierCache = await commandExists('terminal-notifier');
  return terminalNotifierCache;
}

function doTerminalNotifier(title, message, url, icon) {
  const args = ['-title', title, '-message', message];
  if (url) args.push('-open', url);
  // NOTE: -appIcon was removed in terminal-notifier 3.x — macOS offers no
  // API to override the app icon; -contentImage (right-side thumbnail) is
  // the supported branding path. Needs a png, not icns.
  const art = icon || defaultIcon();
  if (art) args.push('-contentImage', art);
  execFileAsync('terminal-notifier', args).catch((err) => {
    appendLog(`terminal-notifier failed: ${err.message || err}`);
  });
}

function doNotifySend(title, message, icon) {
  // -a groups under the grom app name instead of "notify-send"
  const args = ['-a', 'grom'];
  const art = icon || defaultIcon();
  if (art) args.push('-i', art);
  args.push(title, message);
  execFileAsync('notify-send', args).catch((err) => {
    appendLog(`notify-send failed: ${err.message || err}`);
  });
}

async function dispatch(notifier, vars) {
  if (notifier == null || notifier === 'off') return;
  if (notifier === 'auto') {
    const kind = await probeAuto();
    if (kind === 'osascript') {
      if (vars.url && (await hasTerminalNotifier())) doTerminalNotifier(vars.title || 'grom', vars.message || '', vars.url, vars.icon);
      else doOsaScript(vars.title || 'grom', vars.message || '');
    }
    else if (kind === 'notify-send') doNotifySend(vars.title || 'grom', vars.message || '', vars.icon);
    // noop otherwise
    return;
  }
  if (typeof notifier === 'string') {
    // unknown string, treat as off
    return;
  }
  const t = notifier.type;
  try {
    if (t === 'command') {
      const cmd = expand(notifier.cmd, vars);
      // spawn bash -c for shell expansion
      const child = spawn('bash', ['-c', cmd], { stdio: 'ignore', detached: false });
      child.on('error', (e) => appendLog(`notify command spawn failed: ${e.message} cmd=${cmd}`));
      child.on('exit', (code) => {
        if (code !== 0) appendLog(`notify command exited ${code}: ${cmd}`);
      });
    } else if (t === 'exec') {
      const command = expand(notifier.command, vars);
      const args = Array.isArray(notifier.args) ? notifier.args.map(a => expand(a, vars)) : [];
      execFileAsync(command, args, { timeout: 5000 }).catch((err) => {
        appendLog(`notify exec failed: ${err.message} command=${command} args=${JSON.stringify(args)}`);
      });
    } else if (t === 'webhook') {
      const url = expand(notifier.url, vars);
      const method = (notifier.method || 'POST').toUpperCase();
      const headers = {};
      if (notifier.headers && typeof notifier.headers === 'object') {
        for (const [k, v] of Object.entries(notifier.headers)) headers[k] = expand(v, vars);
      }
      let body = notifier.body != null ? expand(notifier.body, vars) : undefined;
      // if body not provided, send JSON with vars
      if (body === undefined) {
        body = JSON.stringify(vars);
        if (!headers['Content-Type'] && !headers['content-type']) headers['Content-Type'] = 'application/json';
      }
      const ctrl = new AbortController();
      const to = setTimeout(() => ctrl.abort(), 5000);
      try {
        const res = await fetch(url, { method, headers, body: method === 'GET' || method === 'HEAD' ? undefined : body, signal: ctrl.signal });
        clearTimeout(to);
        if (!res.ok) appendLog(`notify webhook ${url} failed: ${res.status} ${res.statusText}`);
      } catch (e) {
        clearTimeout(to);
        appendLog(`notify webhook ${url} failed: ${e.message || e}`);
      }
    } else if (t === 'script') {
      const p = expand(notifier.path, vars).replace(/^~/, os.homedir());
      execFileAsync(p, [], { timeout: 5000 }).catch((err) => {
        appendLog(`notify script ${p} failed: ${err.message || err}`);
      });
    } else {
      appendLog(`notify unknown type ${t}`);
    }
  } catch (e) {
    appendLog(`notify dispatch error: ${e.message || e}`);
  }
}

/**
 * Fire-and-forget notifier.
 * Accepts either legacy (title, subtitle, message) overloaded as object {title,message,subtitle,repo,pr,bugId,ci}
 * New callers should pass object.
 */
export function notify(payload) {
  // support legacy: notify(title, subtitle, message)
  let vars;
  if (typeof payload === 'string') {
    const title = payload;
    const subtitle = arguments[1];
    const message = arguments[2];
    vars = { title, subtitle, message };
  } else if (payload && typeof payload === 'object') {
    vars = {
      title: payload.title || payload.message || 'grom',
      message: payload.message || payload.title || '',
      subtitle: payload.subtitle || '',
      repo: payload.repo || '',
      pr: payload.pr != null ? String(payload.pr) : '',
      bugId: payload.bugId || payload.bug_id || '',
      ci: payload.ci || '',
    };
    // also allow arbitrary extra keys to be used in expansion
    for (const k of Object.keys(payload)) {
      if (!(k in vars)) vars[k] = payload[k];
    }
  } else {
    vars = { title: 'grom', message: String(payload) };
  }

  let config = null;
  try {
    config = loadConfig();
  } catch {
    config = { notify: 'auto', repos: {}, defaults: {} };
  }
  const notifier = resolveNotifier(config, vars.repo);
  // GROM-g-82: every backend (and every custom template) gets the same
  // standardized title/body plus outcome/url vars for expansion
  const port = config?.serve?.port ?? 4747;
  const f = formatNotification(vars, { port, config });
  vars = { ...vars, title: f.title, message: f.body, outcome: f.outcome, url: f.url };
  // fire and forget — don't await
  dispatch(notifier, vars).catch((e) => appendLog(`notify auto probe failed: ${e.message || e}`));
}

// for tests: sync dispatch that returns promise
export async function notifySync(payload, configOverride) {
  let vars;
  if (typeof payload === 'string') {
    const title = payload;
    const subtitle = arguments[1];
    const message = arguments[2];
    vars = { title, subtitle, message };
  } else {
    vars = {
      title: payload.title || payload.message || 'grom',
      message: payload.message || payload.title || '',
      subtitle: payload.subtitle || '',
      repo: payload.repo || '',
      pr: payload.pr != null ? String(payload.pr) : '',
      bugId: payload.bugId || '',
      ci: payload.ci || '',
    };
    for (const k of Object.keys(payload)) if (!(k in vars)) vars[k] = payload[k];
  }
  const config = configOverride ?? (() => { try { return loadConfig(); } catch { return { notify: 'auto', repos: {}, defaults: {} }; }})();
  const notifier = resolveNotifier(config, vars.repo);
  const port = config?.serve?.port ?? 4747;
  const f = formatNotification(vars, { port, config });
  vars = { ...vars, title: f.title, message: f.body, outcome: f.outcome, url: f.url };
  await dispatch(notifier, vars);
}

/**
 * Synchronously test a notifier object with a canned payload.
 * Returns {ok, via, detail} — never throws. Sends a real test notification.
 */
export async function testNotifier(notifier) {
  const vars = { title: 'grom test', message: 'notify path works', subtitle: '', repo: '', pr: '', bugId: '', ci: '' };
  const f = formatNotification(vars);
  if (notifier == null || notifier === 'off') return { ok: false, via: 'off', detail: 'notifications off' };
  if (notifier === 'auto') {
    const kind = await probeAuto();
    if (kind === 'noop') return { ok: false, via: 'noop', detail: 'auto found neither osascript nor notify-send' };
    if (kind === 'osascript') {
      try {
        await execFileAsync('osascript', ['-e', `display notification "${escapeOsa(f.body)}" with title "${escapeOsa(f.title)}"`], { timeout: 5000 });
        return { ok: true, via: 'osascript', detail: 'test sent via osascript' };
      } catch (e) {
        return { ok: false, via: 'osascript', detail: (e.message || String(e)).slice(0, 200) };
      }
    }
    try {
      await execFileAsync('notify-send', ['-a', 'grom', f.title, f.body], { timeout: 5000 });
      return { ok: true, via: 'notify-send', detail: 'test sent via notify-send' };
    } catch (e) {
      return { ok: false, via: 'notify-send', detail: (e.message || String(e)).slice(0, 200) };
    }
  }
  if (typeof notifier === 'string') return { ok: false, via: 'unknown', detail: `unknown notifier ${notifier}` };
  const t = notifier.type;
  try {
    if (t === 'command') {
      const cmd = expand(notifier.cmd || '', vars);
      if (!cmd.trim()) return { ok: false, via: 'command', detail: 'empty command' };
      await execFileAsync('bash', ['-c', cmd], { timeout: 5000 });
      return { ok: true, via: 'command', detail: 'command exited 0' };
    }
    if (t === 'exec') {
      const command = expand(notifier.command || '', vars);
      if (!command.trim()) return { ok: false, via: 'exec', detail: 'empty command' };
      const args = Array.isArray(notifier.args) ? notifier.args.map((a) => expand(a, vars)) : [];
      await execFileAsync(command, args, { timeout: 5000 });
      return { ok: true, via: 'exec', detail: 'exec exited 0' };
    }
    if (t === 'webhook') {
      const url = expand(notifier.url || '', vars);
      if (!url.trim()) return { ok: false, via: 'webhook', detail: 'empty url' };
      const method = (notifier.method || 'POST').toUpperCase();
      const headers = {};
      if (notifier.headers && typeof notifier.headers === 'object') {
        for (const [k, v] of Object.entries(notifier.headers)) headers[k] = expand(v, vars);
      }
      let body = notifier.body != null ? expand(notifier.body, vars) : JSON.stringify(vars);
      if (body !== undefined && !headers['Content-Type'] && !headers['content-type']) headers['Content-Type'] = 'application/json';
      const ctrl = new AbortController();
      const to = setTimeout(() => ctrl.abort(), 5000);
      try {
        const res = await fetch(url, { method, headers, body: method === 'GET' || method === 'HEAD' ? undefined : body, signal: ctrl.signal });
        clearTimeout(to);
        const detail = `${res.status} ${res.statusText}`.trim().slice(0, 200);
        if (!res.ok) appendLog(`notify test webhook ${url} failed: ${detail}`);
        return { ok: res.ok, via: 'webhook', detail };
      } catch (e) {
        clearTimeout(to);
        const detail = (e.message || String(e)).slice(0, 200);
        appendLog(`notify test webhook ${url} failed: ${detail}`);
        return { ok: false, via: 'webhook', detail };
      }
    }
    if (t === 'script') {
      const p = expand(notifier.path || '', vars).replace(/^~/, os.homedir());
      if (!p.trim()) return { ok: false, via: 'script', detail: 'empty path' };
      await execFileAsync(p, [], { timeout: 5000 });
      return { ok: true, via: 'script', detail: 'script exited 0' };
    }
    return { ok: false, via: String(t), detail: `unknown type ${t}` };
  } catch (e) {
    const detail = (e.message || String(e)).slice(0, 200);
    appendLog(`notify test ${t} failed: ${detail}`);
    return { ok: false, via: String(t), detail };
  }
}
