import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

function normalizeProvider(v) {
  const lower = String(v).toLowerCase();
  if (lower === 'gitea') return 'forgejo';
  return lower;
}

function stripToHost(raw) {
  const h = String(raw || '').trim().replace(/^https?:\/\//, '').replace(/\/$/, '').toLowerCase();
  return h || null;
}

function forgejoHosts(config) {
  const out = [];
  for (const [h, v] of Object.entries(config?.hosts || {})) {
    if (normalizeProvider(v) === 'forgejo') out.push(h);
  }
  return out;
}

function lookupHostProvider(host, config) {
  for (const [k, v] of Object.entries(config?.hosts || {})) {
    if (String(k).toLowerCase() === String(host).toLowerCase()) return normalizeProvider(v);
  }
  return null;
}

function hostFromRemoteUrl(url) {
  if (!url) return null;
  const trimmed = String(url).trim();
  try {
    if (trimmed.startsWith('ssh://') || trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
      return new URL(trimmed).hostname.toLowerCase() || null;
    }
    if (trimmed.startsWith('git@')) {
      const at = trimmed.indexOf(':');
      if (at === -1) return null;
      return trimmed.slice(4, at).toLowerCase() || null;
    }
  } catch { return null; }
  return null;
}

async function hostFromRepoPath(repoPath) {
  if (!repoPath) return null;
  try {
    const { stdout } = await execFileAsync('git', ['-C', repoPath, 'remote', 'get-url', 'origin'], { timeout: 5000 });
    return hostFromRemoteUrl(stdout.trim());
  } catch { return null; }
}

function assertHostUsable(host, repoFullName, config) {
  const mapped = lookupHostProvider(host, config);
  if (mapped && mapped !== 'forgejo') {
    throw new Error(`forgejo: repo ${repoFullName} lives on "${host}" (configured as "${mapped}", not forgejo) — refusing to send forgejo credentials there`);
  }
  return `https://${host}`;
}

export function getForgejoToken() {
  return process.env.FORGEJO_TOKEN || process.env.GITEA_TOKEN || process.env.FORGE_TOKEN || null;
}

export function authHeaders() {
  const token = getForgejoToken();
  if (token) return { Authorization: `token ${token}` };
  return {};
}

/**
 * Resolve the Forgejo API base URL for a specific repo — never host-blind.
 *
 * Resolution order (first hit wins):
 *  1. explicit per-repo host: opts.host/opts.forgejoHost, then config.repos[repo].host
 *  2. live discovery: `git remote get-url origin` in config.repos[repo].path (or opts.repoPath)
 *  3. explicit single-instance env override: FORGEJO_URL / FORGEJO_HOST
 *  4. config.hosts when exactly one forgejo host is configured (unambiguous)
 *  5. https://codeberg.org only when no forgejo host is configured at all (back-compat)
 *
 * Fail-closed: when the repo host is unknown and several forgejo hosts are
 * configured, throw instead of guessing — guessing would send FORGEJO_TOKEN
 * to the wrong instance. Callers should surface the error, not retry blindly.
 */
export async function resolveForgejoBase(repoFullName, opts = {}) {
  // callers that already hold config pass it in (overview, promote); otherwise
  // fall back to the on-disk config — same source the old blind resolver used
  let config = opts.config || null;
  if (!config) {
    try {
      const { loadConfig } = await import('./config.mjs');
      config = loadConfig();
    } catch { config = null; }
  }
  // 1. explicit per-repo host always wins — the token must only travel to the repo's own instance
  const explicit = opts.host || opts.forgejoHost || config?.repos?.[repoFullName]?.host || null;
  const explicitHost = explicit ? stripToHost(explicit) : null;
  if (explicitHost) return assertHostUsable(explicitHost, repoFullName, config);
  // 2. discover the host from the local checkout's origin remote
  const repoPath = opts.repoPath || config?.repos?.[repoFullName]?.path || null;
  if (repoPath) {
    const discovered = await hostFromRepoPath(repoPath);
    if (discovered) return assertHostUsable(discovered, repoFullName, config);
  }
  // 3. explicit single-instance env override
  if (process.env.FORGEJO_URL) return String(process.env.FORGEJO_URL).replace(/\/$/, '');
  if (process.env.FORGEJO_HOST) {
    const h = stripToHost(process.env.FORGEJO_HOST);
    if (h) return `https://${h}`;
  }
  // 4. unambiguous single forgejo host in config
  const hosts = forgejoHosts(config || {});
  if (hosts.length === 1) return `https://${hosts[0]}`;
  if (hosts.length > 1) {
    throw new Error(`forgejo: repo ${repoFullName} host unknown and ${hosts.length} forgejo hosts configured (${hosts.join(', ')}) — refusing to guess where to send credentials; set repos["${repoFullName}"].host or FORGEJO_URL`);
  }
  // 5. back-compat default for single-instance codeberg setups with no hosts map
  return 'https://codeberg.org';
}
