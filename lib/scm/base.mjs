import { githubProvider } from './github.mjs';
import { gitlabProvider } from './gitlab.mjs';
import { bitbucketProvider } from './bitbucket.mjs';
import { forgejoProvider } from './forgejo.mjs';

const providers = {
  github: githubProvider,
  gitlab: gitlabProvider,
  bitbucket: bitbucketProvider,
  forgejo: forgejoProvider,
};

const hostToScm = {
  'github.com': 'github',
  'gitlab.com': 'gitlab',
  'bitbucket.org': 'bitbucket',
  // forgejo hosts are configured via `hosts` map, not hardcoded
};

function normalizeScm(v) {
  const lower = String(v).toLowerCase();
  if (lower === 'gitea') return 'forgejo';
  return lower;
}

export function getScmForHost(host, config) {
  if (!host) return normalizeScm(config?.defaults?.scm || 'github');
  const h = String(host).toLowerCase();
  if (config?.hosts && typeof config.hosts === 'object') {
    for (const [k, v] of Object.entries(config.hosts)) {
      if (String(k).toLowerCase() === h) {
        const mapped = normalizeScm(v);
        if (['github','gitlab','bitbucket','forgejo'].includes(mapped)) return mapped;
      }
    }
  }
  if (hostToScm[h]) return hostToScm[h];
  if (h) console.warn(`getScmForHost: unknown host "${host}", falling back to "${config?.defaults?.scm || 'github'}"`);
  return normalizeScm(config?.defaults?.scm || 'github');
}

export function getScmForRemote(url, config) {
  if (!url) return config?.defaults?.scm || 'github';
  const trimmed = url.trim();
  // git@host:owner/repo
  if (trimmed.startsWith('git@')) {
    const host = trimmed.slice(4, trimmed.indexOf(':'));
    return getScmForHost(host, config);
  }
  if (trimmed.startsWith('ssh://')) {
    try {
      const u = new URL(trimmed);
      return getScmForHost(u.hostname, config);
    } catch { return config?.defaults?.scm || 'github'; }
  }
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
    try {
      const u = new URL(trimmed);
      return getScmForHost(u.hostname, config);
    } catch { return config?.defaults?.scm || 'github'; }
  }
  return config?.defaults?.scm || 'github';
}

export function getScmProvider(name) {
  const key = normalizeScm(name || 'github');
  const p = providers[key];
  if (!p) throw new Error(`unknown scm provider "${name}" (expected ${Object.keys(providers).join('|')})`);
  return p;
}

// PR lifecycle contract (4-forge parity). Every provider implements:
//   listPRs(repo, opts) -> PR[]
//   getPR(repo, num) -> PR (raw view; state normalized by normalizePrState)
//   mergePR(repo, num, strategy, opts) -> {...}
//   closePR(repo, num, { comment?, deleteBranch?, dryRun? }) -> { closed:true, alreadyClosed?, deletedBranch?, warning? }
//   reopenPR(repo, num, { comment?, dryRun? }) -> { reopened:true, alreadyOpen? }
//   reviewPR(repo, num, { event: 'REQUEST_CHANGES'|'APPROVE'|'COMMENT', body, dryRun? }) -> { reviewed:true, reviewDecision? }
// PR normalization: state -> OPEN|CLOSED|MERGED (Bitbucket DECLINED maps to CLOSED,
// original kept in _raw.state for debug). Non-GitHub reviewPR synthesizes
// reviewDecision='CHANGES_REQUESTED' for the UI badge; v1 does not gate merges on it.
export function normalizePrState(raw) {
  const s = String(raw || 'OPEN').toUpperCase();
  if (s === 'DECLINED') return 'CLOSED';
  if (s === 'MERGED') return 'MERGED';
  if (s === 'CLOSED' || s === 'CLOSE') return 'CLOSED';
  if (s === 'OPEN') return 'OPEN';
  return s;
}

export function listScmProviders() {
  return Object.keys(providers);
}

// For testing / future registration (not yet used by config, but keeps seam open)
export function registerScmProvider(name, provider) {
  providers[name] = provider;
}
