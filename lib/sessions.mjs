import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileLogged as execFileAsync } from './exec.mjs';
import { deleteAgentSession } from './agent/index.mjs';

export function isGromSession(id) {
  return typeof id === 'string' && /^ses_[0-9a-f]{24}$/.test(id);
}

// Titles grom itself puts on agent runs (autofix.mjs, scan/runner.mjs,
// scan/verifier.mjs, pr-generate.mjs). Jobs started before session tracking
// landed have no sessionId in job.json, so their sessions can only be
// recognized this way — without it the manual cleanup panel hides the very
// leaks the user is trying to clear.
export function isGromTitle(title) {
  return typeof title === 'string' && /^(autofix([ -]|$)|scan([ -]|$)|pr-gen |issue-gen )/.test(title.trim());
}

export function isGromEntry({ id, title }, known) {
  if (known && id && known.has(id)) return true;
  return isGromTitle(title);
}

function cacheHome() {
  return process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
}

function readSessionIdFromJobFile(fp) {
  try {
    const j = JSON.parse(fs.readFileSync(fp, 'utf8'));
    if (j && typeof j.sessionId === 'string' && j.sessionId) {
      const agent = j.agent && j.agent.command ? j.agent.command : (j.command || 'opencode');
      return { id: j.sessionId, agent };
    }
  } catch {}
  return null;
}

// Every session id grom itself created (stored on autofix/watch/task
// job.json files). A bare ses_ prefix is NOT grom-specific — opencode uses
// it for every session, including the user's own — so manual cleanup only
// touches ids in this set, never a stranger's session.
export function collectKnownSessionIds(opts = {}) {
  const base = opts.cacheHome || cacheHome();
  const known = new Map();
  const walk = (dir, depth) => {
    let fps = [];
    let dirents = [];
    try { dirents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return fps; }
    for (const e of dirents) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < 2) fps = fps.concat(walk(p, depth + 1));
      } else if (e.name === 'job.json') fps.push(p);
    }
    return fps;
  };
  for (const sub of ['autofix', 'watch', 'tasks']) {
    for (const fp of walk(path.join(base, 'grom', sub), 0)) {
      const hit = readSessionIdFromJobFile(fp);
      if (hit) known.set(hit.id, hit.agent);
    }
  }
  return known;
}

async function listOpencode(opts = {}, known) {
  const command = opts.command || 'opencode';
  const maxCount = Math.min(Math.max(parseInt(opts.maxCount || '100', 10) || 100, 1), 500);
  const { stdout } = await execFileAsync(command, ['session', 'list', '--format', 'json', '--max-count', String(maxCount)], { timeout: opts.timeout ?? 15000, cwd: opts.cwd || undefined, maxBuffer: 5 * 1024 * 1024 });
  const parsed = JSON.parse(stdout || '[]');
  const arr = Array.isArray(parsed) ? parsed : [];
  return arr.map((s) => {
    const id = s.id || s.sessionId || '';
    const title = s.title || '';
    return {
      agent: 'opencode',
      id,
      title,
      directory: s.directory || s.cwd || '',
      created: s.created || null,
      updated: s.updated || null,
      grom: isGromEntry({ id, title }, known),
    };
  }).filter((s) => s.id);
}

function claudeDir(opts = {}) {
  return opts.claudeDir || process.env.CLAUDE_PROJECTS_DIR || path.join(os.homedir(), '.claude', 'projects');
}

function listClaude(opts = {}, known) {
  const out = [];
  let projects = [];
  try {
    projects = fs.readdirSync(claudeDir(opts), { withFileTypes: true });
  } catch { return out; }
  for (const p of projects) {
    if (!p.isDirectory()) continue;
    let files = [];
    try {
      files = fs.readdirSync(path.join(claudeDir(opts), p.name), { withFileTypes: true });
    } catch { continue; }
    for (const f of files) {
      if (!f.isFile() || !f.name.endsWith('.jsonl')) continue;
      const id = f.name.slice(0, -'.jsonl'.length);
      let mtime = null;
      try { mtime = fs.statSync(path.join(claudeDir(opts), p.name, f.name)).mtimeMs; } catch {}
      out.push({ agent: 'claude', id, title: '', directory: '', created: null, updated: mtime, grom: known.has(id) });
    }
  }
  return out;
}

function codexDir(opts = {}) {
  if (opts.codexDir) return opts.codexDir;
  const base = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  return path.join(base, 'sessions');
}

function listCodex(opts = {}, known) {
  const out = [];
  const walk = (d) => {
    let files = [];
    try {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) files = files.concat(walk(p));
        else if (/\.jsonl?$/.test(e.name)) files.push(p);
      }
    } catch {}
    return files;
  };
  for (const fp of walk(codexDir(opts))) {
    const id = path.basename(fp).replace(/\.jsonl?$/, '');
    let mtime = null;
    try { mtime = fs.statSync(fp).mtimeMs; } catch {}
    out.push({ agent: 'codex', id, title: '', directory: '', created: null, updated: mtime, grom: known.has(id) });
  }
  return out;
}

async function listGemini(opts = {}, known) {
  try {
    const { stdout } = await execFileAsync(opts.command || 'gemini', ['--list-sessions'], { timeout: opts.timeout ?? 15000, cwd: opts.cwd || undefined, maxBuffer: 2 * 1024 * 1024 });
    const text = String(stdout || '').trim();
    if (!text) return [];
    // format varies by version — accept JSON or id-per-line
    try {
      const parsed = JSON.parse(text);
      const arr = Array.isArray(parsed) ? parsed : parsed.sessions || [];
      return arr.map((s) => {
        const id = typeof s === 'string' ? s : (s.id || s.sessionId || '');
        const title = (s && s.title) || '';
        return { agent: 'gemini', id, title, directory: '', created: null, updated: null, grom: isGromEntry({ id, title }, known) };
      }).filter((s) => s.id);
    } catch {
      return text.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 200).map((line) => {
        const id = line.split(/\s+/)[0];
        const title = line.slice(id.length).trim();
        return { agent: 'gemini', id, title, directory: '', created: null, updated: null, grom: isGromEntry({ id, title }, known) };
      });
    }
  } catch {
    return [];
  }
}

