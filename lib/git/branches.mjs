import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

function defaultExec(args, timeout = 8000) {
  return execFileAsync('git', args, { timeout, maxBuffer: 10 * 1024 * 1024 });
}

// getDefaultBranch(repoPath, opts?) -> { name, source } — never throws.
// Chain: symbolic-ref refs/remotes/origin/HEAD -> ls-remote --symref -> apiFallback hook -> "main".
export async function getDefaultBranch(repoPath, opts = {}) {
  const execFn = opts.execFn || ((args) => defaultExec(args, 5000));
  try {
    const r = await execFn(['-C', repoPath, 'symbolic-ref', 'refs/remotes/origin/HEAD']);
    const out = String(r?.stdout || '').trim();
    // e.g. refs/remotes/origin/main
    const m = out.match(/refs\/remotes\/origin\/(.+)\s*$/);
    if (m?.[1]) return { name: m[1].trim(), source: 'symref' };
  } catch {}
  try {
    const r = await execFn(['-C', repoPath, 'ls-remote', '--symref', 'origin', 'HEAD']);
    const out = String(r?.stdout || '');
    // e.g. "ref: refs/heads/main\tHEAD"
    const m = out.match(/ref:\s*refs\/heads\/([^\s]+)/);
    if (m?.[1]) return { name: m[1].trim(), source: 'ls-remote' };
  } catch {}
  if (typeof opts.apiFallback === 'function') {
    try {
      const name = await opts.apiFallback();
      if (name && String(name).trim()) return { name: String(name).trim(), source: 'api' };
    } catch {}
  }
  return { name: 'main', source: 'fallback' };
}

// listLocalBranches(repoPath, opts?) -> Branch[] (local wins, cap 50, sort kept).
export async function listLocalBranches(repoPath, opts = {}) {
  const execFn = opts.execFn || ((args) => defaultExec(args, 8000));
  const r = await execFn(['-C', repoPath, 'for-each-ref', '--sort=-committerdate', '--format=%(refname:short)|%(committerdate:unix)|%(objectname:short)|%(refname)', 'refs/heads', 'refs/remotes/origin']);
  const out = String(r?.stdout || '');
  const byName = new Map();
  const order = [];
  for (const line of out.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split('|');
    if (parts.length < 4) continue;
    const [shortName, unixStr, sha, fullRef] = parts;
    const isRemoteRef = String(fullRef || '').startsWith('refs/remotes/');
    let name = String(shortName || '').trim();
    if (isRemoteRef) name = name.replace(/^origin\//, '');
    // skip HEAD pointers like origin/HEAD
    if (!name || name === 'HEAD') continue;
    const lastCommitAt = Number(unixStr) || 0;
    const entry = {
      name,
      displayName: name,
      lastCommitAt,
      commitSha: String(sha || '').trim(),
      isRemote: isRemoteRef,
      source: isRemoteRef ? 'remote' : 'local',
    };
    if (!byName.has(name)) {
      byName.set(name, entry);
      order.push(name);
    } else {
      // local wins over remote, keep original position to preserve sort
      const existing = byName.get(name);
      if (existing.source === 'remote' && entry.source === 'local') {
        byName.set(name, { ...entry, lastCommitAt: Math.max(existing.lastCommitAt, entry.lastCommitAt) || entry.lastCommitAt });
      }
    }
  }
  return order.slice(0, 50).map((n) => byName.get(n));
}

// gitFetch(repoPath, opts?) — best-effort, never throws.
export async function gitFetch(repoPath, opts = {}) {
  const timeout = opts.timeout ?? 8000;
  const execFn = opts.execFn || ((args) => defaultExec(args, timeout));
  try {
    await execFn(['-C', repoPath, 'fetch', '--quiet', 'origin']);
    return { ok: true };
  } catch (e) {
    return { ok: false, warning: `fetch failed: ${String(e?.message || e).slice(0, 200)}` };
  }
}

// isAheadOfBase(repoPath, head, base, opts?) -> boolean. Never throws (false on error).
// Used only for banner filtering, never to block creation.
export async function isAheadOfBase(repoPath, head, base, opts = {}) {
  if (!head || !base || head === base) return false;
  const execFn = opts.execFn || ((args) => defaultExec(args, 5000));
  const basesToTry = [`origin/${base}`, base];
  for (const b of basesToTry) {
    try {
      await execFn(['-C', repoPath, 'merge-base', '--is-ancestor', b, head]);
    } catch {
      continue;
    }
    // base is an ancestor of head — confirm they actually differ
    try {
      const r = await execFn(['-C', repoPath, 'rev-list', '--count', `${b}..${head}`]);
      const n = Number(String(r?.stdout || '').trim());
      if (Number.isFinite(n)) return n > 0;
      return true;
    } catch {
      return true;
    }
  }
  return false;
}