async function listCursor(opts = {}, known) {
  try {
    const { stdout } = await execFileAsync(opts.command || 'cursor-agent', ['ls'], { timeout: opts.timeout ?? 15000, cwd: opts.cwd || undefined, maxBuffer: 2 * 1024 * 1024 });
    const text = String(stdout || '').trim();
    if (!text) return [];
    const toEntry = (line) => {
      const id = line.split(/\s+/)[0];
      const title = line.slice(id.length).trim();
      return { agent: 'cursor-agent', id, title, directory: '', created: null, updated: null, grom: isGromEntry({ id, title }, known) };
    };
    return text.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 200).map(toEntry);
  } catch {
    try {
      const { stdout } = await execFileAsync('agent', ['ls'], { timeout: opts.timeout ?? 15000, cwd: opts.cwd || undefined, maxBuffer: 2 * 1024 * 1024 });
      const text = String(stdout || '').trim();
      if (!text) return [];
      return text.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 200).map((line) => {
        const id = line.split(/\s+/)[0];
        const title = line.slice(id.length).trim();
        return { agent: 'cursor-agent', id, title, directory: '', created: null, updated: null, grom: isGromEntry({ id, title }, known) };
      });
    } catch {
      return [];
    }
  }
}

export async function listAgentSessions(opts = {}) {
  const known = opts.known || collectKnownSessionIds(opts);
  const agents = opts.agents || ['opencode', 'claude', 'codex', 'gemini', 'cursor-agent'];
  const out = [];
  const notes = [];
  // opencode's service serializes requests and can stall under concurrent
  // load (observed multi-minute hangs with several pollers); give it a
  // shorter leash than the default so one wedged call can't hold the panel
  // hostage — failures surface in notes, other agents still list.
  if (agents.includes('opencode')) {
    try {
      out.push(...await listOpencode({ timeout: opts.timeout ?? 8000, ...opts }, known));
    } catch (e) {
      // a killed child here is our own 8s leash, not an opencode crash —
      // say so plainly instead of leaking node's "Command failed" wording.
      if (e && (e.killed || e.signal === 'SIGTERM'))
        notes.push('opencode session list timed out — showing other agents');
      else notes.push(`opencode: ${e.message || e}`);
    }
  }
  if (agents.includes('claude')) {
    try {
      out.push(...listClaude(opts, known));
    } catch (e) {
      notes.push(`claude: ${e.message || e}`);
    }
  }
  if (agents.includes('codex')) out.push(...listCodex(opts, known));
  if (agents.includes('gemini')) out.push(...await listGemini(opts, known));
  if (agents.includes('cursor-agent')) out.push(...await listCursor(opts, known));
  // aider keeps no central session store (chat history lives in the repo)
  return { sessions: out, notes };
}

// Singleflight + stale-while-revalidate wrapper for the dashboard poll: the
// 15s poll plus manual refreshes must never stack concurrent `opencode
// session list` calls against its serialized service. First call waits;
// later calls within TTL share one in-flight refresh and serve stale data.
const sessionsCache = new Map();

export function clearSessionsCache() {
  sessionsCache.clear();
}

function sessionsCacheKey(opts = {}) {
  return JSON.stringify({ agents: opts.agents || null, maxCount: opts.maxCount || null, claudeDir: opts.claudeDir || null, codexDir: opts.codexDir || null, cacheHome: opts.cacheHome || null, command: opts.command || null });
}

export async function listAgentSessionsCached(opts = {}) {
  const ttl = opts.cacheTtlMs ?? 45_000;
  const key = sessionsCacheKey(opts);
  const now = Date.now();
  const hit = sessionsCache.get(key);
  if (hit?.result && now - hit.at < ttl) return hit.result;
  if (hit?.promise) {
    if (hit.result) { hit.promise.catch(() => {}); return hit.result; }
    return hit.promise;
  }
  const p = listAgentSessions(opts).then(
    (r) => { sessionsCache.set(key, { at: Date.now(), result: r, promise: null }); return r; },
    (e) => { sessionsCache.delete(key); throw e; },
  );
  sessionsCache.set(key, { at: hit?.at || 0, result: hit?.result || null, promise: p });
  if (hit?.result) { p.catch(() => {}); return hit.result; }
  return p;
}

export async function listOpencodeSessions(opts = {}) {
  const known = opts.known || collectKnownSessionIds(opts);
  return listOpencode(opts, known);
}

export async function deleteSessionById(sessionId, opts = {}) {
  return deleteAgentSession(opts.agent || opts.command || 'opencode', sessionId, opts);
}

export { deleteAgentSession };

export async function cleanupGromSessions(opts = {}) {
  const known = opts.known || collectKnownSessionIds(opts);
  const removed = [];
  const failed = [];
  for (const [id, agent] of known) {
    try {
      const r = await deleteAgentSession(agent, id, opts);
      if (r.ok) removed.push(id);
      else failed.push({ id, agent, error: r.error || 'delete failed' });
    } catch (e) {
      failed.push({ id, agent, error: e.message || String(e) });
    }
  }
  let checked = 0;
  try {
    const { sessions } = await listAgentSessions({ ...opts, known });
    checked = sessions.length;
  } catch {}
  return { checked, removed, failed };
}
